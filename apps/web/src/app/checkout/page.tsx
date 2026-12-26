import type { Metadata } from "next";
import { CheckoutForm } from "./checkout-form";

export const metadata: Metadata = { title: "Checkout", robots: { index: false, follow: false } };

export default function CheckoutPage() {
  return (
    <div className="container page">
      <header className="page-header">
        <p className="eyebrow">Secure checkout</p>
        <h1 className="display-sm">Checkout</h1>
      </header>
      <CheckoutForm />
    </div>
  );
}
