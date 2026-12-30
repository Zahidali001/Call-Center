"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, Loader2, Search } from "lucide-react";
import * as XLSX from "xlsx-js-style";
import { supabase } from "@/lib/supabase/client";
import { ProjectFilterBar } from "../components/ProjectFilterBar";
import { PublicationStatusNotice } from "../components/PublicationStatusNotice";
import { useProjectContext } from "../components/ProjectContext";
import { intersectBaCodes, useProjectScopeBaCodes } from "../components/useProjectScopeBaCodes";

type ResourceType = "ALL" | string;

type Filters = {
  dateFrom: string;
  dateTo: string;
  baCodes: string[];
  resourceType: ResourceType;
};

type BAOptionRow = {
  baCode: string;
  resourceType: string;
};

type DownloadNotice = {
  title: string;
  message: string;
  details?: string;
  tone: "error" | "info";
};

function getIntegrityDownloadErrorNotice(error: unknown): DownloadNotice {
  const fields: { message?: unknown; details?: unknown; hint?: unknown } =
    typeof error === "object" && error !== null
      ? error as { message?: unknown; details?: unknown; hint?: unknown }
      : {};
  const errorText = [fields.message, fields.details, fields.hint]
    .filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
    .join(" ");

  if (/current_brand/i.test(errorText) && /does not exist|not found/i.test(errorText)) {
    return {
      title: "Report data needs an update",
      message: "The report is missing the Current Brand field it needs to create the file. Your selections are okay. Please ask your system administrator to update the report data source, then try again.",
      details: "Support detail: current_brand is missing from the published report data.",
      tone: "error",
    };
  }

  if (/statement timeout|request timeout|gateway timeout|timed? out/i.test(errorText)) {
    return {
      title: "This report took too long to load",
      message: "Try a shorter date range or select fewer BA codes. If it keeps happening, ask your system administrator to check the report data.",
      details: errorText || undefined,
      tone: "error",
    };
  }

  return {
    title: "We couldn't download this report",
    message: "We couldn't load the information needed for this file. Check your connection and try again. If the problem continues, contact your system administrator.",
    details: errorText || undefined,
    tone: "error",
  };
}

/**
 * Reads resource access from sessionStorage.
 *
 * Examples supported:
 *   ["TMR", "BA"]
 *   "TMR"
 *   "TMR,BA"
 *   "TMR|BA"
 *   "TMR;BA"
 *   ["TMR"]
 *
 * IMPORTANT:
 * Resource types are NOT hard-coded here.
 * Whatever resource types exist in the user's saved access are accepted.
 */
