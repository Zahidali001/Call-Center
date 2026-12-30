"use client";

import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  BadgeCheck,
  KeyRound,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCog,
  UserPlus,
  Users,
  XCircle,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import { LoadingProgressOverlay } from "../components/LoadingProgressOverlay";

type AppRole = "superadmin" | "admin" | "csr" | "viewer";
type ResourceTypeAccess = string;
type ResourceAccessSelection = string[];
type DimensionRow = { id: string; code: string; name: string; is_active: boolean; display_order: number };
type ProjectScopeRow = { id: string; phase_id: string; territory_id: string; resource_type_id: string; is_active: boolean };
type UserScopeAccessRow = { user_id: string; scope_id: string };
type DimensionAccess = { phases: string[]; territories: string[] };

type ProfileRow = {
  id: string;
  full_name: string | null;
  email: string | null;
  role: AppRole;
  is_active: boolean;
  must_change_password: boolean;
  resource_type_access: ResourceAccessSelection;
  can_view_dashboard: boolean;
  can_view_ba_performance: boolean;
  can_view_date_wise_integrity: boolean;
  can_view_date_wise_attendance: boolean;
  can_view_integrity_reports: boolean;
  can_view_allocate_data: boolean;
  can_view_csr_performance: boolean;
can_view_upload: boolean;
can_view_contacts: boolean;
can_view_csr_access_control: boolean;
can_view_upload_history: boolean;
  can_download_reports: boolean;
  can_manage_users: boolean;
  can_view_project_management: boolean;
  can_edit_project_management: boolean;
  created_at: string | null;
};

type FilterState = {
  search: string;
  role: "ALL" | AppRole;
  status: "ALL" | "ACTIVE" | "INACTIVE";
  resourceType: ResourceTypeAccess;
};

type EditableProfile = Omit<ProfileRow, "created_at">;

const initialFilters: FilterState = {
  search: "",
  role: "ALL",
  status: "ALL",
  resourceType: "ALL",
};

const initialNewUser = {
  full_name: "",
  email: "",
  password: "",
  role: "viewer" as AppRole,
  resource_type_access: ["ALL"] as ResourceAccessSelection,
  is_active: true,
  must_change_password: true,
  can_view_dashboard: true,
  can_view_ba_performance: true,
  can_view_date_wise_integrity: false,
  can_view_date_wise_attendance: false,
  can_view_integrity_reports: false,
  can_view_csr_performance: false,
  can_view_upload: false,
  can_view_contacts: false,
  can_view_allocate_data: false,
  can_view_csr_access_control: false,
  can_view_upload_history: false,
  can_download_reports: false,
  can_manage_users: false,
  can_view_project_management: false,
  can_edit_project_management: false,
  phase_access: ["ALL"] as string[],
  territory_access: ["ALL"] as string[],
};

function formatDate(value?: string | null) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function normalizeText(value?: string | null) {
  return (value || "").trim().toLowerCase();
}

function normalizeResourceAccess(value: unknown): ResourceAccessSelection {
  let rawValues: unknown[] = [];
  if (Array.isArray(value)) rawValues = value;
  else if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try { const parsed = JSON.parse(trimmed); rawValues = Array.isArray(parsed) ? parsed : [trimmed]; } catch { rawValues = trimmed.split(","); }
    } else rawValues = trimmed.split(",");
  }
  const values = Array.from(new Set(rawValues.map(x => String(x).trim().toUpperCase()).filter(Boolean)));
  return values.includes("ALL") || values.length === 0 ? ["ALL"] : values;
}

function formatResourceAccess(value: ResourceAccessSelection) {
  return value.includes("ALL") ? "ALL" : value.join(", ");
}

