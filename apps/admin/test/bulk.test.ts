import { describe, expect, it } from "vitest";
import { buildRowBody, chunk, fieldOf, isBlank, newRow, renameRow, resultErrors } from "../src/lib/bulk";
import { nameFromFileName } from "../src/lib/upload";

describe("nameFromFileName", () => {
  it("turns a file name into a starting product name", () => {
    expect(nameFromFileName("canvas_tote-black.JPG")).toBe("Canvas Tote Black");
    expect(nameFromFileName("IMG.0042.png")).toBe("IMG 0042");
  });
});

describe("bulk rows", () => {
  it("SKU follows the name until it is edited", () => {
    const r = renameRow(newRow(), "Canvas Tote");
    expect(r.sku).toBe("CANVAS-TOTE");
    const typed = { ...r, sku: "TOTE-01", skuAuto: false };
    expect(renameRow(typed, "Big Tote").sku).toBe("TOTE-01");
  });

  it("blank rows are ignored, rows with anything in them are not", () => {
    expect(isBlank(newRow())).toBe(true);
    expect(isBlank(newRow({ price: "5" }))).toBe(false);
  });

  it("builds a single-variant product with the uploaded image", () => {
    const row = {
      ...renameRow(newRow(), "Canvas Tote"),
      price: "19.99",
      stock: "4",
      categoryId: "c1",
      image: { status: "done" as const, preview: "blob:x", url: "/uploads/products/tote.jpg" },
    };
    const built = buildRowBody(row);
    expect("body" in built && built.body).toEqual({
      name: "Canvas Tote",
      brand: "",
      colour: "",
      description: "",
      categoryId: "c1",
      isActive: true,
      images: [{ url: "/uploads/products/tote.jpg", alt: "Canvas Tote", optionValue: null }],
      options: [],
      variants: [{ sku: "CANVAS-TOTE", priceCents: 1999, compareAtPriceCents: null, initialStock: 4, options: {} }],
    });
  });

  it("reports errors by column, and waits for uploads", () => {
    const built = buildRowBody(newRow({ price: "abc", stock: "-1", sku: "" }));
    expect("errors" in built && Object.keys(built.errors).sort()).toEqual(["name", "price", "sku", "stock"]);
    const uploading = buildRowBody({ ...renameRow(newRow(), "X"), price: "1", image: { status: "uploading", preview: "" } });
    expect("errors" in uploading && uploading.errors.image).toMatch(/uploading/);
  });

  it("maps API paths and codes onto row fields", () => {
    expect(fieldOf("variants.0.priceCents")).toBe("price");
    expect(fieldOf("images.0.url")).toBe("image");
    expect(fieldOf("variants")).toBe("row");
    expect(resultErrors({ index: 0, ok: false, error: { code: "SKU_TAKEN", message: "x" } })).toHaveProperty("sku");
    expect(
      resultErrors({ index: 0, ok: false, error: { code: "VALIDATION_FAILED", message: "x", details: [{ path: "variants.0.compareAtPriceCents", message: "Too low" }] } }),
    ).toEqual({ compareAt: "Too low" });
    expect(resultErrors({ index: 0, ok: false, error: { code: "INTERNAL_ERROR", message: "Oops" } })).toEqual({ row: "Oops" });
  });

  it("chunks", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});
