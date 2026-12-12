// Konfigurasi publik web (dibaca saat build dari env VITE_*; BUKAN rahasia: ikut ke bundle).
import { baseUrlPublik } from "./grup/link";

/**
 * Base URL publik untuk link undangan grup `{BASE_URL}/g/{KODE}` (keputusan #6: domain dari konfigurasi).
 * Kosong / tidak sah → origin halaman yang sedang dibuka.
 */
export function baseUrlLinkGrup(): string {
  // `window` tidak ada saat render statis di tes (node) → origin kosong (link relatif).
  const asal = typeof window === "undefined" ? "" : window.location.origin;
  return baseUrlPublik(import.meta.env.VITE_BASE_URL_PUBLIK, asal);
}
