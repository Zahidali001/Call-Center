import { NextRequest, NextResponse } from "next/server";
import { createClient as createAdminClient } from "@/lib/supabase/timeout-client";

export const maxDuration = 180;

type AllocationStrategy = "equal" | "workload";
type AllocationScope = "selected" | "allFiltered";
type RequestMode = "preview" | "allocate";

type FilterPayload = {
  date?: string | null;
  baCodes?: string[];
  effectiveBaCodes?: string[];
  projectScopeActive?: boolean;
  resourceType?: string | null;
  callStatus?: string | null;
  finalStatus?: string | null;
  assignmentStatus?: "ALL" | "ASSIGNED" | "UNASSIGNED";
};

type AllocateRequestBody = {
  mode?: RequestMode;
  selectionScope?: AllocationScope;
  strategy?: AllocationStrategy;
  contactIds?: Array<number | string>;
  preparedContactIds?: Array<number | string>;
  csrIds?: string[];
  csrLimits?: Record<string, number | string | null | undefined>;
  csrDailyCaps?: Record<string, number | string | null | undefined>;
  allowReassign?: boolean;
  allowWorkedReassign?: boolean;
  filters?: FilterPayload;
  filterSnapshot?: Record<string, unknown>;
};

type ContactRow = {
  id: number;
  record_date: string | null;
  assigned_to: string | null;
  assigned_to_name: string | null;
  assigned_at: string | null;
};

type CsrRow = {
  id: string;
  full_name: string | null;
  role: string | null;
  is_active: boolean | null;
};

type DistributionRow = {
  csrId: string;
  csrName: string;
  count: number;
  currentLoad: number; // pending workload
  totalAssigned: number;
  unworked: number;
  openWorked: number;
  todayAssigned: number;
  projectedLoad: number;
  limit: number | null;
  dailyCap: number | null;
  remainingDailyCapacity: number | null;
  contactIds: number[];
};

type WorkloadStats = {
  pendingLoad: number;
  totalAssigned: number;
  unworked: number;
  openWorked: number;
  todayAssigned: number;
};

const PAGE = 1000;
const CHUNK = 500;

function normalizeFinalStatus(value?: string | null) {
  if (!value) return "Pending";
  const normalized = value.trim().toLowerCase();
  if (normalized === "verified") return "Verified";
  if (normalized === "not verified") return "Not Verified";
  return value;
}

function chunks<T>(items: T[], size = CHUNK) {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

function errorMessage(error: unknown, fallback: string) {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>;
    const details = ["message", "details", "hint", "code"]
      .map((key) => (typeof value[key] === "string" ? String(value[key]).trim() : ""))
      .filter(Boolean);
    if (details.length > 0) return Array.from(new Set(details)).join(" · ");
  }
  return fallback;
}

async function getAdminDb() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !service) return null;
  return createAdminClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function authorize(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) {
    return {
      error: NextResponse.json(
        { success: false, message: "Missing Supabase environment variables." },
        { status: 500 }
      ),
    } as const;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return {
      error: NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 }),
    } as const;
  }

  const caller = createAdminClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createAdminClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const {
    data: { user },
    error: authError,
  } = await caller.auth.getUser();
  if (authError || !user) {
    return {
      error: NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 }),
    } as const;
  }

  const { data: profile, error } = await admin
    .from("profiles")
    .select("id, role, is_active, can_view_allocate_data")
    .eq("id", user.id)
    .single();

  if (
    error ||
    !profile ||
    profile.is_active === false ||
    (profile.role !== "superadmin" && profile.can_view_allocate_data !== true)
  ) {
    return {
      error: NextResponse.json(
        { success: false, message: "You do not have permission to allocate data." },
        { status: 403 }
      ),
    } as const;
  }

  return { admin, user, profile } as const;
}

async function loadActiveCsrs(admin: any, csrIds?: string[]) {
  // Fetch candidate profiles first and apply role/active checks in application code.
  // This avoids edge cases with enum filtering after Auth/profile migrations and keeps
  // allocation aligned with the same profile rows shown in User Management.
  let query = admin
    .from("profiles")
    .select("id, full_name, email, role, is_active")
    .order("full_name", { ascending: true, nullsFirst: false });

  if (csrIds?.length) query = query.in("id", csrIds);
  const { data, error } = await query;
  if (error) throw error;

  return ((data ?? []) as Array<CsrRow & { email?: string | null }>).filter((row) =>
    String(row.role ?? "").trim().toLowerCase() === "csr" && row.is_active !== false
  );
}