export default function UserManagementPage() {
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [filters, setFilters] = useState<FilterState>(initialFilters);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [selectedUser, setSelectedUser] = useState<EditableProfile | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);
  const [projectPhases, setProjectPhases] = useState<DimensionRow[]>([]);
  const [projectTerritories, setProjectTerritories] = useState<DimensionRow[]>([]);
  const [projectResources, setProjectResources] = useState<DimensionRow[]>([]);
  const [projectScopes, setProjectScopes] = useState<ProjectScopeRow[]>([]);
  const [userScopeRows, setUserScopeRows] = useState<UserScopeAccessRow[]>([]);
  const [selectedDimensionAccess, setSelectedDimensionAccess] = useState<DimensionAccess>({ phases: ["ALL"], territories: ["ALL"] });

  const [newUser, setNewUser] = useState(initialNewUser);

  function resetCreateForm() {
    setNewUser(initialNewUser);
  }

  async function handleCreateUser() {
    try {
      setCreatingUser(true);
      setErrorMessage("");
      setSuccessMessage("");

      const fullName = newUser.full_name.trim();
      const email = newUser.email.trim().toLowerCase();
      const password = newUser.password.trim();

      if (!fullName) {
        setErrorMessage("Full name is required.");
        return;
      }

      if (!email) {
        setErrorMessage("Email is required.");
        return;
      }

      if (!password) {
        setErrorMessage("Temporary password is required.");
        return;
      }

      if (password.length < 6) {
        setErrorMessage("Temporary password must be at least 6 characters.");
        return;
      }

      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();

      if (sessionError || !session?.access_token) {
        setErrorMessage("Unable to verify current session. Please log in again.");
        return;
      }

      const response = await fetchWithTimeout("/api/admin/create-user", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          ...newUser,
          full_name: fullName,
          email,
          password,
          scope_ids: newUser.role === "superadmin" || newUser.role === "csr" ? [] : scopeIdsForAccess(newUser.phase_access, newUser.territory_access, newUser.resource_type_access),
          resource_type_access: newUser.role === "csr" ? ["ALL"] : newUser.resource_type_access,
        }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        setErrorMessage(result?.error || "Failed to create user.");
        return;
      }

      setSuccessMessage(result?.message || "User created successfully.");
      setCreateOpen(false);
      resetCreateForm();
      await loadProfiles();
    } catch (error: any) {
      console.error("Create user failed:", error);
      setErrorMessage(error?.message || "Failed to create user.");
    } finally {
      setCreatingUser(false);
    }
  }

  async function loadProfiles() {
    try {
      setLoading(true);
      setErrorMessage("");
      setSuccessMessage("");

      const currentRole =
        typeof window !== "undefined"
          ? sessionStorage.getItem("admin_role_verified")
          : null;
      const canManageUsers =
        typeof window !== "undefined"
          ? sessionStorage.getItem("admin_can_manage_users")
          : null;

      if (currentRole !== "superadmin" && canManageUsers !== "true") {
        setAccessDenied(true);
        setProfiles([]);
        return;
      }

      setAccessDenied(false);

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Unable to verify current session. Please log in again.");

      const usersResponse = await fetchWithTimeout("/api/admin/users", {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      });
      const usersData = await usersResponse.json().catch(() => ({}));
      if (!usersResponse.ok) throw new Error(usersData?.error || "Failed to load users.");
      const data = usersData.users ?? [];

      if (session?.access_token) {
        const accessResponse = await fetchWithTimeout("/api/admin/user-access", { headers: { Authorization: `Bearer ${session.access_token}` } });
        const accessData = await accessResponse.json().catch(() => ({}));
        if (accessResponse.ok) {
          setProjectPhases(accessData.phases ?? []);
          setProjectTerritories(accessData.territories ?? []);
          setProjectResources(accessData.resourceTypes ?? []);
          setProjectScopes(accessData.scopes ?? []);
          setUserScopeRows(accessData.access ?? []);
        }
      }

      setProfiles(
        ((data ?? []) as any[]).map((profile) => ({
          ...profile,
          resource_type_access: normalizeResourceAccess(
            profile.resource_type_access
          ),
        })) as ProfileRow[]
      );
 } catch (error: any) {
  console.error("Failed to load users:", {
    message: error?.message,
    details: error?.details,
    hint: error?.hint,
    code: error?.code,
    raw: error,
  });

  setErrorMessage(
    error?.message ||
      error?.details ||
      error?.hint ||
      "Failed to load users."
  );
  setProfiles([]);
} finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadProfiles();
  }, []);

  const filteredProfiles = useMemo(() => {
    return profiles.filter((profile) => {
      const query = normalizeText(filters.search);
      const matchesSearch =
        !query ||
        normalizeText(profile.full_name).includes(query) ||
        normalizeText(profile.email).includes(query);

      const matchesRole =
        filters.role === "ALL" || profile.role === filters.role;

      const matchesStatus =
        filters.status === "ALL" ||
        (filters.status === "ACTIVE" && profile.is_active) ||
        (filters.status === "INACTIVE" && !profile.is_active);

      const matchesResourceType =
        filters.resourceType === "ALL" ||
        profile.resource_type_access.includes("ALL") ||
        profile.resource_type_access.includes(filters.resourceType);

      return (
        matchesSearch &&
        matchesRole &&
        matchesStatus &&
        matchesResourceType
      );
    });
  }, [profiles, filters]);

  const totals = useMemo(() => {
    return filteredProfiles.reduce(
      (acc, profile) => {
        acc.total += 1;
        if (profile.is_active) acc.active += 1;
        if (profile.must_change_password) acc.mustChange += 1;
        if (profile.role === "superadmin") acc.superadmins += 1;
        return acc;
      },
      {
        total: 0,
        active: 0,
        mustChange: 0,
        superadmins: 0,
      }
    );
  }, [filteredProfiles]);

