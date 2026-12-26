"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { CategoryNode } from "@/lib/types";
import { ChevronDownIcon } from "./icons";

/**
 * The header's category links. A category with sub-categories gets a
 * drop-down: it opens on mouse hover (desktop), or with the ▾ button
 * (keyboard, touch). Escape, a click elsewhere or a page change close it.
 * Every link is in the server HTML, so crawlers still follow them.
 */
export function CategoryMenu({ categories }: { categories: CategoryNode[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const nav = useRef<HTMLElement>(null);
  const pathname = usePathname();

  // A new page closes the menu.
  useEffect(() => setOpen(null), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const button = nav.current?.querySelector<HTMLButtonElement>(`[data-menu="${open}"]`);
      setOpen(null);
      button?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (nav.current && !nav.current.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <nav ref={nav} aria-label="Categories" className="category-nav">
      <Link href="/products">Shop all</Link>
      {categories.map((c) => {
        const children = c.children ?? [];
        if (children.length === 0) {
          return (
            <Link key={c.id} href={`/categories/${c.slug}`}>
              {c.name}
            </Link>
          );
        }
        const isOpen = open === c.id;
        const panelId = `nav-panel-${c.slug}`;
        const active = pathname === `/categories/${c.slug}` || children.some((s) => pathname === `/categories/${s.slug}`);
        return (
          <div key={c.id} className={`nav-item${isOpen ? " is-open" : ""}`} onMouseLeave={() => isOpen && setOpen(null)}>
            <Link href={`/categories/${c.slug}`} className={active ? "is-active" : undefined}>
              {c.name}
            </Link>
            <button
              suppressHydrationWarning
              type="button"
              className="nav-toggle"
              data-menu={c.id}
              aria-expanded={isOpen}
              aria-controls={panelId}
              aria-label={`${c.name}: show sub-categories`}
              onClick={() => setOpen(isOpen ? null : c.id)}
            >
              <ChevronDownIcon width={14} height={14} />
            </button>
            <div id={panelId} className="nav-panel">
              <div className="nav-panel-inner">
                <Link href={`/categories/${c.slug}`} className="nav-panel-all">
                  All {c.name}
                </Link>
                <ul>
                  {children.map((s) => (
                    <li key={s.id}>
                      <Link href={`/categories/${s.slug}`} aria-current={pathname === `/categories/${s.slug}` ? "page" : undefined}>
                        {s.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        );
      })}
    </nav>
  );
}
