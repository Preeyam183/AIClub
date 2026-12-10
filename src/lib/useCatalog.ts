import { useCallback, useEffect, useMemo, useState } from 'react';
import { demoCatalog, fetchImportedCatalog } from './catalog';
import type { ImportedListing } from './catalog';
import { isDemo } from './supabase';

export function useCatalog(enabled = true) {
  const [rows, setRows] = useState<ImportedListing[]>(isDemo ? demoCatalog : []);
  const [loading, setLoading] = useState(!isDemo);
  const [error, setError] = useState(false);
  const [request, setRequest] = useState(0);

  useEffect(() => {
    if (isDemo || !enabled) return;
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    void fetchImportedCatalog(controller.signal).then(result => {
      if (!controller.signal.aborted) setRows(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [enabled, request]);

  // The same object until something changes: Layout passes it to every page through <Outlet context>, so a
  // new one each render would re-render the page (and all its cards) whenever Layout does, e.g. opening sign-in.
  const retry = useCallback(() => setRequest(value => value + 1), []);
  return useMemo(() => ({ rows, loading, error, retry }), [rows, loading, error, retry]);
}
