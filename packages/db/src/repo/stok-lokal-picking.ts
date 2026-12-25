// T-066: stok keluar saat picking diterima di mode INVENTORY_SOURCE=local.
//
// Mode lokal: `stok_lokasi.tersedia` = stok fisik di rak yang BELUM dipicking (ditetapkan admin T-036 / CSV
// T-038 sebagai hitung ulang absolut). Unit yang sudah dipicking keluar dari rak, jadi `tersedia` dikurangi
// di transaksi yang SAMA dengan transisi picking (grup HARGA_TERKUNCI → DIPROSES; reservasi individu
// AKTIF → TERPAKAI). Tanpa ini unit yang sudah dipicking terhitung tersedia lagi sampai admin menghitung
// ulang (oversell). Mode Gudang tidak memakai modul ini: `tersedia` = snapshot dari Gudang.
//
// Urutan kunci (pembayaran.md §3.5): `stok_lokasi` (posisi "stok SKU") FOR UPDATE urut (gudang_id, sku_id),
// SEBELUM `reservasi_stok` dan sesudah `grup` — sama dengan checkout (`kunciDanCekStokBaris`).
// Idempoten: pengurangan hanya dijalankan bila transisi status yang memicunya benar-benar terjadi (update
// bersyarat di bawah kunci), jadi kiriman ulang / replay outbox tidak mengurangi dua kali.
import { sql } from "drizzle-orm";
import { logAudit } from "../skema/index.js";
import type { Tx } from "./ledger-saldo.js";

export interface PasanganStok {
  readonly gudangId: string;
  readonly skuId: string;
}

export interface StokKeluar extends PasanganStok {
  /** Qty dalam satuan dasar (> 0). */
  readonly qty: bigint;
}

const kunciPasangan = (p: PasanganStok) => `${p.gudangId}\u0000${p.skuId}`;

function urut<T extends PasanganStok>(xs: readonly T[]): T[] {
  return [...xs].sort((a, b) =>
    a.gudangId < b.gudangId
      ? -1
      : a.gudangId > b.gudangId
        ? 1
        : a.skuId < b.skuId
          ? -1
          : a.skuId > b.skuId
            ? 1
            : 0,
  );
}

/** Kunci baris `stok_lokasi` FOR UPDATE, urut (gudang_id, sku_id). Baris yang belum ada dilewati. */
export async function kunciStokLokal(tx: Tx, pasangan: readonly PasanganStok[]): Promise<void> {
  const unik = new Map<string, PasanganStok>();
  for (const p of pasangan) unik.set(kunciPasangan(p), p);
  for (const p of urut([...unik.values()])) {
    await tx.execute(sql`
      SELECT 1 FROM stok_lokasi WHERE gudang_id = ${p.gudangId} AND sku_id = ${p.skuId} FOR UPDATE`);
  }
}

/**
 * Kurangi `stok_lokasi.tersedia` sebesar unit yang dipicking. Pemanggil SUDAH memegang kunci
 * (`kunciStokLokal`) dan hanya memanggil bila transisi picking terjadi di transaksi ini. Tidak pernah di
 * bawah 0 (CHECK `stok_tersedia_nonneg`): kekurangan → dijepit ke 0 + `log_audit` `STOK_NEGATIF` (tanda admin
 * perlu hitung ulang). Setiap pengurangan dicatat `STOK_LOKAL_KELUAR_PICKING`.
 */
export async function kurangiStokPicking(
  tx: Tx,
  keluar: readonly StokKeluar[],
  ref: { readonly jenis: "grup" | "invoice"; readonly id: string },
  sekarang: Date,
): Promise<void> {
  const total = new Map<string, StokKeluar>();
  for (const k of keluar) {
    if (k.qty <= 0n) continue;
    const ada = total.get(kunciPasangan(k));
    total.set(kunciPasangan(k), { ...k, qty: (ada?.qty ?? 0n) + k.qty });
  }
  if (total.size === 0) return;
  const rincian: { skuId: string; gudangId: string; qty: string; sebelum: string | null }[] = [];
  for (const k of urut([...total.values()])) {
    // Pemanggil sudah memegang kunci baris ini (`kunciStokLokal`), jadi SELECT biasa di transaksi yang sama
    // membaca nilai yang tidak bisa diubah transaksi lain sebelum UPDATE di bawah.
    const r = await tx.execute<{ sebelum: string }>(sql`
      SELECT tersedia::text AS sebelum FROM stok_lokasi
       WHERE gudang_id = ${k.gudangId} AND sku_id = ${k.skuId}`);
    // null = baris stok tidak ada. Normalnya tidak terjadi (checkout menolak SKU tanpa baris stok dan baris
    // stok tidak dihapus aplikasi); dijaga defensif: tidak ada yang dikurangi, dicatat STOK_NEGATIF.
    const sebelum = r.rows[0]?.sebelum ?? null;
    if (sebelum !== null) {
      await tx.execute(sql`
        UPDATE stok_lokasi SET tersedia = GREATEST(tersedia - ${k.qty.toString()}::bigint, 0),
                               diubah_pada = ${sekarang}
         WHERE gudang_id = ${k.gudangId} AND sku_id = ${k.skuId}`);
    }
    rincian.push({ skuId: k.skuId, gudangId: k.gudangId, qty: k.qty.toString(), sebelum });
    if (sebelum === null || BigInt(sebelum) < k.qty) {
      await tx.insert(logAudit).values({
        jenis: "STOK_NEGATIF",
        aktor: "SISTEM",
        refJenis: ref.jenis,
        refId: ref.id,
        data: {
          skuId: k.skuId,
          gudangId: k.gudangId,
          tersediaSebelum: sebelum,
          keluar: k.qty.toString(),
          kurang: (k.qty - BigInt(sebelum ?? "0")).toString(),
          sumber: "PICKING_DITERIMA",
          tindakan: "HITUNG_ULANG_STOK",
        },
      });
    }
  }
  await tx.insert(logAudit).values({
    jenis: "STOK_LOKAL_KELUAR_PICKING",
    aktor: "SISTEM",
    refJenis: ref.jenis,
    refId: ref.id,
    data: { baris: rincian },
  });
}

/**
 * T-066: picking diterima untuk grup/pesanan yang TIDAK lagi diproses (batal/gagal di antara klaim outbox dan
 * penandaan) → stok tidak dikurangi otomatis (barang mungkin sudah diambil dari rak, mungkin belum), tetapi
 * admin diberi sinyal `log_audit` `HITUNG_ULANG_STOK` untuk menghitung ulang SKU itu.
 */
export async function sinyalHitungUlangStok(
  tx: Tx,
  ref: { readonly jenis: "grup" | "invoice"; readonly id: string },
  data: Record<string, unknown>,
): Promise<void> {
  await tx.insert(logAudit).values({
    jenis: "HITUNG_ULANG_STOK",
    aktor: "SISTEM",
    refJenis: ref.jenis,
    refId: ref.id,
    data: { ...data, sumber: "PICKING_DITERIMA_TANPA_PERUBAHAN" },
  });
}
