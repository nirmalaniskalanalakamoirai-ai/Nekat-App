// Tujuan setelah masuk (T-016, T-007 H-07 "kembali ke niat tersimpan"). Hanya path relatif di
// origin yang sama: mencegah open redirect (`//jahat.contoh`, `https://…`, `/\jahat`, `javascript:`).

const BAWAAN = "/";
const POLA_AMAN = /^\/(?![/\\])[A-Za-z0-9\-._~/?=&%+:]*$/;

export function tujuanSetelahMasuk(kembali: string | null): string {
  if (!kembali || kembali.length > 512 || !POLA_AMAN.test(kembali)) return BAWAAN;
  // Segmen `..`/`.` (juga ter-encode: %2E) dan garis miring ter-encode (%2F, %5C) bisa diubah
  // router/proxy jadi path lain. Path dicek setelah di-decode; encoding rusak → tolak.
  // Hanya bagian path yang dicek: query tidak memengaruhi routing (`?q=1%2F2+kg` tetap sah).
  // `%25` (encoding ganda) juga ditolak di path: tujuan sah tidak membutuhkannya.
  const path = kembali.split("?")[0] ?? "";
  if (/%2e|%2f|%5c|%25/i.test(path)) return BAWAAN;
  let jalur: string;
  try {
    jalur = decodeURIComponent(path);
  } catch {
    return BAWAAN;
  }
  if (jalur.split("/").some((seg) => seg === ".." || seg === ".")) return BAWAAN;
  // Jangan kembali ke layar masuk itu sendiri (putaran), termasuk bentuk ter-encode (`/%4Dasuk`)
  // dan huruf besar: react-router mencocokkan rute tanpa peka huruf besar/kecil.
  const kecil = jalur.toLowerCase();
  if (kecil === "/masuk" || kecil.startsWith("/masuk/")) return BAWAAN;
  return kembali;
}

/** Link ke layar masuk yang membawa halaman asal (dipakai halaman lain saat perlu login). */
export function linkMasuk(asal: string): string {
  const t = tujuanSetelahMasuk(asal);
  return t === BAWAAN ? "/masuk" : `/masuk?kembali=${encodeURIComponent(t)}`;
}

/**
 * T-016c: rute pembeli (saldo, tagihan, …) yang menjawab 401 (belum masuk / sesi habis) diarahkan ke
 * layar masuk dengan halaman asal. Status lain (403 akun dibekukan/CSRF, 404, 5xx) → null (tampilkan
 * pesan di halaman). `asal` = pathname + search halaman saat ini.
 */
export function tujuanBilaBelumMasuk(
  status: number | null | undefined,
  asal: string,
): string | null {
  return status === 401 ? linkMasuk(asal) : null;
}

/** Format hitung mundur m:ss. */
export function formatMenitDetik(detik: number): string {
  const d = Math.max(0, Math.ceil(detik));
  return `${String(Math.floor(d / 60))}:${String(d % 60).padStart(2, "0")}`;
}
