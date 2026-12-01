/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL publik link undangan grup (T-024), mis. `https://contoh.invalid`. Opsional. */
  readonly VITE_BASE_URL_PUBLIK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
