import { NavLink, Outlet } from "react-router";
import { logout } from "../lib/api";
import type { User } from "../lib/types";
import { Icon } from "./ui";

/** The storefront: same origin in production; set VITE_STORE_URL in development (e.g. http://localhost:3000). */
const STORE_URL: string = import.meta.env.VITE_STORE_URL ?? "/";

const NAV = [
  { to: "/", label: "Dashboard", icon: "dashboard", end: true },
  { to: "/orders", label: "Orders", icon: "orders" },
  { to: "/products", label: "Products", icon: "products" },
  { to: "/inventory", label: "Inventory", icon: "inventory" },
  { to: "/categories", label: "Categories", icon: "categories" },
  { to: "/users", label: "Users", icon: "users" },
] as const;

export function Layout({ user }: { user: User }) {
  return (
    <div className="shell">
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            YB
          </span>
          <span>
            <span className="brand-name">Young Bee</span>
            <span className="brand-sub">Admin</span>
          </span>
        </div>
        <nav className="nav" aria-label="Admin">
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={"end" in item} className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}>
              <Icon name={item.icon} />
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <a className="nav-link" href={STORE_URL} target="_blank" rel="noreferrer">
            <Icon name="store" />
            View store
          </a>
          <div className="me">
            <span className="avatar" aria-hidden="true">
              {user.name.trim().charAt(0).toUpperCase() || "A"}
            </span>
            <span className="me-text">
              <span className="me-name">{user.name}</span>
              <span className="me-email">{user.email}</span>
            </span>
            <button type="button" className="icon-btn" onClick={() => void logout()} aria-label="Sign out" title="Sign out">
              <Icon name="logout" />
            </button>
          </div>
        </div>
      </aside>
      <main id="content" className="content" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}