function openEditor(profile: ProfileRow) {
  const { created_at, ...editableProfile } = profile;
  setSelectedUser(editableProfile);
  const ids = new Set(userScopeRows.filter(x => x.user_id === profile.id).map(x => x.scope_id));
  const scopes = projectScopes.filter(x => ids.has(x.id));
  const phaseIds = new Set(scopes.map(x => x.phase_id));
  const territoryIds = new Set(scopes.map(x => x.territory_id));
  const phaseCodes = projectPhases.filter(x => phaseIds.has(x.id)).map(x => x.code);
  const territoryCodes = projectTerritories.filter(x => territoryIds.has(x.id)).map(x => x.code);
  setSelectedDimensionAccess({
    phases: profile.role === "superadmin" || phaseCodes.length === projectPhases.length ? ["ALL"] : phaseCodes,
    territories: profile.role === "superadmin" || territoryCodes.length === projectTerritories.length ? ["ALL"] : territoryCodes,
  });
  setErrorMessage("");
  setSuccessMessage("");
}

function scopeIdsForAccess(phaseAccess: string[], territoryAccess: string[], resourceAccess: string[]) {
  const phaseIds = new Set(projectPhases.filter(x => phaseAccess.includes("ALL") || phaseAccess.includes(x.code)).map(x => x.id));
  const territoryIds = new Set(projectTerritories.filter(x => territoryAccess.includes("ALL") || territoryAccess.includes(x.code)).map(x => x.id));
  const resourceIds = new Set(projectResources.filter(x => resourceAccess.includes("ALL") || resourceAccess.includes(x.code)).map(x => x.id));
  return projectScopes.filter(s => phaseIds.has(s.phase_id) && territoryIds.has(s.territory_id) && resourceIds.has(s.resource_type_id)).map(s => s.id);
}

