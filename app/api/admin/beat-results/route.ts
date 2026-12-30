import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";
import {
  BEAT_CURRENT_PRODUCT_OPTIONS,
  BEAT_QUESTIONS,
  getBeatQuestions,
  normalizeBeatAnswerSnapshot,
  normalizeBeatStatus,
  scoreBeatAnswers,
  type BeatAnswers,
  type BeatCurrentProduct,
  type BeatQuestionId,
  type BeatStatus,
} from "@/lib/beat-questionnaire";

const PAGE_SIZE = 1000;
const CONTACT_BATCH_SIZE = 100;
const PROFILE_BATCH_SIZE = 200;

type ReportContact = {
  id: number | string;
  record_date: string;
  ba_code: string | null;
  customer_name: string | null;
  contact_number: string | null;
  source_beat_status: string | null;
};
type BeatLog = {
  contact_id: number | string;
  call_status: string | null;
  dialing_result: string | null;
  remarks: string | null;
  created_at: string;
  created_by: string | null;
  project_answers: unknown;
};
type QuestionCount = {
  yes: number;
  no: number;
  unanswered: number;
  not_applicable: number;
  products: Record<BeatCurrentProduct, number>;
};

const validDate = (value: string | null) => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const jsonError = (message: string, status = 400) =>
  NextResponse.json({ success: false, message }, { status });
const isAnswered = (log: BeatLog) =>
  String(log.call_status ?? "").trim().toLowerCase() === "called" &&
  String(log.dialing_result ?? "").trim().toLowerCase() === "answered";
const answerResult = (verified: boolean | null) =>
  verified === true ? "Verified" : verified === false ? "Not Verified" : "Pending";

