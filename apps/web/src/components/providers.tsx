"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api, ApiError, refreshSession } from "@/lib/api-client";
import { SERVER_SESSION, sessionStore, type SessionState } from "@/lib/session";
import type { CartResponse, CartView, CartWarning, Session } from "@/lib/types";

// --- session -------------------------------------------------------------------

type Credentials = { email: string; password: string };

type AuthApi = {
  session: SessionState;
  login(c: Credentials): Promise<void>;
  register(c: Credentials & { name: string }): Promise<void>;
  logout(): Promise<void>;
};

const AuthContext = createContext<AuthApi | null>(null);

export function useAuth(): AuthApi {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <Providers>");
  return ctx;
}

function AuthProvider({ children }: { children: ReactNode }) {
  const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.get, () => SERVER_SESSION);

  // Restore the session from the refresh cookie once per page load (docs/05 contract, step 5).
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void refreshSession();
  }, []);

  const value = useMemo<AuthApi>(
    () => ({
      session,
      async login(c) {
        const { data } = await api<Session>("/auth/login", { method: "POST", body: c });
        sessionStore.signIn(data);
      },
      async register(c) {
        const { data } = await api<Session>("/auth/register", { method: "POST", body: c });
        sessionStore.signIn(data);
      },
      async logout() {
        try {
          await api<void>("/auth/logout", { method: "POST" });
        } finally {
          sessionStore.signOut();
        }
      },
    }),
    [session],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// --- cart ------------------------------------------------------------------------

type CartApi = {
  cart: CartView | null;
  warnings: CartWarning[];
  loading: boolean;
  error: string | null;
  reload(): Promise<void>;
  add(variantId: string, quantity: number): Promise<CartWarning[]>;
  update(variantId: string, quantity: number): Promise<void>;
  remove(variantId: string): Promise<void>;
};

const CartContext = createContext<CartApi | null>(null);

export function useCart(): CartApi {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used inside <Providers>");
  return ctx;
}

function CartProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [cart, setCart] = useState<CartView | null>(null);
  const [warnings, setWarnings] = useState<CartWarning[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback((res: CartResponse) => {
    setCart(res.cart);
    setWarnings(res.warnings);
    setError(null);
    return res.warnings;
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      apply((await api<CartResponse>("/cart")).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load your cart.");
    } finally {
      setLoading(false);
    }
  }, [apply]);

  // Load the cart once the session is known, and again when the user signs in or
  // out. The first load after sign-in merges a guest cart into the account (Module 4).
  const userKey = session.status === "signed-in" ? session.user.id : session.status;
  useEffect(() => {
    if (userKey === "loading") return;
    void reload();
  }, [userKey, reload]);

  const value = useMemo<CartApi>(
    () => ({
      cart,
      warnings,
      loading,
      error,
      reload,
      async add(variantId, quantity) {
        return apply((await api<CartResponse>("/cart/items", { method: "POST", body: { variantId, quantity } })).data);
      },
      async update(variantId, quantity) {
        apply((await api<CartResponse>(`/cart/items/${variantId}`, { method: "PATCH", body: { quantity } })).data);
      },
      async remove(variantId) {
        apply((await api<CartResponse>(`/cart/items/${variantId}`, { method: "DELETE" })).data);
      },
    }),
    [cart, warnings, loading, error, reload, apply],
  );
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <AuthProvider>
      <CartProvider>{children}</CartProvider>
    </AuthProvider>
  );
}
