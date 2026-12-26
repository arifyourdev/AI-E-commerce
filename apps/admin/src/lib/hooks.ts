import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, api } from "./api";
import { sessionStore, type SessionState } from "./session";

export function useSession(): SessionState {
  return useSyncExternalStore(sessionStore.subscribe, sessionStore.get, sessionStore.get);
}

export type Resource<T> =
  | { status: "loading"; data?: T; error?: undefined }
  | { status: "ready"; data: T; error?: undefined }
  | { status: "error"; data?: T; error: ApiError };

/**
 * GETs `path` and re-fetches when it changes. An older response never
 * overwrites a newer one (the previous request is aborted). While reloading,
 * the last data stays visible so tables do not flash empty. `path = null`
 * skips the request.
 */
export function useApi<T>(path: string | null): Resource<T> & { reload: () => void } {
  const [state, setState] = useState<Resource<T>>({ status: "loading" });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    setState((s) => ({ status: "loading", data: s.data }));
    api<T>(path, { signal: controller.signal }).then(
      (data) => setState({ status: "ready", data }),
      (e: unknown) => {
        if (controller.signal.aborted) return;
        const error = e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", "Something went wrong.");
        setState((s) => ({ status: "error", data: s.data, error }));
      },
    );
    return () => controller.abort();
  }, [path, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

/**
 * Runs a write (POST/PATCH/DELETE) and tracks its state. `pending` disables the
 * submit button so a double click cannot send the request twice.
 */
export function useMutation<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async (...args: A): Promise<R | undefined> => {
    setPending(true);
    setError(null);
    try {
      return await fn(...args);
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", "Something went wrong.");
      if (mounted.current) setError(err);
      return undefined;
    } finally {
      if (mounted.current) setPending(false);
    }
  }, [fn]);

  return { run, pending, error, reset: () => setError(null) };
}
