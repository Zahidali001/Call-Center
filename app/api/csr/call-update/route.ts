import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";
import { getTodayString, isCSRDateEditable, normalizeCSRAccessSettings } from "@/app/csr/_lib/access";
import {
  createBeatAnswerSnapshot,
  isBeatScope,
  normalizeBeatAnswers,
  normalizeBeatStatus,
  resolveContactProjectScope,
} from "@/lib/beat-questionnaire";

function envClients(authHeader: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) return null;

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return { caller, admin };
}

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 });
  }

  const clients = envClients(authHeader);
  if (!clients) {
    return NextResponse.json({ success: false, message: "Missing Supabase environment variables." }, { status: 500 });
  }

  const { caller, admin } = clients;
  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 });
  }

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, role, is_active")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || profile.is_active === false) {
    return NextResponse.json({ success: false, message: "Your user profile is inactive or unavailable." }, { status: 403 });
  }

  const role = String(profile.role ?? "").toLowerCase();
  if (!["csr", "admin", "superadmin"].includes(role)) {
    return NextResponse.json({ success: false, message: "You do not have permission to update contacts." }, { status: 403 });
  }

  try {
    const body = await request.json();
    const contactId = Number(body?.contact_id);
    if (!Number.isFinite(contactId)) {
      return NextResponse.json({ success: false, message: "Invalid contact." }, { status: 400 });
    }

    const { data: contact, error: contactError } = await admin
      .from("contacts_master")
      .select("id, assigned_to, ba_code, record_date, beat_status")
      .eq("id", contactId)
      .single();

    if (contactError || !contact) {
      return NextResponse.json({ success: false, message: "Contact not found." }, { status: 404 });
    }

    if (role === "csr" && contact.assigned_to !== user.id) {
      return NextResponse.json({ success: false, message: "You can only update your own assigned contacts." }, { status: 403 });
    }

    const { scope, ambiguous } = await resolveContactProjectScope(
      admin,
      contact.ba_code,
      contact.record_date
    );
    if (ambiguous) {
      return NextResponse.json(
        { success: false, message: "This BA has overlapping project scopes for the contact date." },
        { status: 409 }
      );
    }

    const isBeat = isBeatScope(scope);
    const isAnswered = body?.call_status === "Called" && body?.dialing_result === "Answered";
    const beatStatus = isBeat ? normalizeBeatStatus(contact.beat_status) : null;
    if (isBeat && !beatStatus) {
      return NextResponse.json(
        { success: false, message: "Beat Status is missing or invalid. Set it to Trial or Purchase in the upload data." },
        { status: 409 }
      );
    }
    let projectAnswers = null;
    if (isBeat && isAnswered) {
      const submittedStatus = normalizeBeatStatus(body?.project_answers?.status);
      if (submittedStatus !== beatStatus) {
        return NextResponse.json(
          { success: false, message: "The questionnaire type does not match this contact's uploaded Status." },
          { status: 400 }
        );
      }
      const answers = normalizeBeatAnswers(body?.project_answers?.answers, beatStatus!);
      if (!answers) {
        return NextResponse.json(
          { success: false, message: "Answer the Beat questions using the selected Yes/No and current-product options." },
          { status: 400 }
        );
      }
      projectAnswers = createBeatAnswerSnapshot(beatStatus!, answers);
    } else if (!isBeat && body?.project_answers) {
      return NextResponse.json(
        { success: false, message: "Beat answers cannot be saved for this contact." },
        { status: 400 }
      );
    }

    if (role === "csr" && contact.record_date) {
      const recordDate = String(contact.record_date).slice(0, 10);
      const { data: settingsRow, error: settingsError } = await admin
        .from("csr_access_settings")
        .select("csr_id, can_access_past, can_edit_past, past_days_limit")
        .eq("csr_id", user.id)
        .maybeSingle();

      if (settingsError) throw settingsError;

      const settings = normalizeCSRAccessSettings(settingsRow, user.id);
      const todayStr = getTodayString();
      if (!isCSRDateEditable(recordDate, settings, todayStr)) {
        return NextResponse.json(
          {
            success: false,
            message: settings.can_access_past && !settings.can_edit_past
              ? "Past-date contacts are available for viewing only for your account."
              : "This contact is outside your permitted CSR editing window.",
          },
          { status: 403 }
        );
      }
    }

    const insertPayload = {
      contact_id: contactId,
      call_status: body?.call_status ?? "Called",
      verification_status: isBeat ? null : body?.verification_status ?? null,
      dialing_result: body?.dialing_result ?? null,
      respondent_verified: isBeat ? null : body?.respondent_verified ?? null,
      is_smoker: isBeat ? null : body?.is_smoker ?? null,
      current_smoke_brand: isBeat ? null : body?.current_smoke_brand ?? null,
      ba_intercepted: isBeat ? null : body?.ba_intercepted ?? null,
      stick_trial: isBeat ? null : body?.stick_trial ?? null,
      previous_brand_used: isBeat ? null : body?.previous_brand_used ?? null,
      ba_told_about_brand: isBeat ? null : body?.ba_told_about_brand ?? null,
      pack_sale_done: isBeat ? null : body?.pack_sale_done ?? null,
      lighter_given: isBeat ? null : body?.lighter_given ?? null,
      remarks: body?.remarks ?? null,
      project_answers: projectAnswers,
      created_by: user.id,
    };

    const { data: savedLog, error: insertError } = await admin
      .from("contact_call_logs")
      .insert(insertPayload)
      .select("created_at")
      .single();
    if (insertError) throw insertError;

    return NextResponse.json({ success: true, created_at: savedLog.created_at });
  } catch (error: unknown) {
    console.error("csr call-update error", error);
    const message = error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error
        ? String(error.message)
        : error && typeof error === "object" && "details" in error
          ? String(error.details)
          : "Failed to save call update.";
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
