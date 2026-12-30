"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  ChevronDown,
  RefreshCw,
  Search,
  X,
  Users,
  PhoneCall,
  BadgeCheck,
  Clock3,
  BarChart3,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { LoadingProgressOverlay } from "../../admin/components/LoadingProgressOverlay";
import { clampCSRDateRange, getCSRAllowedDateRange, normalizeCSRAccessSettings } from "../_lib/access";

type Contact = {
  id: number;
  ba_code?: string | null;
  assigned_at?: string | null;
  record_date?: string | null;
  assigned_to?: string | null;
  latest_call_status?: string | null;
  latest_verification_status?: string | null;
  [key: string]: any;
};

type SummaryRow = {
  date: string;
  baCode: string;
  totalContacts: number;
  totalCalled: number;
  callPercentage: number;
  verified: number;
  pending: number;
  callAttempts: number;
};

type FilterState = {
  dateFrom: string;
  dateTo: string;
  baCodes: string[];
};

type SortKey =
  | "date"
  | "baCode"
  | "totalContacts"
  | "totalCalled"
  | "callPercentage"
  | "verified"
  | "pending"
  | "callAttempts";

type SortState = {
  key: SortKey;
  direction: "asc" | "desc";
};

type CSRAccessSettings = {
  csr_id: string;
  can_access_past: boolean;
  can_edit_past: boolean;
  past_days_limit: number;
};

