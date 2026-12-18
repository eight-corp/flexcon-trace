begin;

-- Keep the historical column for existing documents and undo snapshots, but
-- remove packaging from new submissions, edits, confirmations and API results.
create or replace function flexcon_queue_private.without_statement_package_type(p_items jsonb)
returns jsonb language sql immutable set search_path=pg_catalog as $$
  select case when jsonb_typeof(p_items) = 'array' then (
    select coalesce(jsonb_agg(case when jsonb_typeof(item.value)='object'
      then item.value - 'package_type' else item.value end order by item.position),'[]'::jsonb)
    from jsonb_array_elements(p_items) with ordinality item(value,position)
  ) else p_items end;
$$;
revoke all on function flexcon_queue_private.without_statement_package_type(jsonb) from public,anon,authenticated;

-- Undo assigns environment-specific implementation names to the original
-- functions. Find those implementations rather than replacing their wrappers.
do $migration$
declare
  target regprocedure;
  definition text;
  updated text;
  submit_name text := 'flexcon_submit_purchase_statement';
  confirm_name text := 'flexcon_confirm_purchase_statement';
begin
  if to_regclass('flexcon_undo_private.rpcs') is not null then
    select coalesce((select implementation_name from flexcon_undo_private.rpcs
      where function_name='flexcon_submit_purchase_statement' and argument_types='text, uuid, text, jsonb, jsonb, jsonb'),submit_name) into submit_name;
    select coalesce((select implementation_name from flexcon_undo_private.rpcs
      where function_name='flexcon_confirm_purchase_statement' and argument_types='text, uuid, jsonb, jsonb, uuid'),confirm_name) into confirm_name;
  end if;

  foreach target in array array[
    to_regprocedure(format('public.%I(text,uuid,text,jsonb,jsonb,jsonb)',submit_name)),
    to_regprocedure(format('public.%I(text,uuid,jsonb,jsonb,uuid)',confirm_name)),
    'public.flexcon_save_purchase_statement_internal(text,uuid,text,jsonb,jsonb)'::regprocedure,
    'public.flexcon_save_pending_purchase_statement_internal(text,uuid,timestamptz,jsonb,jsonb)'::regprocedure
  ] loop
    if target is null then raise exception '仕切書の保存処理が見つかりません。'; end if;
    definition := pg_get_functiondef(target);
    updated := regexp_replace(definition,$pattern$\mbegin\M$pattern$,
      'begin' || chr(10) || '  p_items := flexcon_queue_private.without_statement_package_type(p_items);','i');
    if updated=definition then raise exception '仕切書の保存処理を更新できませんでした: %',target; end if;
    -- A retry must still work if an older draft contains the retired field.
    updated := regexp_replace(updated,$pattern$v_draft\.items([[:space:]]*(<>|=)[[:space:]]*p_items)$pattern$,
      $replacement$flexcon_queue_private.without_statement_package_type(v_draft.items)\1$replacement$,'g');
    execute updated;
  end loop;
end;
$migration$;

create or replace function public.flexcon_list_pending_purchase_statements(p_worker_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id,'viewer');
  perform public.flexcon_require_active_worker(p_worker_id);
  return coalesce((select jsonb_agg(draft.header || jsonb_build_object(
      'id',draft.id,'pending',true,'source_type',draft.source_type,'image_path',coalesce(draft.image_path,''),'warnings',draft.reading_warnings,
      'created_by_worker_id',draft.created_by_worker_id,'created_by_worker_name',draft.created_by_worker_name,
      'created_at',draft.created_at,'updated_at',draft.updated_at,
      'items',(select jsonb_agg((item.value - 'package_type') || jsonb_build_object('id',draft.id::text||':'||item.position,'line_no',item.position) order by item.position)
        from jsonb_array_elements(draft.items) with ordinality item(value,position))
    ) order by draft.created_at desc,draft.id)
    from public.flexcon_purchase_statement_drafts draft where draft.confirmed_at is null
      and not exists(select 1 from public.flexcon_purchase_statement_jobs j where j.id=draft.id and j.status<>'succeeded')),'[]'::jsonb);
end; $$;

