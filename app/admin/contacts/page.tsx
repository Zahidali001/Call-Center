"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BadgeCheck, CalendarDays, ChevronDown, Clock3, Filter, PhoneCall, RotateCcw, Search, Users, X } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import CallLogModal from "../../csr/contacts/CallLogModal";
import { ProjectFilterBar } from "../components/ProjectFilterBar";
import { useProjectContext } from "../components/ProjectContext";
import { intersectBaCodes, useProjectScopeBaCodes } from "../components/useProjectScopeBaCodes";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";
import type { BeatAnswerSnapshot } from "@/lib/beat-questionnaire";

type UserRole = "superadmin" | "admin" | "csr" | "viewer";

type ContactRow = {
  id: number;
  customer_name: string | null;
  contact_number: string | null;
  ba_code: string | null;
  record_date: string | null;

  assigned_to: string | null;
  assigned_to_label: string | null;

  latest_call_status: "Called" | "Not Called" | null;
  latest_verification_status: "Verified" | "Not Verified" | null;
  latest_dialing_result: string | null;
  latest_respondent_verified: boolean | null;
  latest_is_smoker: boolean | null;
  latest_current_smoke_brand: string | null;
  latest_ba_intercepted: boolean | null;
  latest_stick_trial: boolean | null;
  latest_previous_brand_used: string | null;
  latest_ba_told_about_brand: boolean | null;
  latest_pack_sale_done: boolean | null;
  latest_lighter_given: boolean | null;
  latest_remarks: string | null;
  latest_call_at: string | null;
  latest_called_by: string | null;

  call_attempts: number;
  lifecycle_state?: string;
  lifecycle_label?: string;
  lifecycle_reason?: string;
  further_csr_action_allowed?: boolean;
  latest_called_by_name?: string | null;

  previous_answered_respondent_verified?: boolean | null;
  previous_answered_is_smoker?: boolean | null;
  previous_answered_current_smoke_brand?: string | null;
  previous_answered_ba_intercepted?: boolean | null;
  previous_answered_stick_trial?: boolean | null;
  previous_answered_previous_brand_used?: string | null;
  previous_answered_ba_told_about_brand?: boolean | null;
  previous_answered_pack_sale_done?: boolean | null;
  previous_answered_lighter_given?: boolean | null;
  previous_answered_remarks?: string | null;
  previous_answered_verification_status?: "Verified" | "Not Verified" | null;
  previous_answered_at?: string | null;
  workflow_locked?: boolean;
  workflow_lock_reason?: string | null;
  has_incomplete_answered?: boolean;
};

type SavePayload = {
  contact_id: number;
  call_status: "Called" | "Not Called";
  verification_status: "Verified" | "Not Verified" | null;
  dialing_result: string | null;
  project_answers: BeatAnswerSnapshot | null;
  respondent_verified: boolean | null;
  is_smoker: boolean | null;
  current_smoke_brand: string | null;
  ba_intercepted: boolean | null;
  stick_trial: boolean | null;
  previous_brand_used: string | null;
  ba_told_about_brand: boolean | null;
  pack_sale_done: boolean | null;
  lighter_given: boolean | null;
  remarks: string | null;
};

type Filters = {
  date: string;
  baCodes: string[];
  assignedTo: string;
  callStatus: string;
  finalStatus: string;
};

const initialFilters: Filters = {
  date: "",
  baCodes: [],
  assignedTo: "",
  callStatus: "",
  finalStatus: "",
};

