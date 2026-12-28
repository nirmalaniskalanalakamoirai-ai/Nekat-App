// T-078a (ADR-0002 §5 butir 2–3, spec §4): kunci baca gudang untuk transaksi yang MENERIMA pesanan baru.
//
// - Pembaca gudang penerima zona (buat grup, pesanan individu): `slot_kirim` FOR SHARE → `zona` FOR SHARE →
//   `gudang` FOR SHARE. `zona.gudang_id` dibaca DI BAWAH kunci zona, jadi tidak perlu dibaca ulang: sinkron yang
//   memindah zona (FOR NO KEY UPDATE) menunggu pembaca, dan pembaca yang datang belakangan menunggu sinkron lalu
//   membaca gudang baru (TOCTOU S-06/S-07 tertutup).
// - Transaksi berbasis grup (gabung, ubah keranjang, terbit K-22/K-39, pindah slot host): `grup` FOR UPDATE →
//   `slot_kirim` FOR SHARE → `gudang` FOR SHARE (`grup.gudang_id`); tidak mengunci zona.
// - `gudang.aktif` dicek di bawah FOR SHARE (O1): sinkron yang menonaktifkan gudang memegang FOR NO KEY UPDATE.
// - ATURAN TETAP: transaksi grup/pesanan tidak pernah mengambil FOR SHARE/UPDATE pada `drop_point` (dibaca tanpa
//   kunci; hanya FOR KEY SHARE lewat FK). Dijaga tes `kunci-drop-point.test.ts`.
// - Cut-off J-05, picking, daftar antar, status paket, dan COD TIDAK memakai modul ini: gudang nonaktif tetap
//   menyelesaikan pekerjaan yang sudah menempel (K2).
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** `zona` FOR SHARE → `gudang_id` penerima zona saat ini. null = zona tidak ada. */
export async function kunciZonaPenerima(
  tx: Tx,
  zonaId: string,
): Promise<{ readonly gudangId: string; readonly aktif: boolean } | null> {
  const r = await tx.execute<{ gudang_id: string; aktif: boolean }>(
    sql`SELECT gudang_id, aktif FROM zona WHERE id = ${zonaId} FOR SHARE`,
  );
  const z = r.rows[0];
  return z ? { gudangId: z.gudang_id, aktif: z.aktif } : null;
}

/** `gudang` FOR SHARE → `aktif`. false juga bila baris tidak ada (gagal tertutup). */
export async function kunciGudangAktif(tx: Tx, gudangId: string): Promise<boolean> {
  const r = await tx.execute<{ aktif: boolean }>(
    sql`SELECT aktif FROM gudang WHERE id = ${gudangId} FOR SHARE`,
  );
  return r.rows[0]?.aktif === true;
}
