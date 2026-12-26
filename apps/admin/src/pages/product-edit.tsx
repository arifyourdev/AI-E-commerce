import { useMemo, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { ColourPhotos } from "../components/colour-photos";
import { StockDialog } from "../components/stock-dialog";
import { Alert, ErrorState, Field, Modal, PageHeader, Pill, Spinner } from "../components/ui";
import { api, type ApiError } from "../lib/api";
import { flattenCategories } from "../lib/categories";
import { centsToInput, formatDateTime, formatMoney, formatNumber, formatPriceRange, parseDollars, variantLabel } from "../lib/format";
import { useApi, useMutation } from "../lib/hooks";
import { productChanges, type DetailsDraft } from "../lib/product-edit";
import type { AdminProduct, AdminVariant, CategoryNode, VariantStock } from "../lib/types";

const STORE_URL: string = import.meta.env.VITE_STORE_URL ?? "";

export function ProductEditPage() {
  const { id = "" } = useParams();
  const location = useLocation();
  const res = useApi<{ product: AdminProduct }>(`/admin/products/${encodeURIComponent(id)}`);
  const [product, setProduct] = useState<AdminProduct | null>(null);
  const [notice, setNotice] = useState<string | null>((location.state as { created?: boolean } | null)?.created ? "Product created." : null);
  const [editing, setEditing] = useState<AdminVariant | null>(null);
  const [adding, setAdding] = useState(false);
  const [stockFor, setStockFor] = useState<AdminVariant | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Every write returns the full product; show it without another request.
  const p = product && product.id === res.data?.product.id ? product : res.data?.product;

  if (res.status === "error" && !p) {
    return (
      <>
        <PageHeader title="Product" back={{ to: "/products", label: "Products" }} />
        <ErrorState error={res.error} onRetry={res.reload} />
      </>
    );
  }
  if (!p) {
    return (
      <div className="card-loading">
        <Spinner />
      </div>
    );
  }

  const deleted = p.deletedAt !== null;
  const updated = (next: AdminProduct, message: string) => {
    setProduct(next);
    setNotice(message);
  };
  const stockSaved = (s: VariantStock) => {
    setProduct({
      ...p,
      variants: p.variants.map((v) => (v.id === s.variantId ? { ...v, stockOnHand: s.stockOnHand, stockReserved: s.stockReserved, available: s.available } : v)),
    });
    setStockFor(null);
    setNotice(`Stock saved for ${s.sku}: ${formatNumber(s.stockOnHand)} on hand.`);
  };

  return (
    <>
      <PageHeader
        back={{ to: "/products", label: "Products" }}
        eyebrow={`Updated ${formatDateTime(p.updatedAt)}`}
        title={
          <span className="title-with-pill">
            {p.name} {deleted ? <Pill tone="critical">Deleted</Pill> : p.isActive ? <Pill tone="good">Active</Pill> : <Pill>Hidden</Pill>}
          </span>
        }
        description={<span className="mono">/products/{p.slug}</span>}
        actions={
          !deleted && (
            <>
              <Link className="btn" to={`/products/new?colourOf=${p.id}`}>
                Add another colour
              </Link>
              {p.isActive && (
                <a className="btn" href={`${STORE_URL}/products/${p.slug}`} target="_blank" rel="noreferrer">
                  View in store
                </a>
              )}
              <button type="button" className="btn btn-danger-ghost" onClick={() => setDeleting(true)}>
                Delete
              </button>
            </>
          )
        }
      />

      {notice && (
        <Alert tone="good">
          {notice}
          <span className="muted small"> The store shows changes within a minute.</span>
        </Alert>
      )}
      {deleted && <Alert tone="warning" title="This product is deleted">It is hidden from the store and cannot be edited. Past orders keep their details.</Alert>}

      <div className="detail-grid">
        <div className="stack">
          <DetailsCard key={p.updatedAt} product={p} disabled={deleted} onSaved={(next) => updated(next, "Product saved.")} />

          <section className="card card-flush">
            <header className="card-header card-header-pad">
              <div>
                <h2>Variants</h2>
                <p className="muted small">
                  {p.options.length ? p.options.map((o) => `${o.name}: ${o.values.join(", ")}`).join(" · ") : "No options (single variant)"}
                </p>
              </div>
              {!deleted && p.options.length > 0 && (
                <button type="button" className="btn btn-sm" onClick={() => setAdding(true)}>
                  Add variant
                </button>
              )}
            </header>
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Variant</th>
                    <th scope="col">SKU</th>
                    <th scope="col" className="num">
                      Price
                    </th>
                    <th scope="col" className="num">
                      On hand
                    </th>
                    <th scope="col" className="num">
                      Reserved
                    </th>
                    <th scope="col" className="num">
                      Available
                    </th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {p.variants.map((v) => (
                    <tr key={v.id} className={v.isActive ? undefined : "row-muted"}>
                      <td>
                        {variantLabel(v.options)}
                        {!v.isActive && (
                          <>
                            {" "}
                            <Pill>Inactive</Pill>
                          </>
                        )}
                      </td>
                      <td className="mono small">{v.sku}</td>
                      <td className="num">
                        {formatMoney(v.priceCents)}
                        {v.compareAtPriceCents !== null && <div className="muted small strike">{formatMoney(v.compareAtPriceCents)}</div>}
                      </td>
                      <td className="num">{formatNumber(v.stockOnHand)}</td>
                      <td className="num">{formatNumber(v.stockReserved)}</td>
                      <td className="num">
                        {v.available <= v.lowStockThreshold ? <Pill tone={v.available === 0 ? "critical" : "warning"}>{formatNumber(v.available)}</Pill> : formatNumber(v.available)}
                      </td>
                      <td className="row-actions">
                        {!deleted && (
                          <>
                            <button type="button" className="btn btn-sm" onClick={() => setStockFor(v)}>
                              Stock
                            </button>
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing(v)}>
                              Edit
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <aside className="stack">
          <ColoursCard product={p} />
          <section className="card">
            <header className="card-header">
              <h2>Summary</h2>
            </header>
            <dl className="dl">
              <dt>Price</dt>
              <dd>{formatPriceRange(p.priceRange)}</dd>
              <dt>Variants</dt>
              <dd>{formatNumber(p.variants.length)}</dd>
              <dt>Available</dt>
              <dd>{formatNumber(p.variants.reduce((n, v) => n + (v.isActive ? v.available : 0), 0))} units</dd>
              <dt>Created</dt>
              <dd>{formatDateTime(p.createdAt)}</dd>
            </dl>
            {p.images[0] && <img className="preview-image" src={p.images[0].url} alt={p.images[0].alt} />}
          </section>
        </aside>
      </div>

      <VariantDialog variant={editing} onClose={() => setEditing(null)} onSaved={(next) => (setEditing(null), updated(next, "Variant saved."))} />
      <AddVariantDialog product={p} open={adding} onClose={() => setAdding(false)} onSaved={(next) => (setAdding(false), updated(next, "Variant added."))} />
      <StockDialog
        variantId={stockFor?.id ?? null}
        title={stockFor ? `Stock · ${variantLabel(stockFor.options)}` : "Stock"}
        onClose={() => setStockFor(null)}
        onSaved={stockSaved}
      />
      <DeleteDialog product={p} open={deleting} onClose={() => setDeleting(false)} />
    </>
  );
}

function DetailsCard({ product, disabled, onSaved }: { product: AdminProduct; disabled: boolean; onSaved: (p: AdminProduct) => void }) {
  const categories = useApi<{ categories: CategoryNode[] }>("/categories");
  const choices = useMemo(() => flattenCategories(categories.data?.categories ?? []), [categories.data]);
  const initial: DetailsDraft = {
    name: product.name,
    brand: product.brand,
    colour: product.colour,
    slug: product.slug,
    description: product.description,
    categoryId: product.category?.id ?? "",
    isActive: product.isActive,
    images: product.images.map((i) => ({ ...i })),
  };
  const [draft, setDraft] = useState<DetailsDraft>(initial);
  const save = useMutation((body: object) => api<{ product: AdminProduct }>(`/admin/products/${product.id}`, { method: "PATCH", body }));
  const changes = productChanges(initial, draft);
  const dirty = Object.keys(changes).length > 0;
  const errors = save.error?.fieldErrors() ?? {};
  const set = <K extends keyof DetailsDraft>(k: K, v: DetailsDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!dirty) return;
    const res = await save.run(changes);
    if (res) onSaved(res.product);
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate>
      <header className="card-header">
        <h2>Details</h2>
        {!disabled && (
          <div className="row-actions">
            {dirty && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => (setDraft(initial), save.reset())}>
                Discard
              </button>
            )}
            <button type="submit" className="btn btn-sm btn-primary" disabled={!dirty || save.pending}>
              {save.pending ? "Saving…" : "Save"}
            </button>
          </div>
        )}
      </header>
      {save.error && !Object.keys(errors).length && <Alert>{save.error.message}</Alert>}
      <fieldset disabled={disabled} className="form-grid">
        <Field label="Brand" error={errors.brand} hint="Shown above the name, e.g. Levis. Optional.">
          {(f) => <input {...f} value={draft.brand} maxLength={100} onChange={(e) => set("brand", e.target.value)} />}
        </Field>
        <Field label="Name" error={errors.name}>
          {(f) => <input {...f} value={draft.name} maxLength={200} onChange={(e) => set("name", e.target.value)} />}
        </Field>
        <Field label="Colour" error={errors.colour} hint="This product's colour, e.g. White. Shown under “More colours” in the store.">
          {(f) => <input {...f} value={draft.colour} maxLength={50} onChange={(e) => set("colour", e.target.value)} />}
        </Field>
        <Field label="URL slug" error={errors.slug} hint="Changing it breaks links that use the old address.">
          {(f) => <input {...f} value={draft.slug} maxLength={200} onChange={(e) => set("slug", e.target.value)} />}
        </Field>
        <Field label="Category" error={errors.categoryId}>
          {(f) => (
            <select {...f} value={draft.categoryId} onChange={(e) => set("categoryId", e.target.value)}>
              <option value="">No category</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.depth ? `— ${c.label}` : c.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Description" error={errors.description} className="span-2">
          {(f) => <textarea {...f} rows={6} maxLength={20000} value={draft.description} onChange={(e) => set("description", e.target.value)} />}
        </Field>
        <div className="span-2">
          <label className="check">
            <input type="checkbox" checked={draft.isActive} onChange={(e) => set("isActive", e.target.checked)} />
            Show in the store
          </label>
        </div>
        <div className="span-2">
          <p className="label">Photos</p>
          <ColourPhotos
            options={product.options}
            images={draft.images}
            disabled={disabled}
            altBase={[draft.brand.trim(), draft.name.trim()].filter(Boolean).join(" ")}
            error={errors.images ?? Object.entries(errors).find(([k]) => k.startsWith("images."))?.[1]}
            onChange={(update) => setDraft((d) => ({ ...d, images: update(d.images) }))}
          />
        </div>
      </fieldset>
    </form>
  );
}

function VariantDialog({ variant, onClose, onSaved }: { variant: AdminVariant | null; onClose: () => void; onSaved: (p: AdminProduct) => void }) {
  return (
    <Modal open={variant !== null} title={variant ? `Edit ${variantLabel(variant.options)}` : "Edit variant"} onClose={onClose}>
      {variant && <VariantForm key={variant.id} variant={variant} onCancel={onClose} onSaved={onSaved} />}
    </Modal>
  );
}

function VariantForm({ variant, onCancel, onSaved }: { variant: AdminVariant; onCancel: () => void; onSaved: (p: AdminProduct) => void }) {
  const [sku, setSku] = useState(variant.sku);
  const [price, setPrice] = useState(centsToInput(variant.priceCents));
  const [compareAt, setCompareAt] = useState(centsToInput(variant.compareAtPriceCents));
  const [threshold, setThreshold] = useState(String(variant.lowStockThreshold));
  const [isActive, setIsActive] = useState(variant.isActive);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useMutation((body: object) => api<{ product: AdminProduct }>(`/admin/variants/${variant.id}`, { method: "PATCH", body }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local: Record<string, string> = {};
    const priceCents = parseDollars(price);
    if (priceCents === null) local.priceCents = "Enter a price like 19.99.";
    const compareCents = compareAt.trim() ? parseDollars(compareAt) : null;
    if (compareAt.trim() && compareCents === null) local.compareAtPriceCents = "Enter a price like 24.99, or leave empty.";
    else if (compareCents !== null && priceCents !== null && compareCents <= priceCents) local.compareAtPriceCents = "Must be higher than the price.";
    if (!/^\d{1,7}$/.test(threshold.trim())) local.lowStockThreshold = "Whole number, 0 or more.";
    if (!sku.trim()) local.sku = "Enter a SKU.";
    setErrors(local);
    if (Object.keys(local).length || priceCents === null) return;

    const body: Record<string, unknown> = {};
    if (sku.trim().toUpperCase() !== variant.sku) body.sku = sku.trim();
    if (priceCents !== variant.priceCents) body.priceCents = priceCents;
    if (compareCents !== variant.compareAtPriceCents) body.compareAtPriceCents = compareCents;
    if (Number(threshold) !== variant.lowStockThreshold) body.lowStockThreshold = Number(threshold);
    if (isActive !== variant.isActive) body.isActive = isActive;
    if (!Object.keys(body).length) return onCancel();
    const res = await save.run(body);
    if (res) onSaved(res.product);
  }

  const all = { ...errors, ...(save.error?.fieldErrors() ?? {}) };
  return (
    <form onSubmit={submit} noValidate>
      <div className="form-grid">
        <Field label="SKU" error={all.sku} className="span-2">
          {(f) => <input {...f} className="mono" value={sku} maxLength={64} onChange={(e) => setSku(e.target.value)} />}
        </Field>
        <Field label="Price ($)" error={all.priceCents}>
          {(f) => <input {...f} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />}
        </Field>
        <Field label="Compare-at price ($)" error={all.compareAtPriceCents} hint="Shown struck through. Leave empty for none.">
          {(f) => <input {...f} inputMode="decimal" value={compareAt} onChange={(e) => setCompareAt(e.target.value)} />}
        </Field>
        <Field label="Low-stock alert at" error={all.lowStockThreshold} hint="Flag the variant when available units drop to this.">
          {(f) => <input {...f} inputMode="numeric" value={threshold} onChange={(e) => setThreshold(e.target.value)} />}
        </Field>
        <div className="field">
          <span className="label">Status</span>
          <label className="check">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
            Can be bought
          </label>
        </div>
      </div>
      <p className="muted small">Price changes apply to new orders only; existing orders keep the price they were placed at.</p>
      {save.error && !Object.keys(save.error.fieldErrors()).length && <Alert>{save.error.message}</Alert>}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={save.pending}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={save.pending}>
          {save.pending ? "Saving…" : "Save variant"}
        </button>
      </div>
    </form>
  );
}

function AddVariantDialog({ product, open, onClose, onSaved }: { product: AdminProduct; open: boolean; onClose: () => void; onSaved: (p: AdminProduct) => void }) {
  return (
    <Modal open={open} title="Add variant" onClose={onClose}>
      {open && <AddVariantForm product={product} onCancel={onClose} onSaved={onSaved} />}
    </Modal>
  );
}

function AddVariantForm({ product, onCancel, onSaved }: { product: AdminProduct; onCancel: () => void; onSaved: (p: AdminProduct) => void }) {
  const [options, setOptions] = useState<Record<string, string>>(Object.fromEntries(product.options.map((o) => [o.name, ""])));
  const [sku, setSku] = useState("");
  const [price, setPrice] = useState(product.variants[0] ? centsToInput(product.variants[0].priceCents) : "");
  const [stock, setStock] = useState("0");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useMutation((body: object) => api<{ product: AdminProduct }>(`/admin/products/${product.id}/variants`, { method: "POST", body }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local: Record<string, string> = {};
    for (const o of product.options) if (!options[o.name]?.trim()) local[`options.${o.name}`] = `Enter a ${o.name.toLowerCase()}.`;
    const priceCents = parseDollars(price);
    if (priceCents === null) local.priceCents = "Enter a price like 19.99.";
    if (!sku.trim()) local.sku = "Enter a SKU.";
    if (!/^\d{1,7}$/.test(stock.trim())) local.initialStock = "Whole number, 0 or more.";
    setErrors(local);
    if (Object.keys(local).length || priceCents === null) return;
    const res = await save.run({
      sku: sku.trim(),
      priceCents,
      initialStock: Number(stock),
      options: Object.fromEntries(Object.entries(options).map(([k, v]) => [k, v.trim()])),
    });
    if (res) onSaved(res.product);
  }

  const all = { ...errors, ...(save.error?.fieldErrors() ?? {}) };
  return (
    <form onSubmit={submit} noValidate>
      <div className="form-grid">
        {product.options.map((o) => (
          <Field key={o.name} label={o.name} error={all[`options.${o.name}`]} hint={`Existing: ${o.values.join(", ")}. A new value is added to the option.`}>
            {(f) => (
              <>
                <input {...f} list={`values-${o.name}`} value={options[o.name] ?? ""} maxLength={50} onChange={(e) => setOptions({ ...options, [o.name]: e.target.value })} />
                <datalist id={`values-${o.name}`}>
                  {o.values.map((v) => (
                    <option key={v} value={v} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
        ))}
        <Field label="SKU" error={all.sku} className="span-2">
          {(f) => <input {...f} className="mono" value={sku} maxLength={64} onChange={(e) => setSku(e.target.value)} />}
        </Field>
        <Field label="Price ($)" error={all.priceCents}>
          {(f) => <input {...f} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />}
        </Field>
        <Field label="Initial stock" error={all.initialStock}>
          {(f) => <input {...f} inputMode="numeric" value={stock} onChange={(e) => setStock(e.target.value)} />}
        </Field>
      </div>
      {save.error && !Object.keys(save.error.fieldErrors()).length && <Alert>{save.error.message}</Alert>}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={save.pending}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={save.pending}>
          {save.pending ? "Adding…" : "Add variant"}
        </button>
      </div>
    </form>
  );
}

function DeleteDialog({ product, open, onClose }: { product: AdminProduct; open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  // DELETE answers 204 with no body; resolve to true so success is distinguishable from failure.
  const remove = useMutation(() => api<void>(`/admin/products/${product.id}`, { method: "DELETE" }).then(() => true));
  const [confirm, setConfirm] = useState("");
  const error: ApiError | null = remove.error;
  return (
    <Modal open={open} title="Delete this product?" onClose={onClose}>
      <p>
        <strong>{product.name}</strong> is removed from the store and from search. Past orders keep their details. This cannot be undone here; to take a product off sale
        temporarily, untick <em>Show in the store</em> instead.
      </p>
      <Field label={`Type "${product.slug}" to confirm`}>
        {(f) => <input {...f} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />}
      </Field>
      {error && <Alert>{error.message}</Alert>}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={remove.pending}>
          Keep product
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={confirm.trim() !== product.slug || remove.pending}
          onClick={async () => {
            if (await remove.run()) navigate("/products?status=deleted", { replace: true });
          }}
        >
          {remove.pending ? "Deleting…" : "Delete product"}
        </button>
      </div>
    </Modal>
  );
}

/** The colours of this style (each its own product), with "Add another colour". */
function ColoursCard({ product }: { product: AdminProduct }) {
  const colours = product.colours.length ? product.colours : [{ id: product.id, slug: product.slug, colour: product.colour, image: product.images[0] ?? null, isActive: product.isActive }];
  return (
    <section className="card">
      <header className="card-header">
        <h2>Colours</h2>
        <Link className="btn btn-sm" to={`/products/new?colourOf=${product.id}`}>
          Add colour
        </Link>
      </header>
      <p className="muted small">
        Each colour is its own product with its own photos, sizes, stock and store link. The store shows them together under “More colours”.
      </p>
      <ul className="colour-list">
        {colours.map((c) => (
          <li key={c.id} className={c.id === product.id ? "is-current" : undefined}>
            <Link to={`/products/${c.id}`} aria-current={c.id === product.id ? "page" : undefined}>
              {c.image ? <img src={c.image.url} alt="" /> : <span className="colour-list-empty" aria-hidden="true" />}
              <span>{c.colour || <span className="muted">No colour set</span>}</span>
              {!c.isActive && <Pill>Hidden</Pill>}
            </Link>
          </li>
        ))}
      </ul>
      {!product.colour && <p className="muted small">Set this product's colour in Details so buyers can tell the colours apart.</p>}
    </section>
  );
}
