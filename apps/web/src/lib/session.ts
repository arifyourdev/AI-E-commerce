import type { Session, User } from "./types";

/**
 * The signed-in session, held in memory only (docs/05 front-end contract):
 * the access token is never written to localStorage or a readable cookie, so a
 * script injected into the page cannot steal a long-lived credential. The
 * refresh token lives in an HttpOnly cookie the page cannot read.
 */
export type SessionState =
  | { status: "loading" }
  | { status: "anonymous" }
  | { status: "signed-in"; user: User; accessToken: string };

let state: SessionState = { status: "loading" };
const listeners = new Set<() => void>();

export const sessionStore = {
  get: (): SessionState => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  set(next: SessionState): void {
    state = next;
    for (const l of listeners) l();
  },
  signIn(session: Session): void {
    sessionStore.set({ status: "signed-in", user: session.user, accessToken: session.accessToken });
  },
  signOut(): void {
    sessionStore.set({ status: "anonymous" });
  },
  accessToken(): string | undefined {
    return state.status === "signed-in" ? state.accessToken : undefined;
  },
};

/** Server render has no session; the client starts in "loading" and restores it. */
export const SERVER_SESSION: SessionState = { status: "loading" };
