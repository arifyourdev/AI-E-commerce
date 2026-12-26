import type { Metadata } from "next";
import { CartView } from "./cart-view";

export const metadata: Metadata = { title: "Your cart", robots: { index: false, follow: false } };

export default function CartPage() {
  return (
    <div className="container page">
      <header className="page-header">
        <p className="eyebrow">Your bag</p>
        <h1 className="display-sm">Shopping bag</h1>
      </header>
      <CartView />
    </div>
  );
}
