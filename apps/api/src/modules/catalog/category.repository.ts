import type { Db } from "../../common/db/prisma.js";

export type CategoryRecord = {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
  position: number;
};

export interface CategoryRepository {
  /** Every category, ordered by position then name. */
  listAll(db?: Db): Promise<CategoryRecord[]>;
  findById(id: string, db?: Db): Promise<CategoryRecord | null>;
  hasChildren(id: string, db?: Db): Promise<boolean>;
  create(data: Omit<CategoryRecord, "id">, db?: Db): Promise<CategoryRecord>;
  update(id: string, data: Partial<Omit<CategoryRecord, "id">>, db?: Db): Promise<CategoryRecord>;
  delete(id: string, db?: Db): Promise<boolean>;
  /**
   * Serialises category-tree changes for the rest of the transaction, so two
   * concurrent moves cannot together create a second level (A under B while
   * B moves under C). Category writes are rare, so one global lock is fine.
   */
  lockTree(tx: Db): Promise<void>;
}

const select = { id: true, name: true, slug: true, parentId: true, position: true } as const;

export class PrismaCategoryRepository implements CategoryRepository {
  constructor(private readonly prisma: Db) {}

  listAll(db: Db = this.prisma): Promise<CategoryRecord[]> {
    return db.category.findMany({ select, orderBy: [{ position: "asc" }, { name: "asc" }] });
  }

  findById(id: string, db: Db = this.prisma): Promise<CategoryRecord | null> {
    return db.category.findUnique({ where: { id }, select });
  }

  async hasChildren(id: string, db: Db = this.prisma): Promise<boolean> {
    return (await db.category.count({ where: { parentId: id } })) > 0;
  }

  create(data: Omit<CategoryRecord, "id">, db: Db = this.prisma): Promise<CategoryRecord> {
    return db.category.create({ data, select });
  }

  update(id: string, data: Partial<Omit<CategoryRecord, "id">>, db: Db = this.prisma): Promise<CategoryRecord> {
    return db.category.update({ where: { id }, data, select });
  }

  async delete(id: string, db: Db = this.prisma): Promise<boolean> {
    // products.category_id is ON DELETE SET NULL: the products stay, uncategorised.
    return (await db.category.deleteMany({ where: { id } })).count === 1;
  }

  async lockTree(tx: Db): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('catalog.categories'))`;
  }
}
