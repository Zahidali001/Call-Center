begin;
set local statement_timeout = '0';

alter table public.report_dashboard_daily_aggregates
  add column if not exists attendance_pack_sales bigint not null default 0;

create or replace function public.refresh_report_dashboard_attendance_sales(
  p_record_date date,
  p_report_scope text,
  p_publication_version integer
)
returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
begin
  update public.report_dashboard_daily_aggregates metrics
  set attendance_pack_sales = 0
  where metrics.record_date = p_record_date
    and metrics.report_scope = p_report_scope
    and metrics.publication_version = p_publication_version;

  with scope_ba as materialized (
    select scope.record_date, scope.ba_code
    from public.report_scope_ba_dates(p_record_date, p_record_date) scope
    where scope.report_scope = p_report_scope
  ), sales as materialized (
    select
      contacts.record_date,
      contacts.ba_code,
      contacts.team_code,
      contacts.resource_type,
      count(*) filter (where contacts.pack_sale_done is true)::bigint as pack_sales
    from (
      select
        cm.record_date,
        cm.ba_code,
        cm.team_code,
        cm.resource_type,
        case when p_report_scope = 'beat'
          then coalesce(
            public.cc_beat_dashboard_answers(beat_answer.project_answers)->>'q6' = 'true',
            false
          )
          else coalesce(latest_log.pack_sale_done, cm.pack_sale_done)
        end as pack_sale_done
      from public.contacts_master cm
      join scope_ba scope
        on scope.record_date = cm.record_date
       and scope.ba_code = upper(trim(coalesce(cm.ba_code, '')))
      left join lateral (
        select log.pack_sale_done
        from public.contact_call_logs log
        where log.contact_id = cm.id
        order by log.created_at desc, log.id desc
        limit 1
      ) latest_log on true
      left join lateral (
        select log.project_answers
        from public.contact_call_logs log
        where p_report_scope = 'beat'
          and log.contact_id = cm.id
          and log.call_status = 'Called'
          and lower(trim(coalesce(log.dialing_result, ''))) = 'answered'
          and log.project_answers->>'questionnaire' = 'beat'
        order by log.created_at desc, log.id desc
        limit 1
      ) beat_answer on true
      where cm.record_date = p_record_date
    ) contacts
    group by contacts.record_date, contacts.ba_code, contacts.team_code, contacts.resource_type
  )
  update public.report_dashboard_daily_aggregates metrics
  set attendance_pack_sales = sales.pack_sales
  from sales
  where metrics.record_date = p_record_date
    and metrics.report_scope = p_report_scope
    and metrics.publication_version = p_publication_version
    and metrics.record_date = sales.record_date
    and metrics.ba_code is not distinct from sales.ba_code
    and metrics.team_code is not distinct from sales.team_code
    and metrics.resource_type is not distinct from sales.resource_type;
end;
$function$;

revoke all on function public.refresh_report_dashboard_attendance_sales(date, text, integer)
  from public, anon, authenticated;

create or replace function public.refresh_report_dashboard_attendance_sales_on_publish()
returns trigger
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
begin
  if tg_op = 'INSERT' then
    if new.status = 'published' then
      perform public.refresh_report_dashboard_attendance_sales(
        new.record_date, new.report_scope, new.version
      );
    end if;
  elsif new.status = 'published'
    and (old.status is distinct from 'published' or old.version is distinct from new.version) then
    perform public.refresh_report_dashboard_attendance_sales(
      new.record_date, new.report_scope, new.version
    );
  end if;
  return new;
end;
$function$;

revoke all on function public.refresh_report_dashboard_attendance_sales_on_publish()
  from public, anon, authenticated;

drop trigger if exists refresh_dashboard_attendance_sales_on_publication
  on public.report_publications;
create trigger refresh_dashboard_attendance_sales_on_publication
after insert or update on public.report_publications
for each row execute function public.refresh_report_dashboard_attendance_sales_on_publish();

do $backfill$
declare
  publication record;
begin
  for publication in
    select record_date, report_scope, version
    from public.report_publications
    where status = 'published'
    order by record_date, report_scope
  loop
    perform public.refresh_report_dashboard_attendance_sales(
      publication.record_date,
      publication.report_scope,
      publication.version
    );
  end loop;
