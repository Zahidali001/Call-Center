-- Fast date-level status source used by reporting-page notices.
-- Off days are omitted because they have no contacts_master rows.

create index if not exists contacts_master_record_date_idx
  on public.contacts_master(record_date);

create or replace function public.get_reporting_date_status(
  p_date_from date,
  p_date_to date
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
    case
      when publication.status = 'published' then 'published'::text
      else 'in_process'::text
    end as status
  from (
    select distinct contacts.record_date
    from public.contacts_master contacts
    where contacts.record_date between p_date_from and p_date_to
      and contacts.record_date is not null
  ) dates
  left join public.report_publications publication
    on publication.record_date = dates.record_date
  order by dates.record_date;
end;
$$;

revoke all on function public.get_reporting_date_status(date, date)
  from public, anon;
grant execute on function public.get_reporting_date_status(date, date)
  to authenticated, service_role;

comment on function public.get_reporting_date_status(date, date) is
  'Returns actual data dates and whether each date is published; off days are excluded.';
