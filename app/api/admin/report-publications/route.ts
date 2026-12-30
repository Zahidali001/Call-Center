import { after, NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

export const maxDuration = 180;
import {
  syncFirebaseIntegrityDate,
  syncFirebasePublicationStatus,
  syncFirebasePublicationStatuses,
} from "@/lib/firebase-publication";
import type { FirebaseIntegrityDatePayload } from "@/lib/firebase-publication";

const jsonError = (message: string, status = 400) =>
  NextResponse.json({ error: message }, { status });

type PublicationSupabaseClient = ReturnType<typeof createClient>;

type PublicationStatusRow = {
  record_date: string;
  status: "in_progress" | "published" | "reopened";
  version: number;
  published_at: string | null;
};

function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

async function authorizeAdmin(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return { error: jsonError("Missing Supabase environment variables.", 500) } as const;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return { error: jsonError("Unauthorized.", 401) } as const;
  }

  const caller = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user) return { error: jsonError("Unauthorized.", 401) } as const;

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id,role,is_active")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || !profile.is_active) {
    return { error: jsonError("Unable to verify profile.", 403) } as const;
  }
  if (profile.role !== "admin" && profile.role !== "superadmin") {
    return { error: jsonError("Admin access is required.", 403) } as const;
  }

  return { admin, user } as const;
}

async function loadPublicationStatus(
  admin: PublicationSupabaseClient,
  dateFrom: string,
  dateTo: string,
  reportScope: "regular" | "beat",
) {
  const { data, error } = await admin.rpc("get_report_publication_status_admin", {
    p_date_from: dateFrom,
    p_date_to: dateTo,
    p_report_scope: reportScope,
  });

  if (error) throw error;

  return (data ?? []).map((row: {
    record_date: string;
    status: PublicationStatusRow["status"];
    version: number;
    total: number;
    assigned: number;
    completed: number;
    unassigned: number;
    remaining: number;
    completion_pct: number;
    ready: boolean;
    published_at: string | null;
  }) => ({
    recordDate: row.record_date,
    status: row.status,
    version: Number(row.version || 0),
    total: Number(row.total || 0),
    assigned: Number(row.assigned || 0),
    completed: Number(row.completed || 0),
    unassigned: Number(row.unassigned || 0),
    remaining: Number(row.remaining || 0),
    completionPct: Number(row.completion_pct || 0),
    ready: Boolean(row.ready),
    publishedAt: row.published_at || null,
  }));
}

type IntegritySummaryRow = {
  record_date: string | null;
  tl_code: string | null;
  ba_code: string | null;
  contacts: number | null;
  called: number | null;
  answered: number | null;
  verified: number | null;
};

async function fetchPublishedIntegritySummary(
  admin: PublicationSupabaseClient,
  dateFrom: string,
  dateTo: string,
) {
  const { data, error } = await admin.rpc("get_published_integrity_summary", {
    p_date_from: dateFrom,
    p_date_to: dateTo,
  });
  if (error) throw error;
  return (data || []) as IntegritySummaryRow[];
}

function buildFirebaseIntegrityPayload(
  rows: IntegritySummaryRow[],
): Record<string, FirebaseIntegrityDatePayload> {
  const grouped = new Map<
    string,
    Map<string, Map<string, { called: number; answered: number; verified: number }>>
  >();

  rows.forEach((row) => {
    const date = String(row.record_date || "").slice(0, 10);
    const baCode = String(row.ba_code || "").trim().toUpperCase();
    const tlCode = String(row.tl_code || "").trim().toUpperCase();
    if (!date || !baCode || !tlCode) return;

    const byTl = grouped.get(date) || new Map();
    const byBa = byTl.get(tlCode) || new Map();
    const summary = byBa.get(baCode) || { called: 0, answered: 0, verified: 0 };
    summary.called += Number(row.called || 0);
    summary.answered += Number(row.answered || 0);
    summary.verified += Number(row.verified || 0);
    byBa.set(baCode, summary);
    byTl.set(tlCode, byBa);
    grouped.set(date, byTl);
  });

  const syncedAt = new Date().toISOString();
  const output: Record<string, FirebaseIntegrityDatePayload> = {};

  grouped.forEach((byTl, date) => {
    const datePayload: FirebaseIntegrityDatePayload = {};
    byTl.forEach((byBa, tlCode) => {
      datePayload[tlCode] = {};
      byBa.forEach((summary, baCode) => {
        datePayload[tlCode][baCode] = {
          baCode,
          called: summary.called,
          answered: summary.answered,
          verified: summary.verified,
          syncedAt,
        };
      });
    });
    output[date] = datePayload;
  });

  return output;
}

export async function GET(request: NextRequest) {
  const ctx = await authorizeAdmin(request);
  if ("error" in ctx) return ctx.error;

  const dateFrom = request.nextUrl.searchParams.get("dateFrom")?.trim() || "";
  const dateTo = request.nextUrl.searchParams.get("dateTo")?.trim() || "";
  const reportScope = request.nextUrl.searchParams.get("reportScope") || "regular";
  if (!validDate(dateFrom) || !validDate(dateTo)) {
    return jsonError("A valid date range is required.");
  }
  if (dateFrom > dateTo) return jsonError("Date From cannot be after Date To.");
  if (reportScope !== "regular" && reportScope !== "beat") {
    return jsonError("A valid report scope is required.");
  }

  try {
    return NextResponse.json({
      rows: await loadPublicationStatus(ctx.admin, dateFrom, dateTo, reportScope),
    });
  } catch (error: any) {
    console.error("report publication status error", error);
    return jsonError(error?.message || "Unable to load publication status.", 500);
  }
}

