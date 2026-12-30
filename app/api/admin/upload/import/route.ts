import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";
import { isBeatScope, normalizeBeatStatus, type BeatStatus } from "@/lib/beat-questionnaire";

export const maxDuration = 180;

type IncomingDetected = {
  scope_id?: string | null;
  phase_id?: string | null;
  phase_code?: string | null;
  phase_name?: string | null;
  territory_id?: string | null;
  territory_code?: string | null;
  territory_name?: string | null;
  resource_type_id?: string | null;
  resource_type_code?: string | null;
  team_id?: string | null;
  team_code?: string | null;
};

type IncomingRow = {
  row_number: number;
  record_date: string | null;
  ba_code: string | null;
  resource_type: string | null;
  beat_status?: string | null;
  contact_number: string | null;
  customer_name: string | null;
  current_brand: string | null;
  detected?: IncomingDetected | null;
  valid?: boolean;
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

type RejectedRow = {
  row_number: number;
  reason: string;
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
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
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
    .select("id,role,is_active,can_view_upload,resource_type_access")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || !profile.is_active) {
    return jsonError("Unable to verify profile.", 403);
  }
  if (profile.role !== "superadmin" && !profile.can_view_upload) {
    return jsonError("You do not have access to uploads.", 403);
  }

  const body = await request.json().catch(() => null);
  const fileName = String(body?.file_name ?? "").trim();
  const rows = (body?.rows ?? []) as IncomingRow[];
  const requestedBatchId = String(body?.batch_id ?? "").trim();
  const chunkIndex = Number(body?.chunk_index ?? 0);
  const totalChunks = Number(body?.total_chunks ?? 1);
  const declaredTotalRows = Number(body?.total_rows ?? rows.length);
  const initialRejectedRows = Number(body?.initial_rejected_rows ?? 0);

  if (!fileName) return jsonError("File name is required.");
  if (!Array.isArray(rows) || rows.length === 0) return jsonError("No rows supplied for import.");
  if (rows.length > 1000) return jsonError("Import chunks may contain a maximum of 1,000 rows.");
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) return jsonError("Invalid chunk index.");
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || chunkIndex >= totalChunks) {
    return jsonError("Invalid total chunk count.");
  }

  const importBatchId = requestedBatchId || crypto.randomUUID();
  const totalRows =
    Number.isInteger(declaredTotalRows) && declaredTotalRows >= rows.length
      ? declaredTotalRows
      : rows.length;
  const now = new Date().toISOString();
  let batchRow: any;

  if (chunkIndex === 0) {
    // Create one history row for the entire file. Later chunks update this row.
    const { data, error } = await admin
      .from("upload_batches")
      .insert({
        batch_id: importBatchId,
        file_name: fileName,
        uploaded_by: user.id,
        uploaded_at: now,
        status: "Processing",
        total_rows: totalRows,
        added_rows: 0,
        added_count: 0,
        inserted_rows: 0,
        duplicate_rows: 0,
        duplicate_count: 0,
        failed_rows: Math.max(0, initialRejectedRows),
      })
      .select("id,total_rows,added_rows,added_count,inserted_rows,duplicate_rows,duplicate_count,failed_rows")
      .single();
    if (error) return jsonError(`Unable to create upload batch: ${error.message}`, 500);
    batchRow = data;
  } else {
    const { data, error } = await admin
      .from("upload_batches")
      .select("id,total_rows,added_rows,added_count,inserted_rows,duplicate_rows,duplicate_count,failed_rows")
      .eq("batch_id", importBatchId)
      .eq("uploaded_by", user.id)
      .single();
    if (error || !data) return jsonError("Upload batch was not found for this chunk.", 404);
    batchRow = data;
  }

  const previousInserted = Number(batchRow.inserted_rows ?? batchRow.added_rows ?? 0);
  const previousDuplicates = Number(batchRow.duplicate_count ?? batchRow.duplicate_rows ?? 0);
  const previousFailed = Number(batchRow.failed_rows ?? 0);

  const finishBatch = async (values: Record<string, unknown>) => {
    const { error } = await admin.from("upload_batches").update(values).eq("id", batchRow.id);
    if (error) throw new Error(`Unable to update upload batch: ${error.message}`);
  };

  try {
    const baCodes = Array.from(new Set(rows.map((r) => normalizeCode(r.ba_code)).filter(Boolean)));

    const [baResult, phaseResult, territoryResult, resourceResult, scopeResult, teamResult, accessResult] =
      await Promise.all([
        baCodes.length
          ? admin.from("ba_master").select("id,ba_code,is_active").in("ba_code", baCodes)
          : Promise.resolve({ data: [], error: null } as any),
        admin.from("project_phases").select("id,code,name,is_active"),
        admin.from("territories").select("id,code,name,is_active"),
        admin.from("resource_types").select("id,code,name,is_active"),
        admin.from("project_scopes").select("id,phase_id,territory_id,resource_type_id,is_active"),
        admin.from("project_teams").select("id,scope_id,team_code,team_name,is_active"),
        admin.from("user_scope_access").select("scope_id").eq("user_id", user.id),
      ]);

    const baseError = [
      baResult.error,
      phaseResult.error,
      territoryResult.error,
      resourceResult.error,
      scopeResult.error,
      teamResult.error,
      accessResult.error,
    ].find(Boolean);
    if (baseError) throw new Error(baseError.message);

    const baRows = baResult.data ?? [];
    const baIds = baRows.map((x: any) => x.id);

    const [scopeAssignmentResult, teamAssignmentResult] = await Promise.all([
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
    ]);

    const relationError = [scopeAssignmentResult.error, teamAssignmentResult.error].find(Boolean);
    if (relationError) throw new Error(relationError.message);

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
    // Keep final-import authorization identical to analysis: an Admin who has
    // passed the upload permission check can import across project scopes.
    const hasAllScopeAccess = profile.role === "superadmin" || profile.role === "admin";
    const resourceAccess = Array.isArray(profile.resource_type_access)
      ? profile.resource_type_access.map((x: string) => normalizeCode(x))
      : ["ALL"];
    const hasAllResources = resourceAccess.includes("ALL");

    const rejected: RejectedRow[] = [];
    const candidates: Array<{
      row_number: number;
      record_date: string;
      ba_code: string;
      resource_type: string;
      team_code: string | null;
      contact_number: string;
      customer_name: string | null;
      current_brand: string | null;
      beat_status: BeatStatus | null;
    }> = [];

    for (const row of rows) {
      const reasons: string[] = [];
      const date = (row.record_date ?? "").trim();
      const baCode = normalizeCode(row.ba_code);
      const contactNumber = normalizePhone(row.contact_number);
      const declaredResource = normalizeCode(row.resource_type);

      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) reasons.push("Missing or invalid date");
      if (!baCode) reasons.push("Missing BA code");
      if (!contactNumber) reasons.push("Missing contact number");
      if (contactNumber && contactNumber.replace(/\D/g, "").length < 7) reasons.push("Contact number is too short");

      const ba = baCode ? baByCode.get(baCode) : null;
      if (baCode && !ba) reasons.push("BA code not found in BA master");
      if (ba && !ba.is_active) reasons.push("BA code is inactive");

      let resourceCode = "";
      let teamCode: string | null = null;
      let beatRecord = false;

      if (ba && date) {
        const matchingScopes = (scopeAssignmentsByBa.get(ba.id) ?? []).filter((x) =>
          isDateInRange(date, x.effective_from, x.effective_to)
        );

        if (matchingScopes.length === 0) reasons.push("No project scope assignment for BA on this date");
        else if (matchingScopes.length > 1) reasons.push("Multiple project scope assignments overlap on this date");
        else {
          const scope = scopes.get(matchingScopes[0].scope_id);
          if (!scope) reasons.push("Assigned project scope no longer exists");
          else if (!scope.is_active) reasons.push("Assigned project scope is inactive");
          else {
            const phase = phases.get(scope.phase_id);
            const territory = territories.get(scope.territory_id);
            const resource = resources.get(scope.resource_type_id);
            beatRecord = isBeatScope({ scope_id: String(scope.id), phase_code: phase?.code ?? null, territory_code: territory?.code ?? null });

            if (!phase?.is_active) reasons.push("Phase is inactive or missing");
            if (!territory?.is_active) reasons.push("Territory is inactive or missing");
            if (!resource?.is_active) reasons.push("Resource type is inactive or missing");

            resourceCode = normalizeCode(resource?.code);
            // Project Management is authoritative. A stale resource value in the Excel
            // file does not block import; new rows use the effective-dated project resource.
            // Existing rows are preserved and reported as classification mismatches below.

            if (!hasAllScopeAccess && !explicitScopes.has(scope.id)) {
              reasons.push("Uploader does not have access to this project scope");
            }
            if (!hasAllResources && resourceCode && !resourceAccess.includes(resourceCode)) {
              reasons.push("Uploader does not have access to this resource type");
            }

            const matchingTeams = (teamAssignmentsByBa.get(ba.id) ?? []).filter((x) =>
              isDateInRange(date, x.effective_from, x.effective_to)
            );
            if (matchingTeams.length > 1) reasons.push("Multiple team assignments overlap on this date");
            else if (matchingTeams.length === 1) {
              const team = teams.get(matchingTeams[0].team_id);
              if (!team) reasons.push("Assigned team no longer exists");
              else if (!team.is_active) reasons.push("Assigned team is inactive");
              else if (team.scope_id !== scope.id) reasons.push("Team and scope assignment do not match");
              else teamCode = team.team_code ?? null;
            }
          }
        }
      }

      const normalizedBeatStatus = normalizeBeatStatus(row.beat_status);
      if (beatRecord && !normalizedBeatStatus) {
        reasons.push(row.beat_status
          ? `Invalid Status "${String(row.beat_status).trim()}"; use Trial/Purchase or Interception/Sale`
          : "Missing Status for Beat contact; use Trial or Purchase");
      }

      if (reasons.length) {
        rejected.push({ row_number: row.row_number, reason: reasons.join("; ") });
        continue;
      }

      candidates.push({
        row_number: row.row_number,
        record_date: date,
        ba_code: baCode,
        resource_type: resourceCode || declaredResource,
        team_code: teamCode,
        contact_number: contactNumber,
        customer_name: row.customer_name?.trim() || null,
        current_brand: row.current_brand?.trim() || null,
        beat_status: beatRecord ? normalizedBeatStatus : null,
      });
    }

    // De-duplicate inside the uploaded file using the business key used by this importer.
    const uniqueCandidates: typeof candidates = [];
    const seenInFile = new Set<string>();
    let fileDuplicateCount = 0;
    for (const row of candidates) {
      const key = `${row.record_date}|${row.ba_code}|${row.contact_number}`;
      if (seenInFile.has(key)) {
        fileDuplicateCount += 1;
        continue;
      }
      seenInFile.add(key);
      uniqueCandidates.push(row);
    }

    // Fetch only existing rows for phone numbers present in this file, then compare the full business key.
    const existingRowsByKey = new Map<string, any>();
    const phones = Array.from(new Set(uniqueCandidates.map((r) => r.contact_number)));
    for (const phoneChunk of chunk(phones, 400)) {
      const { data, error } = await admin
        .from("contacts_master")
        .select("id,record_date,ba_code,contact_number,resource_type,team_code,beat_status")
        .in("contact_number", phoneChunk);
      if (error) throw new Error(`Duplicate check failed: ${error.message}`);
      for (const item of data ?? []) {
        const key = `${item.record_date ?? ""}|${normalizeCode(item.ba_code)}|${normalizePhone(item.contact_number)}`;
        existingRowsByKey.set(key, item);
      }
    }

    let classificationMismatchCount = 0;
    for (const row of uniqueCandidates) {
      const existing = existingRowsByKey.get(`${row.record_date}|${row.ba_code}|${row.contact_number}`);
      if (!existing) continue;
      if (normalizeCode(existing.resource_type) && normalizeCode(existing.resource_type) !== normalizeCode(row.resource_type)) {
        classificationMismatchCount += 1;
      }
    }

    let statusUpdatedCount = 0;
    for (const row of uniqueCandidates) {
      const existing = existingRowsByKey.get(`${row.record_date}|${row.ba_code}|${row.contact_number}`);
      if (!existing || !row.beat_status || existing.beat_status) continue;
      const { error } = await admin.from("contacts_master")
        .update({ beat_status: row.beat_status })
        .eq("id", existing.id)
        .is("beat_status", null);
      if (error) throw new Error(`Unable to add Beat Status to existing contact ${existing.id}: ${error.message}`);
      statusUpdatedCount += 1;
    }

    const toInsert = uniqueCandidates.filter(
      (r) => !existingRowsByKey.has(`${r.record_date}|${r.ba_code}|${r.contact_number}`)
    );
    const databaseDuplicateCount = uniqueCandidates.length - toInsert.length;

    let insertedCount = 0;
    for (const insertChunk of chunk(toInsert, 500)) {
      const payload = insertChunk.map((r) => ({
        record_date: r.record_date,
        ba_code: r.ba_code,
        resource_type: r.resource_type,
        team_code: r.team_code,
        customer_name: r.customer_name,
        contact_number: r.contact_number,
        current_brand: r.current_brand,
        beat_status: r.beat_status,
      }));

      const { data, error } = await admin
        .from("contacts_master")
        .insert(payload)
        .select("id");
      if (error) throw new Error(`Insert failed: ${error.message}`);
      insertedCount += data?.length ?? payload.length;
    }

    const chunkDuplicateCount = fileDuplicateCount + databaseDuplicateCount;
    const chunkFailedRows = rejected.length;
    const cumulativeInserted = previousInserted + insertedCount;
    const cumulativeDuplicates = previousDuplicates + chunkDuplicateCount;
    const cumulativeFailed = previousFailed + chunkFailedRows;
    const isLastChunk = chunkIndex === totalChunks - 1;

    await finishBatch({
      status: isLastChunk ? "Completed" : "Processing",
      total_rows: totalRows,
      added_rows: cumulativeInserted,
      added_count: cumulativeInserted,
      inserted_rows: cumulativeInserted,
      duplicate_rows: cumulativeDuplicates,
      duplicate_count: cumulativeDuplicates,
      failed_rows: cumulativeFailed,
    });

    return NextResponse.json({
      success: true,
      batch_id: importBatchId,
      chunk_index: chunkIndex,
      total_chunks: totalChunks,
      completed: isLastChunk,
      total_rows: totalRows,
      valid_rows: candidates.length,
      inserted_rows: cumulativeInserted,
      added_count: cumulativeInserted,
      duplicate_count: cumulativeDuplicates,
      file_duplicate_count: fileDuplicateCount,
      database_duplicate_count: databaseDuplicateCount,
      classification_mismatch_count: classificationMismatchCount,
      status_updated_count: statusUpdatedCount,
      rejected_rows: cumulativeFailed,
      rejected: rejected.slice(0, 100),
    });
  } catch (error: any) {
    try {
      await finishBatch({
        status: "Failed",
        failed_rows: previousFailed + rows.length,
      });
    } catch {
      // Preserve the original import error when batch status also fails to update.
    }
    return jsonError(error?.message || "Import failed.", 500);
  }
}
