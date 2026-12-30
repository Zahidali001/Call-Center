import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

type MasterImportRow = {
  ba_code?: unknown;
  ba_name?: unknown;
  phase_code?: unknown;
  territory_code?: unknown;
  resource_type_code?: unknown;
  team_code?: unknown;
  team_name?: unknown;
  is_active?: unknown;
  effective_from?: unknown;
  team_effective_from?: unknown;
};

type ImportPayload = {
  action?: "import_master" | "analyze_master";
  rows?: MasterImportRow[];
};

type AttendanceTargetPayload = {
  action?: "set_attendance_target";
  project_scope_id?: unknown;
  attendance_target?: unknown;
  effective_from?: unknown;
};

type AttendanceTargetDatePayload = {
  action?: "edit_attendance_target_start_date";
  target_id?: unknown;
  project_scope_id?: unknown;
  effective_from?: unknown;
};

type BaAssignmentDatesPayload = {
  action?: "update_ba_assignment_dates";
  ba_id?: unknown;
  ba_name?: unknown;
  is_active?: unknown;
  scope_assignment_id?: unknown;
  scope_effective_from?: unknown;
  team_assignment_id?: unknown;
  team_effective_from?: unknown;
};

type ProjectManagementPayload =
  | ImportPayload
  | AttendanceTargetPayload
  | AttendanceTargetDatePayload
  | BaAssignmentDatesPayload;

function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function normalizeCode(value: unknown) {
  return String(value ?? "").trim().toUpperCase();
}

function deriveTeamCode(baCode: string) {
  const normalized = normalizeCode(baCode);
  if (!normalized.startsWith("BA-")) return null;
  const parts = normalized.split("-").filter(Boolean);
  if (parts.length < 4) return null;
  return ["TL", ...parts.slice(1, -1)].join("-");
}

function normalizeText(value: unknown) {
  const text = String(value ?? "").trim();
  return text || null;
}

function normalizeActive(value: unknown) {
  if (typeof value === "boolean") return value;
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return true;
  return !["false", "0", "no", "n", "inactive", "disabled"].includes(text);
}

function normalizeDate(value: unknown) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function normalizeNonNegativeInteger(value: unknown) {
  if (value === "" || value === null || value === undefined) return null;
  const numberValue = Number(value);
  if (!Number.isInteger(numberValue) || numberValue < 0) return null;
  return numberValue;
}

function isLocalSupabaseUrl(urlText: string) {
  try {
    const url = new URL(urlText);
    return ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  } catch {
    return false;
  }
}

function isSupabaseCloudUrl(urlText: string) {
  try {
    return new URL(urlText).hostname.endsWith(".supabase.co");
  } catch {
    return false;
  }
}

function getWriteMode(urlText: string) {
  if (isLocalSupabaseUrl(urlText)) return "local";
  if (isSupabaseCloudUrl(urlText)) return "remote-enabled";
  return "read-only-remote";
}

async function getAuthorizedClients(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return {
      error: jsonError("Missing Supabase environment variables.", 500),
    } as const;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return { error: jsonError("Missing authorization token.", 401) } as const;
  }

  const accessToken = authHeader.slice("Bearer ".length).trim();
  if (!accessToken) {
    return { error: jsonError("Invalid authorization token.", 401) } as const;
  }

  const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const {
    data: { user },
    error: authError,
  } = await callerClient.auth.getUser();

  if (authError || !user) {
    return { error: jsonError("Unauthorized user.", 401) } as const;
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: profile, error: profileError } = await adminClient
    .from("profiles")
    .select(
      "id, role, is_active, can_view_project_management, can_edit_project_management"
    )
    .eq("id", user.id)
    .single();

  if (profileError || !profile || profile.is_active !== true) {
    return { error: jsonError("Unable to verify caller profile.", 403) } as const;
  }

  const isSuperadmin = profile.role === "superadmin";
  const canView = isSuperadmin || profile.can_view_project_management === true;
  const canEdit = isSuperadmin || profile.can_edit_project_management === true;

  if (!canView) {
    return {
      error: jsonError("You do not have permission to view Project Management.", 403),
    } as const;
  }

  return { adminClient, user, supabaseUrl, canView, canEdit } as const;
}

