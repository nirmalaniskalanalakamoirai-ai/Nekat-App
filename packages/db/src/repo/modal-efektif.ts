// Modal efektif TERKINI satuan jual di dalam transaksi berkunci (T-054, diperkeras T-055).
//
// Modal efektif = timpaan aktif P-25 (`modal_timpaan`, `dicabut_pada IS NULL`) ?? `modal_satuan_jual.modal_rp`.
// Dipakai checkout grup & pesanan individu (`cekModalTerkiniBaris`), cut-off J-05 dan G7 lepas tahanan
// (`kunciTransaksiGrup` → `kunciModalEfektifGrup`).
//
// URUTAN KUNCI (pembayaran.md §3.5 butir 5, posisi "modal" sesudah stok SKU, sebelum peserta):
//   `satuan_jual` FOR SHARE (urut id) → `modal_satuan_jual` FOR SHARE (urut satuan_jual_id)
//   → `modal_timpaan` aktif FOR SHARE (urut satuan_jual_id).
//
// Mengapa `satuan_jual` lebih dulu (T-055, temuan audit T-054 "ganti timpaan"): penulis modal (admin harga
// T-037, impor T-038) mengunci `satuan_jual` FOR UPDATE SEBELUM mencabut timpaan lama (UPDATE dicabut_pada)
// dan menyisipkan timpaan baru. Tanpa kunci `satuan_jual`, pembaca READ COMMITTED menunggu baris timpaan LAMA,
// lalu (setelah penulis commit) membuang baris itu karena kini dicabut, sementara baris BARU tidak ada di
// snapshot pernyataannya → tidak ada timpaan → modal satuan (basi) dipakai sebagai modal efektif. Dengan
// `satuan_jual` FOR SHARE lebih dulu, pembaca menunggu penulis selesai SEBELUM pernyataan modal/timpaan
// dimulai (snapshot baru melihat timpaan baru), atau penulis menunggu pembaca selesai. Penulis tidak pernah
// mengunci grup/slot/reservasi/peserta/invoice/saldo, dan keduanya mengunci `satuan_jual` urut id → tanpa siklus.
// Sinkron modal Gudang (`simpanModal`, T-059) juga mengunci semua `satuan_jual` targetnya FOR NO KEY UPDATE urut id
// global dalam satu pernyataan sebelum meng-upsert `modal_satuan_jual` → menunggu/ditunggu pembaca di
// `satuan_jual`, tidak pernah bersilang di baris modal.
import { sql } from "drizzle-orm";
import type { Tx } from "./ledger-saldo.js";

/** Teks bigint dari PG → number; negatif / di luar batas aman → NaN (tidak pernah sama dengan modal sah). */
const angka = (v: unknown): number => {
  const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
  if (!/^-?\d+$/.test(s)) return Number.NaN;
  const b = BigInt(s);
  return b > BigInt(Number.MAX_SAFE_INTEGER) || b < 0n ? Number.NaN : Number(b);
};

/**
 * Kunci `satuan_jual` (urut id) lalu baca modal efektif FOR SHARE. Satuan tanpa modal (NULL, tanpa timpaan
 * aktif) tidak ada di hasil.
 */
export async function bacaModalEfektifTerkunci(
  tx: Tx,
  satuanJualIds: readonly string[],
): Promise<Map<string, number>> {
  const ids = [...new Set(satuanJualIds)].sort();
  const efektif = new Map<string, number>();
  if (ids.length === 0) return efektif;
  const daftar = sql.join(
    ids.map((x) => sql`${x}::uuid`),
    sql`, `,
  );
  await tx.execute(sql`
    SELECT id FROM satuan_jual WHERE id IN (${daftar}) ORDER BY id FOR SHARE`);
  const m = await tx.execute<{ id: string; modal: string | null }>(sql`
    SELECT satuan_jual_id AS id, modal_rp::text AS modal FROM modal_satuan_jual
     WHERE satuan_jual_id IN (${daftar}) ORDER BY satuan_jual_id FOR SHARE`);
  const t = await tx.execute<{ id: string; modal: string }>(sql`
    SELECT satuan_jual_id AS id, modal_rp::text AS modal FROM modal_timpaan
     WHERE satuan_jual_id IN (${daftar}) AND dicabut_pada IS NULL ORDER BY satuan_jual_id FOR SHARE`);
  for (const r of m.rows) if (r.modal !== null) efektif.set(r.id, angka(r.modal));
  for (const r of t.rows) efektif.set(r.id, angka(r.modal));
  return efektif;
}
