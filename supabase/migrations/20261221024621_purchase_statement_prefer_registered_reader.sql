begin;

-- Prefer the authenticated capture operator when their full name is in the active employee master.
do $migration$
declare
  definition text;
  updated text;
begin
  definition := pg_get_functiondef('public.flexcon_purchase_queue_complete(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure);
  updated := replace(definition,
    $old$if v_surname <> '' then$old$,
    $new$select case when count(*) = 1 then min(m.name) end into v_registered_recipient
    from public.flexcon_purchase_statement_master_values m
    where m.value_type = 'recipient' and m.active
      and regexp_replace(normalize(m.name,NFKC),'[[:space:]]','','g') =
          regexp_replace(normalize(v_job.created_by_worker_name,NFKC),'[[:space:]]','','g');
  if v_registered_recipient is null and v_surname <> '' then$new$);
  if updated = definition then raise exception '仕切書の担当者優先条件を更新できませんでした。'; end if;
  execute updated;
end;
$migration$;

notify pgrst,'reload schema';
commit;
