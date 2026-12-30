"use client";

import { Loader2, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";

type Props = {
  open: boolean;
  title?: string;
  detail?: string;
};

export function LoadingProgressOverlay({
  open,
  title = "Loading data",
  detail = "Retrieving the latest records and preparing your view...",
}: Props) {
  const [percent, setPercent] = useState(10);

  useEffect(() => {
    if (!open) {
      setPercent(10);
      return;
    }

    setPercent(12);
    const timer = window.setInterval(() => {
      setPercent((current) => {
        if (current >= 92) return current;
        if (current < 45) return Math.min(92, current + 8);
        if (current < 75) return Math.min(92, current + 4);
        return Math.min(92, current + 1);
      });
    }, 350);

    return () => window.clearInterval(timer);
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#07132f]/45 px-4 backdrop-blur-md" role="status" aria-live="polite">
      <div className="relative w-full max-w-[430px] overflow-hidden rounded-[30px] border border-white/70 bg-[#f8fbff] shadow-[0_24px_80px_rgba(15,28,56,0.28)]">
        <div className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-cyan-300/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-16 h-48 w-48 rounded-full bg-blue-500/15 blur-3xl" />
        <div className="relative overflow-hidden bg-gradient-to-br from-[#0b1735] via-[#123b85] to-[#1759ec] px-6 py-6 text-white">
          <div className="absolute -right-12 -top-16 h-40 w-40 rounded-full border border-white/10 bg-white/5" />
          <div className="relative flex items-center gap-4">
            <div className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-white/20 bg-white/12 shadow-lg shadow-blue-950/25">
              <Loader2 className="h-6 w-6 animate-spin" />
              <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-cyan-300 text-[#0b1735] shadow-lg">
                <Sparkles className="h-3 w-3" />
              </span>
            </div>
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-blue-200">Just a moment</p>
              <h2 className="mt-1 text-xl font-black tracking-tight">{title}</h2>
            </div>
          </div>
        </div>
        <div className="relative space-y-5 px-6 py-6">
          <div className="flex items-center justify-between text-xs font-extrabold text-[#34445f]">
            <span>Preparing your workspace</span>
            <span className="text-blue-700">{percent}%</span>
          </div>
          <div className="h-3 overflow-hidden rounded-full bg-blue-100/80 p-0.5">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] transition-[width] duration-300 ease-out"
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className="text-sm leading-6 text-slate-600">{detail}</p>
          <div className="flex items-center gap-2 rounded-2xl border border-blue-100 bg-blue-50/70 px-3.5 py-3 text-xs font-semibold text-blue-800">
            <span className="h-2 w-2 animate-pulse rounded-full bg-blue-600" />
            Your workspace will be ready shortly.
          </div>
        </div>
      </div>
    </div>
  );
}
