"use client";

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import {
  BEAT_CURRENT_PRODUCT_OPTIONS,
  createBeatAnswerSnapshot,
  emptyBeatAnswers,
  getBeatQuestions,
  normalizeBeatAnswerSnapshot,
  normalizeBeatStatus,
  scoreBeatAnswers,
  type BeatAnswerSnapshot,
  type BeatAnswers,
  type BeatCurrentProduct,
  type BeatStatus,
} from "@/lib/beat-questionnaire";
import {
  BadgeCheck,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  MessageSquareText,
  PhoneCall,
  Save,
  ShieldCheck,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";

type ContactLike = {
  id: number;
  customer_name?: string | null;
  contact_number?: string | null;
  ba_code?: string | null;
  record_date?: string | null;
  call_attempts?: number;
  latest_call_status?: string | null;
  latest_verification_status?: string | null;
  latest_dialing_result?: string | null;
  latest_respondent_verified?: boolean | null;
  latest_is_smoker?: boolean | null;
  latest_current_smoke_brand?: string | null;
  latest_ba_intercepted?: boolean | null;
  latest_stick_trial?: boolean | null;
  latest_previous_brand_used?: string | null;
  latest_ba_told_about_brand?: boolean | null;
  latest_pack_sale_done?: boolean | null;
  latest_lighter_given?: boolean | null;
  latest_remarks?: string | null;
  latest_call_at?: string | null;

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

type Props = {
  open: boolean;
  onClose: () => void;
  contact: ContactLike | null;
  onSave: (payload: SavePayload) => Promise<void> | void;
  readOnly?: boolean;
};

type ConnectCallSession = {
  id: string;
  phone_session_id?: string | null;
  contact_id?: number | null;
  phone_number?: string | null;
  status?: string | null;
  dialed_at?: string | null;
  ringing_at?: string | null;
  connected_at?: string | null;
  ended_at?: string | null;
  duration_seconds?: number | null;
  end_reason?: string | null;
  error_message?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

type ConnectPhoneSession = {
  id: string;
  device_name?: string | null;
  connected_at?: string | null;
  last_seen_at?: string | null;
  has_fcm_token?: boolean;
};

type ConnectStatus = {
  loading: boolean;
  phoneConnected: boolean;
  phoneSession: ConnectPhoneSession | null;
  callSession: ConnectCallSession | null;
  callHistory: ConnectCallSession[];
  activeCall: boolean;
};

const ACTIVE_CONNECT_STATUSES = ["REQUESTED", "DIALING", "RINGING", "CONNECTED"];

const DIALING_RESULTS = [
  "Answered",
  "Ringing but no Answer",
  "Invalid Number",
  "Not responding (power off/out of range)",
  "Call Again",
  "Not Available",
  "Not Interested",
  "Hangup",
] as const;

const BRAND_OPTIONS = [
  "Capstan by Pall Mall",
  "Gold Flake",
  "Morven Gold",
  "Morven Classic",
  "Red & White",
  "Red & White Special",
  "Pine (ITB)",
  "Pine",
  "Crafted by Marlbro",
  "Diplomat",
  "Milano",
  "Melburn",
] as const;

type BrandChoice = "" | (typeof BRAND_OPTIONS)[number] | "Other";

function splitBrandValue(value?: string | null): { choice: BrandChoice; other: string } {
  const normalized = (value ?? "").trim();
  if (!normalized) return { choice: "", other: "" };
  const known = BRAND_OPTIONS.find((brand) => brand.toLowerCase() === normalized.toLowerCase());
  if (known) return { choice: known, other: "" };
  return { choice: "Other", other: normalized };
}

type BrandChoiceFieldProps = {
  label: string;
  choice: BrandChoice;
  otherValue: string;
  onChoiceChange: (value: BrandChoice) => void;
  onOtherChange: (value: string) => void;
  disabled?: boolean;
};

function BrandChoiceField({
  label,
  choice,
  otherValue,
  onChoiceChange,
  onOtherChange,
  disabled = false,
}: BrandChoiceFieldProps) {
  const options: BrandChoice[] = [...BRAND_OPTIONS, "Other"];

  return (
    <div>
      <label className="mb-2 block text-[11px] font-extrabold uppercase tracking-[0.09em] text-slate-500">{label}</label>
      <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1 sm:grid-cols-3">
        {options.map((brand) => {
          const active = choice === brand;
          return (
            <button
              key={brand}
              type="button"
              disabled={disabled}
              onClick={() => onChoiceChange(brand)}
              className={`min-h-10 rounded-lg px-2 py-2 text-[11px] font-extrabold leading-tight transition ${
                active
                  ? "bg-white text-blue-700 shadow-sm ring-1 ring-blue-100"
                  : "text-slate-500 hover:bg-white/70 hover:text-slate-700"
              } ${disabled ? "cursor-default opacity-80" : ""}`}
            >
              {brand}
            </button>
          );
        })}
      </div>
      {choice === "Other" ? (
        <input
          value={otherValue}
          disabled={disabled}
          onChange={(event) => onOtherChange(event.target.value)}
          placeholder="Enter other brand"
          className="mt-2 h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
        />
      ) : null}
    </div>
  );
}

type BoolChoiceProps = {
  label: string;
  value: boolean | null;
  onChange: (value: boolean | null) => void;
  helper?: string;
  disabled?: boolean;
};

function BoolChoice({ label, value, onChange, helper, disabled = false }: BoolChoiceProps) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label className="text-[11px] font-extrabold uppercase tracking-[0.09em] text-slate-500">
          {label}
        </label>
        {helper ? <span className="text-[10px] font-medium text-slate-400">{helper}</span> : null}
      </div>
      <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1">
        {[
          { label: "Yes", choice: true },
          { label: "No", choice: false },
          { label: "N/A", choice: null },
        ].map((item) => {
          const active = value === item.choice;
          return (
            <button
              key={item.label}
              type="button"
              disabled={disabled}
              onClick={() => onChange(item.choice)}
              className={`h-9 rounded-lg text-xs font-extrabold transition ${
                active
                  ? "bg-white text-blue-700 shadow-sm ring-1 ring-blue-100"
                  : "text-slate-500 hover:bg-white/70 hover:text-slate-700"
              } ${disabled ? "cursor-default opacity-80" : ""}`}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function BeatYesNoChoice({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: boolean | null;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="mb-1.5 block text-[11px] font-extrabold uppercase tracking-[0.09em] text-slate-500">
        {label}
      </label>
      <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
        {[
          { label: "Yes", choice: true },
          { label: "No", choice: false },
        ].map((item) => {
          const active = value === item.choice;
          return (
            <button
              key={item.label}
              type="button"
              disabled={disabled}
              onClick={() => onChange(item.choice)}
              className={`h-10 rounded-lg text-xs font-extrabold transition ${
                active
                  ? "bg-white text-blue-700 shadow-sm ring-1 ring-blue-100"
                  : "text-slate-500 hover:bg-white/70 hover:text-slate-700"
              } ${disabled ? "cursor-default opacity-80" : ""}`}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function BeatProductChoice({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: BeatCurrentProduct | null;
  onChange: (value: BeatCurrentProduct) => void;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="mb-1.5 block text-[11px] font-extrabold uppercase tracking-[0.09em] text-slate-500">{label}</label>
      <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1 sm:grid-cols-3">
        {BEAT_CURRENT_PRODUCT_OPTIONS.map((option) => {
          const active = value === option;
          return (
            <button
              key={option}
              type="button"
              disabled={disabled}
              onClick={() => onChange(option)}
              className={`min-h-10 rounded-lg px-2 py-2 text-xs font-extrabold transition ${
                active ? "bg-white text-blue-700 shadow-sm ring-1 ring-blue-100" : "text-slate-500 hover:bg-white/70 hover:text-slate-700"
              } ${disabled ? "cursor-default opacity-80" : ""}`}
            >
              {option}
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-[10px] font-medium text-slate-400">NA makes the contact Not Verified.</p>
    </div>
  );
}

function formatCallDuration(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function prettyDate(value?: string | null) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function prettyCallHistoryDate(value?: string | null) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function CallLogModal({ open, onClose, contact, onSave, readOnly = false }: Props) {
  const [callStatus, setCallStatus] = useState<"Called" | "Not Called">("Called");
  const [dialingResult, setDialingResult] = useState("");
  const [workflowKey, setWorkflowKey] = useState<"standard" | "beat" | null>(null);
  const [beatStatus, setBeatStatus] = useState<BeatStatus | null>(null);
  const [workflowLoading, setWorkflowLoading] = useState(false);
  const [workflowError, setWorkflowError] = useState("");
  const [previousBeatAnswers, setPreviousBeatAnswers] = useState<BeatAnswerSnapshot | null>(null);
  const [previousBeatAt, setPreviousBeatAt] = useState<string | null>(null);
  const [beatAnswers, setBeatAnswers] = useState<BeatAnswers>(emptyBeatAnswers());
  const [respondentVerified, setRespondentVerified] = useState<boolean | null>(null);
  const [isSmoker, setIsSmoker] = useState<boolean | null>(null);
  const [currentSmokeBrandChoice, setCurrentSmokeBrandChoice] = useState<BrandChoice>("");
  const [currentSmokeBrandOther, setCurrentSmokeBrandOther] = useState("");
  const [baIntercepted, setBaIntercepted] = useState<boolean | null>(null);
  const [stickTrial, setStickTrial] = useState<boolean | null>(null);
  const [previousBrandChoice, setPreviousBrandChoice] = useState<BrandChoice>("");
  const [previousBrandOther, setPreviousBrandOther] = useState("");
  const [baToldAboutBrand, setBaToldAboutBrand] = useState<boolean | null>(null);
  const [packSaleDone, setPackSaleDone] = useState<boolean | null>(null);
  const [lighterGiven, setLighterGiven] = useState<boolean | null>(null);
  const [remarks, setRemarks] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [attemptedQuestions, setAttemptedQuestions] = useState<Record<string, boolean>>({});
  const [connectStatus, setConnectStatus] = useState<ConnectStatus>({
    loading: false,
    phoneConnected: false,
    phoneSession: null,
    callSession: null,
    callHistory: [],
    activeCall: false,
  });
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectMessage, setConnectMessage] = useState("");
  const [callElapsedSeconds, setCallElapsedSeconds] = useState(0);

  const isAnswered = dialingResult === "Answered";
  const beatScore = useMemo(
    () => beatStatus ? scoreBeatAnswers(beatAnswers, beatStatus) : { verified: null, allRequiredYes: null, complete: false },
    [beatAnswers, beatStatus]
  );
  const currentSmokeBrand = currentSmokeBrandChoice === "Other" ? currentSmokeBrandOther.trim() : currentSmokeBrandChoice;
  const previousBrandUsed = previousBrandChoice === "Other" ? previousBrandOther.trim() : previousBrandChoice;

  const verificationStatus = useMemo<"Verified" | "Not Verified" | null>(() => {
    if (!isAnswered) return null;

    const allQuestionKeys = [
      "respondentVerified",
      "isSmoker",
      "baIntercepted",
      "stickTrial",
      "baToldAboutBrand",
      "packSaleDone",
      "lighterGiven",
    ] as const;
    const allQuestionsAttempted = allQuestionKeys.every((key) => attemptedQuestions[key]);
    if (!allQuestionsAttempted) return null;

    if (respondentVerified === true && isSmoker === true && baIntercepted === true && packSaleDone === true) {
      return "Verified";
    }

    return "Not Verified";
  }, [isAnswered, attemptedQuestions, respondentVerified, isSmoker, baIntercepted, packSaleDone]);

  useEffect(() => {
    if (!open) return;
    setCallStatus("Called");
    setDialingResult(readOnly ? (contact?.previous_answered_at ? "Answered" : contact?.latest_dialing_result || "") : "");
    setWorkflowKey(null);
    setBeatStatus(null);
    setWorkflowError("");
    setPreviousBeatAnswers(null);
    setPreviousBeatAt(null);
    setBeatAnswers(emptyBeatAnswers());
    setRespondentVerified(readOnly ? (contact?.previous_answered_respondent_verified ?? contact?.latest_respondent_verified ?? null) : null);
    setIsSmoker(readOnly ? (contact?.previous_answered_is_smoker ?? contact?.latest_is_smoker ?? null) : null);
    const initialCurrentBrand = splitBrandValue(readOnly ? (contact?.previous_answered_current_smoke_brand ?? contact?.latest_current_smoke_brand ?? "") : "");
    setCurrentSmokeBrandChoice(initialCurrentBrand.choice);
    setCurrentSmokeBrandOther(initialCurrentBrand.other);
    setBaIntercepted(readOnly ? (contact?.previous_answered_ba_intercepted ?? contact?.latest_ba_intercepted ?? null) : null);
    setStickTrial(readOnly ? (contact?.previous_answered_stick_trial ?? contact?.latest_stick_trial ?? null) : null);
    const initialPreviousBrand = splitBrandValue(readOnly ? (contact?.previous_answered_previous_brand_used ?? contact?.latest_previous_brand_used ?? "") : "");
    setPreviousBrandChoice(initialPreviousBrand.choice);
    setPreviousBrandOther(initialPreviousBrand.other);
    setBaToldAboutBrand(readOnly ? (contact?.previous_answered_ba_told_about_brand ?? contact?.latest_ba_told_about_brand ?? null) : null);
    setPackSaleDone(readOnly ? (contact?.previous_answered_pack_sale_done ?? contact?.latest_pack_sale_done ?? null) : null);
    setLighterGiven(readOnly ? (contact?.previous_answered_lighter_given ?? contact?.latest_lighter_given ?? null) : null);
    setRemarks(readOnly ? (contact?.previous_answered_remarks ?? contact?.latest_remarks ?? "") : "");
    setSaving(false);
    setError("");
    setAttemptedQuestions(readOnly && contact?.previous_answered_at ? {
      respondentVerified: true, isSmoker: true, baIntercepted: true, stickTrial: true,
      baToldAboutBrand: true, packSaleDone: true, lighterGiven: true,
    } : {});
  }, [open, contact?.id, readOnly]);

  useEffect(() => {
    if (!open || !contact?.id) return;

    let active = true;
    const contactId = contact.id;
    setWorkflowKey(null);
    setWorkflowLoading(true);
    setWorkflowError("");

    async function loadContactWorkflow() {
      try {
        const token = await getAccessToken();
        const response = await fetchWithTimeout(
          `/api/csr/contact-workflow?contact_id=${contactId}`,
          { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }
        );
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Unable to load questionnaire.");
        if (!active) return;

        if (payload.workflow !== "beat" && payload.workflow !== "standard") {
          throw new Error("The contact workflow could not be identified.");
        }

        const resolvedBeatStatus = payload.workflow === "beat"
          ? normalizeBeatStatus(payload.beatStatus)
          : null;
        if (payload.workflow === "beat" && !resolvedBeatStatus) {
          throw new Error("Beat Status is missing or invalid for this contact. Set Status to Trial or Purchase in the upload data.");
        }
        const normalized = payload.workflow === "beat"
          ? normalizeBeatAnswerSnapshot(payload.previousBeatAnswers, resolvedBeatStatus)
          : null;
        setWorkflowKey(payload.workflow);
        setBeatStatus(resolvedBeatStatus);
        setPreviousBeatAnswers(payload.workflow === "beat" ? normalized : null);
        setPreviousBeatAt(payload.previousAnsweredAt ?? null);
      } catch (workflowError) {
        if (!active) return;
        setWorkflowError(
          workflowError instanceof Error
            ? workflowError.message
            : "Unable to load questionnaire."
        );
      } finally {
        if (active) setWorkflowLoading(false);
      }
    }

    void loadContactWorkflow();
    return () => {
      active = false;
    };
  }, [open, contact?.id]);

  useEffect(() => {
    if (!open || !contact) return;
    if (!isAnswered) {
      setBeatAnswers(emptyBeatAnswers());
      return;
    }
    if (workflowKey === "beat") {
      setBeatAnswers(previousBeatAnswers?.answers ?? emptyBeatAnswers());
    }
  }, [open, contact?.id, isAnswered, workflowKey, previousBeatAnswers]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, saving, onClose]);

  useEffect(() => {
    if (!open || !contact) return;

    if (!isAnswered) {
      setRespondentVerified(null);
      setIsSmoker(null);
      setCurrentSmokeBrandChoice("");
      setCurrentSmokeBrandOther("");
      setBaIntercepted(null);
      setStickTrial(null);
      setPreviousBrandChoice("");
      setPreviousBrandOther("");
      setBaToldAboutBrand(null);
      setPackSaleDone(null);
      setLighterGiven(null);
      setAttemptedQuestions({});
      return;
    }

    const hasPreviousAnswered = Boolean(contact.previous_answered_at);
    if (!hasPreviousAnswered) return;

    setRespondentVerified(contact.previous_answered_respondent_verified ?? null);
    setIsSmoker(contact.previous_answered_is_smoker ?? null);
    const previousCurrentBrand = splitBrandValue(contact.previous_answered_current_smoke_brand);
    setCurrentSmokeBrandChoice(previousCurrentBrand.choice);
    setCurrentSmokeBrandOther(previousCurrentBrand.other);
    setBaIntercepted(contact.previous_answered_ba_intercepted ?? null);
    setStickTrial(contact.previous_answered_stick_trial ?? null);
    const previousPreviousBrand = splitBrandValue(contact.previous_answered_previous_brand_used);
    setPreviousBrandChoice(previousPreviousBrand.choice);
    setPreviousBrandOther(previousPreviousBrand.other);
    setBaToldAboutBrand(contact.previous_answered_ba_told_about_brand ?? null);
    setPackSaleDone(contact.previous_answered_pack_sale_done ?? null);
    setLighterGiven(contact.previous_answered_lighter_given ?? null);
    setRemarks(contact.previous_answered_remarks ?? "");

    const previousWasComplete = Boolean(contact.previous_answered_verification_status);
    if (previousWasComplete || readOnly) {
      setAttemptedQuestions({
        respondentVerified: true,
        isSmoker: true,
        baIntercepted: true,
        stickTrial: true,
        baToldAboutBrand: true,
        packSaleDone: true,
        lighterGiven: true,
      });
    } else {
      const inferred: Record<string, boolean> = {};
      if (contact.previous_answered_respondent_verified !== null && contact.previous_answered_respondent_verified !== undefined) inferred.respondentVerified = true;
      if (contact.previous_answered_is_smoker !== null && contact.previous_answered_is_smoker !== undefined) inferred.isSmoker = true;
      if (contact.previous_answered_ba_intercepted !== null && contact.previous_answered_ba_intercepted !== undefined) inferred.baIntercepted = true;
      if (contact.previous_answered_stick_trial !== null && contact.previous_answered_stick_trial !== undefined) inferred.stickTrial = true;
      if (contact.previous_answered_ba_told_about_brand !== null && contact.previous_answered_ba_told_about_brand !== undefined) inferred.baToldAboutBrand = true;
      if (contact.previous_answered_pack_sale_done !== null && contact.previous_answered_pack_sale_done !== undefined) inferred.packSaleDone = true;
      if (contact.previous_answered_lighter_given !== null && contact.previous_answered_lighter_given !== undefined) inferred.lighterGiven = true;
      setAttemptedQuestions(inferred);
    }
  }, [isAnswered, open, contact, readOnly]);

  async function getAccessToken() {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    if (!data.session?.access_token) throw new Error("User not authenticated.");
    return data.session.access_token;
  }

  async function refreshConnectStatus(showLoading = false) {
    if (!contact?.id) return;

    try {
      if (showLoading) {
        setConnectStatus((prev) => ({ ...prev, loading: true }));
      }

      const token = await getAccessToken();
      const response = await fetchWithTimeout(`/api/csr/connect-call?contact_id=${contact.id}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json();

      if (!response.ok || !data?.success) {
        throw new Error(data?.message || "Unable to read Connect phone status.");
      }

      setConnectStatus({
        loading: false,
        phoneConnected: Boolean(data.phone_connected),
        phoneSession: data.phone_session ?? null,
        callSession: data.call_session ?? null,
        callHistory: Array.isArray(data.call_history) ? data.call_history : [],
        activeCall: Boolean(data.active_call),
      });
    } catch (statusError) {
      if (showLoading) {
        setConnectMessage(statusError instanceof Error ? statusError.message : "Unable to read Connect status.");
      }
      setConnectStatus((prev) => ({ ...prev, loading: false }));
    }
  }

  async function sendConnectCommand(action: "DIAL" | "END_CALL") {
    if (!contact?.id || connectBusy) return;

    try {
      setConnectBusy(true);
      setConnectMessage(action === "DIAL" ? "Sending call to Connect phone…" : "Sending end-call command…");

      const token = await getAccessToken();
      const response = await fetchWithTimeout("/api/csr/connect-call", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action,
          contact_id: contact.id,
        }),
      });

      const data = await response.json();
      if (!response.ok || !data?.success) {
        throw new Error(data?.message || "Connect command failed.");
      }

      setConnectMessage(
        action === "DIAL"
          ? `Call sent to ${data.device_name || "Connect phone"}.`
          : "End-call command sent."
      );

      window.setTimeout(() => void refreshConnectStatus(false), 500);
      window.setTimeout(() => void refreshConnectStatus(false), 1500);
    } catch (commandError) {
      setConnectMessage(commandError instanceof Error ? commandError.message : "Connect command failed.");
    } finally {
      setConnectBusy(false);
    }
  }

  useEffect(() => {
    if (!open || !contact?.id) return;

    setConnectMessage("");
    void refreshConnectStatus(true);

    const timer = window.setInterval(() => {
      void refreshConnectStatus(false);
    }, 2000);

    return () => window.clearInterval(timer);
  }, [open, contact?.id]);

  useEffect(() => {
    if (!open) return;

    const session = connectStatus.callSession;
    const status = String(session?.status ?? "").toUpperCase();
    const startValue = session?.connected_at || session?.dialed_at || session?.created_at || null;

    if (!startValue || !ACTIVE_CONNECT_STATUSES.includes(status)) {
      setCallElapsedSeconds(Number(session?.duration_seconds ?? 0));
      return;
    }

    const startMs = new Date(startValue).getTime();
    if (!Number.isFinite(startMs)) return;

    const update = () => {
      setCallElapsedSeconds(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    };

    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [open, connectStatus.callSession?.id, connectStatus.callSession?.status, connectStatus.callSession?.connected_at, connectStatus.callSession?.dialed_at]);

  const completion = useMemo(() => {
    if (!dialingResult) return 25;
    if (!isAnswered) return remarks.trim() ? 100 : 75;
    if (workflowKey === "beat") {
      const questions = beatStatus ? getBeatQuestions(beatStatus) : [];
      const attemptedCount = questions.filter((question) => beatAnswers[question.id] !== null).length;
      return questions.length ? Math.min(45 + Math.round((attemptedCount / questions.length) * 55), 100) : 45;
    }
    const sequenceKeys = [
      "respondentVerified",
      "isSmoker",
      "baIntercepted",
      "stickTrial",
      "baToldAboutBrand",
      "packSaleDone",
      "lighterGiven",
    ];
    const attemptedCount = sequenceKeys.filter((key) => attemptedQuestions[key]).length;
    return Math.min(45 + Math.round((attemptedCount / sequenceKeys.length) * 55), 100);
  }, [dialingResult, isAnswered, remarks, attemptedQuestions, workflowKey, beatAnswers, beatStatus]);

  function markAttempted(key: string, setter: (value: boolean | null) => void, value: boolean | null) {
    setter(value);
    setAttemptedQuestions((prev) => ({ ...prev, [key]: true }));
    setError("");
  }

  if (!open || !contact) return null;

  async function handleSubmit() {
    if (readOnly) {
      onClose();
      return;
    }

    if (!dialingResult) {
      setError("Select a dialing result before saving this update.");
      return;
    }
    if (isAnswered && workflowKey === null) {
      setError(workflowError || "Wait for the correct questionnaire to load before saving.");
      return;
    }

    try {
      setSaving(true);
      if (!contact) return;
      setError("");
      await onSave({
        contact_id: contact.id,
        call_status: callStatus,
        verification_status: isAnswered && workflowKey !== "beat" ? verificationStatus : null,
        dialing_result: dialingResult || null,
        project_answers:
          isAnswered && workflowKey === "beat"
            ? createBeatAnswerSnapshot(beatStatus!, beatAnswers)
            : null,
        respondent_verified: isAnswered && workflowKey !== "beat" ? respondentVerified : null,
        is_smoker: isAnswered && workflowKey !== "beat" ? isSmoker : null,
        current_smoke_brand:
          isAnswered && workflowKey !== "beat" && currentSmokeBrand.trim()
            ? currentSmokeBrand.trim()
            : null,
        ba_intercepted: isAnswered && workflowKey !== "beat" ? baIntercepted : null,
        stick_trial: isAnswered && workflowKey !== "beat" ? stickTrial : null,
        previous_brand_used:
          isAnswered && workflowKey !== "beat" && previousBrandUsed.trim()
            ? previousBrandUsed.trim()
            : null,
        ba_told_about_brand: isAnswered && workflowKey !== "beat" ? baToldAboutBrand : null,
        pack_sale_done: isAnswered && workflowKey !== "beat" ? packSaleDone : null,
        lighter_given: isAnswered && workflowKey !== "beat" ? lighterGiven : null,
        remarks: remarks.trim() || null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save this call update.");
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 p-2 backdrop-blur-[2px] sm:p-5">
      <button
        type="button"
        aria-label="Close update window"
        className="absolute inset-0 cursor-default"
        onClick={() => !saving && onClose()}
      />

      <div className="relative flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-[26px] border border-white/30 bg-white shadow-2xl shadow-slate-950/30">
        <div className="relative overflow-hidden bg-gradient-to-r from-[#07183b] via-[#0d2b67] to-[#1760ef] px-5 py-4 text-white sm:px-6">
          <div className="pointer-events-none absolute -right-14 -top-20 h-48 w-48 rounded-full bg-white/10 blur-2xl" />
          <div className="relative flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.16em] text-blue-200">
                <Sparkles className="h-3.5 w-3.5" /> Call Workspace
              </div>
              <h2 className="mt-1 truncate text-xl font-black tracking-tight sm:text-2xl">{readOnly ? "Contact Details" : "Update Contact"}</h2>
              <p className="mt-1 text-xs font-medium text-blue-100 sm:text-sm">
                {readOnly ? "This date is available for viewing, but your CSR access settings do not allow editing it." : "Capture the latest call outcome clearly and move to the next contact."}
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-white/20 bg-white/10 text-white transition hover:bg-white/20 disabled:opacity-50"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="relative mt-4 flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
              <div className="h-full rounded-full bg-white transition-all duration-300" style={{ width: `${completion}%` }} />
            </div>
            <span className="text-[10px] font-extrabold uppercase tracking-[0.12em] text-blue-100">{completion}% ready</span>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 lg:grid-cols-[280px_minmax(0,1fr)]">
          <aside className="border-b border-slate-200 bg-slate-50/90 p-4 lg:border-b-0 lg:border-r lg:p-5">
            <div className="rounded-2xl border border-blue-100 bg-white p-4 shadow-sm">
              <div className="flex items-center gap-3">
                <div className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-blue-50 text-blue-700">
                  <UserRound className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-sm font-black text-slate-950">{contact.customer_name || "Consumer"}</div>
                  <div className="truncate text-xs font-semibold text-slate-500">{contact.contact_number || "No number"}</div>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-xl bg-slate-50 p-2.5">
                  <div className="text-[9px] font-extrabold uppercase tracking-[0.1em] text-slate-400">BA Code</div>
                  <div className="mt-1 truncate font-bold text-slate-700">{contact.ba_code || "—"}</div>
                </div>
                <div className="rounded-xl bg-slate-50 p-2.5">
                  <div className="text-[9px] font-extrabold uppercase tracking-[0.1em] text-slate-400">Attempts</div>
                  <div className="mt-1 font-bold text-slate-700">{contact.call_attempts ?? 0}</div>
                </div>
              </div>
            </div>

            <div className="mt-3 rounded-2xl border border-slate-200 bg-white p-4">
              <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.12em] text-slate-500">
                <Clock3 className="h-3.5 w-3.5" /> Previous update
              </div>
              <div className="mt-3 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">Result</span>
                  <span className="max-w-[145px] truncate font-bold text-slate-700">{contact.latest_dialing_result || "No update"}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">Final status</span>
                  <span className="font-bold text-slate-700">
                    {workflowKey === "beat"
                      ? previousBeatAnswers?.verification.verified === true
                        ? "Beat verified"
                        : previousBeatAnswers?.verification.verified === false
                          ? "Not verified"
                          : "Pending"
                      : contact.latest_verification_status || "Pending"}
                  </span>
                </div>
                <div className="border-t border-slate-100 pt-2 text-[10px] font-medium leading-4 text-slate-400">
                  {contact.latest_call_at ? prettyDate(contact.latest_call_at) : "This will be the first saved call update."}
                </div>
              </div>
            </div>

            <div className="mt-3 hidden rounded-2xl border border-emerald-100 bg-emerald-50/70 p-4 lg:block">
              <div className="flex gap-2.5">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <p className="text-[11px] font-semibold leading-5 text-emerald-800">
                  Every save creates a new call-log entry. Previous work stays preserved in history.
                </p>
              </div>
            </div>

            <div className="mt-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.12em] text-slate-500">
                  <PhoneCall className="h-3.5 w-3.5" /> Previous calls
                </div>
                <span className="text-[9px] font-extrabold text-slate-400">LAST 10</span>
              </div>

              {connectStatus.callHistory.length > 0 ? (
                <div className="mt-3 max-h-56 space-y-2 overflow-y-auto pr-1">
                  {connectStatus.callHistory.map((item) => {
                    const duration = Number(item.duration_seconds ?? 0);
                    const historyDate = item.ended_at || item.connected_at || item.dialed_at || item.created_at;
                    const status = String(item.status || "ENDED").toUpperCase();

                    return (
                      <div
                        key={item.id}
                        className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[10px] font-extrabold text-slate-700">
                            {prettyCallHistoryDate(historyDate)}
                          </span>
                          <span className="shrink-0 rounded-lg bg-white px-2 py-1 font-mono text-[10px] font-black text-blue-700 shadow-sm">
                            {formatCallDuration(duration)}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2 text-[9px] font-semibold">
                          <span className={status === "ENDED" ? "text-emerald-600" : "text-red-500"}>
                            {status === "ENDED" ? "Completed" : "Failed"}
                          </span>
                          <span className="max-w-[135px] truncate text-slate-400">
                            {item.end_reason || (duration > 0 ? "Call ended" : "No connected duration")}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="mt-3 rounded-xl bg-slate-50 px-3 py-4 text-center text-[10px] font-semibold leading-4 text-slate-400">
                  No Connect call history for this contact yet.
                </div>
              )}
            </div>
          </aside>

          <div className="min-h-0 overflow-y-auto bg-white p-4 sm:p-5 lg:p-6">
            {!readOnly ? (
              <section className="mb-6 rounded-2xl border border-blue-100 bg-gradient-to-r from-blue-50/80 via-white to-slate-50 p-4 shadow-sm">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <div className={`h-2.5 w-2.5 rounded-full ${connectStatus.phoneConnected ? "bg-emerald-500" : "bg-slate-300"}`} />
                      <div className="text-xs font-black uppercase tracking-[0.1em] text-slate-700">Connect Phone</div>
                    </div>
                    <div className="mt-1 text-sm font-extrabold text-slate-950">
                      {connectStatus.loading
                        ? "Checking phone…"
                        : connectStatus.phoneConnected
                        ? connectStatus.phoneSession?.device_name || "Phone connected"
                        : "No Connect phone connected"}
                    </div>
                    <div className="mt-1 text-[11px] font-semibold text-slate-500">
                      {connectStatus.activeCall
                        ? `${String(connectStatus.callSession?.status || "CALLING").replaceAll("_", " ")} · ${formatCallDuration(callElapsedSeconds)}`
                        : connectStatus.phoneConnected
                        ? "Ready for locked-screen calling"
                        : "Open the Connect Android app and connect this CSR account first."}
                    </div>
                    {connectMessage ? (
                      <div className="mt-2 text-[11px] font-bold text-blue-700">{connectMessage}</div>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 gap-2">
                    {connectStatus.activeCall ? (
                      <button
                        type="button"
                        disabled={connectBusy}
                        onClick={() => void sendConnectCommand("END_CALL")}
                        className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-red-600 px-5 text-sm font-extrabold text-white shadow-sm transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <X className="h-4 w-4" />
                        {connectBusy ? "ENDING…" : "END CALL"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={connectBusy || connectStatus.loading || !connectStatus.phoneConnected || !contact.contact_number}
                        onClick={() => void sendConnectCommand("DIAL")}
                        className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#102a67] to-[#1760ef] px-5 text-sm font-extrabold text-white shadow-md shadow-blue-900/15 transition hover:-translate-y-0.5 disabled:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <PhoneCall className="h-4 w-4" />
                        {connectBusy ? "CALLING…" : "CALL CUSTOMER"}
                      </button>
                    )}
                  </div>
                </div>
              </section>
            ) : null}

            <section>
              <div className="flex items-center gap-2">
                <div className="grid h-7 w-7 place-items-center rounded-lg bg-blue-50 text-blue-700">
                  <PhoneCall className="h-3.5 w-3.5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900">1. Call outcome</h3>
                  <p className="text-[11px] font-medium text-slate-400">Choose the result of this attempt.</p>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {DIALING_RESULTS.map((result) => {
                  const active = dialingResult === result;
                  return (
                    <button
                      key={result}
                      type="button"
                      disabled={readOnly}
                      onClick={() => {
                        if (readOnly) return;
                        setDialingResult(result);
                        setCallStatus("Called");
                        setError("");
                      }}
                      className={`min-h-[58px] rounded-xl border px-3 py-2 text-left text-xs font-extrabold leading-4 transition ${
                        active
                          ? "border-blue-500 bg-blue-50 text-blue-800 shadow-sm ring-2 ring-blue-100"
                          : "border-slate-200 bg-white text-slate-600 hover:border-blue-200 hover:bg-blue-50/50"
                      }`}
                    >
                      <span className="flex items-start justify-between gap-2">
                        <span>{result}</span>
                        {active ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {isAnswered ? (
              workflowKey === null ? (
                <section className="mt-6 rounded-2xl border border-blue-100 bg-blue-50/70 p-4">
                  <div className="text-sm font-black text-blue-900">
                    {workflowLoading ? "Loading questionnaire…" : "Questionnaire unavailable"}
                  </div>
                  <p className="mt-1 text-xs font-medium text-blue-700">
                    {workflowError || "The app is checking this contact’s project scope before showing the questions."}
                  </p>
                </section>
              ) : (
              <section className="mt-6 border-t border-slate-100 pt-5">
                <div className="flex items-center gap-2">
                  <div className="grid h-7 w-7 place-items-center rounded-lg bg-emerald-50 text-emerald-700">
                    <BadgeCheck className="h-3.5 w-3.5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-slate-900">
                      {workflowKey === "beat" ? `2. Beat ${beatStatus ?? "activity"} questionnaire` : "2. Integrity check"}
                    </h3>
                    <p className="text-[11px] font-medium text-slate-400">
                      {workflowKey === "beat"
                        ? previousBeatAt && previousBeatAnswers
                          ? `Previous ${beatStatus} answers loaded from ${prettyDate(previousBeatAt)}. Review and update if needed.`
                          : previousBeatAt
                            ? `Previous answers used the older Beat form. Complete the new ${beatStatus} questions for this call.`
                            : `Answered call — complete the ${beatStatus} questions.`
                        : contact.previous_answered_at
                          ? `Previous answered values loaded from ${prettyDate(contact.previous_answered_at)}. Review and change only what is different.`
                          : "Answered call — capture the verification details."}
                    </p>
                  </div>
                </div>

                <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-[10px] font-extrabold uppercase tracking-[0.11em] text-slate-500">
                        {workflowKey === "beat" ? "Beat verified contact" : "Final verification result"}
                      </div>
                      <p className="mt-1 text-[11px] font-medium text-slate-400">
                        {workflowKey === "beat"
                          ? "Verified requires Yes for every Yes/No question and a Q2 product other than NA. Any No or Q2=NA is Not Verified."
                          : "Calculated automatically from the integrity answers. CSR cannot select it manually."}
                      </p>
                    </div>
                    <div className={`inline-flex min-w-[116px] items-center justify-center rounded-xl px-4 py-2 text-xs font-black ${
                      (workflowKey === "beat" ? beatScore.verified === true : verificationStatus === "Verified")
                        ? "bg-emerald-100 text-emerald-800"
                        : (workflowKey === "beat" ? beatScore.verified === false : verificationStatus === "Not Verified")
                        ? "bg-red-100 text-red-800"
                        : "bg-amber-100 text-amber-800"
                    }`}>
                      {workflowKey === "beat"
                        ? beatScore.verified === true
                          ? "Verified"
                          : beatScore.verified === false
                            ? "Not Verified"
                            : "Pending"
                        : verificationStatus || "Pending"}
                    </div>
                  </div>
                  {workflowKey === "beat" ? (
                    <div className="mt-3 border-t border-slate-200 pt-3 text-[11px] font-semibold text-slate-500">
                      All applicable requirements met: {beatScore.allRequiredYes === null ? "Pending answers" : beatScore.allRequiredYes ? "Yes" : "No"}
                    </div>
                  ) : null}
                </div>

                <div className="mt-4 space-y-4">
                  {workflowKey === "beat" && beatStatus ? (
                    getBeatQuestions(beatStatus).map((question) => question.answerType === "current_product" ? (
                      <BeatProductChoice
                        key={question.id}
                        label={question.label}
                        value={beatAnswers.q2_current_product}
                        disabled={readOnly}
                        onChange={(value) => setBeatAnswers((current) => ({ ...current, q2_current_product: value }))}
                      />
                    ) : (
                      <BeatYesNoChoice
                        key={question.id}
                        label={question.label}
                        value={beatAnswers[question.id] as boolean | null}
                        disabled={readOnly}
                        onChange={(value) => setBeatAnswers((current) => ({ ...current, [question.id]: value }))}
                      />
                    ))
                  ) : (
                    <>
                  <BoolChoice
                    label="1. Respondent Verified"
                    value={respondentVerified}
                    onChange={(value) => markAttempted("respondentVerified", setRespondentVerified, value)}
                    disabled={readOnly}
                  />

                  {attemptedQuestions.respondentVerified ? (
                    <BoolChoice
                      label="2. Smoker"
                      value={isSmoker}
                      onChange={(value) => markAttempted("isSmoker", setIsSmoker, value)}
                      disabled={readOnly}
                    />
                  ) : null}

                  {attemptedQuestions.isSmoker ? (
                    <BoolChoice
                      label="3. BA Intercepted"
                      value={baIntercepted}
                      onChange={(value) => markAttempted("baIntercepted", setBaIntercepted, value)}
                      disabled={readOnly}
                    />
                  ) : null}

                  {attemptedQuestions.baIntercepted ? (
                    <BoolChoice
                      label="4. Stick Trial"
                      value={stickTrial}
                      onChange={(value) => markAttempted("stickTrial", setStickTrial, value)}
                      disabled={readOnly}
                    />
                  ) : null}

                  {attemptedQuestions.stickTrial ? (
                    <BoolChoice
                      label="5. BA Told About Brand"
                      value={baToldAboutBrand}
                      onChange={(value) => markAttempted("baToldAboutBrand", setBaToldAboutBrand, value)}
                      disabled={readOnly}
                    />
                  ) : null}

                  {attemptedQuestions.baToldAboutBrand ? (
                    <BoolChoice
                      label="6. Pack Sale Done"
                      value={packSaleDone}
                      onChange={(value) => markAttempted("packSaleDone", setPackSaleDone, value)}
                      disabled={readOnly}
                    />
                  ) : null}

                  {attemptedQuestions.packSaleDone ? (
                    <BoolChoice
                      label="7. Lighter Given"
                      value={lighterGiven}
                      onChange={(value) => markAttempted("lighterGiven", setLighterGiven, value)}
                      disabled={readOnly}
                    />
                  ) : null}
                    </>
                  )}
                </div>

                {workflowKey !== "beat" && attemptedQuestions.isSmoker ? (
                  <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
                    <BrandChoiceField
                      label="Current Smoke Brand"
                      choice={currentSmokeBrandChoice}
                      otherValue={currentSmokeBrandOther}
                      disabled={readOnly}
                      onChoiceChange={(value) => {
                        setCurrentSmokeBrandChoice(value);
                        if (value !== "Other") setCurrentSmokeBrandOther("");
                      }}
                      onOtherChange={setCurrentSmokeBrandOther}
                    />
                    {attemptedQuestions.stickTrial ? (
                      <BrandChoiceField
                        label="Previous Brand Used"
                        choice={previousBrandChoice}
                        otherValue={previousBrandOther}
                        disabled={readOnly}
                        onChoiceChange={(value) => {
                          setPreviousBrandChoice(value);
                          if (value !== "Other") setPreviousBrandOther("");
                        }}
                        onOtherChange={setPreviousBrandOther}
                      />
                    ) : null}
                  </div>
                ) : null}
              </section>
              )
            ) : dialingResult ? (
              <section className="mt-6 rounded-2xl border border-amber-100 bg-amber-50/70 p-4">
                <div className="flex items-start gap-3">
                  <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div>
                    <div className="text-xs font-black text-amber-900">No questionnaire required</div>
                    <p className="mt-1 text-[11px] font-medium leading-5 text-amber-700">
                      This attempt was not answered. Save the dialing outcome and add a useful note if follow-up is required.
                    </p>
                  </div>
                </div>
              </section>
            ) : null}

            <section className="mt-6 border-t border-slate-100 pt-5">
              <div className="flex items-center gap-2">
                <div className="grid h-7 w-7 place-items-center rounded-lg bg-slate-100 text-slate-600">
                  <MessageSquareText className="h-3.5 w-3.5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900">{isAnswered ? "3" : "2"}. Call note</h3>
                  <p className="text-[11px] font-medium text-slate-400">Keep remarks short, clear and useful for the next attempt.</p>
                </div>
              </div>
              <textarea
                value={remarks}
                disabled={readOnly}
                onChange={(event) => setRemarks(event.target.value)}
                rows={3}
                placeholder="Add remarks, callback instruction, or anything important from the conversation…"
                className="mt-3 w-full resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-semibold text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
              />
            </section>

            {isAnswered && workflowKey === "beat" && !beatScore.complete && !readOnly ? (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-bold text-amber-800">
                <Clock3 className="mt-0.5 h-4 w-4 shrink-0" />
                Some applicable answers are incomplete. The status-specific verification result is calculated independently.
              </div>
            ) : isAnswered && workflowKey === "standard" && verificationStatus === null && Object.keys(attemptedQuestions).length > 0 && !readOnly ? (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-bold text-amber-800">
                <Clock3 className="mt-0.5 h-4 w-4 shrink-0" />
                Partial answers can be saved now. This contact will stay Pending and can be continued on the next answered call.
              </div>
            ) : null}

            {error ? (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-bold text-red-700">
                <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /> {error}
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-slate-200 bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="hidden items-center gap-2 text-[11px] font-semibold text-slate-400 sm:flex">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" /> Existing history is preserved when you save.
          </div>
          <div className="flex gap-2 sm:ml-auto">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="h-11 flex-1 rounded-xl border border-slate-200 bg-white px-5 text-sm font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50 sm:flex-none"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || (isAnswered && workflowKey === null)}
              onClick={handleSubmit}
              className="inline-flex h-11 flex-[1.5] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#102a67] to-[#1760ef] px-6 text-sm font-extrabold text-white shadow-md shadow-blue-900/15 transition hover:-translate-y-0.5 hover:shadow-lg disabled:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none"
            >
              {saving ? (
                <><span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" /> Saving…</>
              ) : (
                <>{readOnly ? <><X className="h-4 w-4" /> Close</> : <><Save className="h-4 w-4" /> Save Update <ChevronRight className="h-4 w-4" /></>}</>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
