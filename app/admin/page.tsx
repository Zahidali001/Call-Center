"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  BadgeCheck,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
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
import { getErrorMessage } from "@/lib/request-timeout";
import { ProjectFilterBar } from "./components/ProjectFilterBar";
import { PublicationStatusNotice } from "./components/PublicationStatusNotice";
import { useProjectContext } from "./components/ProjectContext";
import { intersectBaCodes, useProjectScopeBaCodes } from "./components/useProjectScopeBaCodes";

type LatestStatusRow = {
  id: number;
  record_date: string | null;
  ba_code: string | null;
  team_code: string | null;
  resource_type: string | null;
  customer_name: string | null;
  contact_number: string | null;
  latest_call_status: "Called" | "Not Called" | null;
  latest_verification_status: "Verified" | "Not Verified" | null;
  latest_dialing_result: string | null;
  latest_respondent_verified: boolean | null;
  latest_is_smoker: boolean | null;
  latest_ba_intercepted: boolean | null;
  latest_pack_sale_done: boolean | null;
};

type DashboardBreakdownRpc = {
  ba_code: string | null;
  total_contacts: number;
  called: number;
  verified: number;
  answered: number;
  not_answered: number;
  not_responding: number;
  ringing_no_answer: number;
  invalid_number: number;
  not_available: number;
  hangup: number;
  call_again: number;
  not_interested: number;
  other_not_answered: number;
  answered_verified: number;
  pack_sale_no: number;
  respondent_not_verified: number;
  not_smoker: number;
  ba_intercepted_no: number;
  other_answered_issues: number;
};

type DashboardSummaryRpc = {
  total_contacts: number;
  total_called: number;
  total_verified: number;
  not_verified: number;
  pending: number;
  total_call_attempts: number;
  answered: number;
  ringing_no_answer: number;
  invalid_number: number;
  not_responding: number;
  call_again: number;
  not_available: number;
  not_interested: number;
  hangup: number;
  active_resources: number;
  active_resources_tmr: number;
  active_resources_ba: number;
  avg_active_resources_per_day: number;
  avg_active_resources_per_day_tmr: number;
  avg_active_resources_per_day_ba: number;
  total_man_days: number;
  total_man_days_tmr: number;
  total_man_days_ba: number;
};

type DashboardSnapshotRpc = {
  summary: DashboardSummaryRpc;
  breakdown: DashboardBreakdownRpc[];
  eligible_date_count: number;
};

