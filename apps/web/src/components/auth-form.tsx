"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ApiError } from "@/lib/api-client";
import { safeNextPath } from "@/lib/listing";
import { useAuth } from "./providers";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const next = safeNextPath(useSearchParams().get("next"));
  const { login, register } = useAuth();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email") ?? "").trim();
    const password = String(f.get("password") ?? "");
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      if (mode === "login") await login({ email, password });
      else await register({ email, password, name: String(f.get("name") ?? "").trim() });
      router.push(next);
    } catch (err) {
      if (err instanceof ApiError) {
        const fields = err.fieldErrors();
        setErrors(fields);
        setFormError(Object.keys(fields).length ? null : err.message);
      } else {
        setFormError("Something went wrong. Please try again.");
      }
      setBusy(false);
    }
  }

  const other = mode === "login" ? "/register" : "/login";
  const otherHref = next === "/account" ? other : `${other}?next=${encodeURIComponent(next)}`;

  return (
    <form onSubmit={onSubmit} className="form narrow">
      {mode === "register" && (
        <div className="field">
          <label htmlFor="name">Name</label>
          <input suppressHydrationWarning id="name" name="name" required maxLength={100} autoComplete="name" />
          {errors.name && <p className="field-error">{errors.name}</p>}
        </div>
      )}
      <div className="field">
        <label htmlFor="email">Email</label>
        <input suppressHydrationWarning id="email" name="email" type="email" required maxLength={254} autoComplete="email" />
        {errors.email && <p className="field-error">{errors.email}</p>}
      </div>
      <div className="field">
        <label htmlFor="password">Password</label>
        <input suppressHydrationWarning
          id="password"
          name="password"
          type="password"
          required
          minLength={mode === "register" ? 8 : undefined}
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          aria-describedby={mode === "register" ? "pw-hint" : undefined}
        />
        {mode === "register" && (
          <p id="pw-hint" className="muted small">
            At least 8 characters, with a letter and a digit.
          </p>
        )}
        {errors.password && <p className="field-error">{errors.password}</p>}
      </div>
      {formError && (
        <p className="notice notice-error" role="alert">
          {formError}
        </p>
      )}
      <button suppressHydrationWarning type="submit" className="button button-primary" disabled={busy}>
        {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
      </button>
      <p className="muted">
        {mode === "login" ? "New here? " : "Already have an account? "}
        <Link href={otherHref}>{mode === "login" ? "Create an account" : "Sign in"}</Link>
      </p>
    </form>
  );
}
