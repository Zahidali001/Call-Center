"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BadgeCheck,
  BarChart3,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  PhoneCall,
  PhoneMissed,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { ProjectFilterBar } from "../components/ProjectFilterBar";
import { PublicationStatusNotice } from "../components/PublicationStatusNotice";
import { useProjectContext } from "../components/ProjectContext";
import { intersectBaCodes, useProjectScopeBaCodes } from "../components/useProjectScopeBaCodes";

type DashboardBreakdownRow = {
  ba_code: string | null;
  total_contacts: number | string | null;
  called: number | string | null;
  verified: number | string | null;
  answered: number | string | null;
  not_answered: number | string | null;
  not_responding: number | string | null;
  ringing_no_answer: number | string | null;
  invalid_number: number | string | null;
  not_available: number | string | null;
  hangup: number | string | null;
  call_again: number | string | null;
  not_interested: number | string | null;
  other_not_answered: number | string | null;
  answered_verified: number | string | null;
  pack_sale_no: number | string | null;
  respondent_not_verified: number | string | null;
  not_smoker: number | string | null;
  ba_intercepted_no: number | string | null;
  other_answered_issues: number | string | null;
};

type DashboardSnapshot = {
  breakdown: DashboardBreakdownRow[];
  eligible_date_count: number;
};

type FilterState = {
  dateFrom: string;
  dateTo: string;
  baCodes: string[];
  teamCodes: string[];
  resourceType: string;
};

type NotAnsweredBreakdown = {
  notResponding: number;
  ringingNoAnswer: number;
  invalidNumber: number;
  notAvailable: number;
  hangup: number;
  callAgain: number;
  notInterested: number;
  other: number;
};

type AnsweredBreakdown = {
  verified: number;
  packSaleNo: number;
  respondentNotVerified: number;
  notSmoker: number;
  baInterceptedNo: number;
  otherAnsweredIssues: number;
};

type SummaryRow = {
  key: string;
  date: string;
  baCode: string;
  totalContacts: number;
  called: number;
  calledPct: number;
  notAnswered: number;
  notAnsweredPct: number;
  answered: number;
  answeredPct: number;
  verified: number;
  integrity: number;
  integrityAnswered: number;
  notAnsweredBreakdown: NotAnsweredBreakdown;
  answeredBreakdown: AnsweredBreakdown;
};

type SortKey =
  | "date"
  | "baCode"
  | "totalContacts"
  | "called"
  | "calledPct"
  | "notAnswered"
  | "notAnsweredPct"
  | "answered"
  | "answeredPct"
  | "verified"
  | "integrity"
  | "integrityAnswered";

type SortState = {
  key: SortKey;
  direction: "asc" | "desc";
};

type FetchAllRowsProgress = {
  loaded: number;
  total: number | null;
  percent: number;
};

type MetricCardProps = {
  label: string;
  value: number | string;
  subtext?: string;
  icon: React.ReactNode;
};