async function loadWorkloadStats(admin: any, csrIds: string[], recordDate: string) {
  const result = new Map<string, WorkloadStats>(
    csrIds.map((csrId) => [
      csrId,
      {
        pendingLoad: 0,
        totalAssigned: 0,
        unworked: 0,
        openWorked: 0,
        todayAssigned: 0,
      },
    ])
  );

  // Allocation is intentionally performed for one data date at a time. Restricting
  // workload status resolution to that date avoids rescanning every CSR's complete
  // assignment history on each preview while still balancing the active work pool.
  const assignedRows: Array<{
    id: number;
    assigned_to: string | null;
    assigned_at: string | null;
  }> = [];

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("contacts_master")
      .select("id, assigned_to, assigned_at")
      .in("assigned_to", csrIds)
      .eq("record_date", recordDate)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;

    const rows = (data ?? []) as Array<{
      id: number;
      assigned_to: string | null;
      assigned_at: string | null;
    }>;
    assignedRows.push(...rows);
    if (rows.length < PAGE) break;
  }

  const statusById = new Map<
    number,
    { latest_call_status: string | null; latest_verification_status: string | null }
  >();
  for (const idChunk of chunks(assignedRows.map((row) => Number(row.id)))) {
    const { data, error } = await admin
      .from("contacts_with_latest_call_status")
      .select("id, latest_call_status, latest_verification_status")
      .in("id", idChunk);
    if (error) throw error;

    for (const row of data ?? []) {
      statusById.set(Number(row.id), {
        latest_call_status: row.latest_call_status ?? null,
        latest_verification_status: row.latest_verification_status ?? null,
      });
    }
  }

  for (const row of assignedRows) {
    if (!row.assigned_to) continue;
    const stats = result.get(String(row.assigned_to));
    if (!stats) continue;

    stats.totalAssigned += 1;
    const status = statusById.get(Number(row.id));
    const called = String(status?.latest_call_status ?? "").trim().toLowerCase() === "called";
    const finalStatus = normalizeFinalStatus(status?.latest_verification_status);
    const finalized = finalStatus === "Verified" || finalStatus === "Not Verified";
    if (!called) stats.unworked += 1;
    else if (!finalized) stats.openWorked += 1;
  }

  // Daily caps apply to everything assigned today, even if it belongs to a
  // different data date. Resolve that smaller set separately in one paged query.
  const todayKey = new Date().toISOString().slice(0, 10);
  const startToday = `${todayKey}T00:00:00.000Z`;
  const startTomorrowDate = new Date(startToday);
  startTomorrowDate.setUTCDate(startTomorrowDate.getUTCDate() + 1);
  const startTomorrow = startTomorrowDate.toISOString();

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("contacts_master")
      .select("id, assigned_to")
      .in("assigned_to", csrIds)
      .gte("assigned_at", startToday)
      .lt("assigned_at", startTomorrow)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;

    const rows = (data ?? []) as Array<{ id: number; assigned_to: string | null }>;
    for (const row of rows) {
      if (!row.assigned_to) continue;
      const stats = result.get(String(row.assigned_to));
      if (stats) stats.todayAssigned += 1;
    }
    if (rows.length < PAGE) break;
  }

  for (const stats of result.values()) {
    stats.pendingLoad = stats.unworked + stats.openWorked;
  }
  return result;
}

async function loadProtectedReassignIds(admin: any, contactIds: number[]) {
  const protectedIds = new Set<number>();
  for (const idChunk of chunks(contactIds)) {
    const [{ data: logs, error: logsError }, { data: history, error: historyError }] = await Promise.all([
      admin.from("contact_call_logs").select("contact_id").in("contact_id", idChunk),
      admin.from("allocation_batch_items").select("contact_id, previous_assigned_to").in("contact_id", idChunk),
    ]);
    if (logsError) throw logsError;
    if (historyError) throw historyError;
    for (const row of logs ?? []) protectedIds.add(Number(row.contact_id));
    for (const row of history ?? []) {
      if (row.previous_assigned_to) protectedIds.add(Number(row.contact_id));
    }
  }
  return protectedIds;
}

