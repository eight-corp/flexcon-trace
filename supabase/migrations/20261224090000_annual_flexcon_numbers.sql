begin;

create unique index flexcon_inspection_flexcons_legacy_no_unique
  on public.flexcon_inspection_flexcons(authorization_id, flexcon_no) where fiscal_year < 9;
create unique index flexcon_inspection_flexcons_annual_no_unique
  on public.flexcon_inspection_flexcons(authorization_id, fiscal_year, flexcon_no) where fiscal_year >= 9;
drop index public.flexcon_inspection_flexcons_authorization_no_unique;

-- Update both the current and legacy add entry points without replacing their undo wrappers.
do $migration$
declare
  entry record;
  definition text;
  year_arg text;
  updated integer := 0;
begin
  for entry in
    select oid, prosrc from pg_proc
    where pronamespace = 'public'::regnamespace
      and prosrc ~* 'max\((flexcon\.)?flexcon_no\)'
      and prosrc like '%flexcon_inspection_flexcons%'
      and ('p_fiscal_year' = any(proargnames) or prosrc like '%v_fiscal_year integer%')
  loop
    year_arg := case when entry.prosrc like '%v_fiscal_year integer%' then 'v_fiscal_year' else 'p_fiscal_year' end;
    definition := pg_get_functiondef(entry.oid);
    definition := regexp_replace(definition,
      '(max\((flexcon\.)?flexcon_no\)[^;]+where (flexcon\.)?authorization_id = (p|v)_authorization_id)',
      '\1 and (case when ' || year_arg || ' >= 9 then fiscal_year = ' || year_arg || ' else fiscal_year < 9 end)', 'gi');
    if definition = pg_get_functiondef(entry.oid) then
      raise exception '採番の年度条件を追加できませんでした: %', entry.oid::regprocedure;
    end if;
    definition := replace(definition, '''0000'' || lpad(v_authorization_no',
      '(case when ' || year_arg || ' >= 9 then (' || year_arg || ' + 2018)::text else ''0000'' end) || lpad(v_authorization_no');
    execute definition;
    updated := updated + 1;
  end loop;
  if updated = 0 then raise exception '採番処理が見つかりません。'; end if;
end
$migration$;

do $migration$
declare definition text;
begin
  definition := pg_get_functiondef('public.flexcon_save_inspection_flexcon(text,uuid,uuid,integer,date,date,text,text,integer,text,integer,text,text,numeric)'::regprocedure);
  execute replace(definition, 'when v_record_kind = ''bulk'' then', 'when v_record_kind = ''bulk'' and p_fiscal_year < 9 then');
end
$migration$;

-- Yearless codes remain valid for older records only.
do $migration$
declare definition text;
begin
  definition := pg_get_functiondef('public.flexcon_inspection_result_for_lot(text)'::regprocedure);
  execute replace(definition, 'or (char_length(flexcon.lot_number) = 11', 'or (flexcon.fiscal_year < 9 and char_length(flexcon.lot_number) = 11');
end
$migration$;

notify pgrst, 'reload schema';
commit;
