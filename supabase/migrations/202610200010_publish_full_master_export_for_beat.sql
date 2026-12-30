begin;

create or replace view public.published_full_master_export
with (security_invoker = true)
as
select full_master.*
from public.full_master_export full_master
cross join lateral (
  select public.report_scope_for_contact(
    full_master.ba_code,
    full_master.record_date
  ) as report_scope
) scope
join public.report_publications publication
  on publication.record_date = full_master.record_date
 and publication.report_scope = scope.report_scope
 and publication.status = 'published'
where scope.report_scope in ('regular', 'beat');

notify pgrst, 'reload schema';

commit;
