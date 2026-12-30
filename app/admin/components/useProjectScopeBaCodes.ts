"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/request-timeout";
import { useProjectContext } from "./ProjectContext";

type Options = {
  dateFrom?: string | null;
  dateTo?: string | null;
};

export function useProjectScopeBaCodes(options: Options = {}) {
  const supabase = useMemo(() => createClient(), []);
  const { loading: contextLoading, selection } = useProjectContext();
  const [baCodes, setBaCodes] = useState<string[]>([]);
  const [selectedScopeIds, setSelectedScopeIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [resolvedScopeKey, setResolvedScopeKey] = useState("");

  const active = Boolean(selection.phaseCode || selection.territoryCode || selection.resourceTypeCode);
  const scopeKey = useMemo(
    () =>
      [
        selection.phaseCode ?? "",
        selection.territoryCode ?? "",
        selection.resourceTypeCode ?? "",
        options.dateFrom ?? "",
        options.dateTo ?? "",
      ].join("|"),
    [
      selection.phaseCode,
      selection.territoryCode,
      selection.resourceTypeCode,
      options.dateFrom,
      options.dateTo,
    ]
  );
  const ready =
    !contextLoading && !loading && resolvedScopeKey === scopeKey;

  useEffect(() => {
    let mounted = true;
    if (contextLoading) {
      setResolvedScopeKey("");
      return;
    }
    if (!options.dateFrom || !options.dateTo) {
      setBaCodes([]);
      setSelectedScopeIds([]);
      setLoading(false);
      setError("");
      setResolvedScopeKey(scopeKey);
      return;
    }
    if (!active) {
      setBaCodes([]);
      setSelectedScopeIds([]);
      setLoading(false);
      setError("");
      setResolvedScopeKey(scopeKey);
      return;
    }

    (async () => {
      setLoading(true);
      setError("");
      setResolvedScopeKey("");
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token) throw new Error("Session not available.");

        const params = new URLSearchParams();
        if (selection.phaseCode) params.set("phaseCode", selection.phaseCode);
        if (selection.territoryCode) params.set("territoryCode", selection.territoryCode);
        if (selection.resourceTypeCode) params.set("resourceTypeCode", selection.resourceTypeCode);
        if (options.dateFrom) params.set("dateFrom", options.dateFrom);
        if (options.dateTo) params.set("dateTo", options.dateTo);

        const response = await fetchWithTimeout(`/api/admin/project-scope-ba-codes?${params.toString()}`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: "no-store",
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Unable to resolve project scope.");
        if (!mounted) return;
        setBaCodes(Array.isArray(payload.baCodes) ? payload.baCodes : []);
        setSelectedScopeIds(Array.isArray(payload.scopeIds) ? payload.scopeIds : []);
        setResolvedScopeKey(scopeKey);
      } catch (err: any) {
        if (!mounted) return;
        setBaCodes([]);
        setSelectedScopeIds([]);
        setError(err?.message || "Unable to resolve project scope.");
        setResolvedScopeKey(scopeKey);
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    return () => { mounted = false; };
  }, [
    active,
    contextLoading,
    selection.phaseCode,
    selection.territoryCode,
    selection.resourceTypeCode,
    options.dateFrom,
    options.dateTo,
    scopeKey,
    supabase,
  ]);

  return { active, loading, ready, baCodes, selectedScopeIds, error };
}

export function intersectBaCodes(manual: string[], scoped: string[], scopedActive: boolean) {
  if (!scopedActive) return manual;
  if (manual.length === 0) return scoped;
  const allowed = new Set(scoped);
  return manual.filter((code) => allowed.has(code));
}
