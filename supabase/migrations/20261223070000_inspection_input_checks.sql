begin;

alter table public.flexcon_inspection_flexcons add column input_checked boolean not null default false;
alter table public.flexcon_inspection_paper_bags add column input_checked boolean not null default false;

-- Preserve the shape of inspection snapshots created before the new column.
update flexcon_undo_private.events
set before_row = before_row || '{"input_checked":false}'::jsonb,
    after_row = after_row || '{"input_checked":false}'::jsonb
where table_name in ('flexcon_inspection_flexcons','flexcon_inspection_paper_bags');

create function public.flexcon_set_inspection_input_check(
  p_worker_id text, p_detail_kind text, p_detail_id uuid, p_checked boolean
) returns void language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  if p_checked is null then raise exception '確認状態を指定してください。'; end if;
  case p_detail_kind
    when 'flexcon' then
      update public.flexcon_inspection_flexcons set input_checked = p_checked where id = p_detail_id;
    when 'paper' then
      update public.flexcon_inspection_paper_bags set input_checked = p_checked where id = p_detail_id;
    else raise exception '明細の種別が無効です。';
  end case;
  if not found then raise exception '検査明細が見つかりません。'; end if;
end;
$$;

revoke all on function public.flexcon_set_inspection_input_check(text,text,uuid,boolean) from public;
grant execute on function public.flexcon_set_inspection_input_check(text,text,uuid,boolean) to anon, authenticated;
notify pgrst, 'reload schema';
commit;
