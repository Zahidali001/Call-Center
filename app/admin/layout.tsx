"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { getErrorMessage, withTimeout } from "@/lib/request-timeout";
import { ShieldCheck } from "lucide-react";
import { ProjectContextProvider } from "./components/ProjectContext";
import {
  LayoutDashboard,
  Upload,
  Users,
  SplitSquareVertical,
  History,
  BarChart3,
  LineChart,
  LogOut,
  Menu,
  ChevronLeft,
   UserCog,
   Download,
   FileSpreadsheet,
  ClipboardCheck,
} from "lucide-react";

type ProfileRow = {
  id: string;
  role: "superadmin" | "admin" | "csr" | "viewer";
  full_name: string | null;
  email: string | null;
  is_active: boolean;
  must_change_password: boolean;
  resource_type_access: string[];

  can_view_dashboard: boolean;
  can_view_ba_performance: boolean;
  can_view_date_wise_integrity: boolean;
  can_view_date_wise_attendance: boolean;
  can_view_integrity_reports: boolean;
  can_view_csr_performance: boolean;
  can_view_upload: boolean;
  can_view_contacts: boolean;
  can_view_allocate_data: boolean;
  can_view_csr_access_control: boolean;
  can_view_upload_history: boolean;

  can_download_reports: boolean;
  can_manage_users: boolean;
  can_view_project_management: boolean;
  can_edit_project_management: boolean;
};

type NavItem = {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
};

