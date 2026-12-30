"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Clock3, X } from "lucide-react";
import { supabase } from "@/lib/supabase/client";

type ReportingDateStatus = {
  record_date: string;
  status: "published" | "in_process" | "reopened" | string;
};

type PublicationStatusNoticeProps = {
  dateFrom: string;
  dateTo: string;
  enabled?: boolean;
  reportScope?: "regular" | "beat";
};

function formatDataDate(value: string) {
  return new Date(`${value}T00:00:00`).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function PublicationStatusNotice({
  dateFrom,
  dateTo,
  enabled = true,
  reportScope = "regular",
}: PublicationStatusNoticeProps) {
  const [open, setOpen] = useState(false);
  const [unpublishedDates, setUnpublishedDates] = useState<string[]>([]);
  const [publishedCount, setPublishedCount] = useState(0);
  const requestIdRef = useRef(0);

  useEffect(() => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setOpen(false);
    setUnpublishedDates([]);
    setPublishedCount(0);

    if (!enabled || !dateFrom || !dateTo || dateFrom > dateTo) return;

    async function loadPublicationStatus() {
      const { data, error } = await supabase.rpc("get_reporting_date_status", {
        p_date_from: dateFrom,
        p_date_to: dateTo,
        p_report_scope: reportScope,
      });

      if (requestId !== requestIdRef.current) return;

      if (error) {
        console.error("Unable to check report publication status:", error);
        return;
      }

      const rows = (data ?? []) as ReportingDateStatus[];
      const unpublished = rows
        .filter((row) => row.status !== "published")
        .map((row) => row.record_date)
        .sort();

      if (unpublished.length === 0) return;

      setPublishedCount(
        rows.filter((row) => row.status === "published").length
      );
      setUnpublishedDates(unpublished);
      setOpen(true);
    }

    void loadPublicationStatus();
  }, [dateFrom, dateTo, enabled, reportScope]);

  if (!open || unpublishedDates.length === 0) return null;

  const mixedRange = publishedCount > 0;
  const visibleDates = unpublishedDates.slice(0, 12);
  const remainingDates = unpublishedDates.length - visibleDates.length;

  return (
    <div
      className="fixed inset-0 z-[160] flex items-center justify-center bg-slate-950/45 px-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="publication-status-title"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-3xl border border-white/40 bg-white shadow-2xl">
        <div className="bg-gradient-to-r from-amber-500 to-orange-500 px-6 py-5 text-white">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/20">
                {mixedRange ? (
                  <AlertTriangle className="h-6 w-6" />
                ) : (
                  <Clock3 className="h-6 w-6" />
                )}
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.14em] text-amber-100">
                  Report status
                </p>
                <h2 id="publication-status-title" className="text-xl font-extrabold">
                  {mixedRange
                    ? "Some dates are still in process"
                    : "This data is still in process"}
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-xl p-2 text-white/90 transition hover:bg-white/15 hover:text-white"
              aria-label="Close publication notice"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="space-y-4 p-6">
          <p className="text-sm leading-6 text-slate-600">
            {mixedRange
              ? "Published results are shown. Data for the dates below is still being completed by CSR staff and is excluded until an Admin publishes it."
              : "Data for the selected date or range is still being completed by CSR staff. It will appear in reports after an Admin publishes it."}
          </p>

          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-[0.08em] text-slate-500">
              Unpublished data dates
            </p>
            <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto rounded-2xl border border-amber-200 bg-amber-50 p-3">
              {visibleDates.map((date) => (
                <span
                  key={date}
                  className="rounded-full border border-amber-200 bg-white px-3 py-1.5 text-xs font-bold text-amber-800"
                >
                  {formatDataDate(date)}
                </span>
              ))}
              {remainingDates > 0 ? (
                <span className="rounded-full bg-amber-200 px-3 py-1.5 text-xs font-bold text-amber-900">
                  +{remainingDates} more
                </span>
              ) : null}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setOpen(false)}
            className="w-full rounded-2xl bg-slate-950 px-4 py-3 text-sm font-bold text-white transition hover:bg-slate-800"
          >
            Understood
          </button>
        </div>
      </div>
    </div>
  );
}
