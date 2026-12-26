import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthForm } from "@/components/auth-form";

export const metadata: Metadata = { title: "Create an account", robots: { index: false, follow: true } };

export default function RegisterPage() {
  return (
    <div className="container page">
      <div className="auth-card">
        <p className="eyebrow">Join us</p>
        <h1 className="display-sm">Create an account</h1>
        <p className="muted">Track your orders in one place and check out faster.</p>
        <Suspense fallback={null}>
          <AuthForm mode="register" />
        </Suspense>
      </div>
    </div>
  );
}
