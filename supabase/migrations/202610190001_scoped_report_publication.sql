-- Keep Beat publication independent from the rest of the project.
begin;

alter table public.report_publications
  add column if not exists report_scope text not null default 'regular';

alter table public.report_publications
  drop constraint if exists report_publications_pkey;
alter table public.report_publications
  add constraint report_publications_pkey primary key (record_date, report_scope);

alter table public.report_publications
  drop constraint if exists report_publications_report_scope_check;
alter table public.report_publications
  add constraint report_publications_report_scope_check
  check (report_scope in ('regular', 'beat'));

alter table public.report_publication_events
  add column if not exists report_scope text not null default 'regular';
alter table public.report_publication_events
  drop constraint if exists report_publication_events_report_scope_check;
alter table public.report_publication_events
  add constraint report_publication_events_report_scope_check
  check (report_scope in ('regular', 'beat'));

create index if not exists report_publication_events_scope_date_idx
  on public.report_publication_events(report_scope, record_date, created_at desc);

create or replace function public.report_scope_for_contact(
  p_ba_code text,
  p_record_date date
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when count(*) = 1 and bool_or(
      upper(trim(coalesce(scope.phase_code, ''))) in ('X', 'PX')
      and upper(trim(coalesce(scope.territory_code, ''))) = 'RWP'
    ) then 'beat'::text
    else 'regular'::text
  end
  from public.ba_master ba
  join public.ba_scope_assignments assignment on assignment.ba_id = ba.id
  join public.project_scope_options scope on scope.scope_id = assignment.scope_id
  where ba.ba_code = upper(trim(coalesce(p_ba_code, '')))
    and assignment.effective_from <= p_record_date
    and (assignment.effective_to is null or assignment.effective_to >= p_record_date);
$$;

revoke all on function public.report_scope_for_contact(text, date)
  from public, anon, authenticated;
grant execute on function public.report_scope_for_contact(text, date)
  to authenticated, service_role;

-- Existing dates were published as a combined report. Preserve those historical
-- releases in both scopes, then keep future publishing independent.
with counts as (
  select
    c.record_date,
    count(*)::integer as total,
    count(*) filter (where c.assigned_to is not null)::integer as assigned,
    count(*) filter (where c.latest_call_status = 'Called')::integer as completed
  from public.contacts_with_latest_call_status c
  where public.report_scope_for_contact(c.ba_code, c.record_date) = 'regular'
  group by c.record_date
)
update public.report_publications publication
set total_contacts = counts.total,
    assigned_contacts = counts.assigned,
    completed_contacts = counts.completed
from counts
where publication.report_scope = 'regular'
  and publication.record_date = counts.record_date;

with beat_counts as (
  select
    c.record_date,
    count(*)::integer as total,
    count(*) filter (where c.assigned_to is not null)::integer as assigned,
    count(*) filter (where c.latest_call_status = 'Called')::integer as completed
  from public.contacts_with_latest_call_status c
  where public.report_scope_for_contact(c.ba_code, c.record_date) = 'beat'
  group by c.record_date
)
insert into public.report_publications (
  record_date,
  report_scope,
  status,
  version,
  total_contacts,
  assigned_contacts,
  completed_contacts,
  published_at,
  published_by,
  created_at,
  updated_at
)
select
  regular.record_date,
  'beat',
  'published',
  regular.version,
  beat_counts.total,
  beat_counts.assigned,
  beat_counts.completed,
  regular.published_at,
  regular.published_by,
  regular.created_at,
  regular.updated_at
from public.report_publications regular
join beat_counts on beat_counts.record_date = regular.record_date
where regular.report_scope = 'regular'
  and regular.status = 'published'
on conflict (record_date, report_scope) do nothing;

insert into public.report_publication_events (
  record_date,
  report_scope,
  action,
  version,
  total_contacts,
  assigned_contacts,
  completed_contacts,
  actor_id,
  created_at
)
select
  publication.record_date,
  'beat',
  'published',
  publication.version,
  publication.total_contacts,
  publication.assigned_contacts,
  publication.completed_contacts,
  publication.published_by,
  coalesce(publication.published_at, publication.updated_at)
from public.report_publications publication
where publication.report_scope = 'beat'
  and publication.status = 'published';

create or replace function public.assert_reporting_scope_open(
  p_record_date date,
  p_report_scope text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_record_date is null then
    return;
  end if;
  if p_report_scope is null or p_report_scope not in ('regular', 'beat') then
    raise exception 'A valid report scope is required.';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('report-date:' || p_record_date::text || ':' || p_report_scope)
  );

  if exists (
    select 1
    from public.report_publications publication
    where publication.record_date = p_record_date
      and publication.report_scope = p_report_scope
      and publication.status = 'published'
  ) then
    raise exception 'The % report for % is published and locked. An Admin must reopen it before changes are allowed.', p_report_scope, p_record_date;
  end if;
end;
$$;

create or replace function public.report_scope_for_project_scope(p_scope_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case
      when upper(trim(coalesce(scope.phase_code, ''))) in ('X', 'PX')
        and upper(trim(coalesce(scope.territory_code, ''))) = 'RWP'
        then 'beat'::text
      else 'regular'::text
    end
    from public.project_scope_options scope
    where scope.scope_id = p_scope_id
  ), 'regular'::text);
