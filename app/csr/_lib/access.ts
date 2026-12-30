export type CSRAccessSettings = {
  csr_id?: string;
  can_access_past: boolean;
  can_edit_past: boolean;
  past_days_limit: number;
};

export function toLocalYMD(date: Date) {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getTodayString() {
  return toLocalYMD(new Date());
}

export function normalizeCSRAccessSettings(
  raw: Partial<CSRAccessSettings> | null | undefined,
  csrId?: string
): CSRAccessSettings {
  return {
    csr_id: raw?.csr_id ?? csrId,
    can_access_past: raw?.can_access_past === true,
    can_edit_past: raw?.can_edit_past === true,
    past_days_limit:
      typeof raw?.past_days_limit === "number" && raw.past_days_limit >= 0
        ? raw.past_days_limit
        : 0,
  };
}

export function getCSRAllowedDateRange(
  accessSettings: CSRAccessSettings,
  todayString = getTodayString()
) {
  const [y, m, d] = todayString.split("-").map(Number);
  const today = new Date(y, m - 1, d);
  const from = new Date(today);

  if (accessSettings.can_access_past) {
    from.setDate(from.getDate() - accessSettings.past_days_limit);
  }

  return {
    from: toLocalYMD(from),
    to: todayString,
  };
}

export function clampCSRSingleDate(
  value: string | null | undefined,
  accessSettings: CSRAccessSettings,
  todayString = getTodayString()
) {
  const allowed = getCSRAllowedDateRange(accessSettings, todayString);
  let safe = value || allowed.to;
  if (safe < allowed.from) safe = allowed.from;
  if (safe > allowed.to) safe = allowed.to;
  return { value: safe, minAllowed: allowed.from, maxAllowed: allowed.to };
}

export function clampCSRDateRange(
  dateFrom: string | null | undefined,
  dateTo: string | null | undefined,
  accessSettings: CSRAccessSettings,
  todayString = getTodayString()
) {
  const allowed = getCSRAllowedDateRange(accessSettings, todayString);
  let safeFrom = dateFrom || allowed.from;
  let safeTo = dateTo || allowed.to;

  if (safeFrom < allowed.from) safeFrom = allowed.from;
  if (safeFrom > allowed.to) safeFrom = allowed.to;
  if (safeTo < allowed.from) safeTo = allowed.from;
  if (safeTo > allowed.to) safeTo = allowed.to;

  if (safeFrom > safeTo) {
    safeFrom = allowed.from;
    safeTo = allowed.to;
  }

  return {
    safeFrom,
    safeTo,
    minAllowed: allowed.from,
    maxAllowed: allowed.to,
  };
}

export function isCSRDateViewable(
  recordDate: string,
  accessSettings: CSRAccessSettings,
  todayString = getTodayString()
) {
  const { from, to } = getCSRAllowedDateRange(accessSettings, todayString);
  return recordDate >= from && recordDate <= to;
}

export function isCSRDateEditable(
  recordDate: string,
  accessSettings: CSRAccessSettings,
  todayString = getTodayString()
) {
  if (recordDate === todayString) return true;
  if (!accessSettings.can_edit_past) return false;
  return isCSRDateViewable(recordDate, accessSettings, todayString);
}
