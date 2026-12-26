/**
 * Development seed data: one admin user, categories and sample products
 * with variants and stock.
 *
 * Safe to run more than once: rows are matched by email / slug / SKU and
 * existing rows are left alone (admin passwords and stock levels are never
 * reset by a re-run).
 *
 * Usage:  SEED_ADMIN_EMAIL=admin@example.com SEED_ADMIN_PASSWORD='…' npx prisma db seed
 */
import bcrypt from "bcrypt";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
// Same canonical rule as the catalog module (one source of truth).
import { optionSignature } from "../src/modules/catalog/catalog.utils.js";

const BCRYPT_COST = 12;

// ---------------------------------------------------------------------------
// Sample catalog
// ---------------------------------------------------------------------------

type SeedVariant = {
  sku: string;
  /** Option name → value, e.g. { Size: "M", Colour: "Black" }. Empty for a default variant. */
  options: Record<string, string>;
  priceCents: number;
  compareAtPriceCents?: number;
  stock: number;
  lowStockThreshold?: number;
};

type SeedProduct = {
  name: string;
  slug: string;
  categorySlug: string;
  description: string;
  images: { url: string; alt: string }[];
  /** Option types in display order, with their values in display order. */
  options: { name: string; values: string[] }[];
  variants: SeedVariant[];
};

const categories = [
  { name: "Apparel", slug: "apparel", position: 0 },
  { name: "Kitchen", slug: "kitchen", position: 1 },
  { name: "Bags", slug: "bags", position: 2 },
];

const products: SeedProduct[] = [
  {
    name: "Classic Tee",
    slug: "classic-tee",
    categorySlug: "apparel",
    description: "Heavyweight 100% cotton T-shirt with a relaxed fit.",
    images: [{ url: "/images/products/classic-tee.jpg", alt: "Classic Tee" }],
    options: [
      { name: "Size", values: ["S", "M", "L"] },
      { name: "Colour", values: ["Black", "White"] },
    ],
    variants: [
      { sku: "TEE-BLK-S", options: { Size: "S", Colour: "Black" }, priceCents: 1999, stock: 25 },
      { sku: "TEE-BLK-M", options: { Size: "M", Colour: "Black" }, priceCents: 1999, stock: 40 },
      { sku: "TEE-BLK-L", options: { Size: "L", Colour: "Black" }, priceCents: 2199, stock: 15 },
      { sku: "TEE-WHT-S", options: { Size: "S", Colour: "White" }, priceCents: 1999, stock: 20 },
      { sku: "TEE-WHT-M", options: { Size: "M", Colour: "White" }, priceCents: 1999, stock: 4 },
      { sku: "TEE-WHT-L", options: { Size: "L", Colour: "White" }, priceCents: 2199, stock: 0 },
    ],
  },
  {
    name: "Stoneware Mug",
    slug: "stoneware-mug",
    categorySlug: "kitchen",
    description: "350 ml hand-glazed stoneware mug. Dishwasher safe.",
    images: [{ url: "/images/products/stoneware-mug.jpg", alt: "Stoneware Mug" }],
    options: [],
    variants: [{ sku: "MUG-STONE", options: {}, priceCents: 1499, compareAtPriceCents: 1899, stock: 60 }],
  },
  {
    name: "Ceramic Pour-Over",
    slug: "ceramic-pour-over",
    categorySlug: "kitchen",
    description: "Single-cup ceramic coffee dripper.",
    images: [{ url: "/images/products/ceramic-pour-over.jpg", alt: "Ceramic Pour-Over" }],
    options: [],
    // Below its low-stock threshold, so it shows on the admin dashboard.
    variants: [{ sku: "POUR-CER", options: {}, priceCents: 3499, stock: 3, lowStockThreshold: 5 }],
  },
  {
    name: "Canvas Tote",
    slug: "canvas-tote",
    categorySlug: "bags",
    description: "Heavy cotton canvas tote with an inside pocket.",
    images: [{ url: "/images/products/canvas-tote.jpg", alt: "Canvas Tote" }],
    options: [{ name: "Colour", values: ["Natural", "Navy"] }],
    variants: [
      { sku: "TOTE-NAT", options: { Colour: "Natural" }, priceCents: 2499, stock: 30 },
      { sku: "TOTE-NVY", options: { Colour: "Navy" }, priceCents: 2499, stock: 12 },
    ],
  },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

async function seedAdmin(prisma: PrismaClient): Promise<void> {
  const email = requireEnv("SEED_ADMIN_EMAIL").trim().toLowerCase();
  const password = requireEnv("SEED_ADMIN_PASSWORD");
  if (password.length < 12) throw new Error("SEED_ADMIN_PASSWORD must be at least 12 characters");

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`admin: ${email} already exists (left unchanged)`);
    return;
  }
  await prisma.user.create({
    data: {
      email,
      name: "Store Admin",
      role: "ADMIN",
      passwordHash: await bcrypt.hash(password, BCRYPT_COST),
    },
  });
  console.log(`admin: created ${email}`);
}

