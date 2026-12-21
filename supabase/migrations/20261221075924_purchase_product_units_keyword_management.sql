begin;

alter table public.flexcon_purchase_statement_master_values
  add column if not exists unit text not null default '';
alter table public.flexcon_purchase_inventory_master
  add column if not exists is_scrap_rice boolean not null default false;
update public.flexcon_purchase_inventory_master set is_scrap_rice = true where scrap_type_product_id is not null;

-- Existing undo snapshots need the same default values as the expanded rows.
update flexcon_undo_private.events set
  before_row = case when before_row is not null then before_row || jsonb_build_object('unit', '') end,
  after_row = case when after_row is not null then after_row || jsonb_build_object('unit', '') end
where table_name = 'flexcon_purchase_statement_master_values';
update flexcon_undo_private.events set
  before_row = case when before_row is not null then before_row || jsonb_build_object('is_scrap_rice', before_row->>'scrap_type_product_id' is not null) end,
  after_row = case when after_row is not null then after_row || jsonb_build_object('is_scrap_rice', after_row->>'scrap_type_product_id' is not null) end
where table_name = 'flexcon_purchase_inventory_master';

create or replace function public.flexcon_list_purchase_statement_master(p_worker_id text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'viewer');
  perform public.flexcon_require_active_worker(p_worker_id);
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', value.id, 'value_type', value.value_type, 'name', value.name,
    'recipient_surname', value.recipient_surname, 'active', value.active, 'sort_order', value.sort_order,
    'product_category_id', value.product_category_id, 'product_category_name', category.name,
    'is_variety_rice', value.is_variety_rice, 'unit', value.unit
  ) order by value.value_type, value.sort_order, value.name)
  from public.flexcon_purchase_statement_master_values value
  left join public.flexcon_purchase_statement_master_values category
    on category.id = value.product_category_id and category.value_type = 'category'), '[]'::jsonb);
end; $$;

create or replace function public.flexcon_list_purchase_inventory_master(p_worker_id text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'viewer');
  return coalesce((select jsonb_agg(entry.value || jsonb_build_object('is_scrap_rice', item.is_scrap_rice) order by entry.position)
    from jsonb_array_elements(public.flexcon_list_purchase_inventory_master_internal(p_worker_id)) with ordinality entry(value, position)
    join public.flexcon_purchase_inventory_master item on item.id = (entry.value->>'id')::uuid), '[]'::jsonb);
end; $$;

create or replace function public.flexcon_save_purchase_statement_product(
  p_worker_id text, p_name text, p_product_category_id uuid, p_is_variety_rice boolean, p_unit text
)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_id uuid; v_root boolean;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'admin');
  if char_length(coalesce(p_unit,'')) > 30 then raise exception '単位は30文字以内で入力してください。'; end if;
  v_root := flexcon_undo_private.prepare(p_worker_id, 'flexcon_save_purchase_statement_master', 'purchase_statements');
  v_id := public.flexcon_save_purchase_statement_master(p_worker_id, null, 'product', p_name, p_product_category_id, p_is_variety_rice);
  update public.flexcon_purchase_statement_master_values set unit = btrim(coalesce(p_unit,'')) where id = v_id;
  if v_root then perform flexcon_undo_private.finish(); end if;
  return v_id;
end; $$;

create or replace function public.flexcon_save_purchase_statement_product_group(p_worker_id text, p_items jsonb)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_root boolean;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'admin');
  if exists(select 1 from jsonb_to_recordset(p_items) item(unit text) where char_length(coalesce(item.unit,'')) > 30)
    then raise exception '単位は30文字以内で入力してください。'; end if;
  v_root := flexcon_undo_private.prepare(p_worker_id, 'flexcon_save_purchase_statement_master_group', 'purchase_statements');
  perform public.flexcon_save_purchase_statement_master_group(p_worker_id, 'product', p_items);
  update public.flexcon_purchase_statement_master_values value set unit = btrim(coalesce(item.unit,''))
    from jsonb_to_recordset(p_items) item(id uuid, unit text) where value.id = item.id and value.value_type = 'product';
  if v_root then perform flexcon_undo_private.finish(); end if;
