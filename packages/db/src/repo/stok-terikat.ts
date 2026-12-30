// T-079 (spec T-077 §6.1 butir 1, T-009 §9): stok "terikat" per (gudang, SKU) untuk panel stok, atur stok, dan
// impor stok. Rumus SAMA dengan stok bebas checkout (`repo/checkout.ts`):
//   local  : Σ reservasi AKTIF + unit teralokasi grup HARGA_TERKUNCI yang belum dipicking (reservasi TERPAKAI);
//   gudang : Σ reservasi AKTIF (semantik `tersedia` milik Gudang).
// `bebas = tersedia − terikat`. Dibaca di bawah kunci `stok_lokasi` FOR UPDATE oleh pemanggil yang menulis
// (checkout memegang kunci yang sama saat menambah reservasi, jadi angka konsisten saat diputuskan).
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";

type Pembaca = Pick<Db, "execute">;

export const kunciTerikat = (gudangId: string, skuId: string) => `${gudangId}|${skuId}`;

/** Peta `kunciTerikat(gudang, sku)` → unit terikat (satuan dasar). Pasangan tanpa reservasi tidak dimuat (= 0). */
export async function bacaTerikat(
  p: Pembaca,
  gudangIds: readonly string[],
  skuIds: readonly string[],
  sumber: "local" | "gudang",
): Promise<Map<string, number>> {
  const hasil = new Map<string, number>();
  if (gudangIds.length === 0 || skuIds.length === 0) return hasil;
  const g = sql.join(
    [...new Set(gudangIds)].map((x) => sql`${x}::uuid`),
    sql`, `,
  );
  const s = sql.join(
    [...new Set(skuIds)].map((x) => sql`${x}::uuid`),
    sql`, `,
  );
  const terkunci =
    sumber === "local"
      ? sql`
      UNION ALL
      SELECT r.gudang_id, r.sku_id, COALESCE(b.qty_teralokasi, 0)::bigint * sj.isi_satuan_dasar AS n
        FROM grup gr
        JOIN invoice i ON i.grup_id = gr.id
        JOIN baris_invoice b ON b.invoice_id = i.id
        JOIN reservasi_stok r ON r.baris_invoice_id = b.id
        JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
       WHERE gr.status = 'HARGA_TERKUNCI' AND r.status = 'TERPAKAI'
         AND r.gudang_id IN (${g}) AND r.sku_id IN (${s})`
      : sql``;
  const r = await p.execute<{ gudang_id: string; sku_id: string; n: string }>(sql`
    SELECT gudang_id, sku_id, SUM(n)::text AS n FROM (
      SELECT gudang_id, sku_id, qty_satuan_dasar::bigint AS n FROM reservasi_stok
       WHERE status = 'AKTIF' AND gudang_id IN (${g}) AND sku_id IN (${s})
      ${terkunci}
    ) x GROUP BY gudang_id, sku_id`);
  for (const b of r.rows) hasil.set(kunciTerikat(b.gudang_id, b.sku_id), Number(b.n));
  return hasil;
}