export async function GET(request: NextRequest) {
  const auth = await getAuthorizedClients(request);
  if ("error" in auth) return auth.error;

  const [
    phaseResult,
    territoryResult,
    resourceResult,
    scopeResult,
    baResult,
    targetResult,
    teamAssignmentResult,
  ] = await Promise.all([
    auth.adminClient
      .from("project_phases")
      .select("id, code, name, is_active, display_order")
      .order("display_order", { ascending: true })
      .order("code", { ascending: true }),
    auth.adminClient
      .from("territories")
      .select("id, code, name, is_active, display_order")
      .order("display_order", { ascending: true })
      .order("code", { ascending: true }),
    auth.adminClient
      .from("resource_types")
      .select("id, code, name, is_active, display_order")
      .order("display_order", { ascending: true })
      .order("code", { ascending: true }),
    auth.adminClient
      .from("project_scope_options")
      .select(
        "scope_id, phase_code, phase_name, territory_code, territory_name, resource_type_code, resource_type_name, is_active"
      )
      .order("phase_code", { ascending: true })
      .order("territory_code", { ascending: true })
      .order("resource_type_code", { ascending: true }),
    auth.adminClient
      .from("ba_current_scope")
      .select(
        "ba_id, ba_code, ba_name, ba_is_active, assignment_id, effective_from, scope_id, phase_code, phase_name, territory_code, territory_name, resource_type_code, resource_type_name"
      )
      .order("ba_code", { ascending: true })
      .limit(10000),
    auth.adminClient
      .from("project_scope_attendance_targets")
      .select(
        "id, project_scope_id, attendance_target, effective_from, effective_to, changed_by, created_at, updated_at"
      )
      .order("project_scope_id", { ascending: true })
      .order("effective_from", { ascending: false }),
    auth.adminClient
      .from("ba_team_assignments")
      .select("id, ba_id, team_id, effective_from, effective_to")
      .is("effective_to", null)
      .order("effective_from", { ascending: true }),
  ]);

  const firstError = [
    phaseResult.error,
    territoryResult.error,
    resourceResult.error,
    scopeResult.error,
    baResult.error,
    targetResult.error,
    teamAssignmentResult.error,
  ].find(Boolean);

  if (firstError) {
    return jsonError(
      `Project Management foundation is not ready in this Supabase instance: ${firstError?.message}`,
      500
    );
  }

  const currentTeamRows = teamAssignmentResult.data ?? [];
  const teamIds = Array.from(new Set(currentTeamRows.map((row) => row.team_id).filter(Boolean)));
  let teamLookup = new Map<string, { team_code: string; team_name: string | null; scope_id: string }>();

  if (teamIds.length > 0) {
    const { data: projectTeamRows, error: projectTeamError } = await auth.adminClient
      .from("project_teams")
      .select("id, team_code, team_name, scope_id")
      .in("id", teamIds);

    if (projectTeamError) {
      return jsonError(`Unable to load current BA team assignments: ${projectTeamError.message}`, 500);
    }

    teamLookup = new Map(
      (projectTeamRows ?? []).map((row) => [
        row.id,
        { team_code: row.team_code, team_name: row.team_name, scope_id: row.scope_id },
      ])
    );
  }

  const currentTeamAssignments = currentTeamRows.map((row) => ({
    ...row,
    team_code: teamLookup.get(row.team_id)?.team_code ?? null,
    team_name: teamLookup.get(row.team_id)?.team_name ?? null,
    team_scope_id: teamLookup.get(row.team_id)?.scope_id ?? null,
  }));

  return NextResponse.json({
    phases: phaseResult.data ?? [],
    territories: territoryResult.data ?? [],
    resourceTypes: resourceResult.data ?? [],
    scopes: scopeResult.data ?? [],
    baMappings: baResult.data ?? [],
    attendanceTargets: targetResult.data ?? [],
    currentTeamAssignments,
    permissions: {
      canView: auth.canView,
      canEdit: auth.canEdit,
    },
    writeMode: getWriteMode(auth.supabaseUrl),
  });
}

