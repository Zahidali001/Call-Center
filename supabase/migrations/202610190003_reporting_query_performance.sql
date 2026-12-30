begin;

create index if not exists report_publications_scope_status_date_idx
  on public.report_publications(report_scope, status, record_date);

create or replace function public.report_scope_ba_dates(
  p_date_from date,
  p_date_to date
)
returns table (
  record_date date,
  ba_code text,
  report_scope text
)
language sql
stable
security definer
set search_path = public
as $$
  with ba_dates as materialized (
    select distinct
      contacts.record_date,
      upper(trim(coalesce(contacts.ba_code, ''))) as ba_code
    from public.contacts_master contacts
    where contacts.record_date between p_date_from and p_date_to
      and contacts.record_date is not null
  ), classified as (
    select
      ba_dates.record_date,
      ba_dates.ba_code,
      count(assignment.id)::integer as assignment_count,
      coalesce(bool_or(
        upper(trim(coalesce(scope.phase_code, ''))) in ('X', 'PX')
        and upper(trim(coalesce(scope.territory_code, ''))) = 'RWP'
      ), false) as is_beat
    from ba_dates
    left join public.ba_master ba
      on ba.ba_code = ba_dates.ba_code
    left join public.ba_scope_assignments assignment
      on assignment.ba_id = ba.id
     and assignment.effective_from <= ba_dates.record_date
     and (assignment.effective_to is null or assignment.effective_to >= ba_dates.record_date)
    left join public.project_scope_options scope
      on scope.scope_id = assignment.scope_id
    group by ba_dates.record_date, ba_dates.ba_code
  )
  select
    classified.record_date,
    classified.ba_code,
    case
      when classified.assignment_count = 1 and classified.is_beat then 'beat'::text
      else 'regular'::text
    end
  from classified;
$$;

revoke all on function public.report_scope_ba_dates(date, date)
  from public, anon, authenticated;
grant execute on function public.report_scope_ba_dates(date, date)
  to service_role;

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
    from public.profiles profile
    where profile.id = auth.uid()
      and profile.is_active = true
      and (profile.role = 'superadmin' or coalesce(profile.can_view_dashboard, false))
  ) then
    raise exception 'Dashboard access is required.';
  end if;

  return query
  select scopes.record_date, scopes.ba_code
  from public.report_scope_ba_dates(p_date_from, p_date_to) scopes
  where scopes.report_scope = p_report_scope
    and scopes.ba_code <> ''
  order by scopes.record_date, scopes.ba_code;
end;
$$;

create or replace function public.get_reporting_scope_ba_codes_by_date(
  p_date_from date,
  p_date_to date,
  p_report_scope text
)
returns table (
  record_date date,
  ba_codes text[]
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
    from public.profiles profile
    where profile.id = auth.uid()
      and profile.is_active = true
      and (profile.role = 'superadmin' or coalesce(profile.can_view_dashboard, false))
  ) then
    raise exception 'Dashboard access is required.';
  end if;

  return query
  select scopes.record_date, array_agg(scopes.ba_code order by scopes.ba_code)
  from public.report_scope_ba_dates(p_date_from, p_date_to) scopes
  where scopes.report_scope = p_report_scope
    and scopes.ba_code <> ''
  group by scopes.record_date
  order by scopes.record_date;
end;
$$;

revoke all on function public.get_reporting_scope_ba_codes(date, date, text)
  from public, anon;
revoke all on function public.get_reporting_scope_ba_codes_by_date(date, date, text)
  from public, anon;
grant execute on function public.get_reporting_scope_ba_codes(date, date, text)
  to authenticated, service_role;
grant execute on function public.get_reporting_scope_ba_codes_by_date(date, date, text)
  to authenticated, service_role;

