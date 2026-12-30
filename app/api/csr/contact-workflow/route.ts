import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";
import { isBeatScope, normalizeBeatStatus, resolveContactProjectScope } from "@/lib/beat-questionnaire";

const jsonError = (message: string, status = 400) =>
  NextResponse.json({ error: message }, { status });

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

  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("role,is_active,can_view_contacts")
      .eq("id", user.id)
      .single();
    if (profileError || !profile || !profile.is_active) return jsonError("Unable to verify profile.", 403);

    const role = String(profile.role ?? "").toLowerCase();
    if (role === "csr") {
      // CSR access is checked against ownership below.
    } else if (
      !["admin", "superadmin", "viewer"].includes(role) ||
      (role !== "superadmin" && !profile.can_view_contacts)
    ) {
      return jsonError("You do not have access to contact workflows.", 403);
    }

    const contactId = Number(request.nextUrl.searchParams.get("contact_id"));
    if (!Number.isInteger(contactId) || contactId <= 0) return jsonError("A valid contact is required.");

    const { data: contact, error: contactError } = await admin
      .from("contacts_master")
      .select("id,assigned_to,ba_code,record_date,beat_status")
      .eq("id", contactId)
      .maybeSingle();
    if (contactError) throw contactError;
    if (!contact) return jsonError("Contact not found.", 404);
    if (role === "csr" && contact.assigned_to !== user.id) {
      return jsonError("You can only view your own assigned contacts.", 403);
    }

    const { scope, ambiguous } = await resolveContactProjectScope(
      admin,
      contact.ba_code,
      contact.record_date
    );
    if (ambiguous) return jsonError("This BA has overlapping project scopes for the contact date.", 409);

    if (!isBeatScope(scope)) {
      return NextResponse.json({ workflow: "standard", previousBeatAnswers: null, beatStatus: null });
    }

    const beatStatus = normalizeBeatStatus(contact.beat_status);
    if (!beatStatus) return jsonError("Beat Status is missing or invalid. Set it to Trial or Purchase in the upload data.", 409);

    const { data: previous, error: previousError } = await admin
      .from("contact_call_logs")
      .select("project_answers,created_at")
      .eq("contact_id", contactId)
      .eq("call_status", "Called")
      .eq("dialing_result", "Answered")
      .not("project_answers", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (previousError) throw previousError;

    return NextResponse.json({
      workflow: "beat",
      beatStatus,
      previousBeatAnswers: previous?.project_answers ?? null,
      previousAnsweredAt: previous?.created_at ?? null,
    });
  } catch (error: unknown) {
    console.error("contact workflow lookup failed", error);
    const message = error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error
        ? String(error.message)
        : "Unable to load the contact workflow.";
    return jsonError(message, 500);
  }
}
