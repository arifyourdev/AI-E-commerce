import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ColourPhotos } from "../components/colour-photos";
import { Alert, Field, PageHeader } from "../components/ui";
import { api } from "../lib/api";
import { flattenCategories } from "../lib/categories";
import { variantLabel } from "../lib/format";
import { useApi, useMutation } from "../lib/hooks";
import {
  MAX_OPTIONS,
  buildCreateProductBody,
  cleanOptions,
  draftForNewColour,
  skuBase,
  renameSkus,
  syncVariants,
  type CreateProductBody,
  type OptionDraft,
  type ProductDraft,
  type VariantDraft,
} from "../lib/product-form";
import type { AdminProduct, CategoryNode } from "../lib/types";

const EMPTY: ProductDraft = {
  name: "",
  brand: "",
  colour: "",
  slug: "",
  description: "",
  categoryId: "",
  isActive: true,
  images: [],
  options: [],
  variants: syncVariants("", [], []),
};

export function ProductNewPage() {
  const navigate = useNavigate();
  const categories = useApi<{ categories: CategoryNode[] }>("/categories");
  const choices = useMemo(() => flattenCategories(categories.data?.categories ?? []), [categories.data]);
  const [draft, setDraft] = useState<ProductDraft>(EMPTY);
  // "Add another colour": start from that product's details, sizes and prices.
  const [params] = useSearchParams();
  const colourOf = params.get("colourOf");
  const source = useApi<{ product: AdminProduct }>(colourOf ? `/admin/products/${encodeURIComponent(colourOf)}` : null);
  useEffect(() => {
    if (source.data) setDraft(draftForNewColour(source.data.product));
    else if (!colourOf) setDraft(EMPTY);
  }, [source.data, colourOf]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useMutation((body: CreateProductBody) => api<{ product: AdminProduct }>("/admin/products", { method: "POST", body }));

  const set = <K extends keyof ProductDraft>(key: K, value: ProductDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  // SKUs follow the name and colour (CLASSIC-TEE-WHITE-M) until the admin edits them.
  function rename(name: string) {
    setDraft((d) => ({ ...d, name, variants: renameSkus(skuBase(d), skuBase({ ...d, name }), d.variants) }));
  }

  function recolour(colour: string) {
    setDraft((d) => ({ ...d, colour, variants: renameSkus(skuBase(d), skuBase({ ...d, colour }), d.variants) }));
  }

  function setOptions(options: OptionDraft[]) {
    setDraft((d) => ({ ...d, options, variants: syncVariants(skuBase(d), cleanOptions(options), d.variants) }));
  }

  function setVariant(i: number, patch: Partial<VariantDraft>) {
    setDraft((d) => ({ ...d, variants: d.variants.map((v, j) => (j === i ? { ...v, ...patch } : v)) }));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const built = buildCreateProductBody(draft);
    const colourMissing = draft.colourOf && !draft.colour.trim() ? { colour: "Enter the colour of this colourway, e.g. Red." } : null;
    if ("errors" in built || colourMissing) {
      setErrors({ ...("errors" in built ? built.errors : {}), ...colourMissing });
      return;
    }
    setErrors({});
    const res = await create.run(built.body);
    if (res) navigate(`/products/${res.product.id}`, { replace: true, state: { created: true } });
  }

  // Server field errors use the same paths as the local ones.
  const all = { ...errors, ...(create.error?.fieldErrors() ?? {}) };
  const variantErrors = Object.entries(all).filter(([k]) => k === "variants" || k === "options" || k.startsWith("options."));
  const definedOptions = cleanOptions(draft.options);

  return (
    <form onSubmit={onSubmit} noValidate>
      <PageHeader
        back={{ to: "/products", label: "Products" }}
        eyebrow="Catalog"
        title={draft.colourOf ? "New colour" : "New product"}
        description={
          source.data ? (
            <>
              Another colour of <Link className="link" to={`/products/${source.data.product.id}`}>{source.data.product.name}</Link>
              {source.data.product.colour ? ` (${source.data.product.colour})` : ""}: same details, sizes and prices. Add the colour, its photos and its stock.
            </>
          ) : undefined
        }
        actions={
          <button type="submit" className="btn btn-primary" disabled={create.pending}>
            {create.pending ? "Creating…" : "Create product"}
          </button>
        }
      />

      {create.error && !Object.keys(create.error.fieldErrors()).length && <Alert title="Could not create the product">{create.error.message}</Alert>}
      {Object.keys(all).length > 0 && <Alert title="Check the highlighted fields">Some fields need attention before the product can be created.</Alert>}

      <div className="detail-grid">
        <div className="stack">
          <section className="card">
            <header className="card-header">
              <h2>Details</h2>
            </header>
            <div className="form-grid">
              <Field label="Brand" error={all.brand} hint="Optional, e.g. Levis." className="span-2">
                {(p) => <input {...p} value={draft.brand} maxLength={100} onChange={(e) => set("brand", e.target.value)} />}
              </Field>
              <Field label="Name" error={all.name} className="span-2">
                {(p) => <input {...p} value={draft.name} maxLength={200} onChange={(e) => rename(e.target.value)} />}
              </Field>
              <Field
                label="Colour"
                error={all.colour}
                hint={draft.colourOf ? "Required: the colour of this new colourway, e.g. Red." : "Optional, e.g. White. Add other colours later with “Add another colour”."}
                className="span-2"
              >
                {(p) => <input {...p} value={draft.colour} maxLength={50} autoFocus={Boolean(colourOf)} onChange={(e) => recolour(e.target.value)} />}
              </Field>
              <Field label="URL slug" error={all.slug} hint="Optional. Generated from the name when empty." className="span-2">
                {(p) => <input {...p} value={draft.slug} maxLength={200} placeholder="classic-tee" onChange={(e) => set("slug", e.target.value)} />}
              </Field>
              <Field label="Description" error={all.description} className="span-2">
                {(p) => <textarea {...p} rows={5} maxLength={20000} value={draft.description} onChange={(e) => set("description", e.target.value)} />}
              </Field>
            </div>
          </section>

          <section className="card">
            <header className="card-header">
              <h2>Options</h2>
              {draft.options.length < MAX_OPTIONS && (
                <button type="button" className="btn btn-sm" onClick={() => setOptions([...draft.options, { name: "", values: "" }])}>
                  Add option
                </button>
              )}
            </header>
            {draft.options.length === 0 && <p className="muted">No options: the product has a single variant. Add options such as Size or Color to sell variations.</p>}
            {draft.options.map((o, i) => (
              <div className="option-row" key={i}>
                <Field label="Option name" error={all[`options.${i}.name`]}>
                  {(p) => (
                    <input
                      {...p}
                      value={o.name}
                      placeholder={i === 0 ? "Size" : "Color"}
                      maxLength={50}
                      onChange={(e) => setOptions(draft.options.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                    />
                  )}
                </Field>
                <Field label="Values (comma-separated)" error={all[`options.${i}.values`]}>
                  {(p) => (
                    <input
                      {...p}
                      value={o.values}
                      placeholder={i === 0 ? "S, M, L" : "Black, White"}
                      onChange={(e) => setOptions(draft.options.map((x, j) => (j === i ? { ...x, values: e.target.value } : x)))}
                    />
                  )}
                </Field>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm option-remove"
                  onClick={() => setOptions(draft.options.filter((_, j) => j !== i))}
                  aria-label={`Remove option ${o.name || i + 1}`}
                >
                  Remove
                </button>
              </div>
            ))}
          </section>

          <section className="card">
            <header className="card-header">
              <h2>Photos</h2>
              <span className="muted small">{draft.images.length} / 30</span>
            </header>
            <ColourPhotos
              options={definedOptions}
              images={draft.images}
              altBase={[draft.brand.trim(), draft.name.trim()].filter(Boolean).join(" ")}
              error={all.images ?? Object.entries(all).find(([k]) => k.startsWith("images."))?.[1]}
              onChange={(update) => setDraft((d) => ({ ...d, images: update(d.images) }))}
            />
          </section>

          <section className="card card-flush">
            <header className="card-header card-header-pad">
              <h2>Variants</h2>
              <span className="muted small">
                {draft.variants.length} {draft.variants.length === 1 ? "variant" : "variants"}
              </span>
            </header>
            {variantErrors.map(([k, msg]) => (
              <div className="card-pad" key={k}>
                <Alert>{msg}</Alert>
              </div>
            ))}
            <div className="table-scroll">
              <table className="table table-form">
                <thead>
                  <tr>
                    {definedOptions.length > 0 && <th scope="col">Variant</th>}
                    <th scope="col">SKU</th>
                    <th scope="col">Price ($)</th>
                    <th scope="col">Compare at ($)</th>
                    <th scope="col">Initial stock</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.variants.map((v, i) => (
                    <tr key={variantLabel(v.options)}>
                      {definedOptions.length > 0 && <td className="nowrap">{variantLabel(v.options)}</td>}
                      <td>
                        <CellInput label={`SKU, ${variantLabel(v.options)}`} error={all[`variants.${i}.sku`]} value={v.sku} onChange={(sku) => setVariant(i, { sku })} mono />
                      </td>
                      <td>
                        <CellInput
                          label={`Price, ${variantLabel(v.options)}`}
                          error={all[`variants.${i}.priceCents`]}
                          value={v.price}
                          inputMode="decimal"
                          placeholder="0.00"
                          onChange={(price) => setVariant(i, { price })}
                        />
                      </td>
                      <td>
                        <CellInput
                          label={`Compare-at price, ${variantLabel(v.options)}`}
                          error={all[`variants.${i}.compareAtPriceCents`]}
                          value={v.compareAt}
                          inputMode="decimal"
                          placeholder="—"
                          onChange={(compareAt) => setVariant(i, { compareAt })}
                        />
                      </td>
                      <td>
                        <CellInput
                          label={`Initial stock, ${variantLabel(v.options)}`}
                          error={all[`variants.${i}.initialStock`]}
                          value={v.stock}
                          inputMode="numeric"
                          onChange={(stock) => setVariant(i, { stock })}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <aside className="stack">
          <section className="card">
            <header className="card-header">
              <h2>Visibility</h2>
            </header>
            <label className="check">
              <input type="checkbox" checked={draft.isActive} onChange={(e) => set("isActive", e.target.checked)} />
              Show in the store
            </label>
            <p className="muted small">Hidden products keep their stock and can be shown later.</p>
          </section>
          <section className="card">
            <header className="card-header">
              <h2>Category</h2>
            </header>
            <Field label="Category" error={all.categoryId}>
              {(p) => (
                <select {...p} value={draft.categoryId} onChange={(e) => set("categoryId", e.target.value)}>
                  <option value="">No category</option>
                  {choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.depth ? `— ${c.label}` : c.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </section>
        </aside>
      </div>
    </form>
  );
}

/** An input inside a table cell, with an accessible name and its own error line. */
export function CellInput({
  label,
  value,
  onChange,
  error,
  mono,
  inputMode,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  mono?: boolean;
  inputMode?: "decimal" | "numeric";
  placeholder?: string;
}) {
  return (
    <div className={mono ? "cell-input cell-input-wide" : "cell-input"}>
      <input
        aria-label={label}
        aria-invalid={Boolean(error)}
        className={mono ? "mono" : undefined}
        value={value}
        inputMode={inputMode}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && <p className="field-error">{error}</p>}
    </div>
  );
}