$$;

revoke all on function public.report_scope_for_project_scope(uuid)
  from public, anon, authenticated;

create or replace function public.guard_published_ba_scope_assignment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target record;
begin
  if tg_op = 'INSERT' then
    for v_target in
      select distinct c.record_date, scopes.report_scope
      from public.contacts_master c
      join public.ba_master ba on ba.id = new.ba_id
      cross join lateral (values
        (public.report_scope_for_contact(c.ba_code, c.record_date)),
        (public.report_scope_for_project_scope(new.scope_id))
      ) scopes(report_scope)
      where upper(trim(ba.ba_code)) = upper(trim(coalesce(c.ba_code, '')))
        and c.record_date >= new.effective_from
        and (new.effective_to is null or c.record_date <= new.effective_to)
      order by c.record_date, scopes.report_scope
    loop
      perform public.assert_reporting_scope_open(v_target.record_date, v_target.report_scope);
    end loop;
    return new;
  elsif tg_op = 'DELETE' then
    for v_target in
      select distinct c.record_date, scopes.report_scope
      from public.contacts_master c
      join public.ba_master ba on ba.id = old.ba_id
      cross join lateral (values
        (public.report_scope_for_contact(c.ba_code, c.record_date)),
        (public.report_scope_for_project_scope(old.scope_id))
      ) scopes(report_scope)
      where upper(trim(ba.ba_code)) = upper(trim(coalesce(c.ba_code, '')))
        and c.record_date >= old.effective_from
        and (old.effective_to is null or c.record_date <= old.effective_to)
      order by c.record_date, scopes.report_scope
    loop
      perform public.assert_reporting_scope_open(v_target.record_date, v_target.report_scope);
    end loop;
    return old;
  end if;

  for v_target in
    select distinct targets.record_date, targets.report_scope
    from (
      select c.record_date, public.report_scope_for_contact(c.ba_code, c.record_date) as report_scope
      from public.contacts_master c
      join public.ba_master ba on ba.id = old.ba_id
      where upper(trim(ba.ba_code)) = upper(trim(coalesce(c.ba_code, '')))
        and c.record_date >= old.effective_from
        and (old.effective_to is null or c.record_date <= old.effective_to)
      union
      select c.record_date, public.report_scope_for_project_scope(old.scope_id)
      from public.contacts_master c
      join public.ba_master ba on ba.id = old.ba_id
      where upper(trim(ba.ba_code)) = upper(trim(coalesce(c.ba_code, '')))
        and c.record_date >= old.effective_from
        and (old.effective_to is null or c.record_date <= old.effective_to)
      union
      select c.record_date, public.report_scope_for_contact(c.ba_code, c.record_date)
      from public.contacts_master c
      join public.ba_master ba on ba.id = new.ba_id
      where upper(trim(ba.ba_code)) = upper(trim(coalesce(c.ba_code, '')))
        and c.record_date >= new.effective_from
        and (new.effective_to is null or c.record_date <= new.effective_to)
      union
      select c.record_date, public.report_scope_for_project_scope(new.scope_id)
      from public.contacts_master c
      join public.ba_master ba on ba.id = new.ba_id
      where upper(trim(ba.ba_code)) = upper(trim(coalesce(c.ba_code, '')))
        and c.record_date >= new.effective_from
        and (new.effective_to is null or c.record_date <= new.effective_to)
    ) targets
    order by targets.record_date, targets.report_scope
  loop
    perform public.assert_reporting_scope_open(v_target.record_date, v_target.report_scope);
  end loop;
  return new;
