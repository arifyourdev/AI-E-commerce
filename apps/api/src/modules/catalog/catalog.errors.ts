import { uniqueViolationIndex } from "../../common/db/prisma.js";
import { ConflictError, UnprocessableError } from "../../common/errors/index.js";

export class SlugTakenError extends ConflictError {
  constructor(slug?: string) {
    super("SLUG_TAKEN", "This slug is already used. Choose another one.", slug ? { slug } : undefined);
  }
}

export class SkuTakenError extends ConflictError {
  constructor(skus?: string[]) {
    super("SKU_TAKEN", "A variant with this SKU already exists.", skus ? { skus } : undefined);
  }
}

export class VariantExistsError extends ConflictError {
  constructor() {
    super("VARIANT_EXISTS", "The product already has a variant with these options.");
  }
}

export class CategoryHasChildrenError extends ConflictError {
  constructor() {
    super("CATEGORY_HAS_CHILDREN", "Move or delete the sub-categories first.");
  }
}

/** 422: the request is well-formed but refers to something that cannot be used. */
export const catalogRuleErrors = {
  slugRequired: () =>
    new UnprocessableError("SLUG_REQUIRED", "No slug can be made from this name. Send a slug explicitly."),
  categoryNotFound: () => new UnprocessableError("CATEGORY_NOT_FOUND", "The category does not exist."),
  categoryTooDeep: () =>
    new UnprocessableError("CATEGORY_TOO_DEEP", "Categories are one level deep: the parent must be a top-level category."),
  categoryIsParent: () =>
    new UnprocessableError("CATEGORY_IS_PARENT", "A category with sub-categories cannot become a sub-category."),
  productHasNoOptions: () =>
    new UnprocessableError(
      "PRODUCT_HAS_NO_OPTIONS",
      "This product was created without options, so it has exactly one variant.",
    ),
  variantOptionsMismatch: (expected: string[]) =>
    new UnprocessableError("VARIANT_OPTIONS_MISMATCH", `Give exactly one value for each option: ${expected.join(", ")}.`, {
      expected,
    }),
  colourSourceNotFound: () => new UnprocessableError("COLOUR_SOURCE_NOT_FOUND", "The product to add a colour to does not exist."),
  compareAtTooLow: () =>
    new UnprocessableError("COMPARE_AT_PRICE_TOO_LOW", "compareAtPriceCents must be greater than priceCents."),
};

/**
 * Turns a unique-index violation into the matching catalog error. The unique
 * indexes are the real guard against duplicates (two admins saving at the
 * same moment); service-level checks only give nicer messages first.
 */
export function toCatalogConflict(err: unknown): unknown {
  switch (uniqueViolationIndex(err)) {
    case "products_slug_key":
    case "categories_slug_key":
      return new SlugTakenError();
    case "product_variants_sku_key":
      return new SkuTakenError();
    case "product_variants_product_id_option_signature_key":
      return new VariantExistsError();
    default:
      return err;
  }
}
