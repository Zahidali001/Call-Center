"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BadgeCheck,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Eye,
  PhoneCall,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase/client";
import { ProjectFilterBar } from "../components/ProjectFilterBar";
import { PublicationStatusNotice } from "../components/PublicationStatusNotice";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";
import { useProjectScopeBaCodes, intersectBaCodes } from "../components/useProjectScopeBaCodes";
import { useProjectContext } from "../components/ProjectContext";

type ProfileRow = {
  id: string;
  role: string | null;
  full_name: string | null;
  email: string | null;
};

type CSRPerformanceRow = {
  csrId: string;
  csrName: string;
  csrEmail: string;
  uniqueContactsCalled: number;
  callAttempts: number;
  verified: number;
  notVerified: number;
  pending: number;
  verificationRate: number;
  avgAttemptsPerContact: number;
  lastActivity: string | null;
};

type FilterState = {
  dateFrom: string;
  dateTo: string;
  csrIds: string[];
  baCodes: string[];
};

type SummaryStats = {
  activeCsrs: number;
  uniqueContactsCalled: number;
  totalCallAttempts: number;
  verifiedContacts: number;
  notVerifiedContacts: number;
  pendingContacts: number;
  verificationRate: number;
  avgAttemptsPerContact: number;
};

async function fetchPaged<T>(
  fetcher: (from: number, to: number) => Promise<{ data: T[] | null; error: any }>
) {
  const PAGE_SIZE = 1000;
  let from = 0;
  const allData: T[] = [];

  while (true) {
    const to = from + PAGE_SIZE - 1;
    const result = await fetcher(from, to);

    if (result.error) throw result.error;

    const rows = result.data ?? [];
    allData.push(...rows);

    if (rows.length < PAGE_SIZE) break;

    from += PAGE_SIZE;
  }

  return allData;
}

