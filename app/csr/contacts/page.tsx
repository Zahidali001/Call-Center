"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search, X, CalendarDays, Filter, PhoneCall, RotateCcw, Users, BadgeCheck, Clock3 } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import { normalizeBeatAnswerSnapshot, scoreBeatAnswers } from "@/lib/beat-questionnaire";
import { LoadingProgressOverlay } from "../../admin/components/LoadingProgressOverlay";
import CallLogModal from "./CallLogModal";
import type { BeatAnswerSnapshot } from "@/lib/beat-questionnaire";
import {
  type CSRAccessSettings,
  clampCSRSingleDate,
  getTodayString,
  isCSRDateEditable,
  normalizeCSRAccessSettings,
} from "../_lib/access";

type UserRole = "admin" | "csr" | "viewer";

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
  previous_answered_at?: string | null;
  previous_answered_verification_status?: "Verified" | "Not Verified" | null;

  call_attempts: number;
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
  callStatus: string;
  finalStatus: string;
  dialingResult: string;
};


const initialFilters: Filters = {
  date: getTodayString(),
  baCodes: [],
  callStatus: "",
  finalStatus: "",
  dialingResult: "",
};

export default function ContactsPage() {
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [selectedContact, setSelectedContact] = useState<ContactRow | null>(null);
  const [confirmContact, setConfirmContact] = useState<ContactRow | null>(null);
  const [modalReadOnly, setModalReadOnly] = useState(false);
  const [userRole, setUserRole] = useState<UserRole>("viewer");
  const [accessSettings, setAccessSettings] = useState<CSRAccessSettings | null>(null);
  const todayString = useMemo(() => getTodayString(), []);
  const canEditRole = userRole === "admin" || userRole === "csr";
  const effectiveDateAccess = useMemo(() => {
    if (userRole !== "csr" || !accessSettings) {
      return { value: filters.date || todayString, minAllowed: "", maxAllowed: todayString };
    }
    return clampCSRSingleDate(filters.date, accessSettings, todayString);
  }, [userRole, accessSettings, filters.date, todayString]);
  const restoreContactIdRef = useRef<number | null>(null);

useEffect(() => {
  void loadContacts();
}, [filters.date]);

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

  async function loadContacts() {
    try {
      setLoading(true);
      setError("");

      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();

      if (sessionError) throw sessionError;
      if (!session?.user) {
        setContacts([]);
        setUserRole("viewer");
        setError("User not authenticated");
        return;
      }

      const user = session.user;
      const { data: accessRow, error: accessError } = await supabase
        .from("csr_access_settings")
        .select("csr_id, can_access_past, can_edit_past, past_days_limit")
        .eq("csr_id", user.id)
        .maybeSingle();

      if (accessError) {
        console.warn("CSR access settings unavailable; using today-only fallback.", accessError.message);
      }

      const resolvedAccess = normalizeCSRAccessSettings(accessRow, user.id);
      setAccessSettings(resolvedAccess);
      const todayStr = todayString;

      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("id, role, full_name, email")
        .eq("id", user.id)
        .single();

      if (profileError) throw profileError;

      const role = ((profile?.role || "viewer") as string).toLowerCase() as UserRole;
      setUserRole(role);

      const selectedDate =
        role === "csr"
          ? clampCSRSingleDate(filters.date, resolvedAccess, todayStr).value
          : (filters.date || todayStr);

      if (role === "csr" && selectedDate !== filters.date) {
        setFilters((prev) => ({ ...prev, date: selectedDate }));
      }

      /*
       * FAST PATH
       * One RPC returns the complete CSR queue state for the selected day.
       */
      if (role === "csr") {
        const fastResult = await supabase.rpc("get_csr_contacts_fast", {
          p_record_date: selectedDate,
        });

        if (fastResult.error) throw fastResult.error;

        const fastRows = ((fastResult.data ?? []) as ContactRow[]).map((item) => ({
          ...item,
          id: Number(item.id),
          record_date: normalizeDate(item.record_date) || null,
          call_attempts: Number(item.call_attempts ?? 0),
          // A terminal result is historical context, not an editing lock.
          // Every assigned contact may receive another call attempt.
          workflow_locked: false,
          workflow_lock_reason: null,
          has_incomplete_answered: Boolean(item.has_incomplete_answered),
        }));

        const answeredIds = fastRows
          .filter((item) => String(item.latest_dialing_result ?? "").trim().toLowerCase() === "answered")
          .map((item) => item.id);
        const latestBeatByContact = new Map<number, unknown>();
        for (let start = 0; start < answeredIds.length; start += 200) {
          const batch = answeredIds.slice(start, start + 200);
          for (let from = 0; ; from += 1000) {
            const { data, error } = await supabase
              .from("contact_call_logs")
              .select("contact_id,project_answers")
              .in("contact_id", batch)
              .eq("call_status", "Called")
              .eq("dialing_result", "Answered")
              .not("project_answers", "is", null)
              .order("created_at", { ascending: false })
              .range(from, from + 999);
            if (error) throw error;
            for (const log of data ?? []) {
              const id = Number(log.contact_id);
              if (!latestBeatByContact.has(id)) {
                latestBeatByContact.set(id, log.project_answers);
              }
            }
            if (!data || data.length < 1000) break;
          }
        }

        const scopedRows = fastRows.map((item) => {
          const snapshot = latestBeatByContact.get(item.id);
          const normalized = normalizeBeatAnswerSnapshot(snapshot);
          if (!normalized) return item;
          const score = scoreBeatAnswers(normalized.answers, normalized.status);
          const beatStatus: ContactRow["latest_verification_status"] = score.verified === true
            ? "Verified"
            : score.verified === false
              ? "Not Verified"
              : null;
          return {
            ...item,
            latest_verification_status: beatStatus,
            previous_answered_verification_status: beatStatus,
            has_incomplete_answered: !score.complete,
          };
        });

        setContacts(scopedRows);
        return;
      }

      /* Privileged-role fallback: keep historic behavior available. */
      const viewResult = await supabase
        .from("contacts_with_latest_call_status")
        .select(`
            id,
            customer_name,
            contact_number,
            ba_code,
            record_date,
            assigned_to,
            latest_call_status,
            latest_verification_status,
            latest_dialing_result,
            latest_respondent_verified,
            latest_is_smoker,
            latest_current_smoke_brand,
            latest_ba_intercepted,
            latest_stick_trial,
            latest_previous_brand_used,
            latest_ba_told_about_brand,
            latest_pack_sale_done,
            latest_lighter_given,
            latest_remarks,
            latest_call_at,
            latest_called_by
        `)
        .eq("record_date", selectedDate)
        .order("id", { ascending: false })
        .limit(1000);

      if (viewResult.error) throw viewResult.error;

      const fallbackRows: ContactRow[] = ((viewResult.data ?? []) as any[]).map((item) => ({
        ...item,
        id: Number(item.id),
        assigned_to_label: null,
        record_date: normalizeDate(item.record_date) || null,
        call_attempts: 0,
        workflow_locked: false,
        workflow_lock_reason: null,
        has_incomplete_answered: false,
      }));

      setContacts(fallbackRows);
    } catch (err: any) {
      console.error("loadContacts error:", err);
      setError(err?.message || "Failed to load contacts");
      setContacts([]);
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveCallLog(payload: SavePayload) {
    try {
      setError("");

      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();

      if (sessionError) throw sessionError;
      if (!session?.user) throw new Error("User not authenticated");

      const user = session.user;

      // Preserve the existing assignment ownership guard.
      if (userRole === "csr") {
        const { data: contactCheck, error: contactCheckError } = await supabase
          .from("contacts_master")
          .select("id, assigned_to")
          .eq("id", payload.contact_id)
          .single();

        if (contactCheckError) throw contactCheckError;
        if (contactCheck?.assigned_to !== user.id) {
          throw new Error("You can only update your own assigned contacts");
        }
      }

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

      // Instant UI patch: never reload the entire date after one save.
      const savedAt =
        typeof saveData?.created_at === "string"
          ? saveData.created_at
          : new Date().toISOString();

      const dialing = String(payload.dialing_result || "").trim();
      const beatVerification = payload.project_answers?.verification.verified;
      const verification = payload.project_answers
        ? beatVerification === true
          ? "Verified"
          : beatVerification === false
            ? "Not Verified"
            : null
        : payload.verification_status;
      const answeredIncomplete = payload.project_answers
        ? !payload.project_answers.verification.complete
        : !verification;

      setContacts((current) =>
        current.map((item) => {
          if (item.id !== payload.contact_id) return item;
          const answered = dialing === "Answered";

          return {
            ...item,
            latest_call_status: payload.call_status,
            latest_verification_status: verification,
            latest_dialing_result: payload.dialing_result,
            latest_respondent_verified: payload.respondent_verified,
            latest_is_smoker: payload.is_smoker,
            latest_current_smoke_brand: payload.current_smoke_brand,
            latest_ba_intercepted: payload.ba_intercepted,
            latest_stick_trial: payload.stick_trial,
            latest_previous_brand_used: payload.previous_brand_used,
            latest_ba_told_about_brand: payload.ba_told_about_brand,
            latest_pack_sale_done: payload.pack_sale_done,
            latest_lighter_given: payload.lighter_given,
            latest_remarks: payload.remarks,
            latest_call_at: savedAt,
            latest_called_by: user.id,
            call_attempts: Number(item.call_attempts || 0) + 1,
            workflow_locked: false,
            workflow_lock_reason: null,
            has_incomplete_answered:
              answered && answeredIncomplete
                ? true
                : answered
                  ? false
                  : item.has_incomplete_answered,
            ...(answered
              ? {
                  previous_answered_respondent_verified: payload.respondent_verified,
                  previous_answered_is_smoker: payload.is_smoker,
                  previous_answered_current_smoke_brand: payload.current_smoke_brand,
                  previous_answered_ba_intercepted: payload.ba_intercepted,
                  previous_answered_stick_trial: payload.stick_trial,
                  previous_answered_previous_brand_used: payload.previous_brand_used,
                  previous_answered_ba_told_about_brand: payload.ba_told_about_brand,
                  previous_answered_pack_sale_done: payload.pack_sale_done,
                  previous_answered_lighter_given: payload.lighter_given,
                  previous_answered_remarks: payload.remarks,
                  previous_answered_verification_status: verification,
                  previous_answered_at: savedAt,
                }
              : {}),
          };
        })
      );

      setSelectedContact(null);
      setModalReadOnly(false);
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

  const dialingResultOptions = useMemo(() => {
    return Array.from(
      new Set(
        contacts
          .map((item) => item.latest_dialing_result?.trim())
          .filter(Boolean)
      )
    ).sort() as string[];
  }, [contacts]);

  const filteredContacts = useMemo(() => {
    return contacts.filter((contact) => {
      const contactDate = normalizeDate(contact.record_date);

const matchesDate =
  !filters.date || contactDate === normalizeDate(filters.date);
      const matchesBaCode =
        filters.baCodes.length === 0 ||
        filters.baCodes.includes(contact.ba_code || "");

      const matchesCallStatus =
        !filters.callStatus || contact.latest_call_status === filters.callStatus;

      const finalStatus = normalizeFinalStatus(contact.latest_verification_status);

      const matchesFinalStatus =
        !filters.finalStatus || finalStatus === filters.finalStatus;

      const matchesDialingResult =
        !filters.dialingResult ||
        contact.latest_dialing_result === filters.dialingResult;

      return (
matchesDate &&
        matchesBaCode &&
        matchesCallStatus &&
        matchesFinalStatus &&
        matchesDialingResult
      );
    });
  }, [contacts, filters]);

async function enrichWithPreviousAnswered(contact: ContactRow) {
  const { data, error } = await supabase
    .from("contact_call_logs")
    .select(`
      respondent_verified,
      is_smoker,
      current_smoke_brand,
      ba_intercepted,
      stick_trial,
      previous_brand_used,
      ba_told_about_brand,
      pack_sale_done,
      lighter_given,
      remarks,
      verification_status,
      created_at
    `)
    .eq("contact_id", contact.id)
    .eq("dialing_result", "Answered")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    console.warn("Could not load previous answered values:", error);
    return contact;
  }

  if (!data) return contact;

  return {
    ...contact,
    previous_answered_respondent_verified: data.respondent_verified ?? null,
    previous_answered_is_smoker: data.is_smoker ?? null,
    previous_answered_current_smoke_brand: data.current_smoke_brand ?? null,
    previous_answered_ba_intercepted: data.ba_intercepted ?? null,
    previous_answered_stick_trial: data.stick_trial ?? null,
    previous_answered_previous_brand_used: data.previous_brand_used ?? null,
    previous_answered_ba_told_about_brand: data.ba_told_about_brand ?? null,
    previous_answered_pack_sale_done: data.pack_sale_done ?? null,
    previous_answered_lighter_given: data.lighter_given ?? null,
    previous_answered_remarks: data.remarks ?? null,
    previous_answered_verification_status: data.verification_status ?? null,
    previous_answered_at: data.created_at ?? null,
  };
}

async function handleOpenModal(contact: ContactRow) {
  if (!canEditRole) return;

  restoreContactIdRef.current = contact.id;
  const contactDate = normalizeDate(contact.record_date);
  const dateEditable =
    userRole !== "csr" ||
    (!!accessSettings && !!contactDate && isCSRDateEditable(contactDate, accessSettings, todayString));

  if (!dateEditable) {
    const enriched = await enrichWithPreviousAnswered(contact);
    setModalReadOnly(true);
    setSelectedContact(enriched);
    return;
  }

  setModalReadOnly(false);

  if (contact.call_attempts >= 1) {
    setConfirmContact(contact);
    return;
  }

  setSelectedContact(contact);
}
async function handleConfirmUpdate() {
  if (!confirmContact) return;

  restoreContactIdRef.current = confirmContact.id;
  const enriched = await enrichWithPreviousAnswered(confirmContact);
  setModalReadOnly(false);
  setSelectedContact(enriched);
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

  return (
    <div className="space-y-5">
      <LoadingProgressOverlay open={loading} title="Preparing your contact list" detail="We are loading the contacts assigned to you." />
      <section className="relative z-20 overflow-visible rounded-[28px] border border-blue-100 bg-white shadow-sm">
        <div className="flex flex-col gap-4 border-b border-blue-100 bg-gradient-to-r from-[#f8fbff] via-white to-[#f0f6ff] px-5 py-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-[0.14em] text-blue-600">
              <PhoneCall className="h-4 w-4" /> Calling Queue
            </div>
            <h2 className="mt-1 text-2xl font-black tracking-tight text-slate-950">My Assigned Contacts</h2>
            <p className="mt-1 text-sm text-slate-500">Filter your queue, open a contact and update the latest call outcome.</p>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex">
            <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">In Queue</div>
              <div className="mt-0.5 text-xl font-black text-slate-900">{contacts.length}</div>
            </div>
            <div className="rounded-2xl border border-blue-100 bg-blue-50/60 px-4 py-3 shadow-sm">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-blue-500">Showing</div>
              <div className="mt-0.5 text-xl font-black text-blue-700">{filteredContacts.length}</div>
            </div>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-600">
              <Filter className="h-4 w-4 text-blue-600" /> Queue Filters
              {userRole === "csr" && accessSettings ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-[10px] font-extrabold text-blue-700 ring-1 ring-blue-100">
                  <Clock3 className="h-3 w-3" />
                  {accessSettings.can_access_past ? `${accessSettings.past_days_limit} day history` : "Today only"}
                  {accessSettings.can_access_past && !accessSettings.can_edit_past ? " · view only" : ""}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">Date</label>
              <div className="relative">
                <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="date"
                  value={filters.date}
                  min={userRole === "csr" ? effectiveDateAccess.minAllowed : undefined}
                  max={effectiveDateAccess.maxAllowed}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (userRole === "csr" && accessSettings) {
                      const clamped = clampCSRSingleDate(next, accessSettings, todayString).value;
                      setFilters((prev) => ({ ...prev, date: clamped }));
                    } else {
                      setFilters((prev) => ({ ...prev, date: next }));
                    }
                  }}
                  className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">BA Code</label>
              <MultiSelectBA
                options={baCodeOptions}
                selected={filters.baCodes}
                onChange={(next) => setFilters((prev) => ({ ...prev, baCodes: next }))}
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">Call Status</label>
              <select
                value={filters.callStatus}
                onChange={(e) => setFilters((prev) => ({ ...prev, callStatus: e.target.value }))}
                className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
              >
                <option value="">All</option>
                <option value="Called">Called</option>
                <option value="Not Called">Not Called</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">Final Status</label>
              <select
                value={filters.finalStatus}
                onChange={(e) => setFilters((prev) => ({ ...prev, finalStatus: e.target.value }))}
                className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
              >
                <option value="">All</option>
                <option value="Verified">Verified</option>
                <option value="Not Verified">Not Verified</option>
                <option value="Pending">Pending</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-[0.1em] text-slate-500">Dialing Result</label>
              <select
                value={filters.dialingResult}
                onChange={(e) => setFilters((prev) => ({ ...prev, dialingResult: e.target.value }))}
                className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
              >
                <option value="">All</option>
                {dialingResultOptions.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </div>
          </div>
        </div>
      </section>

      {error ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 shadow-sm">{error}</div>
      ) : null}

      {loading ? (
        <div className="flex min-h-48 items-center justify-center rounded-[28px] border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center gap-3 text-sm font-semibold text-slate-500">
            <div className="h-2.5 w-2.5 animate-pulse rounded-full bg-blue-600" /> Loading your contact queue…
          </div>
        </div>
      ) : (
        <section className="relative z-0 overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
              <Users className="h-4 w-4 text-blue-600" /> Contact Queue
            </div>
            <div className="text-xs font-semibold text-slate-500">Role: <span className="uppercase text-slate-800">{userRole}</span></div>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-sm">
              <thead>
                <tr className="bg-[#f7f9fc] text-[10px] uppercase tracking-[0.08em] text-slate-500">
                  <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Date</th>
                  <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">BA Code</th>
                  <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Customer</th>
                  <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Contact</th>
                  <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Assigned To</th>
                  <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Call Status</th>
                  <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Dialing Result</th>
                  <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Final Status</th>
                  <th className="border-b border-slate-200 px-4 py-3 text-center font-extrabold">Attempts</th>
                  <th className="border-b border-slate-200 px-4 py-3 text-left font-extrabold">Action</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {filteredContacts.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-14 text-center">
                      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400"><Users className="h-5 w-5" /></div>
                      <div className="mt-3 text-sm font-bold text-slate-700">No contacts found</div>
                      <div className="mt-1 text-xs text-slate-400">Try another date or adjust the queue filters.</div>
                    </td>
                  </tr>
                ) : (
                  filteredContacts.map((contact) => {
                    const finalStatus = normalizeFinalStatus(contact.latest_verification_status);
                    const hasCallUpdate = !!contact.latest_call_status;
                    const contactDate = normalizeDate(contact.record_date);
                    const dateEditable =
                      userRole !== "csr" ||
                      (!!accessSettings && !!contactDate && isCSRDateEditable(contactDate, accessSettings, todayString));
                    const canOpen = canEditRole;
                    const readOnlyContact = !dateEditable;
                    return (
                      <tr key={contact.id} data-contact-row-id={contact.id} className="group transition hover:bg-blue-50/45">
                        <td className="px-4 py-3.5 font-medium text-slate-600">{formatDate(contact.record_date)}</td>
                        <td className="px-4 py-3.5"><span className="inline-flex rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-extrabold text-slate-700">{contact.ba_code || "-"}</span></td>
                        <td className="px-4 py-3.5 font-bold text-slate-900">{contact.customer_name || "-"}</td>
                        <td className="px-4 py-3.5 font-semibold text-slate-700">{contact.contact_number || "-"}</td>
                        <td className="px-4 py-3.5 text-slate-600">{contact.assigned_to_label || "-"}</td>
                        <td className="px-4 py-3.5">
                          {canOpen ? (
                            <button type="button" onClick={() => handleOpenModal(contact)} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition ${hasCallUpdate ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
                              <PhoneCall className="h-3.5 w-3.5" /> {!dateEditable ? "Read Only" : contact.latest_call_status || "Not Updated"}
                            </button>
                          ) : (
                            <span className={`inline-flex rounded-full px-3 py-1.5 text-xs font-bold ${hasCallUpdate ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{contact.latest_call_status || "Not Updated"}</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-slate-600">{contact.latest_dialing_result || "-"}</td>
                        <td className="px-4 py-3.5">
                          <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ${finalStatus === "Verified" ? "bg-emerald-50 text-emerald-700" : finalStatus === "Not Verified" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"}`}>
                            {finalStatus === "Verified" ? <BadgeCheck className="h-3.5 w-3.5" /> : <Clock3 className="h-3.5 w-3.5" />}{finalStatus}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-center"><span className="inline-flex min-w-8 items-center justify-center rounded-full border border-slate-200 bg-white px-2 py-1 text-xs font-black text-slate-700 shadow-sm">{contact.call_attempts}</span></td>
                        <td className="px-4 py-3.5">
                          {canOpen ? (
                            <div className="flex flex-col items-start gap-1">
                              <button
                                type="button"
                                onClick={() => handleOpenModal(contact)}
                                className={`inline-flex h-9 items-center gap-2 rounded-xl px-3.5 text-xs font-extrabold shadow-sm transition ${
                                  readOnlyContact
                                    ? "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                                    : "bg-gradient-to-r from-[#102a67] to-[#1760ef] text-white hover:-translate-y-0.5 hover:shadow-md"
                                }`}
                              >
                                {readOnlyContact ? "View Details" : "Update"}
                              </button>
                              {!dateEditable ? (
                                <span className="max-w-[180px] text-[10px] font-semibold leading-4 text-slate-400">Past-date viewing allowed · editing disabled</span>
                              ) : contact.has_incomplete_answered ? (
                                <span className="text-[10px] font-bold text-amber-600">Answered earlier · integrity incomplete · retry allowed</span>
                              ) : contact.call_attempts > 0 && ["Ringing but no Answer","Not responding (power off/out of range)","Call Again","Not Available","Not Interested","Hangup"].includes(contact.latest_dialing_result || "") ? (
                                <span className="text-[10px] font-bold text-blue-600">
                                  {contact.call_attempts < 3 ? `Follow-up ${contact.call_attempts + 1} · minimum 3 attempts` : "Retry remains allowed"}
                                </span>
                              ) : contact.call_attempts > 0 ? (
                                <span className="text-[10px] font-bold text-blue-600">Next attempt available · previous result kept in history</span>
                              ) : null}
                            </div>
                          ) : <span className="text-xs text-slate-400">View Only</span>}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {confirmContact ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 px-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-[28px] border border-white/60 bg-white p-6 text-center shadow-2xl">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-700"><PhoneCall className="h-5 w-5" /></div>
            <h2 className="mt-4 text-xl font-black text-slate-950">Add Another Update?</h2>
            <p className="mt-3 text-sm leading-6 text-slate-600">This contact already has <span className="font-bold text-slate-900">{confirmContact.call_attempts}</span> call attempt{confirmContact.call_attempts > 1 ? "s" : ""}. Do you want to add another update?</p>
            <div className="mt-6 flex justify-center gap-3">
              <button type="button" onClick={handleCancelConfirm} className="h-11 rounded-xl border border-slate-200 bg-white px-5 text-sm font-bold text-slate-700 transition hover:bg-slate-50">Cancel</button>
              <button type="button" onClick={handleConfirmUpdate} className="h-11 rounded-xl bg-gradient-to-r from-[#102a67] to-[#1760ef] px-6 text-sm font-bold text-white shadow-md transition hover:shadow-lg">Yes, Continue</button>
            </div>
          </div>
        </div>
      ) : null}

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
        className="flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm"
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
        <div className="absolute z-50 mt-2 w-full rounded-xl border bg-white p-2 shadow-xl">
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
