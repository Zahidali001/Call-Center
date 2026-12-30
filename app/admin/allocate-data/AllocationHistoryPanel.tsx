"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";

type DistributionRow = {
  csrId: string;
  csrName: string;
  count: number;
};

type HistoryBatch = {
  id: string;
  action: "allocate" | "reallocate";
  created_at: string;
  created_by_name: string;
  contact_count: number;
  csr_count: number;
  status: string;
  distribution: DistributionRow[] | null;
  undo_count: number;
  undone_at: string | null;
  undone_by_name: string | null;
  notes: string | null;
  data_dates: string[];
};

type UndoPreview = {
  total: number;
  undoable: number;
  worked: number;
  ownerChanged: number;
  alreadyUndone: number;
};

type Props = {
  refreshKey?: number;
  onChanged?: () => void | Promise<void>;
  onMessage?: (message: string) => void;
  onError?: (message: string) => void;
};

export default function AllocationHistoryPanel({
  refreshKey = 0,
  onChanged,
  onMessage,
  onError,
}: Props) {
  const [batches, setBatches] = useState<HistoryBatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [selectedBatch, setSelectedBatch] = useState<HistoryBatch | null>(null);
  const [preview, setPreview] = useState<UndoPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [undoing, setUndoing] = useState(false);

  useEffect(() => {
    void loadHistory();
  }, [refreshKey]);

  async function authHeaders(includeJson = false) {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error("Your login session has expired. Please sign in again.");
    return {
      ...(includeJson ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${token}`,
    };
  }

  async function loadHistory() {
    try {
      setLoading(true);
      setHistoryError("");
      const response = await fetchWithTimeout("/api/admin/allocation-history", {
        method: "GET",
        cache: "no-store",
        headers: await authHeaders(),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to load allocation history.");
      }
      setBatches(data.batches ?? []);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to load allocation history.";
      setHistoryError(message);
    } finally {
      setLoading(false);
    }
  }

  async function openUndo(batch: HistoryBatch) {
    try {
      setSelectedBatch(batch);
      setPreview(null);
      setPreviewing(true);
      const response = await fetchWithTimeout("/api/admin/undo-allocation", {
        method: "POST",
        headers: await authHeaders(true),
        body: JSON.stringify({ batchId: batch.id, mode: "preview" }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to preview undo.");
      }
      setPreview(data.summary);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to preview undo.";
      setSelectedBatch(null);
      onError?.(message);
    } finally {
      setPreviewing(false);
    }
  }

  async function confirmUndo() {
    if (!selectedBatch || !preview || preview.undoable <= 0) return;
    try {
      setUndoing(true);
      const response = await fetchWithTimeout("/api/admin/undo-allocation", {
        method: "POST",
        headers: await authHeaders(true),
        body: JSON.stringify({ batchId: selectedBatch.id, mode: "confirm" }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Undo failed.");
      }
      onMessage?.(data.message || "Allocation undo completed.");
      setSelectedBatch(null);
      setPreview(null);
      await loadHistory();
      await onChanged?.();
    } catch (error) {
      onError?.(error instanceof Error ? error.message : "Undo failed.");
    } finally {
      setUndoing(false);
    }
  }

  return (
    <>
      <section className="mt-6 overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-[0_10px_35px_rgba(15,23,42,0.06)]">
        <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-5 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-50 text-blue-700">
              <History className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">Allocation History & Safe Undo</h2>
              <p className="mt-1 text-sm text-slate-500">
                Undo only untouched contacts. CSR work is automatically protected.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadHistory()}
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-extrabold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh History
          </button>
        </div>

        {historyError ? (
          <div className="m-5 flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <div>
              <div className="font-extrabold">Allocation history is not ready</div>
              <div className="mt-1 text-xs leading-5">
                {historyError} Run the included allocation history SQL migration once in DEV.
              </div>
            </div>
          </div>
        ) : loading && batches.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-slate-400">Loading allocation history…</div>
        ) : batches.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
              <History className="h-5 w-5" />
            </div>
            <div className="mt-3 font-extrabold text-slate-700">No tracked allocations yet</div>
            <div className="mt-1 text-sm text-slate-400">New allocations will appear here automatically.</div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-[11px] font-extrabold uppercase tracking-[0.08em] text-slate-500">
                <tr>
                  <th className="px-5 py-3">Date / Admin</th>
                  <th className="px-4 py-3">Data Date(s)</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Contacts</th>
                  <th className="px-4 py-3">Distribution</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Safe Undo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {batches.map((batch) => {
                  const distribution = Array.isArray(batch.distribution) ? batch.distribution : [];
                  const remaining = Math.max(0, batch.contact_count - Number(batch.undo_count || 0));
                  return (
                    <tr key={batch.id} className="align-top hover:bg-slate-50/70">
                      <td className="px-5 py-4">
                        <div className="font-bold text-slate-800">{formatDateTime(batch.created_at)}</div>
                        <div className="mt-1 text-xs text-slate-400">by {batch.created_by_name}</div>
                      </td>
                      <td className="px-4 py-4">
                        <div className="flex max-w-[240px] flex-wrap gap-1.5">
                          {batch.data_dates?.length ? (
                            batch.data_dates.map((date) => (
                              <span
                                key={date}
                                className="whitespace-nowrap rounded-lg bg-violet-50 px-2 py-1 text-[11px] font-extrabold text-violet-700"
                              >
                                {formatDataDate(date)}
                              </span>
                            ))
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <span className={`rounded-full px-2.5 py-1 text-xs font-extrabold ${batch.action === "reallocate" ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-700"}`}>
                          {batch.action === "reallocate" ? "Reallocation" : "Allocation"}
                        </span>
                      </td>
                      <td className="px-4 py-4">
                        <div className="font-extrabold text-slate-900">{batch.contact_count.toLocaleString()}</div>
                        {batch.undo_count > 0 ? (
                          <div className="mt-1 text-xs text-emerald-600">{batch.undo_count} undone · {remaining} remaining</div>
                        ) : (
                          <div className="mt-1 text-xs text-slate-400">{batch.csr_count} CSR(s)</div>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <div className="max-w-[340px] text-xs leading-5 text-slate-600">
                          {distribution.length > 0
                            ? distribution.slice(0, 4).map((row) => `${row.csrName}: ${row.count}`).join(" · ")
                            : "—"}
                          {distribution.length > 4 ? ` · +${distribution.length - 4} more` : ""}
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <BatchStatus status={batch.status} />
                      </td>
                      <td className="px-5 py-4 text-right">
                        <button
                          type="button"
                          onClick={() => void openUndo(batch)}
                          disabled={previewing || remaining === 0 || batch.status === "failed" || batch.status === "processing"}
                          className="inline-flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-xs font-extrabold text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Check Undo
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selectedBatch ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl overflow-hidden rounded-3xl border border-white/20 bg-white shadow-2xl">
            <div className="bg-gradient-to-r from-[#111a3d] to-[#1556e8] px-6 py-5 text-white">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs font-extrabold uppercase tracking-[0.14em] text-blue-200">Safe Undo Preview</div>
                  <h3 className="mt-1 text-2xl font-extrabold">Protect completed CSR work</h3>
                  <p className="mt-1 text-sm text-blue-100">Only contacts with no calls since this allocation can be restored.</p>
                </div>
                <button type="button" onClick={() => { setSelectedBatch(null); setPreview(null); }} className="rounded-xl bg-white/10 p-2 hover:bg-white/15">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="p-6">
              {previewing || !preview ? (
                <div className="py-10 text-center text-sm text-slate-500">Checking CSR activity and current ownership…</div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <UndoMetric label="Batch contacts" value={preview.total} />
                    <UndoMetric label="Safe to undo" value={preview.undoable} good />
                    <UndoMetric label="CSR worked" value={preview.worked} warning />
                    <UndoMetric label="Owner changed" value={preview.ownerChanged + preview.alreadyUndone} />
                  </div>

                  <div className="mt-5 flex gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
                    <ShieldCheck className="h-5 w-5 shrink-0" />
                    <div>
                      <div className="font-extrabold">Worked contacts stay assigned</div>
                      <div className="mt-1 text-xs leading-5">
                        {preview.worked} contact(s) with call activity after allocation will not be changed. The undo applies only to the {preview.undoable} untouched contact(s).
                      </div>
                    </div>
                  </div>

                  {preview.ownerChanged > 0 ? (
                    <div className="mt-3 flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                      <Users className="h-5 w-5 shrink-0" />
                      <div>
                        <div className="font-extrabold">Later ownership changes detected</div>
                        <div className="mt-1 text-xs leading-5">{preview.ownerChanged} contact(s) now belong to a different CSR and are protected from this undo.</div>
                      </div>
                    </div>
                  ) : null}

                  <div className="mt-6 flex justify-end gap-3">
                    <button type="button" onClick={() => { setSelectedBatch(null); setPreview(null); }} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
                    <button
                      type="button"
                      onClick={() => void confirmUndo()}
                      disabled={undoing || preview.undoable <= 0}
                      className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#111a3d] to-[#1556e8] px-5 py-2.5 text-sm font-extrabold text-white disabled:opacity-45"
                    >
                      {undoing ? <RefreshCw className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                      {undoing ? "Undoing…" : `Undo ${preview.undoable} Untouched`}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDataDate(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return value;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
  });
}

function BatchStatus({ status }: { status: string }) {
  const config: Record<string, { label: string; classes: string; icon: React.ReactNode }> = {
    completed: { label: "Completed", classes: "bg-emerald-50 text-emerald-700", icon: <CheckCircle2 className="h-3.5 w-3.5" /> },
    partially_undone: { label: "Partially undone", classes: "bg-amber-50 text-amber-700", icon: <RotateCcw className="h-3.5 w-3.5" /> },
    undone: { label: "Undone", classes: "bg-blue-50 text-blue-700", icon: <RotateCcw className="h-3.5 w-3.5" /> },
    processing: { label: "Processing", classes: "bg-slate-100 text-slate-600", icon: <Clock3 className="h-3.5 w-3.5" /> },
    failed: { label: "Failed", classes: "bg-red-50 text-red-700", icon: <AlertTriangle className="h-3.5 w-3.5" /> },
  };
  const item = config[status] ?? config.processing;
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-extrabold ${item.classes}`}>{item.icon}{item.label}</span>;
}

function UndoMetric({ label, value, good = false, warning = false }: { label: string; value: number; good?: boolean; warning?: boolean }) {
  const classes = good
    ? "border-emerald-100 bg-emerald-50 text-emerald-800"
    : warning
      ? "border-amber-100 bg-amber-50 text-amber-800"
      : "border-slate-200 bg-slate-50 text-slate-800";
  return <div className={`rounded-2xl border p-4 ${classes}`}><div className="text-[11px] font-bold uppercase tracking-wide opacity-60">{label}</div><div className="mt-1 text-2xl font-extrabold">{value.toLocaleString()}</div></div>;
}
