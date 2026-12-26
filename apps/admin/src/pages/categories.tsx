import { useState, type FormEvent } from "react";
import { Alert, EmptyState, ErrorState, Field, Modal, PageHeader, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { useApi, useMutation } from "../lib/hooks";
import type { CategoryNode, CategoryRef } from "../lib/types";

type Editing = { mode: "create"; parentId: string | null } | { mode: "edit"; category: CategoryRef & { position: number }; parentId: string | null };

/** Categories are two levels deep (docs/06): top-level categories and their sub-categories. */
export function CategoriesPage() {
  const res = useApi<{ categories: CategoryNode[] }>("/categories");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<CategoryRef | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const tree = res.data?.categories ?? [];

  const done = (message: string) => {
    setEditing(null);
    setDeleting(null);
    setNotice(message);
    res.reload();
  };

  return (
    <>
      <PageHeader
        eyebrow="Catalog"
        title="Categories"
        description="Organise the store's navigation. Categories can have one level of sub-categories."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => (setNotice(null), setEditing({ mode: "create", parentId: null }))}>
            New category
          </button>
        }
      />
      {notice && (
        <Alert tone="good">
          {notice} <span className="muted small">The store shows changes within a minute.</span>
        </Alert>
      )}
      {res.status === "error" && <ErrorState error={res.error} onRetry={res.reload} />}
      {!res.data && res.status === "loading" && (
        <div className="card-loading">
          <Spinner />
        </div>
      )}
      {res.data && tree.length === 0 && <EmptyState title="No categories yet" />}

      <div className="stack">
        {[...tree]
          .sort((a, b) => a.position - b.position)
          .map((c) => (
            <section className="card" key={c.id}>
              <header className="card-header">
                <div>
                  <h2>{c.name}</h2>
                  <p className="muted small mono">/categories/{c.slug}</p>
                </div>
                <div className="row-actions">
                  <button type="button" className="btn btn-sm" onClick={() => (setNotice(null), setEditing({ mode: "create", parentId: c.id }))}>
                    Add sub-category
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => (setNotice(null), setEditing({ mode: "edit", category: c, parentId: null }))}>
                    Edit
                  </button>
                  <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => (setNotice(null), setDeleting(c))}>
                    Delete
                  </button>
                </div>
              </header>
              {c.children.length > 0 ? (
                <ul className="subcats">
                  {[...c.children]
                    .sort((a, b) => a.position - b.position)
                    .map((s) => (
                      <li key={s.id}>
                        <span>
                          {s.name} <span className="muted small mono">/{s.slug}</span>
                        </span>
                        <span className="row-actions">
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => (setNotice(null), setEditing({ mode: "edit", category: s, parentId: c.id }))}>
                            Edit
                          </button>
                          <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => (setNotice(null), setDeleting(s))}>
                            Delete
                          </button>
                        </span>
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="muted small">No sub-categories.</p>
              )}
            </section>
          ))}
      </div>

      <Modal open={editing !== null} title={editing?.mode === "edit" ? `Edit ${editing.category.name}` : editing?.parentId ? "New sub-category" : "New category"} onClose={() => setEditing(null)}>
        {editing && (
          <CategoryForm
            key={editing.mode === "edit" ? editing.category.id : `new-${editing.parentId ?? "root"}`}
            editing={editing}
            parents={tree}
            onCancel={() => setEditing(null)}
            onSaved={(name) => done(editing.mode === "edit" ? `${name} saved.` : `${name} created.`)}
          />
        )}
      </Modal>
      <Modal open={deleting !== null} title="Delete category?" onClose={() => setDeleting(null)}>
        {deleting && <DeleteCategory category={deleting} onCancel={() => setDeleting(null)} onDeleted={() => done(`${deleting.name} deleted.`)} />}
      </Modal>
    </>
  );
}

function CategoryForm({
  editing,
  parents,
  onCancel,
  onSaved,
}: {
  editing: Editing;
  parents: CategoryNode[];
  onCancel: () => void;
  onSaved: (name: string) => void;
}) {
  const current = editing.mode === "edit" ? editing.category : null;
  const [name, setName] = useState(current?.name ?? "");
  const [slug, setSlug] = useState(current?.slug ?? "");
  const [parentId, setParentId] = useState(editing.parentId ?? "");
  const [position, setPosition] = useState(String(current?.position ?? 0));
  const save = useMutation((body: object) =>
    current
      ? api<{ category: CategoryRef }>(`/admin/categories/${current.id}`, { method: "PATCH", body })
      : api<{ category: CategoryRef }>("/admin/categories", { method: "POST", body }),
  );
  const errors = save.error?.fieldErrors() ?? {};
  // A category that has sub-categories must stay top-level (two levels only).
  const hasChildren = current ? parents.some((p) => p.id === current.id && p.children.length > 0) : false;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const pos = /^\d{1,5}$/.test(position.trim()) ? Number(position) : 0;
    const body: Record<string, unknown> = {};
    if (!current || name.trim() !== current.name) body.name = name.trim();
    if (slug.trim() && (!current || slug.trim().toLowerCase() !== current.slug)) body.slug = slug.trim().toLowerCase();
    if (!current || (parentId || null) !== editing.parentId) body.parentId = parentId || null;
    if (!current || pos !== current.position) body.position = pos;
    if (current && !Object.keys(body).length) return onCancel();
    const res = await save.run(body);
    if (res) onSaved(res.category.name);
  }

  return (
    <form onSubmit={submit} noValidate>
      <div className="form-grid">
        <Field label="Name" error={errors.name} className="span-2">
          {(f) => <input {...f} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus />}
        </Field>
        <Field label="URL slug" error={errors.slug} hint={current ? "Changing it breaks links to the old address." : "Optional. Generated from the name."}>
          {(f) => <input {...f} value={slug} maxLength={120} onChange={(e) => setSlug(e.target.value)} />}
        </Field>
        <Field label="Position" error={errors.position} hint="Lower numbers come first.">
          {(f) => <input {...f} inputMode="numeric" value={position} onChange={(e) => setPosition(e.target.value)} />}
        </Field>
        <Field label="Parent" error={errors.parentId} className="span-2" hint={hasChildren ? "Has sub-categories, so it stays top-level." : undefined}>
          {(f) => (
            <select {...f} value={parentId} onChange={(e) => setParentId(e.target.value)} disabled={hasChildren}>
              <option value="">None (top-level)</option>
              {parents
                .filter((p) => p.id !== current?.id)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          )}
        </Field>
      </div>
      {save.error && !Object.keys(errors).length && <Alert>{save.error.message}</Alert>}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={save.pending}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={save.pending || !name.trim()}>
          {save.pending ? "Saving…" : current ? "Save" : "Create"}
        </button>
      </div>
    </form>
  );
}

function DeleteCategory({ category, onCancel, onDeleted }: { category: CategoryRef; onCancel: () => void; onDeleted: () => void }) {
  const remove = useMutation(() => api<void>(`/admin/categories/${category.id}`, { method: "DELETE" }).then(() => true));
  return (
    <>
      <p>
        <strong>{category.name}</strong> is removed from the store navigation. Its products stay in the catalog without a category. A category with sub-categories cannot
        be deleted.
      </p>
      {remove.error && <Alert>{remove.error.message}</Alert>}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={remove.pending}>
          Keep it
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={remove.pending}
          onClick={async () => {
            if (await remove.run()) onDeleted();
          }}
        >
          {remove.pending ? "Deleting…" : "Delete category"}
        </button>
      </div>
    </>
  );
}