const navItems: NavItem[] = [
  { label: "Dashboard", href: "/admin", icon: LayoutDashboard },
  { label: "BA Wise Performance", href: "/admin/ba-performance", icon: BarChart3 },
  { label: "Date Wise Integrity", href: "/admin/date-wise-integrity", icon: BarChart3 },
  { label: "Date Wise Attendance", href: "/admin/date-wise-attendance", icon: LineChart },
  { label: "Integrity Reports", href: "/admin/integrity-reports", icon: FileSpreadsheet,},
  { label: "Beat Results", href: "/admin/beat-results", icon: ClipboardCheck },
  { label: "CSR Performance", href: "/admin/csr-performance", icon: BarChart3 },
  { label: "Upload", href: "/admin/upload", icon: Upload },
  { label: "Project Management", href: "/admin/project-management", icon: FileSpreadsheet },
  { label: "Contacts", href: "/admin/contacts", icon: Users },
  { label: "Allocate Data", href: "/admin/allocate-data",icon: SplitSquareVertical, },
  { label: "CSR Access Control", href: "/admin/csr-access",icon: ShieldCheck, },
  { label: "User Management", href: "/admin/user-management", icon: UserCog, },
  { label: "Data Export", href: "/admin/data-export", icon: Download, },
  { label: "Upload History", href: "/admin/uploads", icon: History },
  { label: "Report Publishing", href: "/admin/report-publishing", icon: ClipboardCheck },
];

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = createClient();
  const router = useRouter();
  const pathname = usePathname();

  const [initializing, setInitializing] = useState(true);
  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
    const filteredNavItems = navItems.filter((item) => {
  if (!profile) return false;
  if (profile.role === "superadmin") return true;

const map: Record<string, boolean> = {
  "/admin": profile.can_view_dashboard,
  "/admin/ba-performance": profile.can_view_ba_performance,
  "/admin/date-wise-integrity": profile.can_view_date_wise_integrity,
  "/admin/date-wise-attendance": profile.can_view_date_wise_attendance,
"/admin/integrity-reports": profile.can_view_integrity_reports,
  "/admin/beat-results": profile.can_view_integrity_reports,
  "/admin/csr-performance": profile.can_view_csr_performance,
    "/admin/upload": profile.can_view_upload,
    "/admin/project-management": profile.can_view_project_management,
    "/admin/contacts": profile.can_view_contacts,
    "/admin/allocate-data": profile.can_view_allocate_data,
    "/admin/csr-access": profile.can_view_csr_access_control,
    "/admin/data-export": profile.role === "admin",
    "/admin/user-management": profile.can_manage_users,
    "/admin/uploads": profile.can_view_upload_history,
    "/admin/report-publishing": profile.role === "admin",
  };

  return map[item.href] ?? false;
});

  useEffect(() => {
    let isMounted = true;

    const cachedRole =
      typeof window !== "undefined"
        ? sessionStorage.getItem("admin_role_verified")
        : null;

    const cachedName =
      typeof window !== "undefined"
        ? sessionStorage.getItem("admin_full_name")
        : null;

    const cachedEmail =
      typeof window !== "undefined"
        ? sessionStorage.getItem("admin_email")
        : null;

    async function checkAccess() {
      try {
        const {
          data: { user },
        } = await withTimeout(
          supabase.auth.getUser(),
          15_000,
          "Admin access check",
        );

      if (!user) {
        sessionStorage.removeItem("admin_role_verified");
        sessionStorage.removeItem("admin_full_name");
        sessionStorage.removeItem("admin_email");
        if (isMounted) setInitializing(false);
        router.replace("/");
        return;
      }

        const { data, error } = await withTimeout(
          supabase
            .from("profiles")
.select(`
  id,
  role,
  full_name,
  email,
  is_active,
  must_change_password,
  resource_type_access,
  can_view_dashboard,
  can_view_ba_performance,
  can_view_date_wise_integrity,
  can_view_date_wise_attendance,
  can_view_integrity_reports,
  can_view_csr_performance,
  can_view_upload,
  can_view_contacts,
  can_view_allocate_data,
  can_view_csr_access_control,
  can_view_upload_history,
  can_download_reports,
  can_manage_users,
  can_view_project_management,
  can_edit_project_management
 `)
            .eq("id", user.id)
            .single(),
          15_000,
          "Admin profile check",
        );

      if (error || !data) {
        sessionStorage.removeItem("admin_role_verified");
        sessionStorage.removeItem("admin_full_name");
        sessionStorage.removeItem("admin_email");
        if (isMounted) setInitializing(false);
        router.replace("/");
        return;
      }
if (!data.is_active) {
  sessionStorage.removeItem("admin_role_verified");
  sessionStorage.removeItem("admin_full_name");
  sessionStorage.removeItem("admin_email");
  await supabase.auth.signOut();
  router.replace("/");
  return;
}
if (data.must_change_password && !pathname.startsWith("/admin/change-password")) {
  setProfile(data as ProfileRow);
  setInitializing(false);
  router.replace("/admin/change-password");
  return;
}

if (!data.must_change_password && pathname.startsWith("/admin/change-password")) {
  router.replace("/admin");
  return;
}
if (
  data.role !== "admin" &&
  data.role !== "superadmin" &&
  data.role !== "viewer"
) {
  sessionStorage.removeItem("admin_role_verified");
  sessionStorage.removeItem("admin_full_name");
  sessionStorage.removeItem("admin_email");
  router.replace("/csr");
  return;
}

// User Management access control
if (
  pathname.startsWith("/admin/integrity-reports") &&
  data.role !== "superadmin" &&
  !data.can_view_integrity_reports
) {
  router.replace("/admin");
  return;
}
if (
  pathname.startsWith("/admin/beat-results") &&
  data.role !== "superadmin" &&
  !data.can_view_integrity_reports
) {
  router.replace("/admin");
  return;
}

if (pathname.startsWith("/admin/csr-performance") && !data.can_view_csr_performance) {
  router.replace("/admin");
  return;
}
if (pathname.startsWith("/admin/date-wise-integrity") && !data.can_view_date_wise_integrity) {
  router.replace("/admin");
  return;
}
if (pathname.startsWith("/admin/date-wise-attendance") && !data.can_view_date_wise_attendance) {
  router.replace("/admin");
  return;
}
if (pathname.startsWith("/admin/upload") && !data.can_view_upload) {
  router.replace("/admin");
  return;
}

if (pathname.startsWith("/admin/project-management") && data.role !== "superadmin" && !data.can_view_project_management) {
  router.replace("/admin");
  return;
}

if (pathname.startsWith("/admin/contacts") && !data.can_view_contacts) {
  router.replace("/admin");
  return;
}

if (pathname.startsWith("/admin/uploads") && !data.can_view_upload_history) {
  router.replace("/admin");
  return;
}
if (
  pathname.startsWith("/admin/report-publishing") &&
  data.role !== "superadmin" &&
  data.role !== "admin"
) {
  router.replace("/admin");
  return;
}
if (
  pathname.startsWith("/admin/data-export") &&
  data.role !== "superadmin" &&
  data.role !== "admin"
) {
  router.replace("/admin");
  return;
}
      if (!isMounted) return;

      sessionStorage.setItem("admin_role_verified", data.role);
      sessionStorage.setItem("admin_full_name", data.full_name || "Admin User");
      sessionStorage.setItem("admin_email", data.email || "");
      sessionStorage.setItem("admin_resource_type_access", data.resource_type_access || "ALL");
      sessionStorage.setItem("admin_can_manage_users", String(data.can_manage_users));
      sessionStorage.setItem(
  "admin_can_view_integrity_reports",
  String(data.can_view_integrity_reports)
);
      console.log("Loaded admin profile:", data);

      setProfile(data as ProfileRow);
      setInitializing(false);
      } catch (error) {
        if (!isMounted) return;
        console.warn(
          "Admin access check failed:",
          getErrorMessage(error, "Unable to verify admin access."),
        );
        sessionStorage.removeItem("admin_role_verified");
        sessionStorage.removeItem("admin_full_name");
        sessionStorage.removeItem("admin_email");
        setProfile(null);
        setInitializing(false);
        router.replace("/");
      }
    }

    void checkAccess();

    return () => {
      isMounted = false;
    };
  }, [router, supabase]);

  async function handleLogout() {
sessionStorage.removeItem("admin_role_verified");
sessionStorage.removeItem("admin_full_name");
sessionStorage.removeItem("admin_email");
sessionStorage.removeItem("admin_resource_type_access");
sessionStorage.removeItem("admin_can_manage_users");
sessionStorage.removeItem("admin_can_view_integrity_reports");
    await supabase.auth.signOut();
    router.replace("/");
    
  }

  if (initializing) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#f4f7fc]">
        <div className="flex items-center gap-3 rounded-2xl border border-blue-100 bg-white px-5 py-4 shadow-lg shadow-blue-950/5">
          <div className="h-2.5 w-2.5 animate-pulse rounded-full bg-blue-600" />
          <div>
            <div className="text-sm font-bold text-slate-900">Preparing your workspace</div>
            <div className="text-xs text-slate-500">Checking secure admin access…</div>
          </div>
        </div>
      </div>
    );
  }

  return (
     <div className="h-screen overflow-hidden bg-[#f4f7fc] text-slate-900">
      <div className="flex h-full">
<aside
  className={`relative flex h-full flex-col border-r border-white/10 bg-[#091329] text-white shadow-2xl shadow-slate-950/10 transition-all duration-300 ${
    sidebarOpen ? "w-[332px]" : "w-0 overflow-hidden border-r-0"
  }`}
>
 <div className="pointer-events-none absolute inset-x-0 top-0 h-56 bg-gradient-to-b from-blue-600/20 to-transparent" />
 <div className="relative flex items-center justify-between border-b border-white/10 px-5 py-5">
            <div className="flex items-center gap-4">
              <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-2xl border border-white/15 bg-white/10 shadow-lg backdrop-blur">
                <Image
                  src="/user.png"
                  alt="User"
                  width={56}
                  height={56}
                  className="object-cover"
                />
              </div>

              <div className="min-w-0">
                <h2 className="truncate text-[18px] font-black text-white">
                  {profile?.full_name || "Admin User"}
                </h2>
                <p className="truncate text-[12px] text-slate-400">
                  {profile?.email || ""}
                </p>
              </div>
            </div>

            <button
  type="button"
  onClick={() => setSidebarOpen(false)}
   className="rounded-xl p-2 text-slate-300 transition hover:bg-white/10 hover:text-white"
  aria-label="Collapse sidebar"
>
              <ChevronLeft className="h-5 w-5" />
            </button>
          </div>

 <nav className="relative flex-1 overflow-y-auto px-3 py-4">
            <ul className="space-y-2">
              {filteredNavItems.map((item) => {
                const Icon = item.icon;
                const isActive =
                  item.href === "/admin"
                    ? pathname === "/admin"
                    : pathname.startsWith(item.href);

                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className={`flex items-center gap-4 rounded-2xl px-5 py-4 text-[16px] font-medium transition ${
                        isActive
                           ? "border border-blue-300/25 bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] text-white shadow-lg shadow-blue-950/25"
 : "border border-transparent text-slate-300 hover:border-white/5 hover:bg-white/[0.06] hover:text-white"
                      }`}
                    >
                      <Icon className="h-6 w-6" />
                      <span>{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>

 <div className="relative shrink-0 space-y-3 border-t border-white/10 px-4 py-4">
             <div className="text-center text-xs text-slate-500">
              Powered by{" "}
               <span className="font-bold text-slate-300">Shahid Ali</span>
            </div>

            <button
              onClick={handleLogout}
               className="flex w-full items-center gap-3 rounded-2xl border border-red-400/10 bg-red-400/5 px-3 py-3 text-[15px] font-bold text-red-300 transition hover:bg-red-400/10 hover:text-red-200"
            >
               <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-red-300/10 bg-red-400/10 text-red-200">
                <LogOut className="h-5 w-5" />
              </div>
              <span>Logout</span>
            </button>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="border-b border-blue-900/20 bg-gradient-to-r from-slate-950 via-blue-950 to-blue-700 px-7 py-5 text-white shadow-sm">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h1 className="text-[22px] font-bold text-white">
                  Admin Dashboard
                </h1>
                <p className="mt-1 text-[15px] text-blue-100">
                  Overall, Day wise and Resource wise performace dashboard
                </p>
              </div>

             <button
  type="button"
  onClick={() => setSidebarOpen((prev) => !prev)}
className="rounded-xl border border-white/30 bg-white/10 p-3 text-white transition hover:bg-white/20"
  aria-label="Toggle sidebar"
>
  <Menu className="h-6 w-6" />
</button>
            </div>
          </header>

           <main className="flex-1 overflow-y-auto bg-[radial-gradient(circle_at_top_right,rgba(37,99,235,0.08),transparent_28%),#f4f7fc] px-5 py-6 sm:px-7"><div className="mx-auto w-full max-w-[1800px]"><ProjectContextProvider>{children}</ProjectContextProvider></div></main>
        </div>
      </div>
    </div>
  );
}
