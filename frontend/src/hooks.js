import { useCallback, useEffect, useRef, useState } from "react";
import { api, blobUrl } from "./api";

/** GET a path. Keeps the previous data on screen while a new path loads, cancels stale requests, no setState after unmount. */
export function useFetch(path, { enabled = true } = {}) {
  const [s, set] = useState({ data: null, error: null, loading: !!(enabled && path) });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled || !path) { set({ data: null, error: null, loading: false }); return; }
    const c = new AbortController();
    set((p) => ({ ...p, loading: true, error: null }));
    api.get(path, { signal: c.signal })
      .then((data) => set({ data, error: null, loading: false }))
      .catch((e) => { if (!c.signal.aborted) set((p) => ({ ...p, error: e, loading: false })); });
    return () => c.abort();
  }, [path, enabled, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  const setData = useCallback((f) => set((p) => ({ ...p, data: typeof f === "function" ? f(p.data) : f })), []);
  return { ...s, reload, setData };
}

/** Authenticated image -> object URL (cached). */
export function useBlobUrl(path) {
  const [s, set] = useState({ url: null, failed: false });
  useEffect(() => {
    let live = true;
    set({ url: null, failed: false });
    if (path) blobUrl(path).then((url) => live && set({ url, failed: false })).catch(() => live && set({ url: null, failed: true }));
    return () => { live = false; };
  }, [path]);
  return s;
}

/** Run an async action with busy/error state. */
export function useAction() {
  const [busy, setBusy] = useState(false), [error, setError] = useState(null), alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const run = useCallback(async (fn) => {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { if (alive.current) setError(e); return undefined; } finally { if (alive.current) setBusy(false); }
  }, []);
  return { busy, error, setError, run };
}
