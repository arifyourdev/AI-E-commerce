import { describe, expect, it } from "vitest";
import { escapeLike, optionSignature, SLUG_PATTERN, slugify } from "../../src/modules/catalog/catalog.utils.js";

describe("slugify", () => {
  it.each([
    ["Classic Tee", "classic-tee"],
    ["  Crème Brûlée Mug (Large)  ", "creme-brulee-mug-large"],
    ["100% Cotton -- Tee!!", "100-cotton-tee"],
    ["Ärger & Öl", "arger-ol"],
  ])("%s → %s", (input, expected) => {
    expect(slugify(input)).toBe(expected);
    expect(slugify(input)).toMatch(SLUG_PATTERN);
  });

  it("returns an empty string when nothing usable is left", () => {
    expect(slugify("茶杯")).toBe("");
    expect(slugify("!!!")).toBe("");
  });

  it("cuts to the maximum length without a trailing dash", () => {
    const slug = slugify("abc def ghi", 4);
    expect(slug).toBe("abc");
  });
});

describe("optionSignature", () => {
  it("is independent of key order, case and surrounding spaces", () => {
    expect(optionSignature({ Size: "M", Colour: "Black" })).toBe("colour=black|size=m");
    expect(optionSignature({ colour: " black ", SIZE: "m" })).toBe("colour=black|size=m");
  });

  it("is empty for a product without options", () => {
    expect(optionSignature({})).toBe("");
  });
});

describe("escapeLike", () => {
  it("escapes LIKE wildcards and the escape character", () => {
    expect(escapeLike("100%_off!")).toBe("100!%!_off!!");
    expect(escapeLike("plain")).toBe("plain");
  });
});
