"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Copy,
  Database,
  FileSpreadsheet,
  History,
  LoaderCircle,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";

type UploadBatch = {
  id: string | number;
  batch_id: string | null;
  file_name: string | null;
  total_rows: number;
  added_count: number;
  duplicate_count: number;
  status: string | null;
  created_at: string | null;
};

function formatNumber(value: number | null | undefined) {
  return Number(value || 0).toLocaleString();
}

function formatDateTime(value: string | null) {
  if (!value) return { date: "-", time: "" };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { date: value, time: "" };
  return {
    date: date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    }),
    time: date.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    }),
  };
}

function statusTone(status: string | null) {
  const normalized = String(status || "").trim().toLowerCase();
  if (["completed", "success", "imported"].includes(normalized)) {
    return {
      label: status || "Completed",
      className: "border-emerald-200 bg-emerald-50 text-emerald-700",
      dot: "bg-emerald-500",
    };
  }
  if (["failed", "error", "rejected"].includes(normalized)) {
    return {
      label: status || "Failed",
      className: "border-red-200 bg-red-50 text-red-700",
      dot: "bg-red-500",
    };
  }
  return {
    label: status || "Pending",
    className: "border-amber-200 bg-amber-50 text-amber-700",
    dot: "bg-amber-500",
  };
}

export default function UploadHistoryPage() {
  const [rows, setRows] = useState<UploadBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [copiedId, setCopiedId] = useState("");

  const fetchUploads = async () => {
    setLoading(true);
    setError("");

    const { data, error: loadError } = await supabase
      .from("upload_batches")
      .select("*")
      .order("created_at", { ascending: false });

    if (loadError) {
      setError(loadError.message);
      setRows([]);
    } else {
      setRows((data as UploadBatch[]) || []);
    }

    setLoading(false);
  };

  useEffect(() => {
    void fetchUploads();
  }, []);

  const metrics = useMemo(
    () => ({
      uploads: rows.length,
      totalRows: rows.reduce((sum, row) => sum + Number(row.total_rows || 0), 0),
      added: rows.reduce((sum, row) => sum + Number(row.added_count || 0), 0),
      duplicates: rows.reduce((sum, row) => sum + Number(row.duplicate_count || 0), 0),
    }),
    [rows]
  );

  const statusOptions = useMemo(
    () =>
      Array.from(new Set(rows.map((row) => String(row.status || "Pending").trim()).filter(Boolean))).sort(),
    [rows]
  );

  const filteredRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter((row) => {
      const id = String(row.batch_id || row.id || "");
      const status = String(row.status || "Pending");
      const matchesSearch =
        !term ||
        String(row.file_name || "").toLowerCase().includes(term) ||
        id.toLowerCase().includes(term);
      const matchesStatus = statusFilter === "ALL" || status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [rows, search, statusFilter]);

  const copyBatchId = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(value);
      window.setTimeout(() => setCopiedId((current) => (current === value ? "" : current)), 1400);
    } catch {
      setCopiedId("");
    }
  };

  return (
    <div className="min-h-screen bg-[#f4f7fc] px-4 py-6 md:px-7 lg:px-9">
      <LoadingProgressOverlay open={loading} title="Preparing upload history" detail="We are organizing recent uploads and their results." />
      <div className="mx-auto max-w-[1500px]">
        <section className="relative overflow-hidden rounded-[28px] bg-gradient-to-br from-[#101a3c] via-[#173477] to-[#1557e8] px-6 py-7 text-white shadow-[0_22px_60px_rgba(21,87,232,0.22)] md:px-8 md:py-9">
          <div className="absolute -right-20 -top-24 h-72 w-72 rounded-full bg-blue-300/20 blur-3xl" />
          <div className="absolute -bottom-28 left-1/3 h-64 w-64 rounded-full bg-cyan-300/10 blur-3xl" />
          <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-[0.16em] text-blue-100 backdrop-blur-sm">
                <History className="h-3.5 w-3.5" /> Data intake timeline
              </div>
              <h1 className="text-3xl font-extrabold tracking-tight md:text-[40px]">Upload History</h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-blue-100 md:text-base">
                Track every uploaded report, imported record and duplicate check from one clean workspace.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void fetchUploads()}
              disabled={loading}
              className="inline-flex h-12 items-center justify-center gap-2 self-start rounded-2xl border border-white/20 bg-white px-5 text-sm font-extrabold text-[#14316e] shadow-lg shadow-blue-950/10 transition hover:-translate-y-0.5 hover:bg-blue-50 disabled:cursor-wait disabled:opacity-70 lg:self-center"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              {loading ? "Refreshing…" : "Refresh history"}
            </button>
          </div>
        </section>

        <section className="relative z-10 -mt-3 grid grid-cols-2 gap-3 px-2 md:grid-cols-4 md:px-5">
          <MetricCard icon={<FileSpreadsheet className="h-5 w-5" />} label="Upload batches" value={formatNumber(metrics.uploads)} tone="blue" />
          <MetricCard icon={<Database className="h-5 w-5" />} label="Rows analyzed" value={formatNumber(metrics.totalRows)} tone="slate" />
          <MetricCard icon={<CheckCircle2 className="h-5 w-5" />} label="Rows imported" value={formatNumber(metrics.added)} tone="green" />
          <MetricCard icon={<Sparkles className="h-5 w-5" />} label="Duplicates skipped" value={formatNumber(metrics.duplicates)} tone="amber" />
        </section>

        <section className="mt-6 overflow-hidden rounded-[28px] border border-slate-200/80 bg-white shadow-[0_14px_45px_rgba(15,23,42,0.07)]">
          <div className="flex flex-col gap-4 border-b border-slate-100 px-5 py-5 md:flex-row md:items-center md:justify-between md:px-7">
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">Recent upload activity</h2>
              <p className="mt-1 text-xs text-slate-500">
                Showing {filteredRows.length.toLocaleString()} of {rows.length.toLocaleString()} batches
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <label className="relative block min-w-[260px]">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search file or batch ID"
                  className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-4 text-sm text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                />
              </label>
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                className="h-11 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-bold text-slate-600 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
              >
                <option value="ALL">All statuses</option>
                {statusOptions.map((status) => <option key={status} value={status}>{status}</option>)}
              </select>
            </div>
          </div>

          {error ? (
            <div className="m-5 flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 md:m-7">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <div><div className="font-extrabold">Unable to load upload history</div><div className="mt-0.5 text-xs">{error}</div></div>
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] border-collapse">
              <thead>
                <tr className="bg-slate-50/90 text-[11px] font-extrabold uppercase tracking-[0.08em] text-slate-500">
                  <th className="px-6 py-4 text-left">Report</th>
                  <th className="px-4 py-4 text-left">Batch ID</th>
                  <th className="px-4 py-4 text-right">Total rows</th>
                  <th className="px-4 py-4 text-right">Imported</th>
                  <th className="px-4 py-4 text-right">Duplicates</th>
                  <th className="px-4 py-4 text-left">Status</th>
                  <th className="px-6 py-4 text-left">Uploaded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  Array.from({ length: 6 }).map((_, index) => <LoadingRow key={index} />)
                ) : filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-16 text-center">
                      <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-400"><Search className="h-6 w-6" /></div>
                      <div className="mt-4 text-sm font-extrabold text-slate-700">No upload batches found</div>
                      <div className="mt-1 text-xs text-slate-400">Try a different search term or status.</div>
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => {
                    const id = String(row.batch_id || row.id || "-");
                    const status = statusTone(row.status);
                    const uploaded = formatDateTime(row.created_at);
                    const importRate = Number(row.total_rows || 0) > 0
                      ? Math.round((Number(row.added_count || 0) / Number(row.total_rows || 0)) * 100)
                      : 0;
                    return (
                      <tr key={String(row.id)} className="group transition hover:bg-blue-50/35">
                        <td className="px-6 py-4">
                          <div className="flex min-w-[260px] items-center gap-3">
                            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-emerald-100 bg-emerald-50 text-emerald-600 transition group-hover:scale-105"><FileSpreadsheet className="h-5 w-5" /></div>
                            <div className="min-w-0">
                              <div className="max-w-[340px] truncate text-sm font-extrabold text-slate-800" title={row.file_name || ""}>{row.file_name || "Untitled report"}</div>
                              <div className="mt-1 text-[11px] font-semibold text-slate-400">Excel data report</div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <button type="button" onClick={() => void copyBatchId(id)} title={id} className="group/id inline-flex items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 font-mono text-[11px] font-bold text-slate-500 transition hover:bg-blue-100 hover:text-blue-700">
                            {id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-5)}` : id}
                            {copiedId === id ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5 opacity-50 group-hover/id:opacity-100" />}
                          </button>
                        </td>
                        <td className="px-4 py-4 text-right text-sm font-extrabold tabular-nums text-slate-700">{formatNumber(row.total_rows)}</td>
                        <td className="px-4 py-4 text-right">
                          <div className="text-sm font-extrabold tabular-nums text-emerald-700">{formatNumber(row.added_count)}</div>
                          <div className="mt-1 text-[10px] font-bold text-slate-400">{importRate}% accepted</div>
                        </td>
                        <td className="px-4 py-4 text-right"><span className="inline-flex min-w-10 justify-center rounded-full bg-amber-50 px-2.5 py-1 text-xs font-extrabold tabular-nums text-amber-700">{formatNumber(row.duplicate_count)}</span></td>
                        <td className="px-4 py-4"><span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-extrabold ${status.className}`}><span className={`h-2 w-2 rounded-full ${status.dot}`} />{status.label}</span></td>
                        <td className="px-6 py-4">
                          <div className="flex min-w-[145px] items-center gap-2.5"><Clock3 className="h-4 w-4 text-slate-300" /><div><div className="text-xs font-extrabold text-slate-700">{uploaded.date}</div><div className="mt-0.5 text-[11px] text-slate-400">{uploaded.time}</div></div></div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}

