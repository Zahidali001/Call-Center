"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx-js-style";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";
import {
  Building2,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  Layers3,
  MapPinned,
  Network,
  Search,
  ShieldCheck,
  Target,
  UploadCloud,
  Users,
} from "lucide-react";

type DimensionRow = {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  display_order: number;
};

type ScopeRow = {
  scope_id: string;
  phase_code: string;
  phase_name: string;
  territory_code: string;
  territory_name: string;
  resource_type_code: string;
  resource_type_name: string;
  is_active: boolean;
};

type AttendanceTargetRow = {
  id: string;
  project_scope_id: string;
  attendance_target: number;
  effective_from: string;
  effective_to: string | null;
  changed_by: string | null;
  created_at: string;
  updated_at: string;
};


type CurrentTeamAssignment = {
  id: string;
  ba_id: string;
  team_id: string;
  effective_from: string;
  effective_to: string | null;
  team_code: string | null;
  team_name: string | null;
  team_scope_id: string | null;
};

type ExistingMapping = {
  ba_id: string;
  ba_code: string;
  ba_name: string | null;
  ba_is_active: boolean;
  assignment_id: string | null;
  effective_from: string | null;
  scope_id: string | null;
  phase_code: string | null;
  phase_name: string | null;
  territory_code: string | null;
  territory_name: string | null;
  resource_type_code: string | null;
  resource_type_name: string | null;
};

type ImportRow = {
  ba_code: string;
  ba_name: string | null;
  phase_code: string;
  territory_code: string;
  resource_type_code: string;
  team_code: string | null;
  team_name: string | null;
  is_active: boolean;
  effective_from: string | null;
  team_effective_from: string | null;
  excel_row: number;
};

type ValidationResult = {
  validRows: ImportRow[];
  errors: string[];
  duplicateCount: number;
  phases: string[];
  territories: string[];
  resourceTypes: string[];
  scopes: string[];
};

type MasterImportAnalysis = {
  canImport: boolean;
  summary: {
    rows: number;
    existingBasReused: number;
    newBas: number;
    baDetailsUpdated: number;
    scopeAssignmentsCreated: number;
    scopeAssignmentsChanged: number;
    scopeDateCorrections: number;
    scopeAssignmentsUnchanged: number;
    teamsCreated: number;
    teamsReused: number;
    teamAssignmentsCreated: number;
    teamAssignmentsChanged: number;
    teamDateCorrections: number;
    teamAssignmentsUnchanged: number;
    duplicateRowsConsolidated: number;
  };
  conflicts: string[];
  warnings: string[];
};

function normalizeHeader(value: unknown) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function normalizeCode(value: unknown) {
  return String(value ?? "").trim().toUpperCase();
}

function deriveTeamCode(baCode: string) {
  const normalized = normalizeCode(baCode);
  if (!normalized.startsWith("BA-")) return null;
  const parts = normalized.split("-").filter(Boolean);
  if (parts.length < 4) return null;
  return ["TL", ...parts.slice(1, -1)].join("-");
}

function normalizeActive(value: unknown) {
  if (typeof value === "boolean") return value;
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return true;
  return !["false", "0", "no", "n", "inactive", "disabled"].includes(text);
}

function getCell(row: Record<string, unknown>, aliases: string[]) {
  const key = Object.keys(row).find((candidate) =>
    aliases.includes(normalizeHeader(candidate))
  );
  return key ? row[key] : undefined;
}

