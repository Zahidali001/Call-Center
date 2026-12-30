begin;
set local statement_timeout = '0';

create table if not exists public.report_dashboard_daily_aggregates (
  record_date date not null,
  report_scope text not null check (report_scope in ('regular', 'beat')),
  publication_version integer not null,
  ba_code text,
  team_code text,
  resource_type text,
  total_contacts bigint not null,
  total_called bigint not null,
  total_verified bigint not null,
  not_verified bigint not null,
  pending bigint not null,
  total_call_attempts bigint not null,
  summary_answered bigint not null,
  summary_ringing_no_answer bigint not null,
  summary_invalid_number bigint not null,
  summary_not_responding bigint not null,
  summary_call_again bigint not null,
  summary_not_available bigint not null,
  summary_not_interested bigint not null,
  summary_hangup bigint not null,
  breakdown_called bigint not null,
  breakdown_verified bigint not null,
  breakdown_answered bigint not null,
  breakdown_not_answered bigint not null,
  breakdown_not_responding bigint not null,
  breakdown_ringing_no_answer bigint not null,
  breakdown_invalid_number bigint not null,
  breakdown_not_available bigint not null,
  breakdown_hangup bigint not null,
  breakdown_call_again bigint not null,
  breakdown_not_interested bigint not null,
  breakdown_other_not_answered bigint not null,
  breakdown_answered_verified bigint not null,
  breakdown_pack_sale_no bigint not null,
  breakdown_respondent_not_verified bigint not null,
  breakdown_not_smoker bigint not null,
  breakdown_ba_intercepted_no bigint not null,
  breakdown_other_answered_issues bigint not null,
  beat_verified bigint not null,
  beat_not_verified bigint not null,
  beat_pending bigint not null,
  beat_answered_verified bigint not null,
  beat_pack_sale_no bigint not null,
  beat_respondent_not_verified bigint not null,
  beat_not_smoker bigint not null,
  beat_ba_intercepted_no bigint not null,
  beat_other_answered_issues bigint not null
);

create index if not exists report_dashboard_daily_scope_date_version_idx
  on public.report_dashboard_daily_aggregates
    (report_scope, record_date, publication_version);

create index if not exists report_dashboard_daily_ba_scope_date_idx
  on public.report_dashboard_daily_aggregates
    (report_scope, ba_code, record_date, publication_version);

revoke all on public.report_dashboard_daily_aggregates
  from public, anon, authenticated;

