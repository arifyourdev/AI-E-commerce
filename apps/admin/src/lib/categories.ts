import type { CategoryNode } from "./types";

export type CategoryChoice = { id: string; label: string; depth: number; parentId: string | null };

/** The category tree as a flat, ordered list for a <select>: parents first, children indented after them. */
export function flattenCategories(tree: CategoryNode[]): CategoryChoice[] {
  const out: CategoryChoice[] = [];
  const byPosition = <T extends { position: number; name: string }>(a: T, b: T) => a.position - b.position || a.name.localeCompare(b.name);
  for (const parent of [...tree].sort(byPosition)) {
    out.push({ id: parent.id, label: parent.name, depth: 0, parentId: null });
    for (const child of [...parent.children].sort(byPosition)) {
      out.push({ id: child.id, label: child.name, depth: 1, parentId: parent.id });
    }
  }
  return out;
}
