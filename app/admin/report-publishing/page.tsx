"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarDays,
  CheckCircle2,
  Clock3,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  Unlock,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout, LONG_REQUEST_TIMEOUT_MS } from "@/lib/request-timeout";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";

type PublicationStatus = "in_progress" | "published" | "reopened";
type ReportScope = "regular" | "beat";
type DateRow = {
  recordDate: string;
  status: PublicationStatus;
  version: number;
  total: number;
  assigned: number;
  completed: number;
  unassigned: number;
  remaining: number;
  completionPct: number;
  ready: boolean;
  publishedAt: string | null;
};

type ConfirmationState = {
  action: "publish_reporting_date" | "reopen_reporting_date";
  reportScope: ReportScope;
  row: DateRow;
};

const scopeLabel = (scope: ReportScope) => scope === "beat" ? "Beat Project" : "Rest of Project";

const ymd = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;

const formatDate = (value: string) =>
  new Date(`${value}T00:00:00`).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

export default function ReportPublishingPage() {
  const today = useMemo(() => new Date(), []);
  const initialFrom = useMemo(() => {
    const value = new Date(today);
    value.setDate(value.getDate() - 20);
    return ymd(value);
  }, [today]);

  const [dateFrom, setDateFrom] = useState(initialFrom);
  const [dateTo, setDateTo] = useState(ymd(today));
  const [reportScope, setReportScope] = useState<ReportScope>("regular");
  const [rows, setRows] = useState<DateRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionDate, setActionDate] = useState("");
  const [androidSyncing, setAndroidSyncing] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmationState | null>(null);
  const statusAbortControllerRef = useRef<AbortController | null>(null);

  const loadStatus = useCallback(async () => {
    if (!dateFrom || !dateTo || dateFrom > dateTo) {
      setMessage({ tone: "error", text: "Select a valid date range." });
      return;
    }

    statusAbortControllerRef.current?.abort();
    const controller = new AbortController();
    statusAbortControllerRef.current = controller;
    try {
      setLoading(true);
      setMessage(null);
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Session not available.");

      const response = await fetchWithTimeout(
        `/api/admin/report-publications?dateFrom=${encodeURIComponent(dateFrom)}&dateTo=${encodeURIComponent(dateTo)}&reportScope=${reportScope}`,
        {
          cache: "no-store",
          headers: { Authorization: `Bearer ${session.access_token}` },
          signal: controller.signal,
        },
        LONG_REQUEST_TIMEOUT_MS,
      );
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.error || "Unable to load publication status.");
      if (!controller.signal.aborted) setRows(Array.isArray(payload?.rows) ? payload.rows : []);
    } catch (error: any) {
      if (controller.signal.aborted) return;
      setRows([]);
      setMessage({
        tone: "error",
        text:
          error?.message ||
          "Unable to load publication status. Apply the publication migration first.",
      });
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        if (statusAbortControllerRef.current === controller) {
          statusAbortControllerRef.current = null;
        }
      }
    }
  }, [dateFrom, dateTo, reportScope]);

  useEffect(() => {
    void loadStatus();
    return () => statusAbortControllerRef.current?.abort();
  }, [loadStatus]);

  async function changeStatus(
    action: "publish_reporting_date" | "reopen_reporting_date",
    row: DateRow,
    scope: ReportScope,
  ) {
    const publishing = action === "publish_reporting_date";
    try {
      setActionDate(row.recordDate);
      setMessage(null);
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Session not available.");

      const response = await fetchWithTimeout("/api/admin/report-publications", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          action,
          record_date: row.recordDate,
          report_scope: scope,
        }),
      }, LONG_REQUEST_TIMEOUT_MS);
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error || "Unable to update publication status.");
      }
      const publication = Array.isArray(payload?.data) ? payload.data[0] : payload?.data;
      const nextStatus: PublicationStatus = publishing ? "published" : "reopened";
      setRows((currentRows) =>
        currentRows.map((currentRow) =>
          currentRow.recordDate !== row.recordDate
            ? currentRow
            : {
                ...currentRow,
                status: nextStatus,
                version: Number(publication?.version ?? currentRow.version),
                publishedAt: publishing
                  ? publication?.published_at || new Date().toISOString()
                  : null,
                ready:
                  !publishing &&
                  currentRow.total > 0 &&
                  currentRow.assigned === currentRow.total &&
                  currentRow.completed === currentRow.total,
              },
        ),
      );
      const firebaseSyncFailed = payload?.firebaseSync?.status === "failed";
      const firebaseSyncPending = payload?.firebaseSync?.status === "pending";
      setMessage({
        tone: "success",
        text: firebaseSyncFailed
          ? `${scopeLabel(scope)} for ${formatDate(row.recordDate)} was updated in Call Center, but Android sync needs a retry from Sync Android: ${payload?.firebaseSync?.error || "check Firebase configuration."}`
          : `${scopeLabel(scope)} for ${formatDate(row.recordDate)} was ${
              publishing ? "published and locked" : "reopened"
            } successfully${firebaseSyncPending ? "; Android sync is finishing in the background." : "."}`,
      });
    } catch (error: any) {
      setMessage({
        tone: "error",
        text: error?.message || "Unable to update this reporting date.",
      });
    } finally {
      setActionDate("");
    }
  }

  async function confirmStatusChange() {
    if (!confirmation) return;
    const pending = confirmation;
    setConfirmation(null);
    await changeStatus(pending.action, pending.row, pending.reportScope);
  }

  async function syncAndroidStatus() {
    if (reportScope !== "regular") return;
    if (!dateFrom || !dateTo || dateFrom > dateTo) {
      setMessage({ tone: "error", text: "Select a valid sync date range." });
      return;
    }

    try {
      setAndroidSyncing(true);
      setMessage(null);
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Session not available.");

      const response = await fetchWithTimeout("/api/admin/report-publications", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          action: "sync_firebase_publication_status",
          date_from: dateFrom,
          date_to: dateTo,
        }),
      }, LONG_REQUEST_TIMEOUT_MS);
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error || "Unable to sync Android publication status.");
      }

      setMessage({
        tone: "success",
        text: `Android Firebase synced for ${payload?.synced || 0} publication date${payload?.synced === 1 ? "" : "s"} and ${payload?.syncedContacts || 0} contact${payload?.syncedContacts === 1 ? "" : "s"}.`,
      });
    } catch (error: any) {
      setMessage({
        tone: "error",
        text: error?.message || "Unable to sync Android publication status.",
      });
    } finally {
      setAndroidSyncing(false);
    }
  }

  const published = rows.filter((row) => row.status === "published").length;
  const ready = rows.filter((row) => row.ready).length;
  const inProgress = Math.max(0, rows.length - published - ready);

  return (
    <div className="min-h-screen bg-slate-50 px-5 py-7 md:px-8 md:py-9">
      <LoadingProgressOverlay
        open={loading || Boolean(actionDate) || androidSyncing}
        title={
          androidSyncing
             ? "Finishing Android update"
             : actionDate
               ? "Updating your report"
               : "Preparing your report dates"
        }
        detail={
          androidSyncing
             ? `Finishing the Android update for ${dateFrom} to ${dateTo}.`
             : actionDate
             ? `Saving ${formatDate(actionDate)} and refreshing its status.`
             : "We are organizing your report dates and completion status."
        }
      />

      {confirmation ? (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[#07132f]/55 px-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="publication-confirmation-title"
          onMouseDown={() => setConfirmation(null)}
        >
          <div
            className="w-full max-w-[480px] overflow-hidden rounded-[28px] border border-white/70 bg-white shadow-[0_28px_90px_rgba(7,19,47,0.32)]"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="relative overflow-hidden bg-gradient-to-br from-[#091329] via-[#123b85] to-[#1760ef] px-6 py-6 text-white">
              <div className="pointer-events-none absolute -right-14 -top-20 h-44 w-44 rounded-full border border-white/10 bg-white/5" />
              <div className="relative flex items-start justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/15 bg-white/10 shadow-lg shadow-blue-950/25">
                    {confirmation.action === "publish_reporting_date" ? (
                      <LockKeyhole className="h-5 w-5 text-cyan-200" />
                    ) : (
                      <Unlock className="h-5 w-5 text-cyan-200" />
                    )}
                  </div>
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-[0.18em] text-cyan-200">Confirm action</p>
                    <h2 id="publication-confirmation-title" className="mt-1 text-xl font-black tracking-tight">
                      {confirmation.action === "publish_reporting_date"
                        ? `Publish ${scopeLabel(confirmation.reportScope)} date`
                        : `Reopen ${scopeLabel(confirmation.reportScope)} date`}
                    </h2>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmation(null)}
                  className="rounded-xl p-2 text-blue-100 transition hover:bg-white/10 hover:text-white"
                  aria-label="Close confirmation"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="space-y-5 px-6 py-6">
              <p className="text-sm leading-6 text-slate-600">
                {confirmation.action === "publish_reporting_date"
                  ? `Publish and lock ${scopeLabel(confirmation.reportScope)} data for ${formatDate(confirmation.row.recordDate)}? The other project's publication status and locks will not change.`
                  : `Reopen ${scopeLabel(confirmation.reportScope)} data for ${formatDate(confirmation.row.recordDate)}? It will disappear from reports until republished; the other project's status will not change.`}
              </p>
              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setConfirmation(null)}
                  className="h-11 rounded-xl border border-slate-200 bg-white px-5 text-sm font-bold text-slate-600 transition hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void confirmStatusChange()}
                  className="h-11 rounded-xl bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] px-5 text-sm font-bold text-white shadow-lg shadow-blue-200 transition hover:-translate-y-0.5 hover:shadow-xl"
                >
                  {confirmation.action === "publish_reporting_date" ? "Publish and lock" : "Reopen project data"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-blue-100 bg-blue-50 px-3 py-1 text-xs font-bold uppercase tracking-[0.14em] text-blue-700">
              <ShieldCheck className="h-3.5 w-3.5" />
              Controlled reporting
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
              Report Publishing
            </h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">
              Publish and lock each project independently. A project date is ready
              only after every contact in that project is assigned and has at least
              one call attempt.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            {reportScope === "regular" ? <button
              type="button"
              onClick={() => void syncAndroidStatus()}
              disabled={loading || Boolean(actionDate) || androidSyncing}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-5 text-sm font-bold text-blue-700 disabled:opacity-50"
            >
              <RefreshCw className="h-4 w-4" />
              Sync Android Status
            </button> : null}
            <button
              type="button"
              onClick={() => void loadStatus()}
              disabled={loading || Boolean(actionDate) || androidSyncing}
               className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] px-5 text-sm font-bold text-white shadow-lg shadow-blue-200 transition hover:-translate-y-0.5 hover:shadow-xl disabled:translate-y-0 disabled:opacity-50"
            >
              <RefreshCw className="h-4 w-4" />
              Refresh Status
            </button>
          </div>
        </header>

        <div className="inline-flex rounded-2xl border border-slate-200 bg-white p-1 shadow-sm" role="tablist" aria-label="Report project">
          {(["regular", "beat"] as const).map((scope) => (
            <button
              key={scope}
              type="button"
              role="tab"
              aria-selected={reportScope === scope}
              disabled={loading || Boolean(actionDate) || androidSyncing}
              onClick={() => setReportScope(scope)}
              className={`rounded-xl px-5 py-2.5 text-sm font-extrabold transition disabled:cursor-wait disabled:opacity-50 ${
                reportScope === scope
                  ? "bg-slate-900 text-white shadow-sm"
                  : "text-slate-500 hover:bg-slate-50 hover:text-slate-800"
              }`}
            >
              {scopeLabel(scope)}
            </button>
          ))}
        </div>

        <section className="grid gap-4 sm:grid-cols-3">
          <Summary label="Published" value={published} detail={`${scopeLabel(reportScope)} dates locked`} tone="emerald" />
          <Summary label="Ready" value={ready} detail="100% complete" tone="blue" />
          <Summary label="In Process" value={inProgress} detail="Still changing" tone="amber" />
        </section>

        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
            <DateInput label="Date from" value={dateFrom} onChange={setDateFrom} />
            <DateInput label="Date to" value={dateTo} onChange={setDateTo} />
            <button
              type="button"
              onClick={() => void loadStatus()}
              disabled={loading || !dateFrom || !dateTo || dateFrom > dateTo}
               className="h-11 rounded-xl bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] px-6 text-sm font-bold text-white shadow-lg shadow-blue-200 transition hover:-translate-y-0.5 hover:shadow-xl disabled:cursor-not-allowed disabled:from-slate-300 disabled:via-slate-300 disabled:to-slate-300 disabled:shadow-none"
            >
              Load Dates
            </button>
          </div>
        </section>

        {message ? (
          <div
            className={`rounded-2xl border px-5 py-4 text-sm font-semibold ${
              message.tone === "error"
                ? "border-red-200 bg-red-50 text-red-700"
                : "border-emerald-200 bg-emerald-50 text-emerald-700"
            }`}
          >
            {message.text}
          </div>
        ) : null}

        <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-lg font-extrabold text-slate-900">{scopeLabel(reportScope)} reporting dates</h2>
            <p className="mt-1 text-sm text-slate-500">
              Publishing locks only this project’s data. The other project remains independent.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] text-left text-sm">
              <thead className="bg-slate-50 text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-5 py-3">Data date</th>
                  <th className="px-4 py-3">Contacts</th>
                  <th className="px-4 py-3">Assigned</th>
                  <th className="px-4 py-3">Attempted</th>
                  <th className="px-4 py-3">Completion</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Version</th>
                  <th className="px-4 py-3">Published at</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => (
                  <tr key={`${reportScope}:${row.recordDate}`} className="hover:bg-slate-50/70">
                    <td className="px-5 py-4 font-bold text-slate-900">
                      {formatDate(row.recordDate)}
                    </td>
                    <td className="px-4 py-4">{row.total.toLocaleString()}</td>
                    <td className="px-4 py-4">
                      {row.assigned.toLocaleString()}
                      {row.unassigned ? (
                        <span className="ml-2 text-xs text-red-600">{row.unassigned} left</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-4">
                      {row.completed.toLocaleString()}
                      {row.remaining ? (
                        <span className="ml-2 text-xs text-amber-600">{row.remaining} left</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex min-w-32 items-center gap-3">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full rounded-full bg-blue-600"
                            style={{ width: `${row.completionPct}%` }}
                          />
                        </div>
                        <span className="w-12 text-right font-bold">{row.completionPct}%</span>
                      </div>
                    </td>
                    <td className="px-4 py-4"><Status row={row} /></td>
                    <td className="px-4 py-4 font-semibold">
                      {row.version ? `v${row.version}` : "—"}
                    </td>
                    <td className="px-4 py-4 text-xs text-slate-500">
                      {row.publishedAt ? new Date(row.publishedAt).toLocaleString() : "—"}
                    </td>
                    <td className="px-5 py-4 text-right">
                      {row.status === "published" ? (
                        <button
                          type="button"
                            onClick={() => setConfirmation({ action: "reopen_reporting_date", reportScope, row })}
                          disabled={Boolean(actionDate)}
                          className="inline-flex h-9 items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 text-xs font-bold text-amber-700 disabled:opacity-50"
                        >
                          <Unlock className="h-3.5 w-3.5" />
                          Reopen
                        </button>
                      ) : (
                        <button
                          type="button"
                            onClick={() => setConfirmation({ action: "publish_reporting_date", reportScope, row })}
                          disabled={!row.ready || Boolean(actionDate)}
                          title={
                            row.ready
                              ? "Publish this completed date"
                              : "Every contact must be assigned and attempted first"
                          }
                           className="inline-flex h-9 items-center gap-2 rounded-xl bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] px-4 text-xs font-bold text-white shadow-md shadow-blue-100 transition hover:-translate-y-0.5 hover:shadow-lg disabled:cursor-not-allowed disabled:from-slate-200 disabled:via-slate-200 disabled:to-slate-200 disabled:text-slate-500 disabled:shadow-none"
                        >
                          <LockKeyhole className="h-3.5 w-3.5" />
                          Publish
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {!loading && rows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-5 py-14 text-center text-slate-500">
                      No {scopeLabel(reportScope).toLowerCase()} contact data exists in this date range.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}

function DateInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <span className="mb-2 flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-slate-500">
        <CalendarDays className="h-3.5 w-3.5" />
        {label}
      </span>
      <input
        type="date"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 w-full rounded-xl border border-slate-200 px-4 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
      />
    </label>
  );
}

function Status({ row }: { row: DateRow }) {
  if (row.status === "published") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700">
        <LockKeyhole className="h-3.5 w-3.5" /> Published
      </span>
    );
  }
  if (row.ready) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-xs font-bold text-blue-700">
        <CheckCircle2 className="h-3.5 w-3.5" /> Ready
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-700">
      <Clock3 className="h-3.5 w-3.5" /> In Process
    </span>
  );
}

function Summary({
  label,
  value,
  detail,
  tone,
}: {
  label: string;
  value: number;
  detail: string;
  tone: "emerald" | "blue" | "amber";
}) {
  const tones = {
    emerald: "bg-emerald-50 text-emerald-700",
    blue: "bg-blue-50 text-blue-700",
    amber: "bg-amber-50 text-amber-700",
  };
  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className={`mb-3 inline-flex rounded-xl p-2 ${tones[tone]}`}>
        {tone === "emerald" ? (
          <LockKeyhole className="h-5 w-5" />
        ) : tone === "blue" ? (
          <CheckCircle2 className="h-5 w-5" />
        ) : (
          <Clock3 className="h-5 w-5" />
        )}
      </div>
      <p className="text-xs font-extrabold uppercase tracking-wider text-slate-500">{label}</p>
      <p className="mt-1 text-3xl font-black text-slate-900">{value}</p>
      <p className="mt-1 text-sm text-slate-500">{detail}</p>
    </div>
  );
}
