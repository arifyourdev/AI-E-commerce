/** One line of a stock operation: a variant and a positive quantity. */
export type StockLine = { variantId: string; quantity: number };

/** A variant's stock counters after an operation. */
export type StockLevel = {
  variantId: string;
  stockOnHand: number;
  stockReserved: number;
  lowStockThreshold: number;
};

/** Reasons an admin can give for a manual change (INITIAL_STOCK, SALE and REFUND_RESTOCK are written by the system). */
export const ADMIN_ADJUSTMENT_REASONS = ["RESTOCK", "ADJUSTMENT"] as const;
export type AdminAdjustmentReason = (typeof ADMIN_ADJUSTMENT_REASONS)[number];

export type MovementReason = "INITIAL_STOCK" | AdminAdjustmentReason | "SALE" | "REFUND_RESTOCK";

export type NewMovement = {
  variantId: string;
  delta: number;
  stockAfter: number;
  reason: MovementReason;
  orderId: string | null;
  actorUserId: string | null;
  note: string | null;
};

/** An audit row of inventory_movements (INV-2). */
export type Movement = {
  /** BIGSERIAL, sent as a string because JSON numbers lose precision above 2^53. */
  id: string;
  variantId: string;
  delta: number;
  stockAfter: number;
  reason: MovementReason;
  orderId: string | null;
  actorUserId: string | null;
  note: string | null;
  createdAt: Date;
};

/** What admins see for one variant. */
export type VariantStockView = {
  variantId: string;
  productId: string;
  productName: string;
  sku: string;
  /** e.g. "colour=black|size=m"; empty for a product's single default variant. */
  optionSignature: string;
  stockOnHand: number;
  stockReserved: number;
  available: number;
  lowStockThreshold: number;
  /** available <= lowStockThreshold (INV-5); includes out of stock. */
  lowStock: boolean;
  isActive: boolean;
};

export type Page<T> = { items: T[]; page: number; limit: number; hasMore: boolean };
