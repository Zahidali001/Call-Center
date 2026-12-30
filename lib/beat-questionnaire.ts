import type { SupabaseClient } from "@supabase/supabase-js";

// Route clients have no generated database schema types yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SupabaseAdminClient = SupabaseClient<any, "public", string, any, any>;

export const BEAT_QUESTIONNAIRE_VERSION = 3;

export type BeatStatus = "Trial" | "Purchase";
export type BeatCurrentProduct = "Smoker" | "Pouch" | "Vape" | "IQOS" | "Sheesha" | "NA";

export const BEAT_CURRENT_PRODUCT_OPTIONS: readonly BeatCurrentProduct[] = [
  "Smoker", "Pouch", "Vape", "IQOS", "Sheesha", "NA",
];

export type BeatBooleanQuestionId =
  | "q1_respondent_verified"
  | "q3_trial_done"
  | "q4_sale_done"
  | "q5_discount_given";
export type BeatQuestionId = BeatBooleanQuestionId | "q2_current_product";

export type BeatQuestion =
  | { id: BeatBooleanQuestionId; label: string; answerType: "yes_no" }
  | { id: "q2_current_product"; label: string; answerType: "current_product" };

export const BEAT_TRIAL_QUESTIONS: readonly BeatQuestion[] = [
  { id: "q1_respondent_verified", label: "Q1. Respondent verified (right person)", answerType: "yes_no" },
  { id: "q2_current_product", label: "Q2. Current product", answerType: "current_product" },
  { id: "q3_trial_done", label: "Q3. Trial done", answerType: "yes_no" },
];

export const BEAT_PURCHASE_QUESTIONS: readonly BeatQuestion[] = [
  ...BEAT_TRIAL_QUESTIONS,
  { id: "q4_sale_done", label: "Q4. Can sale done", answerType: "yes_no" },
  { id: "q5_discount_given", label: "Q5. Rs 100 discount given", answerType: "yes_no" },
];

// The union list is used by report exports; the UI selects the status-specific list.
export const BEAT_QUESTIONS = BEAT_PURCHASE_QUESTIONS;

export type BeatAnswers = {
  q1_respondent_verified: boolean | null;
  q2_current_product: BeatCurrentProduct | null;
  q3_trial_done: boolean | null;
  q4_sale_done: boolean | null;
  q5_discount_given: boolean | null;
};

export type BeatAnswerSnapshot = {
  questionnaire: "beat";
  version: 3;
  status: BeatStatus;
  answers: BeatAnswers;
  verification: {
    verified: boolean | null;
    all_required_yes: boolean | null;
    complete: boolean;
  };
};

export type ProjectScopeRow = {
  scope_id: string;
  phase_code: string | null;
  territory_code: string | null;
  resource_type_code?: string | null;
};

export function normalizeBeatStatus(value: unknown): BeatStatus | null {
  const normalized = String(value ?? "").trim().toLowerCase().replace(/[ _-]+/g, " ");
  if (normalized === "trial" || normalized === "interception") return "Trial";
  if (normalized === "purchase" || normalized === "sale") return "Purchase";
  return null;
}

export function getBeatQuestions(status: BeatStatus): readonly BeatQuestion[] {
  return status === "Trial" ? BEAT_TRIAL_QUESTIONS : BEAT_PURCHASE_QUESTIONS;
}

export function emptyBeatAnswers(): BeatAnswers {
  return {
    q1_respondent_verified: null,
    q2_current_product: null,
    q3_trial_done: null,
    q4_sale_done: null,
    q5_discount_given: null,
  };
}

export function normalizeBeatAnswers(value: unknown, status: BeatStatus): BeatAnswers | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const readBoolean = (key: BeatBooleanQuestionId): boolean | null | undefined => {
    const answer = source[key];
    if (answer === null || typeof answer === "boolean") return answer;
    return undefined;
  };

  const q1 = readBoolean("q1_respondent_verified");
  const q3 = readBoolean("q3_trial_done");
  const q2Value = source.q2_current_product;
  const q2 = q2Value === null
    ? null
    : BEAT_CURRENT_PRODUCT_OPTIONS.find((option) =>
        option.toLowerCase() === String(q2Value ?? "").trim().toLowerCase()
      ) ?? undefined;
  const q4 = source.q4_sale_done === undefined && status === "Trial"
    ? null
    : readBoolean("q4_sale_done");
  const q5 = source.q5_discount_given === undefined && status === "Trial"
    ? null
    : readBoolean("q5_discount_given");

  if (q1 === undefined || q2 === undefined || q3 === undefined || q4 === undefined || q5 === undefined) return null;
  if (status === "Trial" && (q4 !== null || q5 !== null)) return null;

  return {
    q1_respondent_verified: q1,
    q2_current_product: q2,
    q3_trial_done: q3,
    q4_sale_done: q4,
    q5_discount_given: q5,
  };
}

