// Global setup E2E: konfigurasi uji global yang idempoten (lihat fixtures/data.ts) + cek tumpukan hidup.
import { siapkanKonfigurasiGlobal } from "./data.js";
import { tutupDb, urlDbUji } from "./db.js";

export default async function globalSetup(): Promise<void> {
  // Pagar DB uji sebelum apa pun ditulis (lihat urlDbUji).
  urlDbUji();
  const base = process.env["E2E_BASE_URL"] ?? "";
  const r = await fetch(new URL("/api/zona", base));
  if (!r.ok)
    throw new Error(`tumpukan tidak menjawab di ${base} (GET /api/zona → ${String(r.status)})`);
  await siapkanKonfigurasiGlobal();
  await tutupDb();
}