function MetricCard({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: string; tone: "blue" | "slate" | "green" | "amber" }) {
  const tones = {
    blue: "border-blue-100 bg-blue-50 text-blue-700",
    slate: "border-slate-200 bg-slate-100 text-slate-700",
    green: "border-emerald-100 bg-emerald-50 text-emerald-700",
    amber: "border-amber-100 bg-amber-50 text-amber-700",
  };
  return <div className="portal-metric-card p-4 md:p-5"><div className={`portal-metric-icon flex h-10 w-10 items-center justify-center rounded-xl border ${tones[tone]}`}>{icon}</div><div className="mt-3 text-2xl font-extrabold tracking-tight text-slate-900 md:text-3xl">{value}</div><div className="mt-1 text-[11px] font-extrabold uppercase tracking-[0.08em] text-slate-400">{label}</div></div>;
}

function LoadingRow() {
  return <tr><td colSpan={7} className="px-6 py-4"><div className="flex items-center gap-4"><div className="h-11 w-11 animate-pulse rounded-2xl bg-slate-100" /><div className="h-3 w-56 animate-pulse rounded-full bg-slate-100" /><div className="ml-auto flex items-center gap-3 text-xs font-semibold text-slate-400"><LoaderCircle className="h-4 w-4 animate-spin" /> Loading history…</div></div></td></tr>;
}
