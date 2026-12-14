begin;

create or replace function public.flexcon_set_authorization_flag(
  p_worker_id text,
  p_authorization_id uuid,
  p_field text,
  p_checked boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  perform public.flexcon_require_active_worker(p_worker_id);

  if p_field is null or p_field not in (
    'authorization_received', 'seed_purchase_slip', 'farming_plan'
  ) or p_checked is null then
    raise exception 'チェック項目または設定値が無効です。';
  end if;

  execute format(
    'update public.flexcon_authorizations set %I = $1, updated_at = now() where id = $2',
    p_field
  ) using p_checked, p_authorization_id;

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception '委任状情報が見つかりません。';
  end if;
end;
$$;

revoke all on function public.flexcon_set_authorization_flag(text, uuid, text, boolean) from public;
grant execute on function public.flexcon_set_authorization_flag(text, uuid, text, boolean) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