async function loadWorkedIds(admin: any, contactIds: number[]) {
  const worked = new Set<number>();
  for (const idChunk of chunks(contactIds)) {
    const { data, error } = await admin.from("contact_call_logs").select("contact_id").in("contact_id", idChunk);
    if (error) throw error;
    for (const row of data ?? []) worked.add(Number(row.contact_id));
  }
  return worked;
}

async function fetchAllFilteredIds(admin: any, filters: FilterPayload) {
  const requestedBaCodes = Array.isArray(filters.baCodes)
    ? filters.baCodes.map((v) => String(v).trim()).filter(Boolean)
    : [];
  const effectiveBaCodes = Array.isArray(filters.effectiveBaCodes)
    ? filters.effectiveBaCodes.map((v) => String(v).trim()).filter(Boolean)
    : [];

  if (filters.projectScopeActive && effectiveBaCodes.length === 0) return [] as number[];

  const baCodes = effectiveBaCodes.length > 0 ? effectiveBaCodes : requestedBaCodes;
  const candidateIds: number[] = [];

  for (let from = 0; ; from += PAGE) {
    let query = admin
      .from("contacts_with_latest_call_status")
      .select("id, latest_verification_status")
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);

    if (filters.date) query = query.eq("record_date", filters.date);
    if (baCodes.length > 0) query = query.in("ba_code", baCodes);
    if (filters.resourceType && filters.resourceType !== "ALL") {
      query = query.eq("resource_type", filters.resourceType);
    }
    if (filters.callStatus) query = query.eq("latest_call_status", filters.callStatus);

    const { data, error } = await query;
    if (error) throw error;
    const rows = data ?? [];

    for (const row of rows) {
      if (filters.finalStatus && normalizeFinalStatus(row.latest_verification_status) !== filters.finalStatus) continue;
      candidateIds.push(Number(row.id));
    }

    if (rows.length < PAGE) break;
  }

  if (candidateIds.length === 0) return [];

  const assignmentStatus = filters.assignmentStatus ?? "UNASSIGNED";
  const finalIds: number[] = [];
  for (const idChunk of chunks(candidateIds)) {
    const { data, error } = await admin
      .from("contacts_master")
      .select("id, assigned_to")
      .in("id", idChunk);
    if (error) throw error;

    for (const row of data ?? []) {
      const assigned = Boolean(row.assigned_to);
      if (assignmentStatus === "ASSIGNED" && !assigned) continue;
      if (assignmentStatus === "UNASSIGNED" && assigned) continue;
      finalIds.push(Number(row.id));
    }
  }

  return finalIds.sort((a, b) => a - b);
}

async function loadContactsByIds(admin: any, ids: number[]) {
  const rows: ContactRow[] = [];
  for (const idChunk of chunks(ids)) {
    const { data, error } = await admin
      .from("contacts_master")
      .select("id, record_date, assigned_to, assigned_to_name, assigned_at")
      .in("id", idChunk)
      .order("id", { ascending: true });
    if (error) throw error;
    rows.push(...((data ?? []) as ContactRow[]));
  }
  return rows.sort((a, b) => a.id - b.id);
}

function parseLimits(raw: Record<string, number | string | null | undefined> | undefined, csrIds: string[]) {
  const limits = new Map<string, number | null>();
  for (const id of csrIds) {
    const rawValue = raw?.[id];
    if (rawValue === null || rawValue === undefined || rawValue === "") {
      limits.set(id, null);
      continue;
    }
    const n = Math.floor(Number(rawValue));
    limits.set(id, Number.isFinite(n) && n >= 0 ? n : null);
  }
  return limits;
}

