import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

function jsonError(message: string, status = 400) {
  return NextResponse.json({ success: false, message }, { status });
}

async function getAdminClient(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !anon || !service) {
    return { error: jsonError("Missing Supabase environment variables.", 500) } as const;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return { error: jsonError("Unauthorized.", 401) } as const;
  }

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const {
    data: { user },
    error: authError,
  } = await caller.auth.getUser();

  if (authError || !user) {
    return { error: jsonError("Unauthorized.", 401) } as const;
  }

  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, role, is_active, can_manage_users")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || profile.is_active === false) {
    return { error: jsonError("Your admin profile is inactive or unavailable.", 403) } as const;
  }

  const role = String(profile.role ?? "").toLowerCase();
  if (role !== "superadmin" && role !== "admin" && !profile.can_manage_users) {
    return { error: jsonError("Insufficient permissions.", 403) } as const;
  }

  return { admin } as const;
}

export async function GET(request: NextRequest) {
  const c = await getAdminClient(request);
  if ("error" in c) return c.error;

  const [profilesResult, settingsResult] = await Promise.all([
    c.admin
      .from("profiles")
      .select("id, email, full_name, role, is_active")
      .eq("role", "csr")
      .eq("is_active", true)
      .order("full_name", { ascending: true }),
    c.admin
      .from("csr_access_settings")
      .select("csr_id, can_access_past, can_edit_past, past_days_limit"),
  ]);

  if (profilesResult.error) return jsonError(profilesResult.error.message, 500);
  if (settingsResult.error) return jsonError(settingsResult.error.message, 500);

  return NextResponse.json({
    success: true,
    profiles: profilesResult.data ?? [],
    settings: settingsResult.data ?? [],
  });
}

type AccessRow = {
  csr_id: string;
  can_access_past: boolean;
  can_edit_past: boolean;
  past_days_limit: number;
};

function normalizeRow(row: AccessRow): AccessRow {
  const canAccessPast = Boolean(row.can_access_past);
  const safeLimit = canAccessPast
    ? Math.max(0, Math.floor(Number(row.past_days_limit) || 0))
    : 0;

  return {
    csr_id: String(row.csr_id || "").trim(),
    can_access_past: canAccessPast,
    can_edit_past: canAccessPast ? Boolean(row.can_edit_past) : false,
    past_days_limit: safeLimit,
  };
}

export async function PUT(request: NextRequest) {
  const c = await getAdminClient(request);
  if ("error" in c) return c.error;

  const body = await request.json().catch(() => null) as
    | { row?: AccessRow; rows?: AccessRow[] }
    | null;

  const inputRows = body?.rows ?? (body?.row ? [body.row] : []);
  if (!Array.isArray(inputRows) || inputRows.length === 0) {
    return jsonError("No CSR access settings supplied.");
  }

  const rows = inputRows.map(normalizeRow);
  if (rows.some((row) => !row.csr_id)) {
    return jsonError("One or more CSR IDs are missing.");
  }

  const uniqueIds = Array.from(new Set(rows.map((row) => row.csr_id)));
  if (uniqueIds.length !== rows.length) {
    return jsonError("Duplicate CSR IDs were supplied.");
  }

  const { data: validProfiles, error: validError } = await c.admin
    .from("profiles")
    .select("id, role")
    .in("id", uniqueIds);

  if (validError) return jsonError(validError.message, 500);

  const validCsrIds = new Set(
    (validProfiles ?? [])
      .filter((profile: any) => String(profile.role ?? "").toLowerCase() === "csr")
      .map((profile: any) => profile.id)
  );

  if (rows.some((row) => !validCsrIds.has(row.csr_id))) {
    return jsonError("One or more CSR users were not found.", 404);
  }

  // DEV does not currently have a UNIQUE constraint on csr_access_settings.csr_id,
  // so Supabase upsert(..., { onConflict: "csr_id" }) fails. Handle save explicitly:
  // update existing CSR rows and insert only settings that do not exist yet.
  const { data: existingRows, error: existingError } = await c.admin
    .from("csr_access_settings")
    .select("csr_id")
    .in("csr_id", uniqueIds);

  if (existingError) return jsonError(existingError.message, 500);

  const existingIds = new Set((existingRows ?? []).map((item: any) => item.csr_id));

  for (const row of rows) {
    const values = {
      can_access_past: row.can_access_past,
      can_edit_past: row.can_edit_past,
      past_days_limit: row.past_days_limit,
    };

    if (existingIds.has(row.csr_id)) {
      const { error: updateError } = await c.admin
        .from("csr_access_settings")
        .update(values)
        .eq("csr_id", row.csr_id);

      if (updateError) return jsonError(updateError.message, 500);
    } else {
      const { error: insertError } = await c.admin
        .from("csr_access_settings")
        .insert({ csr_id: row.csr_id, ...values });

      if (insertError) return jsonError(insertError.message, 500);
      existingIds.add(row.csr_id);
    }
  }

  return NextResponse.json({ success: true, rows });
}
