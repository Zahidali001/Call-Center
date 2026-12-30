-- Fix publication version locking on PostgreSQL.
-- The per-date advisory lock already serializes publication attempts.

create or replace function public.publish_reporting_date(
  p_record_date date,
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

  perform pg_advisory_xact_lock(hashtext('report-date:' || p_record_date::text));

  if exists (
    select 1
    from public.report_publications
    where record_date = p_record_date
      and status = 'published'
  ) then
    raise exception 'The report for % is already published.', p_record_date;
  end if;

  select
    count(*)::integer,
    count(*) filter (where c.assigned_to is not null)::integer,
    count(*) filter (where c.latest_call_status = 'Called')::integer
  into v_total, v_assigned, v_completed
  from public.contacts_with_latest_call_status c
  where c.record_date = p_record_date;

  if v_total = 0 then
    raise exception 'No contacts exist for %.', p_record_date;
  end if;
  if v_assigned < v_total then
    raise exception '% contact(s) are still unassigned.', v_total - v_assigned;
  end if;
  if v_completed < v_total then
    raise exception '% contact(s) still have no call attempt.', v_total - v_completed;
  end if;

  insert into public.report_publications (
    record_date,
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
  on conflict (record_date) do update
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
    action,
    version,
    total_contacts,
    assigned_contacts,
    completed_contacts,
    actor_id
  )
  values (
    p_record_date,
    'published',
    v_version,
    v_total,
    v_assigned,
    v_completed,
    p_actor_id
  );

  return jsonb_build_object(
    'record_date', p_record_date,
    'status', 'published',
    'version', v_version,
    'total_contacts', v_total,
    'assigned_contacts', v_assigned,
    'completed_contacts', v_completed
  );
end;
$$;

revoke all on function public.publish_reporting_date(date, uuid)
  from public, anon, authenticated;
grant execute on function public.publish_reporting_date(date, uuid)
  to service_role;
