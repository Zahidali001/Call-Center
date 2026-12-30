import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

function err(message: string, status = 400) { return NextResponse.json({ error: message }, { status }); }

async function clients(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) return { error: err("Missing Supabase environment variables.", 500) } as const;
  const h = request.headers.get("authorization");
  if (!h?.startsWith("Bearer ")) return { error: err("Unauthorized.", 401) } as const;
  const caller = createClient(url, anon, { global: { headers: { Authorization: h } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: { user } } = await caller.auth.getUser();
  if (!user) return { error: err("Unauthorized.", 401) } as const;
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: p } = await admin.from("profiles").select("role,can_manage_users,is_active").eq("id", user.id).single();
  if (!p || !p.is_active || (p.role !== "superadmin" && !p.can_manage_users)) return { error: err("Insufficient permissions.", 403) } as const;
  return { admin } as const;
}

export async function GET(request: NextRequest) {
  const c = await clients(request); if ("error" in c) return c.error;
  const [phases, territories, resources, scopes, access] = await Promise.all([
    c.admin.from("project_phases").select("id,code,name,is_active,display_order").eq("is_active", true).order("display_order"),
    c.admin.from("territories").select("id,code,name,is_active,display_order").eq("is_active", true).order("display_order"),
    c.admin.from("resource_types").select("id,code,name,is_active,display_order").eq("is_active", true).order("display_order"),
    c.admin.from("project_scopes").select("id,phase_id,territory_id,resource_type_id,is_active").eq("is_active", true),
    c.admin.from("user_scope_access").select("user_id,scope_id"),
  ]);
  const e = [phases.error, territories.error, resources.error, scopes.error, access.error].find(Boolean); if (e) return err(e.message, 500);
  return NextResponse.json({ phases: phases.data ?? [], territories: territories.data ?? [], resourceTypes: resources.data ?? [], scopes: scopes.data ?? [], access: access.data ?? [] });
}

export async function PUT(request: NextRequest) {
  const c = await clients(request); if ("error" in c) return c.error;
  const body = await request.json().catch(() => null) as { user_id?: string; scope_ids?: string[] } | null;
  const userId = body?.user_id?.trim(); const scopeIds = Array.from(new Set((body?.scope_ids ?? []).filter(Boolean)));
  if (!userId) return err("user_id is required.");
  const { data: target } = await c.admin.from("profiles").select("id,role").eq("id", userId).single();
  if (!target) return err("Target user not found.", 404);
  if (target.role === "superadmin") return NextResponse.json({ success: true, message: "Superadmin has unrestricted project access." });
  if (scopeIds.length) {
    const { data: valid } = await c.admin.from("project_scopes").select("id").in("id", scopeIds);
    if ((valid ?? []).length !== scopeIds.length) return err("One or more scope IDs are invalid.");
  }
  const { data: current } = await c.admin.from("user_scope_access").select("id,scope_id").eq("user_id", userId);
  const currentSet = new Set((current ?? []).map((x: any) => x.scope_id));
  const wanted = new Set(scopeIds);
  const add = scopeIds.filter(id => !currentSet.has(id));
  const removeIds = (current ?? []).filter((x: any) => !wanted.has(x.scope_id)).map((x: any) => x.id);
  if (add.length) { const { error } = await c.admin.from("user_scope_access").insert(add.map(scope_id => ({ user_id: userId, scope_id }))); if (error) return err(error.message, 500); }
  if (removeIds.length) { const { error } = await c.admin.from("user_scope_access").delete().in("id", removeIds); if (error) return err(error.message, 500); }
  return NextResponse.json({ success: true, scope_ids: scopeIds });
}
