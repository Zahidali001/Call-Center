"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BadgeCheck,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Phone,
  PhoneCall,
  PhoneMissed,
  RefreshCw,
  Search,
  ShieldCheck,
  TriangleAlert,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { LoadingProgressOverlay } from "../admin/components/LoadingProgressOverlay";
import { clampCSRDateRange, getCSRAllowedDateRange, normalizeCSRAccessSettings } from "./_lib/access";

type DashboardStats = {
  totalContacts: number;
  totalCalled: number;
  verified: number;
  notVerified: number;
  pending: number;
  totalCallAttempts: number;
  productiveCalls: number;
  verificationRate: number;
  pendingRate: number;
  answered: number;
  ringingNoAnswer: number;
  invalidNumber: number;
  notResponding: number;
  callAgain: number;
  notAvailable: number;
  notInterested: number;
  hangup: number;
  calledPercentage: number;
};

const EMPTY_STATS: DashboardStats = {
  totalContacts: 0,
  totalCalled: 0,
  verified: 0,
  notVerified: 0,
  pending: 0,
  totalCallAttempts: 0,
  productiveCalls: 0,
  verificationRate: 0,
  pendingRate: 0,
  answered: 0,
  ringingNoAnswer: 0,
  invalidNumber: 0,
  notResponding: 0,
  callAgain: 0,
  notAvailable: 0,
  notInterested: 0,
  hangup: 0,
  calledPercentage: 0,
};

type FilterState = {
  dateFrom: string;
  dateTo: string;
  baCodes: string[];
};

type AccessSettings = {
  csr_id?: string;
  can_access_past: boolean;
  can_edit_past: boolean;
  past_days_limit: number;
};

