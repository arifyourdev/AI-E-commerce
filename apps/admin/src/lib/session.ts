import type { Session, User } from "./types";

/**
 * The signed-in session, in memory only (docs/05 front-end contract). The
 * access token is never written to localStorage or a readable cookie; the
 * refresh token is an HttpOnly cookie the page cannot read. A reload restores
 * the session through POST /auth/refresh.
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
