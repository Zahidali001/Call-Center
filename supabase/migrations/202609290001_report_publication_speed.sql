-- Keep report publication summaries and Firebase payload inputs inside Postgres.
-- The API should not page every contact row into JavaScript for date-level work.

begin;

drop function if exists public.get_report_publication_status_admin(date, date);

create function public.get_report_publication_status_admin(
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
  with counts as (
    select
      c.record_date,
      count(*)::integer as total,
      count(*) filter (where c.assigned_to is not null)::integer as assigned,
      count(*) filter (where c.latest_call_status = 'Called')::integer as completed
    from public.contacts_with_latest_call_status c
    where c.record_date between p_date_from and p_date_to
      and c.record_date is not null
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
    case
      when counts.total > 0
        then round((counts.completed::numeric / counts.total::numeric) * 100, 1)
      else 0
    end,
    counts.total > 0
      and counts.assigned = counts.total
      and counts.completed = counts.total
      and coalesce(publication.status, '') <> 'published',
    publication.published_at
  from counts
  left join public.report_publications publication
    on publication.record_date = counts.record_date
  order by counts.record_date desc;
$$;

revoke all on function public.get_report_publication_status_admin(date, date)
  from public, anon, authenticated;
grant execute on function public.get_report_publication_status_admin(date, date)
  to service_role;

drop function if exists public.get_published_integrity_summary(date, date);

create function public.get_published_integrity_summary(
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
      c.record_date,
      upper(trim(coalesce(c.ba_code, ''))) as ba_code,
      upper(trim(coalesce(c.team_code, ''))) as team_code,
      lower(trim(coalesce(c.latest_call_status, ''))) as call_status,
      lower(trim(coalesce(c.latest_dialing_result, ''))) as dialing_result,
      lower(trim(coalesce(c.latest_verification_status, ''))) as verification_status
    from public.published_contacts_with_latest_call_status c
    where c.record_date between p_date_from and p_date_to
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
    record_date,
    tl_code,
    ba_code,
    count(*)::integer,
    count(*) filter (where call_status = 'called')::integer,
    count(*) filter (where call_status = 'called' and dialing_result = 'answered')::integer,
    count(*) filter (where call_status = 'called' and verification_status = 'verified')::integer
  from classified
  where ba_code <> '' and tl_code <> ''
  group by record_date, tl_code, ba_code
  order by record_date, tl_code, ba_code;
$$;

revoke all on function public.get_published_integrity_summary(date, date)
  from public, anon, authenticated;
grant execute on function public.get_published_integrity_summary(date, date)
  to service_role;

commit;
