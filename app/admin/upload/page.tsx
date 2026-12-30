"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout, LONG_REQUEST_TIMEOUT_MS } from "@/lib/request-timeout";

type UploadState =
  | "idle"
  | "parsing"
  | "uploading"
  | "processing"
  | "success"
  | "error";

type AnalysisItem = { name: string; count: number };
type AnalysisIssue = { message: string; count: number };
type AnalysisSummary = {
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  rows_with_warnings: number;
  file_duplicates: number;
  database_duplicates: number;
  classification_mismatches: number;
  phases: AnalysisItem[];
  territories: AnalysisItem[];
  resource_types: AnalysisItem[];
  teams: AnalysisItem[];
  issues: AnalysisIssue[];
};

type AnalyzedRow = {
  row_number: number;
  record_date: string | null;
  ba_code: string | null;
  resource_type: string | null;
  beat_status: string | null;
  contact_number: string | null;
  customer_name: string | null;
  current_brand: string | null;
  existing?: null | { id: number | string; resource_type: string | null; team_code: string | null };
  detected: null | {
    scope_id: string;
    phase_name: string | null;
    territory_name: string | null;
    resource_type_code: string | null;
    team_code: string | null;
  };
  errors: string[];
  warnings: string[];
  valid: boolean;
};

const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_IMPORT_ROWS = 25_000;
const MAX_IMPORT_COLUMNS = 100;

const parseCsvRecords = (text: string): string[][] => {
  const records: string[][] = [];
  let record: string[] = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];

    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        value += character;
      }
      continue;
    }

    if (character === '"') {
      quoted = true;
    } else if (character === ",") {
      record.push(value);
      value = "";
    } else if (character === "\n" || character === "\r") {
      record.push(value);
      records.push(record);
      record = [];
      value = "";
      if (character === "\r" && text[index + 1] === "\n") index += 1;
    } else {
      value += character;
    }
  }

  if (quoted) throw new Error("The CSV file has an unterminated quoted value.");

  if (value !== "" || record.length > 0) {
    record.push(value);
    records.push(record);
  }

  return records;
};

