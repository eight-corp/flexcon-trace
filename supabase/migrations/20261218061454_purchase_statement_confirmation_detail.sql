begin;

create index if not exists flexcon_purchase_statement_drafts_confirmed_statement_idx
  on public.flexcon_purchase_statement_drafts (confirmed_statement_id, confirmed_at desc)
  where confirmed_at is not null;

create or replace function public.flexcon_list_purchase_statements(p_worker_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform public.flexcon_set_purchase_statement_scope(p_worker_id,'viewer');
  return coalesce((
    select jsonb_agg(entry.value || jsonb_build_object(
      'items',flexcon_queue_private.without_statement_package_type(entry.value->'items'),
      'storage_location_id',statement.storage_location_id,
      'storage_location_name',statement.storage_location_name,
      'confirmed_by_worker_name',confirmation.confirmed_by_worker_name,
      'confirmed_at',confirmation.confirmed_at
    ) order by entry.position)
    from jsonb_array_elements(public.flexcon_list_purchase_statements_internal(p_worker_id)) with ordinality entry(value,position)
    join public.flexcon_purchase_statements statement on statement.id=(entry.value->>'id')::uuid
    left join lateral (
      select draft.confirmed_by_worker_name, draft.confirmed_at
      from public.flexcon_purchase_statement_drafts draft
      where draft.confirmed_statement_id=statement.id and draft.confirmed_at is not null
      order by draft.confirmed_at desc, draft.id desc
      limit 1
    ) confirmation on true
  ),'[]'::jsonb);
end; $$;

notify pgrst,'reload schema';
commit;
