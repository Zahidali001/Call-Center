"use client";

import { useMemo } from "react";
import { useProjectContext } from "./ProjectContext";

function Pill({ active, children, onClick }: { active: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group relative inline-flex h-9 items-center justify-center whitespace-nowrap rounded-full border px-4 text-[13px] font-bold transition-all duration-150 ${
        active
           ? "border-[#101d43] bg-gradient-to-r from-[#101d43] via-[#123b85] to-[#1759ec] text-white shadow-[0_7px_18px_rgba(16,29,67,0.24)]"
           : "border-blue-100 bg-gradient-to-b from-white to-blue-50/80 text-[#34445f] shadow-sm hover:border-blue-300 hover:from-blue-50 hover:to-blue-100/70 hover:text-blue-800"
      }`}
    >
      {active ? <span className="mr-2 h-1.5 w-1.5 rounded-full bg-[#4f8cff] ring-2 ring-white/20" /> : null}
      {children}
    </button>
  );
}

function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
     <span className="mr-1 whitespace-nowrap text-[9px] font-black uppercase tracking-[0.18em] text-[#49658f]">
      {children}
    </span>
  );
}

export function ProjectFilterBar({ showResource = true, className = "" }: { showResource?: boolean; className?: string }) {
  const {
    loading,
    phases,
    territories,
    resourceTypes,
    scopes,
    selection,
    setPhaseCode,
    setTerritoryCode,
    setResourceTypeCode,
    reset,
  } = useProjectContext();

  const validTerritoryIds = useMemo(() => {
    if (!selection.phaseCode) return null;
    const phaseId = phases.find((x) => x.code === selection.phaseCode)?.id;
    if (!phaseId) return null;
    return new Set(scopes.filter((s) => s.is_active !== false && s.phase_id === phaseId).map((s) => s.territory_id));
  }, [selection.phaseCode, phases, scopes]);

  if (loading) return <div className={`h-14 animate-pulse rounded-2xl border border-blue-100 bg-white ${className}`} />;
  const general = !selection.phaseCode && !selection.territoryCode && !selection.resourceTypeCode;

  return (
    <div className={`relative z-30 overflow-visible rounded-[18px] border border-blue-100 bg-gradient-to-r from-white via-white to-blue-50/70 px-3 py-2 shadow-[0_8px_22px_rgba(28,65,125,0.08)] ${className}`}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2.5">
         <div className="flex items-center gap-1.5 rounded-2xl border border-blue-100 bg-white/75 p-1.5 shadow-sm">
          <GroupLabel>View</GroupLabel>
          <Pill active={general} onClick={reset}>General</Pill>
        </div>

         <div className="hidden h-7 w-px bg-blue-200 lg:block" />
         <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-blue-100 bg-white/75 p-1.5 shadow-sm">
          <GroupLabel>Phase</GroupLabel>
          {phases.map((x) => (
            <Pill key={x.id} active={selection.phaseCode === x.code} onClick={() => setPhaseCode(selection.phaseCode === x.code ? null : x.code)}>
              {x.name}
            </Pill>
          ))}
        </div>

         <div className="hidden h-7 w-px bg-blue-200 lg:block" />
         <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-blue-100 bg-white/75 p-1.5 shadow-sm">
          <GroupLabel>Territory</GroupLabel>
          {territories.map((x) => {
            const relevant = !validTerritoryIds || validTerritoryIds.has(x.id) || selection.territoryCode === x.code;
            return (
              <div key={x.id} className={relevant ? "" : "opacity-35"}>
                <Pill active={selection.territoryCode === x.code} onClick={() => setTerritoryCode(selection.territoryCode === x.code ? null : x.code)}>
                  {x.name}
                </Pill>
              </div>
            );
          })}
        </div>

        {showResource && (
          <>
             <div className="hidden h-7 w-px bg-blue-200 lg:block" />
             <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-blue-100 bg-white/75 p-1.5 shadow-sm">
              <GroupLabel>Resource</GroupLabel>
              {resourceTypes.map((x) => (
                <Pill key={x.id} active={selection.resourceTypeCode === x.code} onClick={() => setResourceTypeCode(selection.resourceTypeCode === x.code ? null : x.code)}>
                  {x.name}
                </Pill>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
