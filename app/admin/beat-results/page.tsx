"use client";

import { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx-js-style";
import { AlertCircle, CheckCircle2, Download, RefreshCw, Search } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import {
  BEAT_CURRENT_PRODUCT_OPTIONS,
  BEAT_QUESTIONS,
  type BeatAnswers,
  type BeatCurrentProduct,
  type BeatQuestionId,
  type BeatStatus,
} from "@/lib/beat-questionnaire";
import { getTodayString } from "@/app/csr/_lib/access";

type QuestionCount = { yes: number; no: number; unanswered: number; not_applicable: number; products: Record<BeatCurrentProduct, number> };
type ContactRow = {
  contact_id: number;
  record_date: string;
  ba_code: string | null;
  customer_name: string | null;
  contact_number: string | null;
  status: BeatStatus | null;
  total_attempts: number;
  latest_call_status: string | null;
  latest_dialing_result: string | null;
  latest_attempt_at: string | null;
  latest_attempt_csr: string;
  answered_attempts: number;
  latest_answered_at: string | null;
  latest_answered_csr: string;
  answers: BeatAnswers | null;
  verification: boolean | null;
  verification_status: string;
  complete: boolean | null;
  answer_state: string;
};
type AttemptRow = {
  attempt_id: string;
  contact_id: number;
  record_date: string;
  ba_code: string | null;
  customer_name: string | null;
  contact_number: string | null;
  status: BeatStatus | null;
  attempt_number: number;
  created_at: string;
  csr_name: string;
  call_status: string;
  dialing_result: string;
  remarks: string;
  answers: BeatAnswers | null;
  answered: boolean;
  answer_state: string;
  verification: boolean | null;
  verification_status: string;
  complete: boolean | null;
};
type ReportData = {
  record_date: string;
  total_contacts: number;
  attempted_contacts: number;
  not_called_contacts: number;
  total_call_attempts: number;
  answered_attempts: number;
  other_attempts: number;
  answered_contacts: number;
  trial_contacts: number;
  purchase_contacts: number;
  questionnaire_contacts: number;
  verified: number;
  not_verified: number;
  pending_verification: number;
  not_assessed: number;
  legacy_or_missing_answers: number;
  incomplete_questionnaires: number;
  dialing_counts: Record<string, number>;
  question_counts: Record<BeatQuestionId, QuestionCount>;
  contacts: ContactRow[];
  attempts: AttemptRow[];
};
type ActivityFilter = "all" | BeatStatus | "missing";
const DIALING_RESULTS = [
  "Answered", "Ringing but no Answer", "Invalid Number", "Not responding (power off/out of range)",
  "Call Again", "Not Available", "Not Interested", "Hangup", "No attempt yet",
];
const VERIFICATION_RESULTS = ["Verified", "Not Verified", "Pending", "Not assessed", "Legacy / not mapped", "Not captured"];
const assessmentLabel = (row: { verification_status: string }) => row.verification_status || "Not assessed";
const activityLabel = (status: BeatStatus | null) => status === "Trial" ? "Trial / Interception" : status === "Purchase" ? "Purchase / Sale" : "Status missing";
const shortDateTime = (value: string | null) => value ? new Date(value).toLocaleString() : "—";
const questionAnswer = (row: { status: BeatStatus | null; answers: BeatAnswers | null; answer_state?: string }, questionId: BeatQuestionId) => {
  if (row.status === "Trial" && (questionId === "q4_sale_done" || questionId === "q5_discount_given")) return "N/A (Trial)";
  if (!row.answers) return row.answer_state === "Not asked" ? "Not asked" : row.answer_state === "Legacy / not mapped" ? "Legacy / not mapped" : "Not captured";
  if (questionId === "q2_current_product") return row.answers.q2_current_product ?? "Pending";
  const answer = row.answers[questionId] as boolean | null;
  return answer === true ? "Yes" : answer === false ? "No" : "Pending";
};
const verificationClass = (value: string) => {
  if (value === "Verified") return "bg-emerald-50 text-emerald-700";
  if (value === "Not Verified") return "bg-rose-50 text-rose-700";
  if (value === "Pending") return "bg-amber-50 text-amber-800";
  return "bg-slate-100 text-slate-600";
};
const activityClass = (status: BeatStatus | null) => status === "Trial" ? "bg-indigo-50 text-indigo-700" : status === "Purchase" ? "bg-blue-50 text-blue-700" : "bg-slate-100 text-slate-600";

function downloadWorkbook(report: ReportData) {
  const summaryRows: (string | number)[][] = [
    ["Beat Results — Summary"], ["Record date", report.record_date], ["Scope", "Beat"], [], ["Metric", "Count"],
    ["Contacts in report", report.total_contacts], ["Contacts attempted", report.attempted_contacts], ["Contacts not called", report.not_called_contacts],
    ["Total call attempts", report.total_call_attempts], ["Answered attempts", report.answered_attempts], ["Other saved attempts", report.other_attempts],
    ["Contacts with an answered call", report.answered_contacts], ["Trial / Interception contacts", report.trial_contacts], ["Purchase / Sale contacts", report.purchase_contacts],
    ["Contacts with current questionnaire answers", report.questionnaire_contacts], ["Verified contacts", report.verified], ["Not verified contacts", report.not_verified],
    ["Pending contacts", report.pending_verification], ["Not assessed / legacy contacts", report.not_assessed], ["Legacy or missing answers", report.legacy_or_missing_answers],
    [], ["Dialing result", "Attempts"], ...Object.entries(report.dialing_counts).sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => [name, count]),
    [], ["Question", "Yes", "No", "Unanswered", "Not applicable", "Product breakdown"],
    ...BEAT_QUESTIONS.map((question) => {
      const count = report.question_counts[question.id];
      return [question.label, count.yes, count.no, count.unanswered, count.not_applicable,
        question.id === "q2_current_product" ? BEAT_CURRENT_PRODUCT_OPTIONS.map((option) => `${option}: ${count.products[option]}`).join("; ") : ""] as (string | number)[];
    }),
  ];
  const contactRows: (string | number)[][] = [[
    "Record Date", "Contact ID", "BA Code", "Customer", "Phone", "Activity Type", "Total Attempts", "Latest Call Status",
    "Latest Dialing Result", "Latest Attempt At", "Latest Attempt CSR", "Answered Attempts", "Latest Answered At",
    "Latest Answered CSR", ...BEAT_QUESTIONS.map((question) => question.label), "Questionnaire Status", "Verification Result",
  ]];
  for (const row of report.contacts) contactRows.push([
    row.record_date, row.contact_id, row.ba_code ?? "", row.customer_name ?? "", row.contact_number ?? "", activityLabel(row.status),
    row.total_attempts, row.latest_call_status ?? "—", row.latest_dialing_result ?? "—", row.latest_attempt_at ?? "", row.latest_attempt_csr,
    row.answered_attempts, row.latest_answered_at ?? "", row.latest_answered_csr,
    ...BEAT_QUESTIONS.map((question) => questionAnswer(row, question.id)), row.answer_state, assessmentLabel(row),
  ]);
  const attemptRows: (string | number)[][] = [[
    "Record Date", "Contact ID", "BA Code", "Customer", "Phone", "Activity Type", "Attempt Number", "Attempt Date/Time",
    "CSR", "Call Status", "Dialing Result", "Remarks", ...BEAT_QUESTIONS.map((question) => question.label), "Questionnaire Status", "Questionnaire Complete", "Verification Result",
  ]];
  for (const row of report.attempts) attemptRows.push([
    row.record_date, row.contact_id, row.ba_code ?? "", row.customer_name ?? "", row.contact_number ?? "", activityLabel(row.status),
    row.attempt_number, row.created_at, row.csr_name, row.call_status, row.dialing_result, row.remarks,
    ...BEAT_QUESTIONS.map((question) => questionAnswer(row, question.id)), row.answer_state,
    row.complete === null ? "Not assessed" : row.complete ? "Complete" : "Incomplete", assessmentLabel(row),
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(summaryRows), "Summary");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(contactRows), "Contact Summary");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(attemptRows), "Call Attempts");
  XLSX.writeFile(workbook, `Beat_Results_${report.record_date}.xlsx`);
}