function parseAllowedResourceTypes(
  savedAccess: string | null,
  isSuperadmin: boolean
): string[] {
  if (!savedAccess?.trim()) {
    return isSuperadmin ? [] : [];
  }

  let rawValues: unknown[] = [];

  try {
    const parsed = JSON.parse(savedAccess);
    rawValues = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    rawValues = savedAccess
      .replace(/[\[\]{}"]/g, "")
      .split(/[,|;]/)
      .map((value) => value.trim());
  }

  const normalized = rawValues
    .map((value) => String(value).trim().toUpperCase())
    .filter(Boolean);

  if (normalized.includes("ALL")) {
    return ["ALL"];
  }

  return Array.from(new Set(normalized));
}

function normalizeText(value?: string | null) {
  return (value || "").trim().toLowerCase();
}

export default function IntegrityReportsPage() {
  const today = useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = `${now.getMonth() + 1}`.padStart(2, "0");
    const day = `${now.getDate()}`.padStart(2, "0");

    return `${year}-${month}-${day}`;
  }, []);

  const [filters, setFilters] = useState<Filters>({
    dateFrom: "",
    dateTo: "",
    baCodes: [],
    resourceType: "ALL",
  });
  const [dateToConfirmed, setDateToConfirmed] = useState(false);

  const [allowedResourceTypes, setAllowedResourceTypes] = useState<string[]>(
    []
  );

  const [sessionReady, setSessionReady] = useState(false);
  const [baOptionRows, setBaOptionRows] = useState<BAOptionRow[]>([]);
  const [downloading, setDownloading] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState("");
  const [downloadNotice, setDownloadNotice] = useState<DownloadNotice | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);

  const { selection, reset: resetProjectContext } = useProjectContext();
  const projectScopeFilter = useProjectScopeBaCodes({
    dateFrom: dateToConfirmed ? (filters.dateFrom || null) : null,
    dateTo: dateToConfirmed ? (filters.dateTo || null) : null,
  });
  const effectiveResourceType = selection.resourceTypeCode || filters.resourceType;
  const selectedPhaseCode = String(selection.phaseCode ?? "").trim().toUpperCase();
  const selectedTerritoryCode = String(selection.territoryCode ?? "").trim().toUpperCase();
  const reportScope =
    ((selectedPhaseCode === "X" || selectedPhaseCode === "PX") && selectedTerritoryCode === "RWP") ||
    effectiveResourceType === "BEAT"
      ? "beat"
      : "regular";
  const effectiveBaCodes = useMemo(
    () => intersectBaCodes(filters.baCodes, projectScopeFilter.baCodes, projectScopeFilter.active),
    [filters.baCodes, projectScopeFilter.baCodes, projectScopeFilter.active]
  );

  // ============================================================
  // LOAD USER ACCESS
  // ============================================================

  useEffect(() => {
    const savedAccess =
      typeof window !== "undefined"
        ? sessionStorage.getItem("admin_resource_type_access")
        : null;

    const canViewIntegrityReports =
      typeof window !== "undefined"
        ? sessionStorage.getItem("admin_can_view_integrity_reports")
        : null;

    const currentRole =
      typeof window !== "undefined"
        ? sessionStorage.getItem("admin_role_verified")
        : null;

    const isSuperadmin = currentRole === "superadmin";

    if (!isSuperadmin && canViewIntegrityReports !== "true") {
      setAccessDenied(true);
      setSessionReady(true);
      return;
    }

    const nextAllowed = parseAllowedResourceTypes(
      savedAccess,
      isSuperadmin
    );

    /**
     * For a restricted user, missing/invalid resource access means denied.
     *
     * For a superadmin:
     * If their access explicitly says ALL, they can use ALL.
     *
     * We deliberately do NOT invent TMR/BA/DE here.
     */
    if (!isSuperadmin && nextAllowed.length === 0) {
      setAccessDenied(true);
      setSessionReady(true);
      return;
    }

    /**
     * Superadmin with no explicit resource list:
     *
     * We allow the page to load, but the available resource types
     * will be discovered from resource_types below.
     */
    setAccessDenied(false);
    setAllowedResourceTypes(nextAllowed);

    setFilters((prev) => ({
      ...prev,
      resourceType:
        nextAllowed.length === 1 && nextAllowed[0] !== "ALL"
          ? nextAllowed[0]
          : "ALL",
      baCodes: [],
    }));

    setSessionReady(true);
  }, []);

  // ============================================================
  // LOAD RESOURCE TYPES
  //
  // IMPORTANT:
  // Resource types come directly from resource_types.
  // We do NOT scan contacts_master just to build this dropdown.
  // ============================================================

  useEffect(() => {
    if (!sessionReady || accessDenied) return;
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) return;

    const controller = new AbortController();
    let cancelled = false;

    async function loadResourceTypes() {
      try {
        const { data, error } = await supabase
          .from("resource_types")
          .select("code, name, is_active, display_order")
          .eq("is_active", true)
          .order("display_order", { ascending: true })
          .abortSignal(controller.signal);

        if (error) {
          console.error("Failed to load resource types:", error);
          if (!cancelled) setAllowedResourceTypes([]);
          return;
        }

        const dbResourceTypes = (data ?? [])
          .map((item: any) =>
            String(item.code ?? item.name ?? "").trim().toUpperCase()
          )
          .filter(Boolean);

        const uniqueDbTypes = Array.from(new Set(dbResourceTypes));
        const accessIsAll =
          allowedResourceTypes.includes("ALL") ||
          allowedResourceTypes.length === 0;

        if (accessIsAll) {
          // Keep ALL access dynamic: the dropdown is driven by resource_types.
          if (!cancelled) {
            setAllowedResourceTypes(["ALL", ...uniqueDbTypes]);
          }
        } else {
          // Restricted users only see active resource types that they are
          // actually allowed to access.
          const permitted = uniqueDbTypes.filter((type) =>
            allowedResourceTypes.includes(type)
          );

          if (!cancelled) {
            setAllowedResourceTypes(permitted);
          }
        }
      } catch (err) {
        console.error("Unexpected resource type lookup error:", err);
      }
    }

    void loadResourceTypes();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    sessionReady,
    accessDenied,
    filters.dateFrom,
    filters.dateTo,
    dateToConfirmed,
  ]);

  // ============================================================
  // RESOURCE TYPE OPTIONS
  //
  // This is now entirely local after resource_types is loaded.
  // Changing the resource type does NOT query contacts_master.
  // ============================================================

  const availableResourceTypes = useMemo(() => {
    if (allowedResourceTypes.includes("ALL")) {
      return allowedResourceTypes
        .filter((type) => type !== "ALL")
        .sort((a, b) =>
          a.localeCompare(b, undefined, {
            numeric: true,
            sensitivity: "base",
          })
        );
    }

    return (Array.from(new Set(allowedResourceTypes)) as string[]).sort((a, b) =>
      a.localeCompare(b, undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );
  }, [allowedResourceTypes]);

  // ============================================================
  // LOAD BA CODES
  //
  // BA options are loaded separately. Resource type discovery does
  // not depend on this query anymore.
  // ============================================================

  useEffect(() => {
    if (!sessionReady || accessDenied) return;
    if (!filters.dateFrom || !filters.dateTo || !dateToConfirmed) {
      setBaOptionRows([]);
      return;
    }
    if (availableResourceTypes.length === 0) {
      setBaOptionRows([]);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    async function loadBACodes() {
      try {
        const resourceTypesToLoad =
          effectiveResourceType === "ALL"
            ? availableResourceTypes
            : [effectiveResourceType];

        if (resourceTypesToLoad.length === 0) {
          if (!cancelled) setBaOptionRows([]);
          return;
        }

        const { data, error } = await supabase
          .rpc("get_integrity_report_ba_options", {
            p_date_from: filters.dateFrom,
            p_date_to: filters.dateTo,
            p_resource_types: resourceTypesToLoad,
          })
          .abortSignal(controller.signal);

        if (error) throw error;

        const uniqueRows = (data ?? []).flatMap((row: {
          resource_type: string;
          ba_codes: string[] | null;
        }) => (row.ba_codes ?? []).map((baCode) => ({
          baCode: String(baCode).trim(),
          resourceType: String(row.resource_type).trim().toUpperCase(),
        }))).filter((item: BAOptionRow) => item.baCode && item.resourceType);

        if (!cancelled) setBaOptionRows(uniqueRows);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error("Failed to load BA code options:", err);
        if (!cancelled) setBaOptionRows([]);
      }
    }

    void loadBACodes();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    sessionReady,
    accessDenied,
    effectiveResourceType,
    availableResourceTypes,
    filters.dateFrom,
    filters.dateTo,
    dateToConfirmed,
  ]);

  // ============================================================
  // BA OPTIONS BASED ON CURRENT RESOURCE FILTER
  // ============================================================

  const filteredBaOptions = useMemo(() => {
    const activeResourceTypes =
      effectiveResourceType === "ALL"
        ? availableResourceTypes
        : [effectiveResourceType];

    const codes = Array.from(
      new Set(
        baOptionRows
          .filter((item) => activeResourceTypes.includes(item.resourceType))
          .map((item) => item.baCode)
      )
    ) as string[];

    const scopedCodes = projectScopeFilter.active
      ? codes.filter((code) => projectScopeFilter.baCodes.includes(code))
      : codes;

    return scopedCodes.sort((a, b) =>
      a.localeCompare(b, undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );
  }, [
    baOptionRows,
    effectiveResourceType,
    availableResourceTypes,
    projectScopeFilter.active,
    projectScopeFilter.baCodes,
  ]);

  // ============================================================
  // DATE FILTERS
  // ============================================================

  // Selecting Date From also sets Date To, so there is no separate apply step.
  function handleDateFromChange(value: string) {
    setDateToConfirmed(Boolean(value));
    setFilters((prev) => ({
      ...prev,
      dateFrom: value,
      dateTo: value,
    }));
  }

  function handleDateToChange(value: string) {
    const dateTo = value && value < filters.dateFrom ? filters.dateFrom : value;
    setDateToConfirmed(Boolean(filters.dateFrom && dateTo));
    setFilters((prev) => ({
      ...prev,
      dateTo,
    }));
  }

  // ============================================================
  // RESET
  // ============================================================

  function resetFilters() {
    setDateToConfirmed(false);
    const defaultResourceType =
      availableResourceTypes.length === 1
        ? availableResourceTypes[0]
        : "ALL";

    resetProjectContext();
    setFilters({
      dateFrom: "",
      dateTo: "",
      baCodes: [],
      resourceType: defaultResourceType,
    });
  }

  // ============================================================
  // FETCH REPORT DATA
  //
  // Fetch published rows through a server-side function that classifies each
  // selected BA/date once, rather than evaluating scope rules per contact.
  // ============================================================

  async function fetchAllIntegrityRows() {
    if (!projectScopeFilter.ready) {
      throw new Error("Project scope is still loading. Please try again in a moment.");
    }
    if (projectScopeFilter.active && effectiveBaCodes.length === 0) {
      return [];
    }

    const pageSize = 1000;
    const baCodeBatchSize = 100;
    const baCodes = Array.from(new Set(effectiveBaCodes));
    const baCodeBatches: (string[] | null)[] = [];

    if (baCodes.length === 0) {
      baCodeBatches.push(null);
    } else {
      for (let index = 0; index < baCodes.length; index += baCodeBatchSize) {
        baCodeBatches.push(baCodes.slice(index, index + baCodeBatchSize));
      }
    }

    setDownloadStatus("Connecting to database...");

    const fetchBaCodeBatch = async (
      batchCodes: string[] | null,
      groupLabel: string,
      dateFrom = filters.dateFrom,
      dateTo = filters.dateTo,
    ): Promise<any[]> => {
      let pageNumber = 1;
      const batchRows: any[] = [];
      let cursorDate = "";
      let cursorId: number | null = null;

      while (true) {
        setDownloadStatus(
          `Downloading BA group ${groupLabel}, batch ${pageNumber}...`
        );

        const { data, error } = await supabase.rpc(
          "get_integrity_report_export_page",
          {
            p_date_from: dateFrom,
            p_date_to: dateTo,
            p_report_scope: reportScope,
            p_resource_type: projectScopeFilter.active
              ? "ALL"
              : effectiveResourceType,
            p_ba_codes: batchCodes,
            p_after_date: cursorDate || null,
            p_after_id: cursorId,
            p_page_size: pageSize,
          }
        );

        const errorText = error
          ? [error.message, error.details, error.hint].filter(Boolean).join(" ")
          : "";
        const errorStatus = error && "status" in error ? error.status : undefined;
        const timedOut = Boolean(error && (
          error.code === "57014" ||
          error.code === "REQUEST_TIMEOUT" ||
          errorStatus === 408 ||
          errorStatus === 504 ||
          /statement timeout|request timeout|gateway timeout|took longer than|timed? out/i.test(errorText)
        ));
        if (timedOut && pageNumber === 1) {
          if (batchCodes && batchCodes.length > 1) {
            const middle = Math.ceil(batchCodes.length / 2);
            const firstRows = await fetchBaCodeBatch(batchCodes.slice(0, middle), `${groupLabel}a`, dateFrom, dateTo);
            const remainingRows = await fetchBaCodeBatch(batchCodes.slice(middle), `${groupLabel}b`, dateFrom, dateTo);
            return [...firstRows, ...remainingRows];
          }
          if (dateFrom < dateTo) {
            const start = new Date(`${dateFrom}T00:00:00.000Z`);
            const end = new Date(`${dateTo}T00:00:00.000Z`);
            const middle = new Date((start.getTime() + end.getTime()) / 2);
            const middleDate = middle.toISOString().slice(0, 10);
            const nextDate = new Date(`${middleDate}T00:00:00.000Z`);
            nextDate.setUTCDate(nextDate.getUTCDate() + 1);
            const firstRows = await fetchBaCodeBatch(batchCodes, `${groupLabel}a`, dateFrom, middleDate);
            const remainingRows = await fetchBaCodeBatch(batchCodes, `${groupLabel}b`, nextDate.toISOString().slice(0, 10), dateTo);
            return [...firstRows, ...remainingRows];
          }
        }

        if (error) throw error;

        const responseRows = (data ?? []) as {
          id: number | string;
          record_date: string;
          row_data: any;
        }[];
        const pageRows = responseRows.map((item) => item.row_data);
        batchRows.push(...pageRows);

        if (responseRows.length < pageSize) break;

        const last = responseRows[responseRows.length - 1];
        cursorDate = String(last.record_date || "").slice(0, 10);
        cursorId = Number(last.id);
        if (!cursorDate || !Number.isFinite(cursorId)) {
          throw new Error("The integrity report could not continue paging safely. Please narrow the date range and retry.");
        }
        pageNumber += 1;
      }

      return batchRows;
    };

    const allRows: any[] = [];
    for (let index = 0; index < baCodeBatches.length; index += 1) {
      const result = await fetchBaCodeBatch(
        baCodeBatches[index],
        `${index + 1}/${baCodeBatches.length}`
      );
      if (allRows.length + result.length > 1_048_575) {
        throw new Error("This export is larger than Excel's row limit. Narrow the date range or select fewer BA codes and try again.");
      }
      allRows.push(...result);
      setDownloadStatus(`${allRows.length.toLocaleString()} records loaded...`);
    }

    allRows.sort(
      (left, right) =>
        String(left.record_date || "").localeCompare(String(right.record_date || "")) ||
        String(left.id || "").localeCompare(String(right.id || ""), undefined, {
          numeric: true,
        })
    );
    return allRows;
  }

  // ============================================================
  // ACCESS DENIED
  // ============================================================

  if (accessDenied) {
    return (
      <div className="min-h-screen space-y-6 bg-slate-50 px-1 py-3">
        <section className="rounded-3xl border border-red-200 bg-white p-6 shadow-sm">
          <h2 className="text-xl font-bold tracking-tight text-slate-900">
            Access denied
          </h2>

          <p className="mt-2 text-sm font-medium text-slate-500">
            You do not have permission to open Integrity Reports.
          </p>
        </section>
      </div>
    );
  }

  // ============================================================
  // DOWNLOAD REPORT
  // ============================================================

  async function handleDownloadReport() {
    setDownloadNotice(null);
    setDownloading(true);
    setDownloadStatus("Starting download...");

    try {
      const rows = await fetchAllIntegrityRows();

      if (rows.length === 0) {
        setDownloadNotice({
          title: "No published report data found",
          message: reportScope === "beat"
            ? "There is no published Beat data for the dates and filters you selected. Ask your supervisor to publish the Beat report date, then try again."
            : "There is no published data for the dates and filters you selected. Check the date range or ask your supervisor whether the report is published.",
          tone: "info",
        });
        return;
      }
      if (rows.length > 1_048_575) {
        throw new Error("This export is larger than Excel's row limit. Narrow the date range or select fewer BA codes and try again.");
      }

      setDownloadStatus("Preparing Excel summary...");

      const totalContacts = rows.length;

      const called = rows.filter(
        (r) => r.latest_call_status === "Called"
      ).length;

      const verified = rows.filter(
        (r) =>
          r.latest_call_status === "Called" &&
          r.latest_verification_status === "Verified"
      ).length;

      const percentText = (
        part: number,
        whole: number,
        digits = 1
      ) =>
        whole > 0
          ? `${((part / whole) * 100).toFixed(digits)}%`
          : "0%";

      const isAnsweredCall = (r: any) =>
        r.latest_call_status === "Called" &&
        normalizeText(r.latest_dialing_result) ===
          "answered";

      const notAnsweredRows = rows.filter(
        (r) =>
          r.latest_call_status === "Called" &&
          !isAnsweredCall(r)
      );

      const answeredRows = rows.filter((r) =>
        isAnsweredCall(r)
      );

      // ========================================================
      // NOT ANSWERED BREAKDOWN
      // ========================================================

      const notAnsweredBreakdown = [
        {
          label: "Power Off / Out of Range",
          count: notAnsweredRows.filter(
            (r) =>
              normalizeText(
                r.latest_dialing_result
              ) ===
              "not responding (power off/out of range)"
          ).length,
        },
        {
          label: "Ringing but No Answer",
          count: notAnsweredRows.filter(
            (r) =>
              normalizeText(
                r.latest_dialing_result
              ) === "ringing but no answer"
          ).length,
        },
        {
          label: "Invalid Number",
          count: notAnsweredRows.filter(
            (r) =>
              normalizeText(
                r.latest_dialing_result
              ) === "invalid number"
          ).length,
        },
        {
          label: "Not Available",
          count: notAnsweredRows.filter(
            (r) =>
              normalizeText(
                r.latest_dialing_result
              ) === "not available"
          ).length,
        },
        {
          label: "Hangup",
          count: notAnsweredRows.filter(
            (r) =>
              normalizeText(
                r.latest_dialing_result
              ) === "hangup"
          ).length,
        },
        {
          label: "Call Again",
          count: notAnsweredRows.filter(
            (r) =>
              normalizeText(
                r.latest_dialing_result
              ) === "call again"
          ).length,
        },
        {
          label: "Not Interested",
          count: notAnsweredRows.filter(
            (r) =>
              normalizeText(
                r.latest_dialing_result
              ) === "not interested"
          ).length,
        },
      ];

      const knownNotAnswered =
        notAnsweredBreakdown.reduce(
          (sum, item) => sum + item.count,
          0
        );

      notAnsweredBreakdown.push({
        label: "Other",
        count: Math.max(
          notAnsweredRows.length - knownNotAnswered,
          0
        ),
      });

      // ========================================================
      // ANSWERED BREAKDOWN
      // ========================================================

      const answeredBreakdownMap = {
        verified: 0,
        packSaleNo: 0,
        respondentNotVerified: 0,
        notSmoker: 0,
        baInterceptedNo: 0,
        otherAnsweredIssues: 0,
      };

      answeredRows.forEach((r) => {
        if (r.latest_pack_sale_done === false) {
          answeredBreakdownMap.packSaleNo++;
          return;
        }

        if (
          r.latest_verification_status ===
          "Verified"
        ) {
          answeredBreakdownMap.verified++;
          return;
        }

        if (r.latest_respondent_verified === false) {
          answeredBreakdownMap.respondentNotVerified++;
          return;
        }

        if (r.latest_is_smoker === false) {
          answeredBreakdownMap.notSmoker++;
          return;
        }

        if (r.latest_ba_intercepted === false) {
          answeredBreakdownMap.baInterceptedNo++;
          return;
        }

        answeredBreakdownMap.otherAnsweredIssues++;
      });

      const answeredBreakdown = [
        {
          label: "Verified",
          count: answeredBreakdownMap.verified,
        },
        {
          label: "Pack Sale No",
          count: answeredBreakdownMap.packSaleNo,
        },
        {
          label: "Respondent Not Verified",
          count:
            answeredBreakdownMap.respondentNotVerified,
        },
        {
          label: "Not Smoker",
          count: answeredBreakdownMap.notSmoker,
        },
        {
          label: "BA Intercepted No",
          count:
            answeredBreakdownMap.baInterceptedNo,
        },
        {
          label: "Other Answered Issues",
          count:
            answeredBreakdownMap.otherAnsweredIssues,
        },
      ];

      const calledPercent = percentText(
        called,
        totalContacts,
        1
      );

      const integrityPercent = percentText(
        verified,
        called,
        1
      );

      const dateLine =
        filters.dateFrom === filters.dateTo
          ? `Dated : ${filters.dateTo}`
          : `Dated : From ${filters.dateFrom} To ${filters.dateTo}`;

      const notAnsweredTotal =
        notAnsweredRows.length;

      const answeredTotal = answeredRows.length;
      const answeredVerified = answeredRows.filter(
        (r) =>
          r.latest_verification_status === "Verified" &&
          r.latest_pack_sale_done !== false
      ).length;

      const integrityAnsweredPercent =
        percentText(
          answeredVerified,
          answeredTotal,
          1
        );

      // ========================================================
      // SUMMARY
      // ========================================================

      const summaryData: any[][] = [
        [
          "Integrity Report Summary",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        [
          dateLine,
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        [
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        [
          "Total Productive Contacts",
          "",
          "Total Called",
          "",
          "Called %age",
          "",
          "Verified Contacts",
          "Integrity %age",
          "Integrity (Answered Calls) %age",
        ],
        [
          totalContacts,
          "",
          called,
          "",
          calledPercent,
          "",
          verified,
          integrityPercent,
          integrityAnsweredPercent,
        ],
        [
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        [
          "Not Answered Breakdown",
          notAnsweredTotal,
          percentText(
            notAnsweredTotal,
            called,
            1
          ),
          "",
          "Answered Breakdown",
          answeredTotal,
          percentText(
            answeredTotal,
            called,
            1
          ),
          "",
          "",
        ],
        [
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
      ];

      const maxRows = Math.max(
        notAnsweredBreakdown.length,
        answeredBreakdown.length
      );

      for (let i = 0; i < maxRows; i++) {
        const notAnsweredItem =
          notAnsweredBreakdown[i] || {
            label: "",
            count: 0,
          };

        const answeredItem =
          answeredBreakdown[i] || null;

        summaryData.push([
          notAnsweredItem.label,
          notAnsweredItem.count,
          percentText(
            notAnsweredItem.count,
            called,
            1
          ),
          "",
          answeredItem
            ? answeredItem.label
            : "",
          answeredItem
            ? answeredItem.count
            : "",
          answeredItem
            ? percentText(
                answeredItem.count,
                called,
                1
              )
            : "",
          "",
          "",
        ]);
      }

      const summarySheet =
        XLSX.utils.aoa_to_sheet(summaryData);

      summarySheet["!cols"] = [
        { wch: 34 },
        { wch: 12 },
        { wch: 14 },
        { wch: 5 },
        { wch: 34 },
        { wch: 12 },
        { wch: 14 },
        { wch: 16 },
        { wch: 26 },
      ];

      summarySheet["!rows"] = [
        { hpt: 34 },
        { hpt: 28 },
        { hpt: 12 },
        { hpt: 36 },
        { hpt: 44 },
        { hpt: 12 },
        { hpt: 34 },
        { hpt: 12 },
        ...Array(maxRows).fill({
          hpt: 42,
        }),
      ];

      summarySheet["!merges"] = [
        {
          s: { r: 0, c: 0 },
          e: { r: 0, c: 8 },
        },
        {
          s: { r: 1, c: 0 },
          e: { r: 1, c: 8 },
        },
        {
          s: { r: 3, c: 0 },
          e: { r: 3, c: 1 },
        },
        {
          s: { r: 3, c: 2 },
          e: { r: 3, c: 3 },
        },
        {
          s: { r: 3, c: 4 },
          e: { r: 3, c: 5 },
        },
        {
          s: { r: 4, c: 0 },
          e: { r: 4, c: 1 },
        },
        {
          s: { r: 4, c: 2 },
          e: { r: 4, c: 3 },
        },
        {
          s: { r: 4, c: 4 },
          e: { r: 4, c: 5 },
        },
      ];

      const border = {
        top: {
          style: "thin",
          color: { rgb: "D6E3F3" },
        },
        bottom: {
          style: "thin",
          color: { rgb: "D6E3F3" },
        },
        left: {
          style: "thin",
          color: { rgb: "D6E3F3" },
        },
        right: {
          style: "thin",
          color: { rgb: "D6E3F3" },
        },
      };

      const darkBlue = "1F4E78";
      const lightBlue = "EAF4FB";
      const veryLightBlue = "F7FBFF";
      const cardFill = "F8FBFF";
      const navyText = "002060";
      const greenText = "008000";

      for (
        let r = 0;
        r < summaryData.length;
        r++
      ) {
        for (let c = 0; c < 9; c++) {
          const cellRef =
            XLSX.utils.encode_cell({
              r,
              c,
            });

          if (!summarySheet[cellRef]) {
            summarySheet[cellRef] = {
              t: "s",
              v: "",
            };
          }

          summarySheet[cellRef].s = {
            border,
            fill: {
              fgColor: {
                rgb: "FFFFFF",
              },
            },
            font: {
              sz: 11,
              color: {
                rgb: navyText,
              },
            },
            alignment: {
              vertical: "center",
              horizontal: "center",
              wrapText: true,
            },
          };
        }
      }

      summarySheet["A1"].s = {
        border,
        fill: {
          fgColor: {
            rgb: darkBlue,
          },
        },
        font: {
          bold: true,
          sz: 18,
          color: {
            rgb: "FFFFFF",
          },
        },
        alignment: {
          horizontal: "center",
          vertical: "center",
        },
      };

      summarySheet["A2"].s = {
        border,
        fill: {
          fgColor: {
            rgb: lightBlue,
          },
        },
        font: {
          bold: true,
          sz: 12,
          color: {
            rgb: "000000",
          },
        },
        alignment: {
          horizontal: "center",
          vertical: "center",
        },
      };

      [
        "A4",
        "C4",
        "E4",
        "G4",
        "H4",
        "I4",
      ].forEach((cell) => {
        summarySheet[cell].s = {
          border,
          fill: {
            fgColor: {
              rgb: veryLightBlue,
            },
          },
          font: {
            bold: true,
            sz: 11,
            color: {
              rgb: "244062",
            },
          },
          alignment: {
            horizontal: "center",
            vertical: "center",
            wrapText: true,
          },
        };
      });

      [
        "A5",
        "C5",
        "E5",
        "G5",
        "H5",
        "I5",
      ].forEach((cell) => {
        summarySheet[cell].s = {
          border,
          fill: {
            fgColor: {
              rgb: "FFFFFF",
            },
          },
          font: {
            bold: true,
            sz: 18,
            color: {
              rgb:
                cell === "G5"
                  ? greenText
                  : navyText,
            },
          },
          alignment: {
            horizontal: "center",
            vertical: "center",
          },
        };
      });

      [
        "A7",
        "B7",
        "C7",
        "E7",
        "F7",
        "G7",
      ].forEach((cell) => {
        summarySheet[cell].s = {
          border,
          fill: {
            fgColor: {
              rgb: "FFFFFF",
            },
          },
          font: {
            bold: true,
            sz: 13,
            color: {
              rgb: navyText,
            },
          },
          alignment: {
            horizontal: "center",
            vertical: "center",
            wrapText: true,
          },
        };
      });

      ["A7", "E7"].forEach((cell) => {
        summarySheet[
          cell
        ].s.alignment.horizontal = "left";
      });

      for (
        let r = 8;
        r < summaryData.length;
        r++
      ) {
        ["A", "B", "C", "E", "F", "G"].forEach(
          (col) => {
            const cell = `${col}${r + 1}`;

            if (!summarySheet[cell]) {
              return;
            }

            summarySheet[cell].s = {
              border,
              fill: {
                fgColor: {
                  rgb: cardFill,
                },
              },
              font: {
                bold:
                  col === "A" ||
                  col === "E" ||
                  col === "B" ||
                  col === "F",
                sz:
                  col === "B" ||
                  col === "F"
                    ? 16
                    : 11,
                color: {
                  rgb: navyText,
                },
              },
              alignment: {
                horizontal:
                  col === "A" ||
                  col === "E"
                    ? "left"
                    : "center",
                vertical: "center",
                wrapText: true,
              },
            };
          }
        );
      }

      summarySheet["G5"].s.font.color = {
        rgb: greenText,
      };

      summarySheet["G5"].s.font.bold = true;

      summarySheet["!freeze"] = {
        xSplit: 0,
        ySplit: 2,
      };

      // ========================================================
      // BA WISE REPORT
      // ========================================================

      function createPerformanceRow(
        key: string,
        baCode: string,
        date = ""
      ) {
        return {
          Date: date,
          "BA Code": baCode,
          "Total Contacts": 0,
          "Total Called": 0,
          "Called %age": "0%",
          "Not Answered": 0,
          "Not Answered %age": "0%",
          Answered: 0,
          "Answered %age": "0%",
          Verified: 0,
          "Integrity %age": "0%",
          "Integrity (Answered Calls) %age":
            "0%",

          "NA - Power Off / Out of Range": 0,
          "NA - Ringing but No Answer": 0,
          "NA - Invalid Number": 0,
          "NA - Not Available": 0,
          "NA - Hangup": 0,
          "NA - Call Again": 0,
          "NA - Not Interested": 0,
          "NA - Other": 0,

          "ANS - Verified": 0,
          "ANS - Pack Sale No": 0,
          "ANS - Respondent Not Verified": 0,
          "ANS - Not Smoker": 0,
          "ANS - BA Intercepted No": 0,
          "ANS - Other Answered Issues": 0,
        };
      }

      function applyContactToPerformanceRow(
        item: any,
        r: any
      ) {
        item["Total Contacts"] += 1;

        const isCalled =
          r.latest_call_status === "Called";

        const isAnswered =
          normalizeText(
            r.latest_dialing_result
          ) === "answered";

        if (!isCalled) return;

        item["Total Called"] += 1;

        if (isAnswered) {
          item.Answered += 1;

          if (r.latest_pack_sale_done === false) {
            if (r.latest_verification_status === "Verified") {
              item.Verified += 1;
            }
            item["ANS - Pack Sale No"] += 1;
            return;
          }

          if (
            r.latest_verification_status ===
            "Verified"
          ) {
            item.Verified += 1;
            item["ANS - Verified"] += 1;
            return;
          }

          if (
            r.latest_respondent_verified ===
            false
          ) {
            item[
              "ANS - Respondent Not Verified"
            ] += 1;
            return;
          }

          if (r.latest_is_smoker === false) {
            item["ANS - Not Smoker"] += 1;
            return;
          }

          if (
            r.latest_ba_intercepted === false
          ) {
            item[
              "ANS - BA Intercepted No"
            ] += 1;
            return;
          }

          item[
            "ANS - Other Answered Issues"
          ] += 1;

          return;
        }

        item["Not Answered"] += 1;

        const dialingResult = normalizeText(
          r.latest_dialing_result
        );

        if (
          dialingResult ===
          "not responding (power off/out of range)"
        ) {
          item[
            "NA - Power Off / Out of Range"
          ] += 1;
        } else if (
          dialingResult ===
          "ringing but no answer"
        ) {
          item[
            "NA - Ringing but No Answer"
          ] += 1;
        } else if (
          dialingResult === "invalid number"
        ) {
          item["NA - Invalid Number"] += 1;
        } else if (
          dialingResult === "not available"
        ) {
          item["NA - Not Available"] += 1;
        } else if (
          dialingResult === "hangup"
        ) {
          item["NA - Hangup"] += 1;
        } else if (
          dialingResult === "call again"
        ) {
          item["NA - Call Again"] += 1;
        } else if (
          dialingResult === "not interested"
        ) {
          item["NA - Not Interested"] += 1;
        } else {
          item["NA - Other"] += 1;
        }
      }

      function finalizePerformanceRow(
        item: any
      ) {
        item["Called %age"] =
          percentText(
            item["Total Called"],
            item["Total Contacts"],
            1
          );

        item["Not Answered %age"] =
          percentText(
            item["Not Answered"],
            item["Total Called"],
            1
          );

        item["Answered %age"] =
          percentText(
            item.Answered,
            item["Total Called"],
            1
          );

        item["Integrity %age"] =
          percentText(
            item.Verified,
            item["Total Called"],
            1
          );

        item[
          "Integrity (Answered Calls) %age"
        ] = percentText(
          item["ANS - Verified"],
          item.Answered,
          1
        );

        return item;
      }

      setDownloadStatus(
        "Building BA-wise report..."
      );

      const baMap = new Map<string, any>();

      rows.forEach((r) => {
        const ba = (
          r.ba_code || "Unknown"
        ).trim();

        if (!baMap.has(ba)) {
          baMap.set(
            ba,
            createPerformanceRow(
              ba,
              ba
            )
          );
        }

        applyContactToPerformanceRow(
          baMap.get(ba),
          r
        );
      });

      const baRows = Array.from(
        baMap.values()
      )
        .map(finalizePerformanceRow)
        .sort((a, b) =>
          a["BA Code"].localeCompare(
            b["BA Code"],
            undefined,
            {
              numeric: true,
              sensitivity: "base",
            }
          )
        );

      const baSheet =
        XLSX.utils.json_to_sheet(
          baRows
        );

      // ========================================================
      // BA + DATE WISE
      // ========================================================

      setDownloadStatus(
        "Building BA and date-wise report..."
      );

      const baDateMap = new Map<
        string,
        any
      >();

      rows.forEach((r) => {
        const date =
          r.record_date || "Unknown";

        const ba = (
          r.ba_code || "Unknown"
        ).trim();

        const key = `${date}__${ba}`;

        if (!baDateMap.has(key)) {
          baDateMap.set(
            key,
            createPerformanceRow(
              key,
              ba,
              date
            )
          );
        }

        applyContactToPerformanceRow(
          baDateMap.get(key),
          r
        );
      });

      const baDateRows = Array.from(
        baDateMap.values()
      )
        .map(finalizePerformanceRow)
        .sort((a, b) => {
          const dateCompare =
            String(a.Date).localeCompare(
              String(b.Date)
            );

          if (dateCompare !== 0) {
            return dateCompare;
          }

          return String(
            a["BA Code"]
          ).localeCompare(
            String(b["BA Code"]),
            undefined,
            {
              numeric: true,
              sensitivity: "base",
            }
          );
        });

      const baDateSheet =
        XLSX.utils.json_to_sheet(
          baDateRows
        );

      // ========================================================
      // PERFORMANCE SHEET STYLING
      // ========================================================

      function stylePerformanceSheet(
        sheet: any,
        hasDate: boolean
      ) {
        const range =
          XLSX.utils.decode_range(
            sheet["!ref"] || "A1:A1"
          );

        const integrityAnsweredHeader =
          "Integrity (Answered Calls) %age";

        let integrityAnsweredColumn =
          -1;

        for (
          let C = range.s.c;
          C <= range.e.c;
          C++
        ) {
          const headerCellRef =
            XLSX.utils.encode_cell({
              r: range.s.r,
              c: C,
            });

          if (
            sheet[headerCellRef]?.v ===
            integrityAnsweredHeader
          ) {
            integrityAnsweredColumn = C;
            break;
          }
        }

        sheet["!autofilter"] = {
          ref: XLSX.utils.encode_range(
            range
          ),
        };

        sheet["!freeze"] = {
          xSplit: 0,
          ySplit: 1,
        };

        sheet["!cols"] = [
          ...(hasDate
            ? [{ wch: 14 }]
            : []),
          { wch: 14 },
          { wch: 16 },
          { wch: 14 },
          { wch: 14 },
          { wch: 16 },
          { wch: 18 },
          { wch: 14 },
          { wch: 16 },
          { wch: 12 },
          { wch: 14 },
          { wch: 26 },
          { wch: 26 },
          { wch: 26 },
          { wch: 18 },
          { wch: 18 },
          { wch: 14 },
          { wch: 14 },
          { wch: 16 },
          { wch: 12 },
          { wch: 16 },
          { wch: 26 },
          { wch: 28 },
          { wch: 16 },
          { wch: 20 },
          { wch: 24 },
        ];

        for (
          let R = range.s.r;
          R <= range.e.r;
          R++
        ) {
          for (
            let C = range.s.c;
            C <= range.e.c;
            C++
          ) {
            const cellRef =
              XLSX.utils.encode_cell({
                r: R,
                c: C,
              });

            if (!sheet[cellRef]) {
              continue;
            }

            const isHeader =
              R === range.s.r;

            const isIntegrityAnsweredColumn =
              C ===
              integrityAnsweredColumn;

            sheet[cellRef].s = {
              border,
              alignment: {
                vertical: "center",
                horizontal: isHeader
                  ? "center"
                  : C <=
                    (hasDate ? 1 : 0)
                  ? "left"
                  : "center",
                wrapText: true,
              },
              font: {
                bold:
                  isHeader ||
                  isIntegrityAnsweredColumn,
                color: {
                  rgb: isHeader
                    ? "FFFFFF"
                    : isIntegrityAnsweredColumn
                    ? "006100"
                    : "000000",
                },
              },
              fill: {
                fgColor: {
                  rgb: isHeader
                    ? isIntegrityAnsweredColumn
                      ? "548235"
                      : "1F4E78"
                    : isIntegrityAnsweredColumn
                    ? "E2F0D9"
                    : "FFFFFF",
                },
              },
            };
          }
        }
      }

      stylePerformanceSheet(
        baSheet,
        false
      );

      stylePerformanceSheet(
        baDateSheet,
        true
      );

      // ========================================================
      // RAW DATA
      // ========================================================

      setDownloadStatus(
        "Preparing raw data sheet..."
      );

      const rawRows = rows.map(
        (r) => ({
          "Record Date":
            r.record_date,
          "BA Code": r.ba_code,
          "Resource Type":
            r.resource_type,
          "Customer Name":
            r.customer_name,
          "Contact Number":
            r.contact_number,
          "Current Brand":
            r.source_current_brand,
          "Call Status":
            r.latest_call_status,
          "Dialing Result":
            r.latest_dialing_result,
          "Verification Status":
            r.latest_verification_status,
          "Respondent Verified":
            r.latest_respondent_verified,
          "Is Smoker":
            r.latest_is_smoker,
          "Current Smoke Brand":
            r.latest_current_smoke_brand,
          "BA Intercepted":
            r.latest_ba_intercepted,
          "Stick Trial":
            r.latest_stick_trial,
          "Previous Brand Used":
            r.latest_previous_brand_used,
          "BA Told About Brand":
            r.latest_ba_told_about_brand,
          "Pack Sale Done":
            r.latest_pack_sale_done,
          "Lighter Given":
            r.latest_lighter_given,
          Remarks:
            r.latest_remarks,
        })
      );

      const rawSheet =
        XLSX.utils.json_to_sheet(
          rawRows
        );

      const rawRange =
        XLSX.utils.decode_range(
          rawSheet["!ref"] || "A1:A1"
        );

      rawSheet["!autofilter"] = {
        ref: XLSX.utils.encode_range(
          rawRange
        ),
      };

      rawSheet["!freeze"] = {
        xSplit: 0,
        ySplit: 1,
      };

      rawSheet["!cols"] = [
        { wch: 14 },
        { wch: 12 },
        { wch: 14 },
        { wch: 24 },
        { wch: 16 },
        { wch: 18 },
        { wch: 16 },
        { wch: 24 },
        { wch: 20 },
        { wch: 20 },
        { wch: 12 },
        { wch: 22 },
        { wch: 18 },
        { wch: 14 },
        { wch: 20 },
        { wch: 22 },
        { wch: 18 },
        { wch: 14 },
        { wch: 35 },
      ];

      for (let C = rawRange.s.c; C <= rawRange.e.c; C++) {
        const cellRef = XLSX.utils.encode_cell({ r: rawRange.s.r, c: C });

        if (!rawSheet[cellRef]) continue;

        rawSheet[cellRef].s = {
          border,
          alignment: {
            vertical: "center",
            horizontal: "center",
            wrapText: true,
          },
          font: {
            bold: true,
            color: {
              rgb: "FFFFFF",
            },
          },
          fill: {
            fgColor: {
              rgb: "1F4E78",
            },
          },
        };
      }

      // ========================================================
      // BUILD WORKBOOK
      // ========================================================

      const wb =
        XLSX.utils.book_new();

      XLSX.utils.book_append_sheet(
        wb,
        summarySheet,
        "Summary"
      );

      XLSX.utils.book_append_sheet(
        wb,
        baSheet,
        "BA Wise Report"
      );

      XLSX.utils.book_append_sheet(
        wb,
        baDateSheet,
        "BA & Date Wise"
      );

      XLSX.utils.book_append_sheet(
        wb,
        rawSheet,
        "Raw Data"
      );

      wb.Workbook = {
        Sheets: [
          {
            name: "Summary",
            Hidden: 0,
          },
          {
            name: "BA Wise Report",
            Hidden: 0,
          },
          {
            name: "BA & Date Wise",
            Hidden: 0,
          },
          {
            name: "Raw Data",
            Hidden: 1,
          },
        ],
      };

      setDownloadStatus(
        "Finalizing Excel file..."
      );

      XLSX.writeFile(
        wb,
        `BA Integrity Report from ${filters.dateFrom} to ${filters.dateTo}.xlsx`
      );
    } catch (err) {
      console.error(
        "Integrity report download failed:",
        err
      );

      setDownloadNotice(getIntegrityDownloadErrorNotice(err));
    } finally {
      setDownloading(false);
      setDownloadStatus("");
    }
  }

  // ============================================================
  // PAGE UI
  // ============================================================

  return (
    <div className="relative min-h-screen space-y-5 bg-slate-50 px-1 py-3">
      <PublicationStatusNotice
        dateFrom={filters.dateFrom}
        dateTo={filters.dateTo}
        enabled={dateToConfirmed}
      />
      <ProjectFilterBar />

      {downloading ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 px-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-3xl border border-white/30 bg-white p-6 text-center shadow-2xl">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-blue-50">
              <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
            </div>

            <h2 className="mt-4 text-xl font-bold text-slate-900">
              Downloading Integrity Report
            </h2>

            <p className="mt-2 text-sm font-medium text-slate-500">
              Please wait. We are fetching all matching
              records and preparing your Excel file.
            </p>

            <div className="mt-5 overflow-hidden rounded-full bg-slate-100">
              <div className="h-2 w-2/3 animate-pulse rounded-full bg-blue-600" />
            </div>

            <p className="mt-4 text-sm font-semibold text-blue-700">
              {downloadStatus || "Working..."}
            </p>
          </div>
        </div>
      ) : null}

      {downloadNotice ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 px-4 py-6 backdrop-blur-sm">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="integrity-download-notice-title"
            aria-describedby="integrity-download-notice-message"
            className="w-full max-w-lg rounded-[28px] border border-white/70 bg-white p-6 shadow-2xl sm:p-8"
          >
            <div className="flex items-start gap-4">
              <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-lg font-black ${downloadNotice.tone === "error" ? "bg-red-50 text-red-600" : "bg-blue-50 text-blue-700"}`} aria-hidden="true">
                {downloadNotice.tone === "error" ? "!" : "i"}
              </div>
              <div>
                <p className={`text-[10px] font-black uppercase tracking-[0.16em] ${downloadNotice.tone === "error" ? "text-red-600" : "text-blue-700"}`}>
                  Integrity report
                </p>
                <h2 id="integrity-download-notice-title" className="mt-1 text-xl font-black tracking-tight text-slate-900">
                  {downloadNotice.title}
                </h2>
              </div>
            </div>
            <p id="integrity-download-notice-message" className="mt-5 text-sm leading-6 text-slate-600">
              {downloadNotice.message}
            </p>
            {downloadNotice.details ? (
              <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs leading-5 text-slate-500">
                {downloadNotice.details}
              </p>
            ) : null}
            <div className="mt-6 flex justify-end">
              <button
                type="button"
                autoFocus
                onClick={() => setDownloadNotice(null)}
                className="h-11 rounded-xl bg-slate-900 px-5 text-sm font-bold text-white transition hover:bg-slate-700 focus:outline-none focus:ring-4 focus:ring-slate-200"
              >
                Close
              </button>
            </div>
          </section>
        </div>
      ) : null}

      <section className="rounded-3xl border border-slate-200 bg-white/95 p-5 shadow-sm backdrop-blur">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Integrity Reports
        </h1>

        <p className="mt-1 text-sm font-medium text-slate-500">
          Generate Excel reports with Summary, BA-wise analysis
          and raw data.
        </p>
      </section>

      <section className="rounded-3xl border border-slate-200 bg-white/95 p-5 shadow-sm backdrop-blur">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-flow-col xl:grid-cols-none xl:auto-cols-fr">
          {/* DATE FROM */}
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Date From
            </label>

            <div className="relative">
              <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />

              <input
                type="date"
                value={filters.dateFrom}
                onChange={(e) =>
                  handleDateFromChange(
                    e.target.value
                  )
                }
                className="w-full h-11 rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>

          {/* DATE TO */}
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Date To
            </label>

            <div className="relative">
              <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />

              <input
                type="date"
                min={
                  filters.dateFrom ||
                  undefined
                }
                disabled={!filters.dateFrom}
                value={filters.dateTo}
                onChange={(e) =>
                  handleDateToChange(
                    e.target.value
                  )
                }
                
                className="w-full h-11 rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>
          {/* RESOURCE TYPE */}
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Resource Type
            </label>

            <select
              value={effectiveResourceType}
              disabled={
                !sessionReady ||
                availableResourceTypes.length <=
                  1 ||
                Boolean(selection.resourceTypeCode)
              }
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  resourceType:
                    e.target.value,
                  baCodes: [],
                }))
              }
              className={`h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100 ${
                !sessionReady ||
                availableResourceTypes.length <=
                  1 ||
                selection.resourceTypeCode
                  ? "cursor-not-allowed opacity-70"
                  : ""
              }`}
            >
              {availableResourceTypes.length >
              1 ? (
                <option value="ALL">
                  All Resources
                </option>
              ) : null}

              {availableResourceTypes.map(
                (type) => (
                  <option
                    key={type}
                    value={type}
                  >
                    {type}
                  </option>
                )
              )}
            </select>
          </div>

          {/* BA CODE */}
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              BA Code
            </label>

            <MultiSelectBA
              options={filteredBaOptions}
              selected={filters.baCodes}
              onChange={(next) =>
                setFilters((prev) => ({
                  ...prev,
                  baCodes: next,
                }))
              }
            />
          </div>

          {/* BUTTONS */}
          <div className="flex flex-col justify-end gap-2">
            <button
              type="button"
              onClick={() =>
                void handleDownloadReport()
              }
              disabled={
                downloading ||
                !sessionReady ||
                !dateToConfirmed ||
                !projectScopeFilter.ready
              }
              className="h-[46px] w-full rounded-2xl bg-black px-4 text-sm font-semibold text-white transition hover:opacity-90 disabled:cursor-wait disabled:opacity-70"
            >
              {downloading ? (
                <span className="inline-flex items-center justify-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Downloading...
                </span>
              ) : (
                "Download Report"
              )}
            </button>

            <button
              type="button"
              onClick={resetFilters}
              disabled={downloading}
              className="h-[46px] w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Reset Filters
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

// ============================================================
// BA MULTI SELECT
// ============================================================

type MultiSelectBAProps = {
  options: string[];
  selected: string[];
  onChange: (value: string[]) => void;
};

function MultiSelectBA({
  options,
  selected,
  onChange,
}: MultiSelectBAProps) {
  const [open, setOpen] =
    useState(false);

  const [search, setSearch] =
    useState("");

  const wrapperRef =
    useRef<HTMLDivElement | null>(
      null
    );

  useEffect(() => {
    function handleClickOutside(
      event: MouseEvent
    ) {
      if (!wrapperRef.current) {
        return;
      }

      if (
        !wrapperRef.current.contains(
          event.target as Node
        )
      ) {
        setOpen(false);
      }
    }

    document.addEventListener(
      "mousedown",
      handleClickOutside
    );

    return () =>
      document.removeEventListener(
        "mousedown",
        handleClickOutside
      );
  }, []);

  const filteredOptions = useMemo(() => {
    const query =
      search.trim().toLowerCase();

    if (!query) {
      return options;
    }

    return options.filter((option) =>
      option
        .toLowerCase()
        .includes(query)
    );
  }, [options, search]);

  const allSelected =
    options.length > 0 &&
    selected.length ===
      options.length;

  const buttonLabel = useMemo(() => {
    if (selected.length === 0) {
      return "All BAs";
    }

    if (allSelected) {
      return "All BAs selected";
    }

    if (selected.length === 1) {
      return selected[0];
    }

    return `${selected.length} BA Codes selected`;
  }, [
    selected,
    allSelected,
  ]);

  function toggleOption(
    option: string
  ) {
    if (
      selected.includes(option)
    ) {
      onChange(
        selected.filter(
          (item) =>
            item !== option
        )
      );
    } else {
      onChange([
        ...selected,
        option,
      ]);
    }
  }

  function toggleAll() {
    if (allSelected) {
      onChange([]);
    } else {
      onChange(options);
    }
  }

  function clearOne(
    option: string
  ) {
    onChange(
      selected.filter(
        (item) =>
          item !== option
      )
    );
  }

  return (
    <div
      className="relative"
      ref={wrapperRef}
    >
      <button
        type="button"
        onClick={() =>
          setOpen((prev) => !prev)
        }
        className="flex h-[46px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3 text-left text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
      >
        <span className="truncate text-gray-700">
          {buttonLabel}
        </span>

        <div className="ml-3 flex items-center gap-2">
          {selected.length >
          0 ? (
            <span className="text-xs text-gray-500">
              {selected.length}
            </span>
          ) : null}

          <Search className="h-4 w-4 text-gray-500" />
        </div>
      </button>

      {open ? (
        <div className="absolute z-[120] mt-2 w-full rounded-xl border bg-white p-2 shadow-lg">
          {/* SEARCH */}
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />

            <input
              type="text"
              value={search}
              onChange={(e) =>
                setSearch(
                  e.target.value
                )
              }
              placeholder="Search BA code..."
              className="w-full rounded-lg border py-2 pl-9 pr-3 text-sm outline-none"
            />
          </div>

          {/* SELECT ALL */}
          <label className="mb-2 flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium hover:bg-gray-50">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={
                toggleAll
              }
              className="h-4 w-4 rounded border-gray-300"
            />

            <span>
              Select All BAs
            </span>
          </label>

          {/* SELECTED */}
          {selected.length >
          0 ? (
            <div className="mb-2 max-h-20 overflow-y-auto rounded-lg border bg-gray-50 p-2">
              <div className="flex flex-wrap gap-2">
                {selected.map(
                  (item) => (
                    <span
                      key={item}
                      className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-1 text-xs text-gray-700"
                    >
                      {item}

                      <button
                        type="button"
                        onClick={() =>
                          clearOne(
                            item
                          )
                        }
                        className="text-gray-500 hover:text-gray-700"
                      >
                        ×
                      </button>
                    </span>
                  )
                )}
              </div>
            </div>
          ) : null}

          {/* OPTIONS */}
          <div className="max-h-56 overflow-y-auto">
            {filteredOptions.length ===
            0 ? (
              <div className="px-3 py-2 text-sm text-gray-500">
                No BA code found
              </div>
            ) : (
              filteredOptions.map(
                (option) => {
                  const checked =
                    selected.includes(
                      option
                    );

                  return (
                    <label
                      key={option}
                      className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-gray-50"
                    >
                      <input
                        type="checkbox"
                        checked={
                          checked
                        }
                        onChange={() =>
                          toggleOption(
                            option
                          )
                        }
                        className="h-4 w-4 rounded border-gray-300"
                      />

                      <span>
                        {option}
                      </span>
                    </label>
                  );
                }
              )
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
