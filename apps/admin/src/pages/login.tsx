import { useState, type FormEvent } from "react";
import { Alert, Field } from "../components/ui";
import { ApiError, login, logout } from "../lib/api";

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const session = await login(email.trim(), password);
      // The API is the real guard (every admin route checks the role); this just avoids a confusing screen.
      if (session.user.role !== "ADMIN") {
        await logout();
        setError("This account does not have admin access.");
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "RATE_LIMITED") setError("Too many attempts. Wait a few minutes and try again.");
      else setError(err instanceof ApiError ? err.message : "Sign in failed. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={onSubmit} noValidate>
        <div className="brand brand-center">
          <span className="brand-mark" aria-hidden="true">
            YB
          </span>
          <span>
            <span className="brand-name">Young Bee</span>
            <span className="brand-sub">Admin</span>
          </span>
        </div>
        <h1>Sign in</h1>
        <p className="muted">Staff access only.</p>
        {error && <Alert>{error}</Alert>}
        <Field label="Email">
          {(p) => <input {...p} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label="Password">
          {(p) => (
            <input {...p} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          )}
        </Field>
        <button className="btn btn-primary btn-block" type="submit" disabled={pending || !email || !password}>
          {pending ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}

export function NoAccessPage({ email }: { email: string }) {
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <h1>No admin access</h1>
        <p className="muted">
          You are signed in as <strong>{email}</strong>, which is not an admin account.
        </p>
        <button type="button" className="btn btn-primary btn-block" onClick={() => void logout()}>
          Sign out
        </button>
      </div>
    </div>
  );
}
