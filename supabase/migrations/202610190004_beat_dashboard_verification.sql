begin;

create or replace function public.cc_beat_dashboard_answers(p_snapshot jsonb)
returns jsonb
language sql
immutable
parallel safe
set search_path to pg_catalog, pg_temp
as $function$
with answers as (
  select
    p_snapshot#>>'{answers,q1_respondent_verified}' as q1,
    case when p_snapshot->>'version' = '1'
      then p_snapshot#>>'{answers,q2_nicotine_user}'
      else p_snapshot#>>'{answers,q2_smoker}'
    end as q2,
    case when p_snapshot->>'version' = '1' then null::text
      else p_snapshot#>>'{answers,q3_nicotine_pouch_user}'
    end as q3,
    case when p_snapshot->>'version' = '1'
      then p_snapshot#>>'{answers,q3_ba_intercepted}'
      else p_snapshot#>>'{answers,q4_ba_intercepted}'
    end as q4,
    case when p_snapshot->>'version' = '1'
      then p_snapshot#>>'{answers,q4_pouch_trial}'
      else p_snapshot#>>'{answers,q5_pouch_trial}'
    end as q5,
    p_snapshot#>>'{answers,q6_sale_done}' as q6,
    p_snapshot#>>'{answers,q7_voucher_given}' as q7
)
select case
  when p_snapshot->>'questionnaire' is distinct from 'beat' then null
  else jsonb_build_object(
    'q1', q1,
    'q2', q2,
    'q3', q3,
    'q4', q4,
    'q5', q5,
    'q6', q6,
    'q7', q7,
    'verification', case
      when q1 = 'false'
        or q4 = 'false'
        or q5 = 'false'
        or q6 = 'false'
        or q7 = 'false'
        or (q2 = 'false' and q3 = 'false')
        then 'Not Verified'
      when q1 = 'true'
        and q4 = 'true'
        and q5 = 'true'
        and q6 = 'true'
        and q7 = 'true'
        and (q2 = 'true' or q3 = 'true')
        then 'Verified'
      else null
    end
  )
end
from answers;
$function$;

revoke all on function public.cc_beat_dashboard_answers(jsonb)
  from public, anon, authenticated;

create or replace function public.get_admin_dashboard_summary(
  p_date_from date,
  p_date_to date,
  p_resource_type text,
  p_ba_codes text[],
  p_team_codes text[],
  p_report_scope text
)
returns table (
  total_contacts bigint,
  total_called bigint,
  total_verified bigint,
  not_verified bigint,
  pending bigint,
  total_call_attempts bigint,
  answered bigint,
  ringing_no_answer bigint,
  invalid_number bigint,
  not_responding bigint,
  call_again bigint,
  not_available bigint,
  not_interested bigint,
  hangup bigint,
  active_resources bigint,
  active_resources_tmr bigint,
  active_resources_ba bigint,
  avg_active_resources_per_day numeric,
  avg_active_resources_per_day_tmr numeric,
  avg_active_resources_per_day_ba numeric,
  total_man_days bigint,
  total_man_days_tmr bigint,
  total_man_days_ba bigint
)
language plpgsql
stable
security definer
set search_path to public, pg_temp
as $function$
begin
  if p_report_scope is distinct from 'beat' then
    return query
    select * from public.get_admin_dashboard_summary(
      p_date_from, p_date_to, p_resource_type, p_ba_codes, p_team_codes
    );
    return;
  end if;

  return query
  with base as (
    select * from public.get_admin_dashboard_summary(
      p_date_from, p_date_to, p_resource_type, p_ba_codes, p_team_codes
    )
  ), filtered_beat as (
    select c.*
    from public.published_beat_contacts_with_latest_call_status c
    where (select public.cc_is_reporting())
      and (p_date_from is null or c.record_date >= p_date_from)
      and (p_date_to is null or c.record_date <= p_date_to)
      and (p_resource_type is null or p_resource_type = 'ALL' or c.resource_type = p_resource_type)
      and (p_ba_codes is null or array_length(p_ba_codes, 1) is null or c.ba_code = any(p_ba_codes))
      and (p_team_codes is null or array_length(p_team_codes, 1) is null or c.team_code = any(p_team_codes))
  ), latest_answers as (
    select distinct on (log.contact_id)
      log.contact_id,
      log.project_answers
    from public.contact_call_logs log
    join filtered_beat c on c.id = log.contact_id
    where log.call_status = 'Called'
      and lower(trim(coalesce(log.dialing_result, ''))) = 'answered'
      and log.project_answers->>'questionnaire' = 'beat'
    order by log.contact_id, log.created_at desc
  ), scored as (
    select
      c.latest_call_status,
      public.cc_beat_dashboard_answers(a.project_answers)->>'verification' as verification
    from filtered_beat c
    left join latest_answers a on a.contact_id = c.id
  ), beat_counts as (
    select
      count(*) filter (where verification = 'Verified')::bigint as verified,
      count(*) filter (where verification = 'Not Verified')::bigint as not_verified,
      count(*) filter (where verification is null)::bigint as pending
    from scored
  )
  select
    b.total_contacts,
    b.total_called,
    c.verified,
    c.not_verified,
    c.pending,
    b.total_call_attempts,
    b.answered,
    b.ringing_no_answer,
    b.invalid_number,
    b.not_responding,
    b.call_again,
    b.not_available,
    b.not_interested,
    b.hangup,
    b.active_resources,
    b.active_resources_tmr,
    b.active_resources_ba,
    b.avg_active_resources_per_day,
    b.avg_active_resources_per_day_tmr,
    b.avg_active_resources_per_day_ba,
    b.total_man_days,
    b.total_man_days_tmr,
    b.total_man_days_ba
  from base b
  cross join beat_counts c;
