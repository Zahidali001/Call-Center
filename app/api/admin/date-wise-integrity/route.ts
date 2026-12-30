import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

const jsonError = (message: string, status = 400) =>
  NextResponse.json({ error: message }, { status });

const normalize = (value: unknown) => String(value ?? "").trim().toUpperCase();
const validDate = (value: string | null) => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));

export async function GET(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) return jsonError("Missing Supabase environment variables.", 500);

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return jsonError("Unauthorized.", 401);
  const token = authHeader.slice(7).trim();

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user) return jsonError("Unauthorized.", 401);

  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("role,is_active,can_view_date_wise_integrity,resource_type_access")
    .eq("id", user.id)
    .single();
  if (profileError || !profile || !profile.is_active) return jsonError("Unable to verify profile.", 403);
  if (profile.role !== "superadmin" && !profile.can_view_date_wise_integrity) {
    return jsonError("You do not have access to Date Wise Integrity.", 403);
  }

  const dateFrom = request.nextUrl.searchParams.get("dateFrom");
  const dateTo = request.nextUrl.searchParams.get("dateTo");
  const requestedResourceType = normalize(request.nextUrl.searchParams.get("resourceType"));
  const reportScope = request.nextUrl.searchParams.get("reportScope") || "regular";
  const resourceCodes = Array.from(new Set(
    (request.nextUrl.searchParams.get("resourceCodes") || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
  ));

  if (!validDate(dateFrom) || !validDate(dateTo)) return jsonError("A valid date range is required.");
  if (dateFrom! > dateTo!) return jsonError("Date From cannot be after Date To.");
  if (reportScope !== "regular" && reportScope !== "beat") return jsonError("A valid report scope is required.");
  if (resourceCodes.length > 1000) return jsonError("Too many resource codes selected.");

  const allowedTypes = Array.isArray(profile.resource_type_access)
    ? profile.resource_type_access.map(normalize).filter(Boolean)
    : ["ALL"];
  const hasAllResourceAccess = allowedTypes.includes("ALL");
  if (!hasAllResourceAccess && allowedTypes.length === 0) {
    return jsonError("No resource type access is configured for this account.", 403);
  }
  if (requestedResourceType && !hasAllResourceAccess && !allowedTypes.includes(requestedResourceType)) {
    return jsonError("You do not have access to this resource type.", 403);
  }

  const resourceTypes = requestedResourceType
    ? [requestedResourceType]
    : hasAllResourceAccess
      ? null
      : allowedTypes;
  const { data, error } = await caller
    .rpc("get_published_integrity_by_resource", {
      p_date_from: dateFrom,
      p_date_to: dateTo,
      p_report_scope: reportScope,
      p_resource_types: resourceTypes,
      p_ba_codes: resourceCodes.length ? resourceCodes.map(normalize) : null,
    })
    .abortSignal(request.signal);
  if (error) return jsonError(error.message, error.code === "57014" ? 503 : 500);
  return NextResponse.json({ rows: data ?? [] });
}
