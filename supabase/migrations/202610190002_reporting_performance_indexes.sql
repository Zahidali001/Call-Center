-- migrate:no-transaction

create index concurrently if not exists contacts_master_record_date_normalized_ba_idx
  on public.contacts_master(record_date, upper(trim(coalesce(ba_code, ''))));

create index concurrently if not exists contact_call_logs_beat_answered_contact_created_idx
  on public.contact_call_logs(contact_id, created_at desc)
  include (created_by, project_answers)
  where call_status = 'Called'
    and dialing_result = 'Answered'
    and project_answers is not null;