function getTodayString() {
  const now = new Date();
  const year = now.getFullYear();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function toYMD(date: Date) {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseFlexibleDate(value?: string | null): Date | null {
  if (!value) return null;

  const raw = value.trim();
  if (!raw) return null;

  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const datePart = raw.slice(0, 10);
    const [y, m, d] = datePart.split("-").map(Number);
    const parsed = new Date(y, m - 1, d);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
    const [d, m, y] = raw.split("/").map(Number);
    const parsed = new Date(y, m - 1, d);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function normalizeDate(value?: string | null) {
  const parsed = parseFlexibleDate(value);
  return parsed ? toYMD(parsed) : "";
}

function isDateWithinRange(
  value: string | null | undefined,
  from: string,
  to: string
) {
  const valueDate = parseFlexibleDate(value);
  const fromDate = parseFlexibleDate(from);
  const toDate = parseFlexibleDate(to);

  if (!valueDate || !fromDate || !toDate) return false;

  valueDate.setHours(0, 0, 0, 0);
  fromDate.setHours(0, 0, 0, 0);
  toDate.setHours(0, 0, 0, 0);

  return valueDate >= fromDate && valueDate <= toDate;
}

function getAllowedDateRange(accessSettings: CSRAccessSettings) {
  return getCSRAllowedDateRange(accessSettings, getTodayString());
}

function clampDateRange(
  filters: FilterState,
  accessSettings: CSRAccessSettings,
  todayString: string
) {
  return clampCSRDateRange(filters.dateFrom, filters.dateTo, accessSettings, todayString);
}

export default function CSRBASummaryPage() {
  const today = useMemo(() => getTodayString(), []);

  const [currentUserId, setCurrentUserId] = useState<string>("");
  const [authReady, setAuthReady] = useState(false);
  const [accessSettings, setAccessSettings] = useState<CSRAccessSettings | null>(
    null
  );

  const [contacts, setContacts] = useState<Contact[]>([]);
  const [attemptsMap, setAttemptsMap] = useState<Map<number, number>>(new Map());
  const [allBaOptions, setAllBaOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [filters, setFilters] = useState<FilterState>({
    dateFrom: today,
    dateTo: today,
    baCodes: [],
  });

  const [sort, setSort] = useState<SortState>({
    key: "date",
    direction: "asc",
  });

  const hasLoadedRef = useRef(false);

  const effectiveFilters = useMemo(() => {
    if (!accessSettings) {
      return {
        safeFrom: filters.dateFrom || today,
        safeTo: filters.dateTo || today,
        minAllowed: today,
        maxAllowed: today,
      };
    }

    return clampDateRange(filters, accessSettings, today);
  }, [filters, accessSettings, today]);

  const loadUser = useCallback(async () => {
    try {
      setError("");

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError) throw userError;
      if (!user) throw new Error("User session not found. Please login again.");

      setCurrentUserId(user.id);
    } catch (err: any) {
      console.error("Failed to load user:", err);
      setError(err?.message || "Failed to load user session.");
    } finally {
      setAuthReady(true);
    }
  }, []);

  const loadAccessSettings = useCallback(async () => {
    if (!currentUserId) return;

    try {
      const { data: settingsData, error } = await supabase
        .from("csr_access_settings")
        .select("csr_id, can_access_past, can_edit_past, past_days_limit")
        .eq("csr_id", currentUserId)
        .maybeSingle();

      if (error) throw error;

      const resolvedSettings: CSRAccessSettings = normalizeCSRAccessSettings(settingsData, currentUserId) as CSRAccessSettings;

      setAccessSettings(resolvedSettings);

      const allowedRange = getAllowedDateRange(resolvedSettings);
      setFilters((prev) => ({
        ...prev,
        dateFrom: allowedRange.from,
        dateTo: allowedRange.to,
      }));
    } catch (err) {
      console.error("Failed to load CSR BA summary access settings:", err);

      const fallback: CSRAccessSettings = {
        csr_id: currentUserId,
        can_access_past: false,
        can_edit_past: false,
        past_days_limit: 0,
      };

      setAccessSettings(fallback);

      const allowedRange = getAllowedDateRange(fallback);
      setFilters((prev) => ({
        ...prev,
        dateFrom: allowedRange.from,
        dateTo: allowedRange.to,
      }));
    }
  }, [currentUserId]);

  const loadAllBACodes = useCallback(async () => {
    if (!currentUserId) return;

    try {
      const { data, error } = await supabase
        .from("contacts_master")
        .select("ba_code")
        .eq("assigned_to", currentUserId)
        .not("ba_code", "is", null)
        .limit(5000);

      if (error) throw error;

      const options = Array.from(
        new Set((data ?? []).map((item) => item.ba_code?.trim()).filter(Boolean))
      ).sort() as string[];

      setAllBaOptions(options);
    } catch (err) {
      console.error("Failed to load CSR BA summary BA options:", err);
      setAllBaOptions([]);
    }
  }, [currentUserId]);

  const loadSummaryData = useCallback(async () => {
    if (!currentUserId || !accessSettings) return;

    try {
      setLoading(true);
      setError("");

      const { safeFrom, safeTo } = clampDateRange(
        filters,
        accessSettings,
        today
      );

      const masterResult = await supabase
        .from("contacts_master")
        .select("id, assigned_to, ba_code, record_date, assigned_at")
        .eq("assigned_to", currentUserId);

      if (masterResult.error) {
        throw masterResult.error;
      }

      const masterRows =
        (masterResult.data as {
          id: number;
          assigned_to: string | null;
          ba_code: string | null;
          record_date: string | null;
          assigned_at: string | null;
        }[]) ?? [];

      let filteredMasterRows = masterRows.filter((row) => {
        const dateValue =
          normalizeDate(row.record_date) || normalizeDate(row.assigned_at);
        return isDateWithinRange(dateValue, safeFrom, safeTo);
      });

      if (filters.baCodes.length > 0) {
        filteredMasterRows = filteredMasterRows.filter((row) =>
          row.ba_code ? filters.baCodes.includes(row.ba_code) : false
        );
      }

      if (filteredMasterRows.length === 0) {
        setContacts([]);
        setAttemptsMap(new Map());
        return;
      }

      const assignedIds = filteredMasterRows.map((row) => row.id);

      const masterMap = new Map<
        number,
        {
          assigned_to: string | null;
          ba_code: string | null;
          record_date: string | null;
          assigned_at: string | null;
        }
      >();

      filteredMasterRows.forEach((row) => {
        masterMap.set(row.id, {
          assigned_to: row.assigned_to,
          ba_code: row.ba_code,
          record_date: row.record_date,
          assigned_at: row.assigned_at,
        });
      });

      const viewResult = await supabase
        .from("contacts_with_latest_call_status")
        .select(`
          id,
          ba_code,
          record_date,
          latest_call_status,
          latest_verification_status
        `)
        .in("id", assignedIds);

      if (viewResult.error) {
        throw viewResult.error;
      }

      const viewRows = (viewResult.data ?? []) as Contact[];
      const viewMap = new Map(viewRows.map((item) => [item.id, item]));

      const mergedContacts: Contact[] = filteredMasterRows.map((row) => {
        const item = viewMap.get(row.id);

        return {
          id: row.id,
          assigned_to: row.assigned_to,
          ba_code: item?.ba_code ?? row.ba_code ?? null,
          record_date:
            normalizeDate(row.record_date) ||
            normalizeDate(item?.record_date) ||
            normalizeDate(row.assigned_at) ||
            null,
          assigned_at: row.assigned_at ?? null,
          latest_call_status: item?.latest_call_status ?? null,
          latest_verification_status: item?.latest_verification_status ?? null,
        };
      });

      setContacts(mergedContacts);

      const attemptsResult = await supabase
        .from("contact_call_logs")
        .select("contact_id, created_at")
        .in("contact_id", assignedIds)
        .gte("created_at", `${safeFrom}T00:00:00`)
        .lte("created_at", `${safeTo}T23:59:59`);

      if (attemptsResult.error) {
        throw attemptsResult.error;
      }

      const nextAttemptsMap = new Map<number, number>();

      (attemptsResult.data ?? []).forEach((row) => {
        const current = nextAttemptsMap.get(row.contact_id) ?? 0;
        nextAttemptsMap.set(row.contact_id, current + 1);
      });

      setAttemptsMap(nextAttemptsMap);
    } catch (err: any) {
      console.error("CSR BA summary load error:", err);
      setError(err?.message || "Failed to load BA summary");
      setContacts([]);
      setAttemptsMap(new Map());
    } finally {
      setLoading(false);
    }
  }, [currentUserId, accessSettings, filters, today]);

  useEffect(() => {
    if (hasLoadedRef.current) return;
    hasLoadedRef.current = true;
    void loadUser();
  }, [loadUser]);

  useEffect(() => {
    if (!authReady || !currentUserId) return;
    void loadAccessSettings();
    void loadAllBACodes();
  }, [authReady, currentUserId, loadAccessSettings, loadAllBACodes]);

  useEffect(() => {
    if (!authReady || !currentUserId || !accessSettings) return;
    void loadSummaryData();
  }, [authReady, currentUserId, accessSettings, loadSummaryData]);

  const summaryRows = useMemo(() => {
    const grouped = new Map<string, SummaryRow>();

    contacts.forEach((contact) => {
      const date = normalizeDate(contact.record_date) || "No Date";
      const baCode = contact.ba_code || "No BA";
      const key = `${date}__${baCode}`;

      if (!grouped.has(key)) {
        grouped.set(key, {
          date,
          baCode,
          totalContacts: 0,
          totalCalled: 0,
          callPercentage: 0,
          verified: 0,
          pending: 0,
          callAttempts: 0,
        });
      }

      const row = grouped.get(key)!;

      row.totalContacts += 1;

      if ((contact.latest_call_status || "").trim().toLowerCase() === "called") {
        row.totalCalled += 1;
      }
if ((contact.latest_verification_status || "").trim().toLowerCase() === "verified") {
  row.verified += 1;
}

      row.callAttempts += attemptsMap.get(contact.id) ?? 0;
    });

const rows = Array.from(grouped.values()).map((row) => ({
  ...row,
  pending: Math.max(row.totalContacts - row.totalCalled, 0),
  callPercentage:
    row.totalContacts > 0
      ? Math.round((row.totalCalled / row.totalContacts) * 100)
      : 0,
}));

    return [...rows].sort((a, b) => compareRows(a, b, sort));
  }, [contacts, attemptsMap, sort]);

  function handleDateFromChange(value: string) {
  const safeValue = value || effectiveFilters.minAllowed;

  setFilters((prev) => ({
    ...prev,
    dateFrom: safeValue,
    dateTo: safeValue,
  }));
}

function handleDateToChange(value: string) {
  const safeValue = value || effectiveFilters.maxAllowed;

  setFilters((prev) => ({
    ...prev,
    dateTo: safeValue && safeValue < prev.dateFrom ? prev.dateFrom : safeValue,
  }));
}
  function resetFilters() {
    if (accessSettings) {
      const allowedRange = getAllowedDateRange(accessSettings);
      setFilters({
        dateFrom: allowedRange.from,
        dateTo: allowedRange.to,
        baCodes: [],
      });
      return;
    }

    setFilters({
      dateFrom: today,
      dateTo: today,
      baCodes: [],
    });
  }

  function handleSort(key: SortKey) {
    setSort((prev) => {
      if (prev.key === key) {
        return {
          key,
          direction: prev.direction === "asc" ? "desc" : "asc",
        };
      }

      return {
        key,
        direction: "asc",
      };
    });
  }

  const summaryTotals = useMemo(() => { const totalContacts=summaryRows.reduce((a,r)=>a+r.totalContacts,0); const totalCalled=summaryRows.reduce((a,r)=>a+r.totalCalled,0); const verified=summaryRows.reduce((a,r)=>a+r.verified,0); const pending=summaryRows.reduce((a,r)=>a+r.pending,0); const callAttempts=summaryRows.reduce((a,r)=>a+r.callAttempts,0); const callRate=totalContacts ? Math.round(totalCalled/totalContacts*100) : 0; return {totalContacts,totalCalled,verified,pending,callAttempts,callRate}; }, [summaryRows]);

  return (
    <section className="space-y-5 pt-2">
      <LoadingProgressOverlay open={loading} title="Preparing your summary" detail="We are organizing your latest performance details." />
      <section className="relative overflow-hidden rounded-[28px] border border-slate-800 bg-slate-950 p-6 text-white shadow-xl shadow-slate-900/10"><div className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-blue-500/20 blur-3xl"/><div className="relative flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between"><div><div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-blue-100"><BarChart3 className="h-3.5 w-3.5"/> BA performance view</div><h2 className="mt-3 text-2xl font-bold sm:text-3xl">Your BA workload summary</h2><p className="mt-2 text-sm text-slate-300">See progress BA by BA and date by date.</p></div><div className="grid min-w-[300px] grid-cols-2 gap-2"><div className="rounded-2xl border border-white/10 bg-white/[0.07] p-4"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Call rate</p><p className="mt-1 text-2xl font-bold">{loading ? "—" : `${summaryTotals.callRate}%`}</p></div><div className="rounded-2xl border border-white/10 bg-white/[0.07] p-4"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">BA rows</p><p className="mt-1 text-2xl font-bold">{loading ? "—" : summaryRows.length}</p></div></div></div></section>
      <section className="rounded-[26px] border border-slate-200 bg-white p-5 shadow-sm"><div className="mb-4 flex items-center justify-between gap-3"><div><p className="text-sm font-bold text-slate-900">Summary filters</p><p className="mt-0.5 text-xs text-slate-500">Refine the BA summary.</p></div>{accessSettings ? <span className="rounded-full bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700">{accessSettings.can_access_past ? `${accessSettings.past_days_limit} day history` : "Today only"}</span> : null}</div><div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5"><FilterDate label="Date From" value={filters.dateFrom} min={effectiveFilters.minAllowed} max={today} onChange={handleDateFromChange}/><FilterDate label="Date To" value={filters.dateTo} min={filters.dateFrom || effectiveFilters.minAllowed} max={today} onChange={handleDateToChange}/><div><label className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">BA Code</label><MultiSelectBA options={allBaOptions} selected={filters.baCodes} onChange={(next)=>setFilters((prev)=>({...prev,baCodes:next}))}/></div><div className="flex items-end"><button onClick={()=>void loadSummaryData()} className="inline-flex h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-blue-600 text-sm font-semibold text-white hover:bg-blue-700"><RefreshCw className="h-4 w-4"/>Refresh</button></div><div className="flex items-end"><button onClick={resetFilters} className="h-[46px] w-full rounded-2xl border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50">Reset Filters</button></div></div></section>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6"><SummaryKpi label="Assigned" value={loading?"—":summaryTotals.totalContacts} icon={<Users className="h-4 w-4"/>}/><SummaryKpi label="Called" value={loading?"—":summaryTotals.totalCalled} icon={<PhoneCall className="h-4 w-4"/>}/><SummaryKpi label="Verified" value={loading?"—":summaryTotals.verified} icon={<BadgeCheck className="h-4 w-4"/>}/><SummaryKpi label="Pending" value={loading?"—":summaryTotals.pending} icon={<Clock3 className="h-4 w-4"/>}/><SummaryKpi label="Attempts" value={loading?"—":summaryTotals.callAttempts} icon={<PhoneCall className="h-4 w-4"/>}/><SummaryKpi label="Call Rate" value={loading?"—":`${summaryTotals.callRate}%`} icon={<BarChart3 className="h-4 w-4"/>}/></div>
      <section className="overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-sm"><div className="flex items-center justify-between border-b border-slate-200 px-6 py-5"><div><h3 className="text-lg font-bold text-slate-950">BA performance table</h3><p className="mt-1 text-xs text-slate-500">{loading ? "Refreshing…" : `${summaryRows.length} BA/date rows`}</p></div><span className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600">Click column to sort</span></div>{error ? <div className="m-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>:null}<div className="overflow-x-auto">{loading ? <div className="p-12 text-center text-sm text-slate-500">Loading summary...</div> : summaryRows.length===0 ? <div className="p-12 text-center text-sm text-slate-500">No BA summary data found.</div> : <table className="min-w-full"><thead><tr className="bg-slate-50"><SortableTh label="Date" sortKey="date" currentSort={sort} onSort={handleSort}/><SortableTh label="BA Code" sortKey="baCode" currentSort={sort} onSort={handleSort}/><SortableTh label="Assigned" sortKey="totalContacts" currentSort={sort} onSort={handleSort}/><SortableTh label="Called" sortKey="totalCalled" currentSort={sort} onSort={handleSort}/><SortableTh label="Call Rate" sortKey="callPercentage" currentSort={sort} onSort={handleSort}/><SortableTh label="Verified" sortKey="verified" currentSort={sort} onSort={handleSort}/><SortableTh label="Pending" sortKey="pending" currentSort={sort} onSort={handleSort}/><SortableTh label="Attempts" sortKey="callAttempts" currentSort={sort} onSort={handleSort}/></tr></thead><tbody>{summaryRows.map((row,idx)=><tr key={`${row.date}-${row.baCode}-${idx}`} className="border-t border-slate-100 hover:bg-blue-50/30"><td className="px-6 py-4 text-sm font-medium text-slate-700">{formatDate(row.date)}</td><td className="px-6 py-4"><span className="rounded-lg bg-slate-100 px-2.5 py-1.5 font-mono text-xs font-bold text-slate-700">{row.baCode}</span></td><td className="px-6 py-4 text-sm font-semibold">{row.totalContacts}</td><td className="px-6 py-4 text-sm font-semibold">{row.totalCalled}</td><td className="px-6 py-4"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${row.callPercentage>=80?"bg-emerald-50 text-emerald-700":row.callPercentage>=50?"bg-amber-50 text-amber-700":"bg-rose-50 text-rose-700"}`}>{row.callPercentage}%</span></td><td className="px-6 py-4 text-sm font-semibold text-emerald-700">{row.verified}</td><td className="px-6 py-4"><span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-700">{row.pending}</span></td><td className="px-6 py-4 text-sm font-semibold">{row.callAttempts}</td></tr>)}</tbody></table>}</div></section>
    </section>
  );
}

function SummaryKpi({label,value,icon}:{label:string;value:number|string;icon:React.ReactNode}) { return <div className="rounded-[22px] border border-slate-200 bg-white p-4 shadow-sm"><div className="flex items-start justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">{label}</p><p className="mt-2 text-2xl font-bold text-slate-950">{value}</p></div><div className="rounded-xl bg-blue-50 p-2.5 text-blue-700">{icon}</div></div></div>; }
function FilterDate({label,value,min,max,onChange}:{label:string;value:string;min:string;max:string;onChange:(value:string)=>void}) { return <div><label className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">{label}</label><div className="relative"><CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/><input type="date" value={value} min={min} max={max} onChange={(e)=>onChange(e.target.value)} className="h-[46px] w-full rounded-2xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-700 outline-none focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-50"/></div></div>; }

type SortableThProps = {
  label: string;
  sortKey: SortKey;
  currentSort: SortState;
  onSort: (key: SortKey) => void;
};

function SortableTh({
  label,
  sortKey,
  currentSort,
  onSort,
}: SortableThProps) {
  const isActive = currentSort.key === sortKey;

  return (
    <th className="whitespace-nowrap px-6 py-3.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="inline-flex items-center gap-2 hover:text-slate-900"
      >
        <span>{label}</span>
        {isActive ? (
          currentSort.direction === "asc" ? (
            <ArrowUp className="h-4 w-4" />
          ) : (
            <ArrowDown className="h-4 w-4" />
          )
        ) : (
          <span className="text-slate-300">
            <ArrowUp className="h-4 w-4" />
          </span>
        )}
      </button>
    </th>
  );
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
        className="flex h-[46px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3 text-left text-sm"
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

function compareRows(a: SummaryRow, b: SummaryRow, sort: SortState) {
  const direction = sort.direction === "asc" ? 1 : -1;

  switch (sort.key) {
    case "date":
      return a.date.localeCompare(b.date) * direction;
    case "baCode":
      return a.baCode.localeCompare(b.baCode) * direction;
    case "totalContacts":
      return (a.totalContacts - b.totalContacts) * direction;
    case "totalCalled":
      return (a.totalCalled - b.totalCalled) * direction;
    case "callPercentage":
      return (a.callPercentage - b.callPercentage) * direction;
    case "verified":
      return (a.verified - b.verified) * direction;
    case "pending":
      return (a.pending - b.pending) * direction;
    case "callAttempts":
      return (a.callAttempts - b.callAttempts) * direction;
    default:
      return 0;
  }
}

function formatDate(value?: string | null) {
  if (!value) return "-";

  const parsed = parseFlexibleDate(value);
  if (!parsed) return value;

  return parsed.toLocaleDateString();
}