function getTodayString() {
  const today = new Date();
  const year = today.getFullYear();
  const month = `${today.getMonth() + 1}`.padStart(2, "0");
  const day = `${today.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getAllowedDateRange(accessSettings: AccessSettings) {
  return getCSRAllowedDateRange(accessSettings, getTodayString());
}

function clampDateRange(
  filters: FilterState,
  accessSettings: AccessSettings,
  todayString: string
) {
  return clampCSRDateRange(filters.dateFrom, filters.dateTo, accessSettings, todayString);
}

export default function CSRDashboardPage() {
  const todayString = useMemo(() => getTodayString(), []);

  const [userId, setUserId] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [filters, setFilters] = useState<FilterState>({
    dateFrom: todayString,
    dateTo: todayString,
    baCodes: [],
  });

  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<DashboardStats>(EMPTY_STATS);
  const [allBaOptions, setAllBaOptions] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState("");
  const [accessSettings, setAccessSettings] = useState<AccessSettings | null>(
    null
  );

  const hasLoadedRef = useRef(false);

  const effectiveFilters = useMemo(() => {
    if (!accessSettings) {
      return {
        safeFrom: filters.dateFrom || todayString,
        safeTo: filters.dateTo || todayString,
        minAllowed: todayString,
        maxAllowed: todayString,
      };
    }

    return clampDateRange(filters, accessSettings, todayString);
  }, [filters, accessSettings, todayString]);

  const loadUser = useCallback(async () => {
    try {
      setErrorMessage("");

      const {
        data: { session },
        error,
      } = await supabase.auth.getSession();

      if (error) throw error;
      if (!session?.user) {
        throw new Error("User session not found. Please login again.");
      }

      setUserId(session.user.id);
    } catch (error: any) {
      const message =
        error?.message || "Failed to load user session.";

      /*
       * A stale localhost refresh token can survive between DEV sessions.
       * Do not throw it into the Next.js dev overlay; show a clean message
       * and clear the broken local auth state instead.
       */
      if (
        message.toLowerCase().includes("refresh token") ||
        message.toLowerCase().includes("refresh_token")
      ) {
        try {
          await supabase.auth.signOut({ scope: "local" });
        } catch {
          // Best-effort local cleanup only.
        }

        setUserId(null);
        setErrorMessage(
          "Your local login session expired. Please sign in again."
        );
      } else {
        console.warn("Failed to load CSR session:", message);
        setErrorMessage(message);
      }
    } finally {
      setAuthReady(true);
    }
  }, []);

  const loadAccessSettings = useCallback(async () => {
    if (!userId) return;

    try {
      const { data: settingsData, error } = await supabase
        .from("csr_access_settings")
        .select("csr_id, can_access_past, can_edit_past, past_days_limit")
        .eq("csr_id", userId)
        .maybeSingle();

      if (error) throw error;

      const resolvedSettings: AccessSettings = normalizeCSRAccessSettings(settingsData, userId);

      setAccessSettings(resolvedSettings);

      const allowedRange = getAllowedDateRange(resolvedSettings);
      setFilters((prev) => ({
        ...prev,
        dateFrom: allowedRange.from,
        dateTo: allowedRange.to,
      }));
    } catch (error) {
      console.error("Failed to load CSR dashboard access settings:", error);

      const fallbackSettings: AccessSettings = {
        csr_id: userId,
        can_access_past: false,
        can_edit_past: false,
        past_days_limit: 0,
      };

      setAccessSettings(fallbackSettings);

      const allowedRange = getAllowedDateRange(fallbackSettings);
      setFilters((prev) => ({
        ...prev,
        dateFrom: allowedRange.from,
        dateTo: allowedRange.to,
      }));
    }
  }, [userId]);

  const loadAllBACodes = useCallback(async () => {
    if (!userId) return;

    try {
      const { data, error } = await supabase.rpc("get_csr_ba_codes_fast");

      if (error) throw error;

      const options = Array.from(
        new Set(
          ((data ?? []) as { ba_code: string | null }[])
            .map((item) => item.ba_code?.trim())
            .filter(Boolean)
        )
      ).sort() as string[];

      setAllBaOptions(options);
    } catch (error: any) {
      console.warn(
        "Failed to load CSR BA code options:",
        error?.message || error
      );
      setAllBaOptions([]);
    }
  }, [userId]);

  const loadDashboardData = useCallback(async () => {
    if (!userId || !accessSettings) return;

    try {
      setLoading(true);
      setErrorMessage("");

      const { safeFrom, safeTo } = clampDateRange(
        filters,
        accessSettings,
        todayString
      );

      /*
       * ONE database round-trip.
       *
       * The database calculates Assigned, unique Called contacts,
       * Attempts, final integrity statuses and latest dialing outcomes
       * for the same selected contact population.
       */
      const { data, error } = await supabase.rpc(
        "get_csr_dashboard_fast",
        {
          p_date_from: safeFrom,
          p_date_to: safeTo,
          p_ba_codes: filters.baCodes.length > 0 ? filters.baCodes : null,
        }
      );

      if (error) throw error;

      const row = Array.isArray(data) ? data[0] : data;

      if (!row) {
        setStats(EMPTY_STATS);
        return;
      }

      const totalContacts = Number(row.assigned ?? 0);
      const totalCalled = Number(row.called ?? 0);
      const totalCallAttempts = Number(row.attempts ?? 0);
      const verified = Number(row.verified ?? 0);
      const notVerified = Number(row.not_verified ?? 0);
      const pending = Number(row.pending ?? 0);

      setStats({
        totalContacts,
        totalCalled,
        totalCallAttempts,
        verified,
        notVerified,
        pending,
        productiveCalls: verified + notVerified,
        verificationRate:
          totalCalled > 0
            ? Number(((verified / totalCalled) * 100).toFixed(1))
            : 0,
        pendingRate:
          totalContacts > 0
            ? Number(((pending / totalContacts) * 100).toFixed(1))
            : 0,
        answered: Number(row.answered ?? 0),
        ringingNoAnswer: Number(row.ringing_no_answer ?? 0),
        invalidNumber: Number(row.invalid_number ?? 0),
        notResponding: Number(row.not_responding ?? 0),
        callAgain: Number(row.call_again ?? 0),
        notAvailable: Number(row.not_available ?? 0),
        notInterested: Number(row.not_interested ?? 0),
        hangup: Number(row.hangup ?? 0),
        calledPercentage: Number(row.called_percentage ?? 0),
      });
    } catch (error: any) {
      console.warn(
        "CSR dashboard fast summary failed:",
        error?.message || error
      );
      setErrorMessage(
        error?.message || "Failed to load dashboard data."
      );
      setStats(EMPTY_STATS);
    } finally {
      setLoading(false);
    }
  }, [userId, accessSettings, filters, todayString]);

  useEffect(() => {
    if (hasLoadedRef.current) return;
    hasLoadedRef.current = true;
    void loadUser();
  }, [loadUser]);

  useEffect(() => {
    if (!authReady || !userId) return;
    void loadAccessSettings();
    void loadAllBACodes();
  }, [authReady, userId, loadAccessSettings, loadAllBACodes]);

  useEffect(() => {
    if (!authReady || !userId || !accessSettings) return;
    void loadDashboardData();
  }, [authReady, userId, accessSettings, filters, loadDashboardData]);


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
      dateFrom: todayString,
      dateTo: todayString,
      baCodes: [],
    });
  }

  const completionRate = stats.calledPercentage;
  const dialingItems = [
    ["Answered", stats.answered], ["Call Again", stats.callAgain], ["Ringing no Answer", stats.ringingNoAnswer],
    ["Not Responding", stats.notResponding], ["Not Available", stats.notAvailable], ["Invalid Number", stats.invalidNumber],
    ["Not Interested", stats.notInterested], ["Hangup", stats.hangup],
  ] as const;
  const maxDial = Math.max(...dialingItems.map(([, value]) => value), 1);

  return (
    <div className="min-h-screen space-y-5 bg-slate-50/70 px-1 py-3">
      <LoadingProgressOverlay open={loading} title="Getting your workspace ready" detail="We are bringing together your calls and today's progress." />
      <section className="relative overflow-hidden rounded-[28px] border border-slate-800 bg-slate-950 p-6 text-white shadow-xl shadow-slate-900/10">
        <div className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-blue-500/20 blur-3xl" />
        <div className="relative grid gap-6 lg:grid-cols-[1fr_340px] lg:items-center">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-blue-100"><ShieldCheck className="h-3.5 w-3.5" /> Live work console</div>
            <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">Your calling workspace</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-300">Track your queue, calls and verification progress from one clean workspace.</p>
            <div className="mt-5 flex flex-wrap gap-2 text-xs text-slate-200">
              <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5">{effectiveFilters.safeFrom === effectiveFilters.safeTo ? effectiveFilters.safeFrom : `${effectiveFilters.safeFrom} → ${effectiveFilters.safeTo}`}</span>
              <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5">{filters.baCodes.length ? `${filters.baCodes.length} BA selected` : "All assigned BAs"}</span>
            </div>
          </div>
          <div className="rounded-3xl border border-white/10 bg-white/[0.07] p-5 backdrop-blur">
            <div className="flex items-end justify-between"><div><p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Calling progress</p><p className="mt-2 text-4xl font-bold">{loading ? "—" : `${completionRate}%`}</p><p className="mt-1 text-[11px] text-slate-400">Called / assigned</p></div><div className="rounded-2xl bg-blue-500/15 p-3 text-blue-300"><PhoneCall className="h-5 w-5" /></div></div>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-blue-400 transition-all" style={{width: `${Math.min(completionRate,100)}%`}} /></div>
            <div className="mt-4 grid grid-cols-2 gap-2"><div className="rounded-2xl bg-black/10 p-3"><p className="text-xs text-slate-400">Assigned</p><p className="mt-1 text-xl font-bold">{loading ? "—" : stats.totalContacts}</p></div><div className="rounded-2xl bg-black/10 p-3"><p className="text-xs text-slate-400">Called</p><p className="mt-1 text-xl font-bold">{loading ? "—" : stats.totalCalled}</p></div></div>
          </div>
        </div>
      </section>

      <section className="rounded-[26px] border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><div><p className="text-sm font-bold text-slate-900">Work filters</p><p className="mt-0.5 text-xs text-slate-500">Adjust period or BA scope.</p></div>{accessSettings ? <span className="inline-flex items-center gap-2 rounded-full bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 ring-1 ring-blue-100"><Clock3 className="h-3.5 w-3.5" />{accessSettings.can_access_past ? `${accessSettings.past_days_limit} day history enabled` : "Today only"}</span> : null}</div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
          <FilterDate label="Date From" value={filters.dateFrom} min={effectiveFilters.minAllowed} max={todayString} onChange={handleDateFromChange} />
          <FilterDate label="Date To" value={filters.dateTo} min={effectiveFilters.minAllowed} max={todayString} onChange={handleDateToChange} />
          <div><label className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">BA Code</label><MultiSelectBA options={allBaOptions} selected={filters.baCodes} onChange={(next) => setFilters((prev) => ({...prev, baCodes: next}))} /></div>
          <div className="flex items-end"><button type="button" onClick={() => void loadDashboardData()} className="inline-flex h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-blue-600 px-4 text-sm font-semibold text-white transition hover:bg-blue-700"><RefreshCw className="h-4 w-4" />Refresh</button></div>
          <div className="flex items-end"><button type="button" onClick={resetFilters} className="h-[46px] w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">Reset Filters</button></div>
        </div>
      </section>

      {errorMessage ? <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{errorMessage}</div> : null}

      <section><div className="mb-3"><h2 className="text-base font-bold text-slate-900">Selected period at a glance</h2><p className="mt-0.5 text-xs text-slate-500">Assigned contacts and calling results for the selected access period.</p></div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <MetricCard label="Assigned" value={loading ? "..." : stats.totalContacts} icon={<Users className="h-4 w-4" />} tone="blue" />
          <MetricCard label="Called" value={loading ? "..." : stats.totalCalled} icon={<PhoneCall className="h-4 w-4" />} tone="indigo" />
          <MetricCard label="Attempts" value={loading ? "..." : stats.totalCallAttempts} icon={<Phone className="h-4 w-4" />} tone="violet" />
          <MetricCard label="Verified" value={loading ? "..." : stats.verified} icon={<BadgeCheck className="h-4 w-4" />} tone="emerald" />
          <MetricCard label="Not Verified" value={loading ? "..." : stats.notVerified} icon={<TriangleAlert className="h-4 w-4" />} tone="rose" />
          <MetricCard label="Pending" value={loading ? "..." : stats.pending} icon={<Clock3 className="h-4 w-4" />} tone="amber" />
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-[26px] border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-center justify-between"><div><h2 className="text-base font-bold text-slate-900">Performance pulse</h2><p className="mt-0.5 text-xs text-slate-500">Quality and queue health.</p></div><div className="rounded-2xl bg-emerald-50 p-2.5 text-emerald-700"><CheckCircle2 className="h-5 w-5" /></div></div>
          <div className="mt-5 grid gap-3 sm:grid-cols-3"><MiniPerformance label="Productive" value={loading ? "—" : stats.productiveCalls} helper="Verified + not verified" /><MiniPerformance label="Verification" value={loading ? "—" : `${stats.verificationRate}%`} helper="Verified / called" /><MiniPerformance label="Pending" value={loading ? "—" : `${stats.pendingRate}%`} helper="Pending / assigned" /></div>
          <div className="mt-5 rounded-2xl bg-slate-50 p-4"><div className="mb-2 flex justify-between text-xs font-semibold text-slate-600"><span>Called / assigned</span><span className="text-slate-900">{loading ? "—" : `${completionRate}%`}</span></div><div className="h-2.5 overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-blue-600" style={{width: `${Math.min(completionRate,100)}%`}} /></div></div>
        </section>
        <section className="rounded-[26px] border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-center justify-between"><div><h2 className="text-base font-bold text-slate-900">Dialing outcomes</h2><p className="mt-0.5 text-xs text-slate-500">Latest result across this queue.</p></div><div className="rounded-2xl bg-blue-50 p-2.5 text-blue-700"><PhoneCall className="h-5 w-5" /></div></div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">{dialingItems.map(([label,value]) => <div key={label} className="rounded-2xl border border-slate-100 bg-slate-50/70 px-3.5 py-3"><div className="flex justify-between gap-3"><span className="truncate text-xs font-semibold text-slate-600">{label}</span><span className="text-sm font-bold text-slate-900">{loading ? "—" : value}</span></div><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-slate-500" style={{width: `${loading ? 0 : Math.max((value/maxDial)*100, value > 0 ? 8 : 0)}%`}} /></div></div>)}</div>
        </section>
      </div>
    </div>
  );
}

type MetricCardProps = { label: string; value: number | string; icon: React.ReactNode; tone: "blue" | "indigo" | "violet" | "emerald" | "rose" | "amber" };
 function MetricCard({label,value,icon,tone}: MetricCardProps) { const tones={blue:"bg-blue-50 text-blue-700",indigo:"bg-indigo-50 text-indigo-700",violet:"bg-violet-50 text-violet-700",emerald:"bg-emerald-50 text-emerald-700",rose:"bg-rose-50 text-rose-700",amber:"bg-amber-50 text-amber-700"}; return <div className="portal-metric-card p-4"><div className="flex items-start justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">{label}</p><p className="mt-2 text-3xl font-bold tracking-tight text-slate-950">{value}</p></div><div className={`portal-metric-icon rounded-xl p-2.5 ${tones[tone]}`}>{icon}</div></div></div>; }
 function MiniPerformance({label,value,helper}:{label:string;value:number|string;helper:string}) { return <div className="portal-metric-card portal-metric-card--compact p-4"><p className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">{label}</p><p className="mt-2 text-2xl font-bold text-slate-950">{value}</p><p className="mt-1 text-[11px] text-slate-400">{helper}</p></div>; }
function FilterDate({label,value,min,max,onChange}:{label:string;value:string;min:string;max:string;onChange:(value:string)=>void}) { return <div><label className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">{label}</label><div className="relative"><CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/><input type="date" value={value} min={min} max={max} onChange={(e)=>onChange(e.target.value)} className="h-[46px] w-full rounded-2xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-50"/></div></div>; }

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
        className="flex h-[46px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3 text-left text-sm text-slate-700"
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
