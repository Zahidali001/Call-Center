"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Save, Search } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";

type CSRUser = {
  id: string;
  email: string | null;
  full_name: string | null;
};

type CSRAccessSettings = {
  csr_id: string;
  can_access_past: boolean;
  can_edit_past: boolean;
  past_days_limit: number;
};

type CSRAccessRow = {
  csr_id: string;
  full_name: string;
  email: string;
  can_access_past: boolean;
  can_edit_past: boolean;
  past_days_limit: number;
  saving?: boolean;
};

function normalizeEmail(value?: string | null) {
  return (value || "").trim().toLowerCase();
}

function guessNameFromEmail(email?: string | null) {
  const safe = (email || "").trim();
  if (!safe) return "CSR User";
  return safe.split("@")[0];
}

export default function AdminCSRAccessPage() {
  const [rows, setRows] = useState<CSRAccessRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [search, setSearch] = useState("");
  const hasLoadedRef = useRef(false);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      setSuccessMessage("");

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error("Your admin session has expired. Please sign in again.");
      }

      const response = await fetchWithTimeout("/api/admin/csr-access", {
        method: "GET",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
        cache: "no-store",
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.message || "Failed to load CSR access settings.");
      }

      const profileRows = (payload?.profiles ?? []) as {
        id: string;
        email: string | null;
        full_name: string | null;
        role?: string | null;
        is_active?: boolean | null;
      }[];

      const csrUsers: CSRUser[] = profileRows.map((item) => ({
        id: item.id,
        email: item.email,
        full_name: item.full_name,
      }));

      const settingsRows = (payload?.settings ?? []) as CSRAccessSettings[];

      const settingsMap = new Map(
        settingsRows.map((item) => [item.csr_id, item])
      );

      const mergedRows: CSRAccessRow[] = csrUsers.map((user) => {
        const settings = settingsMap.get(user.id);

        return {
          csr_id: user.id,
          full_name: user.full_name?.trim() || guessNameFromEmail(user.email),
          email: user.email || "",
          can_access_past: settings?.can_access_past ?? false,
          can_edit_past: settings?.can_edit_past ?? false,
          past_days_limit: settings?.past_days_limit ?? 0,
          saving: false,
        };
      });

      mergedRows.sort((a, b) => {
        const nameCompare = a.full_name.localeCompare(b.full_name);
        if (nameCompare !== 0) return nameCompare;
        return normalizeEmail(a.email).localeCompare(normalizeEmail(b.email));
      });

      setRows(mergedRows);
    } catch (err: any) {
      console.error("Failed to load CSR access data:", { message: err?.message, code: err?.code, details: err?.details, hint: err?.hint, raw: err });
      setError(err?.message || "Failed to load CSR access settings.");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (hasLoadedRef.current) return;
    hasLoadedRef.current = true;
    void loadData();
  }, [loadData]);

  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return rows;

    return rows.filter((row) => {
      return (
        row.full_name.toLowerCase().includes(query) ||
        row.email.toLowerCase().includes(query)
      );
    });
  }, [rows, search]);

  function updateRow(
    csrId: string,
    updates: Partial<CSRAccessRow>
  ) {
    setRows((prev) =>
      prev.map((row) =>
        row.csr_id === csrId ? { ...row, ...updates } : row
      )
    );
  }

  function handleTogglePastAccess(csrId: string, checked: boolean) {
    setRows((prev) =>
      prev.map((row) => {
        if (row.csr_id !== csrId) return row;

        if (!checked) {
          return {
            ...row,
            can_access_past: false,
            can_edit_past: false,
            past_days_limit: 0,
          };
        }

        return {
          ...row,
          can_access_past: true,
          past_days_limit: row.past_days_limit > 0 ? row.past_days_limit : 1,
        };
      })
    );
  }

  function handleTogglePastEdit(csrId: string, checked: boolean) {
    setRows((prev) =>
      prev.map((row) => {
        if (row.csr_id !== csrId) return row;

        return {
          ...row,
          can_edit_past: row.can_access_past ? checked : false,
        };
      })
    );
  }

  function handleDaysLimitChange(csrId: string, value: string) {
    const parsed = Number(value);

    setRows((prev) =>
      prev.map((row) => {
        if (row.csr_id !== csrId) return row;

        const safeValue = Number.isFinite(parsed)
          ? Math.max(0, Math.floor(parsed))
          : 0;

        return {
          ...row,
          past_days_limit: safeValue,
        };
      })
    );
  }

  async function handleSaveRow(row: CSRAccessRow) {
    try {
      setError("");
      setSuccessMessage("");
      updateRow(row.csr_id, { saving: true });

      const payload: CSRAccessSettings = {
        csr_id: row.csr_id,
        can_access_past: row.can_access_past,
        can_edit_past: row.can_access_past ? row.can_edit_past : false,
        past_days_limit: row.can_access_past
          ? Math.max(0, row.past_days_limit || 0)
          : 0,
      };

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error("Your admin session has expired. Please sign in again.");
      }

      const response = await fetchWithTimeout("/api/admin/csr-access", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ row: payload }),
      });

      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result?.message || "Failed to save CSR access settings.");
      }

      updateRow(row.csr_id, {
        can_access_past: payload.can_access_past,
        can_edit_past: payload.can_edit_past,
        past_days_limit: payload.past_days_limit,
        saving: false,
      });

      setSuccessMessage(`Saved access settings for ${row.full_name}.`);
    } catch (err: any) {
      console.error("Failed to save CSR access settings:", err);
      setError(err?.message || "Failed to save CSR access settings.");
      updateRow(row.csr_id, { saving: false });
    }
  }

  async function handleSaveAll() {
    try {
      setError("");
      setSuccessMessage("");

      if (rows.length === 0) return;

      setRows((prev) => prev.map((row) => ({ ...row, saving: true })));

      const payload: CSRAccessSettings[] = rows.map((row) => ({
        csr_id: row.csr_id,
        can_access_past: row.can_access_past,
        can_edit_past: row.can_access_past ? row.can_edit_past : false,
        past_days_limit: row.can_access_past
          ? Math.max(0, row.past_days_limit || 0)
          : 0,
      }));

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error("Your admin session has expired. Please sign in again.");
      }

      const response = await fetchWithTimeout("/api/admin/csr-access", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ rows: payload }),
      });

      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result?.message || "Failed to save CSR access settings.");
      }

      setRows((prev) =>
        prev.map((row) => ({
          ...row,
          can_edit_past: row.can_access_past ? row.can_edit_past : false,
          past_days_limit: row.can_access_past
            ? Math.max(0, row.past_days_limit || 0)
            : 0,
          saving: false,
        }))
      );

      setSuccessMessage("Saved access settings for all CSR users.");
    } catch (err: any) {
      console.error("Failed to save all CSR access settings:", err);
      setError(err?.message || "Failed to save CSR access settings.");
      setRows((prev) => prev.map((row) => ({ ...row, saving: false })));
    }
  }

  return (
    <section className="space-y-5 pt-2">
      <LoadingProgressOverlay open={loading} title="Preparing access settings" detail="We are organizing CSR access and account details." />
      <section className="rounded-2xl border bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="text-[28px] font-bold text-slate-900">
              CSR Access Control
            </h1>
            <p className="mt-1 text-[15px] text-slate-500">
              Manage how many past days each CSR can view or edit.
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="relative min-w-[260px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search CSR by name or email..."
                className="h-[44px] w-full rounded-xl border py-2 pl-9 pr-3 text-sm outline-none transition focus:border-slate-400"
              />
            </div>

            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex h-[44px] items-center justify-center gap-2 rounded-xl border px-4 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>

            <button
              type="button"
              onClick={() => void handleSaveAll()}
              className="inline-flex h-[44px] items-center justify-center gap-2 rounded-xl bg-black px-4 text-sm font-medium text-white transition hover:opacity-90"
              disabled={loading || rows.length === 0}
            >
              <Save className="h-4 w-4" />
              Save All
            </button>
          </div>
        </div>
      </section>

      <section className="rounded-2xl border bg-blue-50 px-4 py-3 text-sm text-blue-700">
        Turning off past access forces the CSR to today-only access. When past
        access is disabled, past editing is also disabled and days limit becomes 0.
      </section>

      {error ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      {successMessage ? (
        <div className="rounded-2xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
          {successMessage}
        </div>
      ) : null}

      <section className="rounded-2xl border bg-white shadow-sm">
        <div className="border-b border-slate-200 p-6">
          <h2 className="text-[22px] font-bold text-slate-900">
            CSR Access Settings
          </h2>
          <p className="mt-1 text-[15px] text-slate-500">
            One row per CSR. Changes will affect CSR Dashboard, My Contacts, and BA Summary.
          </p>
        </div>

        <div className="px-6 py-4 text-[16px] text-slate-600">
          Showing {filteredRows.length} CSR record{filteredRows.length === 1 ? "" : "s"}
        </div>

        <div className="overflow-x-auto">
          {loading ? (
            <div className="p-6 text-sm text-slate-500">
              Loading CSR access settings...
            </div>
          ) : filteredRows.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">
              No CSR users found.
            </div>
          ) : (
            <table className="min-w-full border-t border-slate-200">
              <thead>
                <tr className="bg-white text-left">
                  <th className="px-6 py-4 text-[14px] font-bold uppercase tracking-wide text-slate-700">
                    CSR Name
                  </th>
                  <th className="px-6 py-4 text-[14px] font-bold uppercase tracking-wide text-slate-700">
                    Email
                  </th>
                  <th className="px-6 py-4 text-[14px] font-bold uppercase tracking-wide text-slate-700">
                    Past Access
                  </th>
                  <th className="px-6 py-4 text-[14px] font-bold uppercase tracking-wide text-slate-700">
                    Past Edit
                  </th>
                  <th className="px-6 py-4 text-[14px] font-bold uppercase tracking-wide text-slate-700">
                    Days Limit
                  </th>
                  <th className="px-6 py-4 text-[14px] font-bold uppercase tracking-wide text-slate-700">
                    Status
                  </th>
                  <th className="px-6 py-4 text-[14px] font-bold uppercase tracking-wide text-slate-700">
                    Action
                  </th>
                </tr>
              </thead>

              <tbody>
                {filteredRows.map((row) => {
                  const statusText = row.can_access_past
                    ? `Last ${row.past_days_limit} day${row.past_days_limit === 1 ? "" : "s"}`
                    : "Today only";

                  return (
                    <tr
                      key={row.csr_id}
                      className="border-t border-slate-200 hover:bg-slate-50"
                    >
                      <td className="px-6 py-5 text-[15px] text-slate-800">
                        <div className="font-semibold text-slate-900">
                          {row.full_name}
                        </div>
                      </td>

                      <td className="px-6 py-5 text-[15px] text-slate-700">
                        {row.email || "-"}
                      </td>

                      <td className="px-6 py-5">
                        <label className="inline-flex cursor-pointer items-center gap-3">
                          <input
                            type="checkbox"
                            checked={row.can_access_past}
                            onChange={(e) =>
                              handleTogglePastAccess(row.csr_id, e.target.checked)
                            }
                            className="h-4 w-4 rounded border-slate-300"
                          />
                          <span className="text-sm text-slate-700">
                            {row.can_access_past ? "Allowed" : "Disabled"}
                          </span>
                        </label>
                      </td>

                      <td className="px-6 py-5">
                        <label className="inline-flex cursor-pointer items-center gap-3">
                          <input
                            type="checkbox"
                            checked={row.can_edit_past}
                            disabled={!row.can_access_past}
                            onChange={(e) =>
                              handleTogglePastEdit(row.csr_id, e.target.checked)
                            }
                            className="h-4 w-4 rounded border-slate-300"
                          />
                          <span
                            className={`text-sm ${
                              row.can_access_past
                                ? "text-slate-700"
                                : "text-slate-400"
                            }`}
                          >
                            {row.can_edit_past ? "Allowed" : "Disabled"}
                          </span>
                        </label>
                      </td>

                      <td className="px-6 py-5">
                        <input
                          type="number"
                          min={0}
                          value={row.past_days_limit}
                          disabled={!row.can_access_past}
                          onChange={(e) =>
                            handleDaysLimitChange(row.csr_id, e.target.value)
                          }
                          className={`h-[40px] w-[110px] rounded-lg border px-3 text-sm outline-none transition ${
                            row.can_access_past
                              ? "border-slate-300 focus:border-slate-400"
                              : "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400"
                          }`}
                        />
                      </td>

                      <td className="px-6 py-5 text-[15px] text-slate-800">
                        <span
                          className={`inline-flex rounded-full px-3 py-1 text-xs font-medium ${
                            row.can_access_past
                              ? "bg-blue-100 text-blue-700"
                              : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {statusText}
                        </span>
                      </td>

                      <td className="px-6 py-5">
                        <button
                          type="button"
                          onClick={() => void handleSaveRow(row)}
                          disabled={row.saving}
                          className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium ${
                            row.saving
                              ? "cursor-not-allowed bg-slate-200 text-slate-500"
                              : "bg-black text-white hover:opacity-90"
                          }`}
                        >
                          <Save className="h-4 w-4" />
                          {row.saving ? "Saving..." : "Save"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </section>
  );
}
