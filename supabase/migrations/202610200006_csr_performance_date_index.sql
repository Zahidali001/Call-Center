-- migrate:no-transaction

create index concurrently if not exists contact_call_logs_created_at_csr_contact_idx
  on public.contact_call_logs(created_at, created_by, contact_id);
