import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

const bad = (message: string, status = 400) => NextResponse.json({ error: message }, { status });

function envClients(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) return { error: bad("Missing Supabase environment variables.", 500) } as const;
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return { error: bad("Unauthorized.", 401) } as const;
  const caller = createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  return { caller, admin } as const;
}

async function authorize(request: NextRequest) {
  const clients = envClients(request);
  if ("error" in clients) return { error: clients.error } as const;
  const { data: { user } } = await clients.caller.auth.getUser();
  if (!user) return { error: bad("Unauthorized.", 401) } as const;
  const { data: profile, error } = await clients.admin
    .from("profiles")
    .select("role,can_manage_users,is_active")
    .eq("id", user.id)
    .single();
  if (error || !profile || !profile.is_active || (profile.role !== "superadmin" && !profile.can_manage_users)) {
    return { error: bad("Insufficient permissions.", 403) } as const;
  }
  return { admin: clients.admin, callerProfile: profile } as const;
}

export async function GET(request: NextRequest) {
  const ctx = await authorize(request);
  if ("error" in ctx) return ctx.error;

  const { data: profiles, error: profileError } = await ctx.admin
    .from("profiles")
    .select(`
      id,full_name,email,role,is_active,must_change_password,resource_type_access,
      can_view_dashboard,can_view_ba_performance,can_view_date_wise_integrity,
      can_view_date_wise_attendance,can_view_integrity_reports,can_view_allocate_data,
      can_view_csr_performance,can_view_upload,can_view_contacts,can_view_csr_access_control,
      can_view_upload_history,can_download_reports,can_manage_users,
      can_view_project_management,can_edit_project_management,created_at
    `)
    .order("created_at", { ascending: false });
  if (profileError) return bad(profileError.message, 500);

  const authUsers: any[] = [];
  let page = 1;
  while (page <= 20) {
    const { data, error } = await ctx.admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) return bad(error.message, 500);
    const users = data?.users ?? [];
    authUsers.push(...users);
    if (users.length < 1000) break;
    page += 1;
  }
  const authById = new Map(authUsers.map((u: any) => [u.id, u]));

  const merged = (profiles ?? []).map((profile: any) => {
    const auth = authById.get(profile.id);
    const authName = auth?.user_metadata?.full_name || auth?.user_metadata?.name || null;
    return {
      ...profile,
      email: profile.email || auth?.email || null,
      full_name: profile.full_name || authName || null,
    };
  });

  return NextResponse.json({ users: merged });
}

export async function PUT(request: NextRequest) {
  const ctx = await authorize(request);
  if ("error" in ctx) return ctx.error;
  const body = await request.json().catch(() => null) as { user_id?: string; changes?: Record<string, unknown> } | null;
  const userId = body?.user_id?.trim();
  if (!userId || !body?.changes) return bad("user_id and changes are required.");

  const allowed = new Set([
    "full_name","email","role","is_active","must_change_password","resource_type_access",
    "can_view_dashboard","can_view_ba_performance","can_view_date_wise_integrity",
    "can_view_date_wise_attendance","can_view_integrity_reports","can_view_allocate_data",
    "can_view_csr_performance","can_view_upload","can_view_contacts","can_view_csr_access_control",
    "can_view_upload_history","can_download_reports","can_manage_users",
    "can_view_project_management","can_edit_project_management",
  ]);
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body.changes)) if (allowed.has(key)) changes[key] = value;
  if (!Object.keys(changes).length) return bad("No valid changes supplied.");

  const { data: target } = await ctx.admin.from("profiles").select("id,role").eq("id", userId).single();
  if (!target) return bad("Target user not found.", 404);
  if (ctx.callerProfile.role !== "superadmin" && (target.role === "superadmin" || changes.role === "superadmin")) {
    return bad("Only Superadmin can modify a Superadmin.", 403);
  }

  const { data, error } = await ctx.admin.from("profiles").update(changes).eq("id", userId).select().single();
  if (error) return bad(error.message, 500);

  const authPatch: Record<string, any> = {};
  if (typeof changes.email === "string" && changes.email.trim()) authPatch.email = changes.email.trim().toLowerCase();
  if (typeof changes.full_name === "string") authPatch.user_metadata = { full_name: changes.full_name };
  if (Object.keys(authPatch).length) {
    const { error: authError } = await ctx.admin.auth.admin.updateUserById(userId, authPatch);
    if (authError) return bad(`Profile updated, but Auth sync failed: ${authError.message}`, 500);
  }

  return NextResponse.json({ success: true, user: data });
}