export function scoreBeatAnswers(answers: BeatAnswers, status: BeatStatus) {
  const requiredBooleanAnswers = status === "Trial"
    ? [answers.q1_respondent_verified, answers.q3_trial_done]
    : [answers.q1_respondent_verified, answers.q3_trial_done, answers.q4_sale_done, answers.q5_discount_given];
  const complete = answers.q2_current_product !== null
    && requiredBooleanAnswers.every((answer) => answer !== null);
  const hasFailedAnswer = answers.q2_current_product === "NA"
    || requiredBooleanAnswers.some((answer) => answer === false);
  const verified = hasFailedAnswer
    ? false
    : complete
      ? true
      : null;
  const allRequiredYes = hasFailedAnswer ? false : complete ? true : null;

  return { verified, allRequiredYes, complete };
}

export function normalizeBeatAnswerSnapshot(
  value: unknown,
  expectedStatus?: BeatStatus | null
): BeatAnswerSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const snapshot = value as Record<string, unknown>;
  if (snapshot.questionnaire !== "beat" || Number(snapshot.version) !== BEAT_QUESTIONNAIRE_VERSION) return null;

  const status = normalizeBeatStatus(snapshot.status);
  if (!status || (expectedStatus && status !== expectedStatus)) return null;
  const answers = normalizeBeatAnswers(snapshot.answers, status);
  return answers ? createBeatAnswerSnapshot(status, answers) : null;
}

export function createBeatAnswerSnapshot(
  status: BeatStatus,
  answers: BeatAnswers
): BeatAnswerSnapshot {
  const score = scoreBeatAnswers(answers, status);
  return {
    questionnaire: "beat",
    version: BEAT_QUESTIONNAIRE_VERSION,
    status,
    answers,
    verification: {
      verified: score.verified,
      all_required_yes: score.allRequiredYes,
      complete: score.complete,
    },
  };
}

export function isBeatScope(scope: ProjectScopeRow | null | undefined) {
  const phaseCode = String(scope?.phase_code ?? "").trim().toUpperCase();
  return (
    (phaseCode === "X" || phaseCode === "PX") &&
    String(scope?.territory_code ?? "").trim().toUpperCase() === "RWP"
  );
}

export async function resolveContactProjectScope(
  admin: SupabaseAdminClient,
  baCode: string | null | undefined,
  recordDate: string | null | undefined
) {
  const normalizedBaCode = String(baCode ?? "").trim().toUpperCase();
  const normalizedDate = String(recordDate ?? "").slice(0, 10);
  if (!normalizedBaCode || !/^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)) {
    return { scope: null, ambiguous: false };
  }

  const { data: ba, error: baError } = await admin
    .from("ba_master")
    .select("id")
    .eq("ba_code", normalizedBaCode)
    .maybeSingle();
  if (baError) throw baError;
  if (!ba) return { scope: null, ambiguous: false };

  const { data: assignments, error: assignmentError } = await admin
    .from("ba_scope_assignments")
    .select("scope_id")
    .eq("ba_id", ba.id)
    .lte("effective_from", normalizedDate)
    .or(`effective_to.is.null,effective_to.gte.${normalizedDate}`);
  if (assignmentError) throw assignmentError;
  if ((assignments ?? []).length !== 1) {
    return { scope: null, ambiguous: (assignments ?? []).length > 1 };
  }

  const { data: scope, error: scopeError } = await admin
    .from("project_scope_options")
    .select("scope_id,phase_code,territory_code,resource_type_code")
    .eq("scope_id", assignments![0].scope_id)
    .maybeSingle();
  if (scopeError) throw scopeError;

  return { scope: (scope as ProjectScopeRow | null) ?? null, ambiguous: false };
}
