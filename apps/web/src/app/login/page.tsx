import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthForm } from "@/components/auth-form";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: true } };

export default function LoginPage() {
  return (
    <div className="container page">
      <div className="auth-card">
        <p className="eyebrow">Welcome back</p>
        <h1 className="display-sm">Sign in</h1>
        {/* AuthForm reads ?next= with useSearchParams, which needs a Suspense boundary. */}
        <Suspense fallback={null}>
          <AuthForm mode="login" />
        </Suspense>
      </div>
    </div>
  );
}
