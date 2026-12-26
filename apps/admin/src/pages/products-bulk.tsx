import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link } from "react-router";
import { Alert, PageHeader } from "../components/ui";
import { api, ApiError } from "../lib/api";
import { buildRowBody, chunk, isBlank, newRow, renameRow, resultErrors, type BulkResult, type BulkRow } from "../lib/bulk";
import { flattenCategories } from "../lib/categories";
import { useApi } from "../lib/hooks";
import type { CreateProductBody } from "../lib/product-form";
import { checkImageFile, IMAGE_ACCEPT, nameFromFileName, uploadImage } from "../lib/upload";
import type { CategoryNode } from "../lib/types";
import { CellInput } from "./product-new";

/** Products per request; the API accepts up to 25. */
const BATCH = 20;
/** Images uploading at the same time. */
const UPLOAD_CONCURRENCY = 3;
const MAX_ROWS = 300;

type Created = { id: string; name: string };

export function ProductsBulkPage() {
  const categories = useApi<{ categories: CategoryNode[] }>("/categories");
  const choices = useMemo(() => flattenCategories(categories.data?.categories ?? []), [categories.data]);

  const [rows, setRows] = useState<BulkRow[]>(() => [newRow()]);
  const [created, setCreated] = useState<Created[]>([]);
  const [creating, setCreating] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "critical" | "warning" | "good"; text: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // Upload queue: rows waiting for their file to be uploaded.
  const queue = useRef<Array<{ key: string; file: File }>>([]);
  const active = useRef(0);
  const previews = useRef(new Set<string>());
  useEffect(() => {
    const urls = previews.current;
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const update = (key: string, fn: (r: BulkRow) => BulkRow) => setRows((rs) => rs.map((r) => (r.key === key ? fn(r) : r)));
  const edit = (key: string, patch: Partial<BulkRow>, field?: string) =>
    update(key, (r) => {
      const errors = { ...r.errors };
      if (field) delete errors[field];
      delete errors.row;
      return { ...r, ...patch, errors };
    });

  function pump() {
    while (active.current < UPLOAD_CONCURRENCY && queue.current.length) {
      const job = queue.current.shift()!;
      active.current++;
      uploadImage(job.file)
        .then((img) => update(job.key, (r) => (r.image ? { ...r, image: { status: "done", preview: r.image.preview, url: img.url } } : r)))
        .catch((e: unknown) =>
          update(job.key, (r) =>
            r.image ? { ...r, image: { status: "error", preview: r.image.preview, message: e instanceof ApiError ? e.message : "Upload failed." } } : r,
          ),
        )
        .finally(() => {
          active.current--;
          pump();
        });
    }
  }

  function preview(file: File) {
    const url = URL.createObjectURL(file);
    previews.current.add(url);
    return url;
  }

  /** One new row per image, named after the file. Fills blank rows first. */
  function addFiles(files: File[]) {
    const problems: string[] = [];
    const ok = files.filter((f) => {
      const p = checkImageFile(f);
      if (p) problems.push(p);
      return !p;
    });
    // Rows and upload jobs are made here, not inside a state updater: React may
    // run updaters twice (StrictMode), which would upload every file twice.
    const room = MAX_ROWS - rows.filter((r) => !isBlank(r)).length;
    const take = ok.slice(0, Math.max(0, room));
    if (take.length < ok.length) problems.push(`Only ${MAX_ROWS} rows fit on the page; ${ok.length - take.length} images were skipped.`);
    const made = take.map((file) => {
      const row = renameRow(newRow(), nameFromFileName(file.name));
      queue.current.push({ key: row.key, file });
      return { ...row, image: { status: "uploading" as const, preview: preview(file) } };
    });
    setRows((rs) => [...rs.filter((r) => !isBlank(r)), ...made]);
    setNotice(problems.length ? { tone: "warning", text: problems.slice(0, 5).join(" ") + (problems.length > 5 ? ` …and ${problems.length - 5} more.` : "") } : null);
    // After the state update has run, so the rows exist when uploads finish.
    setTimeout(pump, 0);
  }

  function setRowImage(key: string, file: File) {
    const problem = checkImageFile(file);
    if (problem) {
      update(key, (r) => ({ ...r, errors: { ...r.errors, image: problem } }));
      return;
    }
    edit(key, { image: { status: "uploading", preview: preview(file) } }, "image");
    queue.current.push({ key, file });
    pump();
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    addFiles(Array.from(e.dataTransfer.files));
  }

  const filled = rows.filter((r) => !isBlank(r));
  const uploading = rows.filter((r) => r.image?.status === "uploading").length;

  async function createAll() {
    setNotice(null);
    // Check every row in the browser first; only valid rows are sent.
    const valid: Array<{ row: BulkRow; body: CreateProductBody }> = [];
    const local = new Map<string, Record<string, string>>();
    for (const row of filled) {
      const built = buildRowBody(row);
      if ("errors" in built) local.set(row.key, built.errors);
      else valid.push({ row, body: built.body });
    }
    setRows((rs) => rs.map((r) => ({ ...r, errors: local.get(r.key) ?? {} })));
    if (!valid.length) {
      setNotice({ tone: "critical", text: filled.length ? "Fix the highlighted fields, then try again." : "Add at least one product." });
      return;
    }

    let ok = 0;
    let failed = local.size;
    const batches = chunk(valid, BATCH);
    try {
      for (const [b, batch] of batches.entries()) {
        setCreating(`Creating ${Math.min((b + 1) * BATCH, valid.length)} of ${valid.length}…`);
        const res = await api<{ results: BulkResult[] }>("/admin/products/bulk", { method: "POST", body: { products: batch.map((v) => v.body) } });
        const errors = new Map<string, Record<string, string>>();
        const createdKeys = new Set<string>();
        const done: Created[] = [];
        for (const result of res.results) {
          const row = batch[result.index]!.row;
          if (result.ok) {
            createdKeys.add(row.key);
            done.push({ id: result.product.id, name: result.product.name });
            ok++;
          } else {
            errors.set(row.key, resultErrors(result));
            failed++;
          }
        }
        setRows((rs) => rs.filter((r) => !createdKeys.has(r.key)).map((r) => (errors.has(r.key) ? { ...r, errors: errors.get(r.key)! } : r)));
        setCreated((c) => [...done, ...c]);
      }
    } catch (e) {
      setNotice({ tone: "critical", text: `${ok} created, then the request failed: ${e instanceof ApiError ? e.message : "unknown error"} The remaining rows are still here; try again.` });
      setCreating(null);
      return;
    }
    setCreating(null);
    setRows((rs) => (rs.length ? rs : [newRow()]));
    setNotice(
      failed
        ? { tone: "warning", text: `${ok} ${ok === 1 ? "product" : "products"} created. ${failed} ${failed === 1 ? "row needs" : "rows need"} attention: see the highlighted fields.` }
        : { tone: "good", text: `${ok} ${ok === 1 ? "product" : "products"} created.` },
    );
  }

  function applyToAll(patch: Partial<BulkRow>) {
    setRows((rs) => rs.map((r) => (isBlank(r) ? r : { ...r, ...patch })));
  }

  return (
    <>
      <PageHeader
        back={{ to: "/products", label: "Products" }}
        eyebrow="Catalog"
        title="Add products in bulk"
        description="Drop product photos to start one row per photo, or add rows by hand. Each row becomes a simple product; add sizes or colours later on the product's page."
        actions={
          <button type="button" className="btn btn-primary" disabled={creating !== null || uploading > 0 || filled.length === 0} onClick={() => void createAll()}>
            {creating ?? (uploading ? `Uploading ${uploading} ${uploading === 1 ? "image" : "images"}…` : `Create ${filled.length} ${filled.length === 1 ? "product" : "products"}`)}
          </button>
        }
      />

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <div
        className={`dropzone${dragging ? " is-dragging" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <input
          ref={fileInput}
          type="file"
          accept={IMAGE_ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            addFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <p>
          <strong>Drop product images here</strong> — one product per image, named after the file.
        </p>
        <p className="muted small">JPEG, PNG, WebP, GIF or AVIF, up to 5 MB each. Stored in the shop's uploads folder.</p>
        <button type="button" className="btn btn-sm" onClick={() => fileInput.current?.click()}>
          Choose images
        </button>
      </div>

      <section className="card card-flush">
        <header className="card-header card-header-pad">
          <h2>
            Products <span className="muted small">({filled.length})</span>
          </h2>
          <div className="actions-row">
            <input
              aria-label="Set the brand of every row"
              className="select-sm brand-all"
              placeholder="Brand for all rows"
              maxLength={100}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyToAll({ brand: e.currentTarget.value.trim() });
                }
              }}
              onBlur={(e) => e.currentTarget.value.trim() && applyToAll({ brand: e.currentTarget.value.trim() })}
            />
            <select
              aria-label="Set the category of every row"
              className="select-sm"
              value=""
              onChange={(e) => e.target.value && applyToAll({ categoryId: e.target.value === "none" ? "" : e.target.value })}
            >
              <option value="">Set category for all…</option>
              <option value="none">No category</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.depth ? `— ${c.label}` : c.label}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-sm" disabled={rows.length >= MAX_ROWS} onClick={() => setRows((rs) => [...rs, newRow()])}>
              Add row
            </button>
          </div>
        </header>
        <div className="table-scroll">
          <table className="table table-form bulk-table">
            <thead>
              <tr>
                <th scope="col">Image</th>
                <th scope="col">Brand</th>
                <th scope="col">Name</th>
                <th scope="col">SKU</th>
                <th scope="col">Category</th>
                <th scope="col">Price ($)</th>
                <th scope="col">Compare at ($)</th>
                <th scope="col">Stock</th>
                <th scope="col">Visible</th>
                <th scope="col">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const label = r.name.trim() || `row ${i + 1}`;
                return (
                  <tr key={r.key} className={Object.keys(r.errors).length ? "row-invalid" : undefined}>
                    <td>
                      <RowImageCell row={r} label={label} onFile={(f) => setRowImage(r.key, f)} onRemove={() => edit(r.key, { image: null }, "image")} />
                    </td>
                    <td>
                      <CellInput label={`Brand, ${label}`} error={r.errors.brand} value={r.brand} onChange={(brand) => edit(r.key, { brand }, "brand")} />
                    </td>
                    <td>
                      <div className="cell-input cell-input-wide">
                        <input
                          aria-label={`Name, ${label}`}
                          aria-invalid={Boolean(r.errors.name)}
                          value={r.name}
                          maxLength={200}
                          onChange={(e) => update(r.key, (x) => ({ ...renameRow(x, e.target.value), errors: omit(x.errors, "name", "sku", "row") }))}
                        />
                        {r.errors.name && <p className="field-error">{r.errors.name}</p>}
                        {r.errors.row && <p className="field-error">{r.errors.row}</p>}
                      </div>
                    </td>
                    <td>
                      <CellInput label={`SKU, ${label}`} mono error={r.errors.sku} value={r.sku} onChange={(sku) => edit(r.key, { sku, skuAuto: false }, "sku")} />
                    </td>
                    <td>
                      <div className="cell-input">
                        <select aria-label={`Category, ${label}`} value={r.categoryId} onChange={(e) => edit(r.key, { categoryId: e.target.value }, "categoryId")}>
                          <option value="">None</option>
                          {choices.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.depth ? `— ${c.label}` : c.label}
                            </option>
                          ))}
                        </select>
                        {r.errors.categoryId && <p className="field-error">{r.errors.categoryId}</p>}
                      </div>
                    </td>
                    <td>
                      <CellInput label={`Price, ${label}`} error={r.errors.price} value={r.price} inputMode="decimal" placeholder="0.00" onChange={(price) => edit(r.key, { price }, "price")} />
                    </td>
                    <td>
                      <CellInput
                        label={`Compare-at price, ${label}`}
                        error={r.errors.compareAt}
                        value={r.compareAt}
                        inputMode="decimal"
                        placeholder="—"
                        onChange={(compareAt) => edit(r.key, { compareAt }, "compareAt")}
                      />
                    </td>
                    <td>
                      <CellInput label={`Stock, ${label}`} error={r.errors.stock} value={r.stock} inputMode="numeric" onChange={(stock) => edit(r.key, { stock }, "stock")} />
                    </td>
                    <td className="center">
                      <input type="checkbox" className="checkbox" aria-label={`Show ${label} in the store`} checked={r.isActive} onChange={(e) => edit(r.key, { isActive: e.target.checked })} />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`Remove ${label}`}
                        onClick={() => setRows((rs) => (rs.length === 1 ? [newRow()] : rs.filter((x) => x.key !== r.key)))}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {created.length > 0 && (
        <section className="card">
          <header className="card-header">
            <h2>Created ({created.length})</h2>
            <Link className="btn btn-sm" to="/products">
              View all products
            </Link>
          </header>
          <ul className="created-list">
            {created.map((c) => (
              <li key={c.id}>
                <Link className="link" to={`/products/${c.id}`}>
                  {c.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function omit(errors: Record<string, string>, ...keys: string[]): Record<string, string> {
  const out = { ...errors };
  for (const k of keys) delete out[k];
  return out;
}

function RowImageCell({ row, label, onFile, onRemove }: { row: BulkRow; label: string; onFile: (f: File) => void; onRemove: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const img = row.image;
  return (
    <div className="bulk-image">
      <input
        ref={input}
        type="file"
        accept={IMAGE_ACCEPT}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
      <button type="button" className="bulk-thumb" aria-label={img ? `Replace image, ${label}` : `Add image, ${label}`} onClick={() => input.current?.click()}>
        {img ? <img src={img.preview} alt="" className={img.status === "uploading" ? "is-uploading" : undefined} /> : <span aria-hidden="true">+</span>}
      </button>
      {img?.status === "uploading" && <span className="muted small">Uploading…</span>}
      {img && img.status !== "uploading" && (
        <button type="button" className="link small" onClick={onRemove}>
          Remove
        </button>
      )}
      {img?.status === "error" && <p className="field-error">{img.message}</p>}
      {row.errors.image && <p className="field-error">{row.errors.image}</p>}
    </div>
  );
}
