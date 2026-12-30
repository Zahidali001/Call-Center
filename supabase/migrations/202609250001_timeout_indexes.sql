-- Indexes supporting the latest-call status view and report date paging.
-- These are additive and do not change application data.

create index if not exists contacts_master_record_date_id_idx
  on public.contacts_master(record_date, id);

create index if not exists contacts_master_ba_record_date_idx
  on public.contacts_master(ba_code, record_date);

create index if not exists contacts_master_resource_record_date_idx
  on public.contacts_master(resource_type, record_date);

create index if not exists contacts_master_team_record_date_idx
  on public.contacts_master(team_code, record_date);

create index if not exists contact_call_logs_contact_created_at_idx
  on public.contact_call_logs(contact_id, created_at desc);