create or replace function public.get_admin_dashboard_filter_options(
  p_date_from date,
  p_date_to date
)
returns table (
  ba_codes text[],
  team_codes text[]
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
  if not exists (
    select 1
    from public.profiles profile
    where profile.id = auth.uid()
      and profile.is_active = true
      and (profile.role = 'superadmin' or coalesce(profile.can_view_dashboard, false))
  ) then
    raise exception 'Dashboard access is required.';
  end if;

  return query
  select
    coalesce(
      array_agg(distinct trim(contacts.ba_code) order by trim(contacts.ba_code))
        filter (where contacts.ba_code is not null and trim(contacts.ba_code) <> ''),
      array[]::text[]
    ),
    coalesce(
      array_agg(distinct trim(contacts.team_code) order by trim(contacts.team_code))
        filter (
          where upper(trim(coalesce(contacts.resource_type, ''))) = 'BA'
            and contacts.team_code is not null
            and trim(contacts.team_code) <> ''
        ),
      array[]::text[]
    )
  from public.contacts_master contacts
  where contacts.record_date between p_date_from and p_date_to;
end;
$$;

revoke all on function public.get_admin_dashboard_filter_options(date, date)
  from public, anon;
grant execute on function public.get_admin_dashboard_filter_options(date, date)
  to authenticated, service_role;

create or replace function public.get_integrity_report_ba_options(
  p_date_from date,
  p_date_to date,
  p_resource_types text[] default null
)
returns table (
  resource_type text,
  ba_codes text[]
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
  v_is_active boolean;
  v_can_view boolean;
  v_resource_access jsonb;
  v_resource_types text[];
  v_requested_resource_types text[];
begin
  if p_date_from is null or p_date_to is null or p_date_from > p_date_to then
    raise exception 'A valid reporting date range is required.';
  end if;

  select
    profile.role,
    profile.is_active,
    profile.can_view_integrity_reports,
    to_jsonb(profile.resource_type_access)
  into v_role, v_is_active, v_can_view, v_resource_access
  from public.profiles profile
  where profile.id = auth.uid();

  if v_role is null or not coalesce(v_is_active, false)
    or (v_role <> 'superadmin' and not coalesce(v_can_view, false)) then
    raise exception 'You do not have access to Integrity Reports.';
  end if;

  if jsonb_typeof(v_resource_access) = 'array' then
    select coalesce(array_agg(distinct upper(trim(resource_access_item.resource_type))), array[]::text[])
    into v_resource_types
    from jsonb_array_elements_text(v_resource_access) as resource_access_item(resource_type)
    where trim(resource_access_item.resource_type) <> '';
  else
    v_resource_types := array['ALL']::text[];
  end if;

  if v_role <> 'superadmin' and cardinality(v_resource_types) = 0 then
    raise exception 'No resource type access is configured for this account.';
  end if;
  select coalesce(array_agg(distinct upper(trim(requested.resource_type))), array[]::text[])
  into v_requested_resource_types
  from unnest(coalesce(p_resource_types, array[]::text[])) as requested(resource_type)
  where trim(requested.resource_type) <> '';
  if v_role <> 'superadmin' and not ('ALL' = any(v_resource_types))
    and exists (
      select 1
      from unnest(v_requested_resource_types) requested(resource_type)
      where not (requested.resource_type = any(v_resource_types))
    ) then
    raise exception 'One or more resource types are outside your access scope.';
  end if;

  return query
  select
    upper(trim(contacts.resource_type)),
    array_agg(distinct trim(contacts.ba_code) order by trim(contacts.ba_code))
      filter (where contacts.ba_code is not null and trim(contacts.ba_code) <> '')
  from public.contacts_master contacts
  where contacts.record_date between p_date_from and p_date_to
    and contacts.resource_type is not null
    and trim(contacts.resource_type) <> ''
    and (
      cardinality(v_requested_resource_types) = 0
      or upper(trim(contacts.resource_type)) = any(v_requested_resource_types)
    )
    and (
      v_role = 'superadmin'
      or 'ALL' = any(v_resource_types)
      or upper(trim(contacts.resource_type)) = any(v_resource_types)
    )
  group by upper(trim(contacts.resource_type))
  order by upper(trim(contacts.resource_type));
end;
$$;

revoke all on function public.get_integrity_report_ba_options(date, date, text[])
  from public, anon;
grant execute on function public.get_integrity_report_ba_options(date, date, text[])
  to authenticated, service_role;

create or replace function public.get_published_integrity_summary(
  p_date_from date,
  p_date_to date
)
returns table (
  record_date date,
  tl_code text,
  ba_code text,
  contacts integer,
  called integer,
  answered integer,
  verified integer
)
language sql
stable
security definer
set search_path = public
as $$
  with normalized as (
    select
      contacts.record_date,
      upper(trim(coalesce(contacts.ba_code, ''))) as ba_code,
      upper(trim(coalesce(contacts.team_code, ''))) as team_code,
      lower(trim(coalesce(contacts.latest_call_status, ''))) as call_status,
      lower(trim(coalesce(contacts.latest_dialing_result, ''))) as dialing_result,
      lower(trim(coalesce(contacts.latest_verification_status, ''))) as verification_status
    from public.contacts_with_latest_call_status contacts
    join public.report_scope_ba_dates(p_date_from, p_date_to) scopes
      on scopes.record_date = contacts.record_date
     and scopes.ba_code = upper(trim(coalesce(contacts.ba_code, '')))
     and scopes.report_scope = 'regular'
    join public.report_publications publication
      on publication.record_date = contacts.record_date
     and publication.report_scope = 'regular'
     and publication.status = 'published'
    where contacts.record_date between p_date_from and p_date_to
  ), classified as (
    select
      normalized.*,
      case
        when ba_code like 'BA-%'
          and cardinality(string_to_array(ba_code, '-')) >= 4
          then 'TL-' || regexp_replace(substr(ba_code, 4), '-[^-]+$', '')
        when team_code like 'TL-%' then team_code
        else ''
      end as tl_code
    from normalized
  )
  select
    classified.record_date,
    classified.tl_code,
    classified.ba_code,
    count(*)::integer,
    count(*) filter (where classified.call_status = 'called')::integer,
    count(*) filter (where classified.call_status = 'called' and classified.dialing_result = 'answered')::integer,
    count(*) filter (where classified.call_status = 'called' and classified.verification_status = 'verified')::integer
  from classified
  where classified.ba_code <> '' and classified.tl_code <> ''
  group by classified.record_date, classified.tl_code, classified.ba_code
  order by classified.record_date, classified.tl_code, classified.ba_code;
$$;

revoke all on function public.get_published_integrity_summary(date, date)
  from public, anon, authenticated;
grant execute on function public.get_published_integrity_summary(date, date)
  to service_role;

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
    count(*) filter (where contacts.assigned_to is not null)::integer,
    count(*) filter (where contacts.latest_call_status = 'Called')::integer
  into v_total, v_assigned, v_completed
  from public.contacts_with_latest_call_status contacts
  join public.report_scope_ba_dates(p_record_date, p_record_date) scopes
    on scopes.record_date = contacts.record_date
   and scopes.ba_code = upper(trim(coalesce(contacts.ba_code, '')))
   and scopes.report_scope = p_report_scope
  where contacts.record_date = p_record_date;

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
    record_date, report_scope, status, version, total_contacts,
    assigned_contacts, completed_contacts, published_at, published_by,
    reopened_at, reopened_by, updated_at
  )
  values (
    p_record_date, p_report_scope, 'published', 1, v_total,
    v_assigned, v_completed, now(), p_actor_id, null, null, now()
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
    record_date, report_scope, action, version, total_contacts,
    assigned_contacts, completed_contacts, actor_id
  )
  values (
    p_record_date, p_report_scope, 'published', v_version, v_total,
    v_assigned, v_completed, p_actor_id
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

create or replace function public.get_report_publication_status_admin(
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
      contacts.record_date,
      count(*)::integer as total,
      count(*) filter (where contacts.assigned_to is not null)::integer as assigned,
      count(*) filter (where contacts.latest_call_status = 'Called')::integer as completed
    from public.contacts_with_latest_call_status contacts
    join public.report_scope_ba_dates(p_date_from, p_date_to) scopes
      on scopes.record_date = contacts.record_date
     and scopes.ba_code = upper(trim(coalesce(contacts.ba_code, '')))
     and scopes.report_scope = p_report_scope
    where contacts.record_date between p_date_from and p_date_to
    group by contacts.record_date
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
    from public.profiles profile
    where profile.id = auth.uid()
      and profile.is_active = true
      and profile.role in ('admin', 'superadmin')
  ) then
    raise exception 'Admin access is required.';
  end if;

  return query
  select dates.record_date,
    case when publication.status = 'published' then 'published'::text else 'in_process'::text end
  from (
    select distinct scopes.record_date
    from public.report_scope_ba_dates(p_date_from, p_date_to) scopes
    where scopes.report_scope = p_report_scope
  ) dates
  left join public.report_publications publication
    on publication.record_date = dates.record_date
   and publication.report_scope = p_report_scope
  order by dates.record_date;
end;
$$;

create or replace function public.get_published_integrity_by_resource(
  p_date_from date,
  p_date_to date,
  p_report_scope text,
  p_resource_types text[] default null,
  p_ba_codes text[] default null
)
returns table (
  record_date date,
  resource_type text,
  called_count integer,
  answered_count integer,
  verified_count integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
  v_is_active boolean;
  v_can_view boolean;
  v_resource_access jsonb;
  v_resource_types text[];
begin
  if p_date_from is null or p_date_to is null or p_date_from > p_date_to then
    raise exception 'A valid reporting date range is required.';
  end if;
  if p_report_scope is null or p_report_scope not in ('regular', 'beat') then
    raise exception 'A valid report scope is required.';
  end if;

  select
    profile.role,
    profile.is_active,
    profile.can_view_date_wise_integrity,
    to_jsonb(profile.resource_type_access)
  into v_role, v_is_active, v_can_view, v_resource_access
  from public.profiles profile
  where profile.id = auth.uid();

  if v_role is null or not coalesce(v_is_active, false)
    or (v_role <> 'superadmin' and not coalesce(v_can_view, false)) then
    raise exception 'You do not have access to Date Wise Integrity.';
  end if;

  select coalesce(array_agg(upper(trim(resource_type))), array[]::text[])
  into v_resource_types
  from jsonb_array_elements_text(
    case
      when jsonb_typeof(v_resource_access) = 'array' then v_resource_access
      else '[]'::jsonb
    end
  ) as resource_types(resource_type);

  if v_role <> 'superadmin' and cardinality(v_resource_types) = 0 then
    raise exception 'No resource type access is configured for this account.';
  end if;

  return query
  with ba_scopes as materialized (
    select scopes.record_date, scopes.ba_code, scopes.report_scope
    from public.report_scope_ba_dates(p_date_from, p_date_to) scopes
  ), accessible_scopes as materialized (
    select scopes.record_date, scopes.ba_code, scopes.report_scope
    from ba_scopes scopes
    where v_role = 'superadmin'
      or exists (
        select 1
        from public.ba_master ba
        join public.ba_scope_assignments assignment
          on assignment.ba_id = ba.id
         and assignment.effective_from <= scopes.record_date
         and (assignment.effective_to is null or assignment.effective_to >= scopes.record_date)
        join public.user_scope_access user_access
          on user_access.scope_id = assignment.scope_id
         and user_access.user_id = auth.uid()
        join public.project_scope_options project_scope
          on project_scope.scope_id = assignment.scope_id
        where ba.ba_code = scopes.ba_code
          and (
            'ALL' = any(v_resource_types)
            or upper(trim(project_scope.resource_type_code)) = any(v_resource_types)
          )
      )
  ), filtered as (
    select
      contacts.record_date,
      upper(coalesce(nullif(trim(coalesce(contacts.resource_type, '')), ''), split_part(coalesce(contacts.ba_code, ''), '-', 1))) as resource_type,
      lower(trim(coalesce(contacts.latest_call_status, ''))) as call_status,
      lower(trim(coalesce(contacts.latest_dialing_result, ''))) as dialing_result,
      lower(trim(coalesce(contacts.latest_verification_status, ''))) as verification_status
    from public.contacts_with_latest_call_status contacts
    join accessible_scopes scopes
      on scopes.record_date = contacts.record_date
     and scopes.ba_code = upper(trim(coalesce(contacts.ba_code, '')))
     and scopes.report_scope = p_report_scope
    join public.report_publications publication
      on publication.record_date = contacts.record_date
     and publication.report_scope = p_report_scope
     and publication.status = 'published'
    where contacts.record_date between p_date_from and p_date_to
      and (
        coalesce(cardinality(p_resource_types), 0) = 0
        or upper(coalesce(nullif(trim(coalesce(contacts.resource_type, '')), ''), split_part(coalesce(contacts.ba_code, ''), '-', 1))) = any(p_resource_types)
      )
      and (
        coalesce(cardinality(p_ba_codes), 0) = 0
        or upper(trim(coalesce(contacts.ba_code, ''))) = any(p_ba_codes)
      )
  )
  select
    filtered.record_date,
    filtered.resource_type,
    count(*) filter (where filtered.call_status = 'called')::integer,
    count(*) filter (where filtered.call_status = 'called' and filtered.dialing_result = 'answered')::integer,
    count(*) filter (where filtered.call_status = 'called' and filtered.verification_status = 'verified')::integer
  from filtered
  where filtered.resource_type <> ''
  group by filtered.record_date, filtered.resource_type
  order by filtered.record_date, filtered.resource_type;
end;
$$;

revoke all on function public.get_published_integrity_by_resource(date, date, text, text[], text[])
  from public, anon;
grant execute on function public.get_published_integrity_by_resource(date, date, text, text[], text[])
  to authenticated, service_role;

commit;
