begin;

-- Both a direct edit and replacement during confirmation use this routine.
-- The null-ID insert path remains available to operators confirming a draft.
do $migration$
declare
  definition text;
  updated text;
begin
  definition := pg_get_functiondef('public.flexcon_save_purchase_statement_internal(text,uuid,text,jsonb,jsonb)'::regprocedure);
  updated := regexp_replace(definition,$pattern$\mbegin\M$pattern$,
    'begin' || chr(10) ||
    '  if p_statement_id is not null then' || chr(10) ||
    '    perform public.flexcon_set_purchase_statement_scope(p_worker_id, ''admin'');' || chr(10) ||
    '  end if;','i');
  if updated = definition then raise exception '仕切書の編集権限を更新できませんでした。'; end if;
  execute updated;

  -- Image attachment is also a change to a confirmed document. Keep the
  -- draft uploader and existing undo bookkeeping unchanged.
  if to_regprocedure('public.flexcon_attach_purchase_statement_image(text,uuid,text)') is not null then
    definition := pg_get_functiondef('public.flexcon_attach_purchase_statement_image(text,uuid,text)'::regprocedure);
    updated := replace(definition,
      'if found then v_table := ''flexcon_purchase_statements'';',
      'if found then' || chr(10) ||
      '    perform business_private.require_app(''purchase_statements'', ''admin'', p_worker_id);' || chr(10) ||
      '    v_table := ''flexcon_purchase_statements'';');
    if updated = definition then raise exception '仕切書画像の編集権限を更新できませんでした。'; end if;
    execute updated;
  end if;
end;
$migration$;

notify pgrst,'reload schema';
commit;
