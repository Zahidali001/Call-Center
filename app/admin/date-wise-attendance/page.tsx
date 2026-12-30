"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, Search, X } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import { ProjectFilterBar } from "../components/ProjectFilterBar";
import { PublicationStatusNotice } from "../components/PublicationStatusNotice";
import { useProjectContext } from "../components/ProjectContext";
import { intersectBaCodes, useProjectScopeBaCodes } from "../components/useProjectScopeBaCodes";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type AttendanceRow = {
  record_date: string | null;
  ba_code: string | null;
  resource_type: string | null;
  pack_sales: number | string | null;
};

type FilterState = {
  dateFrom: string;
  dateTo: string;
  baCodes: string[];
  teamCodes: string[];
};

type AttendanceTargetRow = {
  project_scope_id: string;
  attendance_target: number;
  effective_from: string;
  effective_to: string | null;
};

type ChartRow = {
  date: string;
  allResources: number;
  tmrResources: number;
  baResources: number;
  targetResources: number | null;
};

type AttendanceSummary = {
  avgActive: number;
  highestDate: string;
  highestValue: number;
  lowestDate: string;
  lowestValue: number;
};

const BA_MIN_DAILY_PACK_SALES = 3;

const valueLabel = (color: string) => {
  return ({ x, y, value, index }: any) => {
    if (typeof x !== "number" || typeof y !== "number") return null;
    if (value === undefined || value === null) return null;

    return (
      <text
        x={index === 0 ? x + 24 : x}
        y={y - 12}
        textAnchor={index === 0 ? "start" : "middle"}
        fontSize={13}
        fontWeight={900}
        fill={color}
        style={{ paintOrder: "stroke", stroke: "#fff", strokeWidth: 5 }}
      >
        {value}
      </text>
    );
  };
};

async function fetchAllRows<T>(queryBuilder: any): Promise<T[]> {
  const pageSize = 1000;
  let from = 0;
  let allRows: T[] = [];

  while (true) {
    const { data, error } = await queryBuilder.range(from, from + pageSize - 1);

    if (error) throw error;

    const rows = (data as T[]) || [];
    allRows.push(...rows);

    if (rows.length < pageSize) break;

    from += pageSize;
  }

  return allRows;
}

