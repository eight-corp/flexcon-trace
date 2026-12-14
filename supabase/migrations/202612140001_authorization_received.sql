-- 委任状の受領状況を保存します。既存のRPCも引き続き使えます。
begin;

alter table public.flexcon_authorizations
  add column if not exists authorization_received boolean not null default false;

create or replace function public.flexcon_add_authorization(
  p_worker_id text,
  p_authorization_no text,
  p_full_name text,
  p_seed_purchase_slip boolean,
  p_farming_plan boolean,
  p_authorization_received boolean,
  p_address text default null,
  p_prefecture text default null,
  p_municipality text default null,
  p_phone text default null,
  p_crop_type text default null,
  p_feed_rice_variety text default null,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_authorization_id uuid;
begin
  v_authorization_id := public.flexcon_add_authorization(
    p_worker_id, p_authorization_no, p_full_name,
    p_seed_purchase_slip, p_farming_plan, p_address, p_prefecture,
    p_municipality, p_phone, p_crop_type, p_feed_rice_variety, p_notes
  );

  update public.flexcon_authorizations
  set authorization_received = coalesce(p_authorization_received, false)
  where id = v_authorization_id;

  return v_authorization_id;
end;
$$;

revoke all on function public.flexcon_add_authorization(text, text, text, boolean, boolean, boolean, text, text, text, text, text, text, text) from public;
grant execute on function public.flexcon_add_authorization(text, text, text, boolean, boolean, boolean, text, text, text, text, text, text, text) to anon, authenticated;

create or replace function public.flexcon_update_authorization(
  p_worker_id text,
  p_authorization_id uuid,
  p_authorization_no text,
  p_full_name text,
  p_seed_purchase_slip boolean,
  p_farming_plan boolean,
  p_authorization_received boolean,
  p_address text default null,
  p_prefecture text default null,
  p_municipality text default null,
  p_phone text default null,
  p_crop_type text default null,
  p_feed_rice_variety text default null,
  p_notes text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.flexcon_update_authorization(
    p_worker_id, p_authorization_id, p_authorization_no, p_full_name,
    p_seed_purchase_slip, p_farming_plan, p_address, p_prefecture,
    p_municipality, p_phone, p_crop_type, p_feed_rice_variety, p_notes
  );

  update public.flexcon_authorizations
  set authorization_received = coalesce(p_authorization_received, false)
  where id = p_authorization_id;
end;
$$;

revoke all on function public.flexcon_update_authorization(text, uuid, text, text, boolean, boolean, boolean, text, text, text, text, text, text, text) from public;
grant execute on function public.flexcon_update_authorization(text, uuid, text, text, boolean, boolean, boolean, text, text, text, text, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