async function syncFirebaseIntegrityAndPublication(
  admin: PublicationSupabaseClient,
  publicationRows: Array<{
    record_date: string;
    status: string;
    version?: number | null;
    published_at?: string | null;
  }>,
  dateFrom: string,
  dateTo: string,
) {
  const integritySummary = await fetchPublishedIntegritySummary(admin, dateFrom, dateTo);
  const payloadByDate = buildFirebaseIntegrityPayload(integritySummary);

  await Promise.all([
    Promise.all(
      publicationRows.map((publication) =>
        syncFirebaseIntegrityDate(
          publication.record_date,
          String(publication.status || "").toLowerCase() === "published"
            ? payloadByDate[publication.record_date] || {}
            : {},
        ),
      ),
    ),
    syncFirebasePublicationStatuses(publicationRows),
  ]);

  return integritySummary.reduce(
    (total, row) => total + Number(row.contacts || 0),
    0,
  );
}

export async function POST(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return jsonError("Missing Supabase environment variables.", 500);
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return jsonError("Unauthorized.", 401);
  }

  const token = authHeader.slice(7).trim();
  const caller = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const {
    data: { user },
    error: authError,
  } = await caller.auth.getUser();

  if (authError || !user) return jsonError("Unauthorized.", 401);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id,role,is_active")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || !profile.is_active) {
    return jsonError("Unable to verify profile.", 403);
  }
  if (profile.role !== "admin" && profile.role !== "superadmin") {
    return jsonError("Admin access is required.", 403);
  }

  const body = await request.json().catch(() => null);
  const action = String(body?.action ?? "");
  const recordDate = String(body?.record_date ?? "");
  const reportScope = String(body?.report_scope ?? "regular");

  if (action === "sync_firebase_publication_status") {
    const dateFrom = String(body?.date_from ?? "").trim();
    const dateTo = String(body?.date_to ?? "").trim();
    let query = admin
      .from("report_publications")
      .select("record_date,status,version,published_at")
      .eq("report_scope", "regular")
      .order("record_date", { ascending: true });

    if (dateFrom || dateTo) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
        return jsonError("A valid sync date range is required.");
      }
      if (dateFrom > dateTo) return jsonError("Sync Date From cannot be after Sync Date To.");
      query = query.gte("record_date", dateFrom).lte("record_date", dateTo);
    }

    const { data: publicationRows, error: publicationError } = await query;
    if (publicationError) return jsonError(publicationError.message, 500);

    try {
      const syncedContacts = await syncFirebaseIntegrityAndPublication(
        admin,
        publicationRows || [],
        dateFrom || "1900-01-01",
        dateTo || "2999-12-31",
      );
      return NextResponse.json({
        synced: (publicationRows || []).length,
        syncedContacts,
        firebaseSync: "success",
      });
    } catch (error: any) {
      return jsonError(error?.message || "Unable to sync publication statuses to Firebase.", 502);
    }
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(recordDate)) {
    return jsonError("A valid reporting date is required.");
  }
  if (reportScope !== "regular" && reportScope !== "beat") {
    return jsonError("A valid report scope is required.");
  }

  const rpcName =
    action === "publish_reporting_date"
      ? "publish_reporting_date"
      : action === "reopen_reporting_date"
        ? "reopen_reporting_date"
        : null;

  if (!rpcName) return jsonError("Invalid publication action.");

  const { data, error } = await admin.rpc(rpcName, {
    p_record_date: recordDate,
    p_report_scope: reportScope,
    p_actor_id: user.id,
  });

  if (error) {
    const conflict = /already published|not currently published|still have no call attempt|still unassigned|no contacts exist/i.test(error.message);
    const status = error.code === "57014" ? 503 : conflict ? 409 : 500;
    const message = error.code === "57014"
      ? "The database reached its query safety limit. The report was not changed; try again shortly."
      : error.message;
    return NextResponse.json({ error: message, code: error.code ?? null }, { status });
  }

  let firebaseSync: { status: "success" | "failed" | "skipped" | "pending"; error?: string } = {
    status: reportScope === "regular" ? "success" : "skipped",
  };
  if (reportScope === "regular") {
    firebaseSync = { status: "pending" };
    after(async () => {
      try {
        const publication = Array.isArray(data) ? data[0] : data;
        const status = publication?.status || (action === "publish_reporting_date" ? "published" : "reopened");
        const published = String(status).toLowerCase() === "published";
        const payloadByDate = published
          ? buildFirebaseIntegrityPayload(
              await fetchPublishedIntegritySummary(admin, recordDate, recordDate),
            )
          : {};
        await Promise.all([
          syncFirebaseIntegrityDate(recordDate, published ? payloadByDate[recordDate] || {} : {}),
          syncFirebasePublicationStatus(recordDate, {
            record_date: recordDate,
            status,
            version: publication?.version,
            published_at: publication?.published_at || publication?.publishedAt || null,
          }),
        ]);
      } catch (syncError) {
        console.error("Background Firebase publication sync failed", syncError);
      }
    });
  }

  return NextResponse.json({ data, firebaseSync });
}