export default function CSRPerformancePage() {
  const router = useRouter();
  const { selection } = useProjectContext();

  const [filters, setFilters] = useState<FilterState>({
    dateFrom: "",
    dateTo: "",
    csrIds: [],
    baCodes: [],
  });
  const [dateToConfirmed, setDateToConfirmed] = useState(false);

  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<CSRPerformanceRow[]>([]);
  const [allCSRProfiles, setAllCSRProfiles] = useState<ProfileRow[]>([]);
  const [allBaOptions, setAllBaOptions] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState("");
  const hasLoadedRef = useRef(false);
  const latestRequestIdRef = useRef(0);
  const projectScopeFilter = useProjectScopeBaCodes({ dateFrom: dateToConfirmed ? (filters.dateFrom || null) : null, dateTo: dateToConfirmed ? (filters.dateTo || null) : null });

  async function loadFilterOptions(dateFrom: string, dateTo: string) {
    try {
      const profilesResult = await supabase
        .from("profiles")
        .select("id, role, full_name, email")
        .eq("role", "csr")
        .order("full_name", { ascending: true });

      if (profilesResult.error) throw profilesResult.error;

      const baRows = await fetchPaged<{ ba_code: string | null }>(
        async (from, to) => {
          const { data, error } = await supabase
            .from("contacts_master")
            .select("ba_code")
            .not("ba_code", "is", null)
            .gte("record_date", dateFrom)
            .lte("record_date", dateTo)
            .order("id", { ascending: true })
            .range(from, to);
          return { data, error };
        }
      );

      setAllCSRProfiles((profilesResult.data as ProfileRow[]) ?? []);

      const baOptions = Array.from(
        new Set(
          baRows
            .map((item) => item.ba_code?.trim())
            .filter(Boolean)
        )
      ).sort() as string[];

      setAllBaOptions(baOptions);
    } catch (error) {
      console.error("Failed to load CSR performance filter options:", error);
      setAllCSRProfiles([]);
      setAllBaOptions([]);
    }
  }

  async function loadCSRPerformanceData() {
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      setRows([]);
      setLoading(false);
      return;
    }
    if (!projectScopeFilter.ready) return;
    const requestId = latestRequestIdRef.current + 1;
    latestRequestIdRef.current = requestId;
    try {
      setLoading(true);
      setErrorMessage("");

      const effectiveBaCodes = intersectBaCodes(
        filters.baCodes.map((code) => code.trim().toUpperCase()),
        projectScopeFilter.baCodes.map((code) => code.trim().toUpperCase()),
        projectScopeFilter.active
      );
      if (projectScopeFilter.active && effectiveBaCodes.length === 0) {
        setRows([]);
        return;
      }

      const phaseCode = String(selection.phaseCode ?? "").trim().toUpperCase();
      const territoryCode = String(selection.territoryCode ?? "").trim().toUpperCase();
      const selectedProjectResource = selection.resourceTypeCode || "ALL";
      const reportScope =
        ((["X", "PX"].includes(phaseCode) && territoryCode === "RWP") || selectedProjectResource === "BEAT")
          ? "beat"
          : "regular";

      const { data, error } = await supabase.rpc("get_admin_csr_performance_v1", {
        p_date_from: filters.dateFrom,
        p_date_to: filters.dateTo,
        p_report_scope: reportScope,
        p_ba_codes: effectiveBaCodes.length > 0 ? effectiveBaCodes : null,
        p_csr_ids: filters.csrIds.length > 0 ? filters.csrIds : null,
      });

      if (error) throw error;
      if (requestId !== latestRequestIdRef.current) return;

      const nextRows: CSRPerformanceRow[] = ((data ?? []) as any[]).map((item) => {
        const uniqueContactsCalled = Number(item.unique_contacts_called || 0);
        const callAttempts = Number(item.call_attempts || 0);
        const verified = Number(item.verified || 0);
        return {
          csrId: String(item.csr_id),
          csrName: item.csr_name || "CSR User",
          csrEmail: item.csr_email || "-",
          uniqueContactsCalled,
          callAttempts,
          verified,
          notVerified: Number(item.not_verified || 0),
          pending: Number(item.pending || 0),
          verificationRate: uniqueContactsCalled > 0
            ? Number(((verified / uniqueContactsCalled) * 100).toFixed(1))
            : 0,
          avgAttemptsPerContact: uniqueContactsCalled > 0
            ? Number((callAttempts / uniqueContactsCalled).toFixed(2))
            : 0,
          lastActivity: item.last_activity || null,
        };
      });
      setRows(nextRows);
    } catch (error: any) {
      if (requestId !== latestRequestIdRef.current) return;
      console.error("CSR performance fetch failed:", error);
      setErrorMessage(error?.message || "Failed to load CSR performance data.");
      setRows([]);
    } finally {
      if (requestId === latestRequestIdRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (hasLoadedRef.current) return;
    hasLoadedRef.current = true;
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!dateToConfirmed || !filters.dateFrom || !filters.dateTo) {
      setAllCSRProfiles([]);
      setAllBaOptions([]);
      return;
    }
    void loadFilterOptions(filters.dateFrom, filters.dateTo);
  }, [dateToConfirmed, filters.dateFrom, filters.dateTo]);

  useEffect(() => {
    if (!hasLoadedRef.current) return;
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      latestRequestIdRef.current += 1;
      setRows([]);
      setLoading(false);
      return;
    }
    if (!projectScopeFilter.ready) {
      latestRequestIdRef.current += 1;
      setLoading(true);
      return;
    }
    if (projectScopeFilter.error) {
      latestRequestIdRef.current += 1;
      setRows([]);
      setErrorMessage(projectScopeFilter.error);
      setLoading(false);
      return;
    }
    void loadCSRPerformanceData();
  }, [
    filters,
    dateToConfirmed,
    selection.phaseCode,
    selection.territoryCode,
    selection.resourceTypeCode,
    projectScopeFilter.active,
    projectScopeFilter.ready,
    projectScopeFilter.baCodes,
    projectScopeFilter.error,
  ]);

  const filteredBaOptions = useMemo(() => {
    if (!projectScopeFilter.active) return allBaOptions;
    const scopedCodes = new Set(
      projectScopeFilter.baCodes.map((code) => code.toUpperCase())
    );
    return allBaOptions.filter((code) => scopedCodes.has(code.toUpperCase()));
  }, [allBaOptions, projectScopeFilter.active, projectScopeFilter.baCodes]);

  const stats = useMemo<SummaryStats>(() => {
    const activeCsrs = rows.length;
    const uniqueContactsCalled = rows.reduce(
      (sum, row) => sum + row.uniqueContactsCalled,
      0
    );
    const totalCallAttempts = rows.reduce((sum, row) => sum + row.callAttempts, 0);
    const verifiedContacts = rows.reduce((sum, row) => sum + row.verified, 0);
    const notVerifiedContacts = rows.reduce((sum, row) => sum + row.notVerified, 0);
    const pendingContacts = rows.reduce((sum, row) => sum + row.pending, 0);

    const verificationRate =
      uniqueContactsCalled > 0
        ? Number(((verifiedContacts / uniqueContactsCalled) * 100).toFixed(1))
        : 0;

    const avgAttemptsPerContact =
      uniqueContactsCalled > 0
        ? Number((totalCallAttempts / uniqueContactsCalled).toFixed(2))
        : 0;

    return {
      activeCsrs,
      uniqueContactsCalled,
      totalCallAttempts,
      verifiedContacts,
      notVerifiedContacts,
      pendingContacts,
      verificationRate,
      avgAttemptsPerContact,
    };
  }, [rows]);

  // STEP 4L DATE CONTRACT: From auto-fills To. No query runs until the user explicitly applies the date range.
  function handleDateFromChange(value: string) {
    setDateToConfirmed(false);
    setFilters((prev) => ({
      ...prev,
      dateFrom: value,
      dateTo: value,
    }));
  }

  function handleDateToChange(value: string) {
    setDateToConfirmed(false);
    setFilters((prev) => ({
      ...prev,
      dateTo: value && value < prev.dateFrom ? prev.dateFrom : value,
    }));
  }

  function applyDateRange() {
    if (!filters.dateFrom || !filters.dateTo) return;
    setDateToConfirmed(true);
  }

  function resetFilters() {
    setDateToConfirmed(false);
    setFilters({
      dateFrom: "",
      dateTo: "",
      csrIds: [],
      baCodes: [],
    });
  }

  return (
    <div className="space-y-6 pt-2">
      <LoadingProgressOverlay open={loading} title="Preparing team performance" detail="We are organizing calling activity and performance totals." />
      <PublicationStatusNotice
        dateFrom={filters.dateFrom}
        dateTo={filters.dateTo}
        enabled={dateToConfirmed}
      />
      <ProjectFilterBar />

      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4">
          <h2 className="text-lg font-bold text-slate-900">CSR Performance Filters</h2>
          <p className="text-sm text-slate-500">
            This page shows CSR calling activity for the selected call date range.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-flow-col xl:grid-cols-none xl:auto-cols-fr">
          <FilterBox label="Date From">
            <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="date"
              value={filters.dateFrom}
              onChange={(e) => handleDateFromChange(e.target.value)}
              className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pl-9 pr-3 text-sm font-medium outline-none transition focus:border-blue-500 focus:bg-white"
            />
          </FilterBox>

          <FilterBox label="Date To">
            <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="date"
              min={filters.dateFrom || undefined}
              disabled={!filters.dateFrom}
              value={filters.dateTo}
              onChange={(e) => handleDateToChange(e.target.value)}

              className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pl-9 pr-3 text-sm font-medium outline-none transition focus:border-blue-500 focus:bg-white"
            />
          </FilterBox>

          <div className="xl:order-last">
            <FilterBox label="Load">
              <button
                type="button"
                onClick={applyDateRange}
                disabled={!filters.dateFrom || !filters.dateTo || dateToConfirmed}
                className="h-11 w-full rounded-xl bg-blue-600 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 disabled:shadow-none"
              >
                {dateToConfirmed ? "Loaded" : "Load"}
              </button>
            </FilterBox>
          </div>

          <FilterBox label="CSR">
            <MultiSelectList
              options={allCSRProfiles.map((item) => ({
                value: item.id,
                label: item.full_name || item.email || item.id,
              }))}
              selected={filters.csrIds}
              placeholder="All CSRs"
              onChange={(next) => setFilters((prev) => ({ ...prev, csrIds: next }))}
            />
          </FilterBox>

          <FilterBox label="BA Code">
            <MultiSelectList
              options={filteredBaOptions.map((item) => ({
                value: item,
                label: item,
              }))}
              selected={filters.baCodes}
              placeholder="All BAs"
              onChange={(next) => setFilters((prev) => ({ ...prev, baCodes: next }))}
            />
          </FilterBox>

          <div className="flex items-end">
            <button
              type="button"
              onClick={() => void loadCSRPerformanceData()}
              disabled={loading}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-950 px-4 text-sm font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>

          <div className="flex items-end">
            <button
              type="button"
              onClick={resetFilters}
              disabled={loading}
              className="h-11 w-full rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Reset
            </button>
          </div>
        </div>
      </section>

      {errorMessage ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-600">
          {errorMessage}
        </div>
      ) : null}

      <section className="space-y-4">
        <h2 className="text-lg font-bold text-slate-900">CSR Performance Overview</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard label="Active CSRs" value={loading ? "..." : stats.activeCsrs} icon={<Users className="h-5 w-5 text-blue-600" />} />
          <MetricCard label="Unique Contacts Called" value={loading ? "..." : stats.uniqueContactsCalled} icon={<PhoneCall className="h-5 w-5 text-violet-600" />} />
          <MetricCard label="Total Call Attempts" value={loading ? "..." : stats.totalCallAttempts} icon={<PhoneCall className="h-5 w-5 text-blue-600" />} />
          <MetricCard label="Verified Contacts" value={loading ? "..." : stats.verifiedContacts} icon={<BadgeCheck className="h-5 w-5 text-emerald-600" />} />
          <MetricCard label="Not Verified Contacts" value={loading ? "..." : stats.notVerifiedContacts} icon={<BarChart3 className="h-5 w-5 text-red-600" />} />
          <MetricCard label="Pending Contacts" value={loading ? "..." : stats.pendingContacts} icon={<Clock3 className="h-5 w-5 text-amber-500" />} />
          <MetricCard label="Verification Rate" value={loading ? "..." : `${stats.verificationRate}%`} icon={<CheckCircle2 className="h-5 w-5 text-green-600" />} />
          <MetricCard label="Avg Attempts / Contact" value={loading ? "..." : stats.avgAttemptsPerContact} icon={<BarChart3 className="h-5 w-5 text-indigo-600" />} />
        </div>
      </section>

      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-2xl font-extrabold text-slate-900">CSR Activity Table</h2>
            <p className="text-sm text-slate-500">
              Ranked by total call attempts in the selected date range.
            </p>
          </div>

          <div className="rounded-full bg-slate-100 px-4 py-2 text-sm font-bold text-slate-700">
            Showing {rows.length} CSR records
          </div>
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200">
          <table className="min-w-full border-collapse">
            <thead className="bg-slate-50">
              <tr className="text-left text-xs font-extrabold uppercase tracking-wide text-slate-600">
                <th className="px-4 py-4">CSR Name</th>
                <th className="px-4 py-4">Email</th>
                <th className="px-4 py-4">Unique Contacts Called</th>
                <th className="px-4 py-4">Call Attempts</th>
                <th className="px-4 py-4">Verified</th>
                <th className="px-4 py-4">Not Verified</th>
                <th className="px-4 py-4">Pending</th>
                <th className="px-4 py-4">Verification Rate</th>
                <th className="px-4 py-4">Avg Attempts / Contact</th>
                <th className="px-4 py-4">Last Activity</th>
                <th className="px-4 py-4">Action</th>
              </tr>
            </thead>

            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={11} className="px-4 py-10 text-center text-sm font-medium text-slate-500">
                    Loading CSR activity...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-10 text-center text-sm font-medium text-slate-500">
                    No CSR activity found for selected filters.
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.csrId} className="border-t border-slate-200 text-sm text-slate-700 hover:bg-slate-50">
                    <td className="px-4 py-4 font-bold text-slate-900">{row.csrName}</td>
                    <td className="px-4 py-4">{row.csrEmail}</td>
                    <td className="px-4 py-4 font-semibold">{row.uniqueContactsCalled}</td>
                    <td className="px-4 py-4 font-semibold">{row.callAttempts}</td>
                    <td className="px-4 py-4 font-semibold text-emerald-700">{row.verified}</td>
                    <td className="px-4 py-4 font-semibold text-red-700">{row.notVerified}</td>
                    <td className="px-4 py-4 font-semibold text-amber-700">{row.pending}</td>
                    <td className="px-4 py-4">
                      <Badge value={`${row.verificationRate}%`} good={row.verificationRate >= 50} />
                    </td>
                    <td className="px-4 py-4 font-semibold">{row.avgAttemptsPerContact}</td>
                    <td className="px-4 py-4">{formatDateTime(row.lastActivity)}</td>
                    <td className="px-4 py-4">
                      <button
                        type="button"
                        onClick={() => router.push(`/admin/contacts`)}
                        className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-900 transition hover:bg-slate-100"
                      >
                        <Eye className="h-4 w-4" />
                        View
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function FilterBox({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-500">
        {label}
      </label>
      <div className="relative">{children}</div>
    </div>
  );
}

