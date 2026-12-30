import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";
import { normalizeBeatAnswerSnapshot, scoreBeatAnswers } from "@/lib/beat-questionnaire";

const MAX_PAGE_SIZE = 1000;
const CHUNK = 500;

type Purpose = "allocate" | "contacts";

function chunks<T>(items: T[], size = CHUNK) {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function authorize(request: NextRequest, purpose: Purpose) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) {
    return { error: NextResponse.json({ success: false, message: "Missing Supabase environment variables." }, { status: 500 }) } as const;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return { error: NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 }) } as const;
  }

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user) {
    return { error: NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 }) } as const;
  }

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, role, is_active, can_view_allocate_data, can_view_contacts")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || profile.is_active === false) {
    return { error: NextResponse.json({ success: false, message: "Your user profile is inactive or unavailable." }, { status: 403 }) } as const;
  }

  const role = String(profile.role ?? "").toLowerCase();
  const allowed = role === "superadmin" || (purpose === "allocate" ? profile.can_view_allocate_data === true : profile.can_view_contacts === true || role === "admin");
  if (!allowed) {
    return { error: NextResponse.json({ success: false, message: "You do not have permission to view this data." }, { status: 403 }) } as const;
  }

  return { admin, profile, user } as const;
}

function normalizeFinalStatus(value: unknown) {
  const text = String(value ?? "").trim();
  if (!text) return "Pending";
  if (text.toLowerCase() === "verified") return "Verified";
  if (text.toLowerCase() === "not verified") return "Not Verified";
  return text;
}

function integrityComplete(row: any) {
  const required = [
    row.latest_respondent_verified,
    row.latest_is_smoker,
    row.latest_ba_intercepted,
    row.latest_stick_trial,
    row.latest_ba_told_about_brand,
    row.latest_pack_sale_done,
    row.latest_lighter_given,
  ];
  return required.every((value) => value === true || value === false);
}