export async function POST(request: NextRequest) {
  const auth = await getAuthorizedClients(request);
  if ("error" in auth) return auth.error;

  if (!auth.canEdit) {
    return jsonError("You have view-only access to Project Management.", 403);
  }

  const writeMode = getWriteMode(auth.supabaseUrl);
  if (writeMode === "read-only-remote") {
    return jsonError(
      "Project Management writes are blocked for the configured database host.",
      403
    );
  }

  let body: ProjectManagementPayload;
  try {
    body = (await request.json()) as ProjectManagementPayload;
  } catch {
    return jsonError("Invalid JSON body.");
  }

  if (body.action === "update_ba_assignment_dates") {
    const baId = String(body.ba_id ?? "").trim();
    const scopeAssignmentId = String(body.scope_assignment_id ?? "").trim();
    const scopeEffectiveFrom = normalizeDate(body.scope_effective_from);
    const teamAssignmentId = String(body.team_assignment_id ?? "").trim();
    const teamEffectiveFromRaw = String(body.team_effective_from ?? "").trim();
    const teamEffectiveFrom = teamEffectiveFromRaw ? normalizeDate(teamEffectiveFromRaw) : null;
    const baName = normalizeText(body.ba_name);
    const isActive = normalizeActive(body.is_active);

    if (!baId) return jsonError("BA is required.");
    if (!scopeAssignmentId) return jsonError("Current scope assignment is required.");
    if (!scopeEffectiveFrom) {
      return jsonError("Scope Effective From must be provided in YYYY-MM-DD format.");
    }
    if (teamEffectiveFromRaw && !teamEffectiveFrom) {
      return jsonError("Team Effective From must be provided in YYYY-MM-DD format.");
    }
    if (teamAssignmentId && teamEffectiveFrom && teamEffectiveFrom < scopeEffectiveFrom) {
      return jsonError("Team Effective From cannot be earlier than the BA scope Effective From date.");
    }

    const { data: currentScope, error: scopeCheckError } = await auth.adminClient
      .from("ba_scope_assignments")
      .select("id, ba_id, scope_id, effective_from, effective_to")
      .eq("id", scopeAssignmentId)
      .eq("ba_id", baId)
      .is("effective_to", null)
      .maybeSingle();

    if (scopeCheckError || !currentScope) {
      return jsonError("The current BA scope assignment could not be verified.", 409);
    }

    if (teamAssignmentId) {
      const { data: currentTeam, error: teamCheckError } = await auth.adminClient
        .from("ba_team_assignments")
        .select("id, ba_id, team_id, effective_from, effective_to")
        .eq("id", teamAssignmentId)
        .eq("ba_id", baId)
        .is("effective_to", null)
        .maybeSingle();

      if (teamCheckError || !currentTeam) {
        return jsonError("The current BA team assignment could not be verified.", 409);
      }

      const { data: teamRow, error: teamRowError } = await auth.adminClient
        .from("project_teams")
        .select("id, scope_id")
        .eq("id", currentTeam.team_id)
        .maybeSingle();

      if (teamRowError || !teamRow || teamRow.scope_id !== currentScope.scope_id) {
        return jsonError("The BA team assignment does not belong to the BA's current scope.", 409);
      }
    }

    const { error: baUpdateError } = await auth.adminClient
      .from("ba_master")
      .update({ ba_name: baName, is_active: isActive })
      .eq("id", baId);

    if (baUpdateError) {
      return jsonError(`BA details update failed: ${baUpdateError.message}`, 500);
    }

    const { error: scopeUpdateError } = await auth.adminClient
      .from("ba_scope_assignments")
      .update({ effective_from: scopeEffectiveFrom, changed_by: auth.user.id })
      .eq("id", scopeAssignmentId)
      .eq("ba_id", baId)
      .is("effective_to", null);

    if (scopeUpdateError) {
      return jsonError(`BA scope date update failed: ${scopeUpdateError.message}`, 500);
    }

    if (teamAssignmentId && teamEffectiveFrom) {
      const { error: teamUpdateError } = await auth.adminClient
        .from("ba_team_assignments")
        .update({ effective_from: teamEffectiveFrom, changed_by: auth.user.id })
        .eq("id", teamAssignmentId)
        .eq("ba_id", baId)
        .is("effective_to", null);

      if (teamUpdateError) {
        return jsonError(`BA team date update failed: ${teamUpdateError.message}`, 500);
      }
    }

    return NextResponse.json({ success: true });
  }

  if (body.action === "edit_attendance_target_start_date") {
    const targetId = String(body.target_id ?? "").trim();
    const scopeId = String(body.project_scope_id ?? "").trim();
    const effectiveFrom = normalizeDate(body.effective_from);

    if (!targetId) return jsonError("Attendance target version is required.");
    if (!scopeId) return jsonError("Project scope is required.");
    if (!effectiveFrom) {
      return jsonError("Effective From must be provided in YYYY-MM-DD format.");
    }

    const { data: versions, error: versionsError } = await auth.adminClient
      .from("project_scope_attendance_targets")
      .select("id, project_scope_id, attendance_target, effective_from, effective_to")
      .eq("project_scope_id", scopeId)
      .order("effective_from", { ascending: true });

    if (versionsError) {
      return jsonError(`Unable to load attendance target history: ${versionsError.message}`, 500);
    }

    const history = versions ?? [];
    const index = history.findIndex((row) => row.id === targetId);
    if (index < 0) {
      return jsonError("The selected attendance target version no longer exists.", 404);
    }

    const current = history[index];
    const previous = index > 0 ? history[index - 1] : null;
    const next = index < history.length - 1 ? history[index + 1] : null;

    if (previous && effectiveFrom <= previous.effective_from) {
      return jsonError(
        `Effective From must be later than the previous version start date (${previous.effective_from}).`
      );
    }
    if (next && effectiveFrom >= next.effective_from) {
      return jsonError(
        `Effective From must be earlier than the next version start date (${next.effective_from}).`
      );
    }

    const oneDayBefore = (dateText: string) => {
      const date = new Date(`${dateText}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() - 1);
      return date.toISOString().slice(0, 10);
    };

    const originalCurrentStart = current.effective_from;
    const originalPreviousEnd = previous?.effective_to ?? null;
    const desiredCurrentEnd = next ? oneDayBefore(next.effective_from) : null;

    const { error: currentUpdateError } = await auth.adminClient
      .from("project_scope_attendance_targets")
      .update({
        effective_from: effectiveFrom,
        effective_to: desiredCurrentEnd,
        changed_by: auth.user.id,
        updated_at: new Date().toISOString(),
      })
      .eq("id", targetId)
      .eq("project_scope_id", scopeId);

    if (currentUpdateError) {
      return jsonError(`Attendance target date update failed: ${currentUpdateError.message}`, 500);
    }

    if (previous) {
      const { error: previousUpdateError } = await auth.adminClient
        .from("project_scope_attendance_targets")
        .update({
          effective_to: oneDayBefore(effectiveFrom),
          updated_at: new Date().toISOString(),
        })
        .eq("id", previous.id)
        .eq("project_scope_id", scopeId);

      if (previousUpdateError) {
        // Best-effort rollback so a failed adjacent-period update does not leave the history inconsistent.
        await auth.adminClient
          .from("project_scope_attendance_targets")
          .update({
            effective_from: originalCurrentStart,
            effective_to: current.effective_to,
            updated_at: new Date().toISOString(),
          })
          .eq("id", targetId)
          .eq("project_scope_id", scopeId);

        if (previous) {
          await auth.adminClient
            .from("project_scope_attendance_targets")
            .update({ effective_to: originalPreviousEnd, updated_at: new Date().toISOString() })
            .eq("id", previous.id)
            .eq("project_scope_id", scopeId);
        }

        return jsonError(
          `Unable to realign the previous attendance target period: ${previousUpdateError.message}`,
          500
        );
      }
    }

    return NextResponse.json({ success: true });
  }

  if (body.action === "set_attendance_target") {
    const scopeId = String(body.project_scope_id ?? "").trim();
    const attendanceTarget = normalizeNonNegativeInteger(body.attendance_target);
    const effectiveFrom = normalizeDate(body.effective_from);

    if (!scopeId) return jsonError("Project scope is required.");
    if (attendanceTarget === null) {
      return jsonError("Attendance target must be a whole number of zero or greater.");
    }
    if (!effectiveFrom) {
      return jsonError("Effective From must be provided in YYYY-MM-DD format.");
    }

    const { data, error } = await auth.adminClient.rpc(
      "set_project_scope_attendance_target",
      {
        p_project_scope_id: scopeId,
        p_attendance_target: attendanceTarget,
        p_effective_from: effectiveFrom,
        p_changed_by: auth.user.id,
      }
    );

    if (error) {
      return jsonError(`Attendance target update failed: ${error.message}`, 500);
    }

    return NextResponse.json({
      success: true,
      target: Array.isArray(data) ? data[0] ?? null : data,
    });
  }

  if (body.action !== "import_master" && body.action !== "analyze_master") {
    return jsonError("Unsupported Project Management action.");
  }

  if (!Array.isArray(body.rows) || body.rows.length === 0) {
    return jsonError("No Project Master rows were provided.");
  }

  if (body.rows.length > 25000) {
    return jsonError("A maximum of 25,000 BA mappings can be imported at one time.");
  }

  const seen = new Map<string, string>();
  const seenTeam = new Map<string, string>();
  const normalizedRows: Array<{
    ba_code: string;
    ba_name: string | null;
    phase_code: string;
    territory_code: string;
    resource_type_code: string;
    team_code: string | null;
    team_name: string | null;
    is_active: boolean;
    effective_from: string | null;
    team_effective_from: string | null;
  }> = [];

  for (let index = 0; index < body.rows.length; index += 1) {
    const source = body.rows[index];
    const baCode = normalizeCode(source.ba_code);
    const phaseCode = normalizeCode(source.phase_code);
    const territoryCode = normalizeCode(source.territory_code);
    const resourceCode = normalizeCode(source.resource_type_code);

    if (!baCode) return jsonError(`Missing BA Code at imported row ${index + 2}.`);
    if (!phaseCode) return jsonError(`Missing Phase at imported row ${index + 2}.`);
    if (!territoryCode)
      return jsonError(`Missing Territory at imported row ${index + 2}.`);
    if (!resourceCode)
      return jsonError(`Missing Resource Type at imported row ${index + 2}.`);

    const scopeSignature = `${phaseCode}|${territoryCode}|${resourceCode}`;
    const previousScope = seen.get(baCode);
    if (previousScope && previousScope !== scopeSignature) {
      return jsonError(
        `${baCode} is mapped to more than one current scope in the same file (${previousScope} and ${scopeSignature}).`
      );
    }
    seen.set(baCode, scopeSignature);

    const effectiveFrom = normalizeDate(source.effective_from);
    if (source.effective_from && !effectiveFrom) {
      return jsonError(
        `Invalid Effective From at row ${index + 2}. Use YYYY-MM-DD format.`
      );
    }

    const explicitTeamCode = normalizeCode(source.team_code);
    const teamCode = explicitTeamCode || (resourceCode === "BA" ? deriveTeamCode(baCode) : null);
    const teamName = normalizeText(source.team_name) || teamCode;
    if (teamCode) {
      const previousTeam = seenTeam.get(baCode);
      if (previousTeam && previousTeam !== teamCode) {
        return jsonError(
          `${baCode} is mapped to more than one current team in the same file (${previousTeam} and ${teamCode}).`
        );
      }
      seenTeam.set(baCode, teamCode);
    }
    const teamEffectiveFrom = source.team_effective_from
      ? normalizeDate(source.team_effective_from)
      : effectiveFrom;

    if (source.team_effective_from && !teamEffectiveFrom) {
      return jsonError(
        `Invalid Team Effective From at row ${index + 2}. Use YYYY-MM-DD format.`
      );
    }
    if (teamEffectiveFrom && effectiveFrom && teamEffectiveFrom < effectiveFrom) {
      return jsonError(
        `Team Effective From cannot be earlier than Effective From at row ${index + 2}.`
      );
    }

    normalizedRows.push({
      ba_code: baCode,
      ba_name: normalizeText(source.ba_name),
      phase_code: phaseCode,
      territory_code: territoryCode,
      resource_type_code: resourceCode,
      team_code: teamCode,
      team_name: teamName,
      is_active: normalizeActive(source.is_active),
      effective_from: effectiveFrom,
      team_effective_from: teamEffectiveFrom,
    });
  }

  const deduped = Array.from(
    new Map(normalizedRows.map((row) => [row.ba_code, row])).values()
  );

  const masterRows = deduped.map(({ team_code, team_name, team_effective_from, ...row }) => row);

  // Dry-run the Project Master against current DEV state before any write.
  // This makes re-uploading the same master idempotent and surfaces dangerous
  // historical conflicts before the user confirms the import.
  if (body.action === "analyze_master") {
    const baCodes = deduped.map((row) => row.ba_code);
    const [baResult, currentScopeResult, scopeResult, teamResult] = await Promise.all([
      auth.adminClient
        .from("ba_master")
        .select("id, ba_code, ba_name, is_active")
        .in("ba_code", baCodes),
      auth.adminClient
        .from("ba_current_scope")
        .select("ba_id, ba_code, assignment_id, effective_from, scope_id, phase_code, territory_code, resource_type_code")
        .in("ba_code", baCodes),
      auth.adminClient
        .from("project_scope_options")
        .select("scope_id, phase_code, territory_code, resource_type_code, is_active"),
      auth.adminClient
        .from("project_teams")
        .select("id, scope_id, team_code, team_name, is_active"),
    ]);

    const firstError = [baResult.error, currentScopeResult.error, scopeResult.error, teamResult.error].find(Boolean);
    if (firstError) {
      return jsonError(`Unable to analyze Project Master safely: ${firstError?.message}`, 500);
    }

    const baByCode = new Map((baResult.data ?? []).map((row) => [normalizeCode(row.ba_code), row]));
    const currentScopeByBaCode = new Map(
      (currentScopeResult.data ?? []).map((row) => [normalizeCode(row.ba_code), row])
    );
    const scopeBySignature = new Map(
      (scopeResult.data ?? []).map((row) => [
        `${normalizeCode(row.phase_code)}|${normalizeCode(row.territory_code)}|${normalizeCode(row.resource_type_code)}`,
        row,
      ])
    );
    const teamBySignature = new Map(
      (teamResult.data ?? []).map((row) => [
        `${row.scope_id}|${normalizeCode(row.team_code)}`,
        row,
      ])
    );

    const baIds = (baResult.data ?? []).map((row) => row.id);
    const currentTeamResult = baIds.length
      ? await auth.adminClient
          .from("ba_team_assignments")
          .select("id, ba_id, team_id, effective_from, effective_to")
          .in("ba_id", baIds)
          .is("effective_to", null)
      : { data: [], error: null };

    if (currentTeamResult.error) {
      return jsonError(`Unable to analyze current team assignments: ${currentTeamResult.error.message}`, 500);
    }

    const currentTeamByBaId = new Map((currentTeamResult.data ?? []).map((row) => [row.ba_id, row]));
    const projectTeamById = new Map((teamResult.data ?? []).map((row) => [row.id, row]));
    const today = new Date().toISOString().slice(0, 10);

    const summary = {
      rows: deduped.length,
      existingBasReused: 0,
      newBas: 0,
      baDetailsUpdated: 0,
      scopeAssignmentsCreated: 0,
      scopeAssignmentsChanged: 0,
      scopeDateCorrections: 0,
      scopeAssignmentsUnchanged: 0,
      teamsCreated: 0,
      teamsReused: 0,
      teamAssignmentsCreated: 0,
      teamAssignmentsChanged: 0,
      teamDateCorrections: 0,
      teamAssignmentsUnchanged: 0,
      duplicateRowsConsolidated: normalizedRows.length - deduped.length,
    };
    const conflicts: string[] = [];
    const warnings: string[] = [];
    const uniqueNewTeams = new Set<string>();
    const uniqueReusedTeams = new Set<string>();

    for (const row of deduped) {
      const existingBa = baByCode.get(row.ba_code);
      const currentScope = currentScopeByBaCode.get(row.ba_code);
      const desiredScopeSignature = `${row.phase_code}|${row.territory_code}|${row.resource_type_code}`;
      const desiredScope = scopeBySignature.get(desiredScopeSignature);
      const effectiveFrom = row.effective_from || today;

      if (existingBa) {
        summary.existingBasReused += 1;
        if ((row.ba_name ?? null) !== (existingBa.ba_name ?? null) || row.is_active !== existingBa.is_active) {
          summary.baDetailsUpdated += 1;
        }
      } else {
        summary.newBas += 1;
      }

      if (!currentScope) {
        summary.scopeAssignmentsCreated += 1;
      } else {
        const currentSignature = `${normalizeCode(currentScope.phase_code)}|${normalizeCode(currentScope.territory_code)}|${normalizeCode(currentScope.resource_type_code)}`;
        if (currentSignature === desiredScopeSignature) {
          if (currentScope.effective_from && effectiveFrom < currentScope.effective_from) {
            summary.scopeDateCorrections += 1;
          } else {
            summary.scopeAssignmentsUnchanged += 1;
          }
        } else if (!row.effective_from) {
          conflicts.push(`${row.ba_code}: current scope is ${currentSignature.replaceAll("|", "/")}; a different scope requires an explicit Effective From date.`);
        } else if (currentScope.effective_from && effectiveFrom <= currentScope.effective_from) {
          conflicts.push(`${row.ba_code}: requested scope change on ${effectiveFrom} is not later than its current scope start ${currentScope.effective_from}.`);
        } else {
          summary.scopeAssignmentsChanged += 1;
        }
      }

      if (!row.team_code) continue;

      const desiredScopeId = desiredScope?.scope_id ?? null;
      const teamSignature = `${desiredScopeId ?? desiredScopeSignature}|${row.team_code}`;
      let desiredTeam = desiredScopeId ? teamBySignature.get(`${desiredScopeId}|${row.team_code}`) : null;
      if (desiredTeam) uniqueReusedTeams.add(teamSignature);
      else uniqueNewTeams.add(teamSignature);

      if (!existingBa) {
        summary.teamAssignmentsCreated += 1;
        continue;
      }

      const currentTeam = currentTeamByBaId.get(existingBa.id);
      const teamEffectiveFrom = row.team_effective_from || row.effective_from || today;
      if (!currentTeam) {
        summary.teamAssignmentsCreated += 1;
        continue;
      }

      const currentTeamRow = projectTeamById.get(currentTeam.team_id);
      const sameTeam = Boolean(
        currentTeamRow &&
          normalizeCode(currentTeamRow.team_code) === row.team_code &&
          (!desiredScopeId || currentTeamRow.scope_id === desiredScopeId)
      );

      if (sameTeam) {
        if (teamEffectiveFrom < currentTeam.effective_from) summary.teamDateCorrections += 1;
        else summary.teamAssignmentsUnchanged += 1;
      } else if (teamEffectiveFrom <= currentTeam.effective_from) {
        conflicts.push(`${row.ba_code}: requested team ${row.team_code} from ${teamEffectiveFrom} conflicts with current team ${currentTeamRow?.team_code ?? currentTeam.team_id} starting ${currentTeam.effective_from}.`);
      } else {
        summary.teamAssignmentsChanged += 1;
      }
    }

    summary.teamsCreated = uniqueNewTeams.size;
    summary.teamsReused = uniqueReusedTeams.size;

    if (summary.scopeDateCorrections > 0 || summary.teamDateCorrections > 0) {
      warnings.push("Some existing assignment start dates will be moved earlier to match the uploaded master. Historical call/contact records are not touched.");
    }
    if (summary.scopeAssignmentsChanged > 0 || summary.teamAssignmentsChanged > 0) {
      warnings.push("Some BAs will receive a new effective-dated scope/team assignment. Previous assignment periods will remain historical.");
    }

    return NextResponse.json({
      success: conflicts.length === 0,
      canImport: conflicts.length === 0,
      summary,
      conflicts,
      warnings,
    });
  }

  const { data, error } = await auth.adminClient.rpc("import_project_master", {
    p_rows: masterRows,
    p_changed_by: auth.user.id,
  });

  if (error) {
    return jsonError(`Project Master import failed: ${error.message}`, 500);
  }

  // Team setup is deliberately performed after the scope master import so the newly
  // created BA + scope records are immediately available. Team Code is optional in
  // Excel; for BA rows it is derived automatically, e.g. BA-KHI-SDR-01-01 -> TL-KHI-SDR-01.
  const desiredTeamRows = deduped.filter((row) => Boolean(row.team_code));
  let teamMappingsProcessed = 0;
  let teamAssignmentsCreated = 0;
  let teamAssignmentsChanged = 0;
  let teamAssignmentsUnchanged = 0;

  if (desiredTeamRows.length > 0) {
    const baCodes = Array.from(new Set(desiredTeamRows.map((row) => row.ba_code)));
    const { data: baRows, error: baError } = await auth.adminClient
      .from("ba_master")
      .select("id, ba_code")
      .in("ba_code", baCodes);

    if (baError) {
      return jsonError(`Project Master saved, but BA team setup failed: ${baError.message}`, 500);
    }

    const { data: scopeRows, error: scopeError } = await auth.adminClient
      .from("project_scope_options")
      .select("scope_id, phase_code, territory_code, resource_type_code, is_active");

    if (scopeError) {
      return jsonError(`Project Master saved, but scope lookup for team setup failed: ${scopeError.message}`, 500);
    }

    const baByCode = new Map((baRows ?? []).map((row) => [normalizeCode(row.ba_code), row.id]));
    const scopeBySignature = new Map(
      (scopeRows ?? []).map((row) => [
        `${normalizeCode(row.phase_code)}|${normalizeCode(row.territory_code)}|${normalizeCode(row.resource_type_code)}`,
        row.scope_id,
      ])
    );

    const uniqueTeams = new Map<
      string,
      { scope_id: string; team_code: string; team_name: string | null; is_active: boolean }
    >();

    for (const row of desiredTeamRows) {
      const scopeId = scopeBySignature.get(
        `${row.phase_code}|${row.territory_code}|${row.resource_type_code}`
      );
      if (!scopeId || !row.team_code) {
        return jsonError(
          `Project Master saved, but team ${row.team_code ?? "mapping"} could not resolve scope ${row.phase_code}/${row.territory_code}/${row.resource_type_code}.`,
          409
        );
      }
      uniqueTeams.set(`${scopeId}|${row.team_code}`, {
        scope_id: scopeId,
        team_code: row.team_code,
        team_name: row.team_name || row.team_code,
        is_active: true,
      });
    }

    const { error: teamUpsertError } = await auth.adminClient
      .from("project_teams")
      .upsert(Array.from(uniqueTeams.values()), { onConflict: "scope_id,team_code" });

    if (teamUpsertError) {
      return jsonError(`Project Master saved, but team creation failed: ${teamUpsertError.message}`, 500);
    }

    const scopeIds = Array.from(new Set(Array.from(uniqueTeams.values()).map((row) => row.scope_id)));
    const { data: projectTeamRows, error: projectTeamError } = await auth.adminClient
      .from("project_teams")
      .select("id, scope_id, team_code")
      .in("scope_id", scopeIds);

    if (projectTeamError) {
      return jsonError(`Project Master saved, but created teams could not be reloaded: ${projectTeamError.message}`, 500);
    }

    const teamBySignature = new Map(
      (projectTeamRows ?? []).map((row) => [
        `${row.scope_id}|${normalizeCode(row.team_code)}`,
        row.id,
      ])
    );

    const baIds = Array.from(new Set(Array.from(baByCode.values())));
    const { data: currentAssignments, error: currentAssignmentError } = await auth.adminClient
      .from("ba_team_assignments")
      .select("id, ba_id, team_id, effective_from, effective_to")
      .in("ba_id", baIds)
      .is("effective_to", null);

    if (currentAssignmentError) {
      return jsonError(`Project Master saved, but current team assignments could not be loaded: ${currentAssignmentError.message}`, 500);
    }

    const currentByBa = new Map((currentAssignments ?? []).map((row) => [row.ba_id, row]));
    const oneDayBefore = (dateText: string) => {
      const date = new Date(`${dateText}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() - 1);
      return date.toISOString().slice(0, 10);
    };

    for (const row of desiredTeamRows) {
      const baId = baByCode.get(row.ba_code);
      const scopeId = scopeBySignature.get(`${row.phase_code}|${row.territory_code}|${row.resource_type_code}`);
      const teamId = scopeId && row.team_code ? teamBySignature.get(`${scopeId}|${row.team_code}`) : null;
      if (!baId || !scopeId || !teamId) {
        return jsonError(`Project Master saved, but team assignment could not be resolved for ${row.ba_code}.`, 409);
      }

      const effectiveFrom = row.team_effective_from || row.effective_from || new Date().toISOString().slice(0, 10);
      const current = currentByBa.get(baId);
      teamMappingsProcessed += 1;

      if (!current) {
        const { error: insertError } = await auth.adminClient.from("ba_team_assignments").insert({
          ba_id: baId,
          team_id: teamId,
          effective_from: effectiveFrom,
          effective_to: null,
          changed_by: auth.user.id,
        });
        if (insertError) {
          return jsonError(`Project Master saved, but team assignment failed for ${row.ba_code}: ${insertError.message}`, 500);
        }
        teamAssignmentsCreated += 1;
        currentByBa.set(baId, { id: "", ba_id: baId, team_id: teamId, effective_from: effectiveFrom, effective_to: null });
        continue;
      }

      if (current.team_id === teamId) {
        // The master is authoritative for the initial start date. Move the start date
        // earlier when needed, but never silently move it forward and erase history.
        if (effectiveFrom < current.effective_from) {
          const { error: dateUpdateError } = await auth.adminClient
            .from("ba_team_assignments")
            .update({ effective_from: effectiveFrom, changed_by: auth.user.id })
            .eq("id", current.id);
          if (dateUpdateError) {
            return jsonError(`Project Master saved, but team date correction failed for ${row.ba_code}: ${dateUpdateError.message}`, 500);
          }
          teamAssignmentsChanged += 1;
        } else {
          teamAssignmentsUnchanged += 1;
        }
        continue;
      }

      if (effectiveFrom <= current.effective_from) {
        return jsonError(
          `Project Master saved, but ${row.ba_code} already has another current team from ${current.effective_from}. Use Project Management history to correct an earlier/same-date team change.`,
          409
        );
      }

      const { error: closeError } = await auth.adminClient
        .from("ba_team_assignments")
        .update({ effective_to: oneDayBefore(effectiveFrom), changed_by: auth.user.id })
        .eq("id", current.id);
      if (closeError) {
        return jsonError(`Project Master saved, but previous team could not be closed for ${row.ba_code}: ${closeError.message}`, 500);
      }

      const { error: changeInsertError } = await auth.adminClient.from("ba_team_assignments").insert({
        ba_id: baId,
        team_id: teamId,
        effective_from: effectiveFrom,
        effective_to: null,
        changed_by: auth.user.id,
      });
      if (changeInsertError) {
        return jsonError(`Project Master saved, but new team assignment failed for ${row.ba_code}: ${changeInsertError.message}`, 500);
      }
      teamAssignmentsChanged += 1;
    }
  }

  return NextResponse.json({
    success: true,
    result: {
      ...(typeof data === "object" && data !== null ? data : { value: data }),
      teamMappingsProcessed,
      teamAssignmentsCreated,
      teamAssignmentsChanged,
      teamAssignmentsUnchanged,
    },
    received: normalizedRows.length,
    imported: deduped.length,
    duplicateRowsRemoved: normalizedRows.length - deduped.length,
  });
}
