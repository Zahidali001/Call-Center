-- Project Scope Foundation (LOCAL FIRST)
-- Adds a new configuration layer without changing any existing operational table,
-- view, RPC, report, upload flow, or historical record.
--
-- Scope identity = Phase + Territory + Resource Type.
-- Example: P1 / LHR / BA is distinct from P1 / LHR / TMR.

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Dimension tables
-- -----------------------------------------------------------------------------
create table if not exists public.project_phases (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true,
  display_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_phases_code_not_blank check (length(trim(code)) > 0),
  constraint project_phases_code_uppercase check (code = upper(code))
);

create table if not exists public.territories (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true,
  display_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint territories_code_not_blank check (length(trim(code)) > 0),
  constraint territories_code_uppercase check (code = upper(code))
);

create table if not exists public.resource_types (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true,
  display_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint resource_types_code_not_blank check (length(trim(code)) > 0),
  constraint resource_types_code_uppercase check (code = upper(code))
);

-- -----------------------------------------------------------------------------
-- 2. Valid project combinations
-- -----------------------------------------------------------------------------
create table if not exists public.project_scopes (
  id uuid primary key default gen_random_uuid(),
  phase_id uuid not null references public.project_phases(id) on update cascade on delete restrict,
  territory_id uuid not null references public.territories(id) on update cascade on delete restrict,
  resource_type_id uuid not null references public.resource_types(id) on update cascade on delete restrict,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_scopes_unique_scope unique (phase_id, territory_id, resource_type_id)
);

create index if not exists idx_project_scopes_phase on public.project_scopes(phase_id);
create index if not exists idx_project_scopes_territory on public.project_scopes(territory_id);
create index if not exists idx_project_scopes_resource on public.project_scopes(resource_type_id);

-- -----------------------------------------------------------------------------
-- 3. BA identity and assignment history
-- -----------------------------------------------------------------------------
create table if not exists public.ba_master (
  id uuid primary key default gen_random_uuid(),
  ba_code text not null unique,
  ba_name text null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ba_master_code_not_blank check (length(trim(ba_code)) > 0),
  constraint ba_master_code_uppercase check (ba_code = upper(ba_code))
);

create table if not exists public.ba_scope_assignments (
  id uuid primary key default gen_random_uuid(),
  ba_id uuid not null references public.ba_master(id) on update cascade on delete restrict,
  scope_id uuid not null references public.project_scopes(id) on update cascade on delete restrict,
  effective_from date not null default current_date,
  effective_to date null,
  changed_by uuid null references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint ba_scope_assignment_valid_dates check (
    effective_to is null or effective_to >= effective_from
  )
);

create unique index if not exists uq_ba_scope_current_assignment
  on public.ba_scope_assignments(ba_id)
  where effective_to is null;

create index if not exists idx_ba_scope_assignments_scope
  on public.ba_scope_assignments(scope_id);

create index if not exists idx_ba_scope_assignments_effective
  on public.ba_scope_assignments(ba_id, effective_from, effective_to);

-- -----------------------------------------------------------------------------
-- 4. Exact user access: one row = one allowed Phase/Territory/Resource scope
--    Super Admin can continue to be treated as unrestricted by application logic.
-- -----------------------------------------------------------------------------
create table if not exists public.user_scope_access (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on update cascade on delete cascade,
  scope_id uuid not null references public.project_scopes(id) on update cascade on delete cascade,
  created_by uuid null references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint user_scope_access_unique unique (user_id, scope_id)
);

create index if not exists idx_user_scope_access_user
  on public.user_scope_access(user_id);

create index if not exists idx_user_scope_access_scope
  on public.user_scope_access(scope_id);

