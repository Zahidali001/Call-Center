begin;
set local statement_timeout = '0';

create or replace function public.get_integrity_report_export_page(
  p_date_from date,
  p_date_to date,
  p_report_scope text,
  p_resource_type text default 'ALL',
  p_ba_codes text[] default null,
  p_after_date date default null,
  p_after_id bigint default null,
  p_page_size integer default 1000
)
returns table (
  id bigint,
  record_date date,
  row_data jsonb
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
  v_requested_resource_type text;
  v_page_size integer;
begin
  if p_date_from is null or p_date_to is null or p_date_from > p_date_to then
    raise exception 'A valid reporting date range is required.';
  end if;
  if p_report_scope is null or p_report_scope not in ('regular', 'beat') then
    raise exception 'A valid report scope is required.';
  end if;
  if (p_after_date is null) <> (p_after_id is null) then
    raise exception 'A complete report paging cursor is required.';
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
    select coalesce(array_agg(distinct upper(trim(access_type))), array[]::text[])
    into v_resource_types
    from jsonb_array_elements_text(v_resource_access) as resource_types(access_type)
    where trim(access_type) <> '';
  else
    v_resource_types := array['ALL']::text[];
  end if;

  if v_role <> 'superadmin' and cardinality(v_resource_types) = 0 then
    raise exception 'No resource type access is configured for this account.';
  end if;

  v_requested_resource_type := upper(trim(coalesce(p_resource_type, 'ALL')));
  if v_requested_resource_type = '' then
    v_requested_resource_type := 'ALL';
  end if;
  if v_requested_resource_type <> 'ALL'
    and v_role <> 'superadmin'
    and not ('ALL' = any(v_resource_types)
      or v_requested_resource_type = any(v_resource_types)) then
    raise exception 'Selected resource type is outside your access scope.';
  end if;

  v_page_size := least(greatest(coalesce(p_page_size, 1000), 1), 1000);

  return query
  with ba_dates as materialized (
    select distinct
      contacts.record_date,
      upper(trim(coalesce(contacts.ba_code, ''))) as ba_code
    from public.contacts_master contacts
    join public.report_publications publication
      on publication.record_date = contacts.record_date
     and publication.report_scope = p_report_scope
     and publication.status = 'published'
    where contacts.record_date between p_date_from and p_date_to
      and (
        p_after_date is null
        or contacts.record_date > p_after_date
        or (contacts.record_date = p_after_date and contacts.id > p_after_id)
      )
      and (
        coalesce(cardinality(p_ba_codes), 0) = 0
        or contacts.ba_code = any(p_ba_codes)
      )
      and (
        (
          v_requested_resource_type = 'ALL'
          and (
            v_role = 'superadmin'
            or 'ALL' = any(v_resource_types)
            or contacts.resource_type = any(v_resource_types)
          )
        )
        or (
          v_requested_resource_type <> 'ALL'
          and contacts.resource_type = v_requested_resource_type
        )
      )
  ), classified_scopes as materialized (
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
  ), matching_scopes as (
    select
      classified_scopes.record_date,
      classified_scopes.ba_code
    from classified_scopes
    where case
      when classified_scopes.assignment_count = 1 and classified_scopes.is_beat
        then 'beat'::text
      else 'regular'::text
    end = p_report_scope
  ), page_contacts as materialized (
    select
      contacts.id::bigint as id,
      contacts.record_date,
      contacts.ba_code,
      contacts.resource_type,
      contacts.customer_name,
      contacts.contact_number,
      contacts.current_brand
    from public.contacts_master contacts
    join matching_scopes scopes
      on scopes.record_date = contacts.record_date
     and scopes.ba_code = upper(trim(coalesce(contacts.ba_code, '')))
    join public.report_publications publication
      on publication.record_date = contacts.record_date
     and publication.report_scope = p_report_scope
     and publication.status = 'published'
    where contacts.record_date between p_date_from and p_date_to
      and (
        p_after_date is null
        or contacts.record_date > p_after_date
        or (contacts.record_date = p_after_date and contacts.id > p_after_id)
      )
      and (
        coalesce(cardinality(p_ba_codes), 0) = 0
        or contacts.ba_code = any(p_ba_codes)
      )
      and (
        (
          v_requested_resource_type = 'ALL'
          and (
            v_role = 'superadmin'
            or 'ALL' = any(v_resource_types)
            or contacts.resource_type = any(v_resource_types)
          )
        )
        or (
          v_requested_resource_type <> 'ALL'
          and contacts.resource_type = v_requested_resource_type
        )
      )
    order by contacts.record_date, contacts.id
    limit v_page_size
  )
  select
    contacts.id,
    contacts.record_date,
    jsonb_build_object(
      'id', contacts.id,
      'record_date', contacts.record_date,
      'ba_code', contacts.ba_code,
      'resource_type', contacts.resource_type,
      'customer_name', contacts.customer_name,
      'contact_number', contacts.contact_number,
      'source_current_brand', contacts.current_brand,
      'latest_call_status', latest.call_status,
      'latest_dialing_result', latest.dialing_result,
      'latest_verification_status', case
        when p_report_scope = 'beat' then latest_beat.answers->>'verification'
        else latest.verification_status
      end,
      'latest_respondent_verified', case
        when p_report_scope = 'beat' then nullif(latest_beat.answers->>'q1', '')::boolean
        else latest.respondent_verified
      end,
      'latest_is_smoker', case
        when p_report_scope = 'beat' then nullif(latest_beat.answers->>'q2', '')::boolean
        else latest.is_smoker
      end,
      'latest_current_smoke_brand', latest.current_smoke_brand,
      'latest_ba_intercepted', case
        when p_report_scope = 'beat' then nullif(latest_beat.answers->>'q4', '')::boolean
        else latest.ba_intercepted
      end,
      'latest_stick_trial', latest.stick_trial,
      'latest_previous_brand_used', latest.previous_brand_used,
      'latest_ba_told_about_brand', latest.ba_told_about_brand,
      'latest_pack_sale_done', case
        when p_report_scope = 'beat' then nullif(latest_beat.answers->>'q6', '')::boolean
        else latest.pack_sale_done
      end,
      'latest_lighter_given', latest.lighter_given,
      'latest_remarks', latest.remarks
    )
  from page_contacts contacts
  left join lateral (
    select
      call_log.call_status,
      call_log.dialing_result,
      call_log.verification_status,
      call_log.respondent_verified,
      call_log.is_smoker,
      call_log.current_smoke_brand,
      call_log.ba_intercepted,
      call_log.stick_trial,
      call_log.previous_brand_used,
      call_log.ba_told_about_brand,
      call_log.pack_sale_done,
      call_log.lighter_given,
      call_log.remarks
    from public.contact_call_logs call_log
    where call_log.contact_id = contacts.id
    order by call_log.created_at desc
    limit 1
  ) latest on true
  left join lateral (
    select public.cc_beat_dashboard_answers(call_log.project_answers) as answers
    from public.contact_call_logs call_log
    where p_report_scope = 'beat'
      and call_log.contact_id = contacts.id
      and call_log.call_status = 'Called'
      and lower(trim(coalesce(call_log.dialing_result, ''))) = 'answered'
      and call_log.project_answers->>'questionnaire' = 'beat'
    order by call_log.created_at desc
    limit 1
  ) latest_beat on true
  order by contacts.record_date, contacts.id;
end;
$$;

revoke all on function public.get_integrity_report_export_page(date, date, text, text, text[], date, bigint, integer)
  from public, anon, authenticated;
grant execute on function public.get_integrity_report_export_page(date, date, text, text, text[], date, bigint, integer)
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
