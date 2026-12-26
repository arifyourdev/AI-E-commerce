// Public interface of the uploads module (product images on local disk).
export { ImageStore, sniffImage, type ImageKind, type StoredImage } from "./image-store.js";
export { createUploadsRouter, type UploadsRouterDeps } from "./uploads.routes.js";