export default function DateWiseAttendancePage() {
  const { selection, scopes } = useProjectContext();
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
    baCodes: [],
    teamCodes: [],
  });
  const [dateToConfirmed, setDateToConfirmed] = useState(false);

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [attendanceTargets, setAttendanceTargets] = useState<AttendanceTargetRow[]>([]);
  const [allBaOptions, setAllBaOptions] = useState<string[]>([]);
  const [teamCodeOptions, setTeamCodeOptions] = useState<string[]>([]);
  const hasLoadedRef = useRef(false);
  const latestAttendanceRequestIdRef = useRef(0);
  const projectScopeFilter = useProjectScopeBaCodes({ dateFrom: dateToConfirmed ? (filters.dateFrom || null) : null, dateTo: dateToConfirmed ? (filters.dateTo || null) : null });
  const activeResourceType = selection.resourceTypeCode || "ALL";

  useEffect(() => {
    if (activeResourceType !== "BA" && filters.teamCodes.length > 0) {
      setFilters((prev) => ({
        ...prev,
        teamCodes: [],
      }));
    }
  }, [activeResourceType, filters.teamCodes.length]);

  async function loadAllBACodes() {
    try {
      const data = await fetchAllRows<{ ba_code: string | null }>(
        supabase
          .from("contacts_master")
          .select("ba_code")
          .not("ba_code", "is", null)
          .gte("record_date", filters.dateFrom)
          .lte("record_date", filters.dateTo)
          .order("id", { ascending: true })
      );

      const options = Array.from(
        new Set(data.map((item) => item.ba_code?.trim()).filter(Boolean))
      ).sort() as string[];

      setAllBaOptions(options);
    } catch (error) {
      console.error("Failed to load BA codes:", error);
      setAllBaOptions([]);
    }
  }

  async function loadTeamCodes() {
    try {
      const data = await fetchAllRows<{ team_code: string | null }>(
        supabase
          .from("contacts_master")
          .select("team_code")
          .not("team_code", "is", null)
          .eq("resource_type", "BA")
          .gte("record_date", filters.dateFrom)
          .lte("record_date", filters.dateTo)
          .order("id", { ascending: true })
      );

      const options = Array.from(
        new Set(
          data
            .map((item) => item.team_code?.trim())
            .filter(Boolean)
        )
      ).sort() as string[];

      setTeamCodeOptions(options);
    } catch (error) {
      console.error("Failed to load team codes:", error);
      setTeamCodeOptions([]);
    }
  }

  async function loadAttendanceData() {
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      latestAttendanceRequestIdRef.current += 1;
      setRows([]);
      setLoading(false);
      return;
    }
    const requestId = latestAttendanceRequestIdRef.current + 1;
    latestAttendanceRequestIdRef.current = requestId;
    try {
      setLoading(true);
      setErrorMessage("");

      if (projectScopeFilter.error) {
        throw new Error(`Project filter error: ${projectScopeFilter.error}`);
      }

      const effectiveBaCodes = intersectBaCodes(
        filters.baCodes.map((code) => code.trim().toUpperCase()),
        projectScopeFilter.baCodes.map((code) => code.trim().toUpperCase()),
        projectScopeFilter.active
      );
      if (projectScopeFilter.active && effectiveBaCodes.length === 0) {
        if (requestId !== latestAttendanceRequestIdRef.current) return;
        setRows([]);
        setLoading(false);
        return;
      }
      const phaseCode = String(selection.phaseCode ?? "").trim().toUpperCase();
      const territoryCode = String(selection.territoryCode ?? "").trim().toUpperCase();
      const reportScope =
        ((["X", "PX"].includes(phaseCode) && territoryCode === "RWP") || activeResourceType === "BEAT")
          ? "beat"
          : "regular";
      const selectedDataResourceTypes =
        !projectScopeFilter.active && activeResourceType !== "ALL" && activeResourceType !== "BEAT"
          ? [activeResourceType]
          : null;

      const data = await fetchAllRows<AttendanceRow>(
        supabase.rpc("get_admin_date_wise_attendance_v1", {
          p_date_from: filters.dateFrom,
          p_date_to: filters.dateTo,
          p_report_scope: reportScope,
          p_resource_types: selectedDataResourceTypes,
          p_ba_codes: effectiveBaCodes.length > 0 ? effectiveBaCodes : null,
          p_team_codes:
            activeResourceType === "BA" && filters.teamCodes.length > 0
              ? filters.teamCodes
              : null,
        })
      );
      if (requestId !== latestAttendanceRequestIdRef.current) return;
      setRows(data);
    } catch (error: any) {
      if (requestId !== latestAttendanceRequestIdRef.current) return;
      console.error("Date wise attendance fetch failed:", error);
      setErrorMessage(error?.message || "Failed to load attendance data.");
      setRows([]);
    } finally {
      if (requestId === latestAttendanceRequestIdRef.current) setLoading(false);
    }
  }

  async function loadAttendanceTargets() {
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      setAttendanceTargets([]);
      return;
    }
    if (projectScopeFilter.active && projectScopeFilter.selectedScopeIds.length === 0) {
      setAttendanceTargets([]);
      return;
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error("Session not available.");

    const params = new URLSearchParams({
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
    });

    if (projectScopeFilter.active) {
      params.set("scopeIds", projectScopeFilter.selectedScopeIds.join(","));
    }

      const response = await fetchWithTimeout(`/api/admin/attendance-targets?${params.toString()}`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
      cache: "no-store",
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Unable to load attendance targets.");

    setAttendanceTargets(Array.isArray(payload.targets) ? payload.targets : []);
  }

  useEffect(() => {
    if (hasLoadedRef.current) return;
    hasLoadedRef.current = true;
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!hasLoadedRef.current) return;
    if (!projectScopeFilter.ready) {
      latestAttendanceRequestIdRef.current += 1;
      setLoading(true);
      return;
    }
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      latestAttendanceRequestIdRef.current += 1;
      setRows([]);
      setLoading(false);
      return;
    }
    void loadAllBACodes();
    void loadTeamCodes();
    void loadAttendanceData();
    void loadAttendanceTargets().catch((error: any) => {
      setAttendanceTargets([]);
      setErrorMessage(error?.message || "Unable to load attendance targets.");
    });
  }, [
    filters,
    dateToConfirmed,
    selection.phaseCode,
    selection.territoryCode,
    selection.resourceTypeCode,
    projectScopeFilter.loading,
    projectScopeFilter.ready,
    projectScopeFilter.baCodes.join("|"),
    projectScopeFilter.selectedScopeIds.join("|"),
  ]);

  const filteredBaOptions = useMemo(() => {
    const scopedCodes = projectScopeFilter.active
      ? new Set(projectScopeFilter.baCodes.map((code) => code.toUpperCase()))
      : null;

    return allBaOptions.filter((code) =>
      (!scopedCodes || scopedCodes.has(code.toUpperCase())) &&
      (activeResourceType === "ALL" || code.toUpperCase().startsWith(activeResourceType))
    );
  }, [
    allBaOptions,
    activeResourceType,
    projectScopeFilter.active,
    projectScopeFilter.baCodes,
  ]);

  const chartData = useMemo<ChartRow[]>(() => {
    const grouped = new Map<
      string,
      {
        all: Set<string>;
        tmr: Set<string>;
        baPackSales: Map<string, number>;
      }
    >();

    rows.forEach((row) => {
      const date = row.record_date?.slice(0, 10);
      const resource = row.ba_code?.trim();

      if (!date || !resource) return;

      if (!grouped.has(date)) {
        grouped.set(date, {
          all: new Set<string>(),
          tmr: new Set<string>(),
          baPackSales: new Map<string, number>(),
        });
      }

      const bucket = grouped.get(date)!;

      const resolvedResourceType =
        projectScopeFilter.active && selection.resourceTypeCode
          ? selection.resourceTypeCode
          : row.resource_type?.trim().toUpperCase();

      if (resolvedResourceType === "TMR") {
        bucket.tmr.add(resource);
      }

      if (resolvedResourceType === "BA" || resolvedResourceType === "BEAT") {
        bucket.baPackSales.set(
          resource,
          (bucket.baPackSales.get(resource) || 0) + Number(row.pack_sales || 0)
        );
      }

      if (resolvedResourceType === "TMR") {
        bucket.all.add(`TMR:${resource}`);
      }
    });

    return Array.from(grouped.entries())
      .map(([date, value]) => {
        const presentBaCount = Array.from(value.baPackSales.values()).filter(
          (packSales) => packSales >= BA_MIN_DAILY_PACK_SALES
        ).length;

        const targetsForDate = attendanceTargets.filter((target) => {
          const startsOnOrBeforeDate = target.effective_from <= date;
          const endsOnOrAfterDate = !target.effective_to || target.effective_to >= date;
          return startsOnOrBeforeDate && endsOnOrAfterDate;
        });
        const targetResources = targetsForDate.length > 0
          ? targetsForDate.reduce((sum, target) => sum + Number(target.attendance_target || 0), 0)
          : null;

        return {
          date,
          allResources: value.tmr.size + presentBaCount,
          tmrResources: value.tmr.size,
          baResources: presentBaCount,
          targetResources,
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [rows, attendanceTargets, projectScopeFilter.active, selection.resourceTypeCode]);

  const attendanceSummary = useMemo<AttendanceSummary | null>(() => {
    if (chartData.length === 0) return null;

    const getSelectedValue = (item: ChartRow) => {
      if (activeResourceType === "TMR") return item.tmrResources;
      if (activeResourceType === "BA") return item.baResources;
      return item.allResources;
    };

    const total = chartData.reduce((sum, item) => sum + getSelectedValue(item), 0);
    const avgActive = Number((total / chartData.length).toFixed(1));

    const highest = chartData.reduce((max, item) =>
      getSelectedValue(item) > getSelectedValue(max) ? item : max
    );

    const lowest = chartData.reduce((min, item) =>
      getSelectedValue(item) < getSelectedValue(min) ? item : min
    );

    return {
      avgActive,
      highestDate: highest.date,
      highestValue: getSelectedValue(highest),
      lowestDate: lowest.date,
      lowestValue: getSelectedValue(lowest),
    };
  }, [chartData, activeResourceType]);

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
    });
  }

  return (
    <div className="min-h-screen space-y-6 bg-slate-50 px-1 py-3">
      <LoadingProgressOverlay open={loading} title="Preparing the attendance report" detail="We are bringing together attendance details for your dates." />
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
              emptyLabel="No BA code found"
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
                emptyLabel="No team code found"
              />
            </div>
          ) : null}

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
            Date Wise Attendance
          </h2>
          <p className="text-sm font-medium text-slate-500">
            Active resources by date with daily target benchmark
          </p>
        </div>

        {!loading && attendanceSummary ? (
          <div className="mb-5 grid grid-cols-1 gap-3 md:grid-cols-3">
            <SummaryCard
              label="Average Active Resources"
              value={attendanceSummary.avgActive}
              subtext="Average across selected dates"
            />
            <SummaryCard
              label="Highest Date"
              value={attendanceSummary.highestValue}
              subtext={attendanceSummary.highestDate}
            />
            <SummaryCard
              label="Lowest Date"
              value={attendanceSummary.lowestValue}
              subtext={attendanceSummary.lowestDate}
            />
          </div>
        ) : null}

        <div className="h-[650px] w-full">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              Loading chart...
            </div>
          ) : chartData.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              No attendance data available for selected filters.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={590}>
              <LineChart
                data={chartData}
                margin={{ top: 95, right: 45, left: 10, bottom: 35 }}
              >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis
                  dataKey="date"
                  tickFormatter={(date) => {
                    const d = new Date(date);
                    const day = d.getDate().toString().padStart(2, "0");
                    const month = (d.getMonth() + 1).toString().padStart(2, "0");
                    const year = d.getFullYear().toString().slice(-2);

                    return `${day}-${month}-${year}`;
                  }}
                />
                <YAxis
                  allowDecimals={false}
                  domain={[0, "auto"]}
                  padding={{ top: 30, bottom: 30 }}
                />

                <Tooltip
                  formatter={(value, name) => {
                    if (name === "allResources") {
                      return [value, "All Active Resources"];
                    }
                    if (name === "tmrResources") {
                      return [value, "TMR Active Resources"];
                    }
                    if (name === "baResources") {
                      return [value, "BA Active Resources"];
                    }
                    if (name === "targetResources") {
                      return [value, "Project Attendance Target"];
                    }

                    return [value, name];
                  }}
                />

                <Legend
                  verticalAlign="bottom"
                  height={36}
                  formatter={(value) => (
                    <span className="text-sm font-semibold text-slate-700">
                      {value}
                    </span>
                  )}
                />

                {activeResourceType === "ALL" ? (
                  <>
                    <Line
                      type="monotone"
                      dataKey="allResources"
                      name="All Active Resources"
                      stroke="#0f766e"
                      strokeWidth={3}
                      dot={{ r: 4, strokeWidth: 2, fill: "#ffffff" }}
                      label={valueLabel("#0f766e")}
                    />
                    <Line
                      type="monotone"
                      dataKey="tmrResources"
                      name="TMR Active Resources"
                      stroke="#ea580c"
                      strokeWidth={3}
                      dot={{ r: 4, strokeWidth: 2, fill: "#ffffff" }}
                      label={valueLabel("#ea580c")}
                    />
                    <Line
                      type="monotone"
                      dataKey="baResources"
                      name="BA Active Resources"
                      stroke="#7c3aed"
                      strokeWidth={3}
                      dot={{ r: 4, strokeWidth: 2, fill: "#ffffff" }}
                      label={valueLabel("#7c3aed")}
                    />
                  </>
                ) : activeResourceType === "TMR" ? (
                  <Line
                    type="monotone"
                    dataKey="tmrResources"
                    name="TMR Active Resources"
                    stroke="#ea580c"
                    strokeWidth={3}
                    dot={{ r: 4, strokeWidth: 2, fill: "#ffffff" }}
                    label={valueLabel("#ea580c")}
                  />
                ) : (
                  <Line
                    type="monotone"
                    dataKey="baResources"
                    name={activeResourceType === "BEAT" ? "Beat Active Resources" : "BA Active Resources"}
                    stroke="#7c3aed"
                    strokeWidth={3}
                    dot={{ r: 4, strokeWidth: 2, fill: "#ffffff" }}
                    label={valueLabel("#7c3aed")}
                  />
                )}

                <Line
                  type="stepAfter"
                  dataKey="targetResources"
                  name="Project Attendance Target"
                  stroke="#16a34a"
                  strokeWidth={3}
                  strokeDasharray="7 5"
                  connectNulls={false}
                  dot={{ r: 3, strokeWidth: 2, fill: "#ffffff" }}
                  label={valueLabel("#16a34a")}
                />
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
  value: number | string;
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

type MultiSelectBAProps = {
  options: string[];
  selected: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  selectAllLabel?: string;
  emptyLabel?: string;
};

function MultiSelectBA({
  options,
  selected,
  onChange,
  placeholder = "All",
  searchPlaceholder = "Search...",
  selectAllLabel = "Select All",
  emptyLabel = "No option found",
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
        <span className="truncate">{buttonLabel}</span>
        <div className="ml-3 flex items-center gap-2">
          {selected.length > 0 ? (
            <span className="text-xs text-gray-500">{selected.length}</span>
          ) : null}
          <Search className="h-4 w-4 text-gray-500" />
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
              <div className="px-3 py-2 text-sm text-gray-500">{emptyLabel}</div>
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
