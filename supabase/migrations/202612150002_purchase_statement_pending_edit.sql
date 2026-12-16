begin;

create or replace function public.flexcon_save_pending_purchase_statement_internal(
  p_worker_id text, p_draft_id uuid, p_expected_updated_at timestamptz, p_header jsonb, p_items jsonb
)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_draft public.flexcon_purchase_statement_drafts%rowtype;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id,'operator');
  perform public.flexcon_require_active_worker(p_worker_id);
  if jsonb_typeof(p_header) is distinct from 'object' or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception '仕切書の入力内容が不正です。';
  end if;
  if jsonb_array_length(p_items)=0 or exists(select 1 from jsonb_array_elements(p_items) item where jsonb_typeof(item)<>'object') then
    raise exception '仕切書の明細がありません。';
  end if;
  select * into v_draft from public.flexcon_purchase_statement_drafts where id=p_draft_id for update;
  if not found or v_draft.confirmed_at is not null
    or exists(select 1 from public.flexcon_purchase_statement_jobs where id=p_draft_id and status<>'succeeded') then
    raise exception 'この仕切書は確認待ちではありません。一覧を再読込してください。';
  end if;
  if v_draft.header=p_header and v_draft.items=p_items then return; end if;
  if v_draft.updated_at is distinct from p_expected_updated_at then
    raise exception '別の操作でこの仕切書が更新されました。一覧から開き直してください。';
  end if;
  update public.flexcon_purchase_statement_drafts
    set header=p_header,items=p_items,updated_at=clock_timestamp()
    where id=p_draft_id;
end; $$;

create or replace function public.flexcon_save_pending_purchase_statement(
  p_worker_id text, p_draft_id uuid, p_expected_updated_at timestamptz, p_header jsonb, p_items jsonb
)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_root boolean;
begin
  v_root := flexcon_undo_private.prepare(p_worker_id,'flexcon_save_pending_purchase_statement','purchase_statements');
  perform public.flexcon_save_pending_purchase_statement_internal(p_worker_id,p_draft_id,p_expected_updated_at,p_header,p_items);
  if v_root then perform flexcon_undo_private.finish(); end if;
end; $$;

-- The existing five-argument endpoint remains available to earlier clients.
create or replace function public.flexcon_confirm_purchase_statement(
  p_worker_id text, p_draft_id uuid, p_header jsonb, p_items jsonb, p_replace_statement_id uuid,
  p_expected_updated_at timestamptz
)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_draft public.flexcon_purchase_statement_drafts%rowtype;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id,'operator');
  perform public.flexcon_require_active_worker(p_worker_id);
  perform pg_advisory_xact_lock(19661016,1);
  select * into v_draft from public.flexcon_purchase_statement_drafts where id=p_draft_id for update;
  if found and v_draft.confirmed_at is null and v_draft.updated_at is distinct from p_expected_updated_at then
    raise exception '別の操作でこの仕切書が更新されました。一覧から開き直してください。';
  end if;
  return public.flexcon_confirm_purchase_statement(p_worker_id,p_draft_id,p_header,p_items,p_replace_statement_id);
end; $$;

create or replace function public.flexcon_delete_pending_purchase_statement(
  p_worker_id text, p_draft_id uuid, p_expected_updated_at timestamptz
)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_draft public.flexcon_purchase_statement_drafts%rowtype; v_root boolean;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id,'operator');
  perform public.flexcon_require_active_worker(p_worker_id);
  v_root := flexcon_undo_private.prepare(p_worker_id,'flexcon_delete_pending_purchase_statement','purchase_statements');
  select * into v_draft from public.flexcon_purchase_statement_drafts where id=p_draft_id for update;
  if not found or v_draft.confirmed_at is not null
    or exists(select 1 from public.flexcon_purchase_statement_jobs where id=p_draft_id and status<>'succeeded') then
    raise exception 'この仕切書は確認待ちではありません。一覧を再読込してください。';
  end if;
  if v_draft.created_by_worker_id <> p_worker_id then
    perform public.flexcon_require_admin_worker(p_worker_id);
  end if;
  if v_draft.updated_at is distinct from p_expected_updated_at then
    raise exception '別の操作でこの仕切書が更新されました。一覧から開き直してください。';
  end if;
  delete from public.flexcon_purchase_statement_drafts where id=p_draft_id;
  if v_root then perform flexcon_undo_private.finish(); end if;
end; $$;

revoke all on function public.flexcon_save_pending_purchase_statement_internal(text,uuid,timestamptz,jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.flexcon_save_pending_purchase_statement(text,uuid,timestamptz,jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.flexcon_confirm_purchase_statement(text,uuid,jsonb,jsonb,uuid,timestamptz) from public,anon,authenticated;
revoke all on function public.flexcon_delete_pending_purchase_statement(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.flexcon_save_pending_purchase_statement(text,uuid,timestamptz,jsonb,jsonb) to anon,authenticated;
grant execute on function public.flexcon_confirm_purchase_statement(text,uuid,jsonb,jsonb,uuid,timestamptz) to anon,authenticated;
grant execute on function public.flexcon_delete_pending_purchase_statement(text,uuid,timestamptz) to anon,authenticated;
insert into flexcon_undo_private.rpcs(function_name,argument_types,implementation_name,app_id)
  values ('flexcon_save_pending_purchase_statement','text, uuid, timestamp with time zone, jsonb, jsonb',
          'flexcon_save_pending_purchase_statement_internal','purchase_statements')
  on conflict (function_name,argument_types) do nothing;
-- These entry points already participate in undo.
insert into flexcon_undo_private.rpcs(function_name,argument_types,implementation_name,app_id)
  values ('flexcon_confirm_purchase_statement','text, uuid, jsonb, jsonb, uuid, timestamp with time zone',
          'flexcon_confirm_purchase_statement','purchase_statements'),
         ('flexcon_delete_pending_purchase_statement','text, uuid, timestamp with time zone',
          'flexcon_delete_pending_purchase_statement','purchase_statements')
  on conflict (function_name,argument_types) do nothing;
notify pgrst,'reload schema';
commit;
