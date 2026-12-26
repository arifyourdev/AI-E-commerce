import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ImageStore, sniffImage } from "../../src/modules/uploads/index.js";

const pad = (head: number[] | string) => {
  const bytes = typeof head === "string" ? Buffer.from(head, "latin1") : Buffer.from(head);
  return Buffer.concat([bytes, Buffer.alloc(32)]);
};

const PNG = pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("sniffImage", () => {
  it.each([
    ["jpg", pad([0xff, 0xd8, 0xff, 0xe0])],
    ["png", PNG],
    ["gif", pad("GIF89a")],
    ["webp", pad("RIFF\x00\x00\x00\x00WEBP")],
    ["avif", pad("\x00\x00\x00\x1cftypavif")],
  ])("recognises %s", (ext, buf) => {
    expect(sniffImage(buf)?.ext).toBe(ext);
  });

  it.each([
    ["svg", pad('<svg xmlns="http://www.w3.org/2000/svg">')],
    ["html", pad("<!DOCTYPE html><script>")],
    ["too short", Buffer.from([0xff, 0xd8, 0xff])],
  ])("rejects %s", (_name, buf) => {
    expect(sniffImage(buf)).toBeNull();
  });
});

describe("ImageStore", () => {
  let dir: string;
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("stores a file under products/ with a readable, unique name and returns its public URL", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "img-store-"));
    const store = new ImageStore(dir, "/uploads");
    await store.init();

    const a = await store.save(PNG, "Canvas Tote (Black).PNG");
    const b = await store.save(PNG, "Canvas Tote (Black).PNG");
    expect(a.fileName).toMatch(/^canvas-tote-black-[0-9a-f]{8}\.png$/);
    expect(a.url).toBe(`/uploads/products/${a.fileName}`);
    expect(a.mime).toBe("image/png");
    expect(b.fileName).not.toBe(a.fileName);
    expect(await readFile(path.join(dir, "products", a.fileName))).toEqual(PNG);
    expect((await readdir(path.join(dir, "products"))).length).toBe(2);
  });

  it("uses the detected type, not the file name, and refuses non-images", async () => {
    const store = new ImageStore(dir, "/uploads");
    expect((await store.save(PNG, "photo.jpg")).fileName).toMatch(/^photo-[0-9a-f]{8}\.png$/);
    expect((await store.save(PNG, "../../etc/passwd")).fileName).toMatch(/^etc-passwd-[0-9a-f]{8}\.png$/);
    await expect(store.save(pad("<svg>"), "x.svg")).rejects.toMatchObject({ code: "UNSUPPORTED_IMAGE" });
  });
});
