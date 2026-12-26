import type { Metadata } from "next";
import { LookupForm } from "./lookup-form";

export const metadata: Metadata = { title: "Track an order", robots: { index: false, follow: true } };

export default function LookupPage() {
  return (
    <div className="container page">
      <div className="auth-card">
        <p className="eyebrow">Order status</p>
        <h1 className="display-sm">Track an order</h1>
        <p className="muted">Enter the order number from your confirmation and the email you used.</p>
        <LookupForm />
      </div>
    </div>
  );
}
