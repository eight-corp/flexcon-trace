begin;

-- Enforce the business rule when a statement is confirmed or edited.
-- OCR drafts may remain incomplete while their original image is checked.
do $migration$
declare
  definition text;
  updated text;
  validation text := $check$
  declare
    v_invoice text := btrim(normalize(coalesce(p_header->>'invoice_number',''), NFKC));
  begin
    if v_invoice ~ '^(なし|無し|未登録|未記載|空欄|[-ー―]+)$' then v_invoice := ''; end if;
    if v_invoice = '' then
      if not exists(select 1 from jsonb_array_elements(p_items) item where btrim(item->>'product_name')='免税') then
        raise exception 'インボイス番号が空欄の仕切書は免税額の入力が必須です。原本の免税行を確認してください。';
      end if;
    else
      if length(regexp_replace(v_invoice,'[^0-9]','','g')) <> 13 then
        raise exception 'インボイス番号の数字が13桁あることを確認してください。';
      end if;
      if exists(select 1 from jsonb_array_elements(p_items) item where btrim(item->>'product_name')='免税') then
        raise exception 'インボイス番号がある仕切書に免税明細が含まれています。原本を確認してください。';
      end if;
    end if;
  end;
$check$;
begin
  definition := pg_get_functiondef('public.flexcon_save_purchase_statement_internal(text,uuid,text,jsonb,jsonb)'::regprocedure);
  updated := regexp_replace(definition,$pattern$\mif[[:space:]]+p_statement_id[[:space:]]+is[[:space:]]+null[[:space:]]+then\M$pattern$,
    validation || chr(10) || '  if p_statement_id is null then','i');
  if updated = definition then raise exception '仕切書の免税必須条件を更新できませんでした。'; end if;
  execute updated;
end;
$migration$;

notify pgrst,'reload schema';
commit;