function buildDistribution(
  contacts: ContactRow[],
  csrs: CsrRow[],
  workload: Map<string, WorkloadStats>,
  limits: Map<string, number | null>,
  dailyCaps: Map<string, number | null>,
  strategy: AllocationStrategy
) {
  const state = csrs.map((csr, index) => {
    const stats = workload.get(csr.id) ?? { pendingLoad: 0, totalAssigned: 0, unworked: 0, openWorked: 0, todayAssigned: 0 };
    const dailyCap = dailyCaps.get(csr.id) ?? null;
    const remainingDailyCapacity = dailyCap === null ? null : Math.max(0, dailyCap - stats.todayAssigned);
    return {
      csr,
      index,
      ...stats,
      limit: limits.get(csr.id) ?? null,
      dailyCap,
      remainingDailyCapacity,
      contactIds: [] as number[],
    };
  });

  const capacityFor = (item: typeof state[number]) => {
    const batchCapacity = item.limit === null ? contacts.length : item.limit;
    const dailyCapacity = item.remainingDailyCapacity === null ? contacts.length : item.remainingDailyCapacity;
    return Math.min(batchCapacity, dailyCapacity);
  };
  const totalCapacity = state.reduce((sum, item) => sum + capacityFor(item), 0);
  if (totalCapacity < contacts.length) {
    throw new Error(`Selected CSR batch/daily limits can receive only ${totalCapacity.toLocaleString()} contact(s), but ${contacts.length.toLocaleString()} are in this allocation.`);
  }

  for (const contact of contacts) {
    const eligible = state.filter((item) => item.contactIds.length < capacityFor(item));
    if (eligible.length === 0) throw new Error("CSR limits do not have enough remaining capacity for this allocation.");

    eligible.sort((a, b) => {
      if (strategy === "workload") {
        const aProjected = a.pendingLoad + a.contactIds.length;
        const bProjected = b.pendingLoad + b.contactIds.length;
        if (aProjected !== bProjected) return aProjected - bProjected;
      }
      if (a.contactIds.length !== b.contactIds.length) return a.contactIds.length - b.contactIds.length;
      return a.index - b.index;
    });

    eligible[0].contactIds.push(contact.id);
  }

  return state.map<DistributionRow>((item) => ({
    csrId: item.csr.id,
    csrName: item.csr.full_name?.trim() || "CSR User",
    count: item.contactIds.length,
    currentLoad: item.pendingLoad,
    totalAssigned: item.totalAssigned,
    unworked: item.unworked,
    openWorked: item.openWorked,
    todayAssigned: item.todayAssigned,
    projectedLoad: item.pendingLoad + item.contactIds.length,
    limit: item.limit,
    dailyCap: item.dailyCap,
    remainingDailyCapacity: item.remainingDailyCapacity,
    contactIds: item.contactIds,
  }));
}

