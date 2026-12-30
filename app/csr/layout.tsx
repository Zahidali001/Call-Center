"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { getErrorMessage, withTimeout } from "@/lib/request-timeout";
import {
  BarChart3,
  Users,
  FileText,
  LogOut,
  Menu,
  ChevronLeft,
  ChevronRight,
  Headphones,
  Sparkles,
  ShieldCheck,
} from "lucide-react";

type Profile = {
  id: string;
  role: string;
  full_name?: string | null;
  email?: string | null;
};

const navItems = [
  { label: "Dashboard", href: "/csr", icon: BarChart3, caption: "Today at a glance" },
  { label: "My Contacts", href: "/csr/contacts", icon: Users, caption: "Call & verify contacts" },
  { label: "BA Summary", href: "/csr/ba-summary", icon: FileText, caption: "Your BA performance" },
];

function getInitials(name?: string | null) {
  const parts = (name || "CSR User").trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "CS";
}

function getPageMeta(pathname: string) {
  if (pathname.startsWith("/csr/contacts")) {
    return { title: "My Contacts", subtitle: "Work through your assigned contacts and keep every interaction updated." };
  }
  if (pathname.startsWith("/csr/ba-summary")) {
    return { title: "BA Summary", subtitle: "Review your assigned BA workload and calling progress." };
  }
  return { title: "CSR Workspace", subtitle: "Your daily calling, verification and performance workspace." };
}