end;
$backfill$;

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
set search_path to public, pg_temp
as $function$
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

  select coalesce(array_agg(upper(trim(resource_types.resource_type))), array[]::text[])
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
  ), filtered as materialized (
    select
      metrics.record_date,
      upper(coalesce(
        nullif(trim(coalesce(metrics.resource_type, '')), ''),
        split_part(coalesce(metrics.ba_code, ''), '-', 1)
      )) as resource_type,
      metrics.breakdown_called,
      metrics.breakdown_answered,
      case
        when metrics.record_date >= date '2026-07-20'
          and p_report_scope = 'beat' then metrics.beat_answered_verified
        when metrics.record_date >= date '2026-07-20'
          then metrics.breakdown_answered_verified
        when p_report_scope = 'beat' then metrics.beat_verified
        else metrics.breakdown_verified
      end as verified_count
    from public.report_dashboard_daily_aggregates metrics
    join public.report_publications publication
      on publication.record_date = metrics.record_date
     and publication.report_scope = metrics.report_scope
     and publication.version = metrics.publication_version
     and publication.status = 'published'
    join ba_scopes scopes
      on scopes.record_date = metrics.record_date
     and scopes.ba_code = upper(trim(coalesce(metrics.ba_code, '')))
     and scopes.report_scope = p_report_scope
    where metrics.record_date between p_date_from and p_date_to
      and metrics.report_scope = p_report_scope
      and (
        coalesce(cardinality(p_resource_types), 0) = 0
        or 'ALL' = any(p_resource_types)
        or upper(coalesce(
          nullif(trim(coalesce(metrics.resource_type, '')), ''),
          split_part(coalesce(metrics.ba_code, ''), '-', 1)
        )) = any(p_resource_types)
      )
       and (
         coalesce(cardinality(p_ba_codes), 0) = 0
         or upper(trim(coalesce(metrics.ba_code, ''))) = any(p_ba_codes)
       )
      and (
        v_role = 'superadmin'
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
      )
  )
  select
    filtered.record_date,
    filtered.resource_type,
    sum(filtered.breakdown_called)::integer,
    sum(filtered.breakdown_answered)::integer,
    sum(filtered.verified_count)::integer
  from filtered
  where filtered.resource_type <> ''
  group by filtered.record_date, filtered.resource_type
  order by filtered.record_date, filtered.resource_type;
end;
$function$;

create or replace function public.get_admin_date_wise_attendance_v1(
  p_date_from date,
  p_date_to date,
  p_report_scope text,
  p_resource_types text[] default null,
  p_ba_codes text[] default null,
  p_team_codes text[] default null
)
returns table (
  record_date date,
  ba_code text,
  resource_type text,
  pack_sales bigint
)
language plpgsql
stable
security definer
set search_path to public, pg_temp
as $function$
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
    profile.can_view_date_wise_attendance,
    to_jsonb(profile.resource_type_access)
  into v_role, v_is_active, v_can_view, v_resource_access
  from public.profiles profile
  where profile.id = auth.uid();

  if v_role is null or not coalesce(v_is_active, false)
    or (v_role <> 'superadmin' and not coalesce(v_can_view, false)) then
    raise exception 'Date Wise Attendance access is required.';
  end if;

  select coalesce(array_agg(upper(trim(resource_types.resource_type))), array[]::text[])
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
  ), current_rows as materialized (
    select
      metrics.record_date,
      upper(trim(coalesce(metrics.ba_code, ''))) as ba_code,
      upper(coalesce(
        nullif(trim(coalesce(metrics.resource_type, '')), ''),
        split_part(coalesce(metrics.ba_code, ''), '-', 1)
      )) as resource_type,
      metrics.attendance_pack_sales
    from public.report_dashboard_daily_aggregates metrics
    join public.report_publications publication
      on publication.record_date = metrics.record_date
     and publication.report_scope = metrics.report_scope
     and publication.version = metrics.publication_version
     and publication.status = 'published'
    join ba_scopes scopes
      on scopes.record_date = metrics.record_date
     and scopes.ba_code = upper(trim(coalesce(metrics.ba_code, '')))
     and scopes.report_scope = p_report_scope
    where metrics.record_date between p_date_from and p_date_to
      and metrics.report_scope = p_report_scope
      and (
        coalesce(cardinality(p_resource_types), 0) = 0
        or 'ALL' = any(p_resource_types)
        or upper(coalesce(
          nullif(trim(coalesce(metrics.resource_type, '')), ''),
          split_part(coalesce(metrics.ba_code, ''), '-', 1)
        )) = any(p_resource_types)
      )
       and (
         coalesce(cardinality(p_ba_codes), 0) = 0
         or upper(trim(coalesce(metrics.ba_code, ''))) = any(p_ba_codes)
       )
       and (
         coalesce(cardinality(p_team_codes), 0) = 0
         or metrics.team_code = any(p_team_codes)
       )
      and (
        v_role = 'superadmin'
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
      )
  )
  select
    current_rows.record_date,
    current_rows.ba_code,
    current_rows.resource_type,
    sum(current_rows.attendance_pack_sales)::bigint
  from current_rows
  where current_rows.ba_code <> '' and current_rows.resource_type <> ''
  group by current_rows.record_date, current_rows.ba_code, current_rows.resource_type
  order by current_rows.record_date, current_rows.ba_code;
end;
$function$;

