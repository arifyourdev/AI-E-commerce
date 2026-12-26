import { api, ApiError, queryString } from "./api";

/**
 * Product image uploads. The API stores the file in its uploads folder and
 * returns the path to save on the product ("/uploads/products/tee-1a2b3c4d.jpg").
 */

export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/avif";
/** Same limit as the API's UPLOAD_MAX_BYTES default. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type UploadedImage = { url: string; fileName: string; bytes: number; mime: string };

/** A problem the browser can see before uploading, or null. */
export function checkImageFile(file: File): string | null {
  if (!IMAGE_ACCEPT.split(",").includes(file.type)) return `${file.name}: use a JPEG, PNG, WebP, GIF or AVIF image.`;
  if (file.size > MAX_IMAGE_BYTES) return `${file.name} is larger than 5 MB.`;
  return null;
}

export async function uploadImage(file: File): Promise<UploadedImage> {
  const problem = checkImageFile(file);
  if (problem) throw new ApiError(400, "UNSUPPORTED_IMAGE", problem);
  const res = await api<{ image: UploadedImage }>(`/admin/uploads/images${queryString({ name: file.name })}`, { method: "POST", body: file });
  return res.image;
}

/** "canvas_tote-black.JPG" → "Canvas Tote Black": a starting product name from a file name. */
export function nameFromFileName(fileName: string): string {
  return fileName
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\p{Ll}/gu, (c) => c.toUpperCase())
    .slice(0, 200);
}
