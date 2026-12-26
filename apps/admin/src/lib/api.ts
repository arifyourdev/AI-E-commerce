import { sessionStore } from "./session";
import type { ApiErrorBody, Session } from "./types";

/**
 * Calls to the API. Always same-origin (`/api/v1`; in development Vite proxies
 * it), so the refresh cookie is first-party. Admin endpoints authenticate with
 * the Bearer access token; `X-Requested-With` satisfies the CSRF check on the
 * cookie routes (refresh, logout).
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** Field messages of a 400 VALIDATION_FAILED, keyed by path ("variants.0.sku"). First message per path wins. */
  fieldErrors(): Record<string, string> {
    if (this.code !== "VALIDATION_FAILED" || !Array.isArray(this.details)) return {};
    const out: Record<string, string> = {};
    for (const d of this.details as Array<{ path?: unknown; message?: unknown }>) {
      if (typeof d.path === "string" && typeof d.message === "string" && !(d.path in out)) out[d.path] = d.message;
    }
    return out;
  }
}

export type ApiOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  /** Internal: set on the retry after a token refresh. */
  retried?: boolean;
};

export const NETWORK_ERROR_MESSAGE = "Could not reach the server. Check your connection and try again.";

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    return new ApiError(res.status, body.error.code, body.error.message, body.error.details);
  } catch {
    return new ApiError(res.status, "HTTP_ERROR", `Something went wrong (HTTP ${res.status}).`);
  }
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" };
  // A Blob (a File from an <input type=file>) is sent as-is: image uploads.
  const raw = options.body instanceof Blob;
  if (raw) headers["Content-Type"] = (options.body as Blob).type || "application/octet-stream";
  else if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const token = sessionStore.accessToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: options.method ?? "GET",
      headers,
      body: raw ? (options.body as Blob) : options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: "same-origin",
      cache: "no-store",
      signal: options.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, "NETWORK_ERROR", NETWORK_ERROR_MESSAGE);
  }

  if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;

  const error = await parseError(res);
  // Expired access token: refresh once, then repeat the request.
  if (error.code === "TOKEN_EXPIRED" && token && !options.retried) {
    const session = await refreshSession();
    if (session) return api<T>(path, { ...options, retried: true });
  }
  // The session ended elsewhere (logout-all, role change revokes sessions).
  if (error.status === 401 && token) sessionStore.signOut();
  throw error;
}

let refreshing: Promise<Session | null> | null = null;

/**
 * Exchanges the refresh cookie for a new access token. Concurrent callers share
 * one request. REFRESH_TOKEN_ROTATED (another tab rotated the cookie a moment
 * ago) is retried once after ~100 ms; any other failure means "signed out".
 */
export function refreshSession(): Promise<Session | null> {
  refreshing ??= (async () => {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const data = await api<Session>("/auth/refresh", { method: "POST", retried: true });
          sessionStore.signIn(data);
          return data;
        } catch (e) {
          if (e instanceof ApiError && e.code === "REFRESH_TOKEN_ROTATED" && attempt === 0) {
            await new Promise((r) => setTimeout(r, 100));
            continue;
          }
          if (!(e instanceof ApiError && e.code === "NETWORK_ERROR")) sessionStore.signOut();
          return null;
        }
      }
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function login(email: string, password: string): Promise<Session> {
  const session = await api<Session>("/auth/login", { method: "POST", body: { email, password } });
  sessionStore.signIn(session);
  return session;
}

export async function logout(): Promise<void> {
  try {
    await api<void>("/auth/logout", { method: "POST" });
  } catch {
    // Signing out locally is what matters; the refresh token expires on its own.
  } finally {
    sessionStore.signOut();
  }
}

/** Builds "?a=1&b=x" from defined, non-empty values. */
export function queryString(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}
