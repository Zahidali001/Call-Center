"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Database, LoaderCircle, RotateCcw, Search, ShieldCheck, SlidersHorizontal, UserRoundCheck, Users, X } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout, LONG_REQUEST_TIMEOUT_MS } from "@/lib/request-timeout";
import AllocationHistoryPanel from "./AllocationHistoryPanel";
import { ProjectFilterBar } from "../components/ProjectFilterBar";
import { useProjectContext } from "../components/ProjectContext";
import { intersectBaCodes, useProjectScopeBaCodes } from "../components/useProjectScopeBaCodes";

type ContactRow = {
  id: number;
  customer_name: string | null;
  contact_number: string | null;
  ba_code: string | null;
  resource_type: "TMR" | "BA" | "DE" | null;
  record_date: string | null;

  latest_call_status: "Called" | "Not Called" | null;
  latest_verification_status: "Verified" | "Not Verified" | null;
  latest_dialing_result: string | null;
  latest_respondent_verified: boolean | null;
  latest_is_smoker: boolean | null;
  latest_current_smoke_brand: string | null;
  latest_ba_intercepted: boolean | null;
  latest_stick_trial?: boolean | null;
  latest_previous_brand_used: string | null;
  latest_ba_told_about_brand: boolean | null;
  latest_pack_sale_done: boolean | null;
  latest_lighter_given?: boolean | null;
  latest_remarks: string | null;
  latest_call_at: string | null;
  latest_called_by: string | null;

  call_attempts: number;
  assigned_to?: string | null;
  assigned_to_name?: string | null;
  worked?: boolean;
  allocation_locked?: boolean;
  allocation_lock_reason?: string | null;
  lifecycle_state?: string;
  lifecycle_label?: string;
  lifecycle_reason?: string;
  further_csr_action_allowed?: boolean;
  latest_called_by_name?: string | null;
};

type Filters = {
  date: string;
  baCodes: string[];
  resourceType: "ALL" | "TMR" | "BA" | "DE";
  callStatus: string;
  finalStatus: string;
  assignmentStatus: "ALL" | "ASSIGNED" | "UNASSIGNED";
};

type CSRUser = {
  id: string;
  full_name: string;
  currentLoad: number;
  totalAssigned: number;
  unworked: number;
  openWorked: number;
  todayAssigned: number;
  workloadDeferred?: boolean;
};

type AllocationScope = "selected" | "allFiltered";
type AllocationStrategy = "equal" | "workload";

type DistributionRow = {
  csrId: string;
  csrName: string;
  count: number;
  currentLoad: number;
  totalAssigned: number;
  unworked: number;
  openWorked: number;
  todayAssigned: number;
  projectedLoad: number;
  limit: number | null;
  dailyCap: number | null;
  remainingDailyCapacity: number | null;
};

type AllocationResponse = {
  success: boolean;
  message?: string;
  totalContacts?: number;
  totalCsrs?: number;
  selectionScope?: AllocationScope;
  strategy?: AllocationStrategy;
  distribution?: DistributionRow[];
  resolvedContactIds?: number[];
};

type ProgressPopupState = {
  id: number;
  title: string;
  detail: string;
  percent: number;
};

const initialFilters: Filters = {
  date: "",
  baCodes: [],
  resourceType: "ALL",
  callStatus: "",
  finalStatus: "",
  assignmentStatus: "UNASSIGNED",
};

async function fetchInChunks<T>(
  ids: number[],
  fetcher: (chunk: number[]) => Promise<{ data: T[] | null; error: any }>
) {
  const chunks: number[][] = [];
  const CHUNK_SIZE = 300;

  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    chunks.push(ids.slice(i, i + CHUNK_SIZE));
  }

  const allData: T[] = [];

  for (const chunk of chunks) {
    const result = await fetcher(chunk);
    if (result.error) throw result.error;
    allData.push(...(result.data ?? []));
  }

  return allData;
}