end;
$$;

drop trigger if exists guard_published_ba_scope_assignment_trigger
  on public.ba_scope_assignments;
create trigger guard_published_ba_scope_assignment_trigger
before insert or update or delete on public.ba_scope_assignments
for each row execute function public.guard_published_ba_scope_assignment();

create or replace function public.publish_reporting_date(
  p_record_date date,
  p_report_scope text,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total integer;
  v_assigned integer;
  v_completed integer;
  v_version integer;
begin
  if p_record_date is null then
    raise exception 'A reporting date is required.';
  end if;
  if p_report_scope is null or p_report_scope not in ('regular', 'beat') then
    raise exception 'A valid report scope is required.';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('report-date:' || p_record_date::text || ':' || p_report_scope)
  );

  if exists (
    select 1
    from public.report_publications publication
    where publication.record_date = p_record_date
      and publication.report_scope = p_report_scope
      and publication.status = 'published'
  ) then
    raise exception 'The % report for % is already published.', p_report_scope, p_record_date;
  end if;

  select
    count(*)::integer,
    count(*) filter (where c.assigned_to is not null)::integer,
    count(*) filter (where c.latest_call_status = 'Called')::integer
  into v_total, v_assigned, v_completed
  from public.contacts_with_latest_call_status c
  where c.record_date = p_record_date
    and (
      (p_report_scope = 'beat' and public.report_scope_for_contact(c.ba_code, c.record_date) = 'beat')
      or
      (p_report_scope = 'regular' and public.report_scope_for_contact(c.ba_code, c.record_date) = 'regular')
    );

  if v_total = 0 then
    raise exception 'No contacts exist for % in the % project.', p_record_date, p_report_scope;
  end if;
  if v_assigned < v_total then
    raise exception '% contact(s) are still unassigned.', v_total - v_assigned;
  end if;
  if v_completed < v_total then
    raise exception '% contact(s) still have no call attempt.', v_total - v_completed;
  end if;

  insert into public.report_publications (
    record_date,
    report_scope,
    status,
    version,
    total_contacts,
    assigned_contacts,
    completed_contacts,
    published_at,
    published_by,
    reopened_at,
    reopened_by,
    updated_at
  )
  values (
    p_record_date,
    p_report_scope,
    'published',
    1,
    v_total,
    v_assigned,
    v_completed,
    now(),
    p_actor_id,
    null,
    null,
    now()
  )
  on conflict (record_date, report_scope) do update
  set status = 'published',
      version = public.report_publications.version + 1,
      total_contacts = excluded.total_contacts,
      assigned_contacts = excluded.assigned_contacts,
      completed_contacts = excluded.completed_contacts,
      published_at = now(),
      published_by = p_actor_id,
      reopened_at = null,
      reopened_by = null,
      updated_at = now()
  returning version into v_version;

  insert into public.report_publication_events (
    record_date,
    report_scope,
    action,
    version,
    total_contacts,
    assigned_contacts,
    completed_contacts,
    actor_id
  )
  values (
    p_record_date,
    p_report_scope,
    'published',
    v_version,
    v_total,
    v_assigned,
    v_completed,
    p_actor_id
  );

  return jsonb_build_object(
    'record_date', p_record_date,
    'report_scope', p_report_scope,
    'status', 'published',
    'version', v_version,
    'total_contacts', v_total,
    'assigned_contacts', v_assigned,
    'completed_contacts', v_completed
  );
end;
$$;

