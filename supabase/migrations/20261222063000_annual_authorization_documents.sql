begin;

create table public.flexcon_authorization_annual_receipts (
  authorization_id uuid not null references public.flexcon_authorizations(id) on delete cascade,
  reporting_year integer not null check (reporting_year between 2019 and 2100),
  authorization_received boolean not null default false,
  seed_purchase_slip boolean not null default false,
  farming_plan boolean not null default false,
  primary key (authorization_id, reporting_year)
);
alter table public.flexcon_authorization_annual_receipts enable row level security;
revoke all on public.flexcon_authorization_annual_receipts from public, anon, authenticated;

insert into public.flexcon_authorization_annual_receipts
select id, 2026, coalesce(authorization_received,false), coalesce(seed_purchase_slip,false), coalesce(farming_plan,false)
from public.flexcon_authorizations;

alter table public.flexcon_inspection_document_prints add column reporting_year integer not null default 2026 check (reporting_year between 2019 and 2100);
alter table public.flexcon_inspection_document_prints drop constraint flexcon_inspection_document_prints_pkey;
alter table public.flexcon_inspection_document_prints add primary key (authorization_id, reporting_year, document_kind);
alter table public.flexcon_inspection_document_prints alter column reporting_year drop default;

create function public.flexcon_list_authorization_annual_receipts(p_worker_id text, p_reporting_year integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  return coalesce((select jsonb_object_agg(authorization_id, jsonb_build_object(
    'authorization_received', authorization_received, 'seed_purchase_slip',seed_purchase_slip,'farming_plan',farming_plan))
    from public.flexcon_authorization_annual_receipts where reporting_year=p_reporting_year), '{}'::jsonb);
end;
$$;

create function public.flexcon_set_authorization_flag(p_worker_id text, p_authorization_id uuid, p_field text, p_checked boolean, p_reporting_year integer)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  if p_field is null or p_field not in ('authorization_received','seed_purchase_slip','farming_plan') or p_checked is null then
    raise exception 'チェック項目または設定値が無効です。';
  end if;
  execute format('insert into public.flexcon_authorization_annual_receipts (authorization_id,reporting_year,%1$I) values ($1,$2,$3) on conflict (authorization_id,reporting_year) do update set %1$I=excluded.%1$I',p_field)
    using p_authorization_id,p_reporting_year,p_checked;
end;
$$;

create function public.flexcon_add_authorization(
  p_worker_id text, p_authorization_no text, p_full_name text,
  p_seed_purchase_slip boolean, p_farming_plan boolean, p_authorization_received boolean,
  p_reporting_year integer, p_address text, p_prefecture text, p_municipality text,
  p_phone text,p_crop_type text,p_feed_rice_variety text,p_notes text
) returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_id uuid;
begin
  v_id := public.flexcon_add_authorization(p_worker_id,p_authorization_no,p_full_name,false,false,false,
    p_address,p_prefecture,p_municipality,p_phone,p_crop_type,p_feed_rice_variety,p_notes);
  if p_reporting_year is not null then
    insert into public.flexcon_authorization_annual_receipts values(v_id,p_reporting_year,p_authorization_received,p_seed_purchase_slip,p_farming_plan);
  end if;
  return v_id;
end;
$$;

create function public.flexcon_update_authorization(
  p_worker_id text,p_authorization_id uuid,p_authorization_no text,p_full_name text,
  p_seed_purchase_slip boolean,p_farming_plan boolean,p_authorization_received boolean,
  p_reporting_year integer,p_address text,p_prefecture text,p_municipality text,
  p_phone text,p_crop_type text,p_feed_rice_variety text,p_notes text
) returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_old public.flexcon_authorizations%rowtype;
begin
  select * into v_old from public.flexcon_authorizations where id=p_authorization_id for update;
  perform public.flexcon_update_authorization(p_worker_id,p_authorization_id,p_authorization_no,p_full_name,
    v_old.seed_purchase_slip,v_old.farming_plan,v_old.authorization_received,
    p_address,p_prefecture,p_municipality,p_phone,p_crop_type,p_feed_rice_variety,p_notes);
  if p_reporting_year is not null then
    insert into public.flexcon_authorization_annual_receipts values(p_authorization_id,p_reporting_year,p_authorization_received,p_seed_purchase_slip,p_farming_plan)
    on conflict (authorization_id,reporting_year) do update set
      authorization_received=excluded.authorization_received, seed_purchase_slip=excluded.seed_purchase_slip,farming_plan=excluded.farming_plan;
  end if;
end;
$$;

create function public.flexcon_import_authorizations(p_worker_id text,p_records jsonb,p_reporting_year integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_result jsonb;
begin
  if p_reporting_year is null then raise exception '年度を選択してください。'; end if;
  v_result := public.flexcon_import_authorizations(p_worker_id,
    (select jsonb_agg(value - 'seed_purchase_slip' - 'farming_plan' - 'authorization_received') from jsonb_array_elements(p_records)));
  insert into public.flexcon_authorization_annual_receipts as r(authorization_id,reporting_year,seed_purchase_slip,farming_plan)
  select a.id,p_reporting_year,coalesce((value->>'seed_purchase_slip')::boolean,false),coalesce((value->>'farming_plan')::boolean,false)
  from jsonb_array_elements(p_records) s(value)
  join public.flexcon_authorizations a on a.authorization_no=btrim(s.value->>'authorization_no')
  where jsonb_typeof(value->'seed_purchase_slip')='boolean' or jsonb_typeof(value->'farming_plan')='boolean'
  on conflict(authorization_id,reporting_year) do update set
    seed_purchase_slip=coalesce((select (s.value->>'seed_purchase_slip')::boolean from jsonb_array_elements(p_records) s(value) join public.flexcon_authorizations a on a.authorization_no=btrim(s.value->>'authorization_no') where a.id=r.authorization_id),r.seed_purchase_slip),
    farming_plan=coalesce((select (s.value->>'farming_plan')::boolean from jsonb_array_elements(p_records) s(value) join public.flexcon_authorizations a on a.authorization_no=btrim(s.value->>'authorization_no') where a.id=r.authorization_id),r.farming_plan);
  return v_result;
end;
$$;

create function public.flexcon_inspection_document_print_status(p_worker_id text,p_authorization_id uuid,p_reporting_year integer,p_printed_document text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  if p_printed_document is not null then
    insert into public.flexcon_inspection_document_prints as s(authorization_id,reporting_year,document_kind,print_count,last_printed_at,last_printed_by_worker_id)
    values(p_authorization_id,p_reporting_year,p_printed_document,1,now(),p_worker_id)
    on conflict (authorization_id,reporting_year,document_kind) do update set print_count=s.print_count+1,last_printed_at=excluded.last_printed_at,last_printed_by_worker_id=excluded.last_printed_by_worker_id;
  end if;
  return coalesce((select jsonb_object_agg(document_kind,print_count) from public.flexcon_inspection_document_prints where authorization_id=p_authorization_id and reporting_year=p_reporting_year),'{}'::jsonb);
end;
$$;

create function public.flexcon_list_inspection_document_print_status(p_worker_id text,p_reporting_year integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.flexcon_require_active_worker(p_worker_id);
  return coalesce((select jsonb_object_agg(authorization_id,counts) from (
    select authorization_id,jsonb_object_agg(document_kind,print_count) counts
    from public.flexcon_inspection_document_prints where reporting_year=p_reporting_year group by authorization_id) d),'{}'::jsonb);
end;
$$;

-- Older pages continue to read and write the current reporting year.
create or replace function public.flexcon_inspection_document_print_status(p_worker_id text,p_authorization_id uuid,p_printed_document text default null)
returns jsonb language sql security definer set search_path = pg_catalog, public as $$
  select public.flexcon_inspection_document_print_status(p_worker_id,p_authorization_id,
    extract(year from (now() at time zone 'Asia/Tokyo' - interval '8 months'))::int,p_printed_document);
$$;
create or replace function public.flexcon_list_inspection_document_print_status(p_worker_id text)
returns jsonb language sql security definer set search_path = pg_catalog, public as $$
  select public.flexcon_list_inspection_document_print_status(p_worker_id,extract(year from (now() at time zone 'Asia/Tokyo' - interval '8 months'))::int);
$$;

revoke all on function public.flexcon_list_authorization_annual_receipts(text,integer),
public.flexcon_set_authorization_flag(text,uuid,text,boolean,integer),
public.flexcon_add_authorization(text,text,text,boolean,boolean,boolean,integer,text,text,text,text,text,text,text),
public.flexcon_update_authorization(text,uuid,text,text,boolean,boolean,boolean,integer,text,text,text,text,text,text,text),
public.flexcon_import_authorizations(text,jsonb,integer),
public.flexcon_inspection_document_print_status(text,uuid,integer,text),
public.flexcon_list_inspection_document_print_status(text,integer) from public;
grant execute on function public.flexcon_list_authorization_annual_receipts(text,integer),
public.flexcon_set_authorization_flag(text,uuid,text,boolean,integer),
public.flexcon_add_authorization(text,text,text,boolean,boolean,boolean,integer,text,text,text,text,text,text,text),
public.flexcon_update_authorization(text,uuid,text,text,boolean,boolean,boolean,integer,text,text,text,text,text,text,text),
public.flexcon_import_authorizations(text,jsonb,integer),
public.flexcon_inspection_document_print_status(text,uuid,integer,text),
public.flexcon_list_inspection_document_print_status(text,integer) to anon, authenticated;
notify pgrst,'reload schema';
commit;