function normalizeEffectiveDate(value: unknown) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return null;
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export default function ProjectManagementPage() {
  const [phases, setPhases] = useState<DimensionRow[]>([]);
  const [territories, setTerritories] = useState<DimensionRow[]>([]);
  const [resourceTypes, setResourceTypes] = useState<DimensionRow[]>([]);
  const [scopes, setScopes] = useState<ScopeRow[]>([]);
  const [mappings, setMappings] = useState<ExistingMapping[]>([]);
  const [attendanceTargets, setAttendanceTargets] = useState<AttendanceTargetRow[]>([]);
  const [currentTeamAssignments, setCurrentTeamAssignments] = useState<CurrentTeamAssignment[]>([]);
  const [editingBaId, setEditingBaId] = useState<string | null>(null);
  const [baEditName, setBaEditName] = useState("");
  const [baEditActive, setBaEditActive] = useState(true);
  const [baScopeEffectiveFrom, setBaScopeEffectiveFrom] = useState("");
  const [baTeamEffectiveFrom, setBaTeamEffectiveFrom] = useState("");
  const [baEditSaving, setBaEditSaving] = useState(false);
  const [canEditProjectManagement, setCanEditProjectManagement] = useState(false);
  const [editingScopeId, setEditingScopeId] = useState<string | null>(null);
  const [editingTargetId, setEditingTargetId] = useState<string | null>(null);
  const [targetEditMode, setTargetEditMode] = useState<"change" | "correct-date">("change");
  const [expandedScopeId, setExpandedScopeId] = useState<string | null>(null);
  const [targetValue, setTargetValue] = useState("");
  const [targetEffectiveFrom, setTargetEffectiveFrom] = useState("");
  const [targetSaving, setTargetSaving] = useState(false);
  const [writeMode, setWriteMode] = useState("unknown");
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewRows, setPreviewRows] = useState<ImportRow[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [detectedPhases, setDetectedPhases] = useState<string[]>([]);
  const [detectedTerritories, setDetectedTerritories] = useState<string[]>([]);
  const [detectedResources, setDetectedResources] = useState<string[]>([]);
  const [detectedScopes, setDetectedScopes] = useState<string[]>([]);
  const [masterAnalysis, setMasterAnalysis] = useState<MasterImportAnalysis | null>(null);
  const [showImportConfirmation, setShowImportConfirmation] = useState(false);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [masterView, setMasterView] = useState<"resource" | "team">("resource");
  const writesEnabled = writeMode === "local" || writeMode === "remote-enabled";
  const canWrite = writesEnabled && canEditProjectManagement;

  const getToken = useCallback(async () => {
    const {
      data: { session },
      error,
    } = await supabase.auth.getSession();
    if (error) throw error;
    if (!session?.access_token) throw new Error("Your login session has expired.");
    return session.access_token;
  }, []);

  const loadConfiguration = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getToken();
      const response = await fetchWithTimeout("/api/admin/project-management", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Unable to load Project Management.");
      setPhases(body.phases ?? []);
      setTerritories(body.territories ?? []);
      setResourceTypes(body.resourceTypes ?? []);
      setScopes(body.scopes ?? []);
      setMappings(body.baMappings ?? []);
      setAttendanceTargets(body.attendanceTargets ?? []);
      setCurrentTeamAssignments(body.currentTeamAssignments ?? []);
      setCanEditProjectManagement(body.permissions?.canEdit === true);
      setWriteMode(body.writeMode ?? "unknown");
      setStatus("");
    } catch (error: any) {
      setStatus(
        error?.message ||
          "Project Scope tables are not ready. Apply the local migration before using this page."
      );
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    void loadConfiguration();
  }, [loadConfiguration]);

  const parseMasterFile = async (file: File): Promise<ValidationResult> => {
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: "array", cellDates: true });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
      defval: "",
      raw: false,
    });

    if (rawRows.length === 0) {
      return {
        validRows: [],
        errors: ["The first worksheet does not contain any data rows."],
        duplicateCount: 0,
        phases: [],
        territories: [],
        resourceTypes: [],
        scopes: [],
      };
    }

    const validationErrors: string[] = [];
    const rows: ImportRow[] = [];
    const seen = new Map<string, string>();
    const seenTeam = new Map<string, string>();
    let duplicates = 0;

    for (let index = 0; index < rawRows.length; index += 1) {
      const row = rawRows[index];
      const excelRow = index + 2;
      const baCode = normalizeCode(getCell(row, ["bacode", "ba", "agentcode"]));
      const baNameText = String(
        getCell(row, ["baname", "name", "agentname", "resourcename"]) ?? ""
      ).trim();
      const phaseCode = normalizeCode(
        getCell(row, ["phase", "phasecode", "projectphase"])
      );
      const territoryCode = normalizeCode(
        getCell(row, ["territory", "territorycode", "city", "region"])
      );
      const resourceCode = normalizeCode(
        getCell(row, ["resourcetype", "resource", "department", "projecttype"])
      );
      const activeRaw = getCell(row, ["active", "isactive", "status"]);
      const effectiveRaw = getCell(row, ["effectivefrom", "startdate", "fromdate"]);
      const teamCodeRaw = getCell(row, ["teamcode", "team", "tlcode"]);
      const teamNameRaw = getCell(row, ["teamname", "tlname"]);
      const teamEffectiveRaw = getCell(row, [
        "teameffectivefrom",
        "teamstartdate",
        "teamfromdate",
      ]);

      if (!baCode && !phaseCode && !territoryCode && !resourceCode && !baNameText) {
        continue;
      }

      if (!baCode) {
        validationErrors.push(`Excel row ${excelRow}: BA Code is required.`);
        continue;
      }
      if (!phaseCode) {
        validationErrors.push(`Excel row ${excelRow}: Phase is required for ${baCode}.`);
        continue;
      }
      if (!territoryCode) {
        validationErrors.push(
          `Excel row ${excelRow}: Territory is required for ${baCode}.`
        );
        continue;
      }
      if (!resourceCode) {
        validationErrors.push(
          `Excel row ${excelRow}: Resource Type is required for ${baCode}.`
        );
        continue;
      }

      const scope = `${phaseCode} / ${territoryCode} / ${resourceCode}`;
      const previous = seen.get(baCode);
      if (previous) {
        duplicates += 1;
        if (previous !== scope) {
          validationErrors.push(
            `Excel row ${excelRow}: ${baCode} appears in two current scopes (${previous} and ${scope}).`
          );
          continue;
        }
      }
      seen.set(baCode, scope);

      const effectiveFrom = effectiveRaw ? normalizeEffectiveDate(effectiveRaw) : null;
      if (effectiveRaw && !effectiveFrom) {
        validationErrors.push(
          `Excel row ${excelRow}: Effective From is not a valid date for ${baCode}.`
        );
        continue;
      }

      const explicitTeamCode = normalizeCode(teamCodeRaw);
      const teamCode = explicitTeamCode || (resourceCode === "BA" ? deriveTeamCode(baCode) : null);
      const teamName = String(teamNameRaw ?? "").trim() || teamCode || null;
      if (teamCode) {
        const previousTeam = seenTeam.get(baCode);
        if (previousTeam && previousTeam !== teamCode) {
          validationErrors.push(
            `Excel row ${excelRow}: ${baCode} appears with two current teams (${previousTeam} and ${teamCode}).`
          );
          continue;
        }
        seenTeam.set(baCode, teamCode);
      }
      const teamEffectiveFrom = teamEffectiveRaw
        ? normalizeEffectiveDate(teamEffectiveRaw)
        : effectiveFrom;

      if (teamEffectiveRaw && !teamEffectiveFrom) {
        validationErrors.push(
          `Excel row ${excelRow}: Team Effective From is not a valid date for ${baCode}.`
        );
        continue;
      }
      if (teamEffectiveFrom && effectiveFrom && teamEffectiveFrom < effectiveFrom) {
        validationErrors.push(
          `Excel row ${excelRow}: Team Effective From cannot be earlier than BA Effective From for ${baCode}.`
        );
        continue;
      }

      rows.push({
        ba_code: baCode,
        ba_name: baNameText || null,
        phase_code: phaseCode,
        territory_code: territoryCode,
        resource_type_code: resourceCode,
        team_code: teamCode,
        team_name: teamName,
        is_active: normalizeActive(activeRaw),
        effective_from: effectiveFrom,
        team_effective_from: teamEffectiveFrom,
        excel_row: excelRow,
      });
    }

    const deduped = Array.from(new Map(rows.map((row) => [row.ba_code, row])).values());

    return {
      validRows: deduped,
      errors: validationErrors,
      duplicateCount: duplicates,
      phases: Array.from(new Set(deduped.map((row) => row.phase_code))).sort(),
      territories: Array.from(
        new Set(deduped.map((row) => row.territory_code))
      ).sort(),
      resourceTypes: Array.from(
        new Set(deduped.map((row) => row.resource_type_code))
      ).sort(),
      scopes: Array.from(
        new Set(
          deduped.map(
            (row) => `${row.phase_code} / ${row.territory_code} / ${row.resource_type_code}`
          )
        )
      ).sort(),
    };
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setSelectedFile(file);
    setPreviewRows([]);
    setErrors([]);
    setDuplicateCount(0);
    setDetectedPhases([]);
    setDetectedTerritories([]);
    setDetectedResources([]);
    setDetectedScopes([]);
    setMasterAnalysis(null);
    setShowImportConfirmation(false);
    setStatus("");
    if (!file) return;
    setShowUploadModal(false);

    try {
      const result = await parseMasterFile(file);
      setPreviewRows(result.validRows);
      setErrors(result.errors);
      setDuplicateCount(result.duplicateCount);
      setDetectedPhases(result.phases);
      setDetectedTerritories(result.territories);
      setDetectedResources(result.resourceTypes);
      setDetectedScopes(result.scopes);
    } catch (error: any) {
      setErrors([error?.message || "Unable to read the Excel file."]);
    }
  };

  const payloadRows = () =>
    previewRows.map((row) => ({
      ba_code: row.ba_code,
      ba_name: row.ba_name,
      phase_code: row.phase_code,
      territory_code: row.territory_code,
      resource_type_code: row.resource_type_code,
      team_code: row.team_code,
      team_name: row.team_name,
      is_active: row.is_active,
      effective_from: row.effective_from,
      team_effective_from: row.team_effective_from,
    }));

  const handleReviewImport = async () => {
    if (previewRows.length === 0 || errors.length > 0) return;
    setSaving(true);
    setStatus("");
    try {
      const token = await getToken();
      const response = await fetchWithTimeout("/api/admin/project-management", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "analyze_master", rows: payloadRows() }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Project Master analysis failed.");
      setMasterAnalysis(body as MasterImportAnalysis);
      setShowImportConfirmation(true);
    } catch (error: any) {
      setStatus(error?.message || "Unable to analyze Project Master.");
    } finally {
      setSaving(false);
    }
  };

  const handleImport = async () => {
    if (!masterAnalysis?.canImport || previewRows.length === 0 || errors.length > 0) return;
    setSaving(true);
    setStatus("");
    try {
      const token = await getToken();
      const response = await fetchWithTimeout("/api/admin/project-management", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "import_master", rows: payloadRows() }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Project Master import failed.");

      const result = body.result ?? {};
      setStatus(
        `Project Master synced safely. ${result.imported ?? body.imported ?? previewRows.length} BA codes processed; ${result.changed ?? 0} scope assignment(s) changed; ${result.teamMappingsProcessed ?? 0} team mapping(s) processed (${result.teamAssignmentsCreated ?? 0} created, ${result.teamAssignmentsChanged ?? 0} changed, ${result.teamAssignmentsUnchanged ?? 0} unchanged).`
      );
      setShowImportConfirmation(false);
      setMasterAnalysis(null);
      setSelectedFile(null);
      setPreviewRows([]);
      setErrors([]);
      setDuplicateCount(0);
      setDetectedPhases([]);
      setDetectedTerritories([]);
      setDetectedResources([]);
      setDetectedScopes([]);
      await loadConfiguration();
    } catch (error: any) {
      setStatus(error?.message || "Unable to import Project Master.");
    } finally {
      setSaving(false);
    }
  };

  const downloadTemplate = () => {
    const data = [
      {
        "BA Code": "BA001",
        "BA Name": "Example Lahore BA",
        Phase: "P1",
        Territory: "LHR",
        "Resource Type": "BA",
        "Team Code": "TL-LHR-EXAMPLE-01",
        "Team Name": "TL-LHR-EXAMPLE-01",
        Active: "Yes",
        "Effective From": "2026-08-01",
        "Team Effective From": "2026-08-01",
      },
      {
        "BA Code": "TMR-10",
        "BA Name": "Example Lahore TMR",
        Phase: "P1",
        Territory: "LHR",
        "Resource Type": "TMR",
        "Team Code": "",
        "Team Name": "",
        Active: "Yes",
        "Effective From": "2026-08-01",
        "Team Effective From": "",
      },
      {
        "BA Code": "BA501",
        "BA Name": "Example Karachi BA",
        Phase: "P2",
        Territory: "KHI",
        "Resource Type": "BA",
        "Team Code": "TL-KHI-EXAMPLE-01",
        "Team Name": "TL-KHI-EXAMPLE-01",
        Active: "Yes",
        "Effective From": "2026-08-01",
        "Team Effective From": "2026-08-01",
      },
    ];
    const ws = XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [
      { wch: 16 },
      { wch: 24 },
      { wch: 12 },
      { wch: 14 },
      { wch: 18 },
      { wch: 20 },
      { wch: 22 },
      { wch: 10 },
      { wch: 18 },
      { wch: 22 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Project Master");
    XLSX.writeFile(wb, "Project_Master_Template.xlsx");
  };

  const downloadCurrentStructure = () => {
    const teamByBaId = new Map(
      currentTeamAssignments.map((row) => [row.ba_id, row])
    );

    const baWiseData = mappings
      .map((row) => {
        const team = teamByBaId.get(row.ba_id);
        return {
          "BA Code": row.ba_code,
          "BA Name": row.ba_name ?? row.ba_code,
          Phase: row.phase_code ?? "",
          Territory: row.territory_code ?? "",
          "Resource Type": row.resource_type_code ?? "",
          "Team Code": team?.team_code ?? "",
          "Team Name": team?.team_name ?? team?.team_code ?? "",
          Active: row.ba_is_active ? "Yes" : "No",
          "Effective From": row.effective_from ?? "",
          "Team Effective From": team?.effective_from ?? "",
        };
      })
      .sort((a, b) =>
        [a.Phase, a.Territory, a["Resource Type"], a["Team Code"], a["BA Code"]]
          .join("|")
          .localeCompare(
            [b.Phase, b.Territory, b["Resource Type"], b["Team Code"], b["BA Code"]].join("|"),
            undefined,
            { numeric: true, sensitivity: "base" }
          )
      );

    if (!baWiseData.length) {
      setStatus("No current Project Master structure is available to download.");
      return;
    }

    const teamGroups = new Map<
      string,
      {
        phase: string;
        territory: string;
        teamCode: string;
        teamName: string;
        baCount: number;
      }
    >();

    mappings.forEach((row) => {
      if (normalizeCode(row.resource_type_code) !== "BA") return;
      const team = teamByBaId.get(row.ba_id);
      const phase = normalizeCode(row.phase_code) || "UNASSIGNED";
      const territory = normalizeCode(row.territory_code) || "UNASSIGNED";
      const teamCode = normalizeCode(team?.team_code) || "UNASSIGNED";
      const key = `${phase}::${territory}::${teamCode}`;
      const group = teamGroups.get(key) ?? {
        phase,
        territory,
        teamCode,
        teamName: team?.team_name ?? team?.team_code ?? "",
        baCount: 0,
      };
      group.baCount += 1;
      teamGroups.set(key, group);
    });

    const sortedTeamGroups = Array.from(teamGroups.values()).sort(
      (a, b) =>
        a.phase.localeCompare(b.phase, undefined, { numeric: true }) ||
        a.territory.localeCompare(b.territory, undefined, { numeric: true }) ||
        a.teamCode.localeCompare(b.teamCode, undefined, { numeric: true })
    );
    const teamWiseData: Array<Record<string, string | number>> = [];
    let currentTerritoryKey = "";
    let territorySubtotal = 0;
    let grandTotal = 0;

    sortedTeamGroups.forEach((group) => {
      const territoryKey = `${group.phase}::${group.territory}`;
      if (currentTerritoryKey && territoryKey !== currentTerritoryKey) {
        const [phase, territory] = currentTerritoryKey.split("::");
        teamWiseData.push({
          "Row Type": "Territory Subtotal",
          Phase: phase,
          Territory: territory,
          "Team Code": "",
          "Team Name": "",
          "BAs Count": territorySubtotal,
        });
        territorySubtotal = 0;
      }

      currentTerritoryKey = territoryKey;
      territorySubtotal += group.baCount;
      grandTotal += group.baCount;
      teamWiseData.push({
        "Row Type": "Team",
        Phase: group.phase,
        Territory: group.territory,
        "Team Code": group.teamCode === "UNASSIGNED" ? "Unassigned" : group.teamCode,
        "Team Name": group.teamName,
        "BAs Count": group.baCount,
      });
    });

    if (currentTerritoryKey) {
      const [phase, territory] = currentTerritoryKey.split("::");
      teamWiseData.push({
        "Row Type": "Territory Subtotal",
        Phase: phase,
        Territory: territory,
        "Team Code": "",
        "Team Name": "",
        "BAs Count": territorySubtotal,
      });
    }
    teamWiseData.push({
      "Row Type": "Grand Total",
      Phase: "",
      Territory: "",
      "Team Code": "",
      "Team Name": "",
      "BAs Count": grandTotal,
    });

    const baWiseSheet = XLSX.utils.json_to_sheet(baWiseData);
    baWiseSheet["!cols"] = [
      { wch: 20 },
      { wch: 24 },
      { wch: 12 },
      { wch: 14 },
      { wch: 18 },
      { wch: 20 },
      { wch: 22 },
      { wch: 10 },
      { wch: 18 },
      { wch: 22 },
    ];
    const teamWiseSheet = XLSX.utils.json_to_sheet(teamWiseData);
    teamWiseSheet["!cols"] = [
      { wch: 20 },
      { wch: 12 },
      { wch: 14 },
      { wch: 22 },
      { wch: 24 },
      { wch: 12 },
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, baWiseSheet, "BA Wise");
    XLSX.utils.book_append_sheet(wb, teamWiseSheet, "Team Wise");

    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, "0");
    const dd = String(today.getDate()).padStart(2, "0");
    XLSX.writeFile(wb, `Project_Master_Resource_Views_${yyyy}-${mm}-${dd}.xlsx`);
  };

  const filteredMappings = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return mappings;
    return mappings.filter((row) =>
      [
        row.ba_code,
        row.ba_name,
        row.phase_code,
        row.territory_code,
        row.resource_type_code,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(term))
    );
  }, [mappings, search]);

  const newPhases = detectedPhases.filter(
    (code) => !phases.some((row) => row.code === code)
  );
  const newTerritories = detectedTerritories.filter(
    (code) => !territories.some((row) => row.code === code)
  );
  const newResources = detectedResources.filter(
    (code) => !resourceTypes.some((row) => row.code === code)
  );
  const existingScopeKeys = new Set(
    scopes.map(
      (row) => `${row.phase_code} / ${row.territory_code} / ${row.resource_type_code}`
    )
  );
  const newScopes = detectedScopes.filter((scope) => !existingScopeKeys.has(scope));

  const targetHistoryByScope = useMemo(() => {
    const grouped = new Map<string, AttendanceTargetRow[]>();
    attendanceTargets.forEach((row) => {
      const list = grouped.get(row.project_scope_id) ?? [];
      list.push(row);
      grouped.set(row.project_scope_id, list);
    });

    grouped.forEach((list) =>
      list.sort((a, b) => b.effective_from.localeCompare(a.effective_from))
    );

    return grouped;
  }, [attendanceTargets]);

  const tlCountByScope = useMemo(() => {
    const teamCodesByScope = new Map<string, Set<string>>();

    currentTeamAssignments.forEach((row) => {
      const scopeId = row.team_scope_id;
      const teamCode = normalizeCode(row.team_code);
      if (!scopeId || !teamCode) return;

      const teamCodes = teamCodesByScope.get(scopeId) ?? new Set<string>();
      teamCodes.add(teamCode);
      teamCodesByScope.set(scopeId, teamCodes);
    });

    return new Map(
      Array.from(teamCodesByScope.entries()).map(([scopeId, teamCodes]) => [
        scopeId,
        teamCodes.size,
      ])
    );
  }, [currentTeamAssignments]);

  function getCurrentTarget(scopeId: string) {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, "0");
    const dd = String(today.getDate()).padStart(2, "0");
    const dateKey = `${yyyy}-${mm}-${dd}`;

    return (targetHistoryByScope.get(scopeId) ?? []).find(
      (row) =>
        row.effective_from <= dateKey &&
        (!row.effective_to || row.effective_to >= dateKey)
    ) ?? null;
  }

  const attendanceTableTotals = useMemo(() => {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, "0");
    const dd = String(today.getDate()).padStart(2, "0");
    const dateKey = `${yyyy}-${mm}-${dd}`;
    const scopeIds = new Set(scopes.map((scope) => scope.scope_id));
    const uniqueTlCodes = new Set(
      currentTeamAssignments
        .filter((row) => row.team_scope_id && scopeIds.has(row.team_scope_id))
        .map((row) => normalizeCode(row.team_code))
        .filter(Boolean)
    );
    const baCount = scopes.reduce((total, scope) => {
      const currentTarget = (targetHistoryByScope.get(scope.scope_id) ?? []).find(
        (row) =>
          row.effective_from <= dateKey &&
          (!row.effective_to || row.effective_to >= dateKey)
      );
      return total + (currentTarget?.attendance_target ?? 0);
    }, 0);
    const tlCount = uniqueTlCodes.size;

    return {
      baCount,
      tlCount,
      totalResources: baCount + tlCount,
    };
  }, [currentTeamAssignments, scopes, targetHistoryByScope]);

  function startTargetEdit(scope: ScopeRow) {
    const current = getCurrentTarget(scope.scope_id);
    setEditingScopeId(scope.scope_id);
    setEditingTargetId(current?.id ?? null);
    setTargetEditMode("change");
    setTargetValue(current ? String(current.attendance_target) : "");

    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    setTargetEffectiveFrom(`${yyyy}-${mm}-${dd}`);
    setStatus("");
  }

  function startTargetDateCorrection(scope: ScopeRow, target: AttendanceTargetRow) {
    setEditingScopeId(scope.scope_id);
    setEditingTargetId(target.id);
    setTargetEditMode("correct-date");
    setTargetValue(String(target.attendance_target));
    setTargetEffectiveFrom(target.effective_from);
    setStatus("");
  }

  function cancelTargetEdit() {
    setEditingScopeId(null);
    setEditingTargetId(null);
    setTargetEditMode("change");
    setTargetValue("");
    setTargetEffectiveFrom("");
  }

  async function handleSaveAttendanceTarget() {
    if (!editingScopeId) return;

    const parsedTarget = Number(targetValue);
    if (!Number.isInteger(parsedTarget) || parsedTarget < 0) {
      setStatus("Attendance target must be a whole number of zero or greater.");
      return;
    }

    if (!targetEffectiveFrom) {
      setStatus("Effective From date is required.");
      return;
    }

    setTargetSaving(true);
    setStatus("");

    try {
      const token = await getToken();
      const response = await fetchWithTimeout("/api/admin/project-management", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(
          targetEditMode === "correct-date"
            ? {
                action: "edit_attendance_target_start_date",
                target_id: editingTargetId,
                project_scope_id: editingScopeId,
                effective_from: targetEffectiveFrom,
              }
            : {
                action: "set_attendance_target",
                project_scope_id: editingScopeId,
                attendance_target: parsedTarget,
                effective_from: targetEffectiveFrom,
              }
        ),
      });

      const body = await response.json();
      if (!response.ok) {
        throw new Error(body.error || "Unable to save attendance target.");
      }

      setStatus(
        targetEditMode === "correct-date"
          ? "Attendance target start date corrected. Adjacent history periods were realigned."
          : "Attendance target saved. Historical target periods were preserved."
      );
      cancelTargetEdit();
      await loadConfiguration();
    } catch (error: any) {
      setStatus(error?.message || "Unable to save attendance target.");
    } finally {
      setTargetSaving(false);
    }
  }

  const currentTeamByBa = useMemo(() => {
    return new Map(currentTeamAssignments.map((row) => [row.ba_id, row]));
  }, [currentTeamAssignments]);

  const teamWiseSummary = useMemo(() => {
    const term = search.trim().toLowerCase();
    const territoryGroups = new Map<
      string,
      {
        phaseCode: string;
        territoryCode: string;
        teams: Map<string, { teamCode: string; teamName: string | null; baCount: number }>;
      }
    >();

    mappings.forEach((row) => {
      if (normalizeCode(row.resource_type_code) !== "BA") return;

      const team = currentTeamByBa.get(row.ba_id);
      const teamCode = normalizeCode(team?.team_code) || "UNASSIGNED";
      const teamName = team?.team_name ?? null;
      const phaseCode = normalizeCode(row.phase_code) || "UNASSIGNED";
      const territoryCode = normalizeCode(row.territory_code) || "UNASSIGNED";
      const searchable = [
        row.ba_code,
        row.ba_name,
        phaseCode,
        territoryCode,
        teamCode,
        teamName,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (term && !searchable.includes(term)) return;

      const territoryKey = `${phaseCode}::${territoryCode}`;
      const territoryGroup = territoryGroups.get(territoryKey) ?? {
        phaseCode,
        territoryCode,
        teams: new Map(),
      };
      const teamGroup = territoryGroup.teams.get(teamCode) ?? {
        teamCode,
        teamName,
        baCount: 0,
      };
      teamGroup.baCount += 1;
      territoryGroup.teams.set(teamCode, teamGroup);
      territoryGroups.set(territoryKey, territoryGroup);
    });

    return Array.from(territoryGroups.values())
      .map((group) => ({
        ...group,
        teams: Array.from(group.teams.values()).sort((a, b) =>
          a.teamCode.localeCompare(b.teamCode, undefined, { numeric: true })
        ),
        subtotal: Array.from(group.teams.values()).reduce(
          (total, team) => total + team.baCount,
          0
        ),
      }))
      .sort(
        (a, b) =>
          a.phaseCode.localeCompare(b.phaseCode, undefined, { numeric: true }) ||
          a.territoryCode.localeCompare(b.territoryCode, undefined, { numeric: true })
      );
  }, [currentTeamByBa, mappings, search]);

  const teamWiseGrandTotal = useMemo(
    () => teamWiseSummary.reduce((total, group) => total + group.subtotal, 0),
    [teamWiseSummary]
  );

  function startBaEdit(row: ExistingMapping) {
    const team = currentTeamByBa.get(row.ba_id);
    setEditingBaId(row.ba_id);
    setBaEditName(row.ba_name ?? "");
    setBaEditActive(row.ba_is_active);
    setBaScopeEffectiveFrom(row.effective_from ?? "");
    setBaTeamEffectiveFrom(team?.effective_from ?? "");
    setStatus("");
  }

  function cancelBaEdit() {
    setEditingBaId(null);
    setBaEditName("");
    setBaScopeEffectiveFrom("");
    setBaTeamEffectiveFrom("");
  }

  async function handleSaveBaAssignment(row: ExistingMapping) {
    if (!row.assignment_id || !baScopeEffectiveFrom) {
      setStatus("A current scope assignment and Effective From date are required.");
      return;
    }
    const team = currentTeamByBa.get(row.ba_id);
    if (team && baTeamEffectiveFrom && baTeamEffectiveFrom < baScopeEffectiveFrom) {
      setStatus("Team Effective From cannot be earlier than Scope Effective From.");
      return;
    }

    setBaEditSaving(true);
    setStatus("");
    try {
      const token = await getToken();
      const response = await fetchWithTimeout("/api/admin/project-management", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "update_ba_assignment_dates",
          ba_id: row.ba_id,
          ba_name: baEditName,
          is_active: baEditActive,
          scope_assignment_id: row.assignment_id,
          scope_effective_from: baScopeEffectiveFrom,
          team_assignment_id: team?.id ?? null,
          team_effective_from: team ? baTeamEffectiveFrom : null,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Unable to update BA assignment.");
      setStatus(`${row.ba_code} updated successfully.`);
      cancelBaEdit();
      await loadConfiguration();
    } catch (error: any) {
      setStatus(error?.message || "Unable to update BA assignment.");
    } finally {
      setBaEditSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <LoadingProgressOverlay open={loading} title="Preparing project settings" detail="We are loading your projects, teams and access details." />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="text-3xl font-bold text-slate-900">Project Management</h2>
          <p className="mt-2 max-w-4xl text-sm leading-6 text-slate-500">
            Central configuration for <strong>Phase + Territory + Resource Type</strong>.
            Manage project dimensions, BA scope mapping and date-effective attendance targets from one controlled area.
          </p>
        </div>
        <div
          className={`rounded-xl border px-4 py-2 text-xs font-semibold ${
            canWrite
              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
              : "border-amber-200 bg-amber-50 text-amber-800"
          }`}
        >
          {!canEditProjectManagement
            ? "VIEW ONLY — Project Management edit permission required"
              : writeMode === "local"
                ? "LOCAL DATABASE — edits enabled"
                : writeMode === "remote-enabled"
                ? "SUPABASE — edits enabled"
                : "REMOTE/UNCONFIGURED — edits blocked"}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <MetricCard icon={<Layers3 className="h-5 w-5" />} label="Phases" value={phases.length} />
        <MetricCard icon={<MapPinned className="h-5 w-5" />} label="Territories" value={territories.length} />
        <MetricCard icon={<Building2 className="h-5 w-5" />} label="Resource Types" value={resourceTypes.length} />
        <MetricCard icon={<Network className="h-5 w-5" />} label="Valid Scopes" value={scopes.length} />
        <MetricCard icon={<Users className="h-5 w-5" />} label="BA Codes" value={mappings.length} />
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-blue-600" />
              <h3 className="text-lg font-bold text-slate-900">Project Master Excel</h3>
            </div>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Export both views, download the import template, or validate a new Project Master file.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <button
              type="button"
              onClick={downloadCurrentStructure}
              disabled={loading || mappings.length === 0}
              className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-blue-600 px-4 text-xs font-bold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download className="h-4 w-4" />
              Export Excel
            </button>
            <button
              type="button"
              onClick={downloadTemplate}
              className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-blue-200 bg-blue-50 px-4 text-xs font-bold text-blue-700 hover:bg-blue-100"
            >
              <Download className="h-4 w-4" />
              Template
            </button>
            <button
              type="button"
              onClick={() => setShowUploadModal(true)}
              disabled={!canWrite}
              className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-slate-900 px-4 text-xs font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <UploadCloud className="h-4 w-4" />
              Upload Excel
            </button>
          </div>
        </div>

        {showUploadModal ? (
          <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/55 p-4">
            <div className="w-full max-w-xl rounded-2xl bg-white shadow-2xl">
              <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
                <div>
                  <h3 className="text-xl font-bold text-slate-900">Upload Project Master</h3>
                  <p className="mt-1 text-sm leading-5 text-slate-500">
                    Required: BA Code, Phase, Territory and Resource Type. Excel files only.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowUploadModal(false)}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
                >
                  Close
                </button>
              </div>
              <div className="p-6">
                <label className="flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-blue-200 bg-blue-50/60 px-6 py-10 text-center transition hover:border-blue-400 hover:bg-blue-50">
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm">
                    <UploadCloud className="h-6 w-6" />
                  </span>
                  <span className="font-bold text-slate-900">Choose Project Master Excel</span>
                  <span className="text-xs text-slate-500">.xlsx or .xls · validation starts automatically</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          </div>
        ) : null}

        {selectedFile && (
          <>
            <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <SmallStat label="Valid BA Codes" value={previewRows.length} />
              <SmallStat label="Phases" value={detectedPhases.length} />
              <SmallStat label="Territories" value={detectedTerritories.length} />
              <SmallStat label="Resource Types" value={detectedResources.length} />
              <SmallStat label="Scopes" value={detectedScopes.length} />
              <SmallStat label="Errors" value={errors.length} />
            </div>

            {(newPhases.length > 0 ||
              newTerritories.length > 0 ||
              newResources.length > 0 ||
              newScopes.length > 0) && (
              <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <div className="font-semibold">New configuration detected in this file</div>
                <div className="mt-2 grid gap-2 md:grid-cols-4">
                  <div>Phases: <strong>{newPhases.join(", ") || "None"}</strong></div>
                  <div>Territories: <strong>{newTerritories.join(", ") || "None"}</strong></div>
                  <div>Resources: <strong>{newResources.join(", ") || "None"}</strong></div>
                  <div>New scopes: <strong>{newScopes.length}</strong></div>
                </div>
                <p className="mt-2 text-xs">
                  Saving the master will create these new codes/scopes in the local configuration database.
                </p>
              </div>
            )}

            {errors.length > 0 && (
              <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4">
                <div className="font-semibold text-red-800">Fix these rows before importing:</div>
                <ul className="mt-2 max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-sm text-red-700">
                  {errors.slice(0, 100).map((error, index) => (
                    <li key={`${error}-${index}`}>{error}</li>
                  ))}
                </ul>
              </div>
            )}

            {previewRows.length > 0 && errors.length === 0 && (
              <div className="mt-5">
                <div className="mb-3 flex items-center justify-between">
                  <h4 className="font-semibold text-slate-900">Validated Preview</h4>
                  <span className="text-xs text-slate-500">
                    {duplicateCount} duplicate row(s) consolidated
                  </span>
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="min-w-full text-sm">
                    <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-4 py-3">BA Code</th>
                        <th className="px-4 py-3">BA Name</th>
                        <th className="px-4 py-3">Phase</th>
                        <th className="px-4 py-3">Territory</th>
                        <th className="px-4 py-3">Resource Type</th>
                        <th className="px-4 py-3">Team</th>
                        <th className="px-4 py-3">Active</th>
                        <th className="px-4 py-3">Effective From</th>
                        <th className="px-4 py-3">Team Effective From</th>
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows.slice(0, 20).map((row) => (
                        <tr key={row.ba_code} className="border-t border-slate-100">
                          <td className="px-4 py-3 font-semibold text-slate-900">{row.ba_code}</td>
                          <td className="px-4 py-3 text-slate-600">{row.ba_name || "—"}</td>
                          <td className="px-4 py-3">{row.phase_code}</td>
                          <td className="px-4 py-3">{row.territory_code}</td>
                          <td className="px-4 py-3">{row.resource_type_code}</td>
                          <td className="px-4 py-3 font-medium text-slate-700">{row.team_code || "—"}</td>
                          <td className="px-4 py-3">{row.is_active ? "Yes" : "No"}</td>
                          <td className="px-4 py-3 text-slate-600">{row.effective_from || "Today"}</td>
                          <td className="px-4 py-3 text-slate-600">{row.team_effective_from || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <button
                  type="button"
                  onClick={handleReviewImport}
                  disabled={saving || !canWrite}
                  className="mt-5 rounded-xl bg-black px-5 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {saving ? "Analyzing Master..." : `Review ${previewRows.length} BA Mappings`}
                </button>
                {!canWrite && (
                  <p className="mt-2 text-xs text-amber-700">
                    Import is disabled unless you have Project Management edit access and this app points to the explicitly approved DEV Supabase project.
                  </p>
                )}
              </div>
            )}
          </>
        )}

        {showImportConfirmation && masterAnalysis && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
            <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
              <div className="border-b border-slate-200 px-6 py-5">
                <h3 className="text-xl font-bold text-slate-900">Confirm Project Master Sync</h3>
                <p className="mt-1 text-sm text-slate-500">
                  Nothing below is written until you confirm. Existing BA, scope and team records are reused wherever possible.
                </p>
              </div>
              <div className="space-y-5 p-6">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <SmallStat label="Rows" value={masterAnalysis.summary.rows} />
                  <SmallStat label="Existing BAs Reused" value={masterAnalysis.summary.existingBasReused} />
                  <SmallStat label="New BAs" value={masterAnalysis.summary.newBas} />
                  <SmallStat label="BA Detail Updates" value={masterAnalysis.summary.baDetailsUpdated} />
                  <SmallStat label="New Scope Assignments" value={masterAnalysis.summary.scopeAssignmentsCreated} />
                  <SmallStat label="Scope Changes" value={masterAnalysis.summary.scopeAssignmentsChanged} />
                  <SmallStat label="New Teams" value={masterAnalysis.summary.teamsCreated} />
                  <SmallStat label="Existing Teams Reused" value={masterAnalysis.summary.teamsReused} />
                  <SmallStat label="New Team Assignments" value={masterAnalysis.summary.teamAssignmentsCreated} />
                  <SmallStat label="Team Changes" value={masterAnalysis.summary.teamAssignmentsChanged} />
                  <SmallStat label="Scope Date Corrections" value={masterAnalysis.summary.scopeDateCorrections} />
                  <SmallStat label="Team Date Corrections" value={masterAnalysis.summary.teamDateCorrections} />
                </div>

                {masterAnalysis.warnings.length > 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                    <div className="font-semibold text-amber-900">Review before confirming</div>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-800">
                      {masterAnalysis.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                    </ul>
                  </div>
                )}

                {masterAnalysis.conflicts.length > 0 && (
                  <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                    <div className="font-semibold text-red-800">Import blocked — historical conflict detected</div>
                    <ul className="mt-2 max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-sm text-red-700">
                      {masterAnalysis.conflicts.slice(0, 100).map((conflict) => <li key={conflict}>{conflict}</li>)}
                    </ul>
                  </div>
                )}

                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
                  Re-upload safety: matching BA codes, scopes, teams and assignments are reused. The sync does not touch contacts_master or contact_call_logs.
                </div>
              </div>
              <div className="flex flex-col-reverse gap-3 border-t border-slate-200 px-6 py-5 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setShowImportConfirmation(false)}
                  disabled={saving}
                  className="rounded-xl border border-slate-300 px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleImport}
                  disabled={saving || !masterAnalysis.canImport}
                  className="rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {saving ? "Syncing..." : `Confirm & Sync ${masterAnalysis.summary.rows} BA Rows`}
                </button>
              </div>
            </div>
          </div>
        )}

        {status && (
          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            {status}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 text-emerald-600" />
          <div>
            <h3 className="text-lg font-bold text-slate-900">Configured Project Scopes</h3>
            <p className="mt-1 text-sm text-slate-500">
              A user will later receive access to exact scope rows such as P1/LHR/BA or P1/LHR/TMR — not simply to all Lahore data.
            </p>
          </div>
        </div>
        <div className="mt-5 overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Phase</th>
                <th className="px-4 py-3">Territory</th>
                <th className="px-4 py-3">Resource Type</th>
                <th className="px-4 py-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">Loading configuration...</td></tr>
              ) : scopes.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No scopes configured.</td></tr>
              ) : (
                scopes.map((scope) => (
                  <tr key={scope.scope_id} className="border-t border-slate-100">
                    <td className="px-4 py-3 font-semibold text-slate-900">{scope.phase_code} — {scope.phase_name}</td>
                    <td className="px-4 py-3">{scope.territory_code} — {scope.territory_name}</td>
                    <td className="px-4 py-3">{scope.resource_type_code}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${scope.is_active ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
                        {scope.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex items-start gap-3">
            <Target className="mt-0.5 h-5 w-5 text-blue-600" />
            <div>
              <h3 className="text-lg font-bold text-slate-900">Attendance Targets</h3>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">
                BA counts are maintained by Phase + Territory + Resource Type and are effective-dated.
                TLs are counted once by unique current TL code, and Total Resources combines both counts.
              </p>
            </div>
          </div>
          <div className="rounded-xl border border-blue-100 bg-blue-50 px-4 py-2 text-xs font-semibold text-blue-700">
            {canEditProjectManagement ? "View + Edit access" : "View-only access"}
          </div>
        </div>

        <div className="mt-5 overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Phase</th>
                <th className="px-4 py-3">Territory</th>
                <th className="px-4 py-3">Resource Type</th>
                <th className="px-4 py-3">BAs Count</th>
                <th className="px-4 py-3">TLs Count</th>
                <th className="px-4 py-3">Total Resources</th>
                <th className="px-4 py-3">Effective From</th>
                <th className="px-4 py-3">History</th>
                <th className="px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-slate-500">
                    Loading attendance targets...
                  </td>
                </tr>
              ) : scopes.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-slate-500">
                    No project scopes configured.
                  </td>
                </tr>
              ) : (
                scopes.map((scope) => {
                  const currentTarget = getCurrentTarget(scope.scope_id);
                  const tlCount = tlCountByScope.get(scope.scope_id) ?? 0;
                  const totalResources = currentTarget
                    ? currentTarget.attendance_target + tlCount
                    : null;
                  const history = targetHistoryByScope.get(scope.scope_id) ?? [];
                  const isEditing = editingScopeId === scope.scope_id;
                  const isExpanded = expandedScopeId === scope.scope_id;

                  return (
                    <Fragment key={scope.scope_id}>
                      <tr className="border-t border-slate-100">
                        <td className="px-4 py-3 font-semibold text-slate-900">{scope.phase_code}</td>
                        <td className="px-4 py-3">{scope.territory_code}</td>
                        <td className="px-4 py-3">{scope.resource_type_code}</td>
                        <td className="px-4 py-3">
                          {currentTarget ? (
                            <span className="rounded-full bg-blue-50 px-3 py-1 text-sm font-bold text-blue-700">
                              {currentTarget.attendance_target}
                            </span>
                          ) : (
                            <span className="text-slate-400">Not set</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded-full bg-violet-50 px-3 py-1 text-sm font-bold text-violet-700">
                            {tlCount}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {totalResources !== null ? (
                            <span className="rounded-full bg-emerald-50 px-3 py-1 text-sm font-bold text-emerald-700">
                              {totalResources}
                            </span>
                          ) : (
                            <span className="text-slate-400">Not set</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {currentTarget ? (
                            <div className="flex items-center gap-2">
                              <span>{currentTarget.effective_from}</span>
                              <button
                                type="button"
                                onClick={() => startTargetDateCorrection(scope, currentTarget)}
                                disabled={!canWrite}
                                className="rounded-md border border-blue-100 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
                                title="Correct the start date of this target version"
                              >
                                Edit date
                              </button>
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedScopeId(isExpanded ? null : scope.scope_id)
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            {history.length} version{history.length === 1 ? "" : "s"}
                            {isExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => startTargetEdit(scope)}
                            disabled={!canWrite}
                            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {currentTarget ? "Change Target" : "Set Target"}
                          </button>
                        </td>
                      </tr>

                      {isEditing ? (
                        <tr className="border-t border-blue-100 bg-blue-50/50">
                          <td colSpan={9} className="px-4 py-4">
                            <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto_auto] md:items-end">
                              <div>
                                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                                  BAs Count
                                </label>
                                <input
                                  type="number"
                                  min={0}
                                  step={1}
                                  value={targetValue}
                                  onChange={(event) => setTargetValue(event.target.value)}
                                  disabled={targetEditMode === "correct-date"}
                                  className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-400 disabled:bg-slate-100 disabled:text-slate-500"
                                  placeholder="e.g. 92"
                                />
                              </div>
                              <div>
                                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                                  Effective From
                                </label>
                                <div className="relative">
                                  <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                                  <input
                                    type="date"
                                    value={targetEffectiveFrom}
                                    onChange={(event) => setTargetEffectiveFrom(event.target.value)}
                                    className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-blue-400"
                                  />
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleSaveAttendanceTarget()}
                                disabled={targetSaving || !canWrite}
                                className="h-11 rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-wait disabled:opacity-50"
                              >
                                {targetSaving
                                  ? "Saving..."
                                  : targetEditMode === "correct-date"
                                    ? "Save Date"
                                    : "Save Target"}
                              </button>
                              <button
                                type="button"
                                onClick={cancelTargetEdit}
                                disabled={targetSaving}
                                className="h-11 rounded-xl border border-slate-200 bg-white px-5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                            </div>
                            <p className="mt-2 text-xs text-slate-500">
                              {targetEditMode === "correct-date"
                                ? "Use this only to correct when the selected target version actually started. The previous period will be realigned automatically, and overlapping dates are blocked."
                                : "Use Change Target when the resource count changes from a specific date. The previous target will automatically end one day earlier so historical reports keep the correct target."}
                            </p>
                          </td>
                        </tr>
                      ) : null}

                      {isExpanded ? (
                        <tr className="border-t border-slate-100 bg-slate-50/70">
                          <td colSpan={9} className="px-4 py-4">
                            {history.length === 0 ? (
                              <div className="text-sm text-slate-500">No target history yet.</div>
                            ) : (
                              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                                <table className="min-w-full text-xs">
                                  <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-500">
                                    <tr>
                                      <th className="px-3 py-2">BAs Count</th>
                                      <th className="px-3 py-2">Effective From</th>
                                      <th className="px-3 py-2">Effective To</th>
                                      <th className="px-3 py-2">Status</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {history.map((row) => (
                                      <tr key={row.id} className="border-t border-slate-100">
                                        <td className="px-3 py-2 font-bold text-slate-900">{row.attendance_target}</td>
                                        <td className="px-3 py-2">
                                          <div className="flex items-center gap-2">
                                            <span>{row.effective_from}</span>
                                            <button
                                              type="button"
                                              onClick={() => startTargetDateCorrection(scope, row)}
                                              disabled={!canWrite}
                                              className="rounded-md border border-slate-200 px-2 py-1 text-[10px] font-semibold text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                                            >
                                              Edit
                                            </button>
                                          </div>
                                        </td>
                                        <td className="px-3 py-2">{row.effective_to || "Open"}</td>
                                        <td className="px-3 py-2">
                                          {currentTarget?.id === row.id ? (
                                            <span className="rounded-full bg-emerald-50 px-2 py-1 font-semibold text-emerald-700">Current</span>
                                          ) : (
                                            <span className="text-slate-500">Historical</span>
                                          )}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })
              )}
            </tbody>
            {!loading && scopes.length > 0 ? (
              <tfoot>
                <tr className="border-t-2 border-slate-200 bg-slate-900 text-white">
                  <td colSpan={3} className="px-4 py-4 text-sm font-extrabold uppercase tracking-wide">
                    Grand Total
                  </td>
                  <td className="px-4 py-4 text-base font-extrabold">
                    {attendanceTableTotals.baCount.toLocaleString()}
                  </td>
                  <td className="px-4 py-4 text-base font-extrabold">
                    {attendanceTableTotals.tlCount.toLocaleString()}
                  </td>
                  <td className="px-4 py-4 text-base font-extrabold text-emerald-300">
                    {attendanceTableTotals.totalResources.toLocaleString()}
                  </td>
                  <td colSpan={3} className="px-4 py-4 text-right text-xs font-semibold text-slate-300">
                    Unique current TL codes
                  </td>
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 className="text-lg font-bold text-slate-900">Current BA Scope Master</h3>
            <p className="mt-1 text-sm text-slate-500">Manage current BA details and effective dates here. Historical scope changes remain preserved in ba_scope_assignments.</p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
              <button
                type="button"
                onClick={() => setMasterView("resource")}
                className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
                  masterView === "resource"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-600 hover:bg-white"
                }`}
              >
                Resource Wise
              </button>
              <button
                type="button"
                onClick={() => setMasterView("team")}
                className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
                  masterView === "team"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-600 hover:bg-white"
                }`}
              >
                Team Wise
              </button>
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={
                  masterView === "team"
                    ? "Search team / phase / territory..."
                    : "Search BA / phase / territory..."
                }
                className="w-full rounded-xl border border-slate-200 py-2 pl-9 pr-4 text-sm outline-none focus:border-blue-400 md:w-80"
              />
            </div>
          </div>
        </div>
        {masterView === "resource" ? (
          <div className="relative mt-5 rounded-xl border border-slate-200">
          <table className="min-w-full text-sm">
            <thead className="sticky top-0 z-20 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgba(226,232,240,1)]">
              <tr>
                <th className="px-4 py-3">Phase</th>
                <th className="px-4 py-3">Territory</th>
                <th className="px-4 py-3">BA Code</th>
                <th className="px-4 py-3">BA Name</th>
                <th className="px-4 py-3">Resource</th>
                <th className="px-4 py-3">Team</th>
                <th className="px-4 py-3">Scope From</th>
                <th className="px-4 py-3">Team From</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={10} className="px-4 py-8 text-center text-slate-500">Loading BA master...</td></tr>
              ) : filteredMappings.length === 0 ? (
                <tr><td colSpan={10} className="px-4 py-8 text-center text-slate-500">No BA mappings found.</td></tr>
              ) : (
                filteredMappings.slice(0, 1000).map((row) => {
                  const team = currentTeamByBa.get(row.ba_id);
                  const isEditingBa = editingBaId === row.ba_id;
                  return (
                    <Fragment key={row.ba_id}>
                      <tr className="border-t border-slate-100">
                        <td className="px-4 py-3 font-bold text-slate-900">{row.phase_code || "—"}</td>
                        <td className="px-4 py-3 font-semibold text-slate-700">{row.territory_code || "—"}</td>
                        <td className="px-4 py-3 font-semibold text-slate-900">{row.ba_code}</td>
                        <td className="px-4 py-3 text-slate-600">{row.ba_name || "—"}</td>
                        <td className="px-4 py-3">{row.resource_type_code || "—"}</td>
                        <td className="px-4 py-3">{team?.team_code || "—"}</td>
                        <td className="px-4 py-3 text-slate-600">{row.effective_from || "—"}</td>
                        <td className="px-4 py-3 text-slate-600">{team?.effective_from || "—"}</td>
                        <td className="px-4 py-3">
                          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${row.ba_is_active ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
                            {row.ba_is_active ? "Active" : "Inactive"}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <button type="button" onClick={() => startBaEdit(row)} disabled={!canWrite || !row.assignment_id} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40">
                            Edit
                          </button>
                        </td>
                      </tr>
                      {isEditingBa ? (
                        <tr className="border-t border-blue-100 bg-blue-50/50">
                          <td colSpan={10} className="px-4 py-4">
                            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5 xl:items-end">
                              <div>
                                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">BA Name</label>
                                <input value={baEditName} onChange={(e) => setBaEditName(e.target.value)} className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-400" placeholder="Optional name" />
                              </div>
                              <div>
                                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">Scope Effective From</label>
                                <input type="date" value={baScopeEffectiveFrom} onChange={(e) => setBaScopeEffectiveFrom(e.target.value)} className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-400" />
                              </div>
                              <div>
                                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">Team Effective From</label>
                                <input type="date" value={baTeamEffectiveFrom} onChange={(e) => setBaTeamEffectiveFrom(e.target.value)} disabled={!team} className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-400 disabled:bg-slate-100" />
                              </div>
                              <label className="flex h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700">
                                <input type="checkbox" checked={baEditActive} onChange={(e) => setBaEditActive(e.target.checked)} /> Active BA
                              </label>
                              <div className="flex gap-2">
                                <button type="button" onClick={() => void handleSaveBaAssignment(row)} disabled={baEditSaving} className="h-11 flex-1 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">{baEditSaving ? "Saving..." : "Save"}</button>
                                <button type="button" onClick={cancelBaEdit} disabled={baEditSaving} className="h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
                              </div>
                            </div>
                            <p className="mt-2 text-xs text-slate-500">Dates here control historical upload validation. Team date cannot be earlier than the scope date.</p>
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
        ) : (
          <div className="relative mt-5 rounded-xl border border-slate-200">
            <table className="min-w-full text-sm">
              <thead className="sticky top-0 z-20 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgba(226,232,240,1)]">
                <tr>
                  <th className="px-4 py-3">Phase</th>
                  <th className="px-4 py-3">Territory</th>
                  <th className="px-4 py-3">Team Code</th>
                  <th className="px-4 py-3">Team Name</th>
                  <th className="px-4 py-3 text-right">BAs Count</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      Loading team summary...
                    </td>
                  </tr>
                ) : teamWiseSummary.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      No BA teams found.
                    </td>
                  </tr>
                ) : (
                  teamWiseSummary.map((group) => (
                    <Fragment key={`${group.phaseCode}-${group.territoryCode}`}>
                      {group.teams.map((team) => (
                        <tr key={`${group.phaseCode}-${group.territoryCode}-${team.teamCode}`} className="border-t border-slate-100">
                          <td className="px-4 py-3 font-bold text-slate-900">
                            {group.phaseCode}
                          </td>
                          <td className="px-4 py-3 font-semibold text-slate-700">
                            {group.territoryCode}
                          </td>
                          <td className="px-4 py-3 font-bold text-blue-700">
                            {team.teamCode === "UNASSIGNED" ? "Unassigned" : team.teamCode}
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {team.teamName || "—"}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <span className="inline-flex min-w-10 justify-center rounded-full bg-blue-50 px-3 py-1 font-extrabold text-blue-700">
                              {team.baCount.toLocaleString()}
                            </span>
                          </td>
                        </tr>
                      ))}
                      <tr className="border-y border-blue-100 bg-blue-50/70">
                        <td colSpan={4} className="px-4 py-3 text-right text-xs font-extrabold uppercase tracking-wide text-blue-700">
                          {group.phaseCode} / {group.territoryCode} Subtotal
                        </td>
                        <td className="px-4 py-3 text-right text-base font-extrabold text-blue-800">
                          {group.subtotal.toLocaleString()}
                        </td>
                      </tr>
                    </Fragment>
                  ))
                )}
              </tbody>
              {!loading && teamWiseSummary.length > 0 ? (
                <tfoot>
                  <tr className="border-t-2 border-slate-200 bg-slate-900 text-white">
                    <td colSpan={4} className="px-4 py-4 text-sm font-extrabold uppercase tracking-wide">
                      Grand Total
                    </td>
                    <td className="px-4 py-4 text-right text-lg font-extrabold text-emerald-300">
                      {teamWiseGrandTotal.toLocaleString()}
                    </td>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function MetricCard({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
}) {
  return (
    <div className="portal-metric-card p-5">
      <div className="flex items-center justify-between text-slate-500">
        <div className="text-xs font-semibold uppercase tracking-wide">{label}</div>
        <span className="portal-metric-icon flex h-9 w-9 items-center justify-center rounded-xl">{icon}</span>
      </div>
      <div className="mt-3 text-3xl font-bold text-slate-900">{value.toLocaleString()}</div>
    </div>
  );
}

function SmallStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="portal-metric-card portal-metric-card--compact p-4">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-xl font-bold text-slate-900">{value.toLocaleString()}</div>
    </div>
  );
}
