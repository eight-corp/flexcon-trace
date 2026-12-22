begin;

alter table public.flexcon_authorization_field_areas
  add column if not exists brand text not null default '';
alter table public.flexcon_authorization_field_areas
  drop constraint flexcon_authorization_field_areas_pkey,
  add primary key (authorization_id, fiscal_year, brand);

-- A legacy yearly area is assigned automatically only if its brand is unambiguous.
with brand_candidates as (
  select authorization_id, fiscal_year, btrim(brand) as brand from public.flexcon_inspection_flexcons
  union
  select authorization_id, fiscal_year, btrim(brand) from public.flexcon_inspection_paper_bags
  union
  select authorization_id, fiscal_year, btrim(unnest(brands)) from public.flexcon_authorization_planned_brands
), single_brands as (
  select authorization_id, fiscal_year, min(brand) as brand
  from brand_candidates where nullif(brand, '') is not null
  group by authorization_id, fiscal_year having count(distinct brand) = 1
)
update public.flexcon_authorization_field_areas as area
set brand = candidate.brand
from single_brands as candidate
where area.authorization_id = candidate.authorization_id
  and area.fiscal_year = candidate.fiscal_year and area.brand = '';

-- Keep the old signature available while older browser builds are still open.
create or replace function public.flexcon_save_authorization_field_area(
  p_worker_id text, p_authorization_id uuid, p_fiscal_year integer, p_region text, p_area_a numeric
)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  raise exception '画面を再読み込みし、銘柄ごとに圃場面積を設定してください。';
end;
$$;

create or replace function public.flexcon_save_authorization_brand_field_area(
  p_worker_id text, p_authorization_id uuid, p_fiscal_year integer,
  p_brand text, p_region text, p_area_a numeric, p_assign_legacy boolean default false
)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  if nullif(btrim(p_brand), '') is null or p_brand = '銘柄未設定' then
    raise exception '銘柄を指定してください。';
  end if;
  if p_assign_legacy then
    if exists (select 1 from public.flexcon_authorization_field_areas
      where authorization_id = p_authorization_id and fiscal_year = p_fiscal_year and brand = btrim(p_brand)) then
      raise exception '選択した銘柄には既に面積が設定されています。';
    end if;
    delete from public.flexcon_authorization_field_areas
    where authorization_id = p_authorization_id and fiscal_year = p_fiscal_year and brand = '';
    if not found then raise exception '割り当て待ちの面積がありません。'; end if;
  end if;
  insert into public.flexcon_authorization_field_areas(authorization_id, fiscal_year, brand, region, area_a)
  values (p_authorization_id, p_fiscal_year, btrim(p_brand), p_region, p_area_a)
  on conflict (authorization_id, fiscal_year, brand) do update
  set region = excluded.region, area_a = excluded.area_a;
end;
$$;

revoke all on function public.flexcon_save_authorization_brand_field_area(text, uuid, integer, text, text, numeric, boolean) from public, anon, authenticated;
grant execute on function public.flexcon_save_authorization_brand_field_area(text, uuid, integer, text, text, numeric, boolean) to anon, authenticated;
notify pgrst, 'reload schema';
commit;