export default function CSRLayout({ children }: { children: React.ReactNode }) {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const pathname = usePathname();

  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  useEffect(() => {
    let isMounted = true;

    const cachedRole = typeof window !== "undefined" ? sessionStorage.getItem("csr_role_verified") : null;
    const cachedName = typeof window !== "undefined" ? sessionStorage.getItem("csr_full_name") : null;
    const cachedEmail = typeof window !== "undefined" ? sessionStorage.getItem("csr_email") : null;

    if (cachedRole === "csr") {
      setProfile({ id: "", role: "csr", full_name: cachedName || "CSR User", email: cachedEmail || "" });
      setLoading(false);
    }

    const checkAccess = async () => {
      try {
      const { data: { user } } = await withTimeout(
        supabase.auth.getUser(),
        15_000,
        "CSR access check",
      );

      if (!user) {
        sessionStorage.clear();
        if (isMounted) setLoading(false);
        router.replace("/");
        return;
      }

      const { data: profileData, error } = await withTimeout(
        supabase
          .from("profiles")
          .select("id, role, full_name, email")
          .eq("id", user.id)
          .single(),
        15_000,
        "CSR profile check",
      );

      if (error || !profileData) {
        sessionStorage.clear();
        if (isMounted) setLoading(false);
        router.replace("/");
        return;
      }

      if (profileData.role !== "csr") {
        sessionStorage.clear();
        if (isMounted) setLoading(false);
        router.replace("/admin");
        return;
      }

      if (!isMounted) return;

      sessionStorage.setItem("csr_role_verified", "csr");
      sessionStorage.setItem("csr_full_name", profileData.full_name || "CSR User");
      sessionStorage.setItem("csr_email", profileData.email || "");

      setProfile(profileData);
      setLoading(false);
      } catch (error) {
        if (!isMounted) return;
        console.warn(
          "CSR access check failed:",
          getErrorMessage(error, "Unable to verify CSR access."),
        );
        sessionStorage.clear();
        setProfile(null);
        setLoading(false);
        router.replace("/");
      }
    };

    void checkAccess();
    return () => { isMounted = false; };
  }, [router, supabase]);

  const handleLogout = async () => {
    sessionStorage.clear();
    await supabase.auth.signOut();
    router.replace("/");
  };

  const pageMeta = getPageMeta(pathname);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#f4f7fc]">
        <div className="flex items-center gap-3 rounded-2xl border border-blue-100 bg-white px-5 py-4 shadow-lg shadow-blue-950/5">
          <div className="h-2.5 w-2.5 animate-pulse rounded-full bg-blue-600" />
          <div>
            <div className="text-sm font-bold text-slate-900">Preparing your workspace</div>
            <div className="text-xs text-slate-500">Checking secure CSR access…</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen overflow-hidden bg-[#f4f7fc] text-slate-900">
      <div className="flex h-full">
        <aside className={`relative flex h-full shrink-0 flex-col border-r border-slate-800/70 bg-[#091329] text-white shadow-2xl shadow-slate-950/10 transition-all duration-300 ${sidebarOpen ? "w-[292px]" : "w-[82px]"}`}>
          <div className="pointer-events-none absolute inset-x-0 top-0 h-56 bg-gradient-to-b from-blue-600/20 to-transparent" />

          <div className={`relative flex h-[86px] items-center border-b border-white/10 ${sidebarOpen ? "justify-between px-5" : "justify-center px-3"}`}>
            <div className="flex items-center gap-3 overflow-hidden">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-white/15 bg-white/10 shadow-lg backdrop-blur">
                <Headphones className="h-5 w-5 text-blue-200" />
              </div>
              {sidebarOpen ? (
                <div className="min-w-0">
                  <div className="truncate text-sm font-black tracking-wide">CALL CENTER</div>
                  <div className="mt-0.5 text-[10px] font-bold uppercase tracking-[0.15em] text-blue-300">CSR Operations</div>
                </div>
              ) : null}
            </div>
            {sidebarOpen ? (
              <button type="button" onClick={() => setSidebarOpen(false)} className="rounded-xl p-2 text-slate-300 transition hover:bg-white/10 hover:text-white" aria-label="Collapse sidebar">
                <ChevronLeft className="h-4 w-4" />
              </button>
            ) : null}
          </div>

          <div className={`relative ${sidebarOpen ? "px-4 py-5" : "px-3 py-5"}`}>
            <div className={`border border-white/10 bg-white/[0.06] ${sidebarOpen ? "rounded-3xl p-4" : "rounded-2xl p-2"}`}>
              <div className={`flex items-center ${sidebarOpen ? "gap-3" : "justify-center"}`}>
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-500 to-cyan-400 text-sm font-black text-white shadow-lg shadow-blue-950/30">
                  {getInitials(profile?.full_name)}
                </div>
                {sidebarOpen ? (
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-bold text-white">{profile?.full_name || "CSR User"}</div>
                    <div className="mt-0.5 truncate text-[11px] text-slate-400">{profile?.email || "CSR account"}</div>
                  </div>
                ) : null}
              </div>
              {sidebarOpen ? (
                <div className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-400/10 px-3 py-2 text-[11px] font-bold text-emerald-300">
                  <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,.9)]" />
                  Secure session active
                </div>
              ) : null}
            </div>
          </div>

          <nav className={`relative flex-1 overflow-y-auto ${sidebarOpen ? "px-3" : "px-2"}`}>
            {sidebarOpen ? <div className="mb-2 px-3 text-[10px] font-extrabold uppercase tracking-[0.18em] text-slate-500">Workspace</div> : null}
            <ul className="space-y-2">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = item.href === "/csr" ? pathname === "/csr" : pathname.startsWith(item.href);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      title={!sidebarOpen ? item.label : undefined}
                       className={`group flex items-center rounded-2xl border transition-all ${sidebarOpen ? "gap-3 px-3.5 py-3" : "justify-center px-2 py-3"} ${isActive ? "border-blue-300/25 bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] text-white shadow-lg shadow-blue-950/25" : "border-transparent text-slate-300 hover:border-white/5 hover:bg-white/[0.06] hover:text-white"}`}
                    >
                      <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${isActive ? "bg-white/15" : "bg-white/[0.04] group-hover:bg-white/[0.08]"}`}>
                        <Icon className="h-5 w-5" />
                      </div>
                      {sidebarOpen ? (
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-bold">{item.label}</div>
                          <div className={`mt-0.5 truncate text-[10px] ${isActive ? "text-blue-100" : "text-slate-500"}`}>{item.caption}</div>
                        </div>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>

          <div className={`relative border-t border-white/10 ${sidebarOpen ? "p-4" : "p-3"}`}>
            {sidebarOpen ? (
              <div className="mb-3 flex items-center gap-2 rounded-2xl border border-blue-400/10 bg-blue-400/5 px-3 py-3 text-[11px] leading-4 text-slate-400">
                <ShieldCheck className="h-4 w-4 shrink-0 text-blue-300" />
                Your access is limited to assigned CSR data.
              </div>
            ) : null}
            <button onClick={handleLogout} title="Logout" className={`flex w-full items-center rounded-2xl border border-red-400/10 bg-red-400/5 text-red-300 transition hover:bg-red-400/10 hover:text-red-200 ${sidebarOpen ? "gap-3 px-3 py-3" : "justify-center px-2 py-3"}`}>
              <LogOut className="h-5 w-5" />
              {sidebarOpen ? <span className="text-sm font-bold">Logout</span> : null}
            </button>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="relative shrink-0 overflow-hidden border-b border-blue-950/10 bg-gradient-to-r from-[#0b1735] via-[#102d70] to-[#1760ef] px-5 py-4 text-white shadow-sm sm:px-7">
            <div className="pointer-events-none absolute -right-16 -top-24 h-56 w-56 rounded-full border border-white/10 bg-white/5" />
            <div className="relative flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3">
                {!sidebarOpen ? (
                  <button type="button" onClick={() => setSidebarOpen(true)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white transition hover:bg-white/20" aria-label="Expand sidebar">
                    <ChevronRight className="h-5 w-5" />
                  </button>
                ) : null}
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.16em] text-blue-200">
                    <Sparkles className="h-3.5 w-3.5" /> CSR Portal
                  </div>
                  <h1 className="mt-0.5 truncate text-xl font-black tracking-tight sm:text-2xl">{pageMeta.title}</h1>
                  <p className="mt-0.5 hidden truncate text-xs text-blue-100/80 sm:block">{pageMeta.subtitle}</p>
                </div>
              </div>

              <button type="button" onClick={() => setSidebarOpen((prev) => !prev)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white transition hover:bg-white/20" aria-label="Toggle sidebar">
                <Menu className="h-5 w-5" />
              </button>
            </div>
          </header>

          <main className="flex-1 overflow-y-auto bg-[radial-gradient(circle_at_top_right,rgba(37,99,235,0.07),transparent_28%),#f4f7fc] px-4 py-5 sm:px-6 lg:px-7">
            <div className="mx-auto w-full max-w-[1800px]">{children}</div>
          </main>
        </div>
      </div>
    </div>
  );
}