function MetricCard({
  label,
  value,
  icon,
}: {
  label: string;
  value: number | string;
  icon: React.ReactNode;
}) {
  return (
    <div className="portal-metric-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-slate-500">{label}</p>
          <h3 className="mt-3 text-3xl font-extrabold leading-none text-slate-900">
            {value}
          </h3>
        </div>
        <div className="portal-metric-icon rounded-2xl p-3">{icon}</div>
      </div>
    </div>
  );
}

function Badge({ value, good }: { value: string; good: boolean }) {
  return (
    <span
      className={`inline-flex rounded-full px-3 py-1 text-xs font-bold ${
        good ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"
      }`}
    >
      {value}
    </span>
  );
}

type MultiSelectOption = {
  value: string;
  label: string;
};

type MultiSelectListProps = {
  options: MultiSelectOption[];
  selected: string[];
  onChange: (value: string[]) => void;
  placeholder: string;
};

function MultiSelectList({
  options,
  selected,
  onChange,
  placeholder,
}: MultiSelectListProps) {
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
    return options.filter((option) => option.label.toLowerCase().includes(query));
  }, [options, search]);

  const allOptionValues = options.map((item) => item.value);
  const allSelected =
    allOptionValues.length > 0 && selected.length === allOptionValues.length;

  function toggleOption(value: string) {
    onChange(
      selected.includes(value)
        ? selected.filter((item) => item !== value)
        : [...selected, value]
    );
  }

  function toggleAll() {
    onChange(allSelected ? [] : allOptionValues);
  }

  const buttonLabel =
    selected.length === 0
      ? placeholder
      : selected.length === 1
      ? options.find((item) => item.value === selected[0])?.label || selected[0]
      : `${selected.length} selected`;

  return (
    <div className="relative" ref={wrapperRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-11 w-full items-center justify-between rounded-xl border border-slate-300 bg-slate-50 px-3 text-left text-sm font-medium text-slate-700 transition focus:border-blue-500 focus:bg-white"
      >
        <span className="truncate">{buttonLabel}</span>
        <ChevronDown className="h-4 w-4 text-slate-500" />
      </button>

      {open ? (
        <div className="absolute z-[120] mt-2 w-full rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search..."
              className="w-full rounded-xl border border-slate-200 py-2 pl-9 pr-3 text-sm outline-none"
            />
          </div>

          <label className="mb-2 flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-sm font-bold hover:bg-slate-50">
            <input type="checkbox" checked={allSelected} onChange={toggleAll} />
            <span>Select All</span>
          </label>

          <div className="max-h-56 overflow-y-auto">
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-2 text-sm text-slate-500">
                No results found
              </div>
            ) : (
              filteredOptions.map((option) => (
                <label
                  key={option.value}
                  className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-sm hover:bg-slate-50"
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(option.value)}
                    onChange={() => toggleOption(option.value)}
                  />
                  <span>{option.label}</span>
                </label>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function formatDateTime(value?: string | null) {
  if (!value) return "-";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  return date.toLocaleString();
}