-- -----------------------------------------------------------------------------
-- 5. Updated-at trigger shared by configuration tables
-- -----------------------------------------------------------------------------
create or replace function public.touch_project_scope_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_project_phases_updated_at') then
    create trigger trg_project_phases_updated_at
      before update on public.project_phases
      for each row execute function public.touch_project_scope_updated_at();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_territories_updated_at') then
    create trigger trg_territories_updated_at
      before update on public.territories
      for each row execute function public.touch_project_scope_updated_at();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_resource_types_updated_at') then
    create trigger trg_resource_types_updated_at
      before update on public.resource_types
      for each row execute function public.touch_project_scope_updated_at();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_project_scopes_updated_at') then
    create trigger trg_project_scopes_updated_at
      before update on public.project_scopes
      for each row execute function public.touch_project_scope_updated_at();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_ba_master_updated_at') then
    create trigger trg_ba_master_updated_at
      before update on public.ba_master
      for each row execute function public.touch_project_scope_updated_at();
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 6. Readable scope/current-assignment views for admin UI and later filters
-- -----------------------------------------------------------------------------
create or replace view public.project_scope_options as
select
  s.id as scope_id,
  p.id as phase_id,
  p.code as phase_code,
  p.name as phase_name,
  t.id as territory_id,
  t.code as territory_code,
  t.name as territory_name,
  r.id as resource_type_id,
  r.code as resource_type_code,
  r.name as resource_type_name,
  s.is_active,
  p.is_active as phase_is_active,
  t.is_active as territory_is_active,
  r.is_active as resource_type_is_active
from public.project_scopes s
join public.project_phases p on p.id = s.phase_id
join public.territories t on t.id = s.territory_id
join public.resource_types r on r.id = s.resource_type_id;

create or replace view public.ba_current_scope as
select
  b.id as ba_id,
  b.ba_code,
  b.ba_name,
  b.is_active as ba_is_active,
  a.id as assignment_id,
  a.effective_from,
  s.scope_id,
  s.phase_code,
  s.phase_name,
  s.territory_code,
  s.territory_name,
  s.resource_type_code,
  s.resource_type_name
from public.ba_master b
left join public.ba_scope_assignments a
  on a.ba_id = b.id
 and a.effective_to is null
left join public.project_scope_options s
  on s.scope_id = a.scope_id;

-- -----------------------------------------------------------------------------
-- 7. Transactional master import used by the local admin API.
--    It creates missing dimensions/scopes, preserves BA history, and never touches
--    contacts_master / contacts_import_staging / existing reports.
-- -----------------------------------------------------------------------------
create or replace function public.import_project_master(
  p_rows jsonb,
  p_changed_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb;
  v_ba_code text;
  v_ba_name text;
  v_phase_code text;
  v_territory_code text;
  v_resource_code text;
  v_is_active boolean;
  v_effective_from date;
  v_phase_id uuid;
  v_territory_id uuid;
  v_resource_id uuid;
  v_scope_id uuid;
  v_ba_id uuid;
  v_current_assignment public.ba_scope_assignments%rowtype;
  v_imported integer := 0;
  v_changed integer := 0;
  v_unchanged integer := 0;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows)
  loop
    v_ba_code := upper(trim(coalesce(v_row->>'ba_code', '')));
    v_ba_name := nullif(trim(coalesce(v_row->>'ba_name', '')), '');
    v_phase_code := upper(trim(coalesce(v_row->>'phase_code', '')));
    v_territory_code := upper(trim(coalesce(v_row->>'territory_code', '')));
    v_resource_code := upper(trim(coalesce(v_row->>'resource_type_code', '')));
    v_is_active := coalesce((v_row->>'is_active')::boolean, true);
    v_effective_from := coalesce(nullif(v_row->>'effective_from', '')::date, current_date);

    if v_ba_code = '' or v_phase_code = '' or v_territory_code = '' or v_resource_code = '' then
      raise exception 'BA Code, Phase, Territory and Resource Type are mandatory';
    end if;

    insert into public.project_phases(code, name)
    values (v_phase_code, v_phase_code)
    on conflict (code) do nothing;
    select id into v_phase_id from public.project_phases where code = v_phase_code;

    insert into public.territories(code, name)
    values (v_territory_code, v_territory_code)
    on conflict (code) do nothing;
    select id into v_territory_id from public.territories where code = v_territory_code;

    insert into public.resource_types(code, name)
    values (v_resource_code, v_resource_code)
    on conflict (code) do nothing;
    select id into v_resource_id from public.resource_types where code = v_resource_code;

    insert into public.project_scopes(phase_id, territory_id, resource_type_id)
    values (v_phase_id, v_territory_id, v_resource_id)
    on conflict (phase_id, territory_id, resource_type_id) do update
      set is_active = true
    returning id into v_scope_id;

    insert into public.ba_master(ba_code, ba_name, is_active)
    values (v_ba_code, v_ba_name, v_is_active)
    on conflict (ba_code) do update
      set ba_name = coalesce(excluded.ba_name, public.ba_master.ba_name),
          is_active = excluded.is_active
    returning id into v_ba_id;

    select *
      into v_current_assignment
      from public.ba_scope_assignments
     where ba_id = v_ba_id
       and effective_to is null
     limit 1;

    if not v_is_active then
      if v_current_assignment.id is not null then
        update public.ba_scope_assignments
           set effective_to = greatest(v_current_assignment.effective_from, v_effective_from - 1)
         where id = v_current_assignment.id;
        v_changed := v_changed + 1;
      else
        v_unchanged := v_unchanged + 1;
      end if;
    elsif v_current_assignment.id is null then
      insert into public.ba_scope_assignments(ba_id, scope_id, effective_from, changed_by)
      values (v_ba_id, v_scope_id, v_effective_from, p_changed_by);
      v_changed := v_changed + 1;
    elsif v_current_assignment.scope_id = v_scope_id then
      v_unchanged := v_unchanged + 1;
    else
      -- If the new mapping starts on/before the current assignment's start date,
      -- treat it as a correction of the current assignment instead of creating
      -- overlapping historical date ranges.
      if v_effective_from <= v_current_assignment.effective_from then
        update public.ba_scope_assignments
           set scope_id = v_scope_id,
               effective_from = v_effective_from,
               changed_by = p_changed_by
         where id = v_current_assignment.id;
      else
        update public.ba_scope_assignments
           set effective_to = v_effective_from - 1
         where id = v_current_assignment.id;

        insert into public.ba_scope_assignments(ba_id, scope_id, effective_from, changed_by)
        values (v_ba_id, v_scope_id, v_effective_from, p_changed_by);
      end if;
      v_changed := v_changed + 1;
    end if;

    v_imported := v_imported + 1;
  end loop;

  return jsonb_build_object(
    'imported', v_imported,
    'changed', v_changed,
    'unchanged', v_unchanged
  );
