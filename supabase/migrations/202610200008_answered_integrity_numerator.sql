begin;
set local statement_timeout = '0';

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

notify pgrst, 'reload schema';

commit;