end; $$;

create or replace function public.flexcon_save_purchase_inventory_item(
  p_worker_id text, p_item_id uuid, p_name text, p_inventory_product_id uuid, p_is_scrap_rice boolean, p_statement_keywords text[]
)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_id uuid; v_root boolean; v_legacy_scrap uuid;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'admin');
  v_root := flexcon_undo_private.prepare(p_worker_id, 'flexcon_save_purchase_inventory_master', 'purchase_statements');
  if p_is_scrap_rice then
    select scrap_type_product_id into v_legacy_scrap from public.flexcon_purchase_inventory_master where id = p_item_id;
  end if;
  v_id := public.flexcon_save_purchase_inventory_master(p_worker_id, p_item_id, p_name, p_inventory_product_id, v_legacy_scrap, p_statement_keywords);
  update public.flexcon_purchase_inventory_master set is_scrap_rice = coalesce(p_is_scrap_rice,false) where id = v_id;
  if v_root then perform flexcon_undo_private.finish(); end if;
  return v_id;
end; $$;

create or replace function public.flexcon_reorder_purchase_inventory_items(p_worker_id text, p_item_ids uuid[])
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_count integer; v_root boolean;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'admin');
  v_root := flexcon_undo_private.prepare(p_worker_id, 'flexcon_save_purchase_inventory_master_group', 'purchase_statements');
  select count(*) into v_count from public.flexcon_purchase_inventory_master;
  if cardinality(p_item_ids) is distinct from v_count
    or (select count(distinct id) from unnest(p_item_ids) id) <> v_count
    or exists (select 1 from unnest(p_item_ids) supplied(id) where not exists (select 1 from public.flexcon_purchase_inventory_master item where item.id = supplied.id))
  then raise exception '保存対象が現在の仕入商品と一致しません。再読込してください。'; end if;
  update public.flexcon_purchase_inventory_master item set sort_order = supplied.position
    from unnest(p_item_ids) with ordinality supplied(id, position) where item.id = supplied.id and item.sort_order <> supplied.position;
  if v_root then perform flexcon_undo_private.finish(); end if;
end; $$;

-- Only the queue worker can read the authoritative keyword rules during analysis.
create or replace function public.flexcon_purchase_statement_keyword_rules()
returns jsonb language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', item.name, 'keywords', item.statement_keywords) order by item.sort_order), '[]'::jsonb)
  from public.flexcon_purchase_inventory_master item
  join public.flexcon_purchase_statement_master_values product on product.id = item.inventory_product_id
  where product.value_type = 'product' and product.active;
$$;

revoke all on function public.flexcon_save_purchase_statement_product(text,text,uuid,boolean,text) from public;
revoke all on function public.flexcon_save_purchase_statement_product_group(text,jsonb) from public;
revoke all on function public.flexcon_save_purchase_inventory_item(text,uuid,text,uuid,boolean,text[]) from public;
revoke all on function public.flexcon_reorder_purchase_inventory_items(text,uuid[]) from public;
revoke all on function public.flexcon_purchase_statement_keyword_rules() from public, anon, authenticated;
grant execute on function public.flexcon_save_purchase_statement_product(text,text,uuid,boolean,text) to anon, authenticated;
grant execute on function public.flexcon_save_purchase_statement_product_group(text,jsonb) to anon, authenticated;
grant execute on function public.flexcon_save_purchase_inventory_item(text,uuid,text,uuid,boolean,text[]) to anon, authenticated;
grant execute on function public.flexcon_reorder_purchase_inventory_items(text,uuid[]) to anon, authenticated;
do $$ begin
  if exists(select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.flexcon_purchase_statement_keyword_rules() to service_role;
  end if;
end; $$;

notify pgrst, 'reload schema';
commit;
