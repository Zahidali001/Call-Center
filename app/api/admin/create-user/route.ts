import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

type AppRole = "superadmin" | "admin" | "csr" | "viewer";
type CreateUserPayload = {
  full_name?: string; email?: string; password?: string; role?: AppRole;
  resource_type_access?: string[]; scope_ids?: string[];
  is_active?: boolean; must_change_password?: boolean;
  can_view_dashboard?: boolean; can_view_ba_performance?: boolean;
  can_view_date_wise_integrity?: boolean; can_view_date_wise_attendance?: boolean;
  can_view_integrity_reports?: boolean; can_view_allocate_data?: boolean;
  can_view_csr_performance?: boolean; can_view_upload?: boolean; can_view_contacts?: boolean;
  can_view_csr_access_control?: boolean; can_view_upload_history?: boolean;
  can_download_reports?: boolean; can_manage_users?: boolean;
  can_view_project_management?: boolean; can_edit_project_management?: boolean;
};

const bad = (message: string, status = 400) => NextResponse.json({ error: message }, { status });
const bool = (v: unknown, fallback: boolean) => typeof v === "boolean" ? v : fallback;
const validRole = (v: unknown): v is AppRole => ["superadmin","admin","csr","viewer"].includes(String(v));

export async function POST(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) return bad("Missing Supabase environment variables.", 500);
  const body = await request.json().catch(() => null) as CreateUserPayload | null;
  if (!body) return bad("Invalid JSON body.");
  const fullName = (body.full_name || "").trim(), email = (body.email || "").trim().toLowerCase(), password = (body.password || "").trim();
  if (!fullName || !email || !password) return bad("Full name, email and temporary password are required.");
  if (password.length < 6) return bad("Password must be at least 6 characters.");
  if (!validRole(body.role)) return bad("Invalid role.");
  const resourceAccess = Array.isArray(body.resource_type_access) && body.resource_type_access.length ? Array.from(new Set(body.resource_type_access.map(x => String(x).toUpperCase()))) : ["ALL"];
  if (resourceAccess.includes("ALL")) resourceAccess.splice(0, resourceAccess.length, "ALL");

  const h = request.headers.get("authorization"); if (!h?.startsWith("Bearer ")) return bad("Missing authorization token.", 401);
  const caller = createClient(url, anon, { global: { headers: { Authorization: h } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: { user: callerUser } } = await caller.auth.getUser(); if (!callerUser) return bad("Unauthorized user.", 401);
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: callerProfile } = await admin.from("profiles").select("role,can_manage_users").eq("id", callerUser.id).single();
  if (!callerProfile || (callerProfile.role !== "superadmin" && !callerProfile.can_manage_users)) return bad("Insufficient permissions.", 403);
  if (callerProfile.role !== "superadmin" && body.role === "superadmin") return bad("Only Superadmin can create another Superadmin.", 403);
  const { data: existing } = await admin.from("profiles").select("id").eq("email", email).maybeSingle(); if (existing) return bad("A user with this email already exists.", 409);

  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: fullName, role: body.role } });
  if (created.error || !created.data.user) return bad(created.error?.message || "Failed to create auth user.");
  const id = created.data.user.id;
  const profilePayload = {
    id, full_name: fullName, email, role: body.role, is_active: bool(body.is_active, true), must_change_password: bool(body.must_change_password, true),
    resource_type_access: resourceAccess,
    can_view_dashboard: bool(body.can_view_dashboard, true), can_view_ba_performance: bool(body.can_view_ba_performance, true),
    can_view_date_wise_integrity: bool(body.can_view_date_wise_integrity, false), can_view_date_wise_attendance: bool(body.can_view_date_wise_attendance, false),
    can_view_integrity_reports: bool(body.can_view_integrity_reports, false), can_view_allocate_data: bool(body.can_view_allocate_data, false),
    can_view_csr_performance: bool(body.can_view_csr_performance, false), can_view_upload: bool(body.can_view_upload, false), can_view_contacts: bool(body.can_view_contacts, false),
    can_view_csr_access_control: bool(body.can_view_csr_access_control, false), can_view_upload_history: bool(body.can_view_upload_history, false),
    can_download_reports: bool(body.can_download_reports, false), can_manage_users: callerProfile.role === "superadmin" ? bool(body.can_manage_users, false) : false,
    can_view_project_management: bool(body.can_view_project_management, false), can_edit_project_management: bool(body.can_edit_project_management, false),
  };
  const { error: insertError } = await admin.from("profiles").insert(profilePayload);
  if (insertError) { await admin.auth.admin.deleteUser(id); return bad(insertError.message, 400); }

  const scopeIds = Array.from(new Set((body.scope_ids ?? []).filter(Boolean)));
  if (body.role !== "superadmin" && scopeIds.length) {
    const { data: valid } = await admin.from("project_scopes").select("id").in("id", scopeIds);
    if ((valid ?? []).length !== scopeIds.length) { await admin.from("profiles").delete().eq("id", id); await admin.auth.admin.deleteUser(id); return bad("One or more project scopes are invalid."); }
    const { error: accessError } = await admin.from("user_scope_access").insert(scopeIds.map(scope_id => ({ user_id: id, scope_id, created_by: callerUser.id })));
    if (accessError) { await admin.from("profiles").delete().eq("id", id); await admin.auth.admin.deleteUser(id); return bad(accessError.message, 400); }
  }
  return NextResponse.json({ success: true, message: "User created successfully.", user: { id, email, full_name: fullName, role: body.role } }, { status: 201 });
}
