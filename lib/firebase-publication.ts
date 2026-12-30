import { fetchWithTimeout } from "@/lib/request-timeout";

type PublicationStatusRecord = {
  record_date?: string;
  status?: string;
  version?: number | string | null;
  published_at?: string | null;
  publishedAt?: string | null;
};

export type FirebaseIntegritySummary = {
  baCode: string;
  called: number;
  answered: number;
  verified: number;
  syncedAt: string;
};

export type FirebaseIntegrityDatePayload = Record<
  string,
  Record<string, FirebaseIntegritySummary>
>;

function getFirebaseConfig() {
  const databaseUrl = (
    process.env.FIREBASE_DATABASE_URL ||
    "https://ba-tracker-efb05-default-rtdb.firebaseio.com"
  ).replace(/\/+$/, "");
  const authToken = (
    process.env.FIREBASE_DATABASE_SECRET ||
    process.env.FIREBASE_DATABASE_AUTH_TOKEN ||
    ""
  ).trim();

  if (!authToken) {
    throw new Error(
      "FIREBASE_DATABASE_SECRET is not configured. Add it to the web project's server environment.",
    );
  }

  return { databaseUrl, authToken };
}

function normalizeStatus(value: unknown) {
  const status = String(value || "in_progress").trim().toLowerCase();
  return status === "published" ? "published" : status === "reopened" ? "reopened" : "in_progress";
}

function statusPayload(record: PublicationStatusRecord) {
  const status = normalizeStatus(record.status);
  const version = Number(record.version || 0);
  const publishedAt = record.published_at || record.publishedAt || null;

  return {
    status,
    sourceStatus: status,
    version: Number.isFinite(version) ? version : 0,
    publishedAt,
    updatedAt: new Date().toISOString(),
  };
}

async function writeFirebaseValue(path: string, value: unknown) {
  const { databaseUrl, authToken } = getFirebaseConfig();
  const response = await fetchWithTimeout(
    `${databaseUrl}/${path}.json?auth=${encodeURIComponent(authToken)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
      cache: "no-store",
    },
  );

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Firebase write failed for ${path} (${response.status})${detail ? `: ${detail}` : "."}`,
    );
  }
}

export async function syncFirebasePublicationStatus(
  recordDate: string,
  record: PublicationStatusRecord,
) {
  const path = `integrity_publish_status/${encodeURIComponent(recordDate)}`;
  await writeFirebaseValue(path, statusPayload(record));
}

export async function syncFirebaseIntegrityDate(
  recordDate: string,
  payload: FirebaseIntegrityDatePayload,
) {
  await writeFirebaseValue(
    `integrity_mobile/${encodeURIComponent(recordDate)}`,
    payload,
  );
}

export async function syncFirebasePublicationStatuses(
  records: PublicationStatusRecord[],
) {
  await Promise.all(
    records.map((record) => {
      const recordDate = String(record.record_date || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(recordDate)) {
        throw new Error("A publication record contains an invalid date.");
      }
      return syncFirebasePublicationStatus(recordDate, record);
    }),
  );

  return records.length;
}
