begin;

alter table public.flexcon_purchase_statements
  add column if not exists storage_location_id uuid,
  add column if not exists storage_location_name text not null default '';

create or replace function flexcon_queue_private.require_confirmation_warehouse()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_location_id text := new.header->>'storage_location_id';
  v_location public.flexcon_purchase_statement_master_values%rowtype;
begin
  if v_location_id is null or v_location_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception '保管先倉庫を選択してください。';
  end if;
  select * into v_location from public.flexcon_purchase_statement_master_values
    where id=v_location_id::uuid and value_type='storage_location' and active
    for share;
  if not found then raise exception '有効な保管先倉庫を選択してください。'; end if;
  update public.flexcon_purchase_statements
    set storage_location_id=v_location.id,storage_location_name=v_location.name
    where id=new.confirmed_statement_id;
  return new;
end; $$;

revoke all on function flexcon_queue_private.require_confirmation_warehouse() from public,anon,authenticated;
create or replace trigger flexcon_statement_confirmation_warehouse
  before update of confirmed_at on public.flexcon_purchase_statement_drafts
  for each row when (old.confirmed_at is null and new.confirmed_at is not null)
  execute function flexcon_queue_private.require_confirmation_warehouse();

create or replace function public.flexcon_list_purchase_statements(p_worker_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id,'viewer');
  return coalesce((
    select jsonb_agg(entry.value || jsonb_build_object(
      'storage_location_id', statement.storage_location_id,
      'storage_location_name', statement.storage_location_name
    ) order by entry.position)
    from jsonb_array_elements(public.flexcon_list_purchase_statements_internal(p_worker_id)) with ordinality entry(value,position)
    join public.flexcon_purchase_statements statement on statement.id=(entry.value->>'id')::uuid
  ),'[]'::jsonb);
end; $$;

notify pgrst,'reload schema';
commit;