end;
$function$;

create or replace function public.get_admin_dashboard_breakdown(
  p_date_from date,
  p_date_to date,
  p_resource_type text,
  p_ba_codes text[],
  p_team_codes text[],
  p_report_scope text
)
returns table (
  ba_code text,
  total_contacts bigint,
  called bigint,
  verified bigint,
  answered bigint,
  not_answered bigint,
  not_responding bigint,
  ringing_no_answer bigint,
  invalid_number bigint,
  not_available bigint,
  hangup bigint,
  call_again bigint,
  not_interested bigint,
  other_not_answered bigint,
  answered_verified bigint,
  pack_sale_no bigint,
  respondent_not_verified bigint,
  not_smoker bigint,
  ba_intercepted_no bigint,
  other_answered_issues bigint
)
language plpgsql
stable
security definer
set search_path to public, pg_temp
as $function$
begin
  if p_report_scope is distinct from 'beat' then
    return query
    select * from public.get_admin_dashboard_breakdown(
      p_date_from, p_date_to, p_resource_type, p_ba_codes, p_team_codes
    );
    return;
  end if;

  return query
  with base as (
    select * from public.get_admin_dashboard_breakdown(
      p_date_from, p_date_to, p_resource_type, p_ba_codes, p_team_codes
    )
  ), filtered_beat as (
    select c.*
    from public.published_beat_contacts_with_latest_call_status c
    where (select public.cc_is_reporting())
      and (p_date_from is null or c.record_date >= p_date_from)
      and (p_date_to is null or c.record_date <= p_date_to)
      and (p_resource_type is null or p_resource_type = 'ALL' or c.resource_type = p_resource_type)
      and (p_ba_codes is null or array_length(p_ba_codes, 1) is null or c.ba_code = any(p_ba_codes))
      and (p_team_codes is null or array_length(p_team_codes, 1) is null or c.team_code = any(p_team_codes))
  ), latest_answers as (
    select distinct on (log.contact_id)
      log.contact_id,
      log.project_answers
    from public.contact_call_logs log
    join filtered_beat c on c.id = log.contact_id
    where log.call_status = 'Called'
      and lower(trim(coalesce(log.dialing_result, ''))) = 'answered'
      and log.project_answers->>'questionnaire' = 'beat'
    order by log.contact_id, log.created_at desc
  ), scored as (
    select
      c.id,
      coalesce(nullif(trim(c.ba_code), ''), 'No BA') as ba_code,
      c.latest_call_status,
      lower(trim(coalesce(c.latest_dialing_result, ''))) = 'answered' as is_answered,
      public.cc_beat_dashboard_answers(a.project_answers) as answers
    from filtered_beat c
    left join latest_answers a on a.contact_id = c.id
  ), corrected as (
    select
      scored.ba_code,
      count(*) filter (where answers->>'verification' = 'Verified')::bigint as verified,
      count(*) filter (
        where latest_call_status = 'Called'
          and is_answered
          and answers->>'verification' = 'Verified'
      )::bigint as answered_verified,
      count(*) filter (where is_answered and answers->>'q6' = 'false')::bigint as pack_sale_no,
      count(*) filter (
        where is_answered
          and answers->>'q6' is distinct from 'false'
          and answers->>'verification' is distinct from 'Verified'
          and answers->>'q1' = 'false'
      )::bigint as respondent_not_verified,
      count(*) filter (
        where is_answered
          and answers->>'q6' is distinct from 'false'
          and answers->>'verification' is distinct from 'Verified'
          and answers->>'q1' is distinct from 'false'
          and answers->>'q2' = 'false'
      )::bigint as not_smoker,
      count(*) filter (
        where is_answered
          and answers->>'q6' is distinct from 'false'
          and answers->>'verification' is distinct from 'Verified'
          and answers->>'q1' is distinct from 'false'
          and answers->>'q2' is distinct from 'false'
          and answers->>'q4' = 'false'
      )::bigint as ba_intercepted_no,
      count(*) filter (
        where is_answered
          and answers->>'q6' is distinct from 'false'
          and answers->>'verification' is distinct from 'Verified'
          and answers->>'q1' is distinct from 'false'
          and answers->>'q2' is distinct from 'false'
          and answers->>'q4' is distinct from 'false'
      )::bigint as other_answered_issues
    from scored
    group by scored.ba_code
  )
  select
    b.ba_code,
    b.total_contacts,
    b.called,
    coalesce(c.verified, 0)::bigint,
    b.answered,
    b.not_answered,
    b.not_responding,
    b.ringing_no_answer,
    b.invalid_number,
    b.not_available,
    b.hangup,
    b.call_again,
    b.not_interested,
    b.other_not_answered,
    coalesce(c.answered_verified, 0)::bigint,
    coalesce(c.pack_sale_no, 0)::bigint,
    coalesce(c.respondent_not_verified, 0)::bigint,
    coalesce(c.not_smoker, 0)::bigint,
    coalesce(c.ba_intercepted_no, 0)::bigint,
    coalesce(c.other_answered_issues, 0)::bigint
  from base b
  left join corrected c on c.ba_code = b.ba_code;
end;
$function$;

revoke all on function public.get_admin_dashboard_summary(date, date, text, text[], text[], text)
  from public, anon;
revoke all on function public.get_admin_dashboard_breakdown(date, date, text, text[], text[], text)
  from public, anon;
grant execute on function public.get_admin_dashboard_summary(date, date, text, text[], text[], text)
  to authenticated, service_role;
grant execute on function public.get_admin_dashboard_breakdown(date, date, text, text[], text[], text)
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