create or replace function public.get_admin_csr_performance_v1(
  p_date_from date,
  p_date_to date,
  p_report_scope text,
  p_ba_codes text[] default null,
  p_csr_ids uuid[] default null
)
returns table (
  csr_id uuid,
  csr_name text,
  csr_email text,
  unique_contacts_called bigint,
  call_attempts bigint,
  verified bigint,
  not_verified bigint,
  pending bigint,
  last_activity timestamptz
)
language plpgsql
stable
security definer
set search_path to public, pg_temp
as $function$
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
    profile.can_view_csr_performance,
    to_jsonb(profile.resource_type_access)
  into v_role, v_is_active, v_can_view, v_resource_access
  from public.profiles profile
  where profile.id = auth.uid();

  if v_role is null or not coalesce(v_is_active, false)
    or (v_role <> 'superadmin' and not coalesce(v_can_view, false)) then
    raise exception 'CSR Performance access is required.';
  end if;

  select coalesce(array_agg(upper(trim(resource_types.resource_type))), array[]::text[])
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
  with scope_ba_dates as materialized (
    select scopes.record_date, scopes.ba_code, scopes.report_scope
    from public.report_scope_ba_dates(p_date_from, p_date_to) scopes
    where scopes.report_scope = p_report_scope
  ), logs_in_range as materialized (
    select log.contact_id, log.created_by, log.created_at
    from public.contact_call_logs log
    where log.created_at >= p_date_from::timestamp
      and log.created_at < (p_date_to + 1)::timestamp
      and log.created_by is not null
      and (
        coalesce(cardinality(p_csr_ids), 0) = 0
        or log.created_by = any(p_csr_ids)
      )
  ), logged_contacts as materialized (
    select distinct contact_id from logs_in_range
  ), eligible_contacts as materialized (
    select
      contacts.id,
      case when p_report_scope = 'beat'
        then public.cc_beat_dashboard_answers(beat_answer.project_answers)->>'verification'
        else status.verification_status
      end as verification_status
    from public.contacts_master contacts
    join logged_contacts logged on logged.contact_id = contacts.id
     join scope_ba_dates scopes
      on scopes.record_date = contacts.record_date
     and scopes.ba_code = upper(trim(coalesce(contacts.ba_code, '')))
     and scopes.report_scope = p_report_scope
    join public.report_publications publication
      on publication.record_date = contacts.record_date
     and publication.report_scope = p_report_scope
     and publication.status = 'published'
     left join lateral (
       select log.verification_status
       from public.contact_call_logs log
       where p_report_scope = 'regular'
         and log.contact_id = contacts.id
       order by log.created_at desc, log.id desc
       limit 1
     ) status on true
    left join lateral (
      select log.project_answers
      from public.contact_call_logs log
      where p_report_scope = 'beat'
        and log.contact_id = contacts.id
        and log.call_status = 'Called'
        and lower(trim(coalesce(log.dialing_result, ''))) = 'answered'
        and log.project_answers->>'questionnaire' = 'beat'
      order by log.created_at desc, log.id desc
      limit 1
    ) beat_answer on true
    where (
        coalesce(cardinality(p_ba_codes), 0) = 0
        or upper(trim(coalesce(contacts.ba_code, ''))) = any(p_ba_codes)
      )
      and (
        v_role = 'superadmin'
        or exists (
          select 1
          from public.ba_master ba
          join public.ba_scope_assignments assignment
            on assignment.ba_id = ba.id
           and assignment.effective_from <= contacts.record_date
           and (assignment.effective_to is null or assignment.effective_to >= contacts.record_date)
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
      )
  ), activity as materialized (
    select
      logs.created_by,
      logs.contact_id,
      logs.created_at,
      contacts.verification_status
    from logs_in_range logs
    join eligible_contacts contacts on contacts.id = logs.contact_id
  )
  select
    activity.created_by,
    coalesce(profile.full_name, profile.email, 'CSR User')::text,
    coalesce(profile.email, '-')::text,
    count(distinct activity.contact_id)::bigint,
    count(*)::bigint,
    count(distinct activity.contact_id) filter (where activity.verification_status = 'Verified')::bigint,
    count(distinct activity.contact_id) filter (where activity.verification_status = 'Not Verified')::bigint,
    count(distinct activity.contact_id) filter (where activity.verification_status is null)::bigint,
    max(activity.created_at)
  from activity
  join public.profiles profile
    on profile.id = activity.created_by
   and profile.role = 'csr'
  group by activity.created_by, profile.full_name, profile.email
  order by count(*) desc, coalesce(profile.full_name, profile.email, 'CSR User');
end;
$function$;

revoke all on function public.get_admin_date_wise_attendance_v1(date, date, text, text[], text[], text[])
  from public, anon;
revoke all on function public.get_admin_csr_performance_v1(date, date, text, text[], uuid[])
  from public, anon;
grant execute on function public.get_admin_date_wise_attendance_v1(date, date, text, text[], text[], text[])
  to authenticated, service_role;
grant execute on function public.get_admin_csr_performance_v1(date, date, text, text[], uuid[])
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