function getTodayString() {
  const now = new Date();
  const year = now.getFullYear();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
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

function toYMD(date: Date) {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeDate(value?: string | null) {
  const parsed = parseFlexibleDate(value);
  return parsed ? toYMD(parsed) : "";
}

function formatDate(value?: string | null) {
  const parsed = parseFlexibleDate(value);
  if (!parsed) return "-";

  return parsed.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function percentage(part: number, whole: number) {
  if (!whole) return 0;
  return Number(((part / whole) * 100).toFixed(1));
}

function formatIntegrityAnswered(verified: number, answered: number, percent: number) {
  if (verified === 0 && answered === 0) return "";
  return `${percent}%`;
}

function getSortValue(row: SummaryRow, key: SortKey): string | number {
  return row[key];
}


type ResourceAccess = {
  hasAllAccess: boolean;
  resourceTypes: string[];
};

function normalizeResourceType(value: string) {
  return value.trim().toUpperCase();
}

function parseResourceTypeAccess(value: string | null): ResourceAccess {
  if (!value?.trim()) {
    return { hasAllAccess: true, resourceTypes: [] };
  }

  let rawValues: string[] = [];

  try {
    const parsed = JSON.parse(value);
    rawValues = Array.isArray(parsed) ? parsed.map(String) : [String(parsed)];
  } catch {
    rawValues = value
      .replace(/[\[\]{}"]/g, "")
      .split(/[,;|]/);
  }

  const resourceTypes = Array.from(
    new Set(rawValues.map(normalizeResourceType).filter(Boolean))
  );

  if (resourceTypes.includes("ALL")) {
    return { hasAllAccess: true, resourceTypes: [] };
  }

  return { hasAllAccess: false, resourceTypes };
}

function getDefaultResourceType(
  hasAllAccess: boolean,
  allowedResourceTypes: string[]
) {
  return hasAllAccess || allowedResourceTypes.length > 1
    ? "ALL"
    : allowedResourceTypes[0] || "ALL";
}

function getEffectiveResourceTypes(
  selectedResourceType: string,
  hasAllAccess: boolean,
  allowedResourceTypes: string[]
) {
  if (selectedResourceType !== "ALL") {
    return [selectedResourceType];
  }

  return hasAllAccess ? [] : allowedResourceTypes;
}

export default function BAWisePerformancePage() {
  const { selection, setResourceTypeCode } = useProjectContext();
  const today = useMemo(() => getTodayString(), []);

  const [filters, setFilters] = useState<FilterState>({
    dateFrom: "",
    dateTo: "",
    baCodes: [],
    teamCodes: [],
    resourceType: "ALL",
  });
  const [dateToConfirmed, setDateToConfirmed] = useState(false);
  const [hasAllResourceAccess, setHasAllResourceAccess] = useState(true);
  const [allowedResourceTypes, setAllowedResourceTypes] = useState<string[]>([]);
const [resourceTypeOptions, setResourceTypeOptions] = useState<string[]>([]);
  const [sessionReady, setSessionReady] = useState(false);
  const [rows, setRows] = useState<SummaryRow[]>([]);
  const [allBaOptions, setAllBaOptions] = useState<string[]>([]);
  const [teamCodeOptions, setTeamCodeOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingProgress, setLoadingProgress] = useState({
    percent: 0,
    label: "Starting...",
  });
  const [errorMessage, setErrorMessage] = useState("");
  const [expandedKeys, setExpandedKeys] = useState<string[]>([]);
  const [sortState, setSortState] = useState<SortState>({
    key: "date",
    direction: "desc",
  });
  const projectScopeFilter = useProjectScopeBaCodes({ dateFrom: dateToConfirmed ? (filters.dateFrom || null) : null, dateTo: dateToConfirmed ? (filters.dateTo || null) : null });
  const hasLoadedRef = useRef(false);
  const latestRequestIdRef = useRef(0);

  async function loadAllBACodes(dateFrom: string, dateTo: string) {
    try {
      const data = await fetchAllRows<{ ba_code: string | null }>(
        supabase
          .from("contacts_master")
          .select("ba_code")
          .not("ba_code", "is", null)
          .gte("record_date", dateFrom)
          .lte("record_date", dateTo)
          .order("id", { ascending: true })
      );

      const options = Array.from(
        new Set(data.map((item) => item.ba_code?.trim()).filter(Boolean))
      ).sort() as string[];

      setAllBaOptions(options);
    } catch (error) {
      console.error("Failed to load BA code options:", error);
      setAllBaOptions([]);
    }
  }

async function fetchAllRows<T>(
  queryBuilder: any,
  onProgress?: (progress: FetchAllRowsProgress) => void
) {
  const pageSize = 1000;
  let from = 0;
  let allRows: T[] = [];
  let totalCount: number | null = null;
  let pageNumber = 0;

  while (true) {
    const { data, error, count } = await queryBuilder.range(
      from,
      from + pageSize - 1
    );

    if (error) throw error;

    if (typeof count === "number") {
      totalCount = count;
    }

    const rows = (data as T[]) || [];
    allRows.push(...rows);
    pageNumber += 1;

    const percent = totalCount
      ? Math.min(100, Math.round((allRows.length / totalCount) * 100))
      : rows.length < pageSize
        ? 100
        : Math.min(95, pageNumber * 10);

    onProgress?.({
      loaded: allRows.length,
      total: totalCount,
      percent,
    });

    if (rows.length < pageSize) break;

    from += pageSize;
  }

  return allRows;
}
  
  async function loadResourceTypes() {
    try {
      const { data, error } = await supabase
        .from("resource_type_options")
        .select("resource_type")
        .order("resource_type", { ascending: true });
      if (error) throw error;

      const rows = (data ?? []) as { resource_type: string | null }[];

      const options = Array.from(
        new Set(rows.map((item) => item.resource_type?.trim()).filter(Boolean))
      ).sort() as string[];

      setResourceTypeOptions(options);
    } catch (error) {
      console.error("Failed to load resource type options:", error);
      setResourceTypeOptions([]);
    }
  }

  async function loadTeamCodes(dateFrom: string, dateTo: string) {
    try {
      const data = await fetchAllRows<{ team_code: string | null }>(
        supabase
          .from("contacts_master")
          .select("team_code")
          .not("team_code", "is", null)
          .eq("resource_type", "BA")
          .gte("record_date", dateFrom)
          .lte("record_date", dateTo)
          .order("id", { ascending: true })
      );

      const options = Array.from(new Set(data.map((item) => item.team_code?.trim()).filter(Boolean))).sort() as string[];

      setTeamCodeOptions(options);
    } catch (error) {
      console.error("Failed to load team code options:", error);
      setTeamCodeOptions([]);
    }
  }

  async function loadPerformanceData() {
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      setRows([]);
      setLoading(false);
      return;
    }
    if (!projectScopeFilter.ready) {
      setLoading(true);
       setLoadingProgress({ percent: 8, label: "Getting your selections ready..." });
      return;
    }
    if (projectScopeFilter.error) {
      setRows([]);
      setLoading(false);
      setErrorMessage(projectScopeFilter.error);
      return;
    }
    const requestId = latestRequestIdRef.current + 1;
    latestRequestIdRef.current = requestId;

    try {
      setLoading(true);
       setLoadingProgress({ percent: 5, label: "Getting your performance view ready..." });
      setErrorMessage("");
      setExpandedKeys([]);

       setLoadingProgress({ percent: 15, label: "Loading published performance totals..." });

      const selectedProjectResource = selection.resourceTypeCode || filters.resourceType;
      const effectiveResourceTypes = getEffectiveResourceTypes(
        selectedProjectResource,
        hasAllResourceAccess,
        allowedResourceTypes
      );

      if (!hasAllResourceAccess && effectiveResourceTypes.length === 0) {
        throw new Error("No resource type access is configured for this account.");
      }

      const effectiveBaCodes = intersectBaCodes(
        filters.baCodes.map((code) => code.trim().toUpperCase()),
        projectScopeFilter.baCodes.map((code) => code.trim().toUpperCase()),
        projectScopeFilter.active
      );
      if (projectScopeFilter.active && effectiveBaCodes.length === 0) {
        setRows([]);
        setLoading(false);
        return;
      }
      const beatProjectSelected =
        (["X", "PX"].includes(String(selection.phaseCode ?? "").trim().toUpperCase()) &&
          String(selection.territoryCode ?? "").trim().toUpperCase() === "RWP") ||
        selectedProjectResource === "BEAT";
      const summaryResourceTypes = projectScopeFilter.active
        ? ["ALL"]
        : selectedProjectResource === "ALL" && hasAllResourceAccess
          ? ["ALL"]
          : effectiveResourceTypes;

      const { data, error } = await supabase.rpc("get_admin_dashboard_snapshot_v1", {
        p_date_from: filters.dateFrom,
        p_date_to: filters.dateTo,
        p_resource_types: summaryResourceTypes,
        p_ba_codes: effectiveBaCodes.length > 0 ? effectiveBaCodes : null,
        p_team_codes:
          selectedProjectResource === "BA" && filters.teamCodes.length > 0
            ? filters.teamCodes
            : null,
        p_report_scope: beatProjectSelected ? "beat" : "regular",
      });

      if (error) throw error;
      if (requestId !== latestRequestIdRef.current) return;

      const snapshot = data as DashboardSnapshot | null;
      if (!snapshot || !Array.isArray(snapshot.breakdown)) {
        throw new Error("The performance report returned an invalid snapshot.");
      }
      if (Number(snapshot.eligible_date_count) === 0) {
        setRows([]);
        setLoadingProgress({ percent: 100, label: "No published reports in this range." });
        return;
      }

      setLoadingProgress({ percent: 92, label: "Putting your summary together..." });
      const nextRows: SummaryRow[] = snapshot.breakdown.map((item) => {
        const baCode = (item.ba_code || "No BA").trim();
        const totalContacts = Number(item.total_contacts || 0);
        const called = Number(item.called || 0);
        const answered = Number(item.answered || 0);
        const verified = Number(item.verified || 0);
        const answeredVerified = Number(item.answered_verified || 0);
        const notAnswered = Number(item.not_answered || 0);

        return {
          key: baCode,
          date: "",
          baCode,
          totalContacts,
          called,
          calledPct: percentage(called, totalContacts),
          notAnswered,
          notAnsweredPct: percentage(notAnswered, called),
          answered,
          answeredPct: percentage(answered, called),
          verified,
          integrity: percentage(verified, called),
          integrityAnswered: percentage(answeredVerified, answered),
          notAnsweredBreakdown: {
            notResponding: Number(item.not_responding || 0),
            ringingNoAnswer: Number(item.ringing_no_answer || 0),
            invalidNumber: Number(item.invalid_number || 0),
            notAvailable: Number(item.not_available || 0),
            hangup: Number(item.hangup || 0),
            callAgain: Number(item.call_again || 0),
            notInterested: Number(item.not_interested || 0),
            other: Number(item.other_not_answered || 0),
          },
          answeredBreakdown: {
            verified: answeredVerified,
            packSaleNo: Number(item.pack_sale_no || 0),
            respondentNotVerified: Number(item.respondent_not_verified || 0),
            notSmoker: Number(item.not_smoker || 0),
            baInterceptedNo: Number(item.ba_intercepted_no || 0),
            otherAnsweredIssues: Number(item.other_answered_issues || 0),
          },
        };
      });

      if (requestId !== latestRequestIdRef.current) return;
      setLoadingProgress({ percent: 100, label: "Your performance view is ready." });
      setRows(nextRows);
    } catch (error: any) {
      if (requestId !== latestRequestIdRef.current) return;

      console.error("BA wise performance fetch failed:", error);
      setRows([]);
      setErrorMessage(error?.message || "Failed to load BA wise performance data.");
    } finally {
      if (requestId === latestRequestIdRef.current) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    if (hasLoadedRef.current) return;
    hasLoadedRef.current = true;
  }, []);

  useEffect(() => {
    const savedAccess =
      typeof window !== "undefined"
        ? sessionStorage.getItem("admin_resource_type_access")
        : null;

    const access = parseResourceTypeAccess(savedAccess);
    const defaultResourceType = getDefaultResourceType(
      access.hasAllAccess,
      access.resourceTypes
    );

    setHasAllResourceAccess(access.hasAllAccess);
    setAllowedResourceTypes(access.resourceTypes);

    setFilters((prev) => ({
      ...prev,
      resourceType: defaultResourceType,
      baCodes: [],
      teamCodes: defaultResourceType === "BA" ? prev.teamCodes : [],
    }));

    setSessionReady(true);
  }, []);

  useEffect(() => {
    if (!sessionReady) return;
    const nextResourceType =
      selection.resourceTypeCode ||
      getDefaultResourceType(hasAllResourceAccess, allowedResourceTypes);

    setFilters((prev) => {
      if (prev.resourceType === nextResourceType) return prev;
      return {
        ...prev,
        resourceType: nextResourceType,
        baCodes: [],
        teamCodes: [],
      };
    });
  }, [
    selection.resourceTypeCode,
    sessionReady,
    hasAllResourceAccess,
    allowedResourceTypes,
  ]);

  useEffect(() => {
    if (filters.resourceType !== "BA" && filters.teamCodes.length > 0) {
      setFilters((prev) => ({
        ...prev,
        teamCodes: [],
      }));
    }
  }, [filters.resourceType, filters.teamCodes.length]);

  useEffect(() => {
    if (!sessionReady || !dateToConfirmed || !filters.dateFrom || !filters.dateTo) {
      setAllBaOptions([]);
      setTeamCodeOptions([]);
      return;
    }
    void loadAllBACodes(filters.dateFrom, filters.dateTo);
    void loadTeamCodes(filters.dateFrom, filters.dateTo);
    void loadResourceTypes();
  }, [sessionReady, dateToConfirmed, filters.dateFrom, filters.dateTo]);

  useEffect(() => {
    if (!projectScopeFilter.active || !projectScopeFilter.ready) return;
    const allowed = new Set(projectScopeFilter.baCodes);
    setFilters((prev) => {
      const nextBaCodes = prev.baCodes.filter((code) => allowed.has(code));
      return nextBaCodes.length === prev.baCodes.length
        ? prev
        : { ...prev, baCodes: nextBaCodes };
    });
  }, [
    projectScopeFilter.active,
    projectScopeFilter.ready,
    projectScopeFilter.baCodes,
  ]);

  useEffect(() => {
    if (!hasLoadedRef.current || !sessionReady) return;
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      latestRequestIdRef.current += 1;
      setRows([]);
      setLoading(false);
      return;
    }
    if (!projectScopeFilter.ready) {
      latestRequestIdRef.current += 1;
      setLoading(true);
       setLoadingProgress({ percent: 8, label: "Getting your selections ready..." });
      return;
    }
    if (projectScopeFilter.error) {
      latestRequestIdRef.current += 1;
      setRows([]);
      setLoading(false);
      setErrorMessage(projectScopeFilter.error);
      return;
    }
    void loadPerformanceData();
  }, [
    filters,
    sessionReady,
    dateToConfirmed,
    projectScopeFilter.active,
    projectScopeFilter.ready,
    projectScopeFilter.baCodes,
    projectScopeFilter.error,
  ]);

  const visibleResourceTypeOptions = useMemo(() => {
    const options = hasAllResourceAccess
      ? resourceTypeOptions
      : allowedResourceTypes;

    return Array.from(
      new Set(options.map(normalizeResourceType).filter(Boolean))
    ).sort();
  }, [hasAllResourceAccess, resourceTypeOptions, allowedResourceTypes]);

  const canSelectAllResources =
    hasAllResourceAccess || allowedResourceTypes.length > 1;

  const resourceTypeSelectDisabled =
    !hasAllResourceAccess && allowedResourceTypes.length <= 1;

  const filteredBaOptions = useMemo(() => {
    let options = allBaOptions;

    if (projectScopeFilter.active && projectScopeFilter.ready) {
      const scopedCodes = new Set(projectScopeFilter.baCodes);
      options = options.filter((code) => scopedCodes.has(code));
    }

    if (filters.resourceType === "ALL") return options;

    return options.filter((code) =>
      code.toUpperCase().startsWith(filters.resourceType)
    );
  }, [
    allBaOptions,
    filters.resourceType,
    projectScopeFilter.active,
    projectScopeFilter.ready,
    projectScopeFilter.baCodes,
  ]);
  const totals = useMemo(() => {
    return rows.reduce(
      (acc, row) => {
        acc.totalContacts += row.totalContacts;
        acc.called += row.called;
        acc.notAnswered += row.notAnswered;
        acc.answered += row.answered;
        acc.verified += row.verified;
        acc.answeredVerified += row.answeredBreakdown.verified;
        return acc;
      },
      {
        totalContacts: 0,
        called: 0,
        notAnswered: 0,
        answered: 0,
        verified: 0,
        answeredVerified: 0,
      }
    );
  }, [rows]);

  const overallIntegrity = useMemo(
    () => percentage(totals.verified, totals.called),
    [totals.verified, totals.called]
  );

  const overallIntegrityAnswered = useMemo(
    () => percentage(totals.answeredVerified, totals.answered),
    [totals.answeredVerified, totals.answered]
  );

  const sortedRows = useMemo(() => {
    const cloned = [...rows];
    const { key, direction } = sortState;
    const factor = direction === "asc" ? 1 : -1;

    cloned.sort((a, b) => {
      const aValue = getSortValue(a, key);
      const bValue = getSortValue(b, key);

      if (typeof aValue === "number" && typeof bValue === "number") {
        return (aValue - bValue) * factor;
      }

      return (
        String(aValue).localeCompare(String(bValue), undefined, {
          numeric: true,
          sensitivity: "base",
        }) * factor
      );
    });

    return cloned;
  }, [rows, sortState]);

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
      baCodes: [],
      teamCodes: [],
      resourceType: getDefaultResourceType(
        hasAllResourceAccess,
        allowedResourceTypes
      ),
    });
    setExpandedKeys([]);
  }

  function toggleExpanded(key: string) {
    setExpandedKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  }

  function handleSort(key: SortKey) {
    setSortState((prev) => {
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

  function renderSortIcon(key: SortKey) {
    if (sortState.key !== key) {
      return <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />;
    }

    return sortState.direction === "asc" ? (
      <ArrowUp className="h-3.5 w-3.5 text-slate-700" />
    ) : (
      <ArrowDown className="h-3.5 w-3.5 text-slate-700" />
    );
  }

  return (
    <div className="min-h-screen space-y-6 bg-[radial-gradient(circle_at_top_right,rgba(37,99,235,0.08),transparent_28%),#f4f7fc] px-1 py-3">
      {loading ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#07132f]/45 px-4 backdrop-blur-md" role="status" aria-live="polite">
          <div className="relative w-full max-w-[430px] overflow-hidden rounded-[30px] border border-white/70 bg-[#f8fbff] shadow-[0_24px_80px_rgba(15,28,56,0.28)]">
            <div className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-cyan-300/20 blur-3xl" />
            <div className="relative overflow-hidden bg-gradient-to-br from-[#0b1735] via-[#123b85] to-[#1759ec] px-6 py-6 text-white">
              <div className="absolute -right-12 -top-16 h-40 w-40 rounded-full border border-white/10 bg-white/5" />
              <div className="relative flex items-center gap-4">
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-white/20 bg-white/10 shadow-lg shadow-blue-950/25">
                  <RefreshCw className="h-6 w-6 animate-spin" />
                </div>
                <div>
                  <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-blue-200">Just a moment</p>
                  <h2 className="mt-1 text-xl font-black tracking-tight">Preparing your performance view</h2>
                </div>
              </div>
            </div>
            <div className="relative space-y-5 px-6 py-6">
              <div className="flex items-center justify-between text-xs font-extrabold text-[#34445f]">
                <span>Getting your view ready</span>
                <span className="text-blue-700">{loadingProgress.percent}%</span>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-blue-100/80 p-0.5">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] transition-[width] duration-300 ease-out"
                  style={{ width: `${loadingProgress.percent}%` }}
                />
              </div>
              <p className="text-sm leading-6 text-slate-600">We are organizing the selected dates and performance details.</p>
              <div className="flex items-center gap-2 rounded-2xl border border-blue-100 bg-blue-50/70 px-3.5 py-3 text-xs font-semibold text-blue-800">
                <span className="h-2 w-2 animate-pulse rounded-full bg-blue-600" />
                Almost there. Your results will appear shortly.
              </div>
            </div>
          </div>
        </div>
      ) : null}
      <PublicationStatusNotice
        dateFrom={filters.dateFrom}
        dateTo={filters.dateTo}
        enabled={dateToConfirmed}
      />
      <ProjectFilterBar />

       <section className="rounded-3xl border border-blue-100 bg-gradient-to-br from-white via-white to-blue-50/60 p-5 shadow-[0_12px_35px_rgba(15,28,56,0.07)] backdrop-blur">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-flow-col xl:grid-cols-none xl:auto-cols-fr">
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Date From
            </label>
            <div className="relative">
              <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input
                type="date"
                value={filters.dateFrom}
onChange={(e) => handleDateFromChange(e.target.value)}
                className="w-full h-11 rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Date To
            </label>
            <div className="relative">
              <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input
                type="date"
min={filters.dateFrom || undefined}
disabled={!filters.dateFrom}
value={filters.dateTo}
onChange={(e) => handleDateToChange(e.target.value)}

                className="w-full h-11 rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>
          <div className="flex items-end xl:order-last">
            <button
              type="button"
              onClick={applyDateRange}
              disabled={!filters.dateFrom || !filters.dateTo || dateToConfirmed}
               className="h-11 w-full rounded-xl bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] px-4 text-sm font-bold text-white shadow-lg shadow-blue-200 transition hover:-translate-y-0.5 hover:shadow-xl disabled:cursor-not-allowed disabled:from-slate-200 disabled:via-slate-200 disabled:to-slate-200 disabled:text-slate-500 disabled:shadow-none"
            >
              {dateToConfirmed ? "Loaded" : "Load"}
            </button>
          </div>


          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Resource Type
            </label>
            <select
              value={filters.resourceType}
              disabled={resourceTypeSelectDisabled}
              onChange={(e) => {
                const nextResourceType = e.target.value;
                setResourceTypeCode(
                  nextResourceType === "ALL" ? null : nextResourceType
                );
                setFilters((prev) => ({
                  ...prev,
                  resourceType: nextResourceType,
                  baCodes: [],
                  teamCodes: [],
                }));
              }}
              className={`h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100 ${
                resourceTypeSelectDisabled ? "cursor-not-allowed opacity-70" : ""
              }`}
            >
              {canSelectAllResources ? (
                <option value="ALL">All Resources</option>
              ) : null}
              {visibleResourceTypeOptions.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              BA Code
            </label>
            <MultiSelectBA
              options={filteredBaOptions}
              selected={filters.baCodes}
              onChange={(next) =>
                setFilters((prev) => ({ ...prev, baCodes: next }))
              }
              placeholder="All BAs"
              searchPlaceholder="Search BA code..."
              selectAllLabel="Select All BAs"
              emptyMessage="No BA code found"
            />
          </div>

          {filters.resourceType === "BA" ? (
            <div>
              <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                Team Code
              </label>
              <MultiSelectBA
                options={teamCodeOptions}
                selected={filters.teamCodes}
                onChange={(next) =>
                  setFilters((prev) => ({ ...prev, teamCodes: next }))
                }
                placeholder="All Teams"
                searchPlaceholder="Search team code..."
                selectAllLabel="Select All Teams"
                emptyMessage="No team code found"
              />
            </div>
          ) : null}

          <div className="flex items-end">
            <button
              type="button"
              onClick={() => void loadPerformanceData()}
              disabled={
                loading ||
                !dateToConfirmed ||
                !projectScopeFilter.ready ||
                Boolean(projectScopeFilter.error)
              }
               className="inline-flex h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] px-4 text-sm font-semibold text-white shadow-md shadow-blue-200 transition hover:-translate-y-0.5 hover:shadow-lg disabled:cursor-not-allowed disabled:from-slate-200 disabled:via-slate-200 disabled:to-slate-200 disabled:text-slate-500 disabled:shadow-none"
            >
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          </div>

          <div className="flex items-end">
            <button
              type="button"
              onClick={resetFilters}
              className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Reset Filters
            </button>
          </div>
        </div>
      </section>

      {errorMessage ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          {errorMessage}
        </div>
      ) : null}

      <section className="overflow-hidden rounded-[28px] border border-blue-100 bg-white shadow-[0_16px_42px_rgba(20,53,105,0.08)]">
        <div className="relative overflow-hidden bg-gradient-to-r from-[#091329] via-[#123b85] to-[#1760ef] px-5 py-5 text-white sm:px-6">
          <div className="pointer-events-none absolute -right-12 -top-20 h-48 w-48 rounded-full border border-white/10 bg-white/5" />
          <div className="relative flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="mb-2 flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.18em] text-cyan-200">
                <BarChart3 className="h-3.5 w-3.5" />
                Performance intelligence
              </div>
              <h2 className="text-2xl font-black tracking-tight">BA Wise Performance</h2>
              <p className="mt-1 text-xs font-medium text-blue-100/80">Compare calling activity, answer quality and integrity by BA.</p>
            </div>
            <div className="rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[10px] font-bold text-blue-100 backdrop-blur">
              {sortedRows.length} BA rows in view
            </div>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-4 bg-[linear-gradient(180deg,#f8fbff_0%,#ffffff_100%)] p-4 sm:grid-cols-2 sm:p-5 xl:grid-cols-7">
          <MetricCard
            label="Total Contacts"
            value={loading ? "..." : totals.totalContacts}
            icon={<Users className="h-4 w-4 text-blue-600" />}
          />
          <MetricCard
            label="Called"
            value={loading ? "..." : totals.called}
            subtext={loading ? "" : `${percentage(totals.called, totals.totalContacts)}% of contacts`}
            icon={<PhoneCall className="h-4 w-4 text-violet-600" />}
          />
          <MetricCard
            label="Not Answered"
            value={loading ? "..." : totals.notAnswered}
            subtext={loading ? "" : `${percentage(totals.notAnswered, totals.called)}% of called`}
            icon={<PhoneMissed className="h-4 w-4 text-amber-600" />}
          />
          <MetricCard
            label="Answered"
            value={loading ? "..." : totals.answered}
            subtext={loading ? "" : `${percentage(totals.answered, totals.called)}% of called`}
            icon={<BarChart3 className="h-4 w-4 text-indigo-600" />}
          />
          <MetricCard
            label="Verified"
            value={loading ? "..." : totals.verified}
            subtext={loading ? "" : `${percentage(totals.answeredVerified, totals.answered)}% of answered`}
            icon={<BadgeCheck className="h-4 w-4 text-emerald-600" />}
          />
          <MetricCard
            label="Integrity (Total Calls)"
            value={loading ? "..." : `${overallIntegrity}%`}
            subtext="Verified / Called"
            icon={<ShieldCheck className="h-4 w-4 text-emerald-600" />}
          />
          <MetricCard
            label="Integrity (Answered Calls)"
            value={loading ? "..." : formatIntegrityAnswered(totals.answeredVerified, totals.answered, overallIntegrityAnswered)}
            subtext="Verified / Answered"
            icon={<BadgeCheck className="h-4 w-4 text-emerald-600" />}
          />
        </div>
      </section>

      <section className="overflow-hidden rounded-[28px] border border-blue-100 bg-white shadow-[0_16px_42px_rgba(20,53,105,0.06)]">
        <div className="mb-3 flex flex-col gap-2 px-4 pt-4 md:flex-row md:items-center md:justify-between sm:px-5 sm:pt-5">
          <div>
            <div className="mb-1 flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.18em] text-blue-700"><span className="h-2 w-2 rounded-full bg-cyan-500" /> Detail view</div>
            <h2 className="text-2xl font-black tracking-tight text-slate-900">Performance table</h2>
            <p className="text-sm font-medium text-slate-500">
              Compact BA-wise funnel with expandable not-answered and answered details
            </p>
          </div>
          <div className="rounded-full border border-blue-100 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700">
            Showing <span className="font-semibold">{sortedRows.length}</span> BA rows
          </div>
        </div>

        <div className="mx-4 mb-4 overflow-x-auto rounded-2xl border border-blue-100 sm:mx-5 sm:mb-5">
          {loading ? (
            <div className="p-6 text-sm text-slate-500">Preparing your performance details...</div>
          ) : sortedRows.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">No BA wise performance data found.</div>
          ) : (
            <table className="min-w-full border-collapse text-[13px]">
              <thead className="bg-slate-50/80">
                <tr className="text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                  <th className="w-[84px] px-2.5 py-2.5">Details</th>
                  
                  <SortableHeader
                    label="BA Code"
                    sortKey="baCode"
                    onSort={handleSort}
                    icon={renderSortIcon("baCode")}
                    className="w-[88px] px-2.5 py-2.5"
                  />
                  <SortableHeader
                    label="Total Contacts"
                    sortKey="totalContacts"
                    onSort={handleSort}
                    icon={renderSortIcon("totalContacts")}
                    className="px-2.5 py-2.5 text-center"
                  />
                  <SortableHeader
                    label="Called"
                    sortKey="called"
                    onSort={handleSort}
                    icon={renderSortIcon("called")}
                    className="px-2.5 py-2.5 text-center"
                  />
                  <SortableHeader
                    label="Called %"
                    sortKey="calledPct"
                    onSort={handleSort}
                    icon={renderSortIcon("calledPct")}
                    className="px-2.5 py-2.5 text-center"
                  />
                  <SortableHeader
                    label="Not Answered"
                    sortKey="notAnswered"
                    onSort={handleSort}
                    icon={renderSortIcon("notAnswered")}
                    className="px-2.5 py-2.5 text-center"
                  />
                  <SortableHeader
                    label="Not Answered %"
                    sortKey="notAnsweredPct"
                    onSort={handleSort}
                    icon={renderSortIcon("notAnsweredPct")}
                    className="px-2.5 py-2.5 text-center"
                  />
                  <SortableHeader
                    label="Answered"
                    sortKey="answered"
                    onSort={handleSort}
                    icon={renderSortIcon("answered")}
                    className="px-2.5 py-2.5 text-center"
                  />
                  <SortableHeader
                    label="Answered %"
                    sortKey="answeredPct"
                    onSort={handleSort}
                    icon={renderSortIcon("answeredPct")}
                    className="px-2.5 py-2.5 text-center"
                  />
                  <SortableHeader
                    label="Verified"
                    sortKey="verified"
                    onSort={handleSort}
                    icon={renderSortIcon("verified")}
                    className="px-2.5 py-2.5 text-center"
                  />
                  <SortableHeader
                    label="Integrity"
                    sortKey="integrity"
                    onSort={handleSort}
                    icon={renderSortIcon("integrity")}
                    className="px-2.5 py-2.5 text-center"
                  />
                  <SortableHeader
                    label="Integrity (Answered Calls)"
                    sortKey="integrityAnswered"
                    onSort={handleSort}
                    icon={renderSortIcon("integrityAnswered")}
                    className="bg-emerald-50 px-2.5 py-2.5 text-center"
                  />
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row) => {
                  const expanded = expandedKeys.includes(row.key);

                  return (
                    <Fragment key={row.key}>
                      <tr className="border-t border-gray-200 hover:bg-gray-50/60">
                        <td className="whitespace-nowrap px-2.5 py-2.5 align-top">
                          <button
                            type="button"
                            onClick={() => toggleExpanded(row.key)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                          >
                            {expanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                            {expanded ? "Hide" : "View"}
                          </button>
                        </td>
                       
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-[12px] font-medium text-gray-900">
                          {row.baCode}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-center text-[12px] text-gray-800">
                          {row.totalContacts}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-center text-[13px] text-gray-800">
                          {row.called}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-center text-[13px] font-semibold text-gray-900">
                          {row.calledPct}%
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-center text-[13px] text-gray-800">
                          {row.notAnswered}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-center text-[13px] text-amber-700">
                          {row.notAnsweredPct}%
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-center text-[13px] text-gray-800">
                          {row.answered}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-center text-[13px] text-blue-700">
                          {row.answeredPct}%
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-center text-[13px] font-semibold text-emerald-700">
                          {row.verified}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-center text-[13px] font-semibold text-slate-900">
                          {row.integrity}%
                        </td>
                        <td className="whitespace-nowrap bg-emerald-50 px-2.5 py-2.5 text-center text-[13px] font-semibold text-emerald-700">
                          {formatIntegrityAnswered(row.answeredBreakdown.verified, row.answered, row.integrityAnswered)}
                        </td>
                      </tr>

                      {expanded ? (
                        <tr className="border-t border-gray-100 bg-slate-50/70">
                          <td colSpan={12} className="px-3 py-3">
                            <div className="grid gap-4 xl:grid-cols-2">
                              <div className="rounded-2xl border bg-white p-4 shadow-sm">
                                <div className="mb-3 flex items-center justify-between">
                                  <div>
                                    <h3 className="text-sm font-semibold text-gray-900">Not Answered Breakdown</h3>
                                    <p className="text-xs text-gray-500">
                                      Count and mix within not-answered calls
                                    </p>
                                  </div>
                                  <div className="rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700">
                                    Total {row.notAnswered}
                                  </div>
                                </div>

                                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                                  <DetailStat
                                    label="Power Off / Out of Range"
                                    value={row.notAnsweredBreakdown.notResponding}
                                    percent={percentage(row.notAnsweredBreakdown.notResponding, row.notAnswered)}
                                  />
                                  <DetailStat
                                    label="Ringing but No Answer"
                                    value={row.notAnsweredBreakdown.ringingNoAnswer}
                                    percent={percentage(row.notAnsweredBreakdown.ringingNoAnswer, row.notAnswered)}
                                  />
                                  <DetailStat
                                    label="Invalid Number"
                                    value={row.notAnsweredBreakdown.invalidNumber}
                                    percent={percentage(row.notAnsweredBreakdown.invalidNumber, row.notAnswered)}
                                  />
                                  <DetailStat
                                    label="Not Available"
                                    value={row.notAnsweredBreakdown.notAvailable}
                                    percent={percentage(row.notAnsweredBreakdown.notAvailable, row.notAnswered)}
                                  />
                                  <DetailStat
                                    label="Hangup"
                                    value={row.notAnsweredBreakdown.hangup}
                                    percent={percentage(row.notAnsweredBreakdown.hangup, row.notAnswered)}
                                  />
                                  <DetailStat
                                    label="Call Again"
                                    value={row.notAnsweredBreakdown.callAgain}
                                    percent={percentage(row.notAnsweredBreakdown.callAgain, row.notAnswered)}
                                  />
                                  <DetailStat
                                    label="Not Interested"
                                    value={row.notAnsweredBreakdown.notInterested}
                                    percent={percentage(row.notAnsweredBreakdown.notInterested, row.notAnswered)}
                                  />
                                  <DetailStat
                                    label="Other"
                                    value={row.notAnsweredBreakdown.other}
                                    percent={percentage(row.notAnsweredBreakdown.other, row.notAnswered)}
                                  />
                                </div>
                              </div>

                              <div className="rounded-2xl border bg-white p-4 shadow-sm">
                                <div className="mb-3 flex items-center justify-between">
                                  <div>
                                    <h3 className="text-sm font-semibold text-gray-900">Answered Breakdown</h3>
                                    <p className="text-xs text-gray-500">
                                      Count and percentage within answered calls
                                    </p>
                                  </div>
                                  <div className="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
                                    Total {row.answered}
                                  </div>
                                </div>

                                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                                  <DetailStat
                                    label="Verified"
                                    value={row.answeredBreakdown.verified}
                                    percent={percentage(row.answeredBreakdown.verified, row.answered)}
                                  />
                                  <DetailStat
                                    label="Pack Sale No"
                                    value={row.answeredBreakdown.packSaleNo}
                                    percent={percentage(row.answeredBreakdown.packSaleNo, row.answered)}
                                  />
                                  <DetailStat
                                    label="Respondent Not Verified"
                                    value={row.answeredBreakdown.respondentNotVerified}
                                    percent={percentage(row.answeredBreakdown.respondentNotVerified, row.answered)}
                                  />
                                  <DetailStat
                                    label="Not Smoker"
                                    value={row.answeredBreakdown.notSmoker}
                                    percent={percentage(row.answeredBreakdown.notSmoker, row.answered)}
                                  />
                                  <DetailStat
                                    label="BA Intercepted No"
                                    value={row.answeredBreakdown.baInterceptedNo}
                                    percent={percentage(row.answeredBreakdown.baInterceptedNo, row.answered)}
                                  />
                                  <DetailStat
                                    label="Other Answered Issues"
                                    value={row.answeredBreakdown.otherAnsweredIssues}
                                    percent={percentage(row.answeredBreakdown.otherAnsweredIssues, row.answered)}
                                  />
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}

function MetricCard({ label, value, subtext, icon }: MetricCardProps) {
  return (
    <div className="portal-metric-card group p-5">
       <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
           <p className="min-h-[28px] text-[10px] font-black uppercase leading-[1.45] tracking-[0.11em] text-[#697b98]">
            {label}
          </p>
           <div className="mt-2 text-4xl font-black leading-none tracking-tight text-[#101a31]">
            {value}
          </div>
          {subtext ? (
             <p className="mt-3 border-t border-[#e5edf7] pt-2.5 text-[10px] font-semibold text-[#8a9ab1]">{subtext}</p>
          ) : null}
        </div>
          <div className="portal-metric-icon flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">{icon}</div>
      </div>
    </div>
  );
}

type DetailStatProps = {
  label: string;
  value: number;
  percent: number;
};

function DetailStat({ label, value, percent }: DetailStatProps) {
  return (
    <div className="portal-metric-card portal-metric-card--compact px-4 py-3">
      <div className="text-xs font-semibold text-slate-500">{label}</div>
      <div className="mt-2 flex items-end justify-between gap-2">
        <span className="text-2xl font-bold tracking-tight text-slate-900">{value}</span>
        <span className="text-xs font-semibold text-slate-500">{percent}%</span>
      </div>
    </div>
  );
}

type SortableHeaderProps = {
  label: string;
  sortKey: SortKey;
  onSort: (key: SortKey) => void;
  icon: React.ReactNode;
  className?: string;
};

function SortableHeader({
  label,
  sortKey,
  onSort,
  icon,
  className = "",
}: SortableHeaderProps) {
  return (
    <th className={className}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="inline-flex w-full items-start justify-between gap-1 text-left text-[12px] font-semibold uppercase tracking-wide text-gray-600"
      >
        <span className="whitespace-pre-line leading-4">{label}</span>
        {icon}
      </button>
    </th>
  );
}

type MultiSelectBAProps = {
  options: string[];
  selected: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  selectAllLabel?: string;
  emptyMessage?: string;
};

function MultiSelectBA({
  options,
  selected,
  onChange,
  placeholder = "All",
  searchPlaceholder = "Search...",
  selectAllLabel = "Select All",
  emptyMessage = "No option found",
}: MultiSelectBAProps) {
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
    if (selected.length === 0) return placeholder;
    if (allSelected) return `${placeholder} selected`;
    if (selected.length === 1) return selected[0];
    return `${selected.length} selected`;
  }, [selected, allSelected, placeholder]);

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
        className="flex h-[46px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3 text-left text-sm text-slate-700 outline-none transition hover:bg-white focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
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
        <div className="absolute z-[120] mt-2 w-full rounded-2xl border border-slate-200 bg-white p-2 shadow-lg">
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <label className="mb-2 flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium hover:bg-gray-50">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              className="h-4 w-4 rounded border-gray-300"
            />
            <span>{selectAllLabel}</span>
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
              <div className="px-3 py-2 text-sm text-gray-500">{emptyMessage}</div>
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
