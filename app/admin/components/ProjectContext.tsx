"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";

type Dimension = { id: string; code: string; name: string; display_order: number };
type Scope = { id: string; phase_id: string; territory_id: string; resource_type_id: string; is_active: boolean };
type Selection = { phaseCode: string | null; territoryCode: string | null; resourceTypeCode: string | null };
type ProjectContextValue = {
  loading: boolean;
  phases: Dimension[];
  territories: Dimension[];
  resourceTypes: Dimension[];
  scopes: Scope[];
  selection: Selection;
  setPhaseCode: (code: string | null) => void;
  setTerritoryCode: (code: string | null) => void;
  setResourceTypeCode: (code: string | null) => void;
  reset: () => void;
};

const ProjectContext = createContext<ProjectContextValue | null>(null);
const EMPTY: Selection = { phaseCode: null, territoryCode: null, resourceTypeCode: null };

export function ProjectContextProvider({ children }: { children: React.ReactNode }) {
  const supabase = useMemo(() => createClient(), []);
  const [loading, setLoading] = useState(true);
  const [phases, setPhases] = useState<Dimension[]>([]);
  const [territories, setTerritories] = useState<Dimension[]>([]);
  const [resourceTypes, setResourceTypes] = useState<Dimension[]>([]);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [selection, setSelection] = useState<Selection>(EMPTY);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token) return;
        const r = await fetchWithTimeout("/api/admin/project-context", {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: "no-store",
        }).catch(() => null);

        if (r?.ok) {
          const data = await r.json().catch(() => ({}));
          if (!mounted) return;
          setPhases(data.phases ?? []);
          setTerritories(data.territories ?? []);
          setResourceTypes(data.resourceTypes ?? []);
          setScopes(data.scopes ?? []);
          return;
        }

        // Development-safe fallback. This also keeps the filter bar usable if a
        // stale Turbopack route manifest temporarily returns 404 for the API route.
        const [phaseResult, territoryResult, resourceResult, scopeResult] = await Promise.all([
          supabase.from("project_phases").select("id, code, name, display_order").order("display_order"),
          supabase.from("territories").select("id, code, name, display_order").order("display_order"),
          supabase.from("resource_types").select("id, code, name, display_order").order("display_order"),
          supabase.from("project_scopes").select("id, phase_id, territory_id, resource_type_id, is_active"),
        ]);

        if (!mounted) return;
        if (!phaseResult.error) setPhases((phaseResult.data ?? []) as Dimension[]);
        if (!territoryResult.error) setTerritories((territoryResult.data ?? []) as Dimension[]);
        if (!resourceResult.error) setResourceTypes((resourceResult.data ?? []) as Dimension[]);
        if (!scopeResult.error) setScopes((scopeResult.data ?? []) as Scope[]);
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, [supabase]);

  const value = useMemo<ProjectContextValue>(() => ({
    loading,
    phases,
    territories,
    resourceTypes,
    scopes,
    selection,
    setPhaseCode: phaseCode => setSelection(s => {
      if (!phaseCode) return { ...s, phaseCode: null };

      const phaseId = phases.find(x => x.code === phaseCode)?.id;
      if (!phaseId || !s.territoryCode) return { ...s, phaseCode };

      const territoryId = territories.find(x => x.code === s.territoryCode)?.id;
      const territoryStillValid = scopes.some(scope =>
        scope.is_active !== false && scope.phase_id === phaseId && scope.territory_id === territoryId
      );

      return territoryStillValid
        ? { ...s, phaseCode }
        : { ...s, phaseCode, territoryCode: null };
    }),
    setTerritoryCode: territoryCode => setSelection(s => {
      if (!territoryCode) return { ...s, territoryCode: null };

      const territoryId = territories.find(x => x.code === territoryCode)?.id;
      if (!territoryId) return { ...s, territoryCode };

      const phaseIds = Array.from(new Set(
        scopes
          .filter(scope => scope.is_active !== false && scope.territory_id === territoryId)
          .map(scope => scope.phase_id)
      ));

      const selectedPhaseId = s.phaseCode
        ? phases.find(x => x.code === s.phaseCode)?.id
        : null;

      // Keep the selected phase when it genuinely contains this territory.
      if (selectedPhaseId && phaseIds.includes(selectedPhaseId)) {
        return { ...s, territoryCode };
      }

      // If Project Management maps this territory to one phase, select it automatically.
      if (phaseIds.length === 1) {
        const phaseCode = phases.find(x => x.id === phaseIds[0])?.code ?? null;
        return { ...s, territoryCode, phaseCode };
      }

      // Multiple valid phases: territory can still be selected, but do not guess a phase.
      return { ...s, territoryCode, phaseCode: null };
    }),
    setResourceTypeCode: resourceTypeCode => setSelection(s => ({ ...s, resourceTypeCode })),
    reset: () => setSelection(EMPTY),
  }), [loading, phases, territories, resourceTypes, scopes, selection]);

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

export function useProjectContext() {
  const ctx = useContext(ProjectContext);
  if (!ctx) throw new Error("useProjectContext must be used inside ProjectContextProvider");
  return ctx;
}
