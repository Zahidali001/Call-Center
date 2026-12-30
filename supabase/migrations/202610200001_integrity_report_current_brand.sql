begin;

create or replace view public.published_contacts_with_latest_call_status
with (security_invoker = true)
as
select
  c.*,
  master.current_brand as source_current_brand
from public.contacts_with_latest_call_status c
join public.contacts_master master
  on master.id = c.id
join public.report_publications publication
  on publication.record_date = c.record_date
 and publication.report_scope = 'regular'
 and publication.status = 'published'
where public.report_scope_for_contact(c.ba_code, c.record_date) = 'regular';

create or replace view public.published_beat_contacts_with_latest_call_status
with (security_invoker = true)
as
select
  c.*,
  master.current_brand as source_current_brand
from public.contacts_with_latest_call_status c
join public.contacts_master master
  on master.id = c.id
join public.report_publications publication
  on publication.record_date = c.record_date
 and publication.report_scope = 'beat'
 and publication.status = 'published'
where public.report_scope_for_contact(c.ba_code, c.record_date) = 'beat';

grant select on public.published_contacts_with_latest_call_status to authenticated;
grant select on public.published_beat_contacts_with_latest_call_status to authenticated;

notify pgrst, 'reload schema';

commit;