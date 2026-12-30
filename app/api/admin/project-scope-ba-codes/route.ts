import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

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

  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id,role,is_active,resource_type_access")
    .eq("id", user.id)
    .single();
  if (profileError || !profile || !profile.is_active) return jsonError("Unable to verify profile.", 403);

  const params = request.nextUrl.searchParams;
  const phaseCode = params.get("phaseCode")?.trim() || null;
  const territoryCode = params.get("territoryCode")?.trim() || null;
  const resourceTypeCode = params.get("resourceTypeCode")?.trim() || null;
  const dateFrom = params.get("dateFrom")?.trim() || null;
  const dateTo = params.get("dateTo")?.trim() || null;

  if (!phaseCode && !territoryCode && !resourceTypeCode) {
    return NextResponse.json({ active: false, baCodes: [], scopeIds: [] });
  }

  const [phaseRes, territoryRes, resourceRes, accessRes] = await Promise.all([
    phaseCode ? admin.from("project_phases").select("id").eq("code", phaseCode).eq("is_active", true).maybeSingle() : Promise.resolve({ data: null, error: null }),
    territoryCode ? admin.from("territories").select("id").eq("code", territoryCode).eq("is_active", true).maybeSingle() : Promise.resolve({ data: null, error: null }),
    resourceTypeCode ? admin.from("resource_types").select("id,code").eq("code", resourceTypeCode).eq("is_active", true).maybeSingle() : Promise.resolve({ data: null, error: null }),
    admin.from("user_scope_access").select("scope_id").eq("user_id", user.id),
  ]);

  const dimensionError = phaseRes.error || territoryRes.error || resourceRes.error || accessRes.error;
  if (dimensionError) return jsonError(dimensionError.message, 500);
  if (phaseCode && !phaseRes.data) return NextResponse.json({ active: true, baCodes: [], scopeIds: [] });
  if (territoryCode && !territoryRes.data) return NextResponse.json({ active: true, baCodes: [], scopeIds: [] });
  if (resourceTypeCode && !resourceRes.data) return NextResponse.json({ active: true, baCodes: [], scopeIds: [] });

  let scopeQuery = admin
    .from("project_scopes")
    .select("id,phase_id,territory_id,resource_type_id")
    .eq("is_active", true);
  if (phaseRes.data?.id) scopeQuery = scopeQuery.eq("phase_id", phaseRes.data.id);
  if (territoryRes.data?.id) scopeQuery = scopeQuery.eq("territory_id", territoryRes.data.id);
  if (resourceRes.data?.id) scopeQuery = scopeQuery.eq("resource_type_id", resourceRes.data.id);

  const { data: scopes, error: scopeError } = await scopeQuery;
  if (scopeError) return jsonError(scopeError.message, 500);

  const explicit = new Set((accessRes.data ?? []).map((row: any) => row.scope_id));
  const rawResourceAccess = Array.isArray(profile.resource_type_access) ? profile.resource_type_access : ["ALL"];
  const normalizedAccess = rawResourceAccess.map((x: any) => String(x).trim().toUpperCase());

  const { data: resources, error: resourcesError } = await admin.from("resource_types").select("id,code").eq("is_active", true);
  if (resourcesError) return jsonError(resourcesError.message, 500);
  const allowedResourceIds = new Set((resources ?? [])
    .filter((r: any) => normalizedAccess.includes("ALL") || normalizedAccess.includes(String(r.code).toUpperCase()))
    .map((r: any) => r.id));

  const allowedScopes = (scopes ?? []).filter((scope: any) =>
    allowedResourceIds.has(scope.resource_type_id) && (profile.role === "superadmin" || explicit.has(scope.id))
  );
  const scopeIds = allowedScopes.map((scope: any) => scope.id);
  if (scopeIds.length === 0) return NextResponse.json({ active: true, baCodes: [], scopeIds: [] });

  let assignmentQuery = admin
    .from("ba_scope_assignments")
    .select("scope_id,ba_id,effective_from,effective_to")
    .in("scope_id", scopeIds);

  const from = dateFrom || dateTo;
  const to = dateTo || dateFrom;
  if (to) assignmentQuery = assignmentQuery.lte("effective_from", to);
  if (from) assignmentQuery = assignmentQuery.or(`effective_to.is.null,effective_to.gte.${from}`);
  if (!from && !to) assignmentQuery = assignmentQuery.is("effective_to", null);

  const { data: assignments, error: assignmentError } = await assignmentQuery;
  if (assignmentError) return jsonError(assignmentError.message, 500);

  const resolvedAssignments = [...(assignments ?? [])];
  let usedPreMasterFallback = false;

  // Project Master was introduced after some contact data already existed.
  // Resolve every selected scope independently because BA, TMR and DE scopes
  // may have different first snapshot dates. Existing effective-dated history
  // always wins; only scopes with no overlap can receive a pre-master fallback.
  const scopesWithHistory = new Set(
    resolvedAssignments.map((row: any) => row.scope_id).filter(Boolean)
  );
  const unresolvedScopeIds = scopeIds.filter((scopeId: string) => !scopesWithHistory.has(scopeId));

  if (unresolvedScopeIds.length > 0 && to) {
    const { data: unresolvedAssignments, error: unresolvedAssignmentError } = await admin
      .from("ba_scope_assignments")
      .select("scope_id,ba_id,effective_from,effective_to")
      .in("scope_id", unresolvedScopeIds)
      .order("effective_from", { ascending: true })
      .order("scope_id", { ascending: true });

    if (unresolvedAssignmentError) return jsonError(unresolvedAssignmentError.message, 500);

    const earliestDateByScope = new Map<string, string>();
    (unresolvedAssignments ?? []).forEach((row: any) => {
      if (!row.scope_id || !row.effective_from) return;
      const current = earliestDateByScope.get(row.scope_id);
      if (!current || row.effective_from < current) {
        earliestDateByScope.set(row.scope_id, row.effective_from);
      }
    });

    const fallbackAssignments = (unresolvedAssignments ?? []).filter((row: any) => {
      const fallbackDate = earliestDateByScope.get(row.scope_id);
      if (!fallbackDate || to >= fallbackDate) return false;
      return (
        row.effective_from <= fallbackDate &&
        (!row.effective_to || row.effective_to >= fallbackDate)
      );
    });

    if (fallbackAssignments.length > 0) {
      resolvedAssignments.push(...fallbackAssignments);
      usedPreMasterFallback = true;
    }
  }

  const baIds = Array.from(
    new Set(resolvedAssignments.map((row: any) => row.ba_id).filter(Boolean))
  );
  if (baIds.length === 0) {
    return NextResponse.json({
      active: true,
      baCodes: [],
      scopeIds,
      usedPreMasterFallback: false,
    });
  }

  const { data: bas, error: baError } = await admin
    .from("ba_master")
    .select("id,ba_code")
    .in("id", baIds);
  if (baError) return jsonError(baError.message, 500);

  const baCodeSet = new Set<string>();
  (bas ?? []).forEach((row: any) => {
    const code = String(row.ba_code || "").trim();
    if (!code) return;
    baCodeSet.add(code);

    // Older TMR/DE uploads sometimes used TMR-1 while Project Master used
    // TMR-01 (or the reverse). Include both harmless aliases so historical
    // filtering is not broken by leading-zero formatting alone.
    const simpleResourceCode = code.toUpperCase().match(/^(TMR|DE)-0*(\d+)$/);
    if (simpleResourceCode) {
      const numericPart = String(Number(simpleResourceCode[2]));
      baCodeSet.add(`${simpleResourceCode[1]}-${numericPart}`);
      baCodeSet.add(`${simpleResourceCode[1]}-${numericPart.padStart(2, "0")}`);
    }
  });
  const baCodes = Array.from(baCodeSet).sort();

  return NextResponse.json({ active: true, baCodes, scopeIds, usedPreMasterFallback });
}
