begin;

-- These RPCs already use the shared undo transaction and capture triggers.
insert into flexcon_undo_private.rpcs(function_name, argument_types, implementation_name, app_id)
values
  ('flexcon_save_purchase_statement_product', 'text, text, uuid, boolean, text', 'flexcon_save_purchase_statement_product', 'purchase_statements'),
  ('flexcon_save_purchase_statement_product_group', 'text, jsonb', 'flexcon_save_purchase_statement_product_group', 'purchase_statements'),
  ('flexcon_save_purchase_inventory_item', 'text, uuid, text, uuid, boolean, text[]', 'flexcon_save_purchase_inventory_item', 'purchase_statements'),
  ('flexcon_reorder_purchase_inventory_items', 'text, uuid[]', 'flexcon_reorder_purchase_inventory_items', 'purchase_statements')
on conflict (function_name, argument_types) do nothing;

commit;