create or replace function public.reopen_reporting_date(
  p_record_date date,
  p_report_scope text,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.report_publications%rowtype;
begin
  if p_record_date is null then
    raise exception 'A reporting date is required.';
  end if;
  if p_report_scope is null or p_report_scope not in ('regular', 'beat') then
    raise exception 'A valid report scope is required.';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('report-date:' || p_record_date::text || ':' || p_report_scope)
  );

  update public.report_publications
  set status = 'reopened',
      reopened_at = now(),
      reopened_by = p_actor_id,
      updated_at = now()
  where record_date = p_record_date
    and report_scope = p_report_scope
    and status = 'published'
  returning * into v_row;

  if not found then
    raise exception 'The % report for % is not currently published.', p_report_scope, p_record_date;
  end if;

  insert into public.report_publication_events (
    record_date,
    report_scope,
    action,
    version,
    total_contacts,
    assigned_contacts,
    completed_contacts,
    actor_id
  )
  values (
    v_row.record_date,
    p_report_scope,
    'reopened',
    v_row.version,
    v_row.total_contacts,
    v_row.assigned_contacts,
    v_row.completed_contacts,
    p_actor_id
  );

  return jsonb_build_object(
    'record_date', v_row.record_date,
    'report_scope', p_report_scope,
    'status', 'reopened',
    'version', v_row.version
  );
end;
$$;

-- Keep already-deployed callers working as regular-project operations.
create or replace function public.publish_reporting_date(
  p_record_date date,
  p_actor_id uuid
)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.publish_reporting_date(p_record_date, 'regular', p_actor_id);
$$;

create or replace function public.reopen_reporting_date(
  p_record_date date,
  p_actor_id uuid
)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.reopen_reporting_date(p_record_date, 'regular', p_actor_id);
$$;

revoke all on function public.publish_reporting_date(date, text, uuid)
  from public, anon, authenticated;
revoke all on function public.reopen_reporting_date(date, text, uuid)
  from public, anon, authenticated;
revoke all on function public.publish_reporting_date(date, uuid)
  from public, anon, authenticated;
revoke all on function public.reopen_reporting_date(date, uuid)
  from public, anon, authenticated;
grant execute on function public.publish_reporting_date(date, text, uuid) to service_role;
grant execute on function public.reopen_reporting_date(date, text, uuid) to service_role;
grant execute on function public.publish_reporting_date(date, uuid) to service_role;
grant execute on function public.reopen_reporting_date(date, uuid) to service_role;

create or replace function public.guard_published_contact_date()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target record;
begin
  if tg_op = 'INSERT' then
    perform public.assert_reporting_scope_open(
      new.record_date,
      public.report_scope_for_contact(new.ba_code, new.record_date)
    );
    return new;
  elsif tg_op = 'DELETE' then
    perform public.assert_reporting_scope_open(
      old.record_date,
      public.report_scope_for_contact(old.ba_code, old.record_date)
    );
    return old;
  end if;

  for v_target in
    select targets.record_date, targets.report_scope
    from (
      select old.record_date,
        public.report_scope_for_contact(old.ba_code, old.record_date) as report_scope
      union
      select new.record_date,
        public.report_scope_for_contact(new.ba_code, new.record_date) as report_scope
    ) targets
    where targets.record_date is not null
    order by targets.record_date, targets.report_scope
  loop
    perform public.assert_reporting_scope_open(v_target.record_date, v_target.report_scope);
  end loop;
  return new;
end;
$$;

create or replace function public.guard_published_call_log()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target record;
begin
  if tg_op = 'INSERT' then
    for v_target in
      select c.record_date,
        public.report_scope_for_contact(c.ba_code, c.record_date) as report_scope
      from public.contacts_master c
      where c.id = new.contact_id
      order by c.record_date, report_scope
    loop
      perform public.assert_reporting_scope_open(v_target.record_date, v_target.report_scope);
    end loop;
    return new;
  elsif tg_op = 'DELETE' then
    for v_target in
      select c.record_date,
        public.report_scope_for_contact(c.ba_code, c.record_date) as report_scope
      from public.contacts_master c
      where c.id = old.contact_id
      order by c.record_date, report_scope
    loop
      perform public.assert_reporting_scope_open(v_target.record_date, v_target.report_scope);
    end loop;
    return old;
  end if;

  for v_target in
    select distinct c.record_date,
      public.report_scope_for_contact(c.ba_code, c.record_date) as report_scope
    from public.contacts_master c
    where c.id in (old.contact_id, new.contact_id)
    order by c.record_date, report_scope
  loop
    perform public.assert_reporting_scope_open(v_target.record_date, v_target.report_scope);
  end loop;
  return new;
end;
$$;

revoke all on function public.assert_reporting_scope_open(date, text)
  from public, anon, authenticated;
drop function if exists public.assert_reporting_date_open(date);