type DashboardStats = {
  totalContacts: number;
  totalCalled: number;
  totalVerified: number;
  calledPercentage: number;
  integrity: number;
  integrityAnswered: number;
  verified: number;
  notVerified: number;
  pending: number;
  totalCallAttempts: number;
  productiveCalls: number;
  averageProductiveCalls: number;
  activeResources: number;
  avgActiveResourcesPerDay: number;
  avgActiveResourcesPerDayTMR: number;
  avgActiveResourcesPerDayBA: number;
  totalManDays: number;
  totalManDaysTMR: number;
  totalManDaysBA: number;
  verificationRate: number;
  pendingRate: number;
  answered: number;
  answeredVerified: number;
  ringingNoAnswer: number;
  invalidNumber: number;
  notResponding: number;
  callAgain: number;
  notAvailable: number;
  notInterested: number;
  hangup: number;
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

type BARankingRow = {
  key: string;
  baCode: string;
  totalContacts: number;
  called: number;
  verified: number;
  integrity: number;
  integrityAnswered: number;
  notAnswered: number;
  answered: number;
  notAnsweredBreakdown: NotAnsweredBreakdown;
  answeredBreakdown: AnsweredBreakdown;
};
type OverallSummaryRow = {
  key: string;
  label: string;
  totalContacts: number;
  called: number;
  verified: number;
  integrity: number;
  integrityAnswered: number;
  notAnswered: number;
  answered: number;
  notAnsweredBreakdown: NotAnsweredBreakdown;
  answeredBreakdown: AnsweredBreakdown;
};

const initialNotAnsweredBreakdown = (): NotAnsweredBreakdown => ({
  notResponding: 0,
  ringingNoAnswer: 0,
  invalidNumber: 0,
  notAvailable: 0,
  hangup: 0,
  callAgain: 0,
  notInterested: 0,
  other: 0,
});

const initialAnsweredBreakdown = (): AnsweredBreakdown => ({
  verified: 0,
  packSaleNo: 0,
  respondentNotVerified: 0,
  notSmoker: 0,
  baInterceptedNo: 0,
  otherAnsweredIssues: 0,
});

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

export default function AdminPage() {
  const { selection, reset: resetProjectSelection } = useProjectContext();
const [filters, setFilters] = useState<FilterState>({
  dateFrom: "",
  dateTo: "",
  baCodes: [],
  teamCodes: [],
  resourceType: "ALL",
});
const [dateToConfirmed, setDateToConfirmed] = useState(false);

  const projectScopeFilter = useProjectScopeBaCodes({ dateFrom: dateToConfirmed ? (filters.dateFrom || null) : null, dateTo: dateToConfirmed ? (filters.dateTo || null) : null });


const [hasAllResourceAccess, setHasAllResourceAccess] = useState(true);
const [allowedResourceTypes, setAllowedResourceTypes] = useState<string[]>([]);
const [resourceTypeOptions, setResourceTypeOptions] = useState<string[]>([]);
const [sessionReady, setSessionReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState({
    percent: 0,
    label: "Starting...",
  });
  const [statusRows, setStatusRows] = useState<LatestStatusRow[]>([]);
  const [dashboardBreakdownRows, setDashboardBreakdownRows] = useState<DashboardBreakdownRpc[]>([]);
  const [allBaOptions, setAllBaOptions] = useState<string[]>([]);
  const [teamCodeOptions, setTeamCodeOptions] = useState<string[]>([]);
  const [totalCallAttempts, setTotalCallAttempts] = useState(0);
  const [dashboardSummary, setDashboardSummary] =
  useState<DashboardSummaryRpc | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [expandedRankingKeys, setExpandedRankingKeys] = useState<string[]>([]);
  const hasLoadedRef = useRef(false);
  const latestRequestIdRef = useRef(0);
  const dashboardAbortControllerRef = useRef<AbortController | null>(null);
  const previousProjectSelectionRef = useRef("");
 const loadDashboardData = async () => {
  if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
    latestRequestIdRef.current += 1;
    setDashboardSummary(null);
    setStatusRows([]);
    setDashboardBreakdownRows([]);
    setErrorMessage("");
    setLoading(false);
    return;
  }

  if (!projectScopeFilter.ready) {
    setLoading(true);
    setLoadingProgress({ percent: 8, label: "Getting your selections ready..." });
    return;
  }

  if (projectScopeFilter.error) {
    latestRequestIdRef.current += 1;
    setDashboardSummary(null);
    setStatusRows([]);
    setDashboardBreakdownRows([]);
    setErrorMessage(`Project filter error: ${projectScopeFilter.error}`);
    setLoading(false);
    return;
  }

  const requestId = latestRequestIdRef.current + 1;
  latestRequestIdRef.current = requestId;
  dashboardAbortControllerRef.current?.abort();
  const controller = new AbortController();
  dashboardAbortControllerRef.current = controller;

  try {
    setLoading(true);
    setLoadingProgress({ percent: 5, label: "Getting your dashboard ready..." });
    setErrorMessage("");
    setExpandedRankingKeys([]);

    setLoadingProgress({ percent: 15, label: "Finding the latest activity..." });

const selectedProjectResource = selection.resourceTypeCode || filters.resourceType;
const effectiveResourceTypes = getEffectiveResourceTypes(
  selectedProjectResource,
  hasAllResourceAccess,
  allowedResourceTypes
);

const effectiveBaCodes = intersectBaCodes(
  filters.baCodes.map((code) => code.trim().toUpperCase()),
  projectScopeFilter.baCodes.map((code) => code.trim().toUpperCase()),
  projectScopeFilter.active
);
if (projectScopeFilter.active && effectiveBaCodes.length === 0) {
  setDashboardSummary(null);
  setStatusRows([]);
  setDashboardBreakdownRows([]);
  setErrorMessage(
    "No active BA mapping exists for the selected Phase, territory, resource and date range. Check Project Management effective dates."
  );
   setLoadingProgress({ percent: 100, label: "No matching activity was found." });
  setLoading(false);
  return;
}

if (!hasAllResourceAccess && effectiveResourceTypes.length === 0) {
  throw new Error("No resource type access is configured for this account.");
}

// When a Project Master scope is active, BA codes are the authoritative
// historical classification. Do not re-filter those contacts by the legacy
// contacts_master.resource_type value (Phase 2 KHI was temporarily stored as TMR in LIVE).
let summaryResourceTypes = projectScopeFilter.active
  ? ["ALL"]
  : selectedProjectResource === "ALL" && hasAllResourceAccess
    ? ["ALL"]
    : effectiveResourceTypes;

const beatProjectSelected =
  (["X", "PX"].includes(String(selection.phaseCode ?? "").trim().toUpperCase()) &&
    String(selection.territoryCode ?? "").trim().toUpperCase() === "RWP") ||
  selectedProjectResource === "BEAT";
const reportScope = beatProjectSelected ? "beat" : "regular";
  const { data: publicationRows, error: publicationError } = await supabase
    .from("report_publications")
  .select("record_date")
  .eq("report_scope", reportScope)
  .eq("status", "published")
    .gte("record_date", filters.dateFrom)
    .lte("record_date", filters.dateTo)
    .order("record_date", { ascending: true })
    .abortSignal(controller.signal);

if (publicationError) throw publicationError;

const publishedDates = Array.from(
  new Set((publicationRows ?? []).map((row) => String(row.record_date)))
);

if (publishedDates.length === 0) {
  setDashboardSummary(null);
  setStatusRows([]);
  setDashboardBreakdownRows([]);
  setLoadingProgress({
    percent: 100,
    label: "No published dates in the selected range.",
  });
  setLoading(false);
  return;
}

setLoadingProgress({
  percent: 45,
  label: `Loading totals for ${publishedDates.length} published date${publishedDates.length === 1 ? "" : "s"}...`,
});

const { data: dashboardSnapshotData, error: dashboardSnapshotError } = await supabase
  .rpc("get_admin_dashboard_snapshot_v1", {
    p_date_from: filters.dateFrom,
    p_date_to: filters.dateTo,
    p_resource_types: summaryResourceTypes,
    p_ba_codes: effectiveBaCodes.length > 0 ? effectiveBaCodes : null,
    p_team_codes:
      selectedProjectResource === "BA" && filters.teamCodes.length > 0
        ? filters.teamCodes
        : null,
    p_report_scope: reportScope,
  })
  .abortSignal(controller.signal);
if (dashboardSnapshotError) throw dashboardSnapshotError;

const dashboardSnapshot = dashboardSnapshotData as DashboardSnapshotRpc | null;
if (!dashboardSnapshot?.summary || !Array.isArray(dashboardSnapshot.breakdown)) {
  throw new Error("The dashboard returned an invalid summary snapshot.");
}

if (Number(dashboardSnapshot.eligible_date_count) === 0) {
  setDashboardSummary(null);
  setStatusRows([]);
  setDashboardBreakdownRows([]);
  setLoadingProgress({ percent: 100, label: "No matching published reports were found." });
  setLoading(false);
  return;
}

const mergedSummary = dashboardSnapshot.summary;
const mergedBreakdownRows = dashboardSnapshot.breakdown;

if (requestId !== latestRequestIdRef.current) return;
setLoadingProgress({ percent: 85, label: "Finalizing dashboard..." });

    setDashboardSummary(mergedSummary);
    setDashboardBreakdownRows(mergedBreakdownRows);
    setStatusRows([]);
 setLoadingProgress({ percent: 100, label: "Your dashboard is ready." });
  } catch (error: any) {
    if (requestId !== latestRequestIdRef.current) {
      controller.abort();
      return;
    }
    controller.abort();

    const message = getErrorMessage(error, "Failed to load dashboard data.");
    console.warn("Dashboard fetch failed:", message, error);
    setErrorMessage(message);
    setStatusRows([]);
    setDashboardBreakdownRows([]);
    setDashboardSummary(null);
  } finally {
    if (requestId === latestRequestIdRef.current) {
      setLoading(false);
      if (dashboardAbortControllerRef.current === controller) {
        dashboardAbortControllerRef.current = null;
      }
    }
  }
};
useEffect(() => {
  if (!sessionReady || !filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
    setAllBaOptions([]);
    setTeamCodeOptions([]);
    setResourceTypeOptions([]);
    return;
  }

  const controller = new AbortController();
  void (async () => {
    try {
      const [filterResult, resourceResult] = await Promise.all([
        supabase.rpc("get_admin_dashboard_filter_options", {
          p_date_from: filters.dateFrom,
          p_date_to: filters.dateTo,
        }).abortSignal(controller.signal),
        supabase
          .from("resource_type_options")
          .select("resource_type")
          .order("resource_type", { ascending: true })
          .abortSignal(controller.signal),
      ]);
      if (controller.signal.aborted) return;
      if (filterResult.error) throw filterResult.error;
      if (resourceResult.error) throw resourceResult.error;

      const options = filterResult.data?.[0] as { ba_codes?: string[]; team_codes?: string[] } | undefined;
      setAllBaOptions(options?.ba_codes ?? []);
      setTeamCodeOptions(options?.team_codes ?? []);
      setResourceTypeOptions(Array.from(new Set(
        (resourceResult.data ?? [])
          .map((item) => item.resource_type?.trim())
          .filter(Boolean)
      )).sort() as string[]);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.warn("Failed to load dashboard filter options:", getErrorMessage(error, "Unable to load dashboard filter options."));
      setAllBaOptions([]);
      setTeamCodeOptions([]);
      setResourceTypeOptions([]);
    }
  })();

  return () => controller.abort();
}, [sessionReady, dateToConfirmed, filters.dateFrom, filters.dateTo]);

useEffect(() => {
  if (filters.resourceType !== "BA" && filters.teamCodes.length > 0) {
    setFilters((prev) => ({
      ...prev,
      teamCodes: [],
    }));
  }
}, [filters.resourceType]);

useEffect(() => {
  if (hasLoadedRef.current) return;
  hasLoadedRef.current = true;
}, []);

useEffect(() => {
  const selectionKey = [
    selection.phaseCode ?? "",
    selection.territoryCode ?? "",
    selection.resourceTypeCode ?? "",
  ].join("|");

  if (previousProjectSelectionRef.current === "") {
    previousProjectSelectionRef.current = selectionKey;
    return;
  }
  if (previousProjectSelectionRef.current === selectionKey) return;
  previousProjectSelectionRef.current = selectionKey;

  // BA and team selections belong to the previous project scope. Keeping them
  // while switching Phase, Territory or Resource can create an empty
  // intersection even when the new scope contains data.
  setFilters((prev) => ({
    ...prev,
    baCodes: [],
    teamCodes: [],
  }));

  if (filters.dateFrom && filters.dateTo && dateToConfirmed) {
    setLoading(true);
     setLoadingProgress({ percent: 5, label: "Getting your selections ready..." });
  }
}, [
  selection.phaseCode,
  selection.territoryCode,
  selection.resourceTypeCode,
  filters.dateFrom,
  filters.dateTo,
  dateToConfirmed,
]);

useEffect(() => {
  if (
    filters.dateFrom &&
    filters.dateTo &&
    dateToConfirmed &&
    projectScopeFilter.loading
  ) {
    setLoading(true);
     setLoadingProgress({ percent: 10, label: "Getting the selected history ready..." });
  }
}, [
  filters.dateFrom,
  filters.dateTo,
  dateToConfirmed,
  projectScopeFilter.loading,
]);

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
  if (!hasLoadedRef.current || !sessionReady) return;

  if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
    latestRequestIdRef.current += 1;
    setDashboardSummary(null);
    setStatusRows([]);
    setDashboardBreakdownRows([]);
    setErrorMessage("");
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
    setDashboardSummary(null);
    setStatusRows([]);
    setDashboardBreakdownRows([]);
    setErrorMessage(`Project filter error: ${projectScopeFilter.error}`);
    setLoading(false);
    return;
  }

  const timer = window.setTimeout(() => {
    void loadDashboardData();
  }, 180);

  return () => {
    window.clearTimeout(timer);
    latestRequestIdRef.current += 1;
    dashboardAbortControllerRef.current?.abort();
  };
}, [
  filters,
  sessionReady,
  selection.phaseCode,
  selection.territoryCode,
  selection.resourceTypeCode,
  projectScopeFilter.active,
  projectScopeFilter.ready,
  projectScopeFilter.baCodes,
  projectScopeFilter.error,
  dateToConfirmed,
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

const activeResourceType = selection.resourceTypeCode || filters.resourceType;
const activeReportScope =
  (["X", "PX"].includes(String(selection.phaseCode ?? "").trim().toUpperCase()) &&
    String(selection.territoryCode ?? "").trim().toUpperCase() === "RWP") ||
  activeResourceType === "BEAT"
    ? "beat"
    : "regular";

const showTmrBaBreakdown =
  hasAllResourceAccess && activeResourceType === "ALL";

const filteredBaOptions = useMemo(() => {
  if (!projectScopeFilter.active) return allBaOptions;
  const allowed = new Set(projectScopeFilter.baCodes);
  return allBaOptions.filter(code => allowed.has(code));
}, [allBaOptions, projectScopeFilter.active, projectScopeFilter.baCodes]);

const filteredStatusRows = useMemo(() => {
  // Project scope BA codes already represent the effective Phase/Territory/Resource
  // classification for the selected dates. Legacy stored resource_type must not
  // remove historically reclassified rows.
  if (projectScopeFilter.active || activeResourceType === "ALL") return statusRows;

  return statusRows.filter(
    (row) => row.resource_type?.trim() === activeResourceType
  );
}, [statusRows, activeResourceType, projectScopeFilter.active]);

const stats = useMemo<DashboardStats>(() => {
  const totalContacts = dashboardSummary?.total_contacts ?? 0;
  const totalCalled = dashboardSummary?.total_called ?? 0;
  const totalVerified = dashboardSummary?.total_verified ?? 0;
  const verified = dashboardSummary?.total_verified ?? 0;
  const notVerified = dashboardSummary?.not_verified ?? 0;
  const pending = dashboardSummary?.pending ?? 0;
  const answeredVerified = dashboardBreakdownRows.reduce(
    (total, row) => total + Number(row.answered_verified || 0),
    0
  );

  const calledPercentage =
    totalContacts > 0
      ? Number(((totalCalled / totalContacts) * 100).toFixed(1))
      : 0;

  const integrity =
    totalCalled > 0
      ? Number(((totalVerified / totalCalled) * 100).toFixed(1))
      : 0;

  const answered = dashboardSummary?.answered ?? 0;

  const integrityAnswered =
    answered > 0
      ? Number(((answeredVerified / answered) * 100).toFixed(1))
      : 0;

  const activeResources = dashboardSummary?.active_resources ?? 0;

  const avgActiveResourcesPerDay = Number(
    dashboardSummary?.avg_active_resources_per_day ?? 0
  );

  const avgActiveResourcesPerDayTMR = Number(
    dashboardSummary?.avg_active_resources_per_day_tmr ?? 0
  );

  const avgActiveResourcesPerDayBA = Number(
    dashboardSummary?.avg_active_resources_per_day_ba ?? 0
  );

  const totalManDays = dashboardSummary?.total_man_days ?? 0;
  const totalManDaysTMR = dashboardSummary?.total_man_days_tmr ?? 0;
  const totalManDaysBA = dashboardSummary?.total_man_days_ba ?? 0;

  const averageProductiveCalls =
    totalManDays > 0
      ? Number((totalContacts / totalManDays).toFixed(1))
      : 0;

  const verificationRate =
    totalCalled > 0
      ? Number(((verified / totalCalled) * 100).toFixed(1))
      : 0;

  const pendingRate =
    totalContacts > 0
      ? Number(((pending / totalContacts) * 100).toFixed(1))
      : 0;

  return {
    totalContacts,
    totalCalled,
    totalVerified,
    calledPercentage,
    integrity,
    integrityAnswered,
    verified,
    notVerified,
    pending,
    totalCallAttempts: dashboardSummary?.total_call_attempts ?? 0,
    productiveCalls: verified + notVerified,
    averageProductiveCalls,
    activeResources,
    avgActiveResourcesPerDay,
    avgActiveResourcesPerDayTMR,
    avgActiveResourcesPerDayBA,
    totalManDays,
    totalManDaysTMR,
    totalManDaysBA,
    verificationRate,
    pendingRate,
    answered,
    answeredVerified,
    ringingNoAnswer: dashboardSummary?.ringing_no_answer ?? 0,
    invalidNumber: dashboardSummary?.invalid_number ?? 0,
    notResponding: dashboardSummary?.not_responding ?? 0,
    callAgain: dashboardSummary?.call_again ?? 0,
    notAvailable: dashboardSummary?.not_available ?? 0,
    notInterested: dashboardSummary?.not_interested ?? 0,
    hangup: dashboardSummary?.hangup ?? 0,
  };
}, [dashboardSummary, dashboardBreakdownRows]);

const metricDisplay = (value: number | string) =>
  loading ? "..." : errorMessage && !dashboardSummary ? "—" : value;

  const baRankings = useMemo<BARankingRow[]>(() => {
    return dashboardBreakdownRows
      .map((row) => {
        const baCode = (row.ba_code || "No BA").trim();
        const called = Number(row.called || 0);
        const answered = Number(row.answered || 0);
        const verified = Number(row.verified || 0);
        const answeredVerified = Number(row.answered_verified || 0);
        return {
          key: baCode,
          baCode,
          totalContacts: Number(row.total_contacts || 0),
          called,
          verified,
          integrity: percentage(verified, called),
          integrityAnswered: percentage(answeredVerified, answered),
          notAnswered: Number(row.not_answered || 0),
          answered,
          notAnsweredBreakdown: {
            notResponding: Number(row.not_responding || 0),
            ringingNoAnswer: Number(row.ringing_no_answer || 0),
            invalidNumber: Number(row.invalid_number || 0),
            notAvailable: Number(row.not_available || 0),
            hangup: Number(row.hangup || 0),
            callAgain: Number(row.call_again || 0),
            notInterested: Number(row.not_interested || 0),
            other: Number(row.other_not_answered || 0),
          },
          answeredBreakdown: {
            verified: answeredVerified,
            packSaleNo: Number(row.pack_sale_no || 0),
            respondentNotVerified: Number(row.respondent_not_verified || 0),
            notSmoker: Number(row.not_smoker || 0),
            baInterceptedNo: Number(row.ba_intercepted_no || 0),
            otherAnsweredIssues: Number(row.other_answered_issues || 0),
          },
        };
      })
      .filter((row) => row.called > 0);
  }, [dashboardBreakdownRows]);

  const overallSummary = useMemo<OverallSummaryRow>(() => {
    const summary: OverallSummaryRow = {
      key: "overall-results",
      label: "Overall",
      totalContacts: 0,
      called: 0,
      verified: 0,
      integrity: 0,
      integrityAnswered: 0,
      notAnswered: 0,
      answered: 0,
      notAnsweredBreakdown: initialNotAnsweredBreakdown(),
      answeredBreakdown: initialAnsweredBreakdown(),
    };

    dashboardBreakdownRows.forEach((row) => {
      summary.totalContacts += Number(row.total_contacts || 0);
      summary.called += Number(row.called || 0);
      summary.verified += Number(row.verified || 0);
      summary.answered += Number(row.answered || 0);
      summary.notAnswered += Number(row.not_answered || 0);
      summary.notAnsweredBreakdown.notResponding += Number(row.not_responding || 0);
      summary.notAnsweredBreakdown.ringingNoAnswer += Number(row.ringing_no_answer || 0);
      summary.notAnsweredBreakdown.invalidNumber += Number(row.invalid_number || 0);
      summary.notAnsweredBreakdown.notAvailable += Number(row.not_available || 0);
      summary.notAnsweredBreakdown.hangup += Number(row.hangup || 0);
      summary.notAnsweredBreakdown.callAgain += Number(row.call_again || 0);
      summary.notAnsweredBreakdown.notInterested += Number(row.not_interested || 0);
      summary.notAnsweredBreakdown.other += Number(row.other_not_answered || 0);
      summary.answeredBreakdown.verified += Number(row.answered_verified || 0);
      summary.answeredBreakdown.packSaleNo += Number(row.pack_sale_no || 0);
      summary.answeredBreakdown.respondentNotVerified += Number(row.respondent_not_verified || 0);
      summary.answeredBreakdown.notSmoker += Number(row.not_smoker || 0);
      summary.answeredBreakdown.baInterceptedNo += Number(row.ba_intercepted_no || 0);
      summary.answeredBreakdown.otherAnsweredIssues += Number(row.other_answered_issues || 0);
    });

    summary.integrity = percentage(summary.verified, summary.called);
    summary.integrityAnswered = percentage(
      summary.answeredBreakdown.verified,
      summary.answered
    );
    return summary;
  }, [dashboardBreakdownRows]);

  const topFiveBAs = useMemo(() => {
    return [...baRankings]
      .sort((a, b) => {
        if (b.integrity !== a.integrity) return b.integrity - a.integrity;
        if (b.verified !== a.verified) return b.verified - a.verified;
        if (b.called !== a.called) return b.called - a.called;
        return a.baCode.localeCompare(b.baCode);
      })
      .slice(0, 5);
  }, [baRankings]);

  const bottomFiveBAs = useMemo(() => {
    return [...baRankings]
      .sort((a, b) => {
        if (a.integrity !== b.integrity) return a.integrity - b.integrity;
        if (a.verified !== b.verified) return a.verified - b.verified;
        if (b.called !== a.called) return b.called - a.called;
        return a.baCode.localeCompare(b.baCode);
      })
      .slice(0, 5);
  }, [baRankings]);

  // STEP 4L DATE CONTRACT: From auto-fills To. No query runs until the user explicitly applies the date range.
  function handleDateFromChange(value: string) {
    setDateToConfirmed(false);
    setFilters((prev) => ({
      ...prev,
      dateFrom: value,
      // Show the same date immediately, but do not query until Date To is manually confirmed.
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
  resetProjectSelection();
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

  setExpandedRankingKeys([]);
}


  function toggleExpandedRanking(key: string) {
    setExpandedRankingKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  }

  return (
    <div className="min-h-screen space-y-4 bg-[linear-gradient(180deg,#f7faff_0%,#f2f6fc_45%,#f7f9fc_100%)] px-1 py-2">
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
                  <h2 className="mt-1 text-xl font-black tracking-tight">Preparing your dashboard</h2>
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
              <p className="text-sm leading-6 text-slate-600">We are bringing together your selected dates and performance details.</p>
              <div className="flex items-center gap-2 rounded-2xl border border-blue-100 bg-blue-50/70 px-3.5 py-3 text-xs font-semibold text-blue-800">
                <span className="h-2 w-2 animate-pulse rounded-full bg-blue-600" />
                Almost there. Your dashboard will appear shortly.
              </div>
            </div>
          </div>
        </div>
      ) : null}
      <PublicationStatusNotice
        dateFrom={filters.dateFrom}
        dateTo={filters.dateTo}
        enabled={dateToConfirmed}
        reportScope={activeReportScope}
      />
      <ProjectFilterBar className="sticky top-0 z-20" />

      <section className="relative z-40 overflow-visible rounded-[20px] border border-[#d3e0f1] bg-white shadow-[0_10px_28px_rgba(20,53,105,0.06)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e7eef8] bg-[linear-gradient(90deg,#f8fbff,#ffffff)] px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="h-8 w-1 rounded-full bg-[#2563eb]" />
            <div>
              <p className="text-sm font-extrabold text-[#14213d]">Dashboard Filters</p>
              <p className="text-[11px] font-medium text-[#7a8ba5]">Set the date range, then refine the live project view.</p>
            </div>
          </div>
          <div className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[9px] font-black uppercase tracking-[0.14em] ${filters.dateFrom && filters.dateTo && dateToConfirmed ? "border-blue-100 bg-blue-50 text-blue-700" : "border-slate-200 bg-white text-slate-500"}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${filters.dateFrom && filters.dateTo && dateToConfirmed ? "bg-blue-600" : "bg-slate-300"}`} />
            {filters.dateFrom && filters.dateTo && dateToConfirmed ? "Live" : "Apply Date Range"}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 px-4 py-4 md:grid-cols-2 xl:grid-flow-col xl:grid-cols-none xl:auto-cols-fr">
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
        className="h-[44px] w-full rounded-xl border border-[#d8e3f2] bg-[#f8fbff] py-2.5 pl-9 pr-3 text-sm font-medium text-[#34445f] outline-none transition hover:border-[#bfd1e8] focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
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

        className="h-[44px] w-full rounded-xl border border-[#d8e3f2] bg-[#f8fbff] py-2.5 pl-9 pr-3 text-sm font-medium text-[#34445f] outline-none transition hover:border-[#bfd1e8] focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
      />
    </div>
  </div>

          <div className="flex items-end xl:order-last">
            <button
              type="button"
              onClick={applyDateRange}
              disabled={!filters.dateFrom || !filters.dateTo || dateToConfirmed}
              className="h-11 w-full rounded-xl bg-blue-600 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 disabled:shadow-none"
            >
              {dateToConfirmed ? "Loaded" : "Load"}
            </button>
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
    selectAllLabel="Select All BAs"
  />
</div>

{activeResourceType === "BA" ? (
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
    />
  </div>
) : null}

          <div className="flex items-end">
            <button
              type="button"
              onClick={resetFilters}
              className="h-[44px] w-full rounded-xl border border-[#cbdaf0] bg-white px-4 text-sm font-bold text-[#31517f] shadow-sm transition hover:border-blue-300 hover:bg-[#f2f7ff] hover:text-blue-700"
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
                <span className="h-2 w-2 rounded-full bg-cyan-300 shadow-[0_0_12px_rgba(103,232,249,0.9)]" />
                Live metrics
              </div>
              <h2 className="text-2xl font-black tracking-tight">Performance</h2>
              <p className="mt-1 text-xs font-medium text-blue-100/80">A focused view of contact productivity and verification quality.</p>
            </div>
            <div className="rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[10px] font-bold text-blue-100 backdrop-blur">
              Selected project context + date range
            </div>
          </div>
        </div>
       <div className="grid grid-cols-1 gap-4 bg-[linear-gradient(180deg,#f8fbff_0%,#ffffff_100%)] p-4 md:grid-cols-2 md:p-5 xl:grid-cols-6">
          <MetricCard
  label="Productive Contacts"
  value={metricDisplay(stats.totalContacts)}
  subtitle="Total contacts (filtered)"
  icon={<ShieldCheck className="h-4 w-4 text-teal-600" />}
/>

<MetricCard
  label="Average Productive Contacts"
  value={metricDisplay(stats.averageProductiveCalls)}
  subtitle="Per resource per day"
  icon={<PhoneCall className="h-4 w-4 text-indigo-600" />}
/>

<MetricCard
  label="Total Called"
  value={metricDisplay(stats.totalCalled)}
  subtitle={`${stats.calledPercentage}% of total contacts`}
  icon={<Phone className="h-4 w-4 text-blue-600" />}
/>

<MetricCard
  label="Total Verified"
  value={metricDisplay(stats.totalVerified)}
  subtitle="Verified contacts"
  icon={<BadgeCheck className="h-4 w-4 text-green-600" />}
/>

<MetricCard
  label="Integrity (Total Calls)  "
  value={metricDisplay(`${stats.integrity}%`)}
  subtitle="Verified / Called"
  icon={<CheckCircle2 className="h-4 w-4 text-emerald-600" />}
/>

<MetricCard
  label="Integrity (Answered Calls)"
  value={metricDisplay(formatIntegrityAnswered(stats.answeredVerified, stats.answered, stats.integrityAnswered))}
  subtitle="Verified / Answered"
  icon={<BadgeCheck className="h-4 w-4 text-emerald-600" />}
/>
        </div>
      </section>
<section className="overflow-hidden rounded-[28px] border border-blue-100 bg-white shadow-[0_16px_42px_rgba(20,53,105,0.06)]">
  <div className="flex flex-wrap items-end justify-between gap-4 bg-gradient-to-r from-[#f4f8ff] via-white to-cyan-50/70 px-5 py-4 sm:px-6"><div><div className="mb-2 flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-cyan-500" /><span className="text-[10px] font-black uppercase tracking-[0.18em] text-blue-700">Attendance</span></div><h2 className="text-xl font-black tracking-tight text-[#14213d]">System Attendance</h2></div><p className="text-xs font-medium text-[#7a8ba5]">Resource presence in the selected context</p></div>

  <div
    className={`grid grid-cols-1 gap-3 bg-white p-4 sm:p-5 ${
      filters.dateFrom === filters.dateTo ? "md:grid-cols-1" : "md:grid-cols-3"
    }`}
  >
<MetricCard
  label="Active Resources"
  value={metricDisplay(stats.activeResources)}
  subtitle="Resources with at least 1 productive contact"
icon={<Users className="h-4 w-4 text-blue-600" />}
/>

    {filters.dateFrom !== filters.dateTo ? (
      <>
<MetricCard
  label="Avg Active Resources / Day"
  value={metricDisplay(stats.avgActiveResourcesPerDay)}
  subtitle={
    showTmrBaBreakdown
      ? `TMR: ${stats.avgActiveResourcesPerDayTMR} | BA: ${stats.avgActiveResourcesPerDayBA}`
      : "Average daily active resources"
  }
  icon={<UserCheck className="h-4 w-4 text-emerald-600" />}
/>

<MetricCard
  label="Total Man Days"
  value={metricDisplay(stats.totalManDays)}
  subtitle={
    showTmrBaBreakdown
      ? `TMR: ${stats.totalManDaysTMR} | BA: ${stats.totalManDaysBA}`
      : "Sum of daily active resources"
  }
  icon={<Clock3 className="h-4 w-4 text-amber-500" />}
/>
      </>
    ) : null}
  </div>
</section>
      <section className="space-y-3">
        <div className="flex items-center gap-3"><div className="h-8 w-1 rounded-full bg-blue-600" /><div><h2 className="text-xl font-extrabold tracking-tight text-[#14213d]">Call & Verification Overview</h2><p className="text-xs font-medium text-slate-500">Dialing and verification outcomes for the active filters</p></div></div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <MetricCard
            label="Total Contacts"
            value={metricDisplay(stats.totalContacts)}
            icon={<Users className="h-4 w-4 text-blue-600" />}
          />
          <MetricCard
            label="Total Called"
            value={metricDisplay(stats.totalCalled)}
            icon={<PhoneCall className="h-4 w-4 text-indigo-600" />}
          />
          <MetricCard
            label="Total Call Attempts"
            value={metricDisplay(stats.totalCallAttempts)}
            icon={<Phone className="h-4 w-4 text-violet-600" />}
          />
          <MetricCard
            label="Verified"
            value={metricDisplay(stats.verified)}
            icon={<BadgeCheck className="h-4 w-4 text-emerald-600" />}
          />
          <MetricCard
            label="Not Verified"
            value={metricDisplay(stats.notVerified)}
            icon={<TriangleAlert className="h-4 w-4 text-red-500" />}
          />
          <MetricCard
            label="Pending"
            value={metricDisplay(stats.pending)}
            icon={<Clock3 className="h-4 w-4 text-amber-500" />}
          />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-bold tracking-tight text-slate-900">
          Dialing Result Breakdown
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            label="Answered"
            value={metricDisplay(stats.answered)}
            icon={<PhoneCall className="h-4 w-4 text-green-600" />}
          />
          <MetricCard
            label="Ringing no Answer"
            value={metricDisplay(stats.ringingNoAnswer)}
            icon={<PhoneMissed className="h-4 w-4 text-sky-600" />}
          />
          <MetricCard
            label="Invalid Number"
            value={metricDisplay(stats.invalidNumber)}
            icon={<TriangleAlert className="h-4 w-4 text-red-500" />}
          />
          <MetricCard
            label="Not Responding"
            value={metricDisplay(stats.notResponding)}
            icon={<UserCheck className="h-4 w-4 text-gray-600" />}
          />
          <MetricCard
            label="Call Again"
            value={metricDisplay(stats.callAgain)}
            icon={<PhoneMissed className="h-4 w-4 text-yellow-600" />}
          />
          <MetricCard
            label="Not Available"
            value={metricDisplay(stats.notAvailable)}
            icon={<UserCheck className="h-4 w-4 text-blue-600" />}
          />
          <MetricCard
            label="Not Interested"
            value={metricDisplay(stats.notInterested)}
            icon={<X className="h-4 w-4 text-red-600" />}
          />
          <MetricCard
            label="Hangup"
            value={metricDisplay(stats.hangup)}
            icon={<Phone className="h-4 w-4 text-gray-600" />}
          />
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4">

  {/* OVERALL RESULTS */}
  <OverallResultsCard
    row={overallSummary}
    loading={loading}
    expandedKeys={expandedRankingKeys}
    onToggle={toggleExpandedRanking}
  />

  {/* TOP & BOTTOM SIDE BY SIDE */}
  <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">

    <BARankingCard
      title="Top 5 Brand Ambassadors"
      subtitle="Ranked by Integrity (Verified / Called)"
      rows={topFiveBAs}
      loading={loading}
      emptyMessage="No BA data available for the selected filters."
      expandedKeys={expandedRankingKeys}
      onToggle={toggleExpandedRanking}
      tone="top"
    />

    <BARankingCard
      title="Bottom 5 Brand Ambassadors"
      subtitle="Lowest Integrity (Verified / Called)"
      rows={bottomFiveBAs}
      loading={loading}
      emptyMessage="No BA data available for the selected filters."
      expandedKeys={expandedRankingKeys}
      onToggle={toggleExpandedRanking}
      tone="bottom"
    />

  </div>
</section>
    </div>
  );
}

type MetricCardProps = {
  label: string;
  value: number | string;
  subtitle?: string;
  icon: React.ReactNode;
};
type OverallResultsCardProps = {
  row: OverallSummaryRow;
  loading: boolean;
  expandedKeys: string[];
  onToggle: (key: string) => void;
};

function OverallResultsCard({
  row,
  loading,
  expandedKeys,
  onToggle,
}: OverallResultsCardProps) {
  const expanded = expandedKeys.includes(row.key);

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4">
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">Overall Results</h2>
        <p className="text-sm font-medium text-slate-500">
          Summary for currently applied filters
        </p>
      </div>

      <div className="overflow-hidden rounded-2xl border">
        <table className="min-w-full border-collapse">
          <thead className="bg-slate-50/80">
            <tr className="text-left text-sm font-bold uppercase tracking-wide text-slate-600">
              <th className="w-[84px] px-3 py-3">Details</th>
              <th className="px-3 py-3">Label</th>
              <th className="px-3 py-3 text-center">Total</th>
              <th className="px-3 py-3 text-center">Called</th>
              <th className="px-3 py-3 text-center">Verified</th>
              <th className="px-3 py-3 text-center">Integrity</th>
              <th className="px-3 py-3 text-center text-emerald-700">Integrity (Answered Calls)</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-sm text-gray-500">
                  Loading...
                </td>
              </tr>
            ) : (
              <>
                <tr className="border-t border-gray-200 text-lg font-semibold text-slate-900">
                  <td className="px-3 py-3 align-top">
                    <button
                      type="button"
                      onClick={() => onToggle(row.key)}
                      className="inline-flex items-center gap-2 rounded-xl border border-slate-900 bg-white px-4 py-2 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
                    >
                      {expanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                      {expanded ? "Hide" : "View"}
                    </button>
                  </td>
                  <td className="px-3 py-3 font-medium text-gray-900">
                    {row.label}
                  </td>
                  <td className="px-3 py-3 text-center">{row.totalContacts}</td>
                  <td className="px-3 py-3 text-center">{row.called}</td>
                 <td className="px-3 py-4 text-center text-xl font-extrabold text-emerald-700">
                    {row.verified}
                  </td>
                 <td className="px-3 py-4 text-center text-xl font-extrabold text-slate-900">
                    {row.integrity}%
                  </td>
                 <td className="px-3 py-4 text-center text-xl font-extrabold text-emerald-700">
                     {formatIntegrityAnswered(row.answeredBreakdown.verified, row.answered, row.integrityAnswered)}
                  </td>
                </tr>

                {expanded ? (
                  <tr className="border-t border-gray-100 bg-slate-50/70">
                    <td colSpan={7} className="px-3 py-3">
                      <div className="grid gap-4 xl:grid-cols-2">
                        <div className="group rounded-[24px] border border-[#dce6f3] bg-[linear-gradient(145deg,#ffffff_0%,#fbfdff_100%)] p-5 shadow-[0_10px_28px_rgba(27,62,120,0.06)] transition hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-[0_14px_34px_rgba(27,62,120,0.10)]">
                          <div className="mb-3 flex items-center justify-between">
                            <div>
                              <h3 className="text-sm font-semibold text-gray-900">
                                Not Answered Breakdown
                              </h3>
                              <p className="text-xs text-gray-500">
                                Count and mix within not-answered calls
                              </p>
                            </div>
                            <div className="rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700">
                              Total {row.notAnswered} ({percentage(row.notAnswered, row.called)}%)
                            </div>
                          </div>

                          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-2">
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

                        <div className="group relative overflow-hidden rounded-[24px] border border-[#dbe6f4] bg-[linear-gradient(145deg,#ffffff_0%,#f9fbff_100%)] p-5 shadow-[0_10px_28px_rgba(24,55,105,0.07)] transition duration-200 hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-[0_16px_34px_rgba(24,55,105,0.12)]">
      <div className="absolute inset-x-0 top-0 h-1 bg-[linear-gradient(90deg,#1d4ed8,#60a5fa)] opacity-0 transition group-hover:opacity-100" />
                          <div className="mb-3 flex items-center justify-between">
                            <div>
                              <h3 className="text-sm font-semibold text-gray-900">
                                Answered Breakdown
                              </h3>
                              <p className="text-xs text-gray-500">
                                Count and percentage within answered calls
                              </p>
                            </div>
                            <div className="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
                              Total {row.answered} ({percentage(row.answered, row.called)}%)
                            </div>
                          </div>

                          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-2">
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
              </>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function MetricCard({ label, value, subtitle, icon }: MetricCardProps) {
  return (
     <div className="portal-metric-card group px-4 py-4">
       <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="min-h-[28px] text-[9px] font-black uppercase leading-[1.45] tracking-[0.11em] text-[#697b98]">{label}</p>
          <h3 className="mt-2 text-[32px] font-black leading-none tracking-[-0.03em] text-[#101a31]">{value}</h3>
        </div>
        <div className="portal-metric-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">{icon}</div>
      </div>
      {subtitle ? <p className="mt-3 border-t border-[#edf2f8] pt-2.5 text-[10px] font-semibold text-[#8a9ab1]">{subtitle}</p> : null}
    </div>
  );
}

type BARankingCardProps = {
  title: string;
  subtitle: string;
  rows: BARankingRow[];
  loading: boolean;
  emptyMessage: string;
  expandedKeys: string[];
  onToggle: (key: string) => void;
  tone: "top" | "bottom";
};

function BARankingCard({
  title,
  subtitle,
  rows,
  loading,
  emptyMessage,
  expandedKeys,
  onToggle,
  tone,
}: BARankingCardProps) {
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4">
        <h2 className="text-xl font-bold text-gray-900">{title}</h2>
        <p className="text-sm font-medium text-slate-500">{subtitle}</p>
      </div>

      <div className="overflow-hidden rounded-2xl border">
        <table className="min-w-full border-collapse">
          <thead className="bg-slate-50/80">
            <tr className="text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
              <th className="w-[84px] px-3 py-3">Details</th>
              <th className="px-3 py-3">BA Code</th>
              <th className="px-3 py-3 text-center">Total</th>
              <th className="px-3 py-3 text-center">Called</th>
              <th className="px-3 py-3 text-center">Verified</th>
              <th className="px-3 py-3 text-center">Integrity</th>
              <th className="px-3 py-3 text-center text-emerald-700">Integrity (Answered Calls)</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-sm text-gray-500">
                  Loading...
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-sm text-gray-500">
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const expanded = expandedKeys.includes(row.key);
                const integrityTone =
                  tone === "top" ? "text-emerald-700" : "text-red-600";

                return (
                  <Fragment key={`${tone}-${row.key}`}>
                    <tr className="border-t border-gray-200 text-sm text-gray-700">
                      <td className="px-3 py-3 align-top">
                        <button
                          type="button"
                          onClick={() => onToggle(row.key)}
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
                      <td className="px-3 py-3 font-medium text-gray-900">
                        {row.baCode}
                      </td>
                      <td className="px-3 py-3 text-center">{row.totalContacts}</td>
                      <td className="px-3 py-3 text-center">{row.called}</td>
                      <td className="px-3 py-3 text-center font-semibold text-emerald-700">
                        {row.verified}
                      </td>
                      <td className={`px-3 py-3 text-center font-semibold ${integrityTone}`}>
                        {row.integrity}%
                      </td>
                      <td className="px-3 py-3 text-center font-semibold text-emerald-700">
                        {formatIntegrityAnswered(row.answeredBreakdown.verified, row.answered, row.integrityAnswered)}
                      </td>
                    </tr>

                    {expanded ? (
                      <tr className="border-t border-gray-100 bg-slate-50/70">
                        <td colSpan={7} className="px-3 py-3">
                          <div className="grid gap-4 xl:grid-cols-2">
                            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
                              <div className="mb-3 flex items-center justify-between">
                                <div>
                                  <h3 className="text-sm font-semibold text-gray-900">
                                    Not Answered Breakdown
                                  </h3>
                                  <p className="text-xs text-gray-500">
                                    Count and mix within not-answered calls
                                  </p>
                                </div>
                                <div className="rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700">
                                  Total {row.notAnswered}
                                </div>
                              </div>

                              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-2">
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

                            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
                              <div className="mb-3 flex items-center justify-between">
                                <div>
                                  <h3 className="text-sm font-semibold text-gray-900">
                                    Answered Breakdown
                                  </h3>
                                  <p className="text-xs text-gray-500">
                                    Count and percentage within answered calls
                                  </p>
                                </div>
                                <div className="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
                                  Total {row.answered}
                                </div>
                              </div>

                              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-2">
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
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type DetailStatProps = {
  label: string;
  value: number;
  percent: number;
};

function DetailStat({ label, value, percent }: DetailStatProps) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/80 px-5 py-5">
     <div className="text-sm font-bold text-slate-600">{label}</div>
      <div className="mt-2 flex items-end justify-between gap-2">
        <span className="text-4xl font-extrabold tracking-tight text-slate-900">{value}</span>
        <span className="text-sm font-bold text-slate-500">{percent}%</span>
      </div>
    </div>
  );
}

type MultiSelectBAProps = {
  options: string[];
  selected: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  selectAllLabel?: string;
};

function MultiSelectBA({
  options,
  selected,
  onChange,
  placeholder = "All",
  searchPlaceholder = "Search...",
  selectAllLabel = "Select All",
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
        className="flex h-[44px] w-full items-center justify-between rounded-xl border border-[#d8e3f2] bg-[#f8fbff] px-3 text-left text-sm font-medium text-[#34445f] outline-none transition hover:border-[#bfd1e8] hover:bg-white focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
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
  <div className="absolute left-0 top-full z-[120] mt-2 min-w-full w-max max-w-[min(32rem,90vw)] rounded-xl border border-[#d7e3f3] bg-white p-2 shadow-[0_18px_45px_rgba(15,28,56,0.18)]">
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
        <div className="px-3 py-2 text-sm text-gray-500">
          No option found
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

function percentage(part: number, whole: number) {
  if (!whole) return 0;
  return Number(((part / whole) * 100).toFixed(1));
}

function formatIntegrityAnswered(verified: number, answered: number, percent: number) {
  if (verified === 0 && answered === 0) return "";
  return `${percent}%`;
}

function normalizeText(value?: string | null) {
  return (value || "").trim().toLowerCase();
}

function getNotAnsweredBucket(result?: string | null): keyof NotAnsweredBreakdown {
  const normalized = normalizeText(result);

  if (normalized === "not responding (power off/out of range)") {
    return "notResponding";
  }

  if (normalized === "ringing but no answer") {
    return "ringingNoAnswer";
  }

  if (normalized === "invalid number") {
    return "invalidNumber";
  }

  if (normalized === "not available") {
    return "notAvailable";
  }

  if (normalized === "hangup") {
    return "hangup";
  }

  if (normalized === "call again") {
    return "callAgain";
  }

  if (normalized === "not interested") {
    return "notInterested";
  }

  return "other";
}

function getAnsweredBucket(contact: LatestStatusRow): keyof AnsweredBreakdown {
  if (contact.latest_pack_sale_done === false) {
    return "packSaleNo";
  }

  if (contact.latest_verification_status === "Verified") {
    return "verified";
  }

  if (contact.latest_respondent_verified === false) {
    return "respondentNotVerified";
  }

  if (contact.latest_is_smoker === false) {
    return "notSmoker";
  }

  if (contact.latest_ba_intercepted === false) {
    return "baInterceptedNo";
  }

  return "otherAnsweredIssues";
}
