import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) return jsonError("Missing Supabase environment variables.", 500);

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return jsonError("Unauthorized.", 401);
  const token = authHeader.slice(7).trim();

  const caller = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user) return jsonError("Unauthorized.", 401);

  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, role, is_active, resource_type_access")
    .eq("id", user.id)
    .single();
  if (profileError || !profile || !profile.is_active) return jsonError("Unable to verify profile.", 403);

  const [phases, territories, resources, scopes, accessRows] = await Promise.all([
    admin.from("project_phases").select("id,code,name,is_active,display_order").eq("is_active", true).order("display_order"),
    admin.from("territories").select("id,code,name,is_active,display_order").eq("is_active", true).order("display_order"),
    admin.from("resource_types").select("id,code,name,is_active,display_order").eq("is_active", true).order("display_order"),
    admin.from("project_scopes").select("id,phase_id,territory_id,resource_type_id,is_active").eq("is_active", true),
    admin.from("user_scope_access").select("scope_id").eq("user_id", user.id),
  ]);
  const firstError = [phases.error, territories.error, resources.error, scopes.error, accessRows.error].find(Boolean);
  if (firstError) return jsonError(firstError.message, 500);

  const allScopes = scopes.data ?? [];
  const explicit = new Set((accessRows.data ?? []).map((r: any) => r.scope_id));
  const resourceAccess = Array.isArray(profile.resource_type_access) ? profile.resource_type_access : ["ALL"];
  const resourceIds = new Set((resources.data ?? []).filter((r: any) => resourceAccess.includes("ALL") || resourceAccess.includes(r.code)).map((r: any) => r.id));
  const allowedScopes = allScopes.filter((s: any) => resourceIds.has(s.resource_type_id) && (profile.role === "superadmin" || explicit.has(s.id)));
  const phaseIds = new Set(allowedScopes.map((s: any) => s.phase_id));
  const territoryIds = new Set(allowedScopes.map((s: any) => s.territory_id));
  const allowedResourceIds = new Set(allowedScopes.map((s: any) => s.resource_type_id));

  return NextResponse.json({
    role: profile.role,
    phases: (phases.data ?? []).filter((x: any) => profile.role === "superadmin" || phaseIds.has(x.id)),
    territories: (territories.data ?? []).filter((x: any) => profile.role === "superadmin" || territoryIds.has(x.id)),
    resourceTypes: (resources.data ?? []).filter((x: any) => profile.role === "superadmin" || allowedResourceIds.has(x.id)),
    scopes: allowedScopes,
  });
}
