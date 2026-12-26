import { useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { Alert, EmptyState, ErrorState, Modal, PageHeader, Pagination, Pill, SkeletonRows, usePageParam } from "../components/ui";
import { api, queryString } from "../lib/api";
import { formatDate, formatDateTime } from "../lib/format";
import { useApi, useMutation, useSession } from "../lib/hooks";
import type { Page, Role, UserSummary } from "../lib/types";

const LIMIT = 50;

export function UsersPage() {
  const [params, setParams] = useSearchParams();
  const page = usePageParam();
  const q = params.get("q") ?? "";
  const role = params.get("role") === "ADMIN" || params.get("role") === "CUSTOMER" ? (params.get("role") as Role) : undefined;
  const users = useApi<Page<UserSummary>>(`/admin/users${queryString({ q, role, page, limit: LIMIT })}`);
  const session = useSession();
  const meId = session.status === "signed-in" ? session.user.id : null;
  const [target, setTarget] = useState<UserSummary | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function update(next: Record<string, string | undefined>) {
    const sp = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    sp.delete("page");
    setParams(sp);
  }

  function onSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = new FormData(e.currentTarget).get("q");
    update({ q: typeof value === "string" && value.trim() ? value.trim() : undefined });
  }

  return (
    <>
      <PageHeader eyebrow="Access" title="Users" description="Customer and staff accounts. Promote a trusted person to admin, or demote an admin to customer." />

      <div className="toolbar toolbar-inline">
        <div className="chips" role="group" aria-label="Filter by role">
          {([undefined, "ADMIN", "CUSTOMER"] as const).map((r) => (
            <button key={r ?? "all"} type="button" className={`chip${role === r ? " active" : ""}`} aria-pressed={role === r} onClick={() => update({ role: r })}>
              {r === undefined ? "All" : r === "ADMIN" ? "Admins" : "Customers"}
            </button>
          ))}
        </div>
        <form className="search" onSubmit={onSearch} role="search" key={q}>
          <label className="sr-only" htmlFor="user-q">
            Search users
          </label>
          <input id="user-q" name="q" type="search" placeholder="Name or email" defaultValue={q} maxLength={100} />
          <button type="submit" className="btn">
            Search
          </button>
        </form>
      </div>

      {notice && <Alert tone="good">{notice}</Alert>}
      {users.status === "error" && <ErrorState error={users.error} onRetry={users.reload} />}

      <div className="card card-flush">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Role</th>
              <th scope="col">Joined</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          {!users.data && users.status === "loading" ? (
            <SkeletonRows cols={5} />
          ) : (
            <tbody className={users.status === "loading" ? "is-reloading" : undefined}>
              {users.data?.items.map((u) => {
                const locked = u.lockedUntil !== null && new Date(u.lockedUntil) > new Date();
                return (
                  <tr key={u.id}>
                    <td>
                      {u.name}
                      {u.id === meId && <span className="muted small"> (you)</span>}
                    </td>
                    <td className="break">{u.email}</td>
                    <td>
                      {u.role === "ADMIN" ? <Pill tone="info">Admin</Pill> : <span>Customer</span>}
                      {locked && (
                        <>
                          {" "}
                          <span title={`Locked until ${formatDateTime(u.lockedUntil!)}`}>
                            <Pill tone="warning">Locked</Pill>
                          </span>
                        </>
                      )}
                    </td>
                    <td className="nowrap">{formatDate(u.createdAt)}</td>
                    <td className="row-actions">
                      {u.id !== meId && (
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => (setNotice(null), setTarget(u))}>
                          {u.role === "ADMIN" ? "Make customer" : "Make admin"}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          )}
        </table>
        {users.data?.items.length === 0 && <EmptyState title="No users match" />}
      </div>
      {users.data && <Pagination page={page} hasMore={users.data.hasMore} />}

      <RoleDialog
        user={target}
        onClose={() => setTarget(null)}
        onSaved={(u) => {
          setTarget(null);
          setNotice(`${u.name} is now ${u.role === "ADMIN" ? "an admin" : "a customer"}.`);
          users.reload();
        }}
      />
    </>
  );
}

function RoleDialog({ user, onClose, onSaved }: { user: UserSummary | null; onClose: () => void; onSaved: (u: UserSummary) => void }) {
  const save = useMutation((id: string, role: Role) => api<{ user: UserSummary }>(`/admin/users/${id}/role`, { method: "PATCH", body: { role } }));
  if (!user) return null;
  const next: Role = user.role === "ADMIN" ? "CUSTOMER" : "ADMIN";
  return (
    <Modal
      open
      title={next === "ADMIN" ? "Make this user an admin?" : "Remove admin access?"}
      onClose={() => {
        save.reset();
        onClose();
      }}
    >
      {next === "ADMIN" ? (
        <p>
          <strong>{user.name}</strong> ({user.email}) will be able to change products, stock, orders and other users&apos; roles. Only promote people you trust.
        </p>
      ) : (
        <p>
          <strong>{user.name}</strong> ({user.email}) becomes a customer. They are signed out everywhere; an admin page they have open stops working within 15 minutes, when its access token expires.
        </p>
      )}
      <p className="muted small">The change is recorded in the audit log with your account.</p>
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={save.pending}>
          Cancel
        </button>
        <button
          type="button"
          className={`btn ${next === "ADMIN" ? "btn-primary" : "btn-danger"}`}
          disabled={save.pending}
          onClick={async () => {
            const res = await save.run(user.id, next);
            if (res) onSaved(res.user);
          }}
        >
          {save.pending ? "Saving…" : next === "ADMIN" ? "Make admin" : "Make customer"}
        </button>
      </div>
    </Modal>
  );
}