create or replace function public.refresh_report_dashboard_daily_aggregates(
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
  -- Resolve each contact's latest log through the contact/time index once per publish.
  delete from public.report_dashboard_daily_aggregates
  where record_date = p_record_date
    and report_scope = p_report_scope
    and publication_version = p_publication_version;

  with scope_ba as materialized (
    select scope.record_date, scope.ba_code
    from public.report_scope_ba_dates(p_record_date, p_record_date) scope
    where scope.report_scope = p_report_scope
  ), contacts as materialized (
    select
      cm.id,
      cm.record_date,
      cm.ba_code,
      cm.team_code,
      cm.resource_type,
      coalesce(status.call_status, 'Not Called') as latest_call_status,
      status.verification_status as latest_verification_status,
      status.dialing_result as latest_dialing_result,
      status.respondent_verified as latest_respondent_verified,
      status.is_smoker as latest_is_smoker,
      status.ba_intercepted as latest_ba_intercepted,
      coalesce(latest_log.pack_sale_done, cm.pack_sale_done) as latest_pack_sale_done,
      beat_answer.project_answers as beat_project_answers
    from public.contacts_master cm
    join scope_ba scope
      on scope.record_date = cm.record_date
     and scope.ba_code = upper(trim(coalesce(cm.ba_code, '')))
    left join public.contact_latest_call_status status
      on status.contact_id = cm.id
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
      order by log.created_at desc
      limit 1
    ) beat_answer on true
    where cm.record_date = p_record_date
  ), scored as (
    select
      contacts.*,
      lower(trim(coalesce(contacts.latest_dialing_result, ''))) = 'answered' as is_answered,
      public.cc_beat_dashboard_answers(contacts.beat_project_answers) as beat_answers
    from contacts
  )
  insert into public.report_dashboard_daily_aggregates (
    record_date, report_scope, publication_version, ba_code, team_code, resource_type,
    total_contacts, total_called, total_verified, not_verified, pending,
    total_call_attempts, summary_answered, summary_ringing_no_answer,
    summary_invalid_number, summary_not_responding, summary_call_again,
    summary_not_available, summary_not_interested, summary_hangup,
    breakdown_called, breakdown_verified, breakdown_answered, breakdown_not_answered,
    breakdown_not_responding, breakdown_ringing_no_answer, breakdown_invalid_number,
    breakdown_not_available, breakdown_hangup, breakdown_call_again,
    breakdown_not_interested, breakdown_other_not_answered, breakdown_answered_verified,
    breakdown_pack_sale_no, breakdown_respondent_not_verified, breakdown_not_smoker,
    breakdown_ba_intercepted_no, breakdown_other_answered_issues,
    beat_verified, beat_not_verified, beat_pending, beat_answered_verified,
    beat_pack_sale_no, beat_respondent_not_verified, beat_not_smoker,
    beat_ba_intercepted_no, beat_other_answered_issues
  )
  select
    scored.record_date,
    p_report_scope,
    p_publication_version,
    scored.ba_code,
    scored.team_code,
    scored.resource_type,
    count(*)::bigint,
    count(*) filter (where scored.latest_call_status = 'Called')::bigint,
    count(*) filter (where scored.latest_verification_status = 'Verified')::bigint,
    count(*) filter (where scored.latest_verification_status = 'Not Verified')::bigint,
    count(*) filter (
      where scored.latest_verification_status is null
        or scored.latest_call_status in ('Pending', 'Not Called')
        or scored.latest_call_status is null
    )::bigint,
    count(*) filter (where scored.latest_call_status = 'Called')::bigint,
    count(*) filter (where scored.latest_dialing_result ilike 'answered')::bigint,
    count(*) filter (
      where scored.latest_dialing_result ilike '%ring%'
        or scored.latest_dialing_result ilike '%no answer%'
    )::bigint,
    count(*) filter (where scored.latest_dialing_result ilike '%invalid%')::bigint,
    count(*) filter (
      where scored.latest_dialing_result ilike '%not responding%'
        or scored.latest_dialing_result ilike '%power off%'
        or scored.latest_dialing_result ilike '%out of range%'
    )::bigint,
    count(*) filter (where scored.latest_dialing_result ilike '%call again%')::bigint,
    count(*) filter (where scored.latest_dialing_result ilike '%not available%')::bigint,
    count(*) filter (where scored.latest_dialing_result ilike '%not interested%')::bigint,
    count(*) filter (
      where scored.latest_dialing_result ilike '%hangup%'
        or scored.latest_dialing_result ilike '%hang up%'
    )::bigint,
    count(*) filter (where scored.latest_call_status = 'Called')::bigint,
    count(*) filter (where scored.latest_verification_status = 'Verified')::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called' and scored.is_answered
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called' and not scored.is_answered
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and lower(trim(coalesce(scored.latest_dialing_result, ''))) = 'not responding (power off/out of range)'
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and lower(trim(coalesce(scored.latest_dialing_result, ''))) = 'ringing but no answer'
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and lower(trim(coalesce(scored.latest_dialing_result, ''))) = 'invalid number'
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and lower(trim(coalesce(scored.latest_dialing_result, ''))) = 'not available'
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and lower(trim(coalesce(scored.latest_dialing_result, ''))) = 'hangup'
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and lower(trim(coalesce(scored.latest_dialing_result, ''))) = 'call again'
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and lower(trim(coalesce(scored.latest_dialing_result, ''))) = 'not interested'
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and lower(trim(coalesce(scored.latest_dialing_result, ''))) <> 'answered'
        and lower(trim(coalesce(scored.latest_dialing_result, ''))) not in (
          'not responding (power off/out of range)', 'ringing but no answer',
          'invalid number', 'not available', 'hangup', 'call again', 'not interested'
        )
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and scored.is_answered
        and scored.latest_pack_sale_done is distinct from false
        and scored.latest_verification_status = 'Verified'
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and scored.is_answered
        and scored.latest_pack_sale_done = false
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and scored.is_answered
        and scored.latest_pack_sale_done is distinct from false
        and scored.latest_verification_status is distinct from 'Verified'
        and scored.latest_respondent_verified = false
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and scored.is_answered
        and scored.latest_pack_sale_done is distinct from false
        and scored.latest_verification_status is distinct from 'Verified'
        and scored.latest_respondent_verified is distinct from false
        and scored.latest_is_smoker = false
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and scored.is_answered
        and scored.latest_pack_sale_done is distinct from false
        and scored.latest_verification_status is distinct from 'Verified'
        and scored.latest_respondent_verified is distinct from false
        and scored.latest_is_smoker is distinct from false
        and scored.latest_ba_intercepted = false
    )::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and scored.is_answered
        and scored.latest_pack_sale_done is distinct from false
        and scored.latest_verification_status is distinct from 'Verified'
        and scored.latest_respondent_verified is distinct from false
        and scored.latest_is_smoker is distinct from false
        and scored.latest_ba_intercepted is distinct from false
    )::bigint,
    count(*) filter (where scored.beat_answers->>'verification' = 'Verified')::bigint,
    count(*) filter (where scored.beat_answers->>'verification' = 'Not Verified')::bigint,
    count(*) filter (where scored.beat_answers->>'verification' is null)::bigint,
    count(*) filter (
      where scored.latest_call_status = 'Called'
        and scored.is_answered
        and scored.beat_answers->>'verification' = 'Verified'
    )::bigint,
    count(*) filter (
      where scored.is_answered and scored.beat_answers->>'q6' = 'false'
    )::bigint,
    count(*) filter (
      where scored.is_answered
        and scored.beat_answers->>'q6' is distinct from 'false'
        and scored.beat_answers->>'verification' is distinct from 'Verified'
        and scored.beat_answers->>'q1' = 'false'
    )::bigint,
    count(*) filter (
      where scored.is_answered
        and scored.beat_answers->>'q6' is distinct from 'false'
        and scored.beat_answers->>'verification' is distinct from 'Verified'
        and scored.beat_answers->>'q1' is distinct from 'false'
        and scored.beat_answers->>'q2' = 'false'
    )::bigint,
    count(*) filter (
      where scored.is_answered
        and scored.beat_answers->>'q6' is distinct from 'false'
        and scored.beat_answers->>'verification' is distinct from 'Verified'
        and scored.beat_answers->>'q1' is distinct from 'false'
        and scored.beat_answers->>'q2' is distinct from 'false'
        and scored.beat_answers->>'q4' = 'false'
    )::bigint,
    count(*) filter (
      where scored.is_answered
        and scored.beat_answers->>'q6' is distinct from 'false'
        and scored.beat_answers->>'verification' is distinct from 'Verified'
        and scored.beat_answers->>'q1' is distinct from 'false'
        and scored.beat_answers->>'q2' is distinct from 'false'
        and scored.beat_answers->>'q4' is distinct from 'false'
    )::bigint
  from scored
  group by scored.record_date, scored.ba_code, scored.team_code, scored.resource_type;
