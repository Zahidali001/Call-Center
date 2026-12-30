"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, Search } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import { ProjectFilterBar } from "../components/ProjectFilterBar";
import { PublicationStatusNotice } from "../components/PublicationStatusNotice";
import { useProjectContext } from "../components/ProjectContext";
import { intersectBaCodes, useProjectScopeBaCodes } from "../components/useProjectScopeBaCodes";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";

type FilterState = {
  dateFrom: string;
  dateTo: string;
  resourceCodes: string[];
  resourceType: string;
};

type AggregatedRow = {
  record_date: string | null;
  resource_type: string | null;
  called_count: number | string | null;
  answered_count: number | string | null;
  verified_count: number | string | null;
};

type ResourceCodeRow = {
  resource_type: string | null;
  resource_code: string | null;
};

type ResourceTypeOption = {
  code: string;
  name: string;
};

type ChartRow = {
  date: string;
  target: number;
  allIntegrity: number;
  [key: string]: string | number;
};

type IntegritySummary = {
  averageIntegrity: number;
  highestDate: string;
  highestIntegrity: number;
  lowestDate: string;
  lowestIntegrity: number;
};

const LINE_COLORS = [
  "#2563eb",
  "#f97316",
  "#9333ea",
  "#0891b2",
  "#dc2626",
  "#65a30d",
  "#c026d3",
  "#0f766e",
];

function percentage(part: number, whole: number) {
  if (!whole) return 0;
  return Number(((part / whole) * 100).toFixed(1));
}

function lineDataKey(resourceType: string) {
  return `resource__${resourceType}`;
}

function createLineLabel(color: string) {
  return ({ x, y, value, index }: any) => {
    if (typeof x !== "number" || typeof y !== "number") return null;
    if (value === undefined || value === null) return null;

    const labelX = index === 0 ? x + 26 : x;
    const anchor = index === 0 ? "start" : "middle";

    return (
      <text
        x={labelX}
        y={y - 12}
        textAnchor={anchor}
        fontSize={12}
        fontWeight={800}
        fill={color}
        style={{ paintOrder: "stroke", stroke: "#fff", strokeWidth: 4 }}
      >
        {Number(value).toFixed(1)}%
      </text>
    );
  };
}

