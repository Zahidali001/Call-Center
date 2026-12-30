import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";
import { isBeatScope, normalizeBeatStatus } from "@/lib/beat-questionnaire";

export const maxDuration = 180;

type IncomingRow = {
  row_number: number;
  record_date: string | null;
  ba_code: string | null;
  resource_type: string | null;
  beat_status?: string | null;
  contact_number: string | null;
  customer_name: string | null;
  current_brand: string | null;
};

type ScopeAssignment = {
  ba_id: string;
  scope_id: string;
  effective_from: string;
  effective_to: string | null;
};

type TeamAssignment = {
  ba_id: string;
  team_id: string;
  effective_from: string;
  effective_to: string | null;
};

const jsonError = (message: string, status = 400) =>
  NextResponse.json({ error: message }, { status });

const normalizeCode = (value: string | null | undefined) =>
  (value ?? "").trim().toUpperCase();

const expandScientificInteger = (value: string) => {
  const match = value.match(/^\+?(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return null;
  const whole = match[1];
  const fraction = match[2] || "";
  const exponent = Number(match[3]);
  if (!Number.isInteger(exponent)) return null;
  const digits = `${whole}${fraction}`;
  const decimalIndex = whole.length + exponent;
  if (decimalIndex <= 0) return null;
  if (decimalIndex < digits.length) {
    if (!/^0*$/.test(digits.slice(decimalIndex))) return null;
    return digits.slice(0, decimalIndex);
  }
  return `${digits}${"0".repeat(decimalIndex - digits.length)}`;
};

const normalizePhone = (value: unknown) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const expanded = expandScientificInteger(raw.replace(/,/g, ""));
  const source = expanded ?? raw;
  const hasLeadingPlus = source.startsWith("+");
  const digits = source.replace(/\D/g, "");
  return digits ? `${hasLeadingPlus ? "+" : ""}${digits}` : "";
};

const isDateInRange = (
  date: string,
  effectiveFrom: string,
  effectiveTo: string | null
) => date >= effectiveFrom && (!effectiveTo || date <= effectiveTo);

const chunk = <T,>(items: T[], size: number) => {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
};

export async function POST(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return jsonError("Missing Supabase environment variables.", 500);
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return jsonError("Unauthorized.", 401);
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
    .select("id, role, is_active, can_view_upload, resource_type_access")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || !profile.is_active) {
    return jsonError("Unable to verify profile.", 403);
  }

  if (profile.role !== "superadmin" && !profile.can_view_upload) {
    return jsonError("You do not have access to uploads.", 403);
  }

  const body = await request.json().catch(() => null);
  const rows = (body?.rows ?? []) as IncomingRow[];
  if (!Array.isArray(rows) || rows.length === 0) {
    return jsonError("No rows supplied for analysis.");
  }
  if (rows.length > 25000) {
    return jsonError("A maximum of 25,000 rows can be analyzed at once.");
  }

  const baCodes = Array.from(
    new Set(rows.map((r) => normalizeCode(r.ba_code)).filter(Boolean))
  );

  const [baResult, phaseResult, territoryResult, resourceResult, scopeResult, teamResult] =
    await Promise.all([
      baCodes.length
        ? admin.from("ba_master").select("id,ba_code,is_active").in("ba_code", baCodes)
        : Promise.resolve({ data: [], error: null } as any),
      admin.from("project_phases").select("id,code,name,is_active"),
      admin.from("territories").select("id,code,name,is_active"),
      admin.from("resource_types").select("id,code,name,is_active"),
      admin
        .from("project_scopes")
        .select("id,phase_id,territory_id,resource_type_id,is_active"),
      admin.from("project_teams").select("id,scope_id,team_code,team_name,is_active"),
    ]);

  const baseError = [
    baResult.error,
    phaseResult.error,
    territoryResult.error,
    resourceResult.error,
    scopeResult.error,
    teamResult.error,
  ].find(Boolean);
  if (baseError) return jsonError(baseError.message, 500);

  const baRows = baResult.data ?? [];
  const baIds = baRows.map((x: any) => x.id);

  const [scopeAssignmentResult, teamAssignmentResult, accessResult] = await Promise.all([
    baIds.length
      ? admin
          .from("ba_scope_assignments")
          .select("ba_id,scope_id,effective_from,effective_to")
          .in("ba_id", baIds)
      : Promise.resolve({ data: [], error: null } as any),
    baIds.length
      ? admin
          .from("ba_team_assignments")
          .select("ba_id,team_id,effective_from,effective_to")
          .in("ba_id", baIds)
      : Promise.resolve({ data: [], error: null } as any),
    admin.from("user_scope_access").select("scope_id").eq("user_id", user.id),
  ]);

  const relationError = [
    scopeAssignmentResult.error,
    teamAssignmentResult.error,
    accessResult.error,
  ].find(Boolean);
  if (relationError) return jsonError(relationError.message, 500);

  const baByCode = new Map<string, any>();
  for (const ba of baRows) baByCode.set(normalizeCode(ba.ba_code), ba);

  const phases = new Map((phaseResult.data ?? []).map((x: any) => [x.id, x]));
  const territories = new Map((territoryResult.data ?? []).map((x: any) => [x.id, x]));
  const resources = new Map((resourceResult.data ?? []).map((x: any) => [x.id, x]));
  const scopes = new Map((scopeResult.data ?? []).map((x: any) => [x.id, x]));
  const teams = new Map((teamResult.data ?? []).map((x: any) => [x.id, x]));

  const scopeAssignmentsByBa = new Map<string, ScopeAssignment[]>();
  for (const item of (scopeAssignmentResult.data ?? []) as ScopeAssignment[]) {
    const list = scopeAssignmentsByBa.get(item.ba_id) ?? [];
    list.push(item);
    scopeAssignmentsByBa.set(item.ba_id, list);
  }

  const teamAssignmentsByBa = new Map<string, TeamAssignment[]>();
  for (const item of (teamAssignmentResult.data ?? []) as TeamAssignment[]) {
    const list = teamAssignmentsByBa.get(item.ba_id) ?? [];
    list.push(item);
    teamAssignmentsByBa.set(item.ba_id, list);
  }

  const explicitScopes = new Set((accessResult.data ?? []).map((x: any) => x.scope_id));
  // Upload is an administrative operation. Admins who pass the upload-page
  // permission check above can validate every project scope; explicit scope
  // assignments remain required for any other delegated role.
  const hasAllScopeAccess = profile.role === "superadmin" || profile.role === "admin";
  const resourceAccess = Array.isArray(profile.resource_type_access)
    ? profile.resource_type_access.map((x: string) => normalizeCode(x))
    : ["ALL"];
  const hasAllResources = resourceAccess.includes("ALL");

  const seenFileKeys = new Map<string, number>();
  const phaseCounts = new Map<string, number>();
  const territoryCounts = new Map<string, number>();
  const resourceCounts = new Map<string, number>();
  const teamCounts = new Map<string, number>();
  const issueCounts = new Map<string, number>();

  let validCount = 0;
  let warningCount = 0;
  let errorCount = 0;
  let fileDuplicateCount = 0;

  let analyzedRows = rows.map((row) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const baCode = normalizeCode(row.ba_code);
    const declaredResource = normalizeCode(row.resource_type);
    const contactNumber = normalizePhone(row.contact_number);

    if (!row.record_date) errors.push("Missing or invalid date");
    if (!baCode) errors.push("Missing BA code");
    if (!contactNumber) errors.push("Missing contact number");

    const ba = baCode ? baByCode.get(baCode) : null;
    if (baCode && !ba) errors.push("BA code not found in BA master");
    if (ba && !ba.is_active) errors.push("BA code is inactive");

    let scope: any = null;
    let phase: any = null;
    let territory: any = null;
    let resource: any = null;
    let team: any = null;

    if (ba && row.record_date) {
      const matching = (scopeAssignmentsByBa.get(ba.id) ?? []).filter((x) =>
        isDateInRange(row.record_date!, x.effective_from, x.effective_to)
      );

      if (matching.length === 0) {
        errors.push("No project scope assignment for BA on this date");
      } else if (matching.length > 1) {
        errors.push("Multiple project scope assignments overlap on this date");
      } else {
        scope = scopes.get(matching[0].scope_id);
        if (!scope) {
          errors.push("Assigned project scope no longer exists");
        } else if (!scope.is_active) {
          errors.push("Assigned project scope is inactive");
        } else {
          phase = phases.get(scope.phase_id);
          territory = territories.get(scope.territory_id);
          resource = resources.get(scope.resource_type_id);

          if (!phase?.is_active) errors.push("Phase is inactive or missing");
          if (!territory?.is_active) errors.push("Territory is inactive or missing");
          if (!resource?.is_active) errors.push("Resource type is inactive or missing");

          const resourceCode = normalizeCode(resource?.code);
          if (declaredResource && resourceCode && declaredResource !== resourceCode) {
            warnings.push(
              `Resource corrected by Project Management: file says ${declaredResource}, Project Management says ${resourceCode}`
            );
          }

          if (!hasAllScopeAccess && !explicitScopes.has(scope.id)) {
            errors.push("Uploader does not have access to this project scope");
          }
          if (!hasAllResources && resourceCode && !resourceAccess.includes(resourceCode)) {
            errors.push("Uploader does not have access to this resource type");
          }

          const matchingTeams = (teamAssignmentsByBa.get(ba.id) ?? []).filter((x) =>
            isDateInRange(row.record_date!, x.effective_from, x.effective_to)
          );
          if (matchingTeams.length > 1) {
            errors.push("Multiple team assignments overlap on this date");
          } else if (matchingTeams.length === 1) {
            team = teams.get(matchingTeams[0].team_id);
            if (!team) errors.push("Assigned team no longer exists");
            else if (!team.is_active) errors.push("Assigned team is inactive");
            else if (team.scope_id !== scope.id) errors.push("Team and scope assignment do not match");
          } else {
            const scopeHasTeams = Array.from(teams.values()).some(
              (candidate: any) => candidate.scope_id === scope.id && candidate.is_active
            );
            if (scopeHasTeams) warnings.push("No team assignment for BA on this date");
          }
        }
      }
    }

    const beatRecord = isBeatScope({
      scope_id: String(scope?.id ?? ""),
      phase_code: phase?.code ?? null,
      territory_code: territory?.code ?? null,
    });
    const normalizedBeatStatus = beatRecord ? normalizeBeatStatus(row.beat_status) : null;
    if (beatRecord && !normalizedBeatStatus) {
      errors.push(row.beat_status
        ? `Invalid Status "${String(row.beat_status).trim()}"; use Trial/Purchase or Interception/Sale`
        : "Missing Status for Beat contact; use Trial or Purchase");
    }

    if (contactNumber && contactNumber.replace(/\D/g, "").length < 7) {
      errors.push("Contact number is too short");
    }

    const fileKey = `${row.record_date ?? ""}|${baCode}|${contactNumber}`;
    if (row.record_date && baCode && contactNumber) {
      const firstRow = seenFileKeys.get(fileKey);
      if (firstRow !== undefined) {
        warnings.push(`Duplicate row inside this file (same as row ${firstRow})`);
        fileDuplicateCount += 1;
      } else {
        seenFileKeys.set(fileKey, row.row_number);
      }
    }

    if (errors.length === 0) validCount += 1;
    if (errors.length > 0) errorCount += 1;
    if (warnings.length > 0) warningCount += 1;

    for (const issue of [...errors, ...warnings]) {
      issueCounts.set(issue, (issueCounts.get(issue) ?? 0) + 1);
    }

    if (phase?.name) phaseCounts.set(phase.name, (phaseCounts.get(phase.name) ?? 0) + 1);
    if (territory?.name)
      territoryCounts.set(territory.name, (territoryCounts.get(territory.name) ?? 0) + 1);
    if (resource?.code)
      resourceCounts.set(resource.code, (resourceCounts.get(resource.code) ?? 0) + 1);
    if (team?.team_code)
      teamCounts.set(team.team_code, (teamCounts.get(team.team_code) ?? 0) + 1);

    return {
      ...row,
      ba_code: baCode || null,
      beat_status: normalizedBeatStatus,
      contact_number: contactNumber || null,
      detected: scope
        ? {
            scope_id: scope.id,
            phase_id: phase?.id ?? null,
            phase_code: phase?.code ?? null,
            phase_name: phase?.name ?? null,
            territory_id: territory?.id ?? null,
            territory_code: territory?.code ?? null,
            territory_name: territory?.name ?? null,
            resource_type_id: resource?.id ?? null,
            resource_type_code: resource?.code ?? null,
            team_id: team?.id ?? null,
            team_code: team?.team_code ?? null,
          }
        : null,
      existing: null as null | {
        id: number | string;
        resource_type: string | null;
        team_code: string | null;
        beat_status: string | null;
      },
      errors,
      warnings,
      valid: errors.length === 0,
    };
  });

  // Check whether rows already exist in contacts_master. Existing operational records are
  // never overwritten here; they are reported so re-uploading is safe/idempotent.
  const existingByKey = new Map<string, any>();
  const phones = Array.from(
    new Set(analyzedRows.map((row) => normalizePhone(row.contact_number)).filter(Boolean))
  );
  for (const phoneChunk of chunk(phones, 400)) {
    const { data: existingRows, error: existingError } = await admin
      .from("contacts_master")
      .select("id,record_date,ba_code,contact_number,resource_type,team_code,beat_status")
      .in("contact_number", phoneChunk);
    if (existingError) return jsonError(`Existing-contact check failed: ${existingError.message}`, 500);
    for (const item of existingRows ?? []) {
      const key = `${item.record_date ?? ""}|${normalizeCode(item.ba_code)}|${normalizePhone(item.contact_number)}`;
      existingByKey.set(key, item);
    }
  }

  let databaseDuplicateCount = 0;
  let classificationMismatchCount = 0;
  analyzedRows = analyzedRows.map((row) => {
    const key = `${row.record_date ?? ""}|${normalizeCode(row.ba_code)}|${normalizePhone(row.contact_number)}`;
    const existing = existingByKey.get(key);
    if (!existing) return row;

    databaseDuplicateCount += 1;
    const warnings = [...row.warnings, "Already exists in contacts database — contact fields will be preserved"];
    if (row.beat_status && !existing.beat_status) warnings.push(`Uploaded Beat Status ${row.beat_status} will fill the existing contact's missing Status`);
    if (row.beat_status && existing.beat_status && existing.beat_status !== row.beat_status) warnings.push(`Existing Beat Status ${existing.beat_status} is preserved; uploaded Status differs`);
    const detectedResource = normalizeCode(row.detected?.resource_type_code);
    const existingResource = normalizeCode(existing.resource_type);
    if (detectedResource && existingResource && detectedResource !== existingResource) {
      classificationMismatchCount += 1;
      warnings.push(
        `Existing classification differs: database says ${existingResource}, Project Management says ${detectedResource}; existing record will be preserved`
      );
    }
    return {
      ...row,
      existing: {
        id: existing.id,
        resource_type: existing.resource_type ?? null,
        team_code: existing.team_code ?? null,
        beat_status: existing.beat_status ?? null,
      },
      warnings,
    };
  });

  // Rebuild warning/issue counts after database duplicate annotations.
  issueCounts.clear();
  warningCount = 0;
  for (const row of analyzedRows) {
    if (row.warnings.length > 0) warningCount += 1;
    for (const issue of [...row.errors, ...row.warnings]) {
      issueCounts.set(issue, (issueCounts.get(issue) ?? 0) + 1);
    }
  }

  const mapToArray = (map: Map<string, number>) =>
    Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const issueSummary = Array.from(issueCounts.entries())
    .map(([message, count]) => ({ message, count }))
    .sort((a, b) => b.count - a.count || a.message.localeCompare(b.message));

  return NextResponse.json({
    summary: {
      total_rows: rows.length,
      valid_rows: validCount,
      invalid_rows: errorCount,
      rows_with_warnings: warningCount,
      file_duplicates: fileDuplicateCount,
      database_duplicates: databaseDuplicateCount,
      classification_mismatches: classificationMismatchCount,
      phases: mapToArray(phaseCounts),
      territories: mapToArray(territoryCounts),
      resource_types: mapToArray(resourceCounts),
      teams: mapToArray(teamCounts),
      issues: issueSummary,
    },
    rows: analyzedRows,
  });
}
