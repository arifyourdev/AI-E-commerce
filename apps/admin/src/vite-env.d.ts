/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Storefront URL for the "View store" link. Defaults to "/" (same origin in production). */
  readonly VITE_STORE_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
