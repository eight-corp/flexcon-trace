begin;

create table if not exists public.flexcon_authorization_planned_brands (
  authorization_id uuid not null references public.flexcon_authorizations(id) on delete cascade,
  fiscal_year integer not null check (fiscal_year between 1 and 99),
  brands text[] not null default '{}',
  primary key (authorization_id, fiscal_year)
);
alter table public.flexcon_authorization_planned_brands enable row level security;
revoke all on public.flexcon_authorization_planned_brands from public, anon, authenticated;

create or replace function public.flexcon_list_authorization_planned_brands(p_worker_id text, p_authorization_id uuid)
returns setof public.flexcon_authorization_planned_brands
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  return query select * from public.flexcon_authorization_planned_brands where authorization_id = p_authorization_id order by fiscal_year desc;
end;
$$;

create or replace function public.flexcon_save_authorization_planned_brands(
  p_worker_id text, p_authorization_id uuid, p_fiscal_year integer, p_brands text[]
)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_brands text[];
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  select coalesce(array_agg(distinct btrim(value) order by btrim(value)), '{}')
    into v_brands
    from unnest(p_brands) as value
    where nullif(btrim(value), '') is not null;
  if exists (
    select 1 from unnest(v_brands) as brand
    where not exists (
      select 1 from public.flexcon_inspection_options
      where option_type in ('brand', 'brand_aomori', 'brand_iwate') and name = brand
    ) and not exists (
      select 1 from public.flexcon_authorization_planned_brands
      where authorization_id = p_authorization_id and fiscal_year = p_fiscal_year and brand = any(brands)
    )
  ) then
    raise exception '銘柄マスタに登録された銘柄を選択してください。';
  end if;
  insert into public.flexcon_authorization_planned_brands(authorization_id, fiscal_year, brands)
  values (p_authorization_id, p_fiscal_year, v_brands)
  on conflict (authorization_id, fiscal_year) do update set brands = excluded.brands;
end;
$$;

revoke all on function public.flexcon_list_authorization_planned_brands(text, uuid),
  public.flexcon_save_authorization_planned_brands(text, uuid, integer, text[]) from public, anon, authenticated;
grant execute on function public.flexcon_list_authorization_planned_brands(text, uuid),
  public.flexcon_save_authorization_planned_brands(text, uuid, integer, text[]) to anon, authenticated;
notify pgrst, 'reload schema';
commit;
