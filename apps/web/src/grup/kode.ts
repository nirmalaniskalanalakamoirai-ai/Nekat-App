// Kode link grup (T-024). Format SAMA dengan CHECK DB `grup_kode_link_format` (packages/db skema grup.ts)
// dan `POLA_KODE_GRUP` di @nekat/domain: 6 huruf/angka tanpa karakter ambigu (tanpa I, O, 0, 1).
// Web tidak boleh mengimpor @nekat/domain (ADR-0001 §3.1), jadi polanya disalin di sini dan dikunci tes.

export const POLA_KODE_GRUP = /^[A-HJ-NP-Z2-9]{6}$/;

/**
 * Kode dari URL → bentuk kanonik (huruf besar) atau null bila format salah.
 * Sama dengan `normalisasiKodeGrup` di server: spasi di tepi dibuang, huruf kecil diterima.
 * Kode format salah TIDAK dikirim ke API (hemat jatah anti enumerasi; tampil "Link grup tidak ditemukan").
 */
export function normalisasiKode(mentah: string | undefined): string | null {
  if (typeof mentah !== "string") return null;
  const k = mentah.trim().toUpperCase();
  return POLA_KODE_GRUP.test(k) ? k : null;
}

/** Path halaman grup untuk kode kanonik (tujuan `linkMasuk`, `?kembali=`). */
export function pathGrup(kode: string): string {
  return `/g/${encodeURIComponent(kode)}`;
}

/** Layar Buat Grup (T-033c, T-007 H-04). */
export const PATH_BUAT_GRUP = "/grup/baru";

/** Path checkout grup (T-033c, H-09) untuk kode kanonik. */
export function pathCheckout(kode: string): string {
  return `/checkout/${encodeURIComponent(kode)}`;
}

/** Path API grup. `kode` SELALU di-encode walau sudah tervalidasi (pertahanan berlapis). */
export function pathApiGrup(kode: string, akhiran = ""): string {
  return `/api/grup/${encodeURIComponent(kode)}${akhiran}`;
}