export default function AdminUploadPage() {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadState, setUploadState] = useState<UploadState>("idle");
  const [statusText, setStatusText] = useState("Waiting for file...");
  const [progress, setProgress] = useState(0);
  const [resultText, setResultText] = useState("");
  const [analysisSummary, setAnalysisSummary] = useState<AnalysisSummary | null>(null);
  const [analyzedRows, setAnalyzedRows] = useState<AnalyzedRow[]>([]);
  const [analysisReady, setAnalysisReady] = useState(false);
  const [showImportConfirmation, setShowImportConfirmation] = useState(false);

  const isBusy =
    uploadState === "parsing" ||
    uploadState === "uploading" ||
    uploadState === "processing";

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (file && !file.name.toLowerCase().endsWith(".csv")) {
      setSelectedFile(null);
      setUploadState("error");
      setStatusText("Only CSV files are supported. Export the report as CSV first.");
      return;
    }
    setSelectedFile(file);
    setUploadState("idle");
    setProgress(0);
    setResultText("");
    setAnalysisSummary(null);
    setAnalyzedRows([]);
    setAnalysisReady(false);
    setShowImportConfirmation(false);
    setStatusText(file ? `Selected file: ${file.name}. Click Upload File to analyze it first.` : "Waiting for file...");
  };

  const normalizeHeader = (header: string) =>
    header
      .toLowerCase()
      .trim()
      .replace(/[_\-\s]+/g, "");

  const normalizeValue = (value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    const str = String(value).trim();
    return str === "" ? null : str;
  };

  const expandScientificInteger = (value: string): string | null => {
    const match = value.match(/^\+?(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
    if (!match) return null;
    const whole = match[1];
    const fraction = match[2] || "";
    const exponent = Number(match[3]);
    if (!Number.isInteger(exponent)) return null;
    const digits = `${whole}${fraction}`;
    const decimalIndex = whole.length + exponent;
    if (decimalIndex <= 0) return null;
    if (decimalIndex < digits.length) {
      if (!/^0*$/.test(digits.slice(decimalIndex))) return null;
      return digits.slice(0, decimalIndex);
    }
    return `${digits}${"0".repeat(decimalIndex - digits.length)}`;
  };

  const normalizeContactNumberValue = (value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    if (typeof value === "number") {
      if (!Number.isFinite(value) || !Number.isSafeInteger(value)) return null;
      return String(value);
    }
    const raw = String(value).trim();
    if (!raw) return null;
    const expanded = expandScientificInteger(raw.replace(/,/g, ""));
    const source = expanded ?? raw;
    const hasLeadingPlus = source.startsWith("+");
    const digits = source.replace(/\D/g, "");
    return digits ? `${hasLeadingPlus ? "+" : ""}${digits}` : null;
  };
  const normalizeResourceType = (value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    const str = String(value).trim().toUpperCase();
    return str || null;
  };

  const normalizeDateValue = (value: unknown): string | null => {
    if (value === undefined || value === null || value === "") {
      return null;
    }

    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      const yyyy = value.getFullYear();
      const mm = String(value.getMonth() + 1).padStart(2, "0");
      const dd = String(value.getDate()).padStart(2, "0");
      return `${yyyy}-${mm}-${dd}`;
    }

    const raw = String(value).trim();
    if (!raw) return null;

    const monthMap: Record<string, string> = {
      jan: "01",
      feb: "02",
      mar: "03",
      apr: "04",
      may: "05",
      jun: "06",
      jul: "07",
      aug: "08",
      sep: "09",
      oct: "10",
      nov: "11",
      dec: "12",
    };

    const ymdMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (ymdMatch) {
      const [, yyyy, mm, dd] = ymdMatch;
      return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
    }

    const dmySlashMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (dmySlashMatch) {
      const [, dd, mm, yyyy] = dmySlashMatch;
      return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
    }

    const dmyDashMatch = raw.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
    if (dmyDashMatch) {
      const [, dd, mm, yyyy] = dmyDashMatch;
      return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
    }

    const mdyDash2DigitYearMatch = raw.match(/^(\d{1,2})-(\d{1,2})-(\d{2})$/);
    if (mdyDash2DigitYearMatch) {
      const [, mm, dd, yy] = mdyDash2DigitYearMatch;
      const yyyy = Number(yy) >= 50 ? `19${yy}` : `20${yy}`;
      return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
    }

    const mdySlash2DigitYearMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    if (mdySlash2DigitYearMatch) {
      const [, mm, dd, yy] = mdySlash2DigitYearMatch;
      const yyyy = Number(yy) >= 50 ? `19${yy}` : `20${yy}`;
      return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
    }

    const dMonYMatch = raw.match(/^(\d{1,2})[ -]([A-Za-z]{3,})[ -](\d{2,4})$/);
    if (dMonYMatch) {
      const [, dd, monRaw, yRaw] = dMonYMatch;
      const mon = monthMap[monRaw.slice(0, 3).toLowerCase()];
      if (!mon) return null;

      const yyyy =
        yRaw.length === 2
          ? Number(yRaw) >= 50
            ? `19${yRaw}`
            : `20${yRaw}`
          : yRaw;

      return `${yyyy}-${mon}-${dd.padStart(2, "0")}`;
    }

    const ymdTimeMatch = raw.match(
      /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/
    );
    if (ymdTimeMatch) {
      const [, yyyy, mm, dd] = ymdTimeMatch;
      return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
    }

    return null;
  };

  const parseCsvFile = async (file: File): Promise<Record<string, unknown>[]> => {
    if (!file.name.toLowerCase().endsWith(".csv")) {
      throw new Error("Only CSV files are supported. Export the report as CSV first.");
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      throw new Error("The CSV file is too large. Maximum size is 10 MB.");
    }

    const records = parseCsvRecords(await file.text());
    const headerRow = records.shift() ?? [];
    const headers = headerRow.map((header, index) =>
      (index === 0 ? header.replace(/^\uFEFF/, "") : header).trim()
    );

    if (!headers.some(Boolean)) throw new Error("The CSV file has no header row.");
    if (headers.length > MAX_IMPORT_COLUMNS) {
      throw new Error(`The CSV file contains more than ${MAX_IMPORT_COLUMNS} columns.`);
    }
    if (records.length > MAX_IMPORT_ROWS) {
      throw new Error(`The CSV file contains more than ${MAX_IMPORT_ROWS.toLocaleString()} rows.`);
    }

    return records
      .map((record) => {
        if (record.length > headers.length && record.slice(headers.length).some((value) => value.trim() !== "")) {
          throw new Error("The CSV file contains a row with more columns than its header.");
        }
        const row: Record<string, unknown> = {};
        headers.forEach((header, index) => {
          if (header) row[header] = record[index] ?? "";
        });
        return row;
      })
      .filter((row) => Object.values(row).some((value) => String(value).trim() !== ""));
  };

  const getRawValue = (row: Record<string, unknown>, keys: string[]) => {
    const normalizedKeyMap = Object.keys(row).reduce<Record<string, string>>(
      (acc, key) => {
        acc[normalizeHeader(key)] = key;
        return acc;
      },
      {}
    );

    for (const key of keys) {
      const actualKey = normalizedKeyMap[normalizeHeader(key)];
      if (!actualKey) continue;

      const value = row[actualKey];
      if (value !== undefined && value !== null && String(value).trim() !== "") {
        return value;
      }
    }

    return null;
  };

  const getValue = (row: Record<string, unknown>, keys: string[]) =>
    normalizeValue(getRawValue(row, keys));

  const getDateValueFlexible = (row: Record<string, unknown>) => {
    const normalizedKeyMap = Object.keys(row).reduce<Record<string, string>>(
      (acc, key) => {
        acc[normalizeHeader(key)] = key;
        return acc;
      },
      {}
    );

    const possibleDateKeys = [
      "date",
      "recorddate",
      "calldate",
      "uploaddate",
      "createddate",
      "visitdate",
    ];

    for (const key of possibleDateKeys) {
      const actualKey = normalizedKeyMap[key];
      if (!actualKey) continue;

      const value = row[actualKey];
      if (value !== undefined && value !== null && String(value).trim() !== "") {
        return normalizeDateValue(value);
      }
    }

    for (const originalKey of Object.keys(row)) {
      if (normalizeHeader(originalKey).includes("date")) {
        const value = row[originalKey];
        if (value !== undefined && value !== null && String(value).trim() !== "") {
          return normalizeDateValue(value);
        }
      }
    }

    return null;
  };

  const buildRowsForAnalysis = (rawRows: Record<string, unknown>[]) =>
    rawRows.map((row, index) => ({
      row_number: index + 2,
      record_date: getDateValueFlexible(row),
      ba_code: getValue(row, ["ba_code", "BA Code", "BA_CODE", "ba", "m_code", "mcode"]),
      resource_type: normalizeResourceType(
        getValue(row, ["resource_type", "Resource Type", "RESOURCE_TYPE"])
      ),
      beat_status: getValue(row, ["beat_status", "Beat Status", "Status", "Activity Type", "Type"]),
      contact_number: normalizeContactNumberValue(
        getRawValue(row, [
          "contact_number",
          "Contact Number",
          "ContactNumber",
          "phone",
          "Phone",
          "contact",
          "Contact",
          "cell",
          "Cell",
        ])
      ),
      customer_name: getValue(row, [
        "customer_name",
        "Customer Name",
        "CustomerName",
        "contact_name",
        "Contact Name",
        "name",
        "Name",
      ]),
      current_brand: getValue(row, [
        "current_brand",
        "Current Brand",
        "CurrentBrand",
        "brand",
        "Brand",
        "CURRENT BRAND",
      ]),
    }));

  const handleAnalyze = async (openConfirmation = false) => {
    if (!selectedFile) {
      setStatusText("Please choose a file first.");
      return;
    }

    try {
      setUploadState("parsing");
      setProgress(10);
      setResultText("");
      setAnalysisSummary(null);
      setAnalyzedRows([]);
      setAnalysisReady(false);
      setStatusText("Reading CSV file and validating Project Management mappings...");

      const rawRows = await parseCsvFile(selectedFile);
      if (!rawRows.length) throw new Error("No rows found in the CSV file.");

      const rows = buildRowsForAnalysis(rawRows).filter(
        (row) => row.contact_number || row.customer_name || row.ba_code || row.record_date
      );
      if (!rows.length) throw new Error("No valid rows found after parsing.");

      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session?.access_token) throw new Error("User not authenticated");

      setProgress(35);
      setStatusText(`Checking ${rows.length} rows against BA, phase, territory, resource and team setup...`);

      const response = await fetchWithTimeout("/api/admin/upload/analyze", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ rows }),
      }, LONG_REQUEST_TIMEOUT_MS);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || "Upload analysis failed.");

      setAnalysisSummary(payload.summary as AnalysisSummary);
      setAnalyzedRows(payload.rows as AnalyzedRow[]);
      setAnalysisReady(true);
      setUploadState("idle");
      setProgress(100);
      setStatusText(
        payload.summary.invalid_rows > 0
          ? `Analysis complete: ${payload.summary.valid_rows} valid, ${payload.summary.invalid_rows} blocked.`
          : `Analysis complete: all ${payload.summary.valid_rows} rows passed blocking checks.`
      );

      if (openConfirmation && payload.summary.valid_rows > 0) {
        setShowImportConfirmation(true);
      }
    } catch (error: any) {
      setUploadState("error");
      setProgress(0);
      setAnalysisReady(false);
      setStatusText(error?.message || "Analysis failed.");
    }
  };

  const handleUpload = async () => {
    if (!selectedFile) {
      setStatusText("Please choose a file first.");
      return;
    }
    if (!analysisReady || !analysisSummary) {
      setStatusText("Analyze the file before importing it.");
      return;
    }

    const rowsForImport = analyzedRows.filter((row) => row.valid);
    if (!rowsForImport.length) {
      setStatusText("There are no valid rows available to import.");
      return;
    }

    try {
      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();

      if (sessionError) throw sessionError;
      if (!session?.access_token) throw new Error("User not authenticated");

      // Send only the fields required by the server, in small sequential chunks.
      // This keeps every request safely below the hosting request-body limit while
      // the server records the whole file as one upload batch.
      const compactRows = rowsForImport.map((row) => ({
        row_number: row.row_number,
        record_date: row.record_date,
        ba_code: row.ba_code,
        resource_type: row.resource_type,
        beat_status: row.beat_status,
        contact_number: row.contact_number,
        customer_name: row.customer_name,
        current_brand: row.current_brand,
      }));
      const chunkSize = 500;
      const chunks: typeof compactRows[] = [];
      for (let index = 0; index < compactRows.length; index += chunkSize) {
        chunks.push(compactRows.slice(index, index + chunkSize));
      }

      const batchId = crypto.randomUUID();
      const initiallyRejected = analyzedRows.length - rowsForImport.length;
      let finalPayload: any = null;
      let classificationMismatches = 0;

      setUploadState("uploading");
      setProgress(15);
      setResultText("");

      for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
        const currentNumber = chunkIndex + 1;
        setUploadState(chunkIndex === 0 ? "uploading" : "processing");
        setProgress(15 + Math.round((chunkIndex / chunks.length) * 75));
        setStatusText(
          `Importing batch ${currentNumber} of ${chunks.length} (${chunks[chunkIndex].length} rows)...`
        );

        const response = await fetchWithTimeout("/api/admin/upload/import", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({
            batch_id: batchId,
            file_name: selectedFile.name,
            rows: chunks[chunkIndex],
            chunk_index: chunkIndex,
            total_chunks: chunks.length,
            total_rows: analyzedRows.length,
            initial_rejected_rows: chunkIndex === 0 ? initiallyRejected : 0,
          }),
        }, LONG_REQUEST_TIMEOUT_MS);

        const responseText = await response.text();
        let payload: any = null;
        try {
          payload = responseText ? JSON.parse(responseText) : null;
        } catch {
          if (response.status === 413) {
            throw new Error(
              "This import request is still too large for the server. Please contact support."
            );
          }
          throw new Error(
            `Import failed with server status ${response.status}. Please try again.`
          );
        }

        if (!response.ok) {
          throw new Error(payload?.error || `Import batch ${currentNumber} failed.`);
        }

        classificationMismatches += Number(
          payload?.classification_mismatch_count ?? 0
        );
        finalPayload = payload;
        setProgress(15 + Math.round((currentNumber / chunks.length) * 75));
      }

      if (!finalPayload) throw new Error("The importer returned no result.");

      const inserted =
        finalPayload.inserted_rows ?? finalPayload.added_count ?? 0;
      const duplicates = finalPayload.duplicate_count ?? 0;
      const rejected = finalPayload.rejected_rows ?? 0;

      setUploadState("success");
      setProgress(100);
      setStatusText("Import completed successfully.");
      setResultText(
        `Batch ${finalPayload.batch_id}: ${inserted} imported, ${duplicates} existing/duplicate rows skipped, ${classificationMismatches} existing classification mismatch(es) preserved, ${rejected} rejected during final server validation.`
      );
    } catch (error: any) {
      setUploadState("error");
      setProgress(0);
      setStatusText(error?.message || "Upload failed.");
    }
  };

  const progressBarClass =
    uploadState === "error"
      ? "bg-red-500"
      : uploadState === "success"
      ? "bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec]"
      : "bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec]";

  const statusBadgeClass =
    uploadState === "error"
      ? "bg-red-100 text-red-700 border-red-200"
      : uploadState === "success"
      ? "bg-blue-100 text-blue-800 border-blue-200"
      : uploadState === "processing"
      ? "bg-blue-50 text-blue-800 border-blue-200"
      : uploadState === "uploading" || uploadState === "parsing"
      ? "bg-blue-100 text-blue-700 border-blue-200"
      : "bg-blue-50 text-slate-700 border-blue-100";

  return (
    <div className="min-h-screen bg-slate-50 px-5 py-7 md:px-8 md:py-9">
      <div className="mx-auto max-w-6xl">
        {/* Page heading */}
        <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-blue-100 bg-blue-50 px-3 py-1 text-xs font-bold uppercase tracking-[0.14em] text-blue-700">
              <span className="h-2 w-2 rounded-full bg-blue-600" />
              Data Intake
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 md:text-4xl">
              Upload Contact Data
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500 md:text-base">
               Upload your CSV report, let the system identify project context automatically, review the checks, then import clean rows.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
             <span className="rounded-full border border-slate-200 bg-white px-3 py-1.5 shadow-sm">CSV up to 10 MB</span>
            <span className="rounded-full border border-slate-200 bg-white px-3 py-1.5 shadow-sm">Auto validation</span>
          </div>
        </div>

        {/* Workflow strip */}
        <div className="mb-6 overflow-hidden rounded-2xl border border-blue-100 bg-white shadow-[0_8px_30px_rgba(15,23,42,0.06)]">
          <div className="grid md:grid-cols-3">
            {[
              { n: "01", title: "Select report", copy: "Choose the daily CSV file" },
              { n: "02", title: "Analyze", copy: "Detect BA, phase, territory & team" },
              { n: "03", title: "Import", copy: "Load validated rows safely" },
            ].map((step, index) => (
              <div
                key={step.n}
                className={`flex items-center gap-4 px-5 py-4 ${index < 2 ? "border-b border-slate-100 md:border-b-0 md:border-r" : ""}`}
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-slate-900 to-blue-700 text-sm font-extrabold text-white shadow-sm">
                  {step.n}
                </div>
                <div>
                  <div className="text-sm font-bold text-slate-900">{step.title}</div>
                  <div className="mt-0.5 text-xs text-slate-500">{step.copy}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-[1.45fr_0.75fr]">
          {/* Main upload card */}
          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-[0_12px_35px_rgba(15,23,42,0.07)] md:p-7">
            <div className="mb-5 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-extrabold text-slate-900">Select your report</h2>
                <p className="mt-1 text-sm text-slate-500">We will inspect the file before anything is imported.</p>
              </div>
              <div className="hidden h-11 w-11 items-center justify-center rounded-2xl bg-blue-50 text-blue-700 md:flex">
                <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" strokeLinecap="round" />
                </svg>
              </div>
            </div>

            <label
              className={`group flex min-h-44 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-8 text-center transition ${
                selectedFile
                  ? "border-blue-300 bg-blue-50/60"
                  : "border-slate-300 bg-slate-50 hover:border-blue-400 hover:bg-blue-50/40"
              } ${isBusy ? "pointer-events-none opacity-60" : ""}`}
            >
              <input
                type="file"
                 accept=".csv"
                onChange={handleFileChange}
                disabled={isBusy}
                className="hidden"
              />
              <div className={`mb-4 flex h-14 w-14 items-center justify-center rounded-2xl shadow-sm ${selectedFile ? "bg-blue-600 text-white" : "bg-white text-blue-700 ring-1 ring-slate-200"}`}>
                {selectedFile ? (
                  <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M5 12.5l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" strokeLinecap="round" />
                  </svg>
                )}
              </div>
              {selectedFile ? (
                <>
                  <div className="max-w-full truncate text-base font-extrabold text-slate-900">{selectedFile.name}</div>
                  <div className="mt-1 text-sm text-blue-700">File selected successfully</div>
                  <div className="mt-3 rounded-full border border-blue-200 bg-white px-3 py-1 text-xs font-semibold text-slate-500">Click here to choose a different file</div>
                </>
              ) : (
                <>
                   <div className="text-base font-extrabold text-slate-900">Choose a CSV report</div>
                  <div className="mt-1 text-sm text-slate-500">Click to browse your computer</div>
                   <div className="mt-3 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-500">.csv, up to 10 MB</div>
                </>
              )}
            </label>

            <div className="mt-5">
              <button
                onClick={() => handleAnalyze(true)}
                disabled={!selectedFile || isBusy}
                className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-slate-900 to-blue-700 px-5 py-3 text-sm font-extrabold text-white shadow-md shadow-blue-900/10 transition hover:-translate-y-0.5 hover:shadow-lg disabled:translate-y-0 disabled:cursor-not-allowed disabled:from-slate-300 disabled:to-slate-300 disabled:shadow-none"
              >
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" strokeLinecap="round" />
                </svg>
                {uploadState === "parsing"
                   ? "Checking your file..."
                   : uploadState === "uploading"
                   ? "Sending your file..."
                   : uploadState === "processing"
                   ? "Finishing up..."
                  : analysisReady
                  ? "Re-analyze & Upload File"
                  : "Upload File"}
              </button>
              <p className="mt-2 text-center text-xs font-medium text-slate-500">
                Upload File first analyzes the report. Nothing is imported until you review the summary and confirm.
              </p>
            </div>

            {/* Live status */}
            <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="mb-3 flex items-center justify-between gap-4">
                <div className="flex min-w-0 items-center gap-3">
                  <div className={`h-2.5 w-2.5 shrink-0 rounded-full ${uploadState === "error" ? "bg-red-500" : uploadState === "success" ? "bg-emerald-500" : isBusy ? "animate-pulse bg-blue-600" : "bg-slate-400"}`} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-slate-800">{statusText}</div>
                     <div className="mt-0.5 text-xs text-slate-500">
                       {uploadState === "success" ? "Your file is ready to review" : isBusy ? "We are working on your file" : uploadState === "error" ? "Please review the message below" : "Waiting for your next upload"}
                     </div>
                  </div>
                </div>
                <div className="rounded-lg bg-white px-2.5 py-1 text-xs font-extrabold text-slate-700 shadow-sm ring-1 ring-slate-200">{progress}%</div>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${progressBarClass}`}
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          </section>

          {/* Side guidance */}
          <aside className="space-y-5">
            <div className="overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-blue-950 to-blue-700 p-6 text-white shadow-[0_12px_35px_rgba(15,23,42,0.16)]">
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/15">
                <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M12 3 4.5 6v5.2c0 4.5 3 8.3 7.5 9.8 4.5-1.5 7.5-5.3 7.5-9.8V6L12 3Z" />
                  <path d="m8.5 12 2.2 2.2 4.8-5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <h3 className="text-lg font-extrabold">Automatic project checks</h3>
              <p className="mt-2 text-sm leading-6 text-blue-100">
                The analyzer validates every row against the setup already maintained in Project Management.
              </p>
              <div className="mt-5 space-y-2.5">
                {["BA identification", "Phase & territory", "Resource type", "Trial / Purchase status", "Team mapping", "Date-based assignment", "File duplicates"].map((item) => (
                  <div key={item} className="flex items-center gap-2.5 text-sm font-semibold text-white/95">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/10 text-xs">✓</span>
                    {item}
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-[0_8px_25px_rgba(15,23,42,0.05)]">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.9">
                    <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.01" strokeLinecap="round" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">Safe import workflow</h3>
                  <p className="mt-1 text-xs leading-5 text-slate-500">Nothing is imported during analysis. Import becomes available only after blocking validation checks pass.</p>
                </div>
              </div>
            </div>
          </aside>
        </div>

        {/* Analysis results */}
        {analysisSummary && (
          <section className="mt-6 rounded-3xl border border-slate-200 bg-white p-5 shadow-[0_12px_35px_rgba(15,23,42,0.06)] md:p-7">
            <div className="mb-5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-xl font-extrabold text-slate-900">Analysis Results</h2>
                <p className="mt-1 text-sm text-slate-500">Review the file health and detected project context before importing.</p>
              </div>
              <div className={`inline-flex w-fit rounded-full border px-3 py-1.5 text-xs font-extrabold ${analysisSummary.invalid_rows ? "border-red-200 bg-red-50 text-red-700" : "border-emerald-200 bg-emerald-50 text-emerald-700"}`}>
                {analysisSummary.invalid_rows ? `${analysisSummary.invalid_rows} row(s) blocked` : "Ready to import"}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
              {[
                ["Total Rows", analysisSummary.total_rows, "text-slate-900", "bg-slate-50"],
                ["Valid", analysisSummary.valid_rows, "text-emerald-700", "bg-emerald-50"],
                ["Blocked", analysisSummary.invalid_rows, "text-red-700", "bg-red-50"],
                ["Warnings", analysisSummary.rows_with_warnings, "text-amber-700", "bg-amber-50"],
                ["File Duplicates", analysisSummary.file_duplicates, "text-blue-700", "bg-blue-50"],
                ["Already Uploaded", analysisSummary.database_duplicates, "text-indigo-700", "bg-indigo-50"],
                ["Class Mismatch", analysisSummary.classification_mismatches, "text-amber-700", "bg-amber-50"],
              ].map(([label, value, textClass, bgClass]) => (
                <div key={String(label)} className={`rounded-2xl border border-slate-200 p-4 ${bgClass}`}>
                  <div className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-slate-500">{label}</div>
                  <div className={`mt-2 text-3xl font-black ${textClass}`}>{value}</div>
                </div>
              ))}
            </div>

            <div className="mt-5 grid gap-5 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
                <div className="mb-4 flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-100 text-blue-700">
                    <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.9"><path d="M4 6h16M4 12h16M4 18h10" strokeLinecap="round" /></svg>
                  </span>
                  <h3 className="font-extrabold text-slate-900">Detected Project Context</h3>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {[
                    ["Phase", analysisSummary.phases],
                    ["Territory", analysisSummary.territories],
                    ["Resource", analysisSummary.resource_types],
                    ["Teams", analysisSummary.teams],
                  ].map(([label, values]) => (
                    <div key={String(label)} className="rounded-xl border border-slate-200 bg-white p-3.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{String(label)}</div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(values as AnalysisItem[]).length ? (values as AnalysisItem[]).map((x) => (
                          <span key={`${label}-${x.name}`} className="rounded-lg border border-blue-100 bg-blue-50 px-2 py-1 text-xs font-bold text-blue-800">{x.name} <span className="text-blue-500">{x.count}</span></span>
                        )) : <span className="text-sm text-slate-400">—</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
                <div className="mb-4 flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100 text-amber-700">!</span>
                  <h3 className="font-extrabold text-slate-900">Validation Issues</h3>
                </div>
                {analysisSummary.issues.length ? (
                  <div className="max-h-52 space-y-2 overflow-auto pr-1">
                    {analysisSummary.issues.map((x) => (
                      <div key={x.message} className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-sm">
                        <span className="leading-5 text-slate-700">{x.message}</span>
                        <b className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{x.count}</b>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex min-h-32 items-center justify-center rounded-xl border border-emerald-100 bg-emerald-50 text-sm font-bold text-emerald-700">✓ No validation issues found</div>
                )}
              </div>
            </div>

            {(analysisSummary.invalid_rows > 0 || analysisSummary.rows_with_warnings > 0) && (
              <div className="mt-5 overflow-hidden rounded-2xl border border-slate-200">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
                  <div className="text-sm font-extrabold text-slate-800">Rows requiring attention</div>
                  <div className="text-xs font-semibold text-slate-500">Showing up to 100 rows</div>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-left text-sm">
                    <thead className="bg-white text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <tr><th className="px-4 py-3">Row</th><th className="px-4 py-3">BA</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Contact Number</th><th className="px-4 py-3">Detected Context</th><th className="px-4 py-3">Issue</th></tr>
                    </thead>
                    <tbody>
                      {analyzedRows.filter((r) => !r.valid || r.warnings.length).slice(0, 100).map((r) => (
                        <tr key={r.row_number} className="border-t border-slate-100 align-top hover:bg-slate-50">
                          <td className="px-4 py-3 font-bold text-slate-700">{r.row_number}</td>
                          <td className="px-4 py-3 text-slate-700">{r.ba_code || "—"}</td>
                          <td className="px-4 py-3 text-slate-700">{r.record_date || "—"}</td>
                          <td className="px-4 py-3 font-semibold text-slate-700">{r.beat_status || "—"}</td>
                          <td className="px-4 py-3 font-mono text-xs font-bold text-slate-700">{r.contact_number || "—"}</td>
                          <td className="px-4 py-3 text-xs font-semibold text-slate-600">{r.detected ? `${r.detected.phase_name || "?"} / ${r.detected.territory_name || "?"} / ${r.detected.resource_type_code || "?"}${r.detected.team_code ? ` / ${r.detected.team_code}` : ""}` : "—"}</td>
                          <td className="px-4 py-3">
                            {r.errors.map((x) => <div key={`e-${x}`} className="mb-1 rounded-lg bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">{x}</div>)}
                            {r.warnings.map((x) => <div key={`w-${x}`} className="mb-1 rounded-lg bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700">{x}</div>)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        )}

        {showImportConfirmation && analysisSummary && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm">
            <div className="w-full max-w-2xl overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
              <div className="border-b border-slate-200 bg-gradient-to-r from-slate-950 to-blue-800 px-6 py-5 text-white">
                <div className="text-xs font-extrabold uppercase tracking-[0.16em] text-blue-200">Upload confirmation</div>
                <h3 className="mt-1 text-2xl font-black">Review before import</h3>
                <p className="mt-1 text-sm text-blue-100">Nothing will be written until you confirm this summary.</p>
              </div>

              <div className="p-6">
                <div className="mb-5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-400">File</div>
                  <div className="mt-1 truncate text-base font-extrabold text-slate-900">{selectedFile?.name}</div>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
                  {[
                    ["Total", analysisSummary.total_rows, "text-slate-900"],
                    ["Valid", analysisSummary.valid_rows, "text-emerald-700"],
                    ["Blocked", analysisSummary.invalid_rows, "text-red-700"],
                    ["Warnings", analysisSummary.rows_with_warnings, "text-amber-700"],
                    ["File Duplicates", analysisSummary.file_duplicates, "text-blue-700"],
                    ["Already Uploaded", analysisSummary.database_duplicates, "text-indigo-700"],
                    ["Class Mismatch", analysisSummary.classification_mismatches, "text-amber-700"],
                  ].map(([label, value, cls]) => (
                    <div key={String(label)} className="rounded-2xl border border-slate-200 bg-white p-3 text-center">
                      <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">{label}</div>
                      <div className={`mt-1 text-2xl font-black ${cls}`}>{value}</div>
                    </div>
                  ))}
                </div>

                <div className="mt-5 grid gap-3 sm:grid-cols-3">
                  {[
                    ["Phase", analysisSummary.phases],
                    ["Territory", analysisSummary.territories],
                    ["Resource", analysisSummary.resource_types],
                  ].map(([label, values]) => (
                    <div key={String(label)} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                      <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">{String(label)}</div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(values as AnalysisItem[]).length ? (values as AnalysisItem[]).map((x) => (
                          <span key={`${label}-${x.name}`} className="rounded-lg bg-blue-100 px-2 py-1 text-xs font-bold text-blue-800">{x.name} · {x.count}</span>
                        )) : <span className="text-sm text-slate-400">—</span>}
                      </div>
                    </div>
                  ))}
                </div>

                {(analysisSummary.database_duplicates > 0 || analysisSummary.classification_mismatches > 0) && (
                  <div className="mt-5 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900">
                    <b>{analysisSummary.database_duplicates} existing row(s)</b> will be skipped, not overwritten.
                    {analysisSummary.classification_mismatches > 0 && (
                      <> {analysisSummary.classification_mismatches} existing row(s) have an older resource classification; their contact IDs and CSR history will be preserved.</>
                    )}
                  </div>
                )}

                {analysisSummary.invalid_rows > 0 && (
                  <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                    <b>{analysisSummary.invalid_rows} blocked row(s)</b> will not be imported. Only the {analysisSummary.valid_rows} valid row(s) will continue.
                  </div>
                )}

                <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                  <button
                    type="button"
                    onClick={() => setShowImportConfirmation(false)}
                    disabled={isBusy}
                    className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-extrabold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setShowImportConfirmation(false);
                      await handleUpload();
                    }}
                    disabled={isBusy || analysisSummary.valid_rows === 0}
                    className="rounded-xl bg-gradient-to-r from-slate-950 to-blue-700 px-5 py-3 text-sm font-extrabold text-white shadow-md hover:shadow-lg disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Confirm & Import {analysisSummary.valid_rows} Valid Rows
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {resultText && (
          <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-bold text-emerald-800 shadow-sm">
            ✓ {resultText}
          </div>
        )}

        {uploadState === "error" && (
          <div className="mt-5 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700 shadow-sm">
            {statusText}
          </div>
        )}
      </div>
    </div>
  );
}
