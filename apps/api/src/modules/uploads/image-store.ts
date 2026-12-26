import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { BadRequestError } from "../../common/errors/index.js";
import { slugify } from "../catalog/index.js";

/**
 * Product images stored on the server's own disk (the catalog is small: a few
 * hundred images). Files land in `<dir>/products/` and are served by the API
 * at `<publicPath>/products/<file>`; that path is what goes into
 * product_images.url.
 *
 * The file type is decided from the file's first bytes, never from the
 * client's Content-Type or file name, and only raster formats browsers show
 * inline are accepted (no SVG: it can carry scripts).
 */

export type ImageKind = { ext: string; mime: string };

const startsWith = (buf: Buffer, bytes: number[], offset = 0) => bytes.every((b, i) => buf[offset + i] === b);
const ascii = (buf: Buffer, start: number, end: number) => buf.subarray(start, end).toString("latin1");

/** Detects JPEG, PNG, GIF, WebP and AVIF from magic bytes; null for anything else. */
export function sniffImage(buf: Buffer): ImageKind | null {
  if (buf.length < 12) return null;
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { ext: "jpg", mime: "image/jpeg" };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ext: "png", mime: "image/png" };
  if (ascii(buf, 0, 6) === "GIF87a" || ascii(buf, 0, 6) === "GIF89a") return { ext: "gif", mime: "image/gif" };
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  if (ascii(buf, 4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(buf, 8, 12))) return { ext: "avif", mime: "image/avif" };
  return null;
}

export type StoredImage = { url: string; fileName: string; bytes: number; mime: string };

export class ImageStore {
  private readonly productsDir: string;

  constructor(
    dir: string,
    private readonly publicPath: string,
  ) {
    this.productsDir = path.join(dir, "products");
  }

  /** Creates the folder if needed. Call once at startup. */
  async init(): Promise<void> {
    await mkdir(this.productsDir, { recursive: true });
  }

  /**
   * Saves one image. `nameHint` (usually the original file name) only makes the
   * stored name readable, e.g. "canvas-tote-3f9a1c2b.jpg"; a random suffix
   * keeps every name unique, so files are never overwritten.
   */
  async save(data: Buffer, nameHint = ""): Promise<StoredImage> {
    const kind = sniffImage(data);
    if (!kind) throw new BadRequestError("UNSUPPORTED_IMAGE", "Upload a JPEG, PNG, WebP, GIF or AVIF image.");
    const base = slugify(nameHint.replace(/\.[a-z0-9]{1,5}$/i, ""), 60) || "image";
    const fileName = `${base}-${randomBytes(4).toString("hex")}.${kind.ext}`;
    await writeFile(path.join(this.productsDir, fileName), data, { flag: "wx" });
    return { url: `${this.publicPath}/products/${fileName}`, fileName, bytes: data.length, mime: kind.mime };
  }
}