async function saveUserChanges() {
  if (!selectedUser) return;

  try {
    setSavingId(selectedUser.id);
    setErrorMessage("");
    setSuccessMessage("");

    const payload: EditableProfile = { ...selectedUser, resource_type_access: selectedUser.role === "csr" ? ["ALL"] : selectedUser.resource_type_access };

    console.log("selectedUser before save:", selectedUser);
    console.log("payload going to Supabase:", payload);

    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error("Unable to verify current session. Please log in again.");
    const updateResponse = await fetchWithTimeout("/api/admin/users", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ user_id: selectedUser.id, changes: payload }),
    });
    const updateResult = await updateResponse.json().catch(() => ({}));
    if (!updateResponse.ok) throw new Error(updateResult?.error || "Failed to update user.");
    if (session?.access_token && selectedUser.role !== "superadmin") {
      const accessResponse = await fetchWithTimeout("/api/admin/user-access", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          user_id: selectedUser.id,
          scope_ids: selectedUser.role === "csr" ? [] : scopeIdsForAccess(selectedDimensionAccess.phases, selectedDimensionAccess.territories, selectedUser.resource_type_access),
        }),
      });
      const accessResult = await accessResponse.json().catch(() => ({}));
      if (!accessResponse.ok) throw new Error(accessResult?.error || "Failed to update project access.");
    }

    setProfiles((prev) =>
      prev.map((item) =>
        item.id === selectedUser.id ? { ...item, ...payload } : item
      )
    );

    setSuccessMessage("User updated successfully.");
    setSelectedUser(null);

    await loadProfiles();
  } catch (error: any) {
    console.error("Failed to update user:", error);
    setErrorMessage(error?.message || "Failed to update user.");
  } finally {
    setSavingId(null);
  }
}

  async function quickToggle(
    userId: string,
    field: "is_active" | "must_change_password",
    nextValue: boolean
  ) {
    try {
      setSavingId(userId);
      setErrorMessage("");
      setSuccessMessage("");

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Unable to verify current session. Please log in again.");
      const updateResponse = await fetchWithTimeout("/api/admin/users", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ user_id: userId, changes: { [field]: nextValue } }),
      });
      const updateResult = await updateResponse.json().catch(() => ({}));
      if (!updateResponse.ok) throw new Error(updateResult?.error || "Failed to update user.");
      if (session?.access_token) {
        const accessResponse = await fetchWithTimeout("/api/admin/user-access", { headers: { Authorization: `Bearer ${session.access_token}` } });
        const accessData = await accessResponse.json().catch(() => ({}));
        if (accessResponse.ok) {
          setProjectPhases(accessData.phases ?? []);
          setProjectTerritories(accessData.territories ?? []);
          setProjectResources(accessData.resourceTypes ?? []);
          setProjectScopes(accessData.scopes ?? []);
          setUserScopeRows(accessData.access ?? []);
        }
      }

      setProfiles((prev) =>
        prev.map((item) =>
          item.id === userId ? { ...item, [field]: nextValue } : item
        )
      );

      setSuccessMessage(
  field === "is_active"
    ? `User ${nextValue ? "activated" : "deactivated"} successfully.`
    : "User will be forced to change password on next login."
);
    } catch (error: any) {
      console.error("Quick update failed:", error);
      setErrorMessage(error?.message || "Failed to update user.");
    } finally {
      setSavingId(null);
    }
  }

  if (accessDenied) {
    return (
      <div className="min-h-screen space-y-6 bg-slate-50 px-1 py-3">
        <section className="rounded-3xl border border-red-200 bg-white p-6 shadow-sm">
          <div className="flex items-start gap-3">
            <XCircle className="mt-0.5 h-5 w-5 text-red-500" />
            <div>
              <h2 className="text-xl font-bold tracking-tight text-slate-900">
                Access denied
              </h2>
              <p className="mt-2 text-sm font-medium text-slate-500">
                Only Superadmin or users with user-management access can open this page.
              </p>
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="min-h-screen space-y-6 bg-slate-50 px-1 py-3">
      <LoadingProgressOverlay open={loading} title="Preparing user details" detail="We are organizing accounts and access information." />
      <section className="rounded-3xl border border-slate-200 bg-white/95 p-5 shadow-sm backdrop-blur">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Search User
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                value={filters.search}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, search: e.target.value }))
                }
                placeholder="Name or email"
                className="w-full rounded-2xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Role
            </label>
            <select
              value={filters.role}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  role: e.target.value as FilterState["role"],
                }))
              }
              className="h-[46px] w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
            >
              <option value="ALL">All Roles</option>
              <option value="superadmin">Superadmin</option>
              <option value="admin">Admin</option>
              <option value="csr">CSR</option>
              <option value="viewer">Viewer</option>
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Status
            </label>
            <select
              value={filters.status}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  status: e.target.value as FilterState["status"],
                }))
              }
              className="h-[46px] w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
            >
              <option value="ALL">All Status</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Resource Access
            </label>
            <select
              value={filters.resourceType}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  resourceType: e.target.value as FilterState["resourceType"],
                }))
              }
              className="h-[46px] w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
            >
              <option value="ALL">All Access</option>
              {projectResources.map((resource) => (
                <option key={resource.id} value={resource.code}>{resource.name}</option>
              ))}
            </select>
          </div>

          <div className="flex items-end gap-3">
            <button
              type="button"
              onClick={() => void loadProfiles()}
              className="inline-flex h-[46px] flex-1 items-center justify-center gap-2 rounded-2xl bg-black px-4 text-sm font-semibold text-white transition hover:opacity-90"
            >
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setFilters(initialFilters)}
              className="h-[46px] rounded-2xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Reset
            </button>
          </div>
        </div>
      </section>

      {errorMessage ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          {errorMessage}
        </div>
      ) : null}

      {successMessage ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          {successMessage}
        </div>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-xl font-bold tracking-tight text-slate-900">User Management Overview</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            label="Total Users"
            value={loading ? "..." : totals.total}
            subtext="Filtered users"
            icon={<Users className="h-4 w-4 text-blue-600" />}
          />
          <MetricCard
            label="Active Users"
            value={loading ? "..." : totals.active}
            subtext={loading ? "" : `${totals.total ? ((totals.active / totals.total) * 100).toFixed(1) : "0.0"}% active`}
            icon={<BadgeCheck className="h-4 w-4 text-emerald-600" />}
          />
          <MetricCard
            label="Force Password Change"
            value={loading ? "..." : totals.mustChange}
            subtext="Users who must update password"
            icon={<KeyRound className="h-4 w-4 text-amber-600" />}
          />
          <MetricCard
            label="Superadmins"
            value={loading ? "..." : totals.superadmins}
            subtext="High privilege accounts"
            icon={<ShieldCheck className="h-4 w-4 text-violet-600" />}
          />
        </div>
      </section>

      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">Users Table</h2>
            <p className="text-sm font-medium text-slate-500">
              Manage roles, access, status, and password-change flags from one place.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-600">
              <UserPlus className="h-4 w-4" />
              Auth user creation and password reset can be connected next
            </div>

            <button
              type="button"
              onClick={() => {
                setErrorMessage("");
                setSuccessMessage("");
                resetCreateForm();
                setCreateOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-2xl bg-black px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-90"
            >
              <UserPlus className="h-4 w-4" />
              Create User
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-2xl border">
          {loading ? (
            <div className="p-6 text-sm text-slate-500">Loading users...</div>
          ) : filteredProfiles.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">No users found for current filters.</div>
          ) : (
            <table className="min-w-full border-collapse text-[13px]">
              <thead className="bg-slate-50/80">
                <tr className="text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                  <th className="px-3 py-3">Name</th>
                  <th className="px-3 py-3">Email</th>
                  <th className="px-3 py-3">Role</th>
                  <th className="px-3 py-3">Resource</th>
                  <th className="px-3 py-3 text-center">Status</th>
                  <th className="px-3 py-3 text-center">Must Change</th>
                  <th className="px-3 py-3">Created</th>
                  <th className="px-3 py-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredProfiles.map((profile) => (
                  <tr key={profile.id} className="border-t border-slate-200 hover:bg-slate-50/60">
                    <td className="px-3 py-3 font-medium text-slate-900">
                      {profile.full_name || "-"}
                    </td>
                    <td className="px-3 py-3 text-slate-700">{profile.email || "-"}</td>
                    <td className="px-3 py-3">
                      <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                        {profile.role}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
                        {formatResourceAccess(profile.resource_type_access)}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-center">
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                          profile.is_active
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-red-50 text-red-700"
                        }`}
                      >
                        {profile.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-center">
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                          profile.must_change_password
                            ? "bg-amber-50 text-amber-700"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {profile.must_change_password ? "Yes" : "No"}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-slate-700">{formatDate(profile.created_at)}</td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditor(profile)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          <UserCog className="h-3.5 w-3.5" />
                          Edit
                        </button>

                        <button
                          type="button"
                          disabled={savingId === profile.id}
                          onClick={() => void quickToggle(profile.id, "is_active", !profile.is_active)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
                        >
                          {profile.is_active ? "Deactivate" : "Activate"}
                        </button>

                        <button
  type="button"
  disabled={savingId === profile.id}
  onClick={() =>
    void quickToggle(profile.id, "must_change_password", true)
  }
  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
>
  <KeyRound className="h-3.5 w-3.5" />
  Force Change
</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {selectedUser ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-4xl rounded-3xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-2xl font-bold tracking-tight text-slate-900">
                  Edit User
                </h3>
                <p className="text-sm font-medium text-slate-500">
                  Update role, access rights, and account status.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedUser(null)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                Close
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                  Full Name
                </label>
                <input
                  type="text"
                  value={selectedUser.full_name || ""}
                  onChange={(e) =>
                    setSelectedUser((prev) =>
                      prev ? { ...prev, full_name: e.target.value } : prev
                    )
                  }
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                  Email
                </label>
                <input
                  type="text"
                  value={selectedUser.email || ""}
                  onChange={(e) =>
                    setSelectedUser((prev) =>
                      prev ? { ...prev, email: e.target.value } : prev
                    )
                  }
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                  Role
                </label>
                <select
                  value={selectedUser.role}
                  onChange={(e) =>
                    setSelectedUser((prev) =>
                      prev ? { ...prev, role: e.target.value as AppRole } : prev
                    )
                  }
                  className="h-[46px] w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
                >
                  <option value="superadmin">Superadmin</option>
                  <option value="admin">Admin</option>
                  <option value="csr">CSR</option>
                  <option value="viewer">Viewer</option>
                </select>
              </div>

              {selectedUser.role !== "csr" ? (
                <div>
                  <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">Resource Access</label>
                  <ResourceAccessMultiSelect options={projectResources} value={selectedUser.resource_type_access} onChange={(resourceTypeAccess) => setSelectedUser((prev) => prev ? { ...prev, resource_type_access: resourceTypeAccess } : prev)} />
                </div>
              ) : (
                <div className="rounded-2xl border border-blue-100 bg-blue-50 p-3 text-sm text-blue-800">CSR contact access is controlled by <strong>Allocate Data</strong>. Phase, territory and resource restrictions are not applied here.</div>
              )}
            </div>

            {selectedUser.role !== "csr" ? (
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                <DimensionAccessSelector label="Phase Access" options={projectPhases} value={selectedDimensionAccess.phases} onChange={(phases) => setSelectedDimensionAccess(prev => ({ ...prev, phases }))} disabled={selectedUser.role === "superadmin"} />
                <DimensionAccessSelector label="Territory Access" options={projectTerritories} value={selectedDimensionAccess.territories} onChange={(territories) => setSelectedDimensionAccess(prev => ({ ...prev, territories }))} disabled={selectedUser.role === "superadmin"} />
              </div>
            ) : null}

            <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              <ToggleCard
                label="Active User"
                checked={selectedUser.is_active}
                onChange={(checked) =>
                  setSelectedUser((prev) =>
                    prev ? { ...prev, is_active: checked } : prev
                  )
                }
              />
              <ToggleCard
                label="Must Change Password"
                checked={selectedUser.must_change_password}
                onChange={(checked) =>
                  setSelectedUser((prev) =>
                    prev ? { ...prev, must_change_password: checked } : prev
                  )
                }
              />
              <ToggleCard
                label="View Dashboard"
                checked={selectedUser.can_view_dashboard}
                onChange={(checked) =>
                  setSelectedUser((prev) =>
                    prev ? { ...prev, can_view_dashboard: checked } : prev
                  )
                }
              />
              <ToggleCard
                label="View BA Performance"
                checked={selectedUser.can_view_ba_performance}
                onChange={(checked) =>
                  setSelectedUser((prev) =>
                    prev ? { ...prev, can_view_ba_performance: checked } : prev
                  )
                }
              />
              <ToggleCard
  label="View Date Wise Integrity"
  checked={selectedUser.can_view_date_wise_integrity}
  onChange={(checked) =>
    setSelectedUser((prev) =>
      prev ? { ...prev, can_view_date_wise_integrity: checked } : prev
    )
  }
/>
<ToggleCard
  label="View Date Wise Attendance"
  checked={selectedUser.can_view_date_wise_attendance}
  onChange={(checked) =>
    setSelectedUser((prev) =>
      prev ? { ...prev, can_view_date_wise_attendance: checked } : prev
    )
  }
/>
<ToggleCard
  label="View Integrity Reports"
  checked={selectedUser.can_view_integrity_reports}
  onChange={(checked) =>
    setSelectedUser((prev) =>
      prev ? { ...prev, can_view_integrity_reports: checked } : prev
    )
  }
/>

              <ToggleCard
                label="View Allocate Data"
                checked={selectedUser.can_view_allocate_data}
                onChange={(checked) =>
                  setSelectedUser((prev) =>
                    prev ? { ...prev, can_view_allocate_data: checked } : prev
                  )
                }
              />
              <ToggleCard
  label="View CSR Performance"
  checked={selectedUser.can_view_csr_performance}
  onChange={(checked) =>
    setSelectedUser((prev) =>
      prev ? { ...prev, can_view_csr_performance: checked } : prev
    )
  }
/>

<ToggleCard
  label="View Upload"
  checked={selectedUser.can_view_upload}
  onChange={(checked) =>
    setSelectedUser((prev) =>
      prev ? { ...prev, can_view_upload: checked } : prev
    )
  }
/>

<ToggleCard
  label="View Contacts"
  checked={selectedUser.can_view_contacts}
  onChange={(checked) =>
    setSelectedUser((prev) =>
      prev ? { ...prev, can_view_contacts: checked } : prev
    )
  }
/>

<ToggleCard
  label="View CSR Access Control"
  checked={selectedUser.can_view_csr_access_control}
  onChange={(checked) =>
    setSelectedUser((prev) =>
      prev ? { ...prev, can_view_csr_access_control: checked } : prev
    )
  }
/>

<ToggleCard
  label="View Upload History"
  checked={selectedUser.can_view_upload_history}
  onChange={(checked) =>
    setSelectedUser((prev) =>
      prev ? { ...prev, can_view_upload_history: checked } : prev
    )
  }
/>
              <ToggleCard
                label="Download Reports"
                checked={selectedUser.can_download_reports}
                onChange={(checked) =>
                  setSelectedUser((prev) =>
                    prev ? { ...prev, can_download_reports: checked } : prev
                  )
                }
              />
              <ToggleCard label="Manage Users" checked={selectedUser.can_manage_users} onChange={(checked) => setSelectedUser((prev) => prev ? { ...prev, can_manage_users: checked } : prev)} />
              <ToggleCard label="View Project Management" checked={selectedUser.can_view_project_management} onChange={(checked) => setSelectedUser((prev) => prev ? { ...prev, can_view_project_management: checked } : prev)} />
              <ToggleCard label="Edit Project Management" checked={selectedUser.can_edit_project_management} onChange={(checked) => setSelectedUser((prev) => prev ? { ...prev, can_edit_project_management: checked } : prev)} />
            </div>

            <div className="mt-5 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setSelectedUser(null)}
                className="rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void saveUserChanges()}
                disabled={savingId === selectedUser.id}
                className="inline-flex items-center gap-2 rounded-2xl bg-black px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
              >
                <BadgeCheck className="h-4 w-4" />
                {savingId === selectedUser.id ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {createOpen ? (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
    <div className="w-full max-w-4xl rounded-3xl border border-slate-200 bg-white p-5 shadow-xl">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h3 className="text-2xl font-bold tracking-tight text-slate-900">
            Create User
          </h3>
          <p className="text-sm font-medium text-slate-500">
            Add a new internal user with temporary password and access settings.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setCreateOpen(false);
            resetCreateForm();
          }}
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          Close
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
            Full Name
          </label>
          <input
            type="text"
            value={newUser.full_name}
            onChange={(e) =>
              setNewUser((prev) => ({ ...prev, full_name: e.target.value }))
            }
            className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
            Email
          </label>
          <input
            type="text"
            value={newUser.email}
            onChange={(e) =>
              setNewUser((prev) => ({ ...prev, email: e.target.value }))
            }
            className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
            Temporary Password
          </label>
          <input
            type="text"
            value={newUser.password}
            onChange={(e) =>
              setNewUser((prev) => ({ ...prev, password: e.target.value }))
            }
            className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
            Role
          </label>
          <select
            value={newUser.role}
            onChange={(e) =>
              setNewUser((prev) => ({ ...prev, role: e.target.value as AppRole }))
            }
            className="h-[46px] w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
          >
            <option value="admin">Admin</option>
            <option value="csr">CSR</option>
            <option value="viewer">Viewer</option>
          </select>
        </div>

        {newUser.role !== "csr" ? (
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">Resource Access</label>
            <ResourceAccessMultiSelect options={projectResources} value={newUser.resource_type_access} onChange={(resourceTypeAccess) => setNewUser((prev) => ({ ...prev, resource_type_access: resourceTypeAccess }))} />
          </div>
        ) : (
          <div className="rounded-2xl border border-blue-100 bg-blue-50 p-3 text-sm text-blue-800">CSR contact access is controlled by <strong>Allocate Data</strong>. No project-scope restriction is required.</div>
        )}
      </div>

      {newUser.role !== "csr" ? (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <DimensionAccessSelector label="Phase Access" options={projectPhases} value={newUser.phase_access} onChange={(phase_access) => setNewUser(prev => ({ ...prev, phase_access }))} />
          <DimensionAccessSelector label="Territory Access" options={projectTerritories} value={newUser.territory_access} onChange={(territory_access) => setNewUser(prev => ({ ...prev, territory_access }))} />
        </div>
      ) : null}

      <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <ToggleCard
          label="Active User"
          checked={newUser.is_active}
          onChange={(checked) =>
            setNewUser((prev) => ({ ...prev, is_active: checked }))
          }
        />
        <ToggleCard
          label="Must Change Password"
          checked={newUser.must_change_password}
          onChange={(checked) =>
            setNewUser((prev) => ({ ...prev, must_change_password: checked }))
          }
        />
        <ToggleCard
          label="View Dashboard"
          checked={newUser.can_view_dashboard}
          onChange={(checked) =>
            setNewUser((prev) => ({ ...prev, can_view_dashboard: checked }))
          }
        />
        <ToggleCard
          label="View BA Performance"
          checked={newUser.can_view_ba_performance}
          onChange={(checked) =>
            setNewUser((prev) => ({ ...prev, can_view_ba_performance: checked }))
          }
        />

<ToggleCard
  label="View Date Wise Attendance"
  checked={newUser.can_view_date_wise_attendance}
  onChange={(checked) =>
    setNewUser((prev) => ({ ...prev, can_view_date_wise_attendance: checked }))
  }
/>
<ToggleCard
  label="View Date Wise Integrity"
  checked={newUser.can_view_date_wise_integrity}
  onChange={(checked) =>
    setNewUser((prev) => ({ ...prev, can_view_date_wise_integrity: checked }))
  }
/>

        <ToggleCard
  label="View Integrity Reports"
  checked={newUser.can_view_integrity_reports}
  onChange={(checked) =>
    setNewUser((prev) => ({ ...prev, can_view_integrity_reports: checked }))
  }
/>

        <ToggleCard
          label="View Allocate Data"
          checked={newUser.can_view_allocate_data}
          onChange={(checked) =>
            setNewUser((prev) => ({ ...prev, can_view_allocate_data: checked }))
          }
        />
        <ToggleCard
          label="Download Reports"
          checked={newUser.can_download_reports}
          onChange={(checked) =>
            setNewUser((prev) => ({ ...prev, can_download_reports: checked }))
          }
        />
        <ToggleCard label="Manage Users" checked={newUser.can_manage_users} onChange={(checked) => setNewUser((prev) => ({ ...prev, can_manage_users: checked }))} />
        <ToggleCard label="View Project Management" checked={newUser.can_view_project_management} onChange={(checked) => setNewUser((prev) => ({ ...prev, can_view_project_management: checked }))} />
        <ToggleCard label="Edit Project Management" checked={newUser.can_edit_project_management} onChange={(checked) => setNewUser((prev) => ({ ...prev, can_edit_project_management: checked }))} />
      </div>

      <div className="mt-5 flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={() => {
            setCreateOpen(false);
            resetCreateForm();
          }}
          className="rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void handleCreateUser()}
          disabled={
            creatingUser ||
            !newUser.full_name.trim() ||
            !newUser.email.trim() ||
            !newUser.password.trim()
          }
          className="inline-flex items-center gap-2 rounded-2xl bg-black px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <UserPlus className="h-4 w-4" />
          {creatingUser ? "Creating..." : "Create User"}
        </button>
      </div>
    </div>
  </div>
) : null}

    </div>
  );
}

type ResourceAccessMultiSelectProps = {
  options: DimensionRow[];
  value: ResourceAccessSelection;
  onChange: (value: ResourceAccessSelection) => void;
};

function ResourceAccessMultiSelect({
  options,
  value,
  onChange,
}: ResourceAccessMultiSelectProps) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  function toggleOption(option: ResourceTypeAccess) {
    if (option === "ALL") {
      onChange(["ALL"]);
      return;
    }

    const selectedResources = value.filter((item) => item !== "ALL");

    const nextResources = selectedResources.includes(option)
      ? selectedResources.filter((item) => item !== option)
      : [...selectedResources, option];

    onChange(nextResources.length > 0 ? nextResources : ["ALL"]);
  }

  const displayValue = formatResourceAccess(value);

  return (
    <div className="relative" ref={wrapperRef}>
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        className="flex h-[46px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
      >
        <span className="truncate">{displayValue}</span>
        <span className="ml-3 text-xs font-semibold text-slate-400">
          {value.includes("ALL") ? "All" : `${value.length} selected`}
        </span>
      </button>

      {open ? (
        <div className="absolute z-[70] mt-2 w-full min-w-[240px] rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
          <p className="px-3 pb-2 pt-1 text-xs font-medium text-slate-500">
            Select one or multiple resources. ALL cannot be combined.
          </p>

          {["ALL", ...options.map((item) => item.code)].map((option) => {
            const checked = value.includes(option);

            return (
              <label
                key={option}
                className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleOption(option)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>{option}</span>
              </label>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

type MetricCardProps = {
  label: string;
  value: number | string;
  subtext?: string;
  icon: ReactNode;
};

function MetricCard({ label, value, subtext, icon }: MetricCardProps) {
  return (
    <div className="portal-metric-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
            {label}
          </p>
          <div className="mt-3 text-4xl font-bold leading-none tracking-tight text-slate-900">
            {value}
          </div>
          {subtext ? (
            <p className="mt-3 text-xs font-medium text-slate-400">{subtext}</p>
          ) : null}
        </div>
        <div className="portal-metric-icon rounded-2xl p-3">{icon}</div>
      </div>
    </div>
  );
}

type DimensionAccessSelectorProps = { label: string; options: DimensionRow[]; value: string[]; onChange: (value: string[]) => void; disabled?: boolean };
function DimensionAccessSelector({ label, options, value, onChange, disabled = false }: DimensionAccessSelectorProps) {
  function toggle(code: string) {
    if (disabled) return;
    if (code === "ALL") return onChange(["ALL"]);
    const current = value.filter(x => x !== "ALL");
    const next = current.includes(code) ? current.filter(x => x !== code) : [...current, code];
    onChange(next.length ? next : ["ALL"]);
  }
  return <div>
    <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">{label}</label>
    <div className={`flex min-h-[46px] flex-wrap gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-2 ${disabled ? "opacity-60" : ""}`}>
      <button type="button" disabled={disabled} onClick={() => toggle("ALL")} className={`rounded-xl px-3 py-1.5 text-xs font-bold ${value.includes("ALL") ? "bg-slate-900 text-white" : "bg-white text-slate-700 border border-slate-200"}`}>ALL</button>
      {options.map(option => <button key={option.id} type="button" disabled={disabled} onClick={() => toggle(option.code)} className={`rounded-xl px-3 py-1.5 text-xs font-bold ${!value.includes("ALL") && value.includes(option.code) ? "bg-blue-600 text-white" : "bg-white text-slate-700 border border-slate-200"}`}>{option.name}</button>)}
    </div>
    {disabled ? <p className="mt-1 text-xs text-slate-400">Superadmin automatically has all project access.</p> : null}
  </div>;
}

type ToggleCardProps = {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
};

function ToggleCard({ label, checked, onChange }: ToggleCardProps) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/80 px-4 py-3">
      <span className="text-sm font-semibold text-slate-700">{label}</span>
      <button
        type="button"
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-7 w-12 items-center rounded-full transition ${
          checked ? "bg-black" : "bg-slate-300"
        }`}
      >
        <span
          className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
            checked ? "translate-x-6" : "translate-x-1"
          }`}
        />
      </button>
    </div>
  );
}
