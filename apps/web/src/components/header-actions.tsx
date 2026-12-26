"use client";

import Link from "next/link";
import { BagIcon, UserIcon } from "./icons";
import { useAuth, useCart } from "./providers";

export function HeaderActions() {
  const { session } = useAuth();
  const { cart } = useCart();
  const count = cart?.itemCount ?? 0;
  const signedIn = session.status === "signed-in";
  return (
    <div className="header-actions">
      <Link href={signedIn ? "/account" : "/login"} className="icon-link" aria-label={signedIn ? "Your account" : "Sign in"}>
        <UserIcon />
        <span className="icon-link-text">{signedIn ? session.user.name.split(" ")[0] : session.status === "anonymous" ? "Sign in" : ""}</span>
      </Link>
      <Link href="/cart" className="icon-link cart-link" aria-label={`Cart, ${count} ${count === 1 ? "item" : "items"}`}>
        <BagIcon />
        {count > 0 && (
          <span className="cart-count" key={count}>
            {count}
          </span>
        )}
      </Link>
    </div>
  );
}
