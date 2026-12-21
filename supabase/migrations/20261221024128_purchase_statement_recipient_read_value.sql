begin;

-- Keep the OCR surname only in the access-controlled review warning when matching fails.
do $migration$
declare
  definition text;
  updated text;
begin
  definition := pg_get_functiondef('public.flexcon_purchase_queue_complete(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure);
  updated := replace(definition,
    $old$p_warnings := p_warnings || jsonb_build_array('担当者の名字を担当者マスタで特定できません。原画像を確認してください。');$old$,
    $new$p_warnings := p_warnings || jsonb_build_array(
      '担当者の名字を担当者マスタで特定できません。AI読取値：' ||
      case when v_surname = '' then '判読不能（空欄）'
        else '「' || left(btrim(regexp_replace(p_header->>'document_recipient', '[[:cntrl:]]', ' ', 'g')), 60) || '」' end ||
      '。原画像を確認してください。');$new$);
  if updated = definition then raise exception '担当者の読取値を確認事項に追加できませんでした。'; end if;
  execute updated;
end;
$migration$;

notify pgrst,'reload schema';
commit;
