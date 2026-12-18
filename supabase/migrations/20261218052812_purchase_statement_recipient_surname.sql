begin;

alter table public.flexcon_purchase_statement_master_values
  add column if not exists recipient_surname text;

update public.flexcon_purchase_statement_master_values
set recipient_surname = case name
  when '小林遼平' then '小林'
  when '米田歩' then '米田'
  when '久保田智博' then '久保田'
  when '穐元史也' then '穐元'
end
where value_type = 'recipient' and name in ('小林遼平','米田歩','久保田智博','穐元史也')
  and recipient_surname is null;

CREATE OR REPLACE FUNCTION public.flexcon_list_purchase_statement_master(p_worker_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'viewer');
  perform public.flexcon_require_active_worker(p_worker_id);
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', value.id,
    'value_type', value.value_type,
    'name', value.name,
    'recipient_surname', value.recipient_surname,
    'active', value.active,
    'sort_order', value.sort_order,
    'product_category_id', value.product_category_id,
    'product_category_name', category.name,
    'is_variety_rice', value.is_variety_rice
  ) order by value.value_type, value.sort_order, value.name)
  from public.flexcon_purchase_statement_master_values as value
  left join public.flexcon_purchase_statement_master_values as category
    on category.id = value.product_category_id and category.value_type = 'category'), '[]'::jsonb);
end;
$function$
;

create or replace function public.flexcon_save_purchase_statement_recipient(
  p_worker_id text, p_name text, p_recipient_surname text
)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_id uuid;
  v_root boolean;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'admin');
  if nullif(btrim(p_recipient_surname),'') is null then raise exception '担当者の名字を入力してください。'; end if;
  v_root := flexcon_undo_private.prepare(p_worker_id, 'flexcon_save_purchase_statement_master', 'purchase_statements');
  v_id := public.flexcon_save_purchase_statement_master(p_worker_id, null, 'recipient', p_name, null, false);
  update public.flexcon_purchase_statement_master_values set recipient_surname = btrim(p_recipient_surname) where id = v_id;
  if v_root then perform flexcon_undo_private.finish(); end if;
  return v_id;
end; $$;

create or replace function public.flexcon_save_purchase_statement_recipient_group(
  p_worker_id text, p_items jsonb
)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_root boolean;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'admin');
  if exists (select 1 from jsonb_to_recordset(p_items) as item(recipient_surname text)
             where nullif(btrim(item.recipient_surname),'') is null) then
    raise exception '担当者の名字をすべて入力してください。';
  end if;
  v_root := flexcon_undo_private.prepare(p_worker_id, 'flexcon_save_purchase_statement_master_group', 'purchase_statements');
  perform public.flexcon_save_purchase_statement_master_group(p_worker_id, 'recipient', p_items);
  update public.flexcon_purchase_statement_master_values as value
  set recipient_surname = btrim(item.recipient_surname)
  from jsonb_to_recordset(p_items) as item(id uuid, recipient_surname text)
  where value.id = item.id and value.value_type = 'recipient';
  if v_root then perform flexcon_undo_private.finish(); end if;
end; $$;

revoke all on function public.flexcon_save_purchase_statement_recipient(text,text,text) from public;
revoke all on function public.flexcon_save_purchase_statement_recipient_group(text,jsonb) from public;
grant execute on function public.flexcon_save_purchase_statement_recipient(text,text,text) to anon, authenticated;
grant execute on function public.flexcon_save_purchase_statement_recipient_group(text,jsonb) to anon, authenticated;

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
    select case when count(*) = 1 then min(m.name) end into v_registered_recipient
      from public.flexcon_purchase_statement_master_values m
      where m.value_type = 'recipient' and m.active
        and regexp_replace(normalize(coalesce(m.recipient_surname,''),NFKC),'[[:space:]]','','g') = v_surname;
  end if;
  if v_registered_recipient is null then
    p_warnings := p_warnings || jsonb_build_array('担当者の名字を担当者マスタで特定できません。原画像を確認してください。');
  end if;
  update public.flexcon_purchase_statement_drafts
    set header=(p_header - 'document_recipient') || jsonb_build_object('recipient',coalesce(v_registered_recipient,'')),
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