export default function DateWiseIntegrityPage() {
  const today = useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = `${now.getMonth() + 1}`.padStart(2, "0");
    const day = `${now.getDate()}`.padStart(2, "0");
    return `${year}-${month}-${day}`;
  }, []);

  const [filters, setFilters] = useState<FilterState>({
    dateFrom: "",
    dateTo: "",
    resourceCodes: [],
    resourceType: "ALL",
  });
  const [dateToConfirmed, setDateToConfirmed] = useState(false);

  const [allowedResourceType, setAllowedResourceType] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const [rows, setRows] = useState<AggregatedRow[]>([]);
  const [resourceTypes, setResourceTypes] = useState<ResourceTypeOption[]>([]);
  const [resourceCodeRows, setResourceCodeRows] = useState<ResourceCodeRow[]>([]);

  const { selection, reset: resetProjectContext } = useProjectContext();
  const projectScopeFilter = useProjectScopeBaCodes({
    dateFrom: dateToConfirmed ? (filters.dateFrom || null) : null,
    dateTo: dateToConfirmed ? (filters.dateTo || null) : null,
  });

  const effectiveResourceType = selection.resourceTypeCode || filters.resourceType;
  const effectiveResourceCodes = useMemo(
    () => intersectBaCodes(filters.resourceCodes, projectScopeFilter.baCodes, projectScopeFilter.active),
    [filters.resourceCodes, projectScopeFilter.baCodes, projectScopeFilter.active]
  );

  useEffect(() => {
    const savedAccess =
      typeof window !== "undefined"
        ? sessionStorage.getItem("admin_resource_type_access")
        : null;

    const nextAccess = savedAccess?.trim() || "ALL";

    setAllowedResourceType(nextAccess);
    setFilters((prev) => ({
      ...prev,
      resourceType: nextAccess === "ALL" ? prev.resourceType : nextAccess,
      resourceCodes: [],
    }));
  }, []);

  async function loadFilterOptions() {
    const [typeResult, codeResult] = await Promise.all([
      supabase
        .from("resource_types")
        .select("code, name, is_active, display_order")
        .eq("is_active", true)
        .order("display_order", { ascending: true }),
      supabase.rpc("get_resource_code_options", { p_resource_type: null }),
    ]);

    if (typeResult.error) throw typeResult.error;
    if (codeResult.error) throw codeResult.error;

    const allTypes = (typeResult.data ?? [])
      .map((item: any) => ({
        code: String(item.code ?? "").trim().toUpperCase(),
        name: String(item.name ?? item.code ?? "").trim(),
      }))
      .filter((item) => item.code);

    const permittedTypes =
      allowedResourceType === "ALL"
        ? allTypes
        : allTypes.filter((item) => item.code === allowedResourceType);

    const nextCodeRows = ((codeResult.data ?? []) as ResourceCodeRow[])
      .map((item) => ({
        resource_type: item.resource_type?.trim().toUpperCase() || null,
        resource_code: item.resource_code?.trim() || null,
      }))
      .filter(
        (item) =>
          item.resource_type &&
          item.resource_code &&
          (allowedResourceType === "ALL" ||
            item.resource_type === allowedResourceType)
      );

    setResourceTypes(permittedTypes);
    setResourceCodeRows(nextCodeRows);
  }

  async function loadChartData(signal: AbortSignal) {
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      setRows([]);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setErrorMessage("");

      if (!projectScopeFilter.ready) return;
      if (projectScopeFilter.error) {
        throw new Error(`Project filter error: ${projectScopeFilter.error}`);
      }

      // An active project scope with no matching BA/resource codes must return no rows,
      // not accidentally fall back to an unfiltered RPC call.
      if (projectScopeFilter.active && effectiveResourceCodes.length === 0) {
        setRows([]);
        return;
      }

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Session not available. Please sign in again.");

      const params = new URLSearchParams({
        dateFrom: filters.dateFrom,
        dateTo: filters.dateTo,
      });
      const phaseCode = String(selection.phaseCode ?? "").trim().toUpperCase();
      const territoryCode = String(selection.territoryCode ?? "").trim().toUpperCase();
      params.set(
        "reportScope",
        ((["X", "PX"].includes(phaseCode) && territoryCode === "RWP") || effectiveResourceType === "BEAT")
          ? "beat"
          : "regular",
      );
      if (!projectScopeFilter.active && effectiveResourceType !== "ALL") {
        params.set("resourceType", effectiveResourceType);
      }
      if (effectiveResourceCodes.length > 0) {
        params.set("resourceCodes", effectiveResourceCodes.join(","));
      }

      const response = await fetchWithTimeout(`/api/admin/date-wise-integrity?${params.toString()}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
        signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Failed to load chart data.");
      if (!signal.aborted) setRows(Array.isArray(payload.rows) ? payload.rows : []);
    } catch (error: any) {
      if (signal.aborted) return;
      console.error("Failed to load date-wise integrity chart:", {
        code: error?.code,
        message: error?.message,
        details: error?.details,
        hint: error?.hint,
      });
      setErrorMessage(error?.message || "Failed to load chart data.");
      setRows([]);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) return;
    void (async () => {
      try {
        await loadFilterOptions();
      } catch (error: any) {
        console.error("Failed to load Date Wise Integrity filters:", error);
        setErrorMessage(error?.message || "Failed to load filter options.");
      }
    })();
  }, [allowedResourceType, dateToConfirmed, filters.dateFrom, filters.dateTo]);

  useEffect(() => {
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      setRows([]);
      setLoading(false);
      return;
    }
    if (!projectScopeFilter.ready) {
      setLoading(true);
      return;
    }
    const controller = new AbortController();
    void loadChartData(controller.signal);
    return () => controller.abort();
  }, [
    filters,
    dateToConfirmed,
    effectiveResourceType,
    effectiveResourceCodes.join("|"),
    projectScopeFilter.active,
    projectScopeFilter.ready,
    projectScopeFilter.error,
    selection.phaseCode,
    selection.territoryCode,
  ]);

  const filteredResourceCodes = useMemo(() => {
    const rowsToUse =
      effectiveResourceType === "ALL"
        ? resourceCodeRows
        : resourceCodeRows.filter(
            (item) => item.resource_type === effectiveResourceType
          );

    const codes = Array.from(
      new Set(
        rowsToUse.map((item) => item.resource_code).filter(Boolean) as string[]
      )
    );

    const scopedCodes = projectScopeFilter.active
      ? codes.filter((code) => projectScopeFilter.baCodes.includes(code))
      : codes;

    return scopedCodes.sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })
    );
  }, [resourceCodeRows, effectiveResourceType, projectScopeFilter.active, projectScopeFilter.baCodes]);

  const visibleResourceTypes = useMemo(() => {
    const discovered = new Set<string>();
    rows.forEach((row) => {
      const resourceType = row.resource_type?.trim();
      if (resourceType) discovered.add(resourceType);
    });

    if (effectiveResourceType !== "ALL" && effectiveResourceType !== "BEAT") {
      return [effectiveResourceType];
    }

    const orderedConfigured = resourceTypes
      .map((item) => item.code)
      .filter((code) => discovered.has(code));

    const extras = Array.from(discovered)
      .filter((code) => !orderedConfigured.includes(code))
      .sort();

    return [...orderedConfigured, ...extras];
  }, [rows, resourceTypes, effectiveResourceType]);

  const chartData = useMemo<ChartRow[]>(() => {
    const grouped = new Map<
      string,
      {
        totalCalled: number;
        totalAnswered: number;
        totalVerified: number;
        byResource: Map<
          string,
          { called: number; answered: number; verified: number }
        >;
      }
    >();

    rows.forEach((row) => {
      const date = row.record_date?.slice(0, 10);
      const resourceType = row.resource_type?.trim();
      if (!date || !resourceType) return;

      const called = Number(row.called_count || 0);
      const answered = Number(row.answered_count || 0);
      const verified = Number(row.verified_count || 0);

      if (!grouped.has(date)) {
        grouped.set(date, {
          totalCalled: 0,
          totalAnswered: 0,
          totalVerified: 0,
          byResource: new Map(),
        });
      }

      const bucket = grouped.get(date)!;
      bucket.totalCalled += called;
      bucket.totalAnswered += answered;
      bucket.totalVerified += verified;
      bucket.byResource.set(resourceType, { called, answered, verified });
    });

    return Array.from(grouped.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, values]) => {
        const usesAnsweredFormula = date >= "2026-07-20";
        const target = usesAnsweredFormula ? 80 : 70;
        const allDenominator = usesAnsweredFormula
          ? values.totalAnswered
          : values.totalCalled;

        const chartRow: ChartRow = {
          date,
          target,
          allIntegrity: percentage(values.totalVerified, allDenominator),
        };

        visibleResourceTypes.forEach((resourceType) => {
          const counts = values.byResource.get(resourceType) || {
            called: 0,
            answered: 0,
            verified: 0,
          };
          const denominator = usesAnsweredFormula
            ? counts.answered
            : counts.called;
          chartRow[lineDataKey(resourceType)] = percentage(
            counts.verified,
            denominator
          );
        });

        return chartRow;
      });
  }, [rows, visibleResourceTypes]);

  const integritySummary = useMemo<IntegritySummary | null>(() => {
    if (chartData.length === 0) return null;

    const getSelectedIntegrity = (item: ChartRow) => {
      if (effectiveResourceType === "ALL" || effectiveResourceType === "BEAT") {
        return Number(item.allIntegrity || 0);
      }
      return Number(item[lineDataKey(effectiveResourceType)] || 0);
    };

    const valuesWithCalls = chartData.map((item) => ({
      item,
      value: getSelectedIntegrity(item),
    }));

    const total = valuesWithCalls.reduce((sum, item) => sum + item.value, 0);
    const averageIntegrity = Number((total / valuesWithCalls.length).toFixed(1));

    const highest = valuesWithCalls.reduce((max, item) =>
      item.value > max.value ? item : max
    );

    const lowest = valuesWithCalls.reduce((min, item) =>
      item.value < min.value ? item : min
    );

    return {
      averageIntegrity,
      highestDate: highest.item.date,
      highestIntegrity: highest.value,
      lowestDate: lowest.item.date,
      lowestIntegrity: lowest.value,
    };
  }, [chartData, effectiveResourceType]);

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
    resetProjectContext();
    setFilters({
      dateFrom: "",
      dateTo: "",
      resourceCodes: [],
      resourceType:
        allowedResourceType === "ALL" ? "ALL" : allowedResourceType,
    });
  }

  const selectedResourceName = useMemo(() => {
    if (effectiveResourceType === "ALL") return "All Resources";
    return (
      resourceTypes.find((item) => item.code === effectiveResourceType)?.name ||
      effectiveResourceType
    );
  }, [effectiveResourceType, resourceTypes]);

  return (
    <div className="min-h-screen space-y-5 bg-slate-50 px-1 py-3">
      <LoadingProgressOverlay open={loading} title="Preparing the integrity report" detail="We are organizing the selected dates and results." />
      <PublicationStatusNotice
        dateFrom={filters.dateFrom}
        dateTo={filters.dateTo}
        enabled={dateToConfirmed}
      />
      <ProjectFilterBar />

      <section className="rounded-3xl border border-slate-200 bg-white/95 p-5 shadow-sm backdrop-blur">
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
              className="h-11 w-full rounded-xl bg-blue-600 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 disabled:shadow-none"
            >
              {dateToConfirmed ? "Loaded" : "Load"}
            </button>
          </div>


          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Resource Type
            </label>
            <select
              value={effectiveResourceType}
              disabled={allowedResourceType !== "ALL" || Boolean(selection.resourceTypeCode)}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  resourceType: e.target.value,
                  resourceCodes: [],
                }))
              }
              className={`h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100 ${
                allowedResourceType !== "ALL" || selection.resourceTypeCode
                  ? "cursor-not-allowed opacity-70"
                  : ""
              }`}
            >
              {allowedResourceType === "ALL" ? (
                <>
                  <option value="ALL">All Resources</option>
                  {resourceTypes.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.name}
                    </option>
                  ))}
                </>
              ) : (
                <option value={allowedResourceType}>{selectedResourceName}</option>
              )}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Resource Code
            </label>
            <MultiSelectResourceCode
              options={filteredResourceCodes}
              selected={filters.resourceCodes}
              onChange={(next) =>
                setFilters((prev) => ({ ...prev, resourceCodes: next }))
              }
            />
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

      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4">
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">
            Date Wise Integrity
          </h2>
          <p className="text-sm font-medium text-slate-500">
            Integrity % by date • 70% target before 20 Jul • 80% target from 20 Jul
          </p>
        </div>

        {!loading && integritySummary ? (
          <div className="mb-5 grid grid-cols-1 gap-3 md:grid-cols-3">
            <SummaryCard
              label="Average Integrity"
              value={`${integritySummary.averageIntegrity}%`}
              subtext="Average across selected dates"
            />
            <SummaryCard
              label="Highest Date"
              value={`${integritySummary.highestIntegrity}%`}
              subtext={integritySummary.highestDate}
            />
            <SummaryCard
              label="Lowest Date"
              value={`${integritySummary.lowestIntegrity}%`}
              subtext={integritySummary.lowestDate}
            />
          </div>
        ) : null}

        <div className="h-[520px] w-full">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              Loading chart...
            </div>
          ) : chartData.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              No chart data available for selected filters.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={460}>
              <LineChart
                data={chartData}
                margin={{ top: 60, right: 35, left: 10, bottom: 30 }}
              >
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis
                  dataKey="date"
                  tickFormatter={(date) => {
                    const [year, month, day] = String(date).split("-");
                    return year && month && day
                      ? `${day}-${month}-${year.slice(-2)}`
                      : String(date);
                  }}
                />
                <YAxis
                  domain={[0, 100]}
                  tickFormatter={(value) => `${value}%`}
                  padding={{ top: 30, bottom: 30 }}
                />
                <Tooltip
                  formatter={(value, name) => [
                    `${Number(value).toFixed(1)}%`,
                    String(name),
                  ]}
                  labelFormatter={(date) => {
                    const d = String(date);
                    return `${d} • ${d >= "2026-07-20" ? "Verified / Answered" : "Verified / Called"}`;
                  }}
                  contentStyle={{
                    borderRadius: 14,
                    border: "1px solid #e2e8f0",
                    boxShadow: "0 12px 30px rgba(15, 23, 42, 0.10)",
                  }}
                />
                <Line
                  type="stepAfter"
                  dataKey="target"
                  name="Target %"
                  stroke="#16a34a"
                  strokeWidth={2.5}
                  strokeDasharray="7 5"
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
                <Legend verticalAlign="bottom" height={36} />

                {effectiveResourceType === "ALL" || effectiveResourceType === "BEAT" ? (
                  <Line
                    type="monotone"
                    dataKey="allIntegrity"
                    name="All Resources Integrity %"
                    stroke={LINE_COLORS[0]}
                    strokeWidth={3}
                    dot={{ r: 4, strokeWidth: 2, fill: "#ffffff" }}
                    activeDot={{ r: 6, strokeWidth: 2 }}
                    label={createLineLabel(LINE_COLORS[0])}
                  />
                ) : null}

                {visibleResourceTypes.map((resourceType, index) => {
                  const color =
                    LINE_COLORS[
                      effectiveResourceType === "ALL"
                        ? (index + 1) % LINE_COLORS.length
                        : index % LINE_COLORS.length
                    ];

                  return (
                    <Line
                      key={resourceType}
                      type="monotone"
                      dataKey={lineDataKey(resourceType)}
                      name={`${resourceType} Integrity %`}
                      stroke={color}
                      strokeWidth={3}
                      dot={{ r: 4, strokeWidth: 2, fill: "#ffffff" }}
                      activeDot={{ r: 6, strokeWidth: 2 }}
                      label={createLineLabel(color)}
                    />
                  );
                })}
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>
    </div>
  );
}

type SummaryCardProps = {
  label: string;
  value: string;
  subtext: string;
};

function SummaryCard({ label, value, subtext }: SummaryCardProps) {
  const isHigh = label === "Highest Date";
  const isLow = label === "Lowest Date";

  return (
    <div
      className={`rounded-2xl border px-4 py-4 ${
        isHigh
          ? "border-green-200 bg-green-50"
          : isLow
            ? "border-red-200 bg-red-50"
            : "border-slate-200 bg-slate-50"
      }`}
    >
      <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
        {label}
      </div>
      <div className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
        {value}
      </div>
      <div className="mt-2 text-sm text-slate-500">{subtext}</div>
    </div>
  );
}

type MultiSelectResourceCodeProps = {
  options: string[];
  selected: string[];
  onChange: (value: string[]) => void;
};

function MultiSelectResourceCode({
  options,
  selected,
  onChange,
}: MultiSelectResourceCodeProps) {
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
    if (selected.length === 0) return "All Resource Codes";
    if (allSelected) return "All Resource Codes selected";
    if (selected.length === 1) return selected[0];
    return `${selected.length} Resource Codes selected`;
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
        className="flex h-[46px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3 text-left text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
      >
        <span className="truncate text-gray-700">{buttonLabel}</span>
        <div className="ml-3 flex items-center gap-2">
          {selected.length > 0 ? (
            <span className="text-xs text-gray-500">{selected.length}</span>
          ) : null}
          <Search className="h-4 w-4 text-gray-500" />
        </div>
      </button>

      {open ? (
        <div className="absolute z-[120] mt-2 w-full rounded-xl border bg-white p-2 shadow-lg">
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search resource code..."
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
            <span>Select All Resource Codes</span>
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
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          <div className="max-h-56 overflow-y-auto">
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-2 text-sm text-gray-500">
                No mapped resource code found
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