export default function AllocateDataPage() {
  const { selection } = useProjectContext();
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<Filters>(initialFilters);

  const [selectedContactIds, setSelectedContactIds] = useState<number[]>([]);
  const [csrUsers, setCsrUsers] = useState<CSRUser[]>([]);
  const [selectedCsrIds, setSelectedCsrIds] = useState<string[]>([]);
  const [allocating, setAllocating] = useState(false);
  const [successMessage, setSuccessMessage] = useState("");
  const [showAllocationConfirm, setShowAllocationConfirm] = useState(false);
  const [allowReassign, setAllowReassign] = useState(false);
  const [allowWorkedReassign, setAllowWorkedReassign] = useState(false);
  const [allocationScope, setAllocationScope] = useState<AllocationScope>("selected");
  const [allocationStrategy, setAllocationStrategy] = useState<AllocationStrategy>("workload");
  const [csrLimits, setCsrLimits] = useState<Record<string, string>>({});
  const [csrDailyCaps, setCsrDailyCaps] = useState<Record<string, string>>({});
  const [allocationPreview, setAllocationPreview] = useState<AllocationResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [allocationHistoryKey, setAllocationHistoryKey] = useState(0);
  const [progressPopup, setProgressPopup] = useState<ProgressPopupState | null>(null);
  const progressIdRef = useRef(0);
  const PAGE_SIZE = 1000;
const [currentPage, setCurrentPage] = useState(1);
const [totalContactsCount, setTotalContactsCount] = useState(0);
  const projectScopeFilter = useProjectScopeBaCodes({ dateFrom: filters.date || null, dateTo: filters.date || null });

  useEffect(() => {
    void loadCsrs();
  }, []);

  useEffect(() => {
    setCurrentPage(1);
    // A filter/scope change creates a new contact pool, so clear manual selections.
    // Page navigation itself does not clear selections, allowing manual selection
    // to continue across multiple pages of the same filtered pool.
    setSelectedContactIds([]);
    setAllocationPreview(null);
    setShowAllocationConfirm(false);
  }, [
    filters.date,
    filters.baCodes,
    filters.resourceType,
    filters.callStatus,
    filters.finalStatus,
    filters.assignmentStatus,
    selection.phaseCode,
    selection.territoryCode,
    selection.resourceTypeCode,
  ]);

  useEffect(() => {
    if (!projectScopeFilter.ready) return;
    void loadContacts(true);
  }, [
    filters.date,
    filters.baCodes,
    filters.resourceType,
    filters.callStatus,
    filters.finalStatus,
    filters.assignmentStatus,
    currentPage,
    selection.phaseCode,
    selection.territoryCode,
    selection.resourceTypeCode,
    projectScopeFilter.active,
    projectScopeFilter.ready,
    projectScopeFilter.error,
    projectScopeFilter.baCodes.join("|"),
  ]);

  function startProgress(title: string, detail: string) {
    const id = progressIdRef.current + 1;
    progressIdRef.current = id;
    setProgressPopup({ id, title, detail, percent: 12 });
    return id;
  }

  function updateProgress(id: number, percent: number, detail: string) {
    setProgressPopup((current) =>
      current?.id === id
        ? { ...current, percent: Math.max(current.percent, percent), detail }
        : current
    );
  }

  function finishProgress(id: number, detail: string) {
    setProgressPopup((current) =>
      current?.id === id ? { ...current, percent: 100, detail } : current
    );
    window.setTimeout(() => {
      setProgressPopup((current) => (current?.id === id ? null : current));
    }, 350);
  }

  const activeProgressId = progressPopup?.id;

  useEffect(() => {
    if (!activeProgressId) return;
    const timer = window.setInterval(() => {
      setProgressPopup((current) =>
        current && current.id === activeProgressId && current.percent < 92
          ? { ...current, percent: Math.min(92, current.percent + 4) }
          : current
      );
    }, 450);
    return () => window.clearInterval(timer);
  }, [activeProgressId]);

  async function loadContacts(showProgress = true) {
    let progressId: number | null = null;
    let loadedSuccessfully = false;
    try {
      setError("");

      if (!projectScopeFilter.ready) {
        setLoading(true);
        return;
      }
      if (projectScopeFilter.error) {
        throw new Error(projectScopeFilter.error);
      }

      // Allocation data is intentionally date-gated. Do not query the server
      // until an admin explicitly chooses a working date.
      if (!filters.date) {
        setLoading(false);
        setTotalContactsCount(0);
        setContacts([]);
        setSelectedContactIds([]);
        return;
      }

      setLoading(true);
      if (showProgress) {
        progressId = startProgress(
          "Loading selected data",
          `Preparing contacts for ${formatDate(filters.date)}...`
        );
        updateProgress(progressId, 24, "Applying project, date and allocation filters...");
      }
      const effectiveBaCodes = intersectBaCodes(filters.baCodes, projectScopeFilter.baCodes, projectScopeFilter.active);
      if (projectScopeFilter.active && effectiveBaCodes.length === 0) {
        setTotalContactsCount(0);
        setContacts([]);
        loadedSuccessfully = true;
        return;
      }

      const params = new URLSearchParams({
        purpose: "allocate",
        page: String(currentPage),
        pageSize: String(PAGE_SIZE),
        assignmentStatus: filters.assignmentStatus,
      });
      if (filters.date) params.set("date", filters.date);
      const effectiveResourceType = selection.resourceTypeCode || (filters.resourceType !== "ALL" ? filters.resourceType : "");
      if (effectiveResourceType) params.set("resourceType", effectiveResourceType);
      if (filters.callStatus) params.set("callStatus", filters.callStatus);
      if (filters.finalStatus) params.set("finalStatus", filters.finalStatus);
      effectiveBaCodes.forEach((code) => params.append("baCode", code));

      const response = await fetchWithTimeout(`/api/admin/contacts-data?${params.toString()}`, {
        cache: "no-store",
        headers: await getAuthHeaders(),
      });
      if (progressId !== null) updateProgress(progressId, 76, "Receiving the filtered contact page...");
      const data = await response.json();
      if (!response.ok || !data?.success) throw new Error(data?.message || "Failed to load contacts");

      setTotalContactsCount(Number(data.total || 0));
      setContacts((data.contacts ?? []).map((item: any) => ({
        ...item,
        id: Number(item.id),
        record_date: normalizeDate(item.record_date) || null,
        call_attempts: Number(item.call_attempts || 0),
        worked: Boolean(item.worked),
        allocation_locked: Boolean(item.allocation_locked),
      })));
      setSelectedContactIds((prev) =>
        prev.filter((id) => {
          const currentPageRow = (data.contacts ?? []).find((item: any) => Number(item.id) === id);
          // Keep selections made on other pages. If the selected row is visible on
          // this page and has become locked, remove only that row from selection.
          return currentPageRow ? !currentPageRow.allocation_locked : true;
        })
      );
      loadedSuccessfully = true;
      if (progressId !== null) updateProgress(progressId, 94, "Preparing records for display...");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to load contacts";
      console.error("loadContacts error:", message);
      setError(message);
      setContacts([]);
    } finally {
      setLoading(false);
      if (progressId !== null) {
        finishProgress(
          progressId,
          loadedSuccessfully ? "Selected data is ready." : "Data loading stopped."
        );
      }
    }
  }

  async function getAuthHeaders(includeJson = false) {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error("Your login session has expired. Please sign in again.");
    return {
      ...(includeJson ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${token}`,
    };
  }

  async function loadCsrs() {
    try {
      const response = await fetchWithTimeout("/api/admin/allocate-data", { cache: "no-store", headers: await getAuthHeaders() }, LONG_REQUEST_TIMEOUT_MS);
      const data = await response.json();
      if (!response.ok || !data?.success) {
        throw new Error(data?.message || "Failed to load CSR users");
      }

      setCsrUsers(
        (data.csrs ?? []).map((item: any) => ({
          id: String(item.id),
          full_name: String(item.full_name || "CSR User"),
          currentLoad: Number(item.currentLoad || 0),
          totalAssigned: Number(item.totalAssigned || 0),
          unworked: Number(item.unworked || 0),
          openWorked: Number(item.openWorked || 0),
          todayAssigned: Number(item.todayAssigned || 0),
          workloadDeferred: item.workloadDeferred === true,
        }))
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to load CSR users";
      console.error("loadCsrs error:", err);
      setError(message);
      setCsrUsers([]);
    }
  }

  const baCodeOptions = useMemo(() => {
    const matchingContacts =
      filters.resourceType === "ALL"
        ? contacts
        : contacts.filter(
            (contact) => contact.resource_type === filters.resourceType
          );

    return Array.from(
      new Set(
        matchingContacts
          .map((contact) => contact.ba_code?.trim())
          .filter(Boolean)
      )
    ).sort() as string[];
  }, [contacts, filters.resourceType]);

  const filteredContacts = useMemo(() => {
    return contacts.filter((contact) => {
      const matchesDate =
        !filters.date ||
        normalizeDate(contact.record_date) === normalizeDate(filters.date);

      const matchesBaCode =
  filters.baCodes.length === 0 ||
  filters.baCodes.includes((contact.ba_code || "").trim());
          const matchesResourceType =
  filters.resourceType === "ALL" ||
  contact.resource_type === filters.resourceType;

      const matchesCallStatus =
        !filters.callStatus || contact.latest_call_status === filters.callStatus;

      const finalStatus = normalizeFinalStatus(contact.latest_verification_status);

      const matchesFinalStatus =
        !filters.finalStatus || finalStatus === filters.finalStatus;

      const isAssigned = Boolean(
        contact.assigned_to?.trim() || contact.assigned_to_name?.trim()
      );

      const matchesAssignmentStatus =
        filters.assignmentStatus === "ALL" ||
        (filters.assignmentStatus === "ASSIGNED" && isAssigned) ||
        (filters.assignmentStatus === "UNASSIGNED" && !isAssigned);

      return (
        matchesDate &&
        matchesBaCode &&
        matchesResourceType &&
        matchesCallStatus &&
        matchesFinalStatus &&
        matchesAssignmentStatus
      );
    });
  }, [contacts, filters]);

  const selectableFilteredContacts = filteredContacts.filter((contact) => !contact.allocation_locked);

  const allFilteredSelected =
    selectableFilteredContacts.length > 0 &&
    selectableFilteredContacts.every((contact) => selectedContactIds.includes(contact.id));

  const allCsrsSelected =
    csrUsers.length > 0 &&
    csrUsers.every((csr) => selectedCsrIds.includes(csr.id));

  function resetFilters() {
    setFilters(initialFilters);
  }

  function toggleContact(contactId: number) {
    const contact = contacts.find((item) => item.id === contactId);
    if (contact?.allocation_locked) return;
    setSelectedContactIds((prev) =>
      prev.includes(contactId)
        ? prev.filter((id) => id !== contactId)
        : [...prev, contactId]
    );
  }

  function toggleSelectAllFiltered() {
    if (allFilteredSelected) {
      setSelectedContactIds((prev) =>
        prev.filter((id) => !selectableFilteredContacts.some((contact) => contact.id === id))
      );
      return;
    }

    setSelectedContactIds((prev) => {
      const merged = new Set(prev);
      selectableFilteredContacts.forEach((contact) => merged.add(contact.id));
      return Array.from(merged);
    });
  }

  function toggleCsr(csrId: string) {
    setSelectedCsrIds((prev) =>
      prev.includes(csrId)
        ? prev.filter((id) => id !== csrId)
        : [...prev, csrId]
    );
  }

  function toggleSelectAllCsrs() {
    if (allCsrsSelected) {
      setSelectedCsrIds([]);
      return;
    }

    setSelectedCsrIds(csrUsers.map((csr) => csr.id));
  }

  const totalPages = Math.max(1, Math.ceil(totalContactsCount / PAGE_SIZE));
  const pageStart = totalContactsCount === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const pageEnd = totalContactsCount === 0 ? 0 : Math.min(currentPage * PAGE_SIZE, totalContactsCount);
  const visibleCount = filteredContacts.length;

  function allocationPayload(mode: "preview" | "allocate") {
    const effectiveBaCodes = intersectBaCodes(
      filters.baCodes,
      projectScopeFilter.baCodes,
      projectScopeFilter.active
    );
    const effectiveResourceType =
      selection.resourceTypeCode || (filters.resourceType !== "ALL" ? filters.resourceType : null);

    return {
      mode,
      selectionScope: allocationScope,
      strategy: allocationStrategy,
      contactIds: allocationScope === "selected" ? selectedContactIds : [],
      preparedContactIds:
        mode === "allocate" ? allocationPreview?.resolvedContactIds ?? [] : [],
      csrIds: selectedCsrIds,
      csrLimits,
      csrDailyCaps,
      allowReassign,
      allowWorkedReassign: false,
      filters: {
        date: filters.date || null,
        baCodes: filters.baCodes,
        effectiveBaCodes,
        projectScopeActive: projectScopeFilter.active,
        resourceType: effectiveResourceType,
        callStatus: filters.callStatus || null,
        finalStatus: filters.finalStatus || null,
        assignmentStatus: filters.assignmentStatus,
      },
      filterSnapshot: {
        date: filters.date || null,
        baCodes: filters.baCodes,
        phaseCode: selection.phaseCode || null,
        territoryCode: selection.territoryCode || null,
        resourceType: effectiveResourceType || "ALL",
        callStatus: filters.callStatus || null,
        finalStatus: filters.finalStatus || null,
        assignmentStatus: filters.assignmentStatus,
      },
    };
  }

  async function openAllocationConfirm() {
    setSuccessMessage("");
    setError("");
    setAllocationPreview(null);

    if (!filters.date) {
      setError("Select the data date you want to allocate.");
      return;
    }
    if (!projectScopeFilter.ready) {
      setError("Project filters are still loading. Please wait a moment and try again.");
      return;
    }
    if (projectScopeFilter.error) {
      setError(projectScopeFilter.error);
      return;
    }

    if (allocationScope === "selected" && selectedContactIds.length === 0) {
      setError("Please select at least one contact, or choose All filtered contacts.");
      return;
    }
    if (selectedCsrIds.length === 0) {
      setError("Please select at least one CSR.");
      return;
    }

    let progressId: number | null = null;
    let previewReady = false;
    try {
      setPreviewing(true);
      progressId = startProgress(
        "Reviewing allocation",
        "Resolving eligible contacts and current CSR workloads..."
      );
      updateProgress(progressId, 28, "Applying safety locks and allocation limits...");
      const response = await fetchWithTimeout("/api/admin/allocate-data", {
        method: "POST",
        headers: await getAuthHeaders(true),
        body: JSON.stringify(allocationPayload("preview")),
      }, LONG_REQUEST_TIMEOUT_MS);
      updateProgress(progressId, 82, "Building the proposed CSR distribution...");
      const data = (await response.json()) as AllocationResponse;
      if (!response.ok || !data.success) throw new Error(data.message || "Unable to build allocation preview.");
      setAllocationPreview(data);
      setShowAllocationConfirm(true);
      previewReady = true;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to build allocation preview.");
    } finally {
      setPreviewing(false);
      if (progressId !== null) {
        finishProgress(
          progressId,
          previewReady ? "Allocation review is ready." : "Allocation review stopped."
        );
      }
    }
  }

  async function handleAllocate() {
    setSuccessMessage("");
    setError("");

    let progressId: number | null = null;
    let allocationCompleted = false;
    try {
      setAllocating(true);
      progressId = startProgress(
        "Allocating contacts",
        `Assigning ${previewContacts.toLocaleString()} contact(s) safely...`
      );
      updateProgress(progressId, 24, "Rechecking ownership and protected CSR work...");
      const response = await fetchWithTimeout("/api/admin/allocate-data", {
        method: "POST",
        headers: await getAuthHeaders(true),
        body: JSON.stringify(allocationPayload("allocate")),
      }, LONG_REQUEST_TIMEOUT_MS);

      updateProgress(progressId, 76, "Saving assignments and allocation audit history...");
      const data = (await response.json()) as AllocationResponse;
      if (!response.ok || !data.success) throw new Error(data.message || "Allocation failed.");

      const summaryText = (data.distribution ?? [])
        .map((item) => `${item.csrName}: ${item.count}`)
        .join(", ");
      setSuccessMessage(summaryText ? `${data.message} ${summaryText}` : data.message || "Allocation completed successfully.");

      setSelectedContactIds([]);
      setAllocationPreview(null);
      setShowAllocationConfirm(false);
      setAllocationHistoryKey((value) => value + 1);
      updateProgress(progressId, 90, "Refreshing the contact pool and CSR list...");
      await Promise.all([loadContacts(false), loadCsrs()]);
      allocationCompleted = true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to allocate contacts";
      console.error("handleAllocate error:", err);
      setError(message);
    } finally {
      setAllocating(false);
      if (progressId !== null) {
        finishProgress(
          progressId,
          allocationCompleted ? "Allocation completed successfully." : "Allocation stopped."
        );
      }
    }
  }

  const selectedCsrRows = csrUsers.filter((csr) => selectedCsrIds.includes(csr.id));
  const previewContacts = allocationPreview?.totalContacts ?? (allocationScope === "selected" ? selectedContactIds.length : 0);


  return (
    <div className="bg-[#f5f8fd] px-1 pb-6 pt-1 lg:px-2">
      <div className="mx-auto max-w-[1500px]">
        <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-blue-100 bg-blue-50 px-3 py-1 text-[11px] font-extrabold tracking-[0.16em] text-blue-700">
              <Database className="h-3.5 w-3.5" /> DATA DISTRIBUTION
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-950 lg:text-[38px]">Allocate Contact Data</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500 lg:text-base">Build a clean contact pool, choose the right CSR team, review the split, and allocate safely.</p>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:min-w-[560px] sm:grid-cols-4">
            <MetricCard label="All filtered" value={totalContactsCount.toLocaleString()} />
            <MetricCard label="On this page" value={visibleCount.toLocaleString()} />
            <MetricCard label="Selected" value={selectedContactIds.length.toLocaleString()} active />
            <MetricCard label="CSRs" value={selectedCsrIds.length.toString()} />
          </div>
        </div>

        <ProjectFilterBar className="mb-4" />

        <div className="mb-4 grid grid-cols-1 overflow-hidden rounded-2xl border border-blue-100 bg-white shadow-sm md:grid-cols-3">
          {[
            ["01", "Build contact pool", "Filter by date, BA, resource and status"],
            ["02", "Choose CSRs", "Select the active CSR users for this batch"],
            ["03", "Review & allocate", "Confirm the expected split before assignment"],
          ].map(([n, title, text], index) => (
            <div key={n} className={`flex items-center gap-4 px-5 py-4 ${index < 2 ? "border-b md:border-b-0 md:border-r" : ""}`}>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#111a3d] to-[#1658ec] text-sm font-extrabold text-white shadow-sm">{n}</div>
              <div><div className="text-sm font-extrabold text-slate-900">{title}</div><div className="mt-0.5 text-xs text-slate-500">{text}</div></div>
            </div>
          ))}
        </div>

        {error ? <Notice tone="red" icon={<AlertTriangle className="h-5 w-5" />}>{error}</Notice> : null}
        {successMessage ? <Notice tone="green" icon={<CheckCircle2 className="h-5 w-5" />}>{successMessage}</Notice> : null}

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_390px]">
          <div className="space-y-5">
            <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-[0_10px_35px_rgba(15,23,42,0.06)]">
              <div className="mb-4 flex items-center justify-between gap-3">
                <div><div className="flex items-center gap-2 text-lg font-extrabold text-slate-900"><SlidersHorizontal className="h-5 w-5 text-blue-600" /> Contact Pool</div><p className="mt-1 text-sm text-slate-500">Historical assigned and worked contacts remain visible. Worked contacts are locked and cannot be allocated or reallocated.</p></div>
                <button type="button" onClick={resetFilters} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"><RotateCcw className="h-3.5 w-3.5" /> Reset</button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                <FilterField label="Date"><input type="date" value={filters.date} onChange={(e) => setFilters((prev) => ({ ...prev, date: e.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm outline-none focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100" /></FilterField>
                <FilterField label="BA Code"><MultiSelectBA options={baCodeOptions} selected={filters.baCodes} onChange={(next) => setFilters((prev) => ({ ...prev, baCodes: next }))} /></FilterField>
                <FilterField label="Resource"><select value={filters.resourceType} onChange={(e) => setFilters((prev) => ({ ...prev, resourceType: e.target.value as "ALL" | "TMR" | "BA" | "DE", baCodes: [] }))} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm outline-none focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"><option value="ALL">All Resources</option><option value="TMR">TMR</option><option value="BA">BA</option><option value="DE">DE</option></select></FilterField>
                <FilterField label="Call Status"><select value={filters.callStatus} onChange={(e) => setFilters((prev) => ({ ...prev, callStatus: e.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm outline-none focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"><option value="">All</option><option value="Called">Called</option><option value="Not Called">Not Called</option></select></FilterField>
                <FilterField label="Final Status"><select value={filters.finalStatus} onChange={(e) => setFilters((prev) => ({ ...prev, finalStatus: e.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm outline-none focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"><option value="">All</option><option value="Verified">Verified</option><option value="Not Verified">Not Verified</option><option value="Pending">Pending</option></select></FilterField>
                <FilterField label="Assignment"><select value={filters.assignmentStatus} onChange={(e) => setFilters((prev) => ({ ...prev, assignmentStatus: e.target.value as "ALL" | "ASSIGNED" | "UNASSIGNED" }))} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold outline-none focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"><option value="UNASSIGNED">Not Assigned</option><option value="ASSIGNED">Assigned</option><option value="ALL">All records</option></select></FilterField>
              </div>
              <p className="mt-3 text-xs font-medium text-slate-500">
                {filters.date
                  ? <>Showing only records dated <span className="font-extrabold text-slate-700">{formatDate(filters.date)}</span>. To view another upload date, change the Date field.</>
                  : "Select one uploaded data date to build the allocation pool."}
              </p>
            </section>

            <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-[0_10px_35px_rgba(15,23,42,0.06)]">
              <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 md:flex-row md:items-center md:justify-between">
                <div>
                  <h2 className="text-lg font-extrabold text-slate-900">Contacts ready for allocation</h2>
                  <p className="mt-1 text-sm text-slate-500">
                    {totalContactsCount > 0
                      ? <>Showing <span className="font-bold text-slate-700">{pageStart.toLocaleString()}–{pageEnd.toLocaleString()}</span> of <span className="font-bold text-slate-700">{totalContactsCount.toLocaleString()}</span> filtered contact(s). This page contains {visibleCount.toLocaleString()} row(s).</>
                      : "No contacts match the current filtered pool."}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700">{totalContactsCount.toLocaleString()} all filtered</span>
                  <span className="rounded-full bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700">{selectedContactIds.length.toLocaleString()} selected</span>
                  <button type="button" onClick={toggleSelectAllFiltered} className="rounded-xl border border-blue-200 bg-white px-3 py-2 text-xs font-extrabold text-blue-700 hover:bg-blue-50">{allFilteredSelected ? "Clear page selection" : "Select visible filtered"}</button>
                </div>
              </div>
              {loading ? <div className="p-10 text-center text-sm font-medium text-slate-500">Loading contacts…</div> : (
                <div className="relative max-h-[62vh] overflow-auto overscroll-contain"><table className="min-w-full border-collapse text-sm"><thead className="sticky top-0 z-10 bg-slate-50 text-[11px] uppercase tracking-[0.08em] text-slate-500 shadow-[0_1px_0_rgba(226,232,240,1)]"><tr><th className="border-b px-5 py-3 text-left"><input type="checkbox" checked={allFilteredSelected} onChange={toggleSelectAllFiltered} /></th><th className="border-b px-4 py-3 text-left font-extrabold">Date</th><th className="border-b px-4 py-3 text-left font-extrabold">BA Code</th><th className="border-b px-4 py-3 text-left font-extrabold">Customer</th><th className="border-b px-4 py-3 text-left font-extrabold">Contact</th><th className="border-b px-4 py-3 text-left font-extrabold">Lifecycle</th><th className="border-b px-4 py-3 text-left font-extrabold">Latest Result</th><th className="border-b px-4 py-3 text-left font-extrabold">Final</th><th className="border-b px-4 py-3 text-left font-extrabold">Attempts</th><th className="border-b px-4 py-3 text-left font-extrabold">Last Worked</th><th className="border-b px-4 py-3 text-left font-extrabold">Assigned To</th></tr></thead><tbody>
                  {filteredContacts.length === 0 ? <tr><td colSpan={11} className="px-5 py-14 text-center text-slate-500">No contacts match the current filters.</td></tr> : filteredContacts.map((contact) => { const finalStatus = normalizeFinalStatus(contact.latest_verification_status); return (
                    <tr key={contact.id} className={`transition hover:bg-blue-50/40 ${selectedContactIds.includes(contact.id) ? "bg-blue-50/60" : ""}`}><td className="border-b border-slate-100 px-5 py-3"><input type="checkbox" disabled={contact.allocation_locked} title={contact.allocation_locked ? "Worked contact — allocation locked" : "Select contact"} checked={selectedContactIds.includes(contact.id)} onChange={() => toggleContact(contact.id)} className={contact.allocation_locked ? "cursor-not-allowed opacity-35" : ""} /></td><td className="border-b border-slate-100 px-4 py-3 text-slate-600">{formatDate(contact.record_date)}</td><td className="border-b border-slate-100 px-4 py-3 font-bold text-slate-800">{contact.ba_code || "-"}</td><td className="border-b border-slate-100 px-4 py-3 text-slate-700">{contact.customer_name || "-"}</td><td className="border-b border-slate-100 px-4 py-3 text-slate-600">{contact.contact_number || "-"}</td><td className="border-b border-slate-100 px-4 py-3"><div className="flex flex-col gap-1"><span title={contact.lifecycle_reason || undefined} className={`inline-flex w-fit rounded-full px-2.5 py-1 text-[11px] font-extrabold ${contact.lifecycle_state === "VERIFIED_CLOSED" ? "bg-emerald-100 text-emerald-700" : contact.lifecycle_state === "NOT_VERIFIED_CLOSED" ? "bg-rose-100 text-rose-700" : contact.lifecycle_state === "INVALID_CLOSED" ? "bg-slate-200 text-slate-700" : contact.lifecycle_state === "INTEGRITY_INCOMPLETE" ? "bg-amber-100 text-amber-800" : contact.lifecycle_state === "RETRYABLE" ? "bg-blue-100 text-blue-700" : "bg-slate-100 text-slate-700"}`}>{contact.lifecycle_label || "Open"}</span><span className={`text-[10px] font-bold ${contact.further_csr_action_allowed === false ? "text-rose-600" : "text-emerald-600"}`}>{contact.further_csr_action_allowed === false ? "CSR closed" : "CSR callable"}</span></div></td><td className="border-b border-slate-100 px-4 py-3"><div className="font-semibold text-slate-700">{contact.latest_dialing_result || "Not attempted"}</div><div className="mt-0.5 text-[10px] text-slate-400">{contact.latest_call_status || "Not Called"}</div></td><td className="border-b border-slate-100 px-4 py-3"><StatusPill tone={finalStatus === "Verified" ? "green" : finalStatus === "Not Verified" ? "red" : "gray"}>{finalStatus}</StatusPill></td><td className="border-b border-slate-100 px-4 py-3"><span className="inline-flex min-w-7 justify-center rounded-full bg-slate-100 px-2 py-1 text-xs font-extrabold text-slate-700">{contact.call_attempts}</span></td><td className="border-b border-slate-100 px-4 py-3"><div className="text-xs font-semibold text-slate-700">{contact.latest_called_by_name || "-"}</div><div className="mt-0.5 whitespace-nowrap text-[10px] text-slate-400">{contact.latest_call_at ? new Date(contact.latest_call_at).toLocaleString() : "Never"}</div></td><td className="border-b border-slate-100 px-4 py-3 text-slate-600"><div>{contact.assigned_to_name || <span className="font-semibold text-blue-600">Unassigned</span>}{contact.allocation_locked ? <div title={contact.allocation_lock_reason || undefined} className="mt-1 inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-slate-500">Worked · Locked</div> : null}</div></td></tr>
                  ); })}
                </tbody></table></div>
              )}
              <div className="flex flex-col gap-3 border-t border-slate-100 bg-slate-50/70 px-5 py-4 text-sm sm:flex-row sm:items-center sm:justify-between">
                <button type="button" disabled={currentPage <= 1 || loading} onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))} className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 font-bold text-slate-700 disabled:opacity-40"><ChevronLeft className="h-4 w-4" /> Previous</button>
                <div className="text-center">
                  <div className="font-extrabold text-slate-700">Page {currentPage} of {totalPages}</div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-500">{visibleCount.toLocaleString()} / {totalContactsCount.toLocaleString()} filtered contacts on this page · rows {pageStart.toLocaleString()}–{pageEnd.toLocaleString()}</div>
                </div>
                <button type="button" disabled={currentPage >= totalPages || loading} onClick={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))} className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 font-bold text-slate-700 disabled:opacity-40">Next <ChevronRight className="h-4 w-4" /></button>
              </div>
            </section>
          </div>

          <aside className="space-y-5 xl:sticky xl:top-6 xl:self-start">
            <section className="overflow-hidden rounded-3xl bg-gradient-to-br from-[#111a3d] via-[#142a68] to-[#1556e8] p-5 text-white shadow-[0_18px_50px_rgba(30,64,175,0.24)]">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/15"><Users className="h-5 w-5" /></div>
                  <h2 className="text-xl font-extrabold">Choose CSRs</h2>
                  <p className="mt-1 text-sm leading-5 text-blue-100">Pending workload is shown so new work is balanced against what each CSR still needs to finish.</p>
                </div>
                <button type="button" onClick={toggleSelectAllCsrs} disabled={csrUsers.length === 0} className="rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/15 disabled:opacity-40">{allCsrsSelected ? "Clear" : "Select All"}</button>
              </div>
              <div className="mt-5 max-h-[390px] space-y-2 overflow-y-auto pr-1">
                {csrUsers.length === 0 ? (
                  <div className="rounded-2xl border border-white/10 bg-white/10 p-4 text-sm text-blue-100"><div className="font-extrabold text-white">No active CSR profiles found</div><div className="mt-1">Create or activate CSR users in User Management before allocating data.</div></div>
                ) : csrUsers.map((csr) => {
                  const selected = selectedCsrIds.includes(csr.id);
                  return (
                    <div key={csr.id} className={`rounded-2xl border px-3 py-3 transition ${selected ? "border-white/35 bg-white/15" : "border-white/10 bg-white/5 hover:bg-white/10"}`}>
                      <label className="flex cursor-pointer items-center gap-3">
                        <input type="checkbox" checked={selected} onChange={() => toggleCsr(csr.id)} className="h-4 w-4" />
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-xs font-extrabold">{csr.full_name.slice(0, 2).toUpperCase()}</div>
                        <div className="min-w-0 flex-1"><div className="truncate text-sm font-extrabold">{csr.full_name}</div><div className="text-xs text-blue-200">{csr.workloadDeferred ? "Workload calculated during preview" : `${csr.currentLoad.toLocaleString()} pending · ${csr.unworked.toLocaleString()} unworked · ${csr.todayAssigned.toLocaleString()} today`}</div></div>
                      </label>
                      {selected ? (
                        <div className="mt-3 grid grid-cols-2 gap-2 border-t border-white/10 pt-3">
                          <label>
                            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-blue-200">Batch limit</span>
                            <input type="number" min="0" placeholder="No limit" value={csrLimits[csr.id] ?? ""} onChange={(e) => setCsrLimits((prev) => ({ ...prev, [csr.id]: e.target.value }))} className="h-8 w-full rounded-lg border border-white/20 bg-white/10 px-2 text-right text-xs font-bold text-white outline-none placeholder:text-blue-200/70 focus:border-white/40" />
                          </label>
                          <label>
                            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-blue-200">Daily cap</span>
                            <input type="number" min="0" placeholder="No cap" value={csrDailyCaps[csr.id] ?? ""} onChange={(e) => setCsrDailyCaps((prev) => ({ ...prev, [csr.id]: e.target.value }))} className="h-8 w-full rounded-lg border border-white/20 bg-white/10 px-2 text-right text-xs font-bold text-white outline-none placeholder:text-blue-200/70 focus:border-white/40" />
                          </label>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-[0_10px_35px_rgba(15,23,42,0.06)]">
              <div className="flex items-center gap-3"><div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><ShieldCheck className="h-5 w-5" /></div><div><h3 className="font-extrabold text-slate-900">Allocation Engine v2.1</h3><p className="text-xs text-slate-500">Balance against pending work with daily safety controls.</p></div></div>

              <div className="mt-4">
                <div className="mb-2 text-[11px] font-extrabold uppercase tracking-[0.08em] text-slate-500">Allocation scope</div>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => setAllocationScope("selected")} className={`rounded-2xl border p-3 text-left transition ${allocationScope === "selected" ? "border-blue-300 bg-blue-50 ring-2 ring-blue-100" : "border-slate-200 bg-slate-50"}`}><div className="text-sm font-extrabold text-slate-900">Selected</div><div className="mt-1 text-xs text-slate-500">{selectedContactIds.length.toLocaleString()} checked rows</div></button>
                  <button type="button" onClick={() => setAllocationScope("allFiltered")} className={`rounded-2xl border p-3 text-left transition ${allocationScope === "allFiltered" ? "border-blue-300 bg-blue-50 ring-2 ring-blue-100" : "border-slate-200 bg-slate-50"}`}><div className="text-sm font-extrabold text-slate-900">All filtered</div><div className="mt-1 text-xs text-slate-500">{totalContactsCount.toLocaleString()} matching contacts across every page</div></button>
                </div>
              </div>

              <div className="mt-4">
                <div className="mb-2 text-[11px] font-extrabold uppercase tracking-[0.08em] text-slate-500">Distribution strategy</div>
                <div className="space-y-2">
                  <button type="button" onClick={() => setAllocationStrategy("workload")} className={`w-full rounded-2xl border p-3 text-left transition ${allocationStrategy === "workload" ? "border-blue-300 bg-blue-50 ring-2 ring-blue-100" : "border-slate-200 bg-slate-50"}`}><div className="flex items-center justify-between"><span className="text-sm font-extrabold text-slate-900">Smart workload balance</span><span className="rounded-full bg-blue-600 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-white">Recommended</span></div><div className="mt-1 text-xs leading-5 text-slate-500">Balances against pending workload: unworked contacts plus worked contacts that are not finalized yet.</div></button>
                  <button type="button" onClick={() => setAllocationStrategy("equal")} className={`w-full rounded-2xl border p-3 text-left transition ${allocationStrategy === "equal" ? "border-blue-300 bg-blue-50 ring-2 ring-blue-100" : "border-slate-200 bg-slate-50"}`}><div className="text-sm font-extrabold text-slate-900">Equal split</div><div className="mt-1 text-xs text-slate-500">Splits this batch as evenly as possible.</div></button>
                </div>
              </div>

              <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3"><input type="checkbox" checked={allowReassign} onChange={(e) => { setAllowReassign(e.target.checked); if (!e.target.checked) setAllowWorkedReassign(false); }} className="mt-0.5 h-4 w-4" /><div><div className="text-sm font-extrabold text-slate-800">Allow reallocation</div><div className="mt-0.5 text-xs leading-5 text-slate-500">Enable only when intentionally moving already-assigned contacts.</div></div></label>
              

              <div className="mt-4 grid grid-cols-2 gap-3"><div className="rounded-2xl bg-slate-50 p-3"><div className="text-xs font-semibold text-slate-400">Scope</div><div className="mt-1 text-sm font-extrabold text-slate-900">{allocationScope === "allFiltered" ? `${totalContactsCount.toLocaleString()} all filtered` : `${selectedContactIds.length.toLocaleString()} selected`}</div></div><div className="rounded-2xl bg-slate-50 p-3"><div className="text-xs font-semibold text-slate-400">CSRs</div><div className="mt-1 text-xl font-extrabold text-slate-900">{selectedCsrIds.length}</div></div></div>
              <button type="button" onClick={openAllocationConfirm} disabled={allocating || previewing || selectedCsrIds.length === 0 || (allocationScope === "selected" && selectedContactIds.length === 0)} className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#111a3d] to-[#1556e8] px-4 py-3.5 text-sm font-extrabold text-white shadow-lg shadow-blue-200/50 disabled:opacity-45"><UserRoundCheck className="h-4 w-4" /> {previewing ? "Building Preview…" : "Review Allocation"}</button>
            </section>
          </aside>
        </div>

        <AllocationHistoryPanel
          refreshKey={allocationHistoryKey}
          onChanged={async () => { await Promise.all([loadContacts(false), loadCsrs()]); }}
          onMessage={(message) => {
            setError("");
            setSuccessMessage(message);
            setAllocationHistoryKey((value) => value + 1);
          }}
          onError={(message) => {
            setSuccessMessage("");
            setError(message);
          }}
        />
      </div>

      {progressPopup ? <ProgressPopup progress={progressPopup} /> : null}

      {showAllocationConfirm && allocationPreview ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-slate-950/55 p-3 backdrop-blur-sm sm:p-6">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="allocation-preview-title"
            className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-white/30 bg-white shadow-2xl sm:max-h-[calc(100dvh-3rem)]"
          >
            <div className="shrink-0 bg-gradient-to-r from-[#111a3d] to-[#1556e8] px-5 py-4 text-white sm:px-6 sm:py-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs font-extrabold uppercase tracking-[0.14em] text-blue-200">Allocation Preview</div>
                  <h3 id="allocation-preview-title" className="mt-1 text-2xl font-extrabold">Confirm contact distribution</h3>
                  <p className="mt-1 text-sm text-blue-100">This preview is calculated by the server before any assignment is changed.</p>
                </div>
                <button type="button" onClick={() => setShowAllocationConfirm(false)} className="rounded-xl bg-white/10 p-2 hover:bg-white/15"><X className="h-5 w-5" /></button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-scroll overscroll-contain p-4 [scrollbar-gutter:stable] sm:p-6">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <SummaryBox label="Contacts" value={previewContacts.toLocaleString()} />
                <SummaryBox label="CSRs" value={selectedCsrIds.length.toString()} />
                <SummaryBox label="Scope" value={allocationScope === "allFiltered" ? "All filtered" : "Selected"} />
                <SummaryBox label="Strategy" value={allocationStrategy === "workload" ? "Smart balance" : "Equal split"} />
              </div>

              <div className="mt-5 overflow-hidden rounded-2xl border border-slate-200">
                <div className="grid grid-cols-[1.4fr_auto_auto_auto_auto] gap-3 border-b border-slate-100 bg-slate-50 px-4 py-3 text-[11px] font-extrabold uppercase tracking-wide text-slate-500">
                  <span>CSR / workload</span><span>Pending</span><span>Today</span><span>New</span><span>Projected</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {(allocationPreview.distribution ?? []).map((item) => (
                    <div key={item.csrId} className="grid grid-cols-[1.4fr_auto_auto_auto_auto] items-center gap-3 px-4 py-3 text-sm">
                      <div>
                        <div className="font-extrabold text-slate-800">{item.csrName}</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">{item.unworked.toLocaleString()} unworked · {item.openWorked.toLocaleString()} open worked · {item.totalAssigned.toLocaleString()} assigned on selected date</div>
                        {(item.limit !== null || item.dailyCap !== null) ? <div className="mt-0.5 text-[11px] font-semibold text-blue-500">{item.limit !== null ? `Batch ${item.limit}` : ""}{item.limit !== null && item.dailyCap !== null ? " · " : ""}{item.dailyCap !== null ? `Daily ${item.dailyCap}` : ""}</div> : null}
                      </div>
                      <span className="min-w-[54px] text-right font-bold text-slate-500">{item.currentLoad.toLocaleString()}</span>
                      <span className="min-w-[48px] text-right font-bold text-slate-500">{item.todayAssigned.toLocaleString()}</span>
                      <span className="min-w-[54px] rounded-full bg-blue-50 px-2.5 py-1 text-center font-extrabold text-blue-700">+{item.count.toLocaleString()}</span>
                      <span className="min-w-[66px] text-right font-extrabold text-slate-900">{item.projectedLoad.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>

              {allocationScope === "allFiltered" ? <div className="mt-4 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-800"><div className="font-extrabold">All filtered contacts</div><div className="mt-1 text-xs leading-5">The server resolved this count across every matching page, not only the contacts currently visible in the table.</div></div> : null}
              {allowReassign ? <div className="mt-4 flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800"><AlertTriangle className="h-5 w-5 shrink-0" /><div><div className="font-extrabold">Reallocation is enabled</div><div className="mt-0.5 text-xs leading-5">Existing CSR ownership may be replaced. Worked contacts are permanently locked. Previously reallocated untouched contacts remain protected by default. Safe Undo keeps the previous assignment state.</div></div></div> : null}

            </div>
            <div className="flex shrink-0 flex-col-reverse gap-3 border-t border-slate-200 bg-white px-4 py-4 sm:flex-row sm:justify-end sm:px-6">
              <button type="button" onClick={() => setShowAllocationConfirm(false)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
              <button type="button" onClick={handleAllocate} disabled={allocating} className="rounded-xl bg-gradient-to-r from-[#111a3d] to-[#1556e8] px-5 py-2.5 text-sm font-extrabold text-white disabled:opacity-50">{allocating ? "Allocating…" : `Confirm & Allocate ${previewContacts.toLocaleString()}`}</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ProgressPopup({ progress }: { progress: ProgressPopupState }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm">
      <div
        role="status"
        aria-live="polite"
        className="w-full max-w-md overflow-hidden rounded-3xl border border-white/30 bg-white shadow-2xl"
      >
        <div className="bg-gradient-to-r from-[#111a3d] to-[#1556e8] px-6 py-5 text-white">
          <div className="flex items-center gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/20">
              <LoaderCircle className="h-7 w-7 animate-spin" />
            </div>
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-blue-200">
                Please wait
              </div>
              <h3 className="mt-1 text-xl font-extrabold">{progress.title}</h3>
            </div>
          </div>
        </div>
        <div className="p-6">
          <div className="flex items-center justify-between gap-4 text-sm">
            <span className="font-semibold leading-5 text-slate-600">{progress.detail}</span>
            <span className="shrink-0 font-extrabold tabular-nums text-blue-700">
              {Math.round(progress.percent)}%
            </span>
          </div>
          <div className="mt-4 h-3 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-blue-700 transition-[width] duration-300 ease-out"
              style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
            />
          </div>
          <p className="mt-4 text-xs leading-5 text-slate-400">
            Keep this page open while the secure server process completes.
          </p>
        </div>
      </div>
    </div>
  );
}

function MetricCard({ label, value, active = false }: { label: string; value: string; active?: boolean }) {
  return <div className={`portal-metric-card portal-metric-card--compact px-4 py-3 ${active ? "portal-metric-card--active" : ""}`}><div className={`text-xs font-semibold uppercase tracking-wide ${active ? "text-blue-600" : "text-slate-400"}`}>{label}</div><div className={`mt-1 text-2xl font-extrabold ${active ? "text-blue-700" : "text-slate-900"}`}>{value}</div></div>;
}

function Notice({ tone, icon, children }: { tone: "red" | "green"; icon: React.ReactNode; children: React.ReactNode }) {
  const classes = tone === "red" ? "border-red-200 bg-red-50 text-red-700" : "border-emerald-200 bg-emerald-50 text-emerald-700";
  return <div className={`mb-5 flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm ${classes}`}>{icon}<span>{children}</span></div>;
}

function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><label className="mb-1.5 block text-[11px] font-extrabold uppercase tracking-[0.08em] text-slate-500">{label}</label>{children}</div>;
}

function StatusPill({ tone, children }: { tone: "green" | "red" | "gray"; children: React.ReactNode }) {
  const classes = tone === "green" ? "bg-emerald-50 text-emerald-700" : tone === "red" ? "bg-red-50 text-red-700" : "bg-slate-100 text-slate-600";
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-extrabold ${classes}`}>{children}</span>;
}

function SummaryBox({ label, value }: { label: string; value: string }) {
  return <div className="portal-metric-card portal-metric-card--compact p-4"><div className="text-xs font-semibold text-slate-400">{label}</div><div className="mt-1 text-lg font-extrabold text-slate-900">{value}</div></div>;
}


type MultiSelectBAProps = {
  options: string[];
  selected: string[];
  onChange: (value: string[]) => void;
};

function MultiSelectBA({ options, selected, onChange }: MultiSelectBAProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (!wrapperRef.current) return;
      if (!wrapperRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const filteredOptions = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return options;
    return options.filter((option) => option.toLowerCase().includes(query));
  }, [options, search]);

  const allSelected = options.length > 0 && selected.length === options.length;

  const buttonLabel = useMemo(() => {
    if (selected.length === 0) return "All BAs";
    if (allSelected) return "All BAs selected";
    if (selected.length === 1) return selected[0];
    return `${selected.length} BA Codes selected`;
  }, [selected, allSelected]);

  function toggleOption(option: string) {
    if (selected.includes(option)) {
      onChange(selected.filter((item) => item !== option));
    } else {
      onChange([...selected, option]);
    }
  }

  function toggleAll() {
    if (allSelected) {
      onChange([]);
    } else {
      onChange(options);
    }
  }

  function clearOne(option: string) {
    onChange(selected.filter((item) => item !== option));
  }

  return (
    <div className="relative" ref={wrapperRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-[42px] w-full items-center justify-between rounded-md border px-3 text-left text-sm"
      >
        <span className="truncate text-gray-700">{buttonLabel}</span>
        <div className="ml-3 flex items-center gap-2">
          {selected.length > 0 ? (
            <span className="text-xs text-gray-500">{selected.length}</span>
          ) : null}
          <ChevronDown className="h-4 w-4 text-gray-500" />
        </div>
      </button>

      {open ? (
        <div className="absolute z-20 mt-2 w-full rounded-xl border bg-white p-2 shadow-lg">
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search BA code..."
              className="w-full rounded-lg border py-2 pl-9 pr-3 text-sm outline-none"
            />
          </div>

          <label className="mb-2 flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium hover:bg-gray-50">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              className="h-4 w-4 rounded border-gray-300"
            />
            <span>Select All BAs</span>
          </label>

          {selected.length > 0 ? (
            <div className="mb-2 max-h-20 overflow-y-auto rounded-lg border bg-gray-50 p-2">
              <div className="flex flex-wrap gap-2">
                {selected.map((item) => (
                  <span
                    key={item}
                    className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-1 text-xs text-gray-700"
                  >
                    {item}
                    <button
                      type="button"
                      onClick={() => clearOne(item)}
                      className="text-gray-500 hover:text-gray-700"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          <div className="max-h-56 overflow-y-auto">
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-2 text-sm text-gray-500">
                No BA code found
              </div>
            ) : (
              filteredOptions.map((option) => {
                const checked = selected.includes(option);

                return (
                  <label
                    key={option}
                    className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-gray-50"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleOption(option)}
                      className="h-4 w-4 rounded border-gray-300"
                    />
                    <span>{option}</span>
                  </label>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
function normalizeDate(value?: string | null) {
  if (!value) return "";
  return value.slice(0, 10);
}

function formatDate(value?: string | null) {
  if (!value) return "-";

  const onlyDate = value.slice(0, 10);
  const date = new Date(onlyDate);

  if (Number.isNaN(date.getTime())) return onlyDate;

  return date.toLocaleDateString();
}

function normalizeFinalStatus(value?: string | null) {
  if (!value) return "Pending";

  const normalized = value.trim().toLowerCase();

  if (normalized === "verified") return "Verified";
  if (normalized === "not verified") return "Not Verified";

  return value;
}