export default function BeatResultsPage() {
  const [recordDate, setRecordDate] = useState(getTodayString);
  const [report, setReport] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("all");
  const [dialingFilter, setDialingFilter] = useState("all");
  const [verificationFilter, setVerificationFilter] = useState("all");
  const [exportState, setExportState] = useState<"idle" | "preparing" | "started" | "error">("idle");
  const [exportError, setExportError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function loadReport() {
      setLoading(true); setError(""); setNotice("");
      try {
        const { data: { session }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!session?.access_token) throw new Error("Your login session has expired. Please sign in again.");
        const response = await fetchWithTimeout(
          `/api/admin/beat-results?record_date=${encodeURIComponent(recordDate)}`,
          { cache: "no-store", headers: { Authorization: `Bearer ${session.access_token}` }, signal: controller.signal }
        );
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.message || "Unable to load Beat results.");
        if (controller.signal.aborted) return;
        if (payload?.available === false) { setReport(null); setNotice(payload.message || "Beat results are not published for this date yet."); }
        else setReport(payload as ReportData);
      } catch (loadError) {
        if (!controller.signal.aborted) { setReport(null); setError(loadError instanceof Error ? loadError.message : "Unable to load Beat results."); }
      } finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void loadReport();
    return () => controller.abort();
  }, [recordDate]);

  const contacts = report?.contacts ?? [];
  const attempts = report?.attempts ?? [];
  const availableDialingResults = Array.from(new Set([...DIALING_RESULTS, ...Object.keys(report?.dialing_counts ?? {})]));
  const filteredContacts = useMemo(() => contacts.filter((row) => {
    const haystack = `${row.ba_code ?? ""} ${row.contact_id} ${row.customer_name ?? ""} ${row.contact_number ?? ""}`.toLowerCase();
    return (!search || haystack.includes(search.toLowerCase())) &&
      (activityFilter === "all" || (activityFilter === "missing" ? row.status === null : row.status === activityFilter)) &&
      (dialingFilter === "all" || row.latest_dialing_result === dialingFilter) &&
      (verificationFilter === "all" || row.verification_status === verificationFilter);
  }), [contacts, search, activityFilter, dialingFilter, verificationFilter]);
  const filteredAttempts = useMemo(() => attempts.filter((row) => {
    const haystack = `${row.ba_code ?? ""} ${row.contact_id} ${row.customer_name ?? ""} ${row.contact_number ?? ""} ${row.csr_name}`.toLowerCase();
    return (!search || haystack.includes(search.toLowerCase())) &&
      (activityFilter === "all" || (activityFilter === "missing" ? row.status === null : row.status === activityFilter)) &&
      (dialingFilter === "all" || row.dialing_result === dialingFilter) &&
      (verificationFilter === "all" || row.verification_status === verificationFilter);
  }), [attempts, search, activityFilter, dialingFilter, verificationFilter]);

  const summary = report ? [
    { label: "Contacts in report", value: report.total_contacts, sub: "All published Beat contacts", tone: "text-slate-950" },
    { label: "Contacts attempted", value: report.attempted_contacts, sub: `${report.not_called_contacts} not called`, tone: "text-indigo-700" },
    { label: "Call attempts", value: report.total_call_attempts, sub: `${report.answered_attempts} answered · ${report.other_attempts} other results`, tone: "text-blue-700" },
    { label: "Verified contacts", value: report.verified, sub: "Latest current questionnaire", tone: "text-emerald-700" },
    { label: "Not verified", value: report.not_verified, sub: "Any No or Q2 = NA", tone: "text-rose-700" },
    { label: "Verification pending", value: report.pending_verification, sub: "Answered but incomplete", tone: "text-amber-700" },
    { label: "Not assessed", value: report.not_assessed, sub: "No current answer form", tone: "text-slate-700" },
    { label: "Trial / Purchase", value: `${report.trial_contacts} / ${report.purchase_contacts}`, sub: "Interception / Sale", tone: "text-cyan-800" },
  ] : [];
  const clearFilters = () => { setSearch(""); setActivityFilter("all"); setDialingFilter("all"); setVerificationFilter("all"); };
  const exportReport = async () => {
    if (!report || exportState === "preparing") return;
    setExportError("");
    setExportState("preparing");
    // Let React paint the progress message before the workbook is built.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    try {
      downloadWorkbook(report);
      setExportState("started");
      window.setTimeout(() => setExportState((current) => current === "started" ? "idle" : current), 3500);
    } catch (downloadError) {
      setExportError(downloadError instanceof Error ? downloadError.message : "The report could not be created.");
      setExportState("error");
    }
  };

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-[1700px]">
        <header className="overflow-hidden rounded-3xl bg-gradient-to-br from-[#122b57] via-[#14535e] to-[#24927c] p-6 text-white shadow-lg sm:p-8">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-[11px] font-black uppercase tracking-[0.2em] text-emerald-100">Phase X · RWP</p>
              <h1 className="mt-2 text-3xl font-black tracking-tight sm:text-4xl">Beat Results</h1>
              <p className="mt-2 max-w-3xl text-sm font-medium leading-6 text-emerald-50">All published contacts, all saved call attempts, Trial/Purchase answers, and the latest integrity result.</p>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1 text-[10px] font-extrabold uppercase tracking-[0.12em] text-emerald-100">Record date
                <input type="date" value={recordDate} onChange={(event) => setRecordDate(event.target.value)} className="h-11 rounded-xl border border-white/20 bg-white px-3 text-sm font-bold text-slate-800 outline-none focus:ring-4 focus:ring-white/20" />
              </label>
              <button type="button" disabled={loading || exportState === "preparing" || !report} onClick={() => void exportReport()} className="inline-flex h-11 items-center gap-2 rounded-xl bg-white px-4 text-sm font-extrabold text-emerald-900 shadow-sm transition hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50">
                {exportState === "preparing" ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                {exportState === "preparing" ? "Preparing download…" : "Export full Excel report"}
              </button>
            </div>
          </div>
        </header>

        {loading || exportState !== "idle" ? <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#061b36]/50 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-live="polite" aria-labelledby="beat-progress-title" aria-describedby="beat-progress-description" className="w-full max-w-md overflow-hidden rounded-3xl border border-white/70 bg-white shadow-2xl ring-1 ring-slate-900/10">
            <div className="bg-gradient-to-r from-[#122b57] via-[#14535e] to-[#24927c] px-6 py-5 text-white">
              <div className="flex items-center gap-3">
                <div className="rounded-2xl bg-white/15 p-3 text-white shadow-inner">
                  {loading || exportState === "preparing" ? <RefreshCw className="h-6 w-6 animate-spin" /> : exportState === "error" ? <AlertCircle className="h-6 w-6" /> : <CheckCircle2 className="h-6 w-6" />}
                </div>
                <div>
                  <p className="text-[10px] font-black uppercase tracking-[0.2em] text-emerald-100">Call Center · Beat</p>
                  <h2 id="beat-progress-title" className="mt-1 text-lg font-black">{loading ? "Loading Beat Results" : exportState === "preparing" ? "Preparing report download" : exportState === "error" ? "Export failed" : "Download started"}</h2>
                </div>
              </div>
            </div>
            <div className="p-6">
              <p id="beat-progress-description" className="text-sm leading-6 text-slate-600">{loading
                ? `Loading contacts, dialing outcomes, and questionnaire answers for ${recordDate}.`
                : exportState === "preparing"
                  ? `Building the three-sheet report for ${report?.total_contacts.toLocaleString() ?? 0} contacts and ${report?.total_call_attempts.toLocaleString() ?? 0} call attempts.`
                  : exportState === "error"
                    ? exportError
                    : "The report is ready. Check your browser downloads for the Excel file."}</p>
              {loading || exportState === "preparing" ? <div className="mt-5 rounded-xl bg-slate-50 p-4">
                <div className="mb-2 flex items-center justify-between gap-3 text-[11px] font-extrabold uppercase tracking-wide text-slate-500">
                  <span>{loading ? `Record date · ${recordDate}` : "Generating workbook"}</span><span className="text-emerald-700">In progress</span>
                </div>
                <progress aria-label={loading ? "Loading Beat Results" : "Preparing report download"} className="h-2 w-full accent-emerald-600" />
              </div> : null}
              {exportState === "started" ? <div className="mt-5 rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">Download started. Check your browser’s downloads.</div> : null}
              {exportState === "error" ? <button type="button" onClick={() => setExportState("idle")} className="mt-5 rounded-xl bg-[#173b69] px-4 py-2.5 text-sm font-extrabold text-white transition hover:bg-[#122b57]">Dismiss</button> : null}
            </div>
          </div>
        </div> : null}
        {error ? <div className="mt-5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-bold text-rose-800">{error}</div> : null}
        {notice ? <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-900">{notice}</div> : null}

        <section className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {summary.map((item) => <div key={item.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-[10px] font-extrabold uppercase tracking-[0.12em] text-slate-400">{item.label}</div>
            <div className={`mt-2 text-3xl font-black tabular-nums ${item.tone}`}>{loading ? "…" : item.value.toLocaleString()}</div>
            <div className="mt-1 text-[10px] font-medium text-slate-500">{item.sub}</div>
          </div>)}
        </section>

        <div className="mt-4 rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
          Attempt totals count every saved call. Contact verification uses that contact’s latest answered current-form questionnaire. Non-answered calls are “Not assessed,” not “Pending.”
        </div>

        <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div><h2 className="font-black text-slate-900">Question totals</h2><p className="mt-1 text-xs font-medium text-slate-500">Uses the latest current-form answers per contact. Trial Q4–Q5 are not applicable; Q2 = NA fails verification.</p></div>
            {loading ? <RefreshCw className="h-4 w-4 animate-spin text-emerald-700" /> : null}
          </div>
          <div className="overflow-x-auto"><table className="w-full min-w-[820px] text-left text-sm">
            <thead className="bg-slate-50 text-[10px] font-black uppercase tracking-[0.1em] text-slate-500"><tr><th className="px-5 py-3">Question</th><th className="px-4 py-3 text-right">Yes</th><th className="px-4 py-3 text-right">No</th><th className="px-4 py-3">Q2 products / unanswered</th><th className="px-5 py-3 text-right">Not applicable</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{BEAT_QUESTIONS.map((question) => { const count = report?.question_counts[question.id]; const products = question.id === "q2_current_product" && count ? [...BEAT_CURRENT_PRODUCT_OPTIONS.map((option) => `${option}: ${count.products[option]}`), `Unanswered: ${count.unanswered}`].join(" · ") : "—"; return <tr key={question.id}>
              <td className="px-5 py-3 font-bold text-slate-800">{question.label}</td><td className="px-4 py-3 text-right font-extrabold text-emerald-700">{question.id === "q2_current_product" ? "—" : loading ? "—" : count?.yes ?? 0}</td><td className="px-4 py-3 text-right font-extrabold text-rose-700">{question.id === "q2_current_product" ? "—" : loading ? "—" : count?.no ?? 0}</td><td className="px-4 py-3 text-xs font-semibold text-slate-600">{question.id === "q2_current_product" ? products : loading ? "—" : `Unanswered: ${count?.unanswered ?? 0}`}</td><td className="px-5 py-3 text-right font-extrabold text-slate-500">{loading ? "—" : count?.not_applicable ?? 0}</td>
            </tr>; })}</tbody>
          </table></div>
        </section>

        <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
          <div className="flex flex-wrap items-center gap-2"><div className="mr-1 flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.12em] text-slate-400"><Search className="h-4 w-4" /> Filters</div>
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search BA, contact, name, phone" className="h-10 min-w-[220px] flex-1 rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-emerald-500" />
            <select value={activityFilter} onChange={(event) => setActivityFilter(event.target.value as ActivityFilter)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm"><option value="all">All activity types</option><option value="Trial">Trial / Interception</option><option value="Purchase">Purchase / Sale</option><option value="missing">Missing status</option></select>
            <select value={dialingFilter} onChange={(event) => setDialingFilter(event.target.value)} className="h-10 max-w-[260px] rounded-lg border border-slate-200 bg-white px-3 text-sm"><option value="all">All dialing results</option>{availableDialingResults.map((result) => <option key={result}>{result}</option>)}</select>
            <select value={verificationFilter} onChange={(event) => setVerificationFilter(event.target.value)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm"><option value="all">All verification</option>{VERIFICATION_RESULTS.map((result) => <option key={result}>{result}</option>)}</select>
            <button type="button" onClick={clearFilters} className="h-10 rounded-lg px-3 text-sm font-extrabold text-blue-700 hover:bg-blue-50">Clear</button>
          </div>
        </section>

        <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-5 py-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-black text-slate-900">Contact Summary <span className="ml-1 text-slate-400">{loading ? "" : filteredContacts.length.toLocaleString()}</span></h2><p className="mt-1 text-xs font-medium text-slate-500">One row per published Beat contact, including contacts with no saved attempts. Latest call result is separate from latest answered verification.</p></div><span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-extrabold text-slate-600">All contacts · {report?.total_contacts.toLocaleString() ?? "—"}</span></div></div>
          <div className="max-h-[58vh] overflow-auto"><table className="w-full min-w-[2300px] text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-100 text-[9px] font-black uppercase tracking-[0.08em] text-slate-500"><tr><th className="px-3 py-3">Record date</th><th className="px-3 py-3">BA / Contact</th><th className="px-3 py-3">Activity</th><th className="px-3 py-3">Attempts</th><th className="px-3 py-3">Latest call status</th><th className="px-3 py-3">Latest dialing result</th>{BEAT_QUESTIONS.map((question) => <th key={question.id} className="max-w-40 px-3 py-3">{question.label}</th>)}<th className="px-3 py-3">Verification</th><th className="px-3 py-3">Form status</th><th className="px-3 py-3">Latest attempt · CSR</th><th className="px-3 py-3">Latest answer · CSR</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{filteredContacts.map((row) => <tr key={row.contact_id} className="hover:bg-emerald-50/40">
              <td className="px-3 py-3">{row.record_date}</td><td className="px-3 py-3"><div className="font-black text-slate-800">{row.ba_code || "—"}</div><div className="mt-0.5 text-slate-500">{row.customer_name || `Contact ${row.contact_id}`}</div><div className="text-[10px] text-slate-400">{row.contact_number || `ID ${row.contact_id}`}</div></td>
              <td className="px-3 py-3"><span className={`rounded-full px-2 py-1 font-extrabold ${activityClass(row.status)}`}>{activityLabel(row.status)}</span></td><td className="px-3 py-3 font-bold">{row.total_attempts}</td><td className="px-3 py-3">{row.latest_call_status}</td><td className="px-3 py-3 font-bold">{row.latest_dialing_result}</td>
              {BEAT_QUESTIONS.map((question) => <td key={question.id} className="max-w-40 px-3 py-3 text-[10px] font-semibold">{questionAnswer(row, question.id)}</td>)}
              <td className="px-3 py-3"><span className={`rounded-full px-2 py-1 font-extrabold ${verificationClass(assessmentLabel(row))}`}>{assessmentLabel(row)}</span></td><td className="px-3 py-3">{row.answer_state}</td><td className="px-3 py-3"><div>{shortDateTime(row.latest_attempt_at)}</div><div className="text-[10px] text-slate-400">{row.latest_attempt_csr}</div></td><td className="px-3 py-3"><div>{shortDateTime(row.latest_answered_at)}</div><div className="text-[10px] text-slate-400">{row.latest_answered_csr}</div></td>
            </tr>)}{!loading && filteredContacts.length === 0 ? <tr><td colSpan={15} className="px-5 py-10 text-center font-semibold text-slate-500">No contacts match these filters.</td></tr> : null}</tbody>
          </table></div><div className="border-t border-slate-100 px-4 py-2 text-[10px] text-slate-500">Scroll horizontally to see all columns. “Not assessed” is used when no current questionnaire answer is available.</div>
        </section>

        <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-5 py-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-black text-slate-900">Call Attempts <span className="ml-1 text-slate-400">{loading ? "" : filteredAttempts.length.toLocaleString()}</span></h2><p className="mt-1 text-xs font-medium text-slate-500">One row per saved call attempt; repeat contact IDs are expected. Non-answered attempts remain visible.</p></div><span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-extrabold text-slate-600">All saved attempts · {report?.total_call_attempts.toLocaleString() ?? "—"}</span></div></div>
          <div className="max-h-[65vh] overflow-auto"><table className="w-full min-w-[2100px] text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-100 text-[9px] font-black uppercase tracking-[0.08em] text-slate-500"><tr><th className="px-3 py-3">Attempt date/time</th><th className="px-3 py-3">BA / Contact</th><th className="px-3 py-3">Activity</th><th className="px-3 py-3">Attempt #</th><th className="px-3 py-3">CSR</th><th className="px-3 py-3">Call status</th><th className="px-3 py-3">Dialing result</th><th className="px-3 py-3">Remarks</th>{BEAT_QUESTIONS.map((question) => <th key={question.id} className="max-w-32 px-3 py-3">{question.label}</th>)}<th className="px-3 py-3">Form status</th><th className="px-3 py-3">Verification</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{filteredAttempts.map((row) => <tr key={row.attempt_id} className="hover:bg-emerald-50/40">
              <td className="px-3 py-3">{shortDateTime(row.created_at)}</td><td className="px-3 py-3"><div className="font-black text-slate-800">{row.ba_code || "—"}</div><div className="text-slate-500">{row.customer_name || `Contact ${row.contact_id}`}</div><div className="text-[10px] text-slate-400">{row.contact_number || `ID ${row.contact_id}`}</div></td><td className="px-3 py-3"><span className={`rounded-full px-2 py-1 font-extrabold ${activityClass(row.status)}`}>{activityLabel(row.status)}</span></td><td className="px-3 py-3">{row.attempt_number}</td><td className="px-3 py-3">{row.csr_name}</td><td className="px-3 py-3">{row.call_status}</td><td className="px-3 py-3 font-bold">{row.dialing_result}</td><td className="max-w-48 truncate px-3 py-3" title={row.remarks}>{row.remarks || "—"}</td>
              {BEAT_QUESTIONS.map((question) => <td key={question.id} className={`px-3 py-3 font-semibold ${questionAnswer(row, question.id) === "No" || questionAnswer(row, question.id) === "NA" ? "text-rose-700" : "text-slate-700"}`}>{questionAnswer(row, question.id)}</td>)}<td className="px-3 py-3">{row.answer_state}</td><td className="px-3 py-3"><span className={`rounded-full px-2 py-1 font-extrabold ${verificationClass(assessmentLabel(row))}`}>{assessmentLabel(row)}</span></td>
            </tr>)}{!loading && filteredAttempts.length === 0 ? <tr><td colSpan={15} className="px-5 py-10 text-center font-semibold text-slate-500">No saved call attempts match these filters.</td></tr> : null}</tbody>
          </table></div><div className="border-t border-slate-100 px-4 py-2 text-[10px] text-slate-500">Dialing outcomes use the saved call log result. Question answers appear only for answered calls with a current Beat questionnaire; earlier versions are labeled Legacy / not mapped.</div>
        </section>
      </div>
    </main>
  );
}
