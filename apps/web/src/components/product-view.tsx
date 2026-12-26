"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ApiError } from "@/lib/api-client";
import { formatPrice, formatPriceRange } from "@/lib/format";
import type { ProductDetail } from "@/lib/types";
import {
  findVariant,
  imagesForValue,
  initialSelection,
  percentOff,
  selectValue,
  thumbnailFor,
  valueState,
  valueStateAny,
  visualOption,
} from "@/lib/variants";
import { BagIcon, CheckIcon, ClockIcon, LockIcon, PackageIcon } from "./icons";
import { useCart } from "./providers";

/**
 * The product page's interactive part: photo grid, brand and name, price with
 * discount, colour thumbnails, size buttons with prices, and "Add to bag".
 * The photos follow the chosen colour when the admin tagged them with one.
 * Everything renders on the server too (first paint, crawlers); `children`
 * (details, shipping) stays a server component.
 */
export function ProductView({ product, children }: { product: ProductDetail; children?: ReactNode }) {
  const { options, variants, images } = product;
  const { add } = useCart();
  const [selection, setSelection] = useState(() => initialSelection(options, variants));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "warn" | "error"; text: string } | null>(null);

  const variant = findVariant(options, variants, selection);
  // Colours as separate products (each its own URL) take priority over a Colour option.
  // `?? []`: Next's data cache may still hold a response from before an API
  // deploy (up to 60 s), without this field; never crash on that.
  const colourLinks = product.colours ?? [];
  const siblings = colourLinks.length > 1 ? colourLinks : [];
  const visual = siblings.length ? undefined : visualOption(options, images);
  const shown = imagesForValue(images, visual ? selection[visual.name] : undefined);
  const off = variant ? percentOff(variant.priceCents, variant.compareAtPriceCents) : null;

  function pick(optionName: string, value: string) {
    setSelection((s) => selectValue(options, variants, s, optionName, value));
    setMessage(null);
  }

  async function onAdd() {
    if (!variant) return;
    setBusy(true);
    setMessage(null);
    try {
      const warnings = (await add(variant.id, 1)).filter((w) => w.variantId === variant.id);
      setMessage(warnings[0] ? { kind: "warn", text: warnings[0].message } : { kind: "ok", text: "Added to your bag." });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not add this item. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="pdp">
      <div className={`pdp-gallery${shown.length === 1 ? " pdp-gallery-single" : ""}`} aria-label="Product photos">
        {shown.length ? (
          shown.map((img, i) => (
            // The same file may be listed twice (e.g. for two colours): key by position too.
            <figure key={`${i}:${img.url}`} className="pdp-photo">
              <img src={img.url} alt={img.alt || product.name} width={800} height={1000} fetchPriority={i === 0 ? "high" : "auto"} loading={i < 2 ? "eager" : "lazy"} />
            </figure>
          ))
        ) : (
          <div className="pdp-photo image-missing" />
        )}
      </div>

      <div className="pdp-info">
        <h1 className="pdp-heading">
          {product.brand ? (
            <>
              <span className="pdp-brand">{product.brand}</span>
              <span className="pdp-name">{product.name}</span>
            </>
          ) : (
            <span className="pdp-brand">{product.name}</span>
          )}
        </h1>
        {product.category && (
          <p className="pdp-category">
            <Link href={`/categories/${product.category.slug}`}>{product.category.name}</Link>
          </p>
        )}

        <div className="pdp-price" aria-live="polite">
          {variant ? (
            <>
              <span className="pdp-price-now">{formatPrice(variant.priceCents)}</span>
              {off !== null && (
                <>
                  <span className="pdp-price-was">
                    MRP <s>{formatPrice(variant.compareAtPriceCents!)}</s>
                  </span>
                  <span className="pdp-price-off">({off}% OFF)</span>
                </>
              )}
            </>
          ) : (
            <span className="pdp-price-now">{formatPriceRange(product.priceRange)}</span>
          )}
        </div>
        <p className="pdp-tax">Shipping and taxes are shown at checkout</p>

        {siblings.length > 0 && (
          <section className="pdp-section" aria-labelledby="pdp-colours">
            <h2 id="pdp-colours" className="pdp-label">
              More colours {product.colour && <span className="pdp-label-value">{product.colour}</span>}
            </h2>
            <ul className="pdp-colours" role="list">
              {siblings.map((c) => {
                const current = c.id === product.id;
                const label = c.colour || "Other colour";
                return (
                  <li key={c.id}>
                    <Link
                      href={`/products/${c.slug}`}
                      className={`pdp-colour${current ? " is-selected" : ""}`}
                      aria-label={current ? `${label} (shown)` : label}
                      aria-current={current ? "page" : undefined}
                      title={label}
                      scroll={false}
                    >
                      {c.image ? (
                        <img src={c.image.url} alt="" width={68} height={92} loading="lazy" />
                      ) : (
                        <span className="pdp-colour-chip" style={{ background: label.toLowerCase().replace(/\s+/g, "") }}>
                          <span>{label}</span>
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {visual && (
          <section className="pdp-section" aria-labelledby="pdp-colours">
            <h2 id="pdp-colours" className="pdp-label">
              More {visual.name.replace(/s$/i, "")}s <span className="pdp-label-value">{selection[visual.name]}</span>
            </h2>
            <div className="pdp-colours">
              {visual.values.map((value) => {
                const thumb = thumbnailFor(images, value);
                const state = valueStateAny(variants, visual.name, value);
                const selected = selection[visual.name] === value;
                return (
                  <button suppressHydrationWarning
                    key={value}
                    type="button"
                    className={`pdp-colour${selected ? " is-selected" : ""}${state === "sold-out" ? " is-soldout" : ""}`}
                    aria-pressed={selected}
                    aria-label={`${value}${state === "sold-out" ? ", sold out" : ""}`}
                    title={value}
                    disabled={state === "none"}
                    onClick={() => pick(visual.name, value)}
                  >
                    {thumb ? (
                      <img src={thumb.url} alt="" width={68} height={92} loading="lazy" />
                    ) : (
                      <span className="pdp-colour-chip" style={{ background: value.toLowerCase().replace(/\s+/g, "") }}>
                        <span>{value}</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {options
          .filter((o) => o.name !== visual?.name)
          .map((option) => (
            <section key={option.name} className="pdp-section" aria-labelledby={`pdp-opt-${option.name}`}>
              <h2 id={`pdp-opt-${option.name}`} className="pdp-label">
                Select {option.name}
              </h2>
              <div className="pdp-sizes">
                {option.values.map((value) => {
                  const state = valueState(options, variants, selection, option.name, value);
                  const selected = selection[option.name] === value;
                  return (
                    <button suppressHydrationWarning
                      key={value}
                      type="button"
                      className={`pdp-size${selected ? " is-selected" : ""}${state === "sold-out" ? " is-soldout" : ""}`}
                      aria-pressed={selected}
                      aria-label={`${option.name} ${value}${state === "sold-out" ? ", sold out" : ""}`}
                      disabled={state === "none"}
                      onClick={() => pick(option.name, value)}
                    >
                      <span className="pdp-size-value">{value}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}

        {variant && (variant.lowStock || !variant.inStock) && (
          <p className={`stock ${variant.inStock ? "stock-low" : "stock-out"}`}>
            <span className="stock-dot" aria-hidden="true" />
            {variant.inStock ? "Only a few left in this size" : "Sold out in this choice"}
          </p>
        )}

        <div className="pdp-actions">
          <button suppressHydrationWarning type="button" className="pdp-add" disabled={!variant || !variant.inStock || busy} onClick={onAdd}>
            <BagIcon width={20} height={20} />
            {busy ? "Adding…" : variant && !variant.inStock ? "Sold out" : "Add to bag"}
          </button>
          <Link href="/cart" className="pdp-secondary">
            Go to bag
          </Link>
        </div>

        {message && (
          <div className={`toast toast-${message.kind}`} role="status">
            {message.kind === "ok" && <CheckIcon />}
            <span>{message.text}</span>
            {message.kind !== "error" && (
              <Link href="/cart" className="text-link">
                View bag
              </Link>
            )}
          </div>
        )}

        <ul className="assurances">
          <li>
            <LockIcon /> Secure checkout
          </li>
          <li>
            <ClockIcon /> Held for you for 15 minutes at checkout
          </li>
          <li>
            <PackageIcon /> Order tracking with or without an account
          </li>
        </ul>

        {variant && <p className="pdp-sku muted">SKU {variant.sku}</p>}
        {children}
      </div>
    </article>
  );
}