create or replace view public.published_contacts_with_latest_call_status
with (security_invoker = true)
as
select c.*, master.current_brand as source_current_brand
from public.contacts_with_latest_call_status c
join public.contacts_master master on master.id = c.id
join public.report_publications r
  on r.record_date = c.record_date
 and r.report_scope = 'regular'
 and r.status = 'published'
where public.report_scope_for_contact(c.ba_code, c.record_date) = 'regular';

create or replace view public.published_full_master_export
with (security_invoker = true)
as
select f.*
from public.full_master_export f
cross join lateral (
  select public.report_scope_for_contact(f.ba_code, f.record_date) as report_scope
) scope
join public.report_publications r
  on r.record_date = f.record_date
 and r.report_scope = scope.report_scope
  and r.status = 'published'
where scope.report_scope in ('regular', 'beat');

create or replace view public.published_beat_contacts_with_latest_call_status
with (security_invoker = true)
as
select c.*, master.current_brand as source_current_brand
from public.contacts_with_latest_call_status c
join public.contacts_master master on master.id = c.id
join public.report_publications r
  on r.record_date = c.record_date
 and r.report_scope = 'beat'
 and r.status = 'published'
where public.report_scope_for_contact(c.ba_code, c.record_date) = 'beat';

grant select on public.published_contacts_with_latest_call_status to authenticated;
grant select on public.published_full_master_export to authenticated;
grant select on public.published_beat_contacts_with_latest_call_status to authenticated;

create or replace function public.get_reporting_scope_ba_codes(
  p_date_from date,
  p_date_to date,
  p_report_scope text
)
returns table (
  record_date date,
  ba_code text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_date_from is null or p_date_to is null or p_date_from > p_date_to then
    raise exception 'A valid reporting date range is required.';
  end if;
  if p_report_scope is null or p_report_scope not in ('regular', 'beat') then
    raise exception 'A valid report scope is required.';
  end if;
  if not exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.is_active = true
      and p.role in ('admin', 'superadmin')
  ) then
    raise exception 'Admin access is required.';
  end if;

  return query
  with classified as (
    select
      c.record_date,
      c.ba_code,
      count(assignment.id)::integer as assignment_count,
      coalesce(bool_or(
        upper(trim(coalesce(scope.phase_code, ''))) in ('X', 'PX')
        and upper(trim(coalesce(scope.territory_code, ''))) = 'RWP'
      ), false) as is_beat
    from public.contacts_master c
    left join public.ba_master ba
      on ba.ba_code = upper(trim(coalesce(c.ba_code, '')))
    left join public.ba_scope_assignments assignment
      on assignment.ba_id = ba.id
     and assignment.effective_from <= c.record_date
     and (assignment.effective_to is null or assignment.effective_to >= c.record_date)
    left join public.project_scope_options scope on scope.scope_id = assignment.scope_id
    where c.record_date between p_date_from and p_date_to
    group by c.record_date, c.ba_code
  )
  select classified.record_date, classified.ba_code
  from classified
  where classified.ba_code is not null
    and (
      (p_report_scope = 'beat' and classified.assignment_count = 1 and classified.is_beat)
      or
      (p_report_scope = 'regular' and not (classified.assignment_count = 1 and classified.is_beat))
    )
  order by classified.record_date, classified.ba_code;
end;
$$;

revoke all on function public.get_reporting_scope_ba_codes(date, date, text)
  from public, anon;
grant execute on function public.get_reporting_scope_ba_codes(date, date, text)
  to authenticated, service_role;

