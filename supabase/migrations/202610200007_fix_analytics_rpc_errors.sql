begin;
set local statement_timeout = '0';

-- Recompile the already-installed RPCs with qualified resource-type references.
do $fix_functions$
declare
  function_row record;
  function_definition text;
  functions_updated integer := 0;
begin
  for function_row in
    select p.oid, p.proname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'get_published_integrity_by_resource',
        'get_admin_date_wise_attendance_v1',
        'get_admin_csr_performance_v1'
      )
    order by p.proname, p.pronargs desc
  loop
    function_definition := pg_get_functiondef(function_row.oid);
    function_definition := replace(
      function_definition,
      'trim(resource_type)',
      'trim(resource_types.resource_type)'
    );

    if function_row.proname = 'get_admin_csr_performance_v1' then
      function_definition := regexp_replace(
        function_definition,
        'with[[:space:]]+logs_in_range as materialized[[:space:]]*\(',
        'with scope_ba_dates as materialized (
    select scopes.record_date, scopes.ba_code, scopes.report_scope
    from public.report_scope_ba_dates(p_date_from, p_date_to) scopes
    where scopes.report_scope = p_report_scope
  ), logs_in_range as materialized (',
        'gi'
      );
      function_definition := regexp_replace(
        function_definition,
        'join public\.report_scope_ba_dates\(contacts\.record_date,[[:space:]]*contacts\.record_date\) scopes',
        'join scope_ba_dates scopes',
        'gi'
      );
      function_definition := regexp_replace(
        function_definition,
        'left join public\.contact_latest_call_status status[[:space:]]+on status\.contact_id = contacts\.id',
        $replacement$left join lateral (
       select log.verification_status
       from public.contact_call_logs log
       where p_report_scope = 'regular'
         and log.contact_id = contacts.id
       order by log.created_at desc, log.id desc
       limit 1
     ) status on true$replacement$,
        'gi'
      );
    end if;

    execute function_definition;
    functions_updated := functions_updated + 1;
  end loop;

  if functions_updated < 3 then
    raise exception 'Expected all three analytics RPCs before applying this repair migration.';
  end if;
end;
$fix_functions$;

notify pgrst, 'reload schema';

commit;