function deriveLifecycle(row: any, callAttempts: number) {
  const finalStatus = normalizeFinalStatus(row.latest_verification_status);
  const dialing = String(row.latest_dialing_result ?? "").trim().toLowerCase();
  const answered = dialing === "answered";
  const complete = answered && (row.latest_project_answers
    ? Boolean(row.latest_project_answers.verification?.complete)
    : integrityComplete(row));

  if (finalStatus === "Verified") {
    return { state: "VERIFIED_CLOSED", label: "Verified · Closed", callable: false, reason: "Integrity verification completed successfully" };
  }
  if (answered && complete && finalStatus === "Not Verified") {
    return { state: "NOT_VERIFIED_CLOSED", label: "Not Verified · Closed", callable: false, reason: "Answered integrity assessment is complete" };
  }
  if (dialing === "invalid number") {
    return { state: "INVALID_CLOSED", label: "Invalid Number · Closed", callable: false, reason: "Latest dialing result is Invalid Number" };
  }
  if (answered && !complete) {
    return { state: "INTEGRITY_INCOMPLETE", label: "Integrity Incomplete", callable: true, reason: "Answered call requires completion of integrity questions" };
  }
  if (callAttempts > 0) {
    return { state: "RETRYABLE", label: "Retryable", callable: true, reason: row.latest_dialing_result ? `Latest result: ${row.latest_dialing_result}` : "Previous attempt exists" };
  }
  return { state: "OPEN", label: "Open", callable: true, reason: "No CSR call attempt recorded" };
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const purpose: Purpose = sp.get("purpose") === "contacts" ? "contacts" : "allocate";
  const ctx = await authorize(request, purpose);
  if ("error" in ctx) return ctx.error;

  try {
    const page = Math.max(1, Number(sp.get("page") || 1));
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Number(sp.get("pageSize") || (purpose === "contacts" ? 500 : 1000))));
    const date = (sp.get("date") || "").trim();
    const resourceType = (sp.get("resourceType") || "").trim();
    const callStatus = (sp.get("callStatus") || "").trim();
    const finalStatus = (sp.get("finalStatus") || "").trim();
    const assignmentStatus = (sp.get("assignmentStatus") || "ALL").trim().toUpperCase();
    const assignedTo = (sp.get("assignedTo") || "").trim();
    const baCodes = sp.getAll("baCode").map((v) => v.trim()).filter(Boolean);

    const applyViewFilters = (q: any) => {
      if (date) q = q.eq("record_date", date);
      if (baCodes.length) q = q.in("ba_code", baCodes);
      if (resourceType && resourceType !== "ALL") q = q.eq("resource_type", resourceType);
      if (callStatus) q = q.eq("latest_call_status", callStatus);
      if (finalStatus === "Verified" || finalStatus === "Not Verified") q = q.eq("latest_verification_status", finalStatus);
      if (finalStatus === "Pending") q = q.is("latest_verification_status", null);
      if (assignedTo) q = q.eq("assigned_to", assignedTo);
      else if (assignmentStatus === "ASSIGNED") q = q.not("assigned_to", "is", null);
      else if (assignmentStatus === "UNASSIGNED") q = q.is("assigned_to", null);
      return q;
    };

    const selectFields = `
      id, customer_name, contact_number, ba_code, resource_type, record_date,
      latest_call_status, latest_verification_status, latest_dialing_result,
      latest_respondent_verified, latest_is_smoker, latest_current_smoke_brand,
      latest_ba_intercepted, latest_stick_trial, latest_previous_brand_used,
      latest_ba_told_about_brand, latest_pack_sale_done, latest_lighter_given,
      latest_remarks, latest_call_at, latest_called_by
    `;

    const from = (page - 1) * pageSize;
    let q = ctx.admin
      .from("contacts_with_latest_call_status")
      .select(selectFields, { count: "exact" })
      .order("record_date", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(from, from + pageSize - 1);
    q = applyViewFilters(q);
    const { data, error, count } = await q;
    if (error) throw error;
    const rawRows = data ?? [];
    const total = count ?? 0;

    const ids = rawRows.map((r) => Number(r.id));
    const masterMap = new Map<number, any>();
    const attempts = new Map<number, number>();
    const previousAnsweredMap = new Map<number, any>();

    if (ids.length) {
      await Promise.all(chunks(ids).map(async (idChunk) => {
        const [{ data: masters, error: masterError }, { data: logs, error: logError }] = await Promise.all([
          ctx.admin.from("contacts_master").select("id, record_date, assigned_to, assigned_to_name, assigned_at").in("id", idChunk),
          ctx.admin.from("contact_call_logs").select(`
            contact_id, dialing_result, verification_status, respondent_verified, is_smoker,
            current_smoke_brand, ba_intercepted, stick_trial, previous_brand_used, project_answers,
            ba_told_about_brand, pack_sale_done, lighter_given, remarks, created_at
          `).in("contact_id", idChunk).order("created_at", { ascending: false }),
        ]);
        if (masterError) throw masterError;
        if (logError) throw logError;
        for (const row of masters ?? []) masterMap.set(Number(row.id), row);
        for (const row of logs ?? []) {
          const contactId = Number(row.contact_id);
          attempts.set(contactId, (attempts.get(contactId) ?? 0) + 1);
          if (!previousAnsweredMap.has(contactId) && String(row.dialing_result ?? "").trim().toLowerCase() === "answered") {
            previousAnsweredMap.set(contactId, row);
          }
        }
      }));
    }

    const profileUserIds = Array.from(new Set([
      ...Array.from(masterMap.values()).map((r: any) => r.assigned_to).filter(Boolean),
      ...rawRows.map((r: any) => r.latest_called_by).filter(Boolean),
    ]));
    const profileMap = new Map<string, string>();
    if (profileUserIds.length) {
      const { data, error } = await ctx.admin.from("profiles").select("id, full_name, email").in("id", profileUserIds);
      if (error) throw error;
      for (const row of data ?? []) profileMap.set(String(row.id), row.full_name || row.email || String(row.id));
    }

    const contacts = rawRows.map((row) => {
      const master = masterMap.get(Number(row.id));
      const callAttempts = attempts.get(Number(row.id)) ?? 0;
      const assignedTo = master?.assigned_to ?? null;
      const worked = callAttempts > 0 || String(row.latest_call_status ?? "").toLowerCase() === "called";
      const previousAnswered = previousAnsweredMap.get(Number(row.id));
      const beatSnapshot = normalizeBeatAnswerSnapshot(previousAnswered?.project_answers);
      const beatScore = beatSnapshot
        ? scoreBeatAnswers(beatSnapshot.answers, beatSnapshot.status)
        : null;
      const latestIsAnswered = String(row.latest_dialing_result ?? "").trim().toLowerCase() === "answered";
      const latestVerificationStatus = latestIsAnswered && beatScore
        ? beatScore.verified === true
          ? "Verified"
          : beatScore.verified === false
            ? "Not Verified"
            : null
        : row.latest_verification_status;
      const latestProjectAnswers = latestIsAnswered && beatScore
        ? { verification: { complete: beatScore.complete } }
        : null;
      const lifecycle = deriveLifecycle({
        ...row,
        latest_verification_status: latestVerificationStatus,
        latest_project_answers: latestProjectAnswers,
      }, callAttempts);
      const previousAnsweredComplete = previousAnswered
        ? beatScore
          ? beatScore.complete
          : integrityComplete({
            latest_respondent_verified: previousAnswered.respondent_verified,
            latest_is_smoker: previousAnswered.is_smoker,
            latest_ba_intercepted: previousAnswered.ba_intercepted,
            latest_stick_trial: previousAnswered.stick_trial,
            latest_ba_told_about_brand: previousAnswered.ba_told_about_brand,
            latest_pack_sale_done: previousAnswered.pack_sale_done,
            latest_lighter_given: previousAnswered.lighter_given,
          })
        : false;
      return {
        ...row,
        record_date: row.record_date ?? master?.record_date ?? null,
        assigned_to: assignedTo,
        assigned_to_name: master?.assigned_to_name || (assignedTo ? profileMap.get(String(assignedTo)) ?? null : null),
        assigned_at: master?.assigned_at ?? null,
        call_attempts: callAttempts,
        worked,
        latest_verification_status: latestVerificationStatus,
        latest_project_answers: latestIsAnswered ? previousAnswered?.project_answers ?? null : null,
        lifecycle_state: lifecycle.state,
        lifecycle_label: lifecycle.label,
        further_csr_action_allowed: lifecycle.callable,
        lifecycle_reason: lifecycle.reason,
        workflow_locked: !lifecycle.callable,
        workflow_lock_reason: !lifecycle.callable ? lifecycle.reason : null,
        has_incomplete_answered: Boolean(previousAnswered) && !previousAnsweredComplete,
        previous_answered_respondent_verified: previousAnswered?.respondent_verified ?? null,
        previous_answered_is_smoker: previousAnswered?.is_smoker ?? null,
        previous_answered_current_smoke_brand: previousAnswered?.current_smoke_brand ?? null,
        previous_answered_ba_intercepted: previousAnswered?.ba_intercepted ?? null,
        previous_answered_stick_trial: previousAnswered?.stick_trial ?? null,
        previous_answered_previous_brand_used: previousAnswered?.previous_brand_used ?? null,
        previous_answered_ba_told_about_brand: previousAnswered?.ba_told_about_brand ?? null,
        previous_answered_pack_sale_done: previousAnswered?.pack_sale_done ?? null,
        previous_answered_lighter_given: previousAnswered?.lighter_given ?? null,
        previous_answered_remarks: previousAnswered?.remarks ?? null,
        previous_answered_verification_status: beatScore
          ? beatScore.verified === true
            ? "Verified"
            : beatScore.verified === false
              ? "Not Verified"
              : null
          : previousAnswered?.verification_status ?? null,
        previous_answered_at: previousAnswered?.created_at ?? null,
        latest_called_by_name: row.latest_called_by ? profileMap.get(String(row.latest_called_by)) ?? null : null,
        allocation_locked: worked,
        allocation_lock_reason: worked ? (lifecycle.callable ? "CSR work already exists — allocation locked" : lifecycle.reason) : null,
        normalized_final_status: normalizeFinalStatus(latestVerificationStatus),
      };
    });

    let csrs: any[] = [];
    if (purpose === "contacts") {
      const { data, error } = await ctx.admin.from("profiles").select("id, full_name, email, role, is_active").order("full_name", { ascending: true, nullsFirst: false });
      if (error) throw error;
      csrs = (data ?? []).filter((r: any) => String(r.role ?? "").toLowerCase() === "csr" && r.is_active !== false).map((r: any) => ({ id: r.id, label: r.full_name || r.email || r.id }));
    }

    return NextResponse.json({ success: true, contacts, total, page, pageSize, role: String(ctx.profile.role ?? "admin"), csrs });
  } catch (error: any) {
    console.error("admin contacts-data error", error);
    return NextResponse.json({ success: false, message: error?.message || error?.details || "Failed to load contact data." }, { status: 500 });
  }
}
