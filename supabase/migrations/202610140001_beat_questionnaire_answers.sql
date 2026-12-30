-- Store versioned Beat questionnaire answers on each call attempt.
-- Existing and non-Beat call logs remain unchanged with a NULL value.

alter table public.contact_call_logs
  add column if not exists project_answers jsonb;

create index if not exists contact_call_logs_project_answers_created_at_idx
  on public.contact_call_logs(contact_id, created_at desc)
  where project_answers is not null;

comment on column public.contact_call_logs.project_answers is
  'Versioned project-specific questionnaire answers for call attempts; Beat currently uses questionnaire=beat, version=1.';