create or replace function public.flexcon_list_purchase_statements(p_worker_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id,'viewer');
  return coalesce((
    select jsonb_agg(entry.value || jsonb_build_object(
      'items',flexcon_queue_private.without_statement_package_type(entry.value->'items'),
      'storage_location_id',statement.storage_location_id,
      'storage_location_name',statement.storage_location_name
    ) order by entry.position)
    from jsonb_array_elements(public.flexcon_list_purchase_statements_internal(p_worker_id)) with ordinality entry(value,position)
    join public.flexcon_purchase_statements statement on statement.id=(entry.value->>'id')::uuid
  ),'[]'::jsonb);
end; $$;

-- Match the surname against all enabled workers, including modern-login users
-- and workers who are not authorized to operate the statement app.
create or replace function public.flexcon_purchase_queue_complete(p_job_id uuid,p_lease_token uuid,p_header jsonb,p_items jsonb,p_warnings jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_job public.flexcon_purchase_statement_jobs;
  v_operation uuid;
  v_surname text;
  v_registered_recipient text;
begin
  perform pg_advisory_xact_lock(19661016,1);
  select * into v_job from public.flexcon_purchase_statement_jobs where id=p_job_id for update;
  if not found or v_job.status<>'processing' or v_job.lease_token is distinct from p_lease_token or v_job.lease_until<clock_timestamp() then return false; end if;
  if jsonb_typeof(p_header) is distinct from 'object' or jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_typeof(p_warnings) is distinct from 'array' then raise exception '読取結果が不正です。'; end if;
  if jsonb_array_length(p_items)=0 or exists(select 1 from jsonb_array_elements(p_items) item where jsonb_typeof(item)<>'object') then raise exception '読取明細がありません。'; end if;
  p_items := flexcon_queue_private.without_statement_package_type(p_items);
  if v_job.undo_operation_id is not null and to_regclass('flexcon_undo_private.heads') is not null then
    execute 'select h.operation_id from flexcon_undo_private.heads h join flexcon_undo_private.operations o on o.id=h.operation_id where h.worker_id=$1 and h.operation_id=$2 and o.undone_at is null'
      into v_operation using v_job.created_by_worker_id,v_job.undo_operation_id;
  end if;
  if v_operation is not null then
    perform set_config('flexcon_undo.operation',v_operation::text,true);
    perform set_config('flexcon_undo.worker',v_job.created_by_worker_id,true);
  end if;
  v_surname := regexp_replace(normalize(coalesce(p_header->>'document_recipient',''),NFKC),'[[:space:]]','','g');
  if v_surname <> '' then
    select case when count(*) = 1 then min(w.worker_name) end into v_registered_recipient
      from public.workers w join business_private.users u using(worker_id)
      cross join lateral (
        select btrim(regexp_replace(normalize(w.worker_name,NFKC),'[[:space:]]+',' ','g')) as name
      ) registered
      where w.active and u.enabled and (
        split_part(registered.name,' ',1) = v_surname
        or (strpos(registered.name,' ') = 0
          and (v_surname collate "C") ~ '^[一-龯々ぁ-んァ-ヶー]{1,6}$'
          and starts_with(registered.name,v_surname)));
  end if;
  if v_registered_recipient is null then
    p_warnings := p_warnings || jsonb_build_array('担当者をユーザー管理で特定できません。原画像を確認してください。');
  end if;
  update public.flexcon_purchase_statement_drafts
    set header=(p_header - 'document_recipient') || jsonb_build_object('recipient',coalesce(v_registered_recipient,v_surname)),
        items=p_items,reading_warnings=p_warnings,updated_at=clock_timestamp()
    where id=v_job.id and confirmed_at is null;
  if not found then return false; end if;
  if v_operation is not null then
    perform set_config('flexcon_undo.operation','',true);
    perform set_config('flexcon_undo.worker','',true);
  end if;
  update public.flexcon_purchase_statement_jobs set status='succeeded',finished_at=clock_timestamp(),updated_at=clock_timestamp(),lease_token=null,lease_until=null,last_error='' where id=v_job.id;
  perform flexcon_queue_private.dispatch();
  return true;
end; $$;

notify pgrst,'reload schema';
commit;
