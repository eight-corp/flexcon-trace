begin;

create or replace function public.flexcon_list_purchase_inventory_master(p_worker_id text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'viewer');
  return coalesce((
    select jsonb_agg(entry.value || jsonb_build_object(
      'is_scrap_rice', product.is_variety_rice,
      'unit', product.unit
    ) order by entry.position)
    from jsonb_array_elements(public.flexcon_list_purchase_inventory_master_internal(p_worker_id)) with ordinality entry(value, position)
    join public.flexcon_purchase_statement_master_values product
      on product.id = (entry.value->>'inventory_product_id')::uuid and product.value_type = 'product'
  ), '[]'::jsonb);
end; $$;

-- Accept the former flag for older clients, but derive the classification from the inventory product.
create or replace function public.flexcon_save_purchase_inventory_item(
  p_worker_id text, p_item_id uuid, p_name text, p_inventory_product_id uuid,
  p_is_scrap_rice boolean default null, p_statement_keywords text[] default null
)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_id uuid; v_root boolean; v_scrap boolean;
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id, 'admin');
  select is_variety_rice into v_scrap
    from public.flexcon_purchase_statement_master_values
    where id = p_inventory_product_id and value_type = 'product';
  v_root := flexcon_undo_private.prepare(p_worker_id, 'flexcon_save_purchase_inventory_master', 'purchase_statements');
  v_id := public.flexcon_save_purchase_inventory_master(
    p_worker_id, p_item_id, p_name, p_inventory_product_id,
    case when v_scrap then p_inventory_product_id else null end, p_statement_keywords
  );
  update public.flexcon_purchase_inventory_master set is_scrap_rice = coalesce(v_scrap, false) where id = v_id;
  if v_root then perform flexcon_undo_private.finish(); end if;
  return v_id;
end; $$;

notify pgrst, 'reload schema';
commit;
