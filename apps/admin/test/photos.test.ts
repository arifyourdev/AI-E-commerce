import { describe, expect, it } from "vitest";
import { colourOption, movePhoto, orderPhotos, photoGroups } from "../src/lib/photos";

const colour = { name: "Colour", values: ["White", "Red"] };
const imgs = [
  { url: "/w1.jpg", alt: "", optionValue: "White" },
  { url: "/any.jpg", alt: "", optionValue: null },
  { url: "/r1.jpg", alt: "", optionValue: "Red" },
  { url: "/w2.jpg", alt: "", optionValue: "White" },
];

describe("photos by colour", () => {
  it("finds the colour option by name", () => {
    expect(colourOption([{ name: "Size", values: ["S"] }, { name: "Colours", values: ["Red"] }])?.name).toBe("Colours");
    expect(colourOption([{ name: "Color", values: [] }])).toBeUndefined();
    expect(colourOption([{ name: "Size", values: ["S"] }])).toBeUndefined();
  });

  it("groups photos per colour value, then the shared ones", () => {
    expect(photoGroups(imgs, colour).map((g) => [g.value, g.items.map((i) => i.image.url)])).toEqual([
      ["White", ["/w1.jpg", "/w2.jpg"]],
      ["Red", ["/r1.jpg"]],
      [null, ["/any.jpg"]],
    ]);
    // Without a colour option everything is one list.
    expect(photoGroups(imgs, undefined).at(-1)?.items).toHaveLength(4);
  });

  it("orders photos by colour for saving", () => {
    expect(orderPhotos(imgs, colour).map((i) => i.url)).toEqual(["/w1.jpg", "/w2.jpg", "/r1.jpg", "/any.jpg"]);
    expect(orderPhotos(imgs, undefined).every((i) => i.optionValue === null)).toBe(true);
  });

  it("moves a photo within its own colour only", () => {
    const ordered = orderPhotos(imgs, colour);
    expect(movePhoto(ordered, 1, -1, colour).map((i) => i.url)).toEqual(["/w2.jpg", "/w1.jpg", "/r1.jpg", "/any.jpg"]);
    expect(movePhoto(ordered, 2, -1, colour)).toBe(ordered); // first Red photo: nowhere to go
  });
});
