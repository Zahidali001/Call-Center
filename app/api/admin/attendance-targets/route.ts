import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !anonKey || !serviceKey) {
    return jsonError("Missing Supabase environment variables.", 500);
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return jsonError("Unauthorized.", 401);

  const caller = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user) return jsonError("Unauthorized.", 401);

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("role,is_active,resource_type_access,can_view_date_wise_attendance")
    .eq("id", user.id)
    .single();
  if (profileError || !profile?.is_active || !profile.can_view_date_wise_attendance) {
    return jsonError("Date Wise Attendance access is required.", 403);
  }

  const params = request.nextUrl.searchParams;
  const dateFrom = params.get("dateFrom")?.trim();
  const dateTo = params.get("dateTo")?.trim();
  if (!dateFrom || !dateTo) return jsonError("dateFrom and dateTo are required.");

  const requestedScopeIds = (params.get("scopeIds") || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  const [scopeResult, resourceResult, accessResult] = await Promise.all([
    admin.from("project_scopes").select("id,resource_type_id").eq("is_active", true),
    admin.from("resource_types").select("id,code").eq("is_active", true),
    admin.from("user_scope_access").select("scope_id").eq("user_id", user.id),
  ]);
  const setupError = scopeResult.error || resourceResult.error || accessResult.error;
  if (setupError) return jsonError(setupError.message, 500);

  const rawAccess = Array.isArray(profile.resource_type_access)
    ? profile.resource_type_access
    : ["ALL"];
  const resourceAccess = rawAccess.map((value: unknown) => String(value).trim().toUpperCase());
  const allowedResourceIds = new Set(
    (resourceResult.data ?? [])
      .filter((resource) => resourceAccess.includes("ALL") || resourceAccess.includes(String(resource.code).toUpperCase()))
      .map((resource) => resource.id)
  );
  const explicitScopeIds = new Set((accessResult.data ?? []).map((row) => row.scope_id));
  const allowedScopeIds = (scopeResult.data ?? [])
    .filter((scope) =>
      allowedResourceIds.has(scope.resource_type_id) &&
      (profile.role === "superadmin" || explicitScopeIds.has(scope.id))
    )
    .map((scope) => scope.id);

  const allowedSet = new Set(allowedScopeIds);
  const effectiveScopeIds = requestedScopeIds.length > 0
    ? requestedScopeIds.filter((scopeId) => allowedSet.has(scopeId))
    : allowedScopeIds;
  if (effectiveScopeIds.length === 0) return NextResponse.json({ targets: [] });

  const { data: targets, error: targetError } = await admin
    .from("project_scope_attendance_targets")
    .select("project_scope_id,attendance_target,effective_from,effective_to")
    .in("project_scope_id", effectiveScopeIds)
    .lte("effective_from", dateTo)
    .or(`effective_to.is.null,effective_to.gte.${dateFrom}`)
    .order("effective_from", { ascending: true });
  if (targetError) return jsonError(targetError.message, 500);

  return NextResponse.json({ targets: targets ?? [] });
}