drop function if exists public.get_report_publication_status_admin(date, date, text);
create function public.get_report_publication_status_admin(
  p_date_from date,
  p_date_to date,
  p_report_scope text
)
returns table (
  record_date date,
  status text,
  version integer,
  total integer,
  assigned integer,
  completed integer,
  unassigned integer,
  remaining integer,
  completion_pct numeric,
  ready boolean,
  published_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_date_from is null or p_date_to is null or p_date_from > p_date_to then
    raise exception 'A valid reporting date range is required.';
  end if;
  if p_report_scope is null or p_report_scope not in ('regular', 'beat') then
    raise exception 'A valid report scope is required.';
  end if;

  return query
  with counts as (
    select
      c.record_date,
      count(*)::integer as total,
      count(*) filter (where c.assigned_to is not null)::integer as assigned,
      count(*) filter (where c.latest_call_status = 'Called')::integer as completed
    from public.contacts_with_latest_call_status c
    where c.record_date between p_date_from and p_date_to
      and (
        (p_report_scope = 'beat' and public.report_scope_for_contact(c.ba_code, c.record_date) = 'beat')
        or
        (p_report_scope = 'regular' and public.report_scope_for_contact(c.ba_code, c.record_date) = 'regular')
      )
    group by c.record_date
  )
  select
    counts.record_date,
    coalesce(publication.status, 'in_progress')::text,
    coalesce(publication.version, 0)::integer,
    counts.total,
    counts.assigned,
    counts.completed,
    greatest(0, counts.total - counts.assigned)::integer,
    greatest(0, counts.total - counts.completed)::integer,
    round((counts.completed::numeric / counts.total::numeric) * 100, 1),
    counts.assigned = counts.total
      and counts.completed = counts.total
      and coalesce(publication.status, '') <> 'published',
    publication.published_at
  from counts
  left join public.report_publications publication
    on publication.record_date = counts.record_date
   and publication.report_scope = p_report_scope
  order by counts.record_date desc;
end;
$$;

create or replace function public.get_report_publication_status_admin(
  p_date_from date,
  p_date_to date
)
returns table (
  record_date date,
  status text,
  version integer,
  total integer,
  assigned integer,
  completed integer,
  unassigned integer,
  remaining integer,
  completion_pct numeric,
  ready boolean,
  published_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select * from public.get_report_publication_status_admin(p_date_from, p_date_to, 'regular');
$$;

revoke all on function public.get_report_publication_status_admin(date, date, text)
  from public, anon, authenticated;
revoke all on function public.get_report_publication_status_admin(date, date)
  from public, anon, authenticated;
grant execute on function public.get_report_publication_status_admin(date, date, text)
  to service_role;
grant execute on function public.get_report_publication_status_admin(date, date)
  to service_role;

create or replace function public.get_reporting_date_status(
  p_date_from date,
  p_date_to date,
  p_report_scope text
)
returns table (
  record_date date,
  status text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_date_from is null or p_date_to is null or p_date_from > p_date_to then
    raise exception 'A valid reporting date range is required.';
  end if;
  if p_report_scope is null or p_report_scope not in ('regular', 'beat') then
    raise exception 'A valid report scope is required.';
  end if;
  if not exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.is_active = true
      and p.role in ('admin', 'superadmin')
  ) then
    raise exception 'Admin access is required.';
  end if;

  return query
  select
    dates.record_date,
    case when publication.status = 'published' then 'published'::text else 'in_process'::text end
  from (
    select distinct contacts.record_date
    from public.contacts_master contacts
    where contacts.record_date between p_date_from and p_date_to
      and contacts.record_date is not null
      and (
        (p_report_scope = 'beat' and public.report_scope_for_contact(contacts.ba_code, contacts.record_date) = 'beat')
        or
        (p_report_scope = 'regular' and public.report_scope_for_contact(contacts.ba_code, contacts.record_date) = 'regular')
      )
  ) dates
  left join public.report_publications publication
    on publication.record_date = dates.record_date
   and publication.report_scope = p_report_scope
  order by dates.record_date;
end;
$$;

create or replace function public.get_reporting_date_status(
  p_date_from date,
  p_date_to date
)
returns table (
  record_date date,
  status text
)
language sql
stable
security definer
set search_path = public
as $$
  select * from public.get_reporting_date_status(p_date_from, p_date_to, 'regular');
$$;

revoke all on function public.get_reporting_date_status(date, date, text)
  from public, anon;
revoke all on function public.get_reporting_date_status(date, date)
  from public, anon;
grant execute on function public.get_reporting_date_status(date, date, text)
  to authenticated, service_role;
grant execute on function public.get_reporting_date_status(date, date)
  to authenticated, service_role;

comment on table public.report_publications is
  'Admin-controlled publication state per reporting date and project scope.';
comment on view public.published_contacts_with_latest_call_status is
  'Published-only reporting source for non-BEAT project data.';
comment on view public.published_beat_contacts_with_latest_call_status is
  'Published-only reporting source for BEAT project data.';

commit;