export async function GET(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) return jsonError("Missing Supabase environment variables.", 500);

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return jsonError("Unauthorized.", 401);
  const caller = createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user) return jsonError("Unauthorized.", 401);

  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("role,is_active,can_view_integrity_reports")
    .eq("id", user.id)
    .single();
  if (profileError || !profile || !profile.is_active) return jsonError("Unable to verify profile.", 403);
  if (profile.role !== "superadmin" && !profile.can_view_integrity_reports) {
    return jsonError("You do not have access to Beat results.", 403);
  }

  const recordDate = request.nextUrl.searchParams.get("record_date");
  if (!validDate(recordDate)) return jsonError("A valid record date is required.");

  try {
    const { data: publication, error: publicationError } = await admin
      .from("report_publications")
      .select("status")
      .eq("record_date", recordDate!)
      .eq("report_scope", "beat")
      .maybeSingle();
    if (publicationError) throw publicationError;
    if (publication?.status !== "published") {
      return NextResponse.json({
        available: false,
        record_date: recordDate,
        message: "Beat results will appear here after this date is published in Report Publishing.",
      });
    }

    const contacts: ReportContact[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await admin
        .from("published_beat_contacts_with_latest_call_status")
        .select("id,record_date,ba_code,customer_name,contact_number,source_beat_status")
        .eq("record_date", recordDate!)
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw error;
      contacts.push(...((data ?? []) as ReportContact[]));
      if (!data || data.length < PAGE_SIZE) break;
    }

    const contactIds = contacts.map((row) => Number(row.id));
    const logs: BeatLog[] = [];
    for (let start = 0; start < contactIds.length; start += CONTACT_BATCH_SIZE) {
      const batch = contactIds.slice(start, start + CONTACT_BATCH_SIZE);
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await admin
          .from("contact_call_logs")
          .select("contact_id,call_status,dialing_result,remarks,created_at,created_by,project_answers")
          .in("contact_id", batch)
          .order("contact_id", { ascending: true })
          .order("created_at", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        logs.push(...((data ?? []) as BeatLog[]));
        if (!data || data.length < PAGE_SIZE) break;
      }
    }

    const csrIds = Array.from(new Set(logs.map((log) => log.created_by).filter((id): id is string => Boolean(id))));
    const csrNames = new Map<string, string>();
    for (let start = 0; start < csrIds.length; start += PROFILE_BATCH_SIZE) {
      const batch = csrIds.slice(start, start + PROFILE_BATCH_SIZE);
      const { data, error } = await admin.from("profiles").select("id,full_name,email").in("id", batch);
      if (error) throw error;
      for (const row of data ?? []) csrNames.set(String(row.id), row.full_name || row.email || String(row.id));
    }

    const contactMap = new Map<number, ReportContact>(contacts.map((row) => [Number(row.id), row]));
    const logsByContact = new Map<number, BeatLog[]>();
    for (const log of logs) {
      const contactId = Number(log.contact_id);
      const entries = logsByContact.get(contactId) ?? [];
      entries.push(log);
      logsByContact.set(contactId, entries);
    }

    const assessmentFor = (log: BeatLog | null, snapshot: ReturnType<typeof normalizeBeatAnswerSnapshot>) => {
      if (!log || !isAnswered(log)) return "Not assessed";
      if (!snapshot) return log.project_answers ? "Legacy / not mapped" : "Not captured";
      return answerResult(scoreBeatAnswers(snapshot.answers, snapshot.status).verified);
    };

    const contactSummary = contacts.map((contact) => {
      const contactId = Number(contact.id);
      const status = normalizeBeatStatus(contact.source_beat_status);
      const entries = (logsByContact.get(contactId) ?? [])
        .slice()
        .sort((left, right) => left.created_at.localeCompare(right.created_at));
      const latestAttempt = entries.at(-1) ?? null;
      const answeredEntries = entries.filter(isAnswered);
      const latestAnswered = answeredEntries.at(-1) ?? null;
      // Prefer the newest valid current-form questionnaire. A later answered
      // call that has no/malformed legacy answers must not erase a saved form.
      const latestCurrentForm = [...answeredEntries].reverse().flatMap((log) => {
        const snapshot = normalizeBeatAnswerSnapshot(log.project_answers, status);
        return snapshot ? [{ log, snapshot }] : [];
      })[0] ?? null;
      const latestAnswerLog = latestCurrentForm?.log ?? latestAnswered;
      const latestSnapshot = latestCurrentForm?.snapshot ?? null;
      const latestScore = latestSnapshot ? scoreBeatAnswers(latestSnapshot.answers, latestSnapshot.status) : null;
      const effectiveStatus = status ?? latestSnapshot?.status ?? null;
      return {
        contact_id: contactId,
        record_date: String(contact.record_date ?? recordDate),
        ba_code: contact.ba_code,
        customer_name: contact.customer_name,
        contact_number: contact.contact_number,
        status: effectiveStatus,
        total_attempts: entries.length,
        latest_call_status: latestAttempt?.call_status ?? (entries.length ? null : "Not Called"),
        latest_dialing_result: latestAttempt?.dialing_result ?? (entries.length ? null : "No attempt yet"),
        latest_attempt_at: latestAttempt?.created_at ?? null,
        latest_attempt_csr: latestAttempt?.created_by ? csrNames.get(latestAttempt.created_by) ?? "—" : "—",
        answered_attempts: entries.filter(isAnswered).length,
        latest_answered_at: latestAnswerLog?.created_at ?? null,
        latest_answered_csr: latestAnswerLog?.created_by ? csrNames.get(latestAnswerLog.created_by) ?? "—" : "—",
        answers: latestSnapshot?.answers ?? null,
        verification: latestScore?.verified ?? null,
        verification_status: assessmentFor(latestAnswerLog, latestSnapshot),
        complete: latestScore?.complete ?? null,
        answer_state: latestSnapshot ? "Current form" : latestAnswered ? (latestAnswered.project_answers ? "Legacy / not mapped" : "Not captured") : "Not asked",
      };
    });

    const attemptCounts = new Map<string, number>();
    const attempts = logs.map((log) => {
      const contactId = Number(log.contact_id);
      const contact = contactMap.get(contactId);
      const expectedStatus = normalizeBeatStatus(contact?.source_beat_status);
      const answered = isAnswered(log);
      const snapshot = answered ? normalizeBeatAnswerSnapshot(log.project_answers, expectedStatus) : null;
      const score = snapshot ? scoreBeatAnswers(snapshot.answers, snapshot.status) : null;
      const attemptNumber = (attemptCounts.get(String(contactId)) ?? 0) + 1;
      attemptCounts.set(String(contactId), attemptNumber);
      const effectiveStatus = expectedStatus ?? snapshot?.status ?? null;
      return {
        attempt_id: `${contactId}-${log.created_at}-${attemptNumber}`,
        contact_id: contactId,
        record_date: String(contact?.record_date ?? recordDate),
        ba_code: contact?.ba_code ?? null,
        customer_name: contact?.customer_name ?? null,
        contact_number: contact?.contact_number ?? null,
        status: effectiveStatus,
        attempt_number: attemptNumber,
        created_at: log.created_at,
        csr_name: log.created_by ? csrNames.get(log.created_by) ?? "—" : "—",
        call_status: log.call_status ?? "—",
        dialing_result: log.dialing_result ?? "—",
        remarks: log.remarks ?? "",
        answers: snapshot?.answers ?? null as BeatAnswers | null,
        answered,
        answer_state: !answered ? "Not asked" : snapshot ? "Current form" : log.project_answers ? "Legacy / not mapped" : "Not captured",
        verification: score?.verified ?? null,
        verification_status: score ? answerResult(score.verified) : !answered ? "Not assessed" : log.project_answers ? "Legacy / not mapped" : "Not captured",
        complete: score?.complete ?? null,
      };
    });

    const questionCounts = Object.fromEntries(
      BEAT_QUESTIONS.map((question) => [question.id, {
        yes: 0,
        no: 0,
        unanswered: 0,
        not_applicable: 0,
        products: Object.fromEntries(BEAT_CURRENT_PRODUCT_OPTIONS.map((option) => [option, 0])) as Record<BeatCurrentProduct, number>,
      }])
    ) as Record<BeatQuestionId, QuestionCount>;
    const contactsWithAnswers = contactSummary.filter((row) => row.status && row.answers) as Array<typeof contactSummary[number] & { status: BeatStatus; answers: BeatAnswers }>;
    for (const row of contactsWithAnswers) {
      const applicable = new Set(getBeatQuestions(row.status).map((question) => question.id));
      for (const question of BEAT_QUESTIONS) {
        const count = questionCounts[question.id];
        if (!applicable.has(question.id)) {
          count.not_applicable += 1;
          continue;
        }
        const answer = row.answers[question.id];
        if (question.id === "q2_current_product") {
          if (answer === null) count.unanswered += 1;
          else count.products[answer as BeatCurrentProduct] += 1;
        } else if (answer === true) count.yes += 1;
        else if (answer === false) count.no += 1;
        else count.unanswered += 1;
      }
    }

    const statusCounts = {
      verified: contactSummary.filter((row) => row.verification_status === "Verified").length,
      not_verified: contactSummary.filter((row) => row.verification_status === "Not Verified").length,
      pending_verification: contactSummary.filter((row) => row.verification_status === "Pending").length,
      not_assessed: contactSummary.filter((row) => !["Verified", "Not Verified", "Pending"].includes(row.verification_status)).length,
      legacy_or_missing_answers: contactSummary.filter((row) => ["Legacy / not mapped", "Not captured"].includes(row.verification_status)).length,
      incomplete_questionnaires: contactSummary.filter((row) => row.complete === false).length,
    };
    const dialingCounts: Record<string, number> = {};
    for (const attempt of attempts) dialingCounts[attempt.dialing_result] = (dialingCounts[attempt.dialing_result] ?? 0) + 1;
    const attemptedContactCount = contactSummary.filter((row) => row.total_attempts > 0).length;
    const answeredAttemptCount = attempts.filter((row) => row.answered).length;
    const answeredContactCount = contactSummary.filter((row) => row.answered_attempts > 0).length;

    return NextResponse.json({
      record_date: recordDate,
      total_contacts: contacts.length,
      attempted_contacts: attemptedContactCount,
      not_called_contacts: contacts.length - attemptedContactCount,
      total_call_attempts: attempts.length,
      answered_attempts: answeredAttemptCount,
      other_attempts: attempts.length - answeredAttemptCount,
      answered_contacts: answeredContactCount,
      trial_contacts: contactSummary.filter((row) => row.status === "Trial").length,
      purchase_contacts: contactSummary.filter((row) => row.status === "Purchase").length,
      questionnaire_contacts: contactsWithAnswers.length,
      ...statusCounts,
      dialing_counts: dialingCounts,
      question_counts: questionCounts,
      contacts: contactSummary,
      attempts,
    });
  } catch (error: unknown) {
    console.error("admin Beat results error", error);
    const message = error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error
        ? String(error.message)
        : "Failed to load Beat results.";
    return jsonError(message, 500);
  }
}
