"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronDown, Download, RefreshCw, Search, X } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { ProjectFilterBar } from "../components/ProjectFilterBar";
import { PublicationStatusNotice } from "../components/PublicationStatusNotice";
import { useProjectContext } from "../components/ProjectContext";
import { intersectBaCodes, useProjectScopeBaCodes } from "../components/useProjectScopeBaCodes";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";

type ResourceType = "ALL" | "TMR" | "BA";

type FilterState = {
  dateFrom: string;
  dateTo: string;
  resourceType: ResourceType;
  baCodes: string[];
};

type ExportRow = Record<string, any>;

export default function DataExportPage() {
  const { selection } = useProjectContext();
  const [filters, setFilters] = useState<FilterState>({
    dateFrom: "",
    dateTo: "",
    resourceType: "ALL",
    baCodes: [],
  });
  const [dateToConfirmed, setDateToConfirmed] = useState(false);

  const [allBaOptions, setAllBaOptions] = useState<string[]>([]);
  const [loadingBaCodes, setLoadingBaCodes] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const projectScopeFilter = useProjectScopeBaCodes({ dateFrom: dateToConfirmed ? (filters.dateFrom || null) : null, dateTo: dateToConfirmed ? (filters.dateTo || null) : null });

  async function loadBACodes() {
    try {
      setLoadingBaCodes(true);

      const pageSize = 1000;
      let from = 0;
      const data: Array<{ ba_code: string | null }> = [];

      while (true) {
        const { data: page, error } = await supabase
          .from("published_full_master_export")
          .select("ba_code")
          .not("ba_code", "is", null)
          .order("id", { ascending: true })
          .range(from, from + pageSize - 1);

        if (error) throw error;
        const rows = (page ?? []) as Array<{ ba_code: string | null }>;
        data.push(...rows);
        if (rows.length < pageSize) break;
        from += pageSize;
      }

      const options = Array.from(
new Set(
  data
    .map((item) => item.ba_code?.trim())
    .filter((value): value is string => Boolean(value))
)
).sort((a, b) =>
  a.localeCompare(b, undefined, {
          numeric: true,
          sensitivity: "base",
        })
      ) as string[];

      setAllBaOptions(options);
    } catch (error) {
      console.error("Failed to load BA codes:", error);
      setAllBaOptions([]);
    } finally {
      setLoadingBaCodes(false);
    }
  }

  useEffect(() => {
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      setAllBaOptions([]);
      return;
    }
    void loadBACodes();
  }, [filters.dateFrom, filters.dateTo]);

  const filteredBaOptions = useMemo(() => {
    if (filters.resourceType === "ALL") return allBaOptions;

    return allBaOptions.filter((code) =>
      code.toUpperCase().startsWith(filters.resourceType)
    );
  }, [allBaOptions, filters.resourceType]);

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
      resourceType: "ALL",
      baCodes: [],
    });
    setErrorMessage("");
  }

  async function fetchAllFilteredRows() {
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) return [];
    if (!projectScopeFilter.ready) {
      throw new Error("Project scope is still loading. Please try again in a moment.");
    }
    if (projectScopeFilter.error) throw new Error(projectScopeFilter.error);
    const pageSize = 1000;
    let from = 0;
    let allRows: ExportRow[] = [];

    while (true) {
      let query = supabase
        .from("published_full_master_export")
        .select("*")
        .order("id", { ascending: true })
        .range(from, from + pageSize - 1);

      if (filters.dateFrom) {
        query = query.gte("record_date", filters.dateFrom);
      }

      if (filters.dateTo) {
        query = query.lte("record_date", filters.dateTo);
      }

      const effectiveResourceType = selection.resourceTypeCode || (filters.resourceType !== "ALL" ? filters.resourceType : null);
      if (effectiveResourceType && !projectScopeFilter.active) {
        query = query.eq("resource_type", effectiveResourceType);
      }

      const effectiveBaCodes = intersectBaCodes(filters.baCodes, projectScopeFilter.baCodes, projectScopeFilter.active);
      if (projectScopeFilter.active && effectiveBaCodes.length === 0) return [];
      if (effectiveBaCodes.length > 0) {
        query = query.in("ba_code", effectiveBaCodes);
      }

      const { data, error } = await query;

      if (error) throw error;

      const rows = data ?? [];
      allRows = [...allRows, ...rows];

      if (rows.length < pageSize) break;

      from += pageSize;
    }

    return allRows;
  }

  function convertRowsToCsv(rows: ExportRow[]) {
    if (rows.length === 0) return "";

    const columns = Object.keys(rows[0]);

    const escapeCsvValue = (value: any) => {
      if (value === null || value === undefined) return "";
      const text = String(value).replace(/"/g, '""');
      return `"${text}"`;
    };

    const header = columns.map(escapeCsvValue).join(",");
    const body = rows.map((row) =>
      columns.map((column) => escapeCsvValue(row[column])).join(",")
    );

    return [header, ...body].join("\n");
  }

function downloadCsv(csv: string) {
  const fromDate = filters.dateFrom || "all-start";
  const toDate = filters.dateTo || "all-end";
  const fileName = `raw-data-from-${fromDate}-to-${toDate}.csv`;

    const blob = new Blob(["\uFEFF" + csv], {
      type: "text/csv;charset=utf-8;",
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();

    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  async function handleDownload() {
    try {
      setDownloading(true);
      setErrorMessage("");

      const rows = await fetchAllFilteredRows();

      if (rows.length === 0) {
        setErrorMessage("No data found for selected filters.");
        return;
      }

      const csv = convertRowsToCsv(rows);
      downloadCsv(csv);
    } catch (error: any) {
      console.error("Download failed:", error);
      setErrorMessage(error?.message || "Failed to download data.");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="min-h-screen space-y-6 bg-slate-50 px-1 py-3">
      <LoadingProgressOverlay
        open={loadingBaCodes || downloading}
         title={downloading ? "Preparing your download" : "Getting filters ready"}
         detail={downloading ? "We are gathering your selected information into a file." : "We are getting the available choices ready for you."}
      />
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Data Export
        </h1>
        <p className="mt-1 text-sm font-medium text-slate-500">
          Download raw data from Full Master Export using date, resource type, and BA filters.
        </p>
      </section>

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
                className="w-full rounded-2xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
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

                className="w-full rounded-2xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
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
              value={filters.resourceType}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  resourceType: e.target.value as ResourceType,
                  baCodes: [],
                }))
              }
              className="h-[46px] w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
            >
              <option value="ALL">All Resources</option>
              <option value="TMR">TMR</option>
              <option value="BA">BA</option>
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
            />
          </div>

          <div className="flex items-end">
            <button
              type="button"
              onClick={() => void loadBACodes()}
              className="inline-flex h-[46px] w-full items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              <RefreshCw className="h-4 w-4" />
              {loadingBaCodes ? "Loading..." : "Refresh"}
            </button>
          </div>

          <div className="flex items-end">
            <button
              type="button"
              onClick={resetFilters}
              className="h-[46px] w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Reset Filters
            </button>
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <p className="text-sm font-medium text-slate-500">
            Download will include all matching rows from <span className="font-semibold text-slate-700">raw data</span>.
          </p>

      <button
  type="button"
  onClick={() => void handleDownload()}
  disabled={downloading}
  className="inline-flex h-[48px] min-w-[210px] items-center justify-center gap-2 rounded-2xl bg-black px-6 text-sm font-semibold text-white transition hover:opacity-90 disabled:cursor-wait disabled:opacity-70"
>
  {downloading ? (
    <>
      <RefreshCw className="h-4 w-4 animate-spin" />
       Preparing your file...
    </>
  ) : (
    <>
      <Download className="h-4 w-4" />
      Download Raw Data
    </>
  )}
</button>
        </div>
      </section>

      {errorMessage ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          {errorMessage}
        </div>
      ) : null}
    </div>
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
        <div className="absolute z-[120] mt-2 w-full rounded-xl border bg-white p-2 shadow-lg">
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
              <div className="px-3 py-2 text-sm text-gray-500">No BA code found</div>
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