end;
$$;

revoke all on function public.import_project_master(jsonb, uuid) from public;
revoke all on function public.import_project_master(jsonb, uuid) from anon;
revoke all on function public.import_project_master(jsonb, uuid) from authenticated;
grant execute on function public.import_project_master(jsonb, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 8. RLS: new configuration is isolated during rollout. The admin API uses the
--    service-role client. Later we will add scoped read policies/RPCs when the
--    existing Dashboard/Upload pages are connected.
-- -----------------------------------------------------------------------------
alter table public.project_phases enable row level security;
alter table public.territories enable row level security;
alter table public.resource_types enable row level security;
alter table public.project_scopes enable row level security;
alter table public.ba_master enable row level security;
alter table public.ba_scope_assignments enable row level security;
alter table public.user_scope_access enable row level security;

-- -----------------------------------------------------------------------------
-- 9. Initial known configuration only. P2 scopes are intentionally not guessed.
-- -----------------------------------------------------------------------------
insert into public.project_phases(code, name, display_order)
values
  ('P1', 'Phase 1', 10),
  ('P2', 'Phase 2', 20)
on conflict (code) do nothing;

insert into public.territories(code, name, display_order)
values
  ('LHR', 'Lahore', 10),
  ('KHI', 'Karachi', 20),
  ('ISB', 'Islamabad', 30),
  ('PSW', 'Peshawar', 40)
on conflict (code) do nothing;

insert into public.resource_types(code, name, display_order)
values
  ('BA', 'BA', 10),
  ('DE', 'DE', 20),
  ('TMR', 'TMR', 30)
on conflict (code) do nothing;

insert into public.project_scopes(phase_id, territory_id, resource_type_id)
select p.id, t.id, r.id
from public.project_phases p
cross join public.territories t
cross join public.resource_types r
where p.code = 'P1'
  and t.code = 'LHR'
  and r.code in ('BA', 'DE', 'TMR')
on conflict (phase_id, territory_id, resource_type_id) do nothing;