async function seedCategories(prisma: PrismaClient): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const c of categories) {
    const row = await prisma.category.upsert({
      where: { slug: c.slug },
      update: {},
      create: c,
    });
    ids.set(c.slug, row.id);
  }
  console.log(`categories: ${ids.size}`);
  return ids;
}

async function seedProduct(prisma: PrismaClient, p: SeedProduct, categoryId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const product = await tx.product.upsert({
      where: { slug: p.slug },
      update: {},
      create: {
        name: p.name,
        slug: p.slug,
        description: p.description,
        categoryId,
        images: { create: p.images.map((img, position) => ({ ...img, position })) },
      },
    });

    // Option types and their values; remember value IDs by "Option:Value".
    const valueIds = new Map<string, string>();
    for (const [optPos, opt] of p.options.entries()) {
      const option = await tx.productOption.upsert({
        where: { productId_name: { productId: product.id, name: opt.name } },
        update: {},
        create: { productId: product.id, name: opt.name, position: optPos },
      });
      for (const [valPos, value] of opt.values.entries()) {
        const row = await tx.productOptionValue.upsert({
          where: { optionId_value: { optionId: option.id, value } },
          update: {},
          create: { optionId: option.id, value, position: valPos },
        });
        valueIds.set(`${opt.name}:${value}`, row.id);
      }
    }

    for (const v of p.variants) {
      const existing = await tx.productVariant.findUnique({ where: { sku: v.sku } });
      if (existing) continue; // never reset stock or price on a re-run

      const variant = await tx.productVariant.create({
        data: {
          productId: product.id,
          sku: v.sku,
          optionSignature: optionSignature(v.options),
          priceCents: v.priceCents,
          compareAtPriceCents: v.compareAtPriceCents ?? null,
          stockOnHand: v.stock,
          lowStockThreshold: v.lowStockThreshold ?? 5,
          optionValues: {
            create: Object.entries(v.options).map(([name, value]) => {
              const optionValueId = valueIds.get(`${name}:${value}`);
              if (!optionValueId) throw new Error(`${v.sku}: unknown option ${name}=${value}`);
              return { optionValueId };
            }),
          },
        },
      });

      if (v.stock > 0) {
        await tx.inventoryMovement.create({
          data: {
            variantId: variant.id,
            delta: v.stock,
            stockAfter: v.stock,
            reason: "INITIAL_STOCK",
            note: "seed",
          },
        });
      }
    }

    // Keep the denormalised price range in step with the active variants.
    const range = await tx.productVariant.aggregate({
      where: { productId: product.id, isActive: true },
      _min: { priceCents: true },
      _max: { priceCents: true },
    });
    await tx.product.update({
      where: { id: product.id },
      data: { minPriceCents: range._min.priceCents, maxPriceCents: range._max.priceCents },
    });
  });
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production" && process.env.SEED_ALLOW_PRODUCTION !== "true") {
    throw new Error("Refusing to seed a production database (set SEED_ALLOW_PRODUCTION=true to override)");
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg(requireEnv("DATABASE_URL")) });
  try {
    await seedAdmin(prisma);
    const categoryIds = await seedCategories(prisma);
    for (const p of products) {
      const categoryId = categoryIds.get(p.categorySlug);
      if (!categoryId) throw new Error(`${p.slug}: unknown category ${p.categorySlug}`);
      await seedProduct(prisma, p, categoryId);
    }
    console.log(`products: ${products.length}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