export default function ContactsPage() {
  const { selection } = useProjectContext();
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [selectedContact, setSelectedContact] = useState<ContactRow | null>(null);
  const [modalReadOnly, setModalReadOnly] = useState(false);
  const [confirmContact, setConfirmContact] = useState<ContactRow | null>(null);
  const PAGE_SIZE = 500;
const [currentPage, setCurrentPage] = useState(1);
const [totalContactsCount, setTotalContactsCount] = useState(0);
  const projectScopeFilter = useProjectScopeBaCodes({ dateFrom: filters.date || null, dateTo: filters.date || null });

  const [userRole, setUserRole] = useState<UserRole>("admin");
  const [csrOptions, setCsrOptions] = useState<{ id: string; label: string }[]>(
    []
  );

  const canEdit = userRole === "superadmin" || userRole === "admin" || userRole === "csr";
  const restoreContactIdRef = useRef<number | null>(null);


useEffect(() => {
  void loadContacts();
}, [
  filters.date,
  filters.callStatus,
  filters.baCodes,
  filters.assignedTo,
  filters.finalStatus,
  currentPage,
  selection.phaseCode, selection.territoryCode, selection.resourceTypeCode, projectScopeFilter.baCodes.join("|")
]);

useEffect(() => {
  setCurrentPage(1);
}, [filters.date, filters.callStatus, filters.baCodes, filters.assignedTo, filters.finalStatus, selection.phaseCode, selection.territoryCode, selection.resourceTypeCode]);


  useEffect(() => {
    if (loading) return;
    if (restoreContactIdRef.current === null) return;

    const contactId = restoreContactIdRef.current;

    window.requestAnimationFrame(() => {
      const row = document.querySelector(
        `[data-contact-row-id="${contactId}"]`
      ) as HTMLElement | null;

      if (row) {
        row.scrollIntoView({
          block: "center",
          behavior: "auto",
        });
      }

      restoreContactIdRef.current = null;
    });
  }, [loading, contacts]);

  async function getAuthHeaders() {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error("Your login session has expired. Please sign in again.");
    return { Authorization: `Bearer ${token}` };
  }

  async function loadContacts() {
    try {
      setError("");
      if (!filters.date) {
        setLoading(false);
        setTotalContactsCount(0);
        setContacts([]);
        return;
      }
      setLoading(true);

      const effectiveBaCodes = intersectBaCodes(filters.baCodes, projectScopeFilter.baCodes, projectScopeFilter.active);
      if (projectScopeFilter.active && effectiveBaCodes.length === 0) {
        setTotalContactsCount(0);
        setContacts([]);
        return;
      }

      const params = new URLSearchParams({
        purpose: "contacts",
        page: String(currentPage),
        pageSize: String(PAGE_SIZE),
        assignmentStatus: "ALL",
      });
      if (filters.date) params.set("date", filters.date);
      if (filters.callStatus) params.set("callStatus", filters.callStatus);
      if (filters.finalStatus) params.set("finalStatus", filters.finalStatus);
      if (filters.assignedTo) params.set("assignedTo", filters.assignedTo);
      if (selection.resourceTypeCode) params.set("resourceType", selection.resourceTypeCode);
      effectiveBaCodes.forEach((code) => params.append("baCode", code));

      const response = await fetchWithTimeout(`/api/admin/contacts-data?${params.toString()}`, {
        cache: "no-store",
        headers: await getAuthHeaders(),
      });
      const data = await response.json();
      if (!response.ok || !data?.success) throw new Error(data?.message || "Failed to load contacts");

      setUserRole((String(data.role || "admin").toLowerCase() as UserRole));
      setCsrOptions((data.csrs ?? []).map((item: any) => ({ id: String(item.id), label: String(item.label || item.id) })));
      setTotalContactsCount(Number(data.total || 0));
      setContacts((data.contacts ?? []).map((item: any) => ({
        ...item,
        id: Number(item.id),
        record_date: normalizeDate(item.record_date) || null,
        assigned_to_label: item.assigned_to_name || null,
        call_attempts: Number(item.call_attempts || 0),
      })));
    } catch (err: any) {
      const message = err?.message || "Failed to load contacts";
      console.error("loadContacts error:", message);
      setError(message);
      setContacts([]);
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveCallLog(payload: SavePayload) {
    try {
      setError("");

      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session?.user) throw new Error("User not authenticated");

      const saveResponse = await fetchWithTimeout("/api/csr/call-update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(payload),
      });

      const saveData = await saveResponse.json();
      if (!saveResponse.ok || !saveData?.success) {
        throw new Error(saveData?.message || "Failed to save call update");
      }

      setSelectedContact(null);
      setModalReadOnly(false);
      await loadContacts();
    } catch (err: any) {
      console.error("handleSaveCallLog error:", err);
      setError(err?.message || "Failed to save call log");
      throw err;
    }
  }

  const baCodeOptions = useMemo(() => {
    return Array.from(
      new Set(contacts.map((item) => item.ba_code?.trim()).filter(Boolean))
    ).sort() as string[];
  }, [contacts]);

  const filteredContacts = useMemo(() => {
    return contacts.filter((contact) => {
      const matchesDate =
        !filters.date ||
        normalizeDate(contact.record_date) === normalizeDate(filters.date);

      const matchesBaCode =
        filters.baCodes.length === 0 ||
        filters.baCodes.includes(contact.ba_code || "");

      const matchesAssignedTo =
        !filters.assignedTo || contact.assigned_to === filters.assignedTo;

      const matchesCallStatus =
        !filters.callStatus || contact.latest_call_status === filters.callStatus;

      const finalStatus = normalizeFinalStatus(contact.latest_verification_status);

      const matchesFinalStatus =
        !filters.finalStatus || finalStatus === filters.finalStatus;

      return (
        matchesDate &&
        matchesBaCode &&
        matchesAssignedTo &&
        matchesCallStatus &&
        matchesFinalStatus
      );
    });
  }, [contacts, filters]);

  function handleOpenModal(contact: ContactRow) {
    if (!canEdit) return;

    restoreContactIdRef.current = contact.id;

    if (contact.workflow_locked || contact.further_csr_action_allowed === false) {
      setModalReadOnly(true);
      setSelectedContact(contact);
      return;
    }

    setModalReadOnly(false);
    if (contact.call_attempts >= 1) {
      setConfirmContact(contact);
      return;
    }

    setSelectedContact(contact);
  }

  function handleConfirmUpdate() {
    if (!confirmContact) return;
    restoreContactIdRef.current = confirmContact.id;
    setModalReadOnly(false);
    setSelectedContact(confirmContact);
    setConfirmContact(null);
  }

  function handleCancelConfirm() {
    setConfirmContact(null);
  }

  function handleCloseModal() {
    setSelectedContact(null);
    setModalReadOnly(false);
  }

  function resetFilters() {
    setFilters(initialFilters);
  }
const totalPages = Math.max(1, Math.ceil(totalContactsCount / PAGE_SIZE));
  return (
    <div className="space-y-5 p-6">
      <LoadingProgressOverlay open={loading} title="Preparing your contacts" detail="We are arranging the contacts for your selected view." />
      <section className="overflow-visible rounded-[28px] border border-blue-100 bg-white shadow-sm">
        <div className="flex flex-col gap-4 border-b border-blue-100 bg-gradient-to-r from-[#f8fbff] via-white to-[#f0f6ff] px-5 py-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-[0.14em] text-blue-600">
              <PhoneCall className="h-4 w-4" /> Contact Workspace
            </div>
            <h1 className="mt-1 text-2xl font-black tracking-tight text-slate-950">Contacts</h1>
            <p className="mt-1 text-sm text-slate-500">Review any contact, see its lifecycle, and use the same guided call workspace available to CSRs.</p>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Total Matching</div>
              <div className="mt-0.5 text-xl font-black text-slate-900">{totalContactsCount}</div>
            </div>
            <div className="rounded-2xl border border-blue-100 bg-blue-50/60 px-4 py-3 shadow-sm">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-blue-500">On Page</div>
              <div className="mt-0.5 text-xl font-black text-blue-700">{filteredContacts.length}</div>
            </div>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <ProjectFilterBar className="mb-4" />
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-600"><Filter className="h-4 w-4 text-blue-600" /> Contact Filters</div>
            <button type="button" onClick={resetFilters} className="inline-flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700">
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">Date</label>
              <div className="relative">
                <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input type="date" value={filters.date} onChange={(e) => setFilters((prev) => ({ ...prev, date: e.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100" />
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">BA Code</label>
              <MultiSelectBA options={baCodeOptions} selected={filters.baCodes} onChange={(next) => setFilters((prev) => ({ ...prev, baCodes: next }))} />
            </div>
            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">CSR</label>
              <select value={filters.assignedTo} onChange={(e) => setFilters((prev) => ({ ...prev, assignedTo: e.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100">
                <option value="">All CSRs</option>{csrOptions.map((csr) => <option key={csr.id} value={csr.id}>{csr.label}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">Call Status</label>
              <select value={filters.callStatus} onChange={(e) => setFilters((prev) => ({ ...prev, callStatus: e.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100">
                <option value="">All</option><option value="Called">Called</option><option value="Not Called">Not Called</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">Final Status</label>
              <select value={filters.finalStatus} onChange={(e) => setFilters((prev) => ({ ...prev, finalStatus: e.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100">
                <option value="">All</option><option value="Verified">Verified</option><option value="Not Verified">Not Verified</option><option value="Pending">Pending</option>
              </select>
            </div>
          </div>
        </div>
      </section>

      {error ? <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 shadow-sm">{error}</div> : null}

      {loading ? (
        <div className="flex min-h-48 items-center justify-center rounded-[28px] border border-slate-200 bg-white shadow-sm"><div className="flex items-center gap-3 text-sm font-semibold text-slate-500"><div className="h-2.5 w-2.5 animate-pulse rounded-full bg-blue-600" /> Loading contacts…</div></div>
      ) : (
        <section className="overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-800"><Users className="h-4 w-4 text-blue-600" /> Contact Queue</div>
            <div className="text-xs font-semibold text-slate-500">Role: <span className="uppercase text-slate-800">{userRole}</span></div>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-sm">
              <thead><tr className="bg-[#f7f9fc] text-[10px] uppercase tracking-[0.08em] text-slate-500">
                <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Date</th><th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">BA Code</th><th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Customer</th><th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Contact</th><th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Assigned To</th><th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Lifecycle</th><th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Dialing Result</th><th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Final Status</th><th className="border-b border-slate-200 px-4 py-3 text-center font-extrabold">Attempts</th><th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Action</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {filteredContacts.length === 0 ? <tr><td colSpan={10} className="px-4 py-14 text-center"><div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400"><Users className="h-5 w-5" /></div><div className="mt-3 text-sm font-bold text-slate-700">No contacts found</div><div className="mt-1 text-xs text-slate-400">Choose a date or adjust the filters.</div></td></tr> : filteredContacts.map((contact) => {
                  const finalStatus = normalizeFinalStatus(contact.latest_verification_status);
                  const hasCallUpdate = !!contact.latest_call_status;
                  const readOnlyContact = !!contact.workflow_locked || contact.further_csr_action_allowed === false;
                  return <tr key={contact.id} data-contact-row-id={contact.id} className="group transition hover:bg-blue-50/45">
                    <td className="px-4 py-3.5 font-medium text-slate-600">{formatDate(contact.record_date)}</td>
                    <td className="px-4 py-3.5"><span className="inline-flex rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-extrabold text-slate-700">{contact.ba_code || "-"}</span></td>
                    <td className="px-4 py-3.5 font-bold text-slate-900">{contact.customer_name || "-"}</td>
                    <td className="px-4 py-3.5 font-semibold text-slate-700">{contact.contact_number || "-"}</td>
                    <td className="px-4 py-3.5 text-slate-600">{contact.assigned_to_label || "-"}</td>
                    <td className="px-4 py-3.5"><div className="flex flex-col gap-1"><span title={contact.lifecycle_reason || undefined} className={`inline-flex w-fit rounded-full px-3 py-1.5 text-xs font-bold ${contact.lifecycle_state === "VERIFIED_CLOSED" ? "bg-emerald-50 text-emerald-700" : contact.lifecycle_state === "NOT_VERIFIED_CLOSED" ? "bg-red-50 text-red-700" : contact.lifecycle_state === "INVALID_CLOSED" ? "bg-slate-100 text-slate-700" : contact.lifecycle_state === "INTEGRITY_INCOMPLETE" ? "bg-amber-50 text-amber-700" : contact.lifecycle_state === "RETRYABLE" ? "bg-blue-50 text-blue-700" : "bg-slate-100 text-slate-600"}`}>{contact.lifecycle_label || (hasCallUpdate ? "Retryable" : "Open")}</span><span className={`text-[10px] font-semibold ${readOnlyContact ? "text-rose-500" : "text-emerald-600"}`}>{readOnlyContact ? "No further call" : "Further call allowed"}</span></div></td>
                    <td className="px-4 py-3.5 text-slate-600">{contact.latest_dialing_result || "-"}</td>
                    <td className="px-4 py-3.5"><span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ${finalStatus === "Verified" ? "bg-emerald-50 text-emerald-700" : finalStatus === "Not Verified" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"}`}>{finalStatus === "Verified" ? <BadgeCheck className="h-3.5 w-3.5" /> : <Clock3 className="h-3.5 w-3.5" />}{finalStatus}</span></td>
                    <td className="px-4 py-3.5 text-center"><span className="inline-flex min-w-8 items-center justify-center rounded-full border border-slate-200 bg-white px-2 py-1 text-xs font-black text-slate-700 shadow-sm">{contact.call_attempts}</span></td>
                    <td className="px-4 py-3.5">{canEdit ? <div className="flex flex-col items-start gap-1"><button type="button" onClick={() => handleOpenModal(contact)} className={`inline-flex h-9 items-center gap-2 rounded-xl px-3.5 text-xs font-extrabold shadow-sm transition ${readOnlyContact ? "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50" : "bg-gradient-to-r from-[#102a67] to-[#1760ef] text-white hover:-translate-y-0.5 hover:shadow-md"}`}>{readOnlyContact ? "View Details" : "Update"}</button>{contact.has_incomplete_answered ? <span className="text-[10px] font-bold text-amber-600">Answered earlier · integrity incomplete · retry allowed</span> : contact.call_attempts > 0 && !readOnlyContact ? <span className="text-[10px] font-bold text-blue-600">{contact.call_attempts < 3 ? `Follow-up ${contact.call_attempts + 1} · minimum 3 attempts` : "Retry remains allowed"}</span> : contact.workflow_lock_reason ? <span className="max-w-[190px] text-[10px] font-semibold leading-4 text-slate-400">{contact.workflow_lock_reason}</span> : null}</div> : <span className="text-xs text-slate-400">View Only</span>}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 px-5 py-4 text-sm">
            <button type="button" disabled={currentPage <= 1 || loading} onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))} className="h-10 rounded-xl border border-slate-200 bg-white px-4 text-xs font-bold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40">Previous</button>
            <div className="font-bold text-slate-600">Page {currentPage} of {totalPages}</div>
            <button type="button" disabled={currentPage >= totalPages || loading} onClick={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))} className="h-10 rounded-xl border border-slate-200 bg-white px-4 text-xs font-bold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40">Next</button>
          </div>
        </section>
      )}

      {confirmContact ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 px-4 backdrop-blur-sm"><div className="w-full max-w-md rounded-[28px] border border-white/60 bg-white p-6 text-center shadow-2xl"><div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-700"><PhoneCall className="h-5 w-5" /></div><h2 className="mt-4 text-xl font-black text-slate-950">Add Another Update?</h2><p className="mt-3 text-sm leading-6 text-slate-600">This contact already has <span className="font-bold text-slate-900">{confirmContact.call_attempts}</span> call attempt{confirmContact.call_attempts > 1 ? "s" : ""}. Do you want to add another update?</p><div className="mt-6 flex justify-center gap-3"><button type="button" onClick={handleCancelConfirm} className="h-11 rounded-xl border border-slate-200 bg-white px-5 text-sm font-bold text-slate-700 transition hover:bg-slate-50">Cancel</button><button type="button" onClick={handleConfirmUpdate} className="h-11 rounded-xl bg-gradient-to-r from-[#102a67] to-[#1760ef] px-6 text-sm font-bold text-white shadow-md transition hover:shadow-lg">Yes, Continue</button></div></div></div> : null}

      <CallLogModal open={!!selectedContact} onClose={handleCloseModal} contact={selectedContact} onSave={handleSaveCallLog} readOnly={modalReadOnly} />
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
        className="flex h-11 w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3 text-left text-sm outline-none transition hover:border-blue-300 focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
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
        <div className="absolute z-20 mt-2 w-full rounded-xl border bg-white p-2 shadow-lg">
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
              <div className="px-3 py-2 text-sm text-gray-500">
                No BA code found
              </div>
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

function normalizeDate(value?: string | null) {
  if (!value) return "";
  return value.slice(0, 10);
}

function formatDate(value?: string | null) {
  if (!value) return "-";

  const onlyDate = value.slice(0, 10);
  const date = new Date(onlyDate);

  if (Number.isNaN(date.getTime())) return onlyDate;

  return date.toLocaleDateString();
}

function normalizeFinalStatus(value?: string | null) {
  if (!value) return "Pending";

  const normalized = value.trim().toLowerCase();

  if (normalized === "verified") return "Verified";
  if (normalized === "not verified") return "Not Verified";

  return value;
}
