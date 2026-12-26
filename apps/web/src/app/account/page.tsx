import type { Metadata } from "next";
import { AccountView } from "./account-view";

export const metadata: Metadata = { title: "Your account", robots: { index: false, follow: false } };

export default function AccountPage() {
  return (
    <div className="container page">
      <header className="page-header">
        <p className="eyebrow">Account</p>
        <h1 className="display-sm">Your account</h1>
      </header>
      <AccountView />
    </div>
  );
}
