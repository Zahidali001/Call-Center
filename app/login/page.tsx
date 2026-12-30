"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Clock3,
  CloudSun,
  Eye,
  EyeOff,
  Headphones,
  LockKeyhole,
  Mail,
  ShieldCheck,
} from "lucide-react";

const supabase = createClient();

type UserRole = "admin" | "csr" | "viewer" | "superadmin";
type WeatherState = { temperature: number; label: string; location: string };

export default function LoginPage() {
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [localTime, setLocalTime] = useState("--:--");
  const [weather, setWeather] = useState<WeatherState | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(true);

  useEffect(() => {
    const updateTime = () => {
        setLocalTime(
        new Intl.DateTimeFormat("en-PK", {
          timeZone: "Asia/Karachi",
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        }).format(new Date())
      );
    };

    updateTime();
    const interval = window.setInterval(updateTime, 30_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    const loadWeather = async (latitude: number, longitude: number, location: string) => {
      try {
        const response = await fetchWithTimeout(
          `/api/weather?latitude=${encodeURIComponent(latitude)}&longitude=${encodeURIComponent(longitude)}`,
          { signal: controller.signal },
          3_000,
        );
        if (!response.ok) return;

        const payload = await response.json();
        const code = Number(payload?.weather_code);
        const temperature = Number(payload?.temperature);
        if (!Number.isFinite(code) || !Number.isFinite(temperature)) return;

        setWeather({ temperature, label: weatherLabel(code), location });
      } catch {
        // Weather is supplementary; login remains available if it cannot load.
        setWeather(null);
      } finally {
        setWeatherLoading(false);
      }
    };

    const timeout = window.setTimeout(() => controller.abort(), 3_000);
    void loadWeather(31.5204, 74.3587, "Lahore");

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  const handleLogin = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setErrorMessage("");

    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (signInError) {
        setErrorMessage(signInError.message);
        return;
      }

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError || !user) {
        setErrorMessage("Unable to fetch logged-in user.");
        return;
      }

      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select(`
          role,
          resource_type_access,
          can_view_integrity_reports
        `)
        .eq("id", user.id)
        .single();

      if (profileError || !profile) {
        setErrorMessage("Unable to fetch user profile.");
        return;
      }

      const role = profile.role as UserRole;

      sessionStorage.setItem(
        "admin_can_view_integrity_reports",
        String(profile.can_view_integrity_reports)
      );

      sessionStorage.setItem(
        "admin_resource_type_access",
        String(profile.resource_type_access || "ALL")
      );

      sessionStorage.setItem("admin_role_verified", role);

      if (role === "superadmin" || role === "admin" || role === "viewer") {
        router.replace("/admin");
        router.refresh();
        return;
      }

      if (role === "csr") {
        router.replace("/csr");
        router.refresh();
        return;
      }

      setErrorMessage("No valid role assigned to this account.");
    } catch (error) {
      console.error("Login failed:", error);
      setErrorMessage("Something went wrong during login.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="relative min-h-screen overflow-hidden bg-[#f4f7fc] px-4 py-6 sm:px-6 lg:px-8">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[52%] bg-gradient-to-br from-[#07112f] via-[#102c72] to-[#1757ea]" />
      <div className="pointer-events-none absolute left-[8%] top-[8%] h-64 w-64 rounded-full bg-blue-400/20 blur-3xl" />
      <div className="pointer-events-none absolute right-[5%] top-[18%] h-72 w-72 rounded-full bg-cyan-300/15 blur-3xl" />

      <div className="relative mx-auto flex min-h-[calc(100vh-3rem)] max-w-6xl items-center justify-center">
        <div className="grid w-full overflow-hidden rounded-[2rem] border border-white/30 bg-white shadow-[0_30px_90px_rgba(15,23,42,0.22)] lg:grid-cols-[1.08fr_.92fr]">
          <section className="relative hidden overflow-hidden bg-gradient-to-br from-[#091432] via-[#123277] to-[#1e5cf0] p-10 text-white lg:flex lg:min-h-[650px] lg:flex-col lg:justify-between xl:p-12">
            <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full border border-white/10 bg-white/5" />
            <div className="pointer-events-none absolute -bottom-32 -left-20 h-80 w-80 rounded-full border border-white/10 bg-white/5" />

            <div className="relative">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/20 bg-white/10 shadow-lg shadow-blue-950/20 backdrop-blur">
                  <Headphones className="h-6 w-6" />
                </div>
                <div>
                  <div className="text-sm font-extrabold tracking-wide">CALL CENTER SYSTEM</div>
                  <div className="text-xs text-blue-200">Integrity • Allocation • Performance</div>
                </div>
              </div>

              <div className="mt-14 max-w-xl">
                   <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-[0.16em] text-blue-100">
                   <Activity className="h-3.5 w-3.5" /> Integrity &amp; Verification Workspace
                  </div>
                  <h1 className="mt-5 text-4xl font-black leading-[1.08] tracking-tight xl:text-5xl">
                    One trusted view of verification and performance.
                  </h1>
                  <p className="mt-5 max-w-lg text-sm leading-7 text-blue-100/90 xl:text-base">
                    Unify integrity checks, customer verification, and resource performance insights in one secure workspace.
                  </p>
               </div>

               <div className="mt-10 grid gap-3 sm:grid-cols-2">
                 <Feature icon={<ShieldCheck className="h-5 w-5" />} title="Integrity & verification" text="See outcomes, exceptions and data quality in one place." />
                 <Feature icon={<BarChart3 className="h-5 w-5" />} title="Built for every role" text="Support daily operations and management decisions with trusted data." />
               </div>
             </div>

             <div className="relative flex items-center justify-between rounded-2xl border border-white/15 bg-white/10 px-5 py-4 backdrop-blur-sm">
               <div>
                 <div className="text-xs font-bold uppercase tracking-[0.12em] text-blue-200">Secure access</div>
                 <div className="mt-1 text-sm font-semibold text-white">Role-based access keeps every team focused on the results they own.</div>
               </div>
               <CheckCircle2 className="h-6 w-6 text-blue-200" />
            </div>
          </section>

          <section className="flex min-h-[650px] items-center bg-white px-6 py-10 sm:px-10 lg:px-12 xl:px-14">
            <div className="mx-auto w-full max-w-md">
              <div className="mb-8">
                <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#10265f] to-[#1b5cf0] text-white shadow-lg shadow-blue-200 lg:hidden">
                  <Headphones className="h-7 w-7" />
                </div>
                <div className="text-xs font-extrabold uppercase tracking-[0.16em] text-blue-600">Secure Sign In</div>
                <h2 className="mt-2 text-3xl font-black tracking-tight text-slate-950 sm:text-[36px]">Welcome back</h2>
                <p className="mt-2 text-sm leading-6 text-slate-500">
                  Enter your credentials to continue to your assigned workspace.
                </p>
              </div>

              <form onSubmit={handleLogin} className="space-y-5">
                <div>
                   <label htmlFor="login-email" className="mb-2 block text-xs font-extrabold uppercase tracking-[0.1em] text-slate-500">Email address</label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
                    <input
                      id="login-email"
                      name="email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@company.com"
                      autoComplete="email"
                      className="h-[60px] w-full rounded-2xl border border-slate-200 bg-slate-50 py-3.5 pl-12 pr-4 text-base font-medium text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                      required
                    />
                  </div>
                </div>

                <div>
                   <label htmlFor="login-password" className="mb-2 block text-xs font-extrabold uppercase tracking-[0.1em] text-slate-500">Password</label>
                  <div className="relative">
                    <LockKeyhole className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
                    <input
                      id="login-password"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      className="h-[60px] w-full rounded-2xl border border-slate-200 bg-slate-50 py-3.5 pl-12 pr-12 text-base font-medium text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                      required
                    />
               <button
                      type="button"
                      onClick={() => setShowPassword((visible) => !visible)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 transition hover:text-blue-600"
                    >
                      {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                    </button>
                  </div>
                </div>

                {errorMessage ? (
                  <div className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
                    <div className="mt-0.5 h-2 w-2 shrink-0 rounded-full bg-red-500" />
                    <span>{errorMessage}</span>
                  </div>
                ) : null}

                <button
                  type="submit"
                  disabled={loading}
                  className="flex h-[52px] w-full items-center justify-center rounded-2xl bg-gradient-to-r from-[#101d43] to-[#1759ec] px-4 text-sm font-extrabold text-white shadow-lg shadow-blue-200 transition hover:-translate-y-0.5 hover:shadow-xl hover:shadow-blue-200 disabled:cursor-not-allowed disabled:translate-y-0 disabled:opacity-60"
                >
                 {loading ? "Signing in…" : "Sign in to workspace"}
               </button>
              </form>

              <div className="mt-6 grid grid-cols-2 gap-3">
                <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-3">
                  <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.12em] text-slate-400">
                    <Clock3 className="h-3.5 w-3.5 text-blue-500" /> Pakistan time
                  </div>
                  <div className="mt-2 text-sm font-extrabold text-slate-800">{localTime}</div>
                  <div className="mt-0.5 text-[11px] text-slate-400">Pakistan Standard Time</div>
                </div>
                <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-3">
                  <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.12em] text-slate-400">
                    <CloudSun className="h-3.5 w-3.5 text-blue-500" /> Lahore weather
                  </div>
                  <div className="mt-2 text-sm font-extrabold text-slate-800">
                    {weatherLoading ? "Loading…" : weather ? `${Math.round(weather.temperature)}°C` : "Unavailable"}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-slate-400">
                    {weatherLoading ? "Checking Lahore conditions" : weather ? `${weather.location} · ${weather.label}` : "Lahore conditions unavailable"}
                  </div>
                </div>
              </div>

              <div className="mt-8 border-t border-slate-100 pt-6 text-center">
                <div className="inline-flex items-center gap-2 text-xs text-slate-400">
                  <ShieldCheck className="h-4 w-4 text-blue-500" />
                  Protected role-based access
                </div>
                <p className="mt-3 text-[11px] text-slate-400">
                  Powered by <span className="font-bold text-slate-600">Shahid Ali</span>
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

function weatherLabel(code: number) {
  if (code === 0) return "Clear sky";
  if ([1, 2, 3].includes(code)) return "Partly cloudy";
  if ([45, 48].includes(code)) return "Foggy";
  if ([51, 53, 55, 56, 57].includes(code)) return "Drizzle";
  if ([61, 63, 65, 66, 67].includes(code)) return "Rain";
  if ([71, 73, 75, 77].includes(code)) return "Snow";
  if ([80, 81, 82].includes(code)) return "Rain showers";
  if ([85, 86].includes(code)) return "Snow showers";
  if ([95, 96, 99].includes(code)) return "Thunderstorm";
  return "Current conditions";
}

function Feature({
  icon,
  title,
  text,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
}) {
  return (
    <div className="rounded-2xl border border-white/15 bg-white/10 p-4 backdrop-blur-sm">
      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-blue-100">{icon}</div>
      <div className="mt-3 text-sm font-extrabold">{title}</div>
      <div className="mt-1 text-xs leading-5 text-blue-100/80">{text}</div>
    </div>
  );
}
