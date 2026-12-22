begin;

create table if not exists public.flexcon_standard_yields (
  fiscal_year integer primary key check (fiscal_year between 1 and 99),
  tsugaru numeric(10,2) check (tsugaru > 0),
  nanbu numeric(10,2) check (nanbu > 0),
  iwate numeric(10,2) check (iwate > 0)
);

create table if not exists public.flexcon_authorization_field_areas (
  authorization_id uuid not null references public.flexcon_authorizations(id) on delete cascade,
  fiscal_year integer not null check (fiscal_year between 1 and 99),
  region text not null check (region in ('tsugaru','nanbu','iwate')),
  area_a numeric(12,2) not null check (area_a >= 0),
  primary key (authorization_id, fiscal_year)
);

alter table public.flexcon_standard_yields enable row level security;
alter table public.flexcon_authorization_field_areas enable row level security;
revoke all on public.flexcon_standard_yields, public.flexcon_authorization_field_areas from public, anon, authenticated;

create or replace function public.flexcon_list_standard_yields(p_worker_id text)
returns setof public.flexcon_standard_yields
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  return query select * from public.flexcon_standard_yields order by fiscal_year desc;
end;
$$;

create or replace function public.flexcon_save_standard_yield(
  p_worker_id text, p_fiscal_year integer, p_tsugaru numeric, p_nanbu numeric, p_iwate numeric
)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform public.flexcon_require_admin_worker(p_worker_id);
  insert into public.flexcon_standard_yields(fiscal_year, tsugaru, nanbu, iwate)
  values (p_fiscal_year, p_tsugaru, p_nanbu, p_iwate)
  on conflict (fiscal_year) do update set tsugaru = excluded.tsugaru, nanbu = excluded.nanbu, iwate = excluded.iwate;
end;
$$;

create or replace function public.flexcon_list_authorization_field_areas(p_worker_id text, p_authorization_id uuid)
returns setof public.flexcon_authorization_field_areas
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  return query select * from public.flexcon_authorization_field_areas where authorization_id = p_authorization_id order by fiscal_year desc;
end;
$$;

create or replace function public.flexcon_save_authorization_field_area(
  p_worker_id text, p_authorization_id uuid, p_fiscal_year integer, p_region text, p_area_a numeric
)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  insert into public.flexcon_authorization_field_areas(authorization_id, fiscal_year, region, area_a)
  values (p_authorization_id, p_fiscal_year, p_region, p_area_a)
  on conflict (authorization_id, fiscal_year) do update set region = excluded.region, area_a = excluded.area_a;
end;
$$;

revoke all on function public.flexcon_list_standard_yields(text),
  public.flexcon_save_standard_yield(text, integer, numeric, numeric, numeric),
  public.flexcon_list_authorization_field_areas(text, uuid),
  public.flexcon_save_authorization_field_area(text, uuid, integer, text, numeric) from public, anon, authenticated;
grant execute on function public.flexcon_list_standard_yields(text),
  public.flexcon_save_standard_yield(text, integer, numeric, numeric, numeric),
  public.flexcon_list_authorization_field_areas(text, uuid),
  public.flexcon_save_authorization_field_area(text, uuid, integer, text, numeric) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
