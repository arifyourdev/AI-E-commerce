import { sessionStore } from "./session";
import type { ApiErrorBody, Session } from "./types";

/**
 * Browser calls to the API. Always same-origin (`/api/v1`), so the cart,
 * refresh-token and guest-order cookies are first-party and sent automatically.
 * Every request carries `X-Requested-With`, which the API's CSRF check needs on
 * cookie-authenticated writes.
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

  /** Field messages from a 400 VALIDATION_FAILED, e.g. { "shippingAddress.postalCode": "Use letters…" }. */
  fieldErrors(): Record<string, string> {
    if (this.code !== "VALIDATION_FAILED" || !Array.isArray(this.details)) return {};
    const out: Record<string, string> = {};
    for (const d of this.details as Array<{ path?: string; message?: string }>) {
      if (d.path && d.message && !out[d.path]) out[d.path] = d.message;
    }
    return out;
  }
}

export type ApiOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  /** Internal: set on the retry after a token refresh. */
  retried?: boolean;
};

export type ApiResult<T> = { data: T; headers: Headers; status: number };

const NETWORK_ERROR = "We could not reach the shop. Check your connection and try again.";

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    return new ApiError(res.status, body.error.code, body.error.message, body.error.details);
  } catch {
    return new ApiError(res.status, "HTTP_ERROR", `Something went wrong (HTTP ${res.status}). Please try again.`);
  }
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { Accept: "application/json", "X-Requested-With": "XMLHttpRequest", ...options.headers };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const token = sessionStore.accessToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", NETWORK_ERROR);
  }

  if (res.ok) {
    const data = res.status === 204 ? (undefined as T) : ((await res.json()) as T);
    return { data, headers: res.headers, status: res.status };
  }

  const error = await parseError(res);
  // Expired access token: refresh once, then repeat the request (docs/05 contract, step 2).
  if (error.code === "TOKEN_EXPIRED" && token && !options.retried) {
    const session = await refreshSession();
    if (session) return api<T>(path, { ...options, retried: true });
  }
  throw error;
}

let refreshing: Promise<Session | null> | null = null;

/**
 * Exchanges the refresh cookie for a new access token. Concurrent callers share
 * one request. On REFRESH_TOKEN_ROTATED (another tab rotated the cookie a moment
 * ago) it waits ~100 ms and tries once more; any other failure signs the user out.
 */
export function refreshSession(): Promise<Session | null> {
  refreshing ??= (async () => {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const { data } = await api<Session>("/auth/refresh", { method: "POST", retried: true });
          sessionStore.signIn(data);
          return data;
        } catch (e) {
          if (e instanceof ApiError && e.code === "REFRESH_TOKEN_ROTATED" && attempt === 0) {
            await new Promise((r) => setTimeout(r, 100));
            continue;
          }
          // A network failure keeps the current state; anything else means "not signed in".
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

/** A new Idempotency-Key for one checkout attempt (docs/09 A-M5-9: a UUID fits the key format). */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