end;
$function$;

revoke all on function public.refresh_report_dashboard_daily_aggregates(date, text, integer)
  from public, anon, authenticated;

create or replace function public.publish_reporting_date(
  p_record_date date,
  p_report_scope text,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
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

  with scope_ba as materialized (
    select scope.record_date, scope.ba_code
    from public.report_scope_ba_dates(p_record_date, p_record_date) scope
    where scope.report_scope = p_report_scope
  )
  select
    count(*)::integer,
    count(*) filter (where contacts.assigned_to is not null)::integer,
    count(*) filter (where coalesce(status.call_status, 'Not Called') = 'Called')::integer
  into v_total, v_assigned, v_completed
  from public.contacts_master contacts
  join scope_ba scope
    on scope.record_date = contacts.record_date
   and scope.ba_code = upper(trim(coalesce(contacts.ba_code, '')))
  left join public.contact_latest_call_status status
    on status.contact_id = contacts.id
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
$function$;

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
    perform public.refresh_report_dashboard_daily_aggregates(
      publication.record_date,
      publication.report_scope,
      publication.version
    );
  end loop;
end;
$backfill$;

create or replace function public.refresh_report_dashboard_daily_aggregates_on_publish()
returns trigger
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
begin
  if new.status = 'published' and tg_op = 'INSERT' then
    perform public.refresh_report_dashboard_daily_aggregates(
      new.record_date,
      new.report_scope,
      new.version
    );
  elsif new.status = 'published'
    and (old.status is distinct from 'published' or old.version is distinct from new.version) then
    perform public.refresh_report_dashboard_daily_aggregates(
      new.record_date,
      new.report_scope,
      new.version
    );
  end if;
  return new;
end;
$function$;

revoke all on function public.refresh_report_dashboard_daily_aggregates_on_publish()
  from public, anon, authenticated;

drop trigger if exists refresh_dashboard_aggregates_on_publication
  on public.report_publications;
create trigger refresh_dashboard_aggregates_on_publication
after insert or update on public.report_publications
for each row execute function public.refresh_report_dashboard_daily_aggregates_on_publish();

create or replace function public.get_admin_dashboard_snapshot_v1(
  p_date_from date,
  p_date_to date,
  p_resource_types text[],
  p_ba_codes text[],
  p_team_codes text[],
  p_report_scope text
)
returns jsonb
language plpgsql
stable
security definer
set search_path to public, pg_temp
as $function$
begin
  if p_date_from is null or p_date_to is null or p_date_from > p_date_to then
    raise exception 'A valid dashboard date range is required.';
  end if;
  if p_report_scope is null or p_report_scope not in ('regular', 'beat') then
    raise exception 'A valid report scope is required.';
  end if;

  -- Summary and BA rows share one scan of the compact, versioned daily cache.
  return (
    with current_rows as materialized (
      select metrics.*
      from public.report_dashboard_daily_aggregates metrics
      join public.report_publications publication
        on publication.record_date = metrics.record_date
       and publication.report_scope = metrics.report_scope
       and publication.version = metrics.publication_version
       and publication.status = 'published'
      where (select public.cc_is_reporting())
        and metrics.report_scope = p_report_scope
        and metrics.record_date between p_date_from and p_date_to
        and metrics.ba_code is not null
        and trim(metrics.ba_code) <> ''
        and (
          coalesce(cardinality(p_ba_codes), 0) = 0
          or metrics.ba_code = any(p_ba_codes)
        )
    ),
    -- Match the prior client denominator: eligible BA dates before team/resource filters.
    eligible_dates as (
      select count(distinct record_date)::integer as date_count
      from current_rows
    ), filtered as materialized (
      select current_rows.*
      from current_rows
      where (
          coalesce(cardinality(p_resource_types), 0) = 0
          or 'ALL' = any(p_resource_types)
          or current_rows.resource_type = any(p_resource_types)
        )
        and (
          coalesce(cardinality(p_team_codes), 0) = 0
          or current_rows.team_code = any(p_team_codes)
        )
    ), summary_counts as (
      select
        coalesce(sum(total_contacts), 0)::bigint as total_contacts,
        coalesce(sum(total_called), 0)::bigint as total_called,
        coalesce(sum(total_verified), 0)::bigint as total_verified,
        coalesce(sum(not_verified), 0)::bigint as not_verified,
        coalesce(sum(pending), 0)::bigint as pending,
        coalesce(sum(total_call_attempts), 0)::bigint as total_call_attempts,
        coalesce(sum(summary_answered), 0)::bigint as answered,
        coalesce(sum(summary_ringing_no_answer), 0)::bigint as ringing_no_answer,
        coalesce(sum(summary_invalid_number), 0)::bigint as invalid_number,
        coalesce(sum(summary_not_responding), 0)::bigint as not_responding,
        coalesce(sum(summary_call_again), 0)::bigint as call_again,
        coalesce(sum(summary_not_available), 0)::bigint as not_available,
        coalesce(sum(summary_not_interested), 0)::bigint as not_interested,
        coalesce(sum(summary_hangup), 0)::bigint as hangup
      from filtered
    ), active_resources_total as (
      select
        count(distinct nullif(trim(ba_code), ''))::bigint as active_resources,
        count(distinct nullif(trim(ba_code), ''))
          filter (where resource_type = 'TMR')::bigint as active_resources_tmr,
        count(distinct nullif(trim(ba_code), ''))
          filter (where resource_type = 'BA')::bigint as active_resources_ba
      from filtered
    ), daily_active_resources as (
      select
        record_date,
        count(distinct nullif(trim(ba_code), ''))::bigint as daily_active_resources,
        count(distinct nullif(trim(ba_code), ''))
          filter (where resource_type = 'TMR')::bigint as daily_active_resources_tmr,
        count(distinct nullif(trim(ba_code), ''))
          filter (where resource_type = 'BA')::bigint as daily_active_resources_ba
      from filtered
      where record_date is not null
      group by record_date
    ), attendance as (
      select
        coalesce(sum(daily_active_resources), 0)::bigint as total_man_days,
        coalesce(sum(daily_active_resources_tmr), 0)::bigint as total_man_days_tmr,
        coalesce(sum(daily_active_resources_ba), 0)::bigint as total_man_days_ba
      from daily_active_resources
    ), summary_row as (
      select
        summary_counts.total_contacts,
        summary_counts.total_called,
        case when p_report_scope = 'beat'
          then coalesce((select sum(beat_verified) from filtered), 0)::bigint
          else summary_counts.total_verified
        end as total_verified,
        case when p_report_scope = 'beat'
          then coalesce((select sum(beat_not_verified) from filtered), 0)::bigint
          else summary_counts.not_verified
        end as not_verified,
        case when p_report_scope = 'beat'
          then coalesce((select sum(beat_pending) from filtered), 0)::bigint
          else summary_counts.pending
        end as pending,
        summary_counts.total_call_attempts,
        summary_counts.answered,
        summary_counts.ringing_no_answer,
        summary_counts.invalid_number,
        summary_counts.not_responding,
        summary_counts.call_again,
        summary_counts.not_available,
        summary_counts.not_interested,
        summary_counts.hangup,
        active_resources_total.active_resources,
        active_resources_total.active_resources_tmr,
        active_resources_total.active_resources_ba,
        coalesce(round(attendance.total_man_days::numeric / nullif(eligible_dates.date_count, 0), 2), 0)
          as avg_active_resources_per_day,
        coalesce(round(attendance.total_man_days_tmr::numeric / nullif(eligible_dates.date_count, 0), 2), 0)
          as avg_active_resources_per_day_tmr,
        coalesce(round(attendance.total_man_days_ba::numeric / nullif(eligible_dates.date_count, 0), 2), 0)
          as avg_active_resources_per_day_ba,
        attendance.total_man_days,
        attendance.total_man_days_tmr,
        attendance.total_man_days_ba
      from summary_counts
      cross join active_resources_total
      cross join attendance
      cross join eligible_dates
    ), breakdown_rows as (
      select
        coalesce(nullif(trim(ba_code), ''), 'No BA') as ba_code,
        coalesce(sum(total_contacts), 0)::bigint as total_contacts,
        coalesce(sum(breakdown_called), 0)::bigint as called,
        case when p_report_scope = 'beat'
          then coalesce(sum(beat_verified), 0)::bigint
          else coalesce(sum(breakdown_verified), 0)::bigint
        end as verified,
        coalesce(sum(breakdown_answered), 0)::bigint as answered,
        coalesce(sum(breakdown_not_answered), 0)::bigint as not_answered,
        coalesce(sum(breakdown_not_responding), 0)::bigint as not_responding,
        coalesce(sum(breakdown_ringing_no_answer), 0)::bigint as ringing_no_answer,
        coalesce(sum(breakdown_invalid_number), 0)::bigint as invalid_number,
        coalesce(sum(breakdown_not_available), 0)::bigint as not_available,
        coalesce(sum(breakdown_hangup), 0)::bigint as hangup,
        coalesce(sum(breakdown_call_again), 0)::bigint as call_again,
        coalesce(sum(breakdown_not_interested), 0)::bigint as not_interested,
        coalesce(sum(breakdown_other_not_answered), 0)::bigint as other_not_answered,
        case when p_report_scope = 'beat'
          then coalesce(sum(beat_answered_verified), 0)::bigint
          else coalesce(sum(breakdown_answered_verified), 0)::bigint
        end as answered_verified,
        case when p_report_scope = 'beat'
          then coalesce(sum(beat_pack_sale_no), 0)::bigint
          else coalesce(sum(breakdown_pack_sale_no), 0)::bigint
        end as pack_sale_no,
        case when p_report_scope = 'beat'
          then coalesce(sum(beat_respondent_not_verified), 0)::bigint
          else coalesce(sum(breakdown_respondent_not_verified), 0)::bigint
        end as respondent_not_verified,
        case when p_report_scope = 'beat'
          then coalesce(sum(beat_not_smoker), 0)::bigint
          else coalesce(sum(breakdown_not_smoker), 0)::bigint
        end as not_smoker,
        case when p_report_scope = 'beat'
          then coalesce(sum(beat_ba_intercepted_no), 0)::bigint
          else coalesce(sum(breakdown_ba_intercepted_no), 0)::bigint
        end as ba_intercepted_no,
        case when p_report_scope = 'beat'
          then coalesce(sum(beat_other_answered_issues), 0)::bigint
          else coalesce(sum(breakdown_other_answered_issues), 0)::bigint
        end as other_answered_issues
      from filtered
      group by coalesce(nullif(trim(ba_code), ''), 'No BA')
    ), breakdown_json as (
      select coalesce(
        jsonb_agg(to_jsonb(breakdown_rows) order by breakdown_rows.ba_code),
        '[]'::jsonb
      ) as rows
      from breakdown_rows
    )
    select jsonb_build_object(
      'summary', to_jsonb(summary_row),
      'breakdown', breakdown_json.rows,
      'eligible_date_count', eligible_dates.date_count
    )
    from summary_row
    cross join breakdown_json
    cross join eligible_dates
  );
end;
$function$;

revoke all on function public.get_admin_dashboard_snapshot_v1(date, date, text[], text[], text[], text)
  from public, anon;
grant execute on function public.get_admin_dashboard_snapshot_v1(date, date, text[], text[], text[], text)
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