export async function GET(request: NextRequest) {
  const ctx = await authorize(request);
  if ("error" in ctx) return ctx.error;

  try {
    // Keep initial page load fast: return active CSR identities only.
    // Workload statistics are calculated only when the admin requests an allocation preview.
    const csrs = await loadActiveCsrs(ctx.admin);
    return NextResponse.json({
      success: true,
      csrs: csrs.map((csr) => ({
        id: csr.id,
        full_name: csr.full_name || csr.email || "CSR User",
        currentLoad: 0,
        totalAssigned: 0,
        unworked: 0,
        openWorked: 0,
        todayAssigned: 0,
        workloadDeferred: true,
      })),
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, message: errorMessage(error, "Failed to load CSR users.") },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const ctx = await authorize(request);
  if ("error" in ctx) return ctx.error;
  const { admin, user } = ctx;
  let batchId: string | null = null;

  try {
    const body = (await request.json()) as AllocateRequestBody;
    const mode: RequestMode = body.mode === "preview" ? "preview" : "allocate";
    const selectionScope: AllocationScope = body.selectionScope === "allFiltered" ? "allFiltered" : "selected";
    const strategy: AllocationStrategy = body.strategy === "workload" ? "workload" : "equal";
    const allowReassign = body.allowReassign === true;
    const allowWorkedReassign = body.allowWorkedReassign === true;

    const csrIds = Array.from(new Set((body.csrIds ?? []).map((v) => String(v).trim()).filter(Boolean)));
    if (csrIds.length === 0) {
      return NextResponse.json({ success: false, message: "No CSR users selected." }, { status: 400 });
    }

    const allocationDate = String(body.filters?.date ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(allocationDate)) {
      return NextResponse.json(
        { success: false, message: "Select one valid data date before allocating contacts." },
        { status: 400 }
      );
    }

    const preparedContactIds = mode === "allocate"
      ? Array.from(
          new Set(
            (body.preparedContactIds ?? [])
              .map((value) => Number(value))
              .filter((value) => Number.isFinite(value))
          )
        ).sort((a, b) => a - b)
      : [];

    let contactIds: number[];
    if (preparedContactIds.length > 0) {
      // Reuse the exact server-resolved contact pool from the immediately
      // preceding preview. Ownership and worked-contact protections are still
      // rechecked below before any assignment is written.
      contactIds = preparedContactIds;
    } else if (selectionScope === "allFiltered") {
      contactIds = await fetchAllFilteredIds(admin, body.filters ?? {});
    } else {
      contactIds = Array.from(
        new Set(
          (body.contactIds ?? [])
            .map((value) => Number(value))
            .filter((value) => Number.isFinite(value))
        )
      ).sort((a, b) => a - b);
    }

    if (contactIds.length === 0) {
      return NextResponse.json(
        { success: false, message: selectionScope === "allFiltered" ? "No contacts match the current filters." : "No contacts selected." },
        { status: 400 }
      );
    }

    let [contacts, csrUsers, currentLoads] = await Promise.all([
      loadContactsByIds(admin, contactIds),
      loadActiveCsrs(admin, csrIds),
      loadWorkloadStats(admin, csrIds, allocationDate),
    ]);

    if (contacts.length !== contactIds.length) {
      return NextResponse.json({ success: false, message: "One or more selected contacts no longer exist." }, { status: 409 });
    }
    if (csrUsers.length !== csrIds.length) {
      return NextResponse.json({ success: false, message: "One or more selected CSR users are inactive or invalid." }, { status: 409 });
    }

    // Worked contacts are immutable for allocation purposes. They remain visible for historical review,
    // but once any CSR call log exists they can never be allocated or reallocated from this module.
    const workedIds = await loadWorkedIds(admin, contacts.map((contact) => contact.id));
    const skippedWorked = contacts.filter((contact) => workedIds.has(contact.id)).length;
    const skippedAssigned = !allowReassign ? contacts.filter((contact) => !workedIds.has(contact.id) && Boolean(contact.assigned_to)).length : 0;

    if (selectionScope === "allFiltered") {
      contacts = contacts.filter((contact) => !workedIds.has(contact.id) && (allowReassign || !contact.assigned_to));
      if (allowReassign && !allowWorkedReassign) {
        const assignedIds = contacts.filter((contact) => Boolean(contact.assigned_to)).map((contact) => contact.id);
        if (assignedIds.length) {
          const protectedIds = await loadProtectedReassignIds(admin, assignedIds);
          contacts = contacts.filter((contact) => !protectedIds.has(contact.id));
        }
      }
      if (contacts.length === 0) {
        return NextResponse.json({ success: false, message: "No allocation-eligible contacts remain after protecting worked/already-assigned records." }, { status: 409 });
      }
    } else {
      if (skippedWorked > 0) {
        return NextResponse.json({ success: false, protectedContacts: skippedWorked, message: `${skippedWorked.toLocaleString()} selected contact(s) already have CSR work and are permanently locked from allocation/reallocation.` }, { status: 409 });
      }
      if (!allowReassign) {
        const alreadyAssigned = contacts.filter((contact) => Boolean(contact.assigned_to));
        if (alreadyAssigned.length > 0) {
          return NextResponse.json({ success: false, message: `${alreadyAssigned.length.toLocaleString()} contact(s) are already assigned. Enable reallocation only for untouched assigned contacts.` }, { status: 409 });
        }
      }
      if (allowReassign && !allowWorkedReassign) {
        const assignedIds = contacts.filter((contact) => Boolean(contact.assigned_to)).map((contact) => contact.id);
        if (assignedIds.length > 0) {
          const protectedIds = await loadProtectedReassignIds(admin, assignedIds);
          if (protectedIds.size > 0) {
            return NextResponse.json({ success: false, protectedContacts: protectedIds.size, message: `${protectedIds.size.toLocaleString()} selected contact(s) have prior reallocation history and remain protected.` }, { status: 409 });
          }
        }
      }
    }

    const limits = parseLimits(body.csrLimits, csrIds);
    const dailyCaps = parseLimits(body.csrDailyCaps, csrIds);
    const distribution = buildDistribution(contacts, csrUsers, currentLoads, limits, dailyCaps, strategy);
    const publicDistribution = distribution.map(({ contactIds: _ids, ...row }) => row);

    if (mode === "preview") {
      return NextResponse.json({
        success: true,
        preview: true,
        selectionScope,
        strategy,
        totalContacts: contacts.length,
        totalCsrs: csrUsers.length,
        distribution: publicDistribution,
        resolvedContactIds: contacts.map((contact) => contact.id),
        skippedWorked,
        skippedAssigned,
      });
    }

    const now = new Date().toISOString();
    const action = contacts.some((contact) => Boolean(contact.assigned_to)) ? "reallocate" : "allocate";
    const contactById = new Map(contacts.map((contact) => [contact.id, contact]));
    const dataDates = Array.from(
      new Set(
        contacts
          .map((contact) => contact.record_date?.slice(0, 10) || "")
          .filter(Boolean)
      )
    ).sort();

    const itemRows = distribution.flatMap((group) =>
      group.contactIds.map((contactId) => {
        const contact = contactById.get(contactId)!;
        return {
          contact_id: contactId,
          previous_assigned_to: contact.assigned_to ?? null,
          previous_assigned_to_name: contact.assigned_to_name ?? null,
          previous_assigned_at: contact.assigned_at ?? null,
          new_assigned_to: group.csrId,
          new_assigned_to_name: group.csrName,
          new_assigned_at: now,
        };
      })
    );

    const { data: batch, error: batchError } = await admin
      .from("allocation_batches")
      .insert({
        action,
        created_by: user.id,
        contact_count: contacts.length,
        csr_count: csrUsers.length,
        status: "processing",
        distribution: publicDistribution,
        filter_snapshot: {
          ...(body.filterSnapshot ?? {}),
          selectionScope,
          strategy,
          csrLimits: Object.fromEntries(limits.entries()),
          csrDailyCaps: Object.fromEntries(dailyCaps.entries()),
          allowWorkedReassign,
          dataDates,
        },
      })
      .select("id")
      .single();

    if (batchError || !batch) {
      return NextResponse.json(
        { success: false, message: errorMessage(batchError, "Allocation audit tables are not ready.") },
        { status: 500 }
      );
    }
    batchId = batch.id as string;

    for (const rowChunk of chunks(itemRows, 400)) {
      const { error } = await admin
        .from("allocation_batch_items")
        .insert(rowChunk.map((row) => ({ ...row, batch_id: batchId })));
      if (error) throw error;
    }

    for (const group of distribution) {
      for (const idChunk of chunks(group.contactIds)) {
        const { error } = await admin
          .from("contacts_master")
          .update({
            assigned_to: group.csrId,
            assigned_to_name: group.csrName,
            assigned_at: now,
          })
          .in("id", idChunk);
        if (error) throw error;
      }
    }

    await admin.from("allocation_batches").update({ status: "completed" }).eq("id", batchId);

    return NextResponse.json({
      success: true,
      batchId,
      totalContacts: contacts.length,
      totalCsrs: csrUsers.length,
      selectionScope,
      strategy,
      distribution: publicDistribution,
      message: action === "reallocate" ? "Reallocation completed successfully." : "Allocation completed successfully.",
    });
  } catch (error) {
    console.error("allocate-data API error:", error);

    if (batchId) {
      try {
        const { data: items } = await admin
          .from("allocation_batch_items")
          .select("contact_id, previous_assigned_to, previous_assigned_to_name, previous_assigned_at, new_assigned_at")
          .eq("batch_id", batchId);
        for (const item of items ?? []) {
          await admin
            .from("contacts_master")
            .update({
              assigned_to: item.previous_assigned_to,
              assigned_to_name: item.previous_assigned_to_name,
              assigned_at: item.previous_assigned_at,
            })
            .eq("id", item.contact_id)
            .eq("assigned_at", item.new_assigned_at);
        }
        await admin
          .from("allocation_batches")
          .update({
            status: "failed",
            notes: `${errorMessage(error, "Unknown allocation error")}. Automatic rollback was attempted.`,
          })
          .eq("id", batchId);
      } catch (rollbackError) {
        console.error("allocation rollback error:", rollbackError);
      }
    }

    return NextResponse.json(
      { success: false, message: errorMessage(error, "Allocation failed unexpectedly.") },
      { status: 500 }
    );
  }
}
