// Klasifikasi galat sementara (balapan/beban DB atau jaringan) untuk job cut-off J-05 dan port-portnya.
// Dipisah dari job.ts (T-055) agar port harga cut-off memakai klasifikasi yang SAMA: galat sementara →
// SEMENTARA (diulang putaran berikutnya), bukan DITAHAN HARGA_TIDAK_TERSEDIA.

/**
 * SQLSTATE sementara (balapan/beban, bukan cacat data): tidak dihitung ke batas percobaan.
 * 40001 serialisasi, 40P01 deadlock, 55P03 lock_timeout, 57014 statement_timeout, 57P01–03 admin/crash
 * shutdown / cannot_connect_now, dan HANYA kode koneksi kelas 08 (T-055 review): 08000 connection_exception,
 * 08001 tidak bisa membuat koneksi, 08003 koneksi tidak ada, 08004 server menolak koneksi, 08006 koneksi gagal.
 * Kelas 08 lain (mis. 08P01 protocol_violation, 08007) = bukan sementara.
 */
export const SQLSTATE_SEMENTARA = /^(40001|40P01|55P03|57014|57P0[1-3]|0800[01346])$/;
/** Galat jaringan tanpa SQLSTATE (driver pg / Node): juga sementara (putaran 2 N4). */
const KODE_JARINGAN =
  /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN)$/;
const PESAN_JARINGAN =
  /connection terminated|connection ended|timeout exceeded when trying to connect/i;

/**
 * Kode galat sementara di rantai `cause` (drizzle membungkus galat pg; maks. 5 tingkat): SQLSTATE / kode
 * jaringan Node, atau `PESAN_JARINGAN` bila hanya pesan driver yang cocok. `null` = BUKAN sementara (data rusak,
 * bug, galat permanen). Kode aman untuk log (tanpa data).
 */
export function kodeGalatSementara(e: unknown): string | null {
  let x: unknown = e;
  for (let i = 0; i < 5 && x instanceof Error; i++) {
    const kode = (x as Error & { code?: unknown }).code;
    if (typeof kode === "string" && (SQLSTATE_SEMENTARA.test(kode) || KODE_JARINGAN.test(kode))) {
      return kode;
    }
    if (PESAN_JARINGAN.test(x.message)) return "PESAN_JARINGAN";
    x = x.cause;
  }
  return null;
}

/** Galat sementara (lihat `kodeGalatSementara`). */
export function galatSementara(e: unknown): boolean {
  return kodeGalatSementara(e) !== null;
}
