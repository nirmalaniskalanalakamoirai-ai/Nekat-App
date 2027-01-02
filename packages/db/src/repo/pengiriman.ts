// T-040 pasca cut-off: G12 (picking diterima → grup DIPROSES + paket per peserta), J-08 daftar antar per slot
// (versi, tanpa PII), alert PICKING_BELUM_TERKIRIM, bacaan & tindakan panel admin "Picking & antar".
// Spesifikasi: docs/spec/T-040-picking-daftar-antar.md.
//
// Urutan kunci (ADR §3.2, T-023): `grup` FOR UPDATE lebih dulu, lalu baris milik grup (outbox, peserta,
// paket). Daftar antar memakai advisory lock per slot (tidak mengunci slot/grup) sehingga tidak antre dengan
// cut-off maupun batal slot.
//
// PII: tabel paket & daftar antar tanpa nama/HP/alamat. Kontak & alamat hanya dibaca di `unduhDaftarAntar`
// dengan `kontak: true` (rute mensyaratkan izin `pii.lihat`), dan setiap unduhan dicatat di log_admin +
// log_audit pada transaksi yang sama (O-12 DEFAULT).
import {
  bayarTunaiDaftarAntar,
  catatPercobaanSalah,
  kodeAmbilDiblokir,
  kodeAmbilTerkunci,
  paketDiambilDiDropPoint,
  grupSelesaiKirim,
  himpunanPaketSama,
  kedaluwarsaWaPaket,
  kunciWaPaket,
  namaSamaran,
  paketIndividuBolehDiubah,
  STATUS_PESERTA_PAKET,
  serahButuhBukti,
  statusBerikutPaket,
  susunDaftarAntar,
  transisiPaket,
  waPaketKritis,
  type PaketMuatan,
  type StatusPaket,
  type TransisiPaket,
  type UsulanDaftarAntar,
} from "@nekat/domain";
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { logAdmin, logAudit, outbox } from "../skema/index.js";
import { GalatRepoAdmin, type Halaman, type KonteksLog } from "./admin-katalog.js";
import type { PenyandiKodeAmbil } from "./kode-ambil.js";
import { paketMilikSlot, tampilkanKontakPaket, type KontakPenuhAdmin } from "./kontak-admin.js";
import type { Tx } from "./ledger-saldo.js";
import {
  kunciStokLokal,
  kurangiStokPicking,
  sinyalHitungUlangStok,
  type StokKeluar,
} from "./stok-lokal-picking.js";

const VERSI = (kolom: SQL) => sql`(extract(epoch from ${kolom}) * 1000000)::bigint::text`;
const tgl = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;
const angka = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : 0;
};

async function audit(tx: Tx | Db, jenis: string, refJenis: string, refId: string, data: object) {
  await tx.insert(logAudit).values({ jenis, aktor: "SISTEM", refJenis, refId, data });
}

// ---------------------------------------------------------------------------------------------------
// G12: picking diterima → DIPROSES + paket (dipanggil di transaksi `tandaiTerkirim` outbox picking)
// ---------------------------------------------------------------------------------------------------

export interface HasilPickingDiterima {
  readonly grupDiproses: boolean;
  readonly paketBaru: number;
}

/** T-066: `stokLokal` = INVENTORY_SOURCE=local → unit yang dipicking mengurangi `stok_lokasi.tersedia`. */
export interface OpsiStokPicking {
  readonly stokLokal: boolean;
}

/**
 * Kunci grup lebih dulu (dipanggil SEBELUM baris outbox diubah, menjaga urutan kunci grup → anak).
 * Mengembalikan status grup saat dikunci (null = grup tidak ada).
 */
export async function kunciGrupPicking(tx: Tx, grupId: string): Promise<string | null> {
  const r = await tx.execute<{ status: string }>(
    sql`SELECT status FROM grup WHERE id = ${grupId} FOR UPDATE`,
  );
  return r.rows[0]?.status ?? null;
}

/**
 * G12 (group-order §3.1): grup HARGA_TERKUNCI + permintaan picking diterima InventorySource (DITERIMA atau
 * DUPLIKAT) → peserta TERKUNCI → DIPROSES, satu paket DIKEMAS per peserta itu, grup → DIPROSES. Grup sudah
 * dikunci pemanggil. Grup di status lain (mis. sudah DIPROSES karena kiriman ulang, atau picking versi baru)
 * → tidak ada perubahan selain catatan audit. Idempoten: update bersyarat + `paket_peserta_uk`.
 * T-066 (mode lokal): unit teralokasi grup (reservasi TERPAKAI × `qty_teralokasi`, rumus yang sama dengan
 * klaim CO-06 sebelum picking) keluar dari `stok_lokasi.tersedia` tepat saat grup → DIPROSES.
 */
export async function terapkanPickingDiterima(
  tx: Tx,
  grupId: string,
  statusGrup: string | null,
  sekarang: Date,
  opsi: OpsiStokPicking,
): Promise<HasilPickingDiterima> {
  if (statusGrup !== "HARGA_TERKUNCI") {
    await audit(tx, "PICKING_DITERIMA_TANPA_PERUBAHAN", "grup", grupId, { statusGrup });
    // DIPROSES/SELESAI = kiriman ulang normal (stok sudah dikurangi sekali). Status lain (batal/gagal/tidak
    // ada) = barang dipicking untuk grup yang tidak dikirim → sinyal hitung ulang (mode lokal).
    if (opsi.stokLokal && statusGrup !== "DIPROSES" && statusGrup !== "SELESAI") {
      await sinyalHitungUlangStok(tx, { jenis: "grup", id: grupId }, { statusGrup });
    }
    return { grupDiproses: false, paketBaru: 0 };
  }
  // T-066: stok SKU dikunci sesudah grup dan sebelum peserta (urutan §3.5).
  let keluar: StokKeluar[] = [];
  if (opsi.stokLokal) {
    const k = await tx.execute<{ gudang_id: string; sku_id: string; qty: string }>(sql`
      SELECT r.gudang_id, r.sku_id,
             SUM(COALESCE(b.qty_teralokasi, 0)::bigint * sj.isi_satuan_dasar)::text AS qty
        FROM reservasi_stok r
        JOIN baris_invoice b ON b.id = r.baris_invoice_id
        JOIN invoice i ON i.id = b.invoice_id
        JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
       WHERE i.grup_id = ${grupId} AND r.status = 'TERPAKAI'
       GROUP BY r.gudang_id, r.sku_id`);
    keluar = k.rows.map((x) => ({ gudangId: x.gudang_id, skuId: x.sku_id, qty: BigInt(x.qty) }));
    await kunciStokLokal(tx, keluar);
  }
  // Berat & unit dari baris BARANG teralokasi (snapshot cut-off). Satuan berat 0 = belum diisi (CG-08).
  const peserta = await tx.execute<{
    id: string;
    cara_kirim: string | null;
    drop_point_id: string | null;
    berat: string;
    tidak_lengkap: boolean | null;
    unit: string;
  }>(sql`
    SELECT p.id, p.cara_kirim, p.drop_point_id,
           COALESCE(SUM(b.qty_teralokasi::bigint * COALESCE(b.berat_gram_snapshot, sj.berat_gram)), 0)::text
             AS berat,
           bool_or(COALESCE(b.berat_gram_snapshot, sj.berat_gram) = 0) AS tidak_lengkap,
           COALESCE(SUM(b.qty_teralokasi), 0)::text AS unit
      FROM peserta_grup p
      LEFT JOIN baris_invoice b ON b.peserta_id = p.id AND b.jenis = 'BARANG' AND NOT b.dibatalkan
                                AND b.qty_teralokasi > 0
      LEFT JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
     WHERE p.grup_id = ${grupId} AND p.status = 'TERKUNCI'
     GROUP BY p.id, p.cara_kirim, p.drop_point_id, p.bergabung_pada
     ORDER BY p.bergabung_pada, p.id`);
  let paketBaru = 0;
  for (const [i, p] of peserta.rows.entries()) {
    if (p.cara_kirim !== "ANTAR_RUMAH" && p.cara_kirim !== "DROP_POINT") {
      // Dijaga cut-off (DATA_TIDAK_KONSISTEN → DITAHAN); tidak mungkin sampai sini tanpa cara kirim.
      throw new Error("peserta TERKUNCI tanpa cara kirim");
    }
    const r = await tx.execute(sql`
      INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, gudang_id, nomor, cara_kirim, drop_point_id,
                         berat_gram, berat_tidak_lengkap, jumlah_unit)
      SELECT ${grupId}, ${p.id}, g.slot_kirim_id, g.gudang_id, ${i + 1}, ${p.cara_kirim},
             ${p.cara_kirim === "DROP_POINT" ? p.drop_point_id : null}, ${p.berat}::bigint,
             ${p.tidak_lengkap === true}, ${p.unit}::int
        FROM grup g WHERE g.id = ${grupId}
      ON CONFLICT (peserta_id) DO NOTHING`);
    paketBaru += r.rowCount ?? 0;
  }
  await tx.execute(sql`
    UPDATE peserta_grup SET status = 'DIPROSES', diubah_pada = ${sekarang}
     WHERE grup_id = ${grupId} AND status = 'TERKUNCI'`);
  const g = await tx.execute(sql`
    UPDATE grup SET status = 'DIPROSES', diubah_pada = ${sekarang}
     WHERE id = ${grupId} AND status = 'HARGA_TERKUNCI'`);
  const grupDiproses = (g.rowCount ?? 0) === 1;
  // Hanya bila transisi terjadi di transaksi ini (grup terkunci) → kiriman ulang tidak mengurangi dua kali.
  if (grupDiproses && opsi.stokLokal) {
    await kurangiStokPicking(tx, keluar, { jenis: "grup", id: grupId }, sekarang);
  }
  await audit(tx, "GRUP_DIPROSES", "grup", grupId, {
    paket: paketBaru,
    sumber: "PICKING_DITERIMA",
  });
  return { grupDiproses, paketBaru };
}

// ---------------------------------------------------------------------------------------------------
// T-052c: G12 pesanan individu (picking diterima → paket DIKEMAS), dipanggil di transaksi `tandaiTerkirim`
// ---------------------------------------------------------------------------------------------------

export interface InvoicePicking {
  readonly metodeBayar: string;
  readonly status: string;
  /** T-063 IND-08: `pesanan_individu.dibatalkan_pada` terisi (slot batal; Xendit LUNAS tetap LUNAS). */
  readonly dibatalkan: boolean;
}

/**
 * Kunci untuk picking individu, dipanggil SEBELUM baris outbox diubah: slot pesanan FOR KEY SHARE (T-063) →
 * `reservasi_stok` invoice FOR UPDATE (posisi "stok SKU", urut id) → invoice FOR SHARE. Urutan sama dengan pembatalan COD (cod-penyelesaian) sehingga
 * pembatalan dan penandaan picking tidak saling mengunci mati; status invoice tetap sampai commit.
 * T-063: penanda batal slot (`pesanan_individu.dibatalkan_pada`) dibaca SETELAH kunci invoice — pembatal slot
 * (IND-08) memegang invoice FOR UPDATE sampai commit, jadi nilai yang terbaca sudah final untuk transaksi ini.
 * T-066 (mode lokal): `stok_lokasi` SKU invoice dikunci FOR UPDATE (urut gudang, sku) sesudah slot dan sebelum
 * reservasi — urutan yang sama dengan checkout. Urutan akhir: slot FOR KEY SHARE (termasuk loop baca ulang) →
 * `stok_lokasi` → `reservasi_stok` → invoice FOR SHARE.
 */
export async function kunciInvoicePicking(
  tx: Tx,
  invoiceId: string,
  opsi: OpsiStokPicking,
): Promise<InvoicePicking | null> {
  // T-063 (review): INSERT paket mengambil FOR KEY SHARE atas slot_kirim lewat FK. Batal slot F-21 (IND-08)
  // memegang slot FOR UPDATE lalu reservasi → invoice. Agar urutan sama (§3.5: slot → stok SKU → invoice), slot
  // pesanan dikunci FOR KEY SHARE LEBIH DULU di sini. Slot pesanan belum bisa berubah sebelum ada paket (jadwal ulang
  // IND-04 mensyaratkan paket), tetapi tetap dibaca ulang setelah kunci.
  for (let i = 0; i < 3; i++) {
    const a = await tx.execute<{ slot_kirim_id: string }>(
      sql`SELECT slot_kirim_id FROM pesanan_individu WHERE invoice_id = ${invoiceId}`,
    );
    const slot = a.rows[0]?.slot_kirim_id;
    if (!slot) break;
    await tx.execute(sql`SELECT id FROM slot_kirim WHERE id = ${slot} FOR KEY SHARE`);
    const b = await tx.execute<{ slot_kirim_id: string }>(
      sql`SELECT slot_kirim_id FROM pesanan_individu WHERE invoice_id = ${invoiceId}`,
    );
    if (b.rows[0]?.slot_kirim_id === slot) break;
  }
  if (opsi.stokLokal) {
    // Pasangan (gudang, sku) reservasi tidak berubah setelah tagihan terbit → aman dibaca tanpa kunci.
    const p = await tx.execute<{ gudang_id: string; sku_id: string }>(sql`
      SELECT DISTINCT r.gudang_id, r.sku_id FROM reservasi_stok r
        JOIN baris_invoice b ON b.id = r.baris_invoice_id
       WHERE b.invoice_id = ${invoiceId}`);
    await kunciStokLokal(
      tx,
      p.rows.map((x) => ({ gudangId: x.gudang_id, skuId: x.sku_id })),
    );
  }
  await tx.execute(sql`
    SELECT r.id FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
     WHERE b.invoice_id = ${invoiceId} ORDER BY r.id FOR UPDATE OF r`);
  const r = await tx.execute<{ metode_bayar: string; status: string }>(
    sql`SELECT metode_bayar, status FROM invoice WHERE id = ${invoiceId} FOR SHARE`,
  );
  const i = r.rows[0];
  if (!i) return null;
  const b = await tx.execute<{ dibatalkan: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM pesanan_individu WHERE invoice_id = ${invoiceId}
                     AND dibatalkan_pada IS NOT NULL) AS dibatalkan`);
  return {
    metodeBayar: i.metode_bayar,
    status: i.status,
    dibatalkan: b.rows[0]?.dibatalkan === true,
  };
}

/**
 * G12 individu: permintaan picking `picking:{invoice}:v1` diterima InventorySource (DITERIMA / DUPLIKAT) dan
 * pesanan masih boleh diproses (COD DITERBITKAN/LUNAS, Xendit LUNAS) → satu paket DIKEMAS (nomor 1, slot &
 * tujuan dari `pesanan_individu`), reservasi stok AKTIF → TERPAKAI (sama dengan reservasi grup saat teralokasi).
 * Pesanan yang sudah batal → hanya audit (barang yang terlanjur dipicking ditangani admin). Idempoten:
 * `paket_invoice_uk` + update bersyarat.
 * T-066 (mode lokal): qty reservasi yang BENAR-BENAR berpindah AKTIF → TERPAKAI di transaksi ini keluar dari
 * `stok_lokasi.tersedia` (replay = 0 baris berpindah = tanpa pengurangan).
 */
export async function terapkanPickingIndividuDiterima(
  tx: Tx,
  invoiceId: string,
  inv: InvoicePicking | null,
  sekarang: Date,
  opsi: OpsiStokPicking,
): Promise<HasilPickingDiterima> {
  if (
    !inv ||
    !paketIndividuBolehDiubah({
      metodeBayar: inv.metodeBayar,
      statusInvoice: inv.status,
      dibatalkan: inv.dibatalkan,
    })
  ) {
    await audit(tx, "PICKING_DITERIMA_TANPA_PERUBAHAN", "invoice", invoiceId, {
      statusInvoice: inv?.status ?? null,
      dibatalkanSlot: inv?.dibatalkan ?? false,
    });
    // Pesanan batal di antara klaim outbox dan penandaan → barang mungkin sudah dipicking (mode lokal).
    if (opsi.stokLokal) {
      await sinyalHitungUlangStok(
        tx,
        { jenis: "invoice", id: invoiceId },
        { statusInvoice: inv?.status ?? null, dibatalkanSlot: inv?.dibatalkan ?? false },
      );
    }
    return { grupDiproses: false, paketBaru: 0 };
  }
  const r = await tx.execute(sql`
    INSERT INTO paket (invoice_id, slot_kirim_id, gudang_id, nomor, cara_kirim, drop_point_id, berat_gram,
                       berat_tidak_lengkap, jumlah_unit)
    SELECT pi.invoice_id, pi.slot_kirim_id, pi.gudang_id, 1, pi.cara_kirim, pi.drop_point_id,
           COALESCE((SELECT SUM(b.qty::bigint * COALESCE(b.berat_gram_snapshot, sj.berat_gram)) FROM baris_invoice b
                       JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
                      WHERE b.invoice_id = pi.invoice_id AND b.jenis = 'BARANG' AND NOT b.dibatalkan), 0),
           COALESCE((SELECT bool_or(COALESCE(b.berat_gram_snapshot, sj.berat_gram) = 0) FROM baris_invoice b
                       JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
                      WHERE b.invoice_id = pi.invoice_id AND b.jenis = 'BARANG' AND NOT b.dibatalkan), false),
           COALESCE((SELECT SUM(b.qty) FROM baris_invoice b
                      WHERE b.invoice_id = pi.invoice_id AND b.jenis = 'BARANG' AND NOT b.dibatalkan), 0)
      FROM pesanan_individu pi WHERE pi.invoice_id = ${invoiceId}
    ON CONFLICT (invoice_id) WHERE invoice_id IS NOT NULL DO NOTHING`);
  const paketBaru = r.rowCount ?? 0;
  const pindah = await tx.execute<{ gudang_id: string; sku_id: string; qty: string }>(sql`
    UPDATE reservasi_stok SET status = 'TERPAKAI', selesai_pada = ${sekarang}
     WHERE status = 'AKTIF'
       AND baris_invoice_id IN (SELECT id FROM baris_invoice WHERE invoice_id = ${invoiceId})
    RETURNING gudang_id, sku_id, qty_satuan_dasar::text AS qty`);
  if (opsi.stokLokal) {
    await kurangiStokPicking(
      tx,
      pindah.rows.map((x) => ({ gudangId: x.gudang_id, skuId: x.sku_id, qty: BigInt(x.qty) })),
      { jenis: "invoice", id: invoiceId },
      sekarang,
    );
  }
  await audit(tx, "PESANAN_INDIVIDU_DIPROSES", "invoice", invoiceId, {
    paket: paketBaru,
    sumber: "PICKING_DITERIMA",
  });
  return { grupDiproses: false, paketBaru };
}

// ---------------------------------------------------------------------------------------------------
// Worker: J-08 daftar antar & alert picking
// ---------------------------------------------------------------------------------------------------

/** T-080a (K5): calon daftar antar per (slot × gudang pemenuhan). */
export interface SlotCalonDaftarAntar {
  readonly slotId: string;
  readonly gudangId: string;
  readonly kodeGudang: string;
  readonly statusSlot: string;
  readonly mulaiSlot: Date;
  readonly menitSiapPicking: number | null;
  /** Picking MENUNGGU di gudang INI saja (picking gudang lain di slot yang sama tidak menunda, TC-MG-065). */
  readonly pickingMenunggu: number;
}

export interface PickingBelumTerkirim {
  /** Grup pemilik picking; null untuk pesanan individu (T-052c). */
  readonly grupId: string | null;
  /** Invoice pesanan individu; null untuk picking grup. */
  readonly invoiceId: string | null;
  readonly outboxId: string;
  readonly statusOutbox: string;
  readonly galatTerakhir: string | null;
  readonly mulaiSlot: Date;
  readonly menitSiapPicking: number | null;
  /** T-080a (S-19): slot & gudang pemenuhan permintaan (data alert, tanpa PII). */
  readonly slotId: string;
  readonly kodeGudang: string;
}

export interface RepoPengirimanWorker {
  /**
   * (Slot DITUTUP × gudang pemenuhan) dengan paket yang belum masuk versi daftar antar terakhir (slot, gudang).
   */
  slotCalonDaftarAntar(batas: number): Promise<SlotCalonDaftarAntar[]>;
  /**
   * Susun & simpan versi baru untuk (slot, gudang) bila himpunan paket (slot, gudang) berubah; null = tidak ada
   * perubahan. Versi tetap berurutan PER SLOT (K5, UK `(slot, versi)`), di bawah advisory `daftar-antar:{slot}`.
   */
  bangunDaftarAntar(
    slotId: string,
    gudangId: string,
    sekarang: Date,
  ): Promise<{ readonly versi: number; readonly paket: number } | null>;
  /**
   * Permintaan picking yang belum TERKIRIM (MENUNGGU / GAGAL): grup HARGA_TERKUNCI, dan pesanan individu yang
   * masih boleh diproses (T-052c).
   */
  pickingBelumTerkirim(batas: number): Promise<PickingBelumTerkirim[]>;
}

const MULAI_SLOT = sql`((s.tanggal + s.mulai) AT TIME ZONE 'Asia/Jakarta')`;

/** T-052c: invoice individu masih boleh diproses (COD DITERBITKAN/LUNAS, Xendit LUNAS). Alias invoice `i`. */
const INVOICE_INDIVIDU_SIAP = sql`(((i.metode_bayar = 'COD' AND i.status IN ('DITERBITKAN', 'LUNAS'))
  OR (i.metode_bayar = 'XENDIT' AND i.status = 'LUNAS'))
  AND NOT EXISTS (SELECT 1 FROM pesanan_individu pi_b WHERE pi_b.invoice_id = i.id AND pi_b.dibatalkan_pada IS NOT NULL))`;

/**
 * Paket masuk daftar antar: paket grup, atau paket individu yang pesanannya belum batal. Paket individu yang
 * sudah berangkat (bukan DIKEMAS) tetap tercatat walau pesanannya batal di jalan (COD ditolak saat diantar).
 * T-063: paket KEMBALI (barang sudah kembali ke gudang, IND-05) tidak masuk versi baru. Alias paket `p`.
 */
const PAKET_MASUK_ANTAR = sql`(p.status <> 'KEMBALI' AND (p.invoice_id IS NULL OR p.status <> 'DIKEMAS'
  OR EXISTS (SELECT 1 FROM invoice i WHERE i.id = p.invoice_id AND ${INVOICE_INDIVIDU_SIAP})))`;

/** Kode tampilan paket: grup `{kode_grup}-{nomor}`, individu = nomor tagihan. Alias `g` (grup), `i` (invoice). */
const KODE_PAKET = sql`COALESCE(g.kode_link || '-' || p.nomor::text, i.nomor)`;

/** Versi terakhir daftar antar (slot, gudang) + id paketnya. */
async function versiTerakhir(tx: Tx | Db, slotId: string, gudangId: string) {
  const v = await tx.execute<{ id: string; versi: number }>(sql`
    SELECT id, versi FROM daftar_antar WHERE slot_kirim_id = ${slotId} AND gudang_id = ${gudangId}
     ORDER BY versi DESC LIMIT 1`);
  const d = v.rows[0];
  if (!d) return null;
  const s = await tx.execute<{ paket_id: string }>(
    sql`SELECT paket_id FROM daftar_antar_stop WHERE daftar_antar_id = ${d.id}`,
  );
  return { id: d.id, versi: d.versi, paket: s.rows.map((r) => r.paket_id) };
}

export function buatRepoPengirimanWorker(db: Db): RepoPengirimanWorker {
  return {
    async slotCalonDaftarAntar(batas) {
      // T-080a: kandidat per (slot, gudang pemenuhan paket). Picking MENUNGGU dihitung per gudang yang sama
      // (grup.gudang_id / pesanan_individu.gudang_id), jadi picking A yang tertahan tidak menunda B.
      const r = await db.execute<{
        id: string;
        gudang_id: string;
        kode_gudang: string;
        status: string;
        mulai: Date | string;
        menit: number | null;
        menunggu: number;
      }>(sql`
        WITH kandidat AS (
          SELECT DISTINCT p.slot_kirim_id AS slot_id, p.gudang_id
            FROM paket p JOIN slot_kirim s0 ON s0.id = p.slot_kirim_id
           WHERE s0.status = 'DITUTUP' AND p.gudang_id IS NOT NULL AND ${PAKET_MASUK_ANTAR}
             AND NOT EXISTS (
               SELECT 1 FROM daftar_antar_stop st
                 JOIN daftar_antar d ON d.id = st.daftar_antar_id
                WHERE st.paket_id = p.id AND d.slot_kirim_id = p.slot_kirim_id AND d.gudang_id = p.gudang_id
                  AND d.versi = (SELECT max(versi) FROM daftar_antar d2
                                  WHERE d2.slot_kirim_id = p.slot_kirim_id AND d2.gudang_id = p.gudang_id)))
        SELECT s.id, k.gudang_id, gd.kode_konfig AS kode_gudang, s.status, ${MULAI_SLOT} AS mulai,
               s.menit_siap_picking AS menit,
               (SELECT count(*)::int FROM grup g
                  JOIN outbox o ON o.grup_id = g.id AND o.jenis = 'PICKING' AND o.status = 'MENUNGGU'
                 WHERE g.slot_kirim_id = s.id AND g.gudang_id = k.gudang_id AND g.status = 'HARGA_TERKUNCI')
               + (SELECT count(*)::int FROM pesanan_individu pi
                    JOIN invoice i ON i.id = pi.invoice_id
                    JOIN outbox o ON o.invoice_id = pi.invoice_id AND o.jenis = 'PICKING' AND o.status = 'MENUNGGU'
                   WHERE pi.slot_kirim_id = s.id AND pi.gudang_id = k.gudang_id AND ${INVOICE_INDIVIDU_SIAP})
                 AS menunggu
          FROM kandidat k
          JOIN slot_kirim s ON s.id = k.slot_id
          JOIN gudang gd ON gd.id = k.gudang_id
         ORDER BY ${MULAI_SLOT}, s.id, gd.kode_konfig
         LIMIT ${batas}`);
      return r.rows.map((b) => ({
        slotId: b.id,
        gudangId: b.gudang_id,
        kodeGudang: b.kode_gudang,
        statusSlot: b.status,
        mulaiSlot: tgl(b.mulai) ?? new Date(0),
        menitSiapPicking: b.menit,
        pickingMenunggu: b.menunggu,
      }));
    },

    async bangunDaftarAntar(slotId, gudangId, sekarang) {
      return db.transaction(async (tx) => {
        // Satu penyusun per slot untuk SEMUA gudang di slot itu (ADR-0002 §5 butir 6): versi per slot berurutan,
        // dua worker / putaran tumpang tindih → yang kedua melihat versi terbaru. Tanpa kunci gudang/zona (K2).
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`daftar-antar:${slotId}`}, 0))`,
        );
        const lama = await versiTerakhir(tx, slotId, gudangId);
        const p = await tx.execute<{
          id: string;
          kode: string;
          cara_kirim: "ANTAR_RUMAH" | "DROP_POINT";
          drop_point_id: string | null;
          berat_gram: string;
          berat_tidak_lengkap: boolean;
        }>(sql`
          SELECT p.id, ${KODE_PAKET} AS kode, p.cara_kirim, p.drop_point_id, p.berat_gram::text,
                 p.berat_tidak_lengkap
            FROM paket p
            LEFT JOIN grup g ON g.id = p.grup_id
            LEFT JOIN invoice i ON i.id = p.invoice_id
           WHERE p.slot_kirim_id = ${slotId} AND p.gudang_id = ${gudangId} AND ${PAKET_MASUK_ANTAR}
           ORDER BY g.kode_link NULLS LAST, p.nomor, i.nomor`);
        const ids = p.rows.map((r) => r.id);
        if (ids.length === 0 || (lama && himpunanPaketSama(lama.paket, ids))) return null;
        const armada = await tx.execute<{ kode: string; kapasitas_gram: string }>(sql`
          SELECT kode, kapasitas_gram::text FROM armada
           WHERE aktif AND kapasitas_gram IS NOT NULL ORDER BY kode`);
        const muatan: PaketMuatan[] = p.rows.map((r) => ({
          paketId: r.id,
          kode: r.kode,
          caraKirim: r.cara_kirim,
          dropPointId: r.drop_point_id,
          beratGram: angka(r.berat_gram),
          beratTidakLengkap: r.berat_tidak_lengkap,
        }));
        const u = susunDaftarAntar(
          muatan,
          armada.rows.map((a) => ({ kode: a.kode, kapasitasGram: angka(a.kapasitas_gram) })),
        );
        // FFD sementara memakai armada global (perilaku lama); armada per gudang di T-080b.
        const maks = await tx.execute<{ v: number | null }>(
          sql`SELECT max(versi) AS v FROM daftar_antar WHERE slot_kirim_id = ${slotId}`,
        );
        const versi = (maks.rows[0]?.v ?? 0) + 1;
        // Penulis mengisi gudang secara EKSPLISIT (B2); trigger isi-bila-NULL hanya untuk kode lama.
        const [d] = (
          await tx.execute<{ id: string }>(sql`
          INSERT INTO daftar_antar (slot_kirim_id, gudang_id, versi, sumber, ringkasan, dibuat_pada)
          VALUES (${slotId}, ${gudangId}, ${versi}, 'SISTEM', ${JSON.stringify(ringkasan(u))}::jsonb, ${sekarang})
          RETURNING id`)
        ).rows;
        if (!d) throw new Error("daftar_antar tidak tersimpan");
        for (const un of u.unit) {
          for (const s of un.stop) {
            await tx.execute(sql`
              INSERT INTO daftar_antar_stop (daftar_antar_id, paket_id, unit_ke, armada_kode, urutan)
              VALUES (${d.id}, ${s.paketId}, ${un.unitKe}, ${un.armadaKode}, ${s.urutan})`);
          }
        }
        for (const [i, t] of u.tanpaArmada.entries()) {
          await tx.execute(sql`
            INSERT INTO daftar_antar_stop (daftar_antar_id, paket_id, urutan, alasan_tanpa_armada)
            VALUES (${d.id}, ${t.paketId}, ${i + 1}, ${t.alasan})`);
        }
        await audit(tx, "DAFTAR_ANTAR_DIBUAT", "slot", slotId, {
          versi,
          gudangId,
          paket: ids.length,
          unit: u.unit.length,
          tanpaArmada: u.tanpaArmada.length,
        });
        return { versi, paket: ids.length };
      });
    },

    async pickingBelumTerkirim(batas) {
      const r = await db.execute<{
        grup_id: string | null;
        invoice_id: string | null;
        id: string;
        status: string;
        galat_terakhir: string | null;
        mulai: Date | string;
        menit: number | null;
        slot_id: string;
        kode_gudang: string;
      }>(sql`
        SELECT * FROM (
          SELECT o.grup_id, o.invoice_id, o.id, o.status, o.galat_terakhir, ${MULAI_SLOT} AS mulai,
                 s.menit_siap_picking AS menit, s.id AS slot_id, gd.kode_konfig AS kode_gudang
            FROM outbox o
            JOIN grup g ON g.id = o.grup_id
            JOIN slot_kirim s ON s.id = g.slot_kirim_id
            JOIN gudang gd ON gd.id = g.gudang_id
           WHERE o.jenis = 'PICKING' AND o.status IN ('MENUNGGU', 'GAGAL') AND g.status = 'HARGA_TERKUNCI'
          UNION ALL
          SELECT o.grup_id, o.invoice_id, o.id, o.status, o.galat_terakhir, ${MULAI_SLOT} AS mulai,
                 s.menit_siap_picking AS menit, s.id AS slot_id, gd.kode_konfig AS kode_gudang
            FROM outbox o
            JOIN invoice i ON i.id = o.invoice_id
            JOIN pesanan_individu pi ON pi.invoice_id = o.invoice_id
            JOIN slot_kirim s ON s.id = pi.slot_kirim_id
            JOIN gudang gd ON gd.id = pi.gudang_id
           WHERE o.jenis = 'PICKING' AND o.status IN ('MENUNGGU', 'GAGAL') AND ${INVOICE_INDIVIDU_SIAP}
        ) x
         ORDER BY x.mulai, x.id
         LIMIT ${batas}`);
      return r.rows.map((b) => ({
        grupId: b.grup_id,
        invoiceId: b.invoice_id,
        outboxId: b.id,
        statusOutbox: b.status,
        galatTerakhir: b.galat_terakhir,
        mulaiSlot: tgl(b.mulai) ?? new Date(0),
        menitSiapPicking: b.menit,
        slotId: b.slot_id,
        kodeGudang: b.kode_gudang,
      }));
    },
  };
}

/** Ringkasan versi (tanpa PII) untuk kolom `daftar_antar.ringkasan`. */
function ringkasan(u: UsulanDaftarAntar) {
  return {
    totalBeratGram: u.totalBeratGram,
    jumlahStopAntar: u.jumlahStopAntar,
    jumlahPaketDropPoint: u.jumlahPaketDropPoint,
    jumlahDropPoint: u.jumlahDropPoint,
    beratTidakLengkap: u.beratTidakLengkap,
    unit: u.unit.map((x) => ({
      unitKe: x.unitKe,
      armadaKode: x.armadaKode,
      kapasitasGram: x.kapasitasGram,
      muatanGram: x.muatanGram,
      stop: x.stop.length,
    })),
    tanpaArmada: u.tanpaArmada.length,
  };
}

// ---------------------------------------------------------------------------------------------------
// Panel admin
// ---------------------------------------------------------------------------------------------------

/** "Bayar tunai Rp X" dari kolom invoice paket individu (null untuk paket grup / non-COD / sudah lunas). */
function bayarTunai(b: {
  readonly metode_bayar: string | null;
  readonly status_invoice: string | null;
  readonly sisa_bayar_rp: string | null;
}): number | null {
  return bayarTunaiDaftarAntar({
    metodeBayar: b.metode_bayar,
    statusInvoice: b.status_invoice,
    sisaBayarRp: b.sisa_bayar_rp === null ? null : Number(b.sisa_bayar_rp),
  });
}

export interface FilterSlotPengiriman {
  readonly zonaId?: string;
  readonly dariTanggal?: string;
  /** T-080a: hanya pekerjaan gudang pemenuhan ini (rute sudah memastikan gudang ada & dalam cakupan). */
  readonly gudangId?: string;
}

/** T-080a: saringan cakupan admin (MG-I7) — id gudang cakupan; null = SEMUA. */
export type SaringanGudangPengiriman = readonly string[] | null;

export interface GudangPengiriman {
  readonly id: string;
  readonly kode: string;
  readonly nama: string;
}

/** T-080a (B-3, F2-11): hitungan satu gudang pemenuhan di satu slot (tidak pernah dijumlah lintas cakupan). */
export interface BagianGudangSlot {
  readonly gudang: GudangPengiriman;
  readonly grupPerStatus: Readonly<Record<string, number>>;
  readonly pickingPerStatus: Readonly<Record<string, number>>;
  readonly paketPerStatus: Readonly<Record<string, number>>;
  readonly versiDaftarAntar: number | null;
}

export interface SlotPengirimanAdmin {
  readonly id: string;
  readonly tanggal: string;
  readonly mulai: string;
  readonly selesai: string;
  readonly status: string;
  readonly zona: { readonly id: string; readonly nama: string };
  readonly menitSiapPicking: number | null;
  readonly grupPerStatus: Readonly<Record<string, number>>;
  readonly pickingPerStatus: Readonly<Record<string, number>>;
  readonly paketPerStatus: Readonly<Record<string, number>>;
  readonly versiDaftarAntar: number | null;
  /**
   * T-080a: rincian per gudang pemenuhan yang TERLIHAT admin (cakupan ∩ filter). Hitungan tingkat slot di atas =
   * jumlah bagian ini (admin TERBATAS tidak melihat angka gudang lain).
   */
  readonly perGudang: readonly BagianGudangSlot[];
}

export interface PickingGrupAdmin {
  /** GRUP = picking grup (T-040); INDIVIDU = pesanan individu `picking:{invoice}:v1` (T-052c). */
  readonly jenis: "GRUP" | "INDIVIDU";
  readonly grupId: string | null;
  readonly invoiceId: string | null;
  /** Kode grup; untuk pesanan individu = nomor tagihan. */
  readonly kodeGrup: string;
  /** Status grup; untuk pesanan individu = status invoice. */
  readonly statusGrup: string;
  readonly kunci: string;
  readonly status: string;
  readonly percobaan: number;
  readonly galatTerakhir: string | null;
  readonly terkirimPada: Date | null;
  readonly kirimSetelah: Date;
  /** AG-05: grup dipindah slot (F-21) setelah permintaan dibuat → jadwal di permintaan berbeda. */
  readonly jadwalBeda: boolean;
  /** T-080a: kode gudang pemenuhan (`lokasi` permintaan picking). */
  readonly kodeGudang: string;
}

/** Satu baris per (gudang pemenuhan, SKU): qty TIDAK PERNAH dijumlah lintas gudang (T-080a). */
export interface BarisPickingAdmin {
  readonly gudangId: string;
  readonly kodeGudang: string;
  readonly skuId: string;
  readonly kodeSku: string;
  readonly nama: string;
  readonly satuanDasar: string;
  readonly qty: number;
  /** Rincian per paket (kode paket bila paket sudah dibuat; selain itu kode grup + urutan anggota). */
  readonly rincian: readonly {
    readonly kode: string;
    readonly qty: number;
    readonly caraKirim: string;
    readonly dropPoint: string | null;
  }[];
}

export interface PaketAdmin {
  readonly id: string;
  readonly kode: string;
  /** T-080a: kode gudang pemenuhan paket (tetap, MG-I1). */
  readonly kodeGudang: string;
  readonly jenis: "GRUP" | "INDIVIDU";
  readonly grupId: string | null;
  readonly invoiceId: string | null;
  /** Kode grup; untuk pesanan individu = nomor tagihan. */
  readonly kodeGrup: string;
  /** COD belum dikonfirmasi tunai: jumlah yang ditagih kurir (hanya jumlah); selain itu null. */
  readonly bayarTunaiRp: number | null;
  readonly caraKirim: string;
  readonly dropPoint: string | null;
  readonly status: string;
  readonly antarGagal: boolean;
  readonly beratGram: number;
  readonly beratTidakLengkap: boolean;
  readonly jumlahUnit: number;
  readonly versi: string;
  /**
   * AL-02 (keputusan.md §17): titik antar sudah diverifikasi kurir saat antar (waktu ISO); null = belum.
   * Hanya bermakna untuk ANTAR_RUMAH.
   */
  readonly titikDiverifikasiPada: string | null;
  readonly statusBerikut: readonly StatusPaket[];
  /**
   * T-062: keadaan kode ambil (TANPA kode/sandi/hmac). null = belum ada (pembeli belum membuka halaman pesanan
   * atau paket bukan di drop point). `terkunciSampai` ISO bila serah dengan kode dikunci sementara.
   */
  readonly kodeAmbil: {
    readonly dipakai: boolean;
    readonly terkunciSampai: string | null;
    /** Salah total ≥ batas: serah dengan kode diblokir (hanya TOTP). */
    readonly diblokir: boolean;
  } | null;
}

export interface StopAdmin {
  readonly paketId: string;
  readonly kode: string;
  readonly urutan: number;
  readonly caraKirim: string;
  readonly dropPoint: string | null;
  readonly beratGram: number;
  readonly status: string;
  /** "Bayar tunai Rp X" (COD belum dikonfirmasi tunai); selain itu null. */
  readonly bayarTunaiRp: number | null;
}

export interface DaftarAntarAdmin {
  readonly versi: number;
  readonly sumber: string;
  readonly dibuatPada: Date;
  readonly ringkasan: unknown;
  readonly unit: readonly {
    readonly unitKe: number;
    readonly armadaKode: string;
    readonly muatanGram: number;
    readonly stop: readonly StopAdmin[];
  }[];
  readonly tanpaArmada: readonly (StopAdmin & { readonly alasan: string })[];
}

export interface DetailPengirimanSlot {
  readonly slot: SlotPengirimanAdmin;
  /** T-080a: gudang pemenuhan di slot yang terlihat admin (pemilih gudang bila > 1). */
  readonly gudang: readonly GudangPengiriman[];
  /** Gudang bagian yang ditampilkan; null = semua gudang terlihat (daftar antar baru tampil per gudang). */
  readonly gudangDipilih: GudangPengiriman | null;
  readonly picking: readonly PickingGrupAdmin[];
  readonly daftarPicking: readonly BarisPickingAdmin[];
  readonly paket: readonly PaketAdmin[];
  readonly daftarAntar: DaftarAntarAdmin | null;
}

/** Baris unduhan daftar antar. Kolom kontak hanya terisi bila `kontak: true` dan paket antar rumah. */
export interface BarisUnduhAntar {
  readonly unitKe: number | null;
  readonly armadaKode: string | null;
  readonly urutan: number;
  readonly kodePaket: string;
  readonly caraKirim: string;
  readonly dropPoint: string | null;
  readonly status: string;
  readonly beratGram: number;
  readonly jumlahUnit: number;
  /**
   * COD (pesanan individu) yang tunainya belum dikonfirmasi: jumlah yang ditagih kurir ("bayar tunai Rp X").
   * Hanya jumlah (tanpa total/saldo), ada di unduhan dengan maupun tanpa kontak. Selain itu null.
   */
  readonly bayarTunaiRp: number | null;
  /**
   * AL-02: antar rumah (belum gagal) → "PERLU" (kurir memverifikasi titik saat antar) atau "SUDAH"; drop point /
   * antar gagal → null.
   */
  readonly verifikasiTitik: "PERLU" | "SUDAH" | null;
  /** kontak=false → null; drop point / antar gagal → nama samaran; antar rumah → nama panggilan. */
  readonly penerima: string | null;
  readonly hp: string | null;
  readonly alamat: string | null;
  readonly patokan: string | null;
  readonly catatanKurir: string | null;
}

export interface HasilUbahStatusPaket {
  readonly status: StatusPaket;
  readonly grupSelesai: boolean;
}

export interface RepoAdminPengiriman {
  /**
   * AG-06 / O-12 (T-072): kontak penuh penerima satu paket, dicatat log_admin + log_audit. Paket wajib milik slot
   * (selain itu TIDAK_ADA). Izin `pii.lihat` + TOTP ulang dicek rute.
   */
  kontakPaket(
    slotId: string,
    paketId: string,
    log: KonteksLog & { readonly alasan: string },
    saringan?: SaringanGudangPengiriman,
  ): Promise<KontakPenuhAdmin>;
  /** AG-06: paket milik slot DAN dalam cakupan gudang (prasyarat sebelum TOTP dipakai). */
  paketMilikSlot(
    slotId: string,
    paketId: string,
    saringan?: SaringanGudangPengiriman,
  ): Promise<boolean>;
  /** T-080a: gudang ada (filter `gudangId`: tak ada = di luar cakupan → 404 identik, diputuskan rute). */
  gudangAda(gudangId: string): Promise<boolean>;
  daftarSlot(
    f: FilterSlotPengiriman,
    halaman: number,
    perHalaman: number,
    saringan?: SaringanGudangPengiriman,
  ): Promise<Halaman<SlotPengirimanAdmin>>;
  /**
   * T-080a: `gudangId` = bagian satu gudang; TERBATAS disaring ke cakupan. null = slot tidak ada, slot tanpa
   * pekerjaan gudang cakupan, atau `gudangId` bukan gudang pemenuhan terlihat di slot (404 identik).
   */
  detailSlot(
    slotId: string,
    o?: { readonly gudangId?: string; readonly saringan?: SaringanGudangPengiriman },
  ): Promise<DetailPengirimanSlot | null>;
  /**
   * T-080a: gudang pemenuhan slot yang terlihat admin (urut kode). null = slot tidak ada ATAU (TERBATAS) tanpa
   * pekerjaan gudang cakupan. Admin SEMUA pada slot tanpa pekerjaan → [] (perilaku lama: unduhan kosong).
   */
  gudangSlot(
    slotId: string,
    saringan?: SaringanGudangPengiriman,
  ): Promise<GudangPengiriman[] | null>;
  /** Daftar picking (tanpa PII) satu gudang untuk unduh/cetak; dicatat log_admin (+ gudang_id). */
  unduhPicking(
    slotId: string,
    gudangId: string | null,
    log: KonteksLog,
  ): Promise<BarisPickingAdmin[]>;
  /** Daftar antar versi terakhir (slot, gudang) untuk unduh/cetak; dicatat log_admin + log_audit (+ gudang_id). */
  unduhDaftarAntar(
    slotId: string,
    gudangId: string | null,
    o: { readonly kontak: boolean; readonly format: string },
    log: KonteksLog,
  ): Promise<{ readonly versi: number; readonly baris: BarisUnduhAntar[] }>;
  ubahStatusPaket(m: {
    readonly slotId: string;
    readonly paketId: string;
    /** T-080a: paket di luar cakupan → TIDAK_ADA (dicek dari `paket.gudang_id` SEBELUM kunci). */
    readonly saringanGudang?: SaringanGudangPengiriman;
    readonly ke: string;
    readonly versiSebelum: string;
    readonly log: KonteksLog & { readonly alasan: string };
    readonly sekarang?: Date;
    /**
     * Pemeriksa TOTP ulang untuk transisi `butuhTotp` (TIDAK_DIAMBIL). Dipanggil SETELAH transisi terbukti
     * sah (rute sudah memverifikasi lebih awal; repo menolak bila transisi butuh TOTP tetapi `totpLolos` tidak
     * true — lapis kedua agar pemanggil lain tidak bisa melewatinya).
     */
    readonly totpLolos?: boolean;
  }): Promise<HasilUbahStatusPaket>;
  /**
   * T-062 (PK-11): serah di drop point dengan kode ambil pembeli. Kode cocok → DITERIMA (transisi sama dengan
   * `ubahStatusPaket`, satu transaksi) dan kode ditandai terpakai. Salah → hitungan per paket (tercatat, ikut
   * commit); batas → dikunci sementara + antrean tinjauan. Tanpa penyandi (KODE_AMBIL_KUNCI kosong) → DITOLAK.
   */
  serahDenganKode(m: {
    readonly slotId: string;
    readonly paketId: string;
    readonly saringanGudang?: SaringanGudangPengiriman;
    readonly kode: string;
    readonly versiSebelum: string;
    readonly log: KonteksLog & { readonly alasan: string };
    readonly sekarang?: Date;
  }): Promise<HasilSerahKode>;
  /**
   * AL-02 (DIPUTUSKAN 24 Des 2026 sementara, keputusan.md §17): kurir menandai titik antar sudah diverifikasi
   * di lokasi (atau membatalkan tanda). Hanya paket ANTAR_RUMAH milik slot di URL; kunci optimistik `versi`;
   * tercatat di log_admin (sebelum/sesudah) + log_audit. Nilai sama → tanpa perubahan (idempoten).
   */
  ubahVerifikasiTitik(m: {
    readonly slotId: string;
    readonly paketId: string;
    readonly saringanGudang?: SaringanGudangPengiriman;
    readonly terverifikasi: boolean;
    readonly versiSebelum: string;
    readonly log: KonteksLog;
    readonly sekarang?: Date;
  }): Promise<{ readonly versi: string; readonly titikDiverifikasiPada: string | null }>;
}

export type HasilSerahKode =
  | { readonly hasil: "DITERIMA"; readonly status: StatusPaket; readonly grupSelesai: boolean }
  | { readonly hasil: "SALAH"; readonly sisaPercobaan: number }
  | { readonly hasil: "TERKUNCI"; readonly terkunciSampai: Date }
  /** Salah total ≥ batas (KEBIJAKAN_KODE_AMBIL.batasGagalTotal): serah dengan kode mati, hanya TOTP. */
  | { readonly hasil: "DIBLOKIR" };

export interface OpsiRepoAdminPengiriman {
  /** null/kosong = fitur kode ambil nonaktif (gagal tertutup: serah dengan kode ditolak). */
  readonly kodeAmbil?: PenyandiKodeAmbil | null;
}

const STATUS_GRUP_PENGIRIMAN = sql`('HARGA_TERKUNCI', 'DIPROSES', 'SELESAI')`;

function hitungan(v: unknown): Record<string, number> {
  if (v === null || typeof v !== "object") return {};
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([k, n]) => [k, angka(n)]),
  );
}

/** Kolom dasar slot (tanpa hitungan; hitungan per gudang di `bacaPerGudang`). Alias `s` slot, `z` zona. */
const SLOT_SELECT = sql`
  s.id, s.tanggal::text AS tanggal, to_char(s.mulai, 'HH24:MI') AS mulai,
  to_char(s.selesai, 'HH24:MI') AS selesai, s.status, s.zona_id, z.nama_kelurahan AS zona_nama,
  s.menit_siap_picking`;

/** `kolom IN (ids)`; null = tanpa saringan (SEMUA), [] = tidak ada yang cocok. */
function dalamGudang(kolom: SQL, ids: SaringanGudangPengiriman): SQL {
  if (ids === null) return sql`true`;
  if (ids.length === 0) return sql`false`;
  return sql`${kolom} IN (${sql.join(
    ids.map((x) => sql`${x}::uuid`),
    sql`, `,
  )})`;
}

function jumlahHitungan(
  daftar: readonly Readonly<Record<string, number>>[],
): Record<string, number> {
  const h: Record<string, number> = {};
  for (const d of daftar) for (const [k, n] of Object.entries(d)) h[k] = (h[k] ?? 0) + n;
  return h;
}

function slotDari(
  r: Record<string, unknown>,
  perGudang: readonly BagianGudangSlot[],
): SlotPengirimanAdmin {
  const versi = perGudang.flatMap((b) => (b.versiDaftarAntar === null ? [] : [b.versiDaftarAntar]));
  return {
    id: String(r["id"]),
    tanggal: String(r["tanggal"]),
    mulai: String(r["mulai"]),
    selesai: String(r["selesai"]),
    status: String(r["status"]),
    zona: { id: String(r["zona_id"]), nama: String(r["zona_nama"]) },
    menitSiapPicking: (r["menit_siap_picking"] as number | null) ?? null,
    grupPerStatus: jumlahHitungan(perGudang.map((b) => b.grupPerStatus)),
    pickingPerStatus: jumlahHitungan(perGudang.map((b) => b.pickingPerStatus)),
    paketPerStatus: jumlahHitungan(perGudang.map((b) => b.paketPerStatus)),
    versiDaftarAntar: versi.length === 0 ? null : Math.max(...versi),
    perGudang,
  };
}

/**
 * T-080a: (slot × gudang pemenuhan) untuk slot-slot ini, disaring `saringan` (cakupan ∩ filter). Gudang
 * pemenuhan = `grup.gudang_id` (grup kirim / berpicking), `pesanan_individu.gudang_id` (berpicking),
 * `paket.gudang_id`, `daftar_antar.gudang_id` — semuanya kolom yang tidak berubah (MG-I1), dibaca tanpa kunci.
 */
async function bacaPerGudang(
  db: Db | Tx,
  slotIds: readonly string[],
  saringan: SaringanGudangPengiriman,
): Promise<Map<string, BagianGudangSlot[]>> {
  const hasil = new Map<string, BagianGudangSlot[]>();
  if (slotIds.length === 0) return hasil;
  const slot = sql.join(
    slotIds.map((x) => sql`${x}::uuid`),
    sql`, `,
  );
  const r = await db.execute<{
    slot_id: string;
    id: string;
    kode: string;
    nama: string;
    grup: unknown;
    picking: unknown;
    paket: unknown;
    versi_antar: number | null;
  }>(sql`
    WITH x AS (
      SELECT g.slot_kirim_id AS slot_id, g.gudang_id FROM grup g
       WHERE g.slot_kirim_id IN (${slot})
         AND (g.status IN ${STATUS_GRUP_PENGIRIMAN}
              OR EXISTS (SELECT 1 FROM outbox o WHERE o.grup_id = g.id AND o.jenis = 'PICKING'))
      UNION
      SELECT pi.slot_kirim_id, pi.gudang_id FROM pesanan_individu pi
       WHERE pi.slot_kirim_id IN (${slot})
         AND EXISTS (SELECT 1 FROM outbox o WHERE o.invoice_id = pi.invoice_id AND o.jenis = 'PICKING')
      UNION
      SELECT p.slot_kirim_id, p.gudang_id FROM paket p
       WHERE p.slot_kirim_id IN (${slot}) AND p.gudang_id IS NOT NULL
      UNION
      SELECT d.slot_kirim_id, d.gudang_id FROM daftar_antar d
       WHERE d.slot_kirim_id IN (${slot}) AND d.gudang_id IS NOT NULL
    )
    SELECT x.slot_id, gd.id, gd.kode_konfig AS kode, gd.nama,
      (SELECT jsonb_object_agg(y.status, y.n) FROM (
         SELECT g.status, count(*)::int AS n FROM grup g
          WHERE g.slot_kirim_id = x.slot_id AND g.gudang_id = x.gudang_id AND g.status IN ${STATUS_GRUP_PENGIRIMAN}
          GROUP BY g.status) y) AS grup,
      (SELECT jsonb_object_agg(y.status, y.n) FROM (
         SELECT z.status, count(*)::int AS n FROM (
           SELECT o.status FROM outbox o JOIN grup g ON g.id = o.grup_id
            WHERE g.slot_kirim_id = x.slot_id AND g.gudang_id = x.gudang_id AND o.jenis = 'PICKING'
           UNION ALL
           SELECT o.status FROM outbox o JOIN pesanan_individu pi ON pi.invoice_id = o.invoice_id
            WHERE pi.slot_kirim_id = x.slot_id AND pi.gudang_id = x.gudang_id AND o.jenis = 'PICKING') z
          GROUP BY z.status) y) AS picking,
      (SELECT jsonb_object_agg(y.status, y.n) FROM (
         SELECT p.status, count(*)::int AS n FROM paket p
          WHERE p.slot_kirim_id = x.slot_id AND p.gudang_id = x.gudang_id GROUP BY p.status) y) AS paket,
      (SELECT max(d.versi) FROM daftar_antar d
        WHERE d.slot_kirim_id = x.slot_id AND d.gudang_id = x.gudang_id) AS versi_antar
      FROM x JOIN gudang gd ON gd.id = x.gudang_id
     WHERE ${dalamGudang(sql`x.gudang_id`, saringan)}
     ORDER BY x.slot_id, gd.kode_konfig, gd.id`);
  for (const b of r.rows) {
    const daftar = hasil.get(b.slot_id) ?? [];
    daftar.push({
      gudang: { id: b.id, kode: b.kode, nama: b.nama },
      grupPerStatus: hitungan(b.grup),
      pickingPerStatus: hitungan(b.picking),
      paketPerStatus: hitungan(b.paket),
      versiDaftarAntar: b.versi_antar === null ? null : angka(b.versi_antar),
    });
    hasil.set(b.slot_id, daftar);
  }
  return hasil;
}

async function bacaSlotDasar(db: Db | Tx, slotId: string): Promise<Record<string, unknown> | null> {
  const r = await db.execute(sql`
    SELECT ${SLOT_SELECT} FROM slot_kirim s JOIN zona z ON z.id = s.zona_id WHERE s.id = ${slotId}`);
  return r.rows[0] ?? null;
}

/**
 * Gudang pemenuhan slot yang terlihat. null = slot tidak ada, atau TERBATAS tanpa pekerjaan gudang cakupan
 * (404 identik). SEMUA pada slot tanpa pekerjaan → bagian kosong.
 */
async function bagianTerlihat(
  db: Db | Tx,
  slotId: string,
  saringan: SaringanGudangPengiriman,
): Promise<{
  readonly dasar: Record<string, unknown>;
  readonly bagian: BagianGudangSlot[];
} | null> {
  const dasar = await bacaSlotDasar(db, slotId);
  if (!dasar) return null;
  const bagian = (await bacaPerGudang(db, [slotId], saringan)).get(slotId) ?? [];
  if (saringan !== null && bagian.length === 0) return null;
  return { dasar, bagian };
}

/**
 * Daftar picking per SKU dari payload outbox PICKING di slot ini (TANPA PII, T-009 §2): grup (T-040) dan
 * pesanan individu yang masih boleh diproses (T-052c; kode = nomor tagihan).
 */
async function bacaDaftarPicking(
  db: Db | Tx,
  slotId: string,
  gudang: SaringanGudangPengiriman,
): Promise<BarisPickingAdmin[]> {
  const r = await db.execute<{
    gudang_id: string;
    kode_gudang: string;
    sku_id: string;
    kode_sku: string | null;
    nama: string | null;
    satuan_dasar: string | null;
    qty: string;
    kode: string;
    cara_kirim: string;
    drop_point: string | null;
  }>(sql`
    WITH baris AS (
      SELECT
             -- Paket belum dibuat (picking belum diterima) → kode grup saja.
             COALESCE(g.kode_link || '-' || pk.nomor::text, g.kode_link) AS kode, g.gudang_id,
             (e->>'skuId')::uuid AS sku_id, (e->>'qty')::bigint AS qty, e->>'caraKirim' AS cara_kirim,
             (e->>'dropPointId')::uuid AS dp_id
        FROM outbox o
        JOIN grup g ON g.id = o.grup_id
        CROSS JOIN LATERAL jsonb_array_elements(o.payload->'baris') e
        LEFT JOIN paket pk ON pk.peserta_id = (e->>'anggotaId')::uuid
       WHERE o.jenis = 'PICKING' AND o.status <> 'KEDALUWARSA' AND g.slot_kirim_id = ${slotId}
         AND g.status IN ${STATUS_GRUP_PENGIRIMAN} AND ${dalamGudang(sql`g.gudang_id`, gudang)}
         -- T-067 (AG-09): baris anggota yang minta batal tidak dipicking/dikirim.
         AND NOT EXISTS (SELECT 1 FROM batal_peserta_slot bp
                          WHERE bp.peserta_id = (e->>'anggotaId')::uuid)
      UNION ALL
      SELECT i.nomor AS kode, pi.gudang_id, (e->>'skuId')::uuid AS sku_id, (e->>'qty')::bigint AS qty,
             e->>'caraKirim' AS cara_kirim, (e->>'dropPointId')::uuid AS dp_id
        FROM outbox o
        JOIN invoice i ON i.id = o.invoice_id
        JOIN pesanan_individu pi ON pi.invoice_id = o.invoice_id
        CROSS JOIN LATERAL jsonb_array_elements(o.payload->'baris') e
       WHERE o.jenis = 'PICKING' AND o.status <> 'KEDALUWARSA' AND pi.slot_kirim_id = ${slotId}
         AND ${INVOICE_INDIVIDU_SIAP} AND ${dalamGudang(sql`pi.gudang_id`, gudang)}
    )
    SELECT b.gudang_id, gd.kode_konfig AS kode_gudang, b.sku_id, k.kode_sku, pr.nama, k.satuan_dasar, b.qty::text, b.kode, b.cara_kirim,
           dp.nama AS drop_point
      FROM baris b
      LEFT JOIN sku k ON k.id = b.sku_id
      LEFT JOIN produk pr ON pr.id = k.produk_id
      LEFT JOIN drop_point dp ON dp.id = b.dp_id
      JOIN gudang gd ON gd.id = b.gudang_id
     ORDER BY gd.kode_konfig, pr.nama NULLS LAST, k.kode_sku NULLS LAST, b.sku_id, b.kode`);
  const per = new Map<
    string,
    BarisPickingAdmin & { rincian: BarisPickingAdmin["rincian"][number][] }
  >();
  for (const b of r.rows) {
    const q = angka(b.qty);
    // Kunci (gudang, SKU): qty satu SKU di dua gudang = dua baris, tidak pernah dijumlah (T-080a).
    const kunci = `${b.gudang_id}:${b.sku_id}`;
    const ada = per.get(kunci);
    const rinci = { kode: b.kode, qty: q, caraKirim: b.cara_kirim, dropPoint: b.drop_point };
    if (ada) {
      per.set(kunci, { ...ada, qty: ada.qty + q, rincian: [...ada.rincian, rinci] });
    } else {
      per.set(kunci, {
        gudangId: b.gudang_id,
        kodeGudang: b.kode_gudang,
        skuId: b.sku_id,
        kodeSku: b.kode_sku ?? "?",
        nama: b.nama ?? "SKU tidak dikenal",
        satuanDasar: b.satuan_dasar ?? "?",
        qty: q,
        rincian: [rinci],
      });
    }
  }
  return [...per.values()];
}

async function bacaDaftarAntar(
  db: Db | Tx,
  slotId: string,
  gudangId: string,
): Promise<DaftarAntarAdmin | null> {
  const v = await db.execute<{
    id: string;
    versi: number;
    sumber: string;
    dibuat_pada: Date | string;
    ringkasan: unknown;
  }>(sql`
    SELECT id, versi, sumber, dibuat_pada, ringkasan FROM daftar_antar
     WHERE slot_kirim_id = ${slotId} AND gudang_id = ${gudangId} ORDER BY versi DESC LIMIT 1`);
  const d = v.rows[0];
  if (!d) return null;
  const s = await db.execute<{
    paket_id: string;
    unit_ke: number | null;
    armada_kode: string | null;
    urutan: number;
    alasan_tanpa_armada: string | null;
    kode: string;
    cara_kirim: string;
    drop_point: string | null;
    berat_gram: string;
    status: string;
    metode_bayar: string | null;
    status_invoice: string | null;
    sisa_bayar_rp: string | null;
  }>(sql`
    SELECT st.paket_id, st.unit_ke, st.armada_kode, st.urutan, st.alasan_tanpa_armada, ${KODE_PAKET} AS kode,
           p.cara_kirim, dp.nama AS drop_point, p.berat_gram::text, p.status,
           i.metode_bayar, i.status AS status_invoice, i.sisa_bayar_rp::text AS sisa_bayar_rp
      FROM daftar_antar_stop st
      JOIN paket p ON p.id = st.paket_id
      LEFT JOIN grup g ON g.id = p.grup_id
      LEFT JOIN invoice i ON i.id = p.invoice_id
      LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
     WHERE st.daftar_antar_id = ${d.id}
     ORDER BY st.unit_ke NULLS LAST, st.urutan`);
  const unit = new Map<number, DaftarAntarAdmin["unit"][number] & { stop: StopAdmin[] }>();
  const tanpaArmada: (StopAdmin & { alasan: string })[] = [];
  for (const b of s.rows) {
    const stop: StopAdmin = {
      paketId: b.paket_id,
      kode: b.kode,
      urutan: b.urutan,
      caraKirim: b.cara_kirim,
      dropPoint: b.drop_point,
      beratGram: angka(b.berat_gram),
      status: b.status,
      bayarTunaiRp: bayarTunai(b),
    };
    if (b.unit_ke === null) {
      tanpaArmada.push({ ...stop, alasan: b.alasan_tanpa_armada ?? "" });
      continue;
    }
    const u = unit.get(b.unit_ke) ?? {
      unitKe: b.unit_ke,
      armadaKode: b.armada_kode ?? "",
      muatanGram: 0,
      stop: [],
    };
    unit.set(b.unit_ke, {
      ...u,
      muatanGram: u.muatanGram + stop.beratGram,
      stop: [...u.stop, stop],
    });
  }
  return {
    versi: d.versi,
    sumber: d.sumber,
    dibuatPada: tgl(d.dibuat_pada) ?? new Date(0),
    ringkasan: d.ringkasan,
    unit: [...unit.values()],
    tanpaArmada,
  };
}

async function catatAdmin(
  tx: Tx,
  log: KonteksLog,
  entitasJenis: string,
  entitasId: string,
  sebelum: Record<string, unknown> | null,
  sesudah: Record<string, unknown> | null,
) {
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis,
    entitasId,
    sebelum,
    sesudah,
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
}

/** Teks aman dari jsonb alamat_snapshot (string atau null). */
const teks = (o: unknown, k: string): string | null => {
  if (o === null || typeof o !== "object") return null;
  const v = (o as Record<string, unknown>)[k];
  return typeof v === "string" && v.trim() !== "" ? v : null;
};

const PESAN_TRANSISI: Record<string, string> = {
  STATUS_SAMA: "Status paket sudah seperti itu.",
  TRANSISI_TIDAK_DIIZINKAN:
    "Perubahan status ini tidak diizinkan. Status kirim hanya maju sesuai cara kirim paket.",
  STATUS_TIDAK_DIKENAL: "Status tidak dikenal.",
};

type PerintahUbahStatusPaket = Parameters<RepoAdminPengiriman["ubahStatusPaket"]>[0];

/** Bukti serah dari jalur pemanggil (bukan dari rute): kode ambil cocok di `serahDenganKode`. */
interface BuktiSerah {
  readonly kodeAmbil: boolean;
}

export const PESAN_KODE_KUNCI_LAMA =
  "Kode ambil ini dibuat dengan kunci server lama (kunci diganti). Tidak dihitung sebagai salah: serahkan tanpa kode (kode authenticator + alasan).";

export const PESAN_SERAH_BUTUH_BUKTI =
  "Serah di drop point butuh kode ambil dari aplikasi pembeli. Tanpa kode: isi kode authenticator dan alasan.";

/**
 * T-062 (PK-11): SIAP_DIAMBIL → DITERIMA wajib bukti — kode ambil cocok ATAU TOTP ulang (serah tanpa kode).
 * Mengembalikan sumber bukti untuk log (null = transisi tanpa syarat bukti serah).
 */
function periksaBuktiSerah(
  tr: TransisiPaket,
  m: PerintahUbahStatusPaket,
  bukti: BuktiSerah,
): "KODE_AMBIL" | "TOTP" | null {
  if (!serahButuhBukti(tr)) return null;
  if (bukti.kodeAmbil) return "KODE_AMBIL";
  if (m.totpLolos === true) return "TOTP";
  throw new GalatRepoAdmin("DITOLAK", PESAN_SERAH_BUTUH_BUKTI);
}

/** Paket sudah berstatus akhir → catatan tinjauan "kode ambil salah berulang" yang masih terbuka ditutup. */
async function tutupTinjauanKodeAmbil(
  tx: Tx,
  paketId: string,
  ke: StatusPaket,
  adminId: string,
  sekarang: Date,
): Promise<void> {
  if (ke !== "DITERIMA" && ke !== "TIDAK_DIAMBIL") return;
  await tx.execute(sql`
    UPDATE antrean_tinjauan
       SET status = 'SELESAI', ditangani_oleh = ${adminId}, selesai_pada = ${sekarang},
           catatan = ${ke === "DITERIMA" ? "Paket sudah diserahkan." : "Paket ditandai tidak diambil."}
     WHERE jenis = 'KODE_AMBIL_TERKUNCI' AND entitas_jenis = 'paket' AND entitas_id = ${paketId}
       AND status = 'TERBUKA'`);
}

/**
 * T-052c: status kirim paket pesanan individu. Urutan kunci: invoice FOR SHARE (status tetap sampai commit,
 * menunggu pembatalan COD yang sedang berjalan) → paket FOR UPDATE. Transisi & TOTP sama dengan paket grup
 * (domain `transisiPaket` + trigger). Tanpa peserta/grup (tidak ada G13). Tanpa WA (WA pesanan individu belum
 * dibangun) dan tanpa uang: COD tetap LUNAS hanya lewat konfirmasi tunai (K-60).
 * Gagal antar COD tidak memakai jalur "antar gagal → drop point" (O-11): §10.3 menetapkan jadwal ulang lewat
 * menu COD (`catatAntar`), jadi transisi itu ditolak untuk paket COD.
 */
async function ubahStatusPaketIndividu(
  tx: Tx,
  m: PerintahUbahStatusPaket,
  invoiceId: string,
  sekarang: Date,
  bukti: BuktiSerah,
): Promise<HasilUbahStatusPaket> {
  const iv = await tx.execute<{
    metode_bayar: string;
    status: string;
    dp_zona: string | null;
  }>(sql`
    SELECT i.metode_bayar, i.status, z.drop_point_pusat_id AS dp_zona
      FROM invoice i
      JOIN pesanan_individu pi ON pi.invoice_id = i.id
      JOIN zona z ON z.id = pi.zona_id
     WHERE i.id = ${invoiceId}
     FOR SHARE OF i`);
  const inv = iv.rows[0];
  if (!inv) throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
  const p = await tx.execute<{
    cara_kirim: string;
    status: string;
    drop_point_id: string | null;
    versi: string;
  }>(sql`
    SELECT p.cara_kirim, p.status, p.drop_point_id, ${VERSI(sql`p.diubah_pada`)} AS versi
      FROM paket p WHERE p.id = ${m.paketId} FOR UPDATE OF p`);
  const pk = p.rows[0];
  if (!pk) throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
  if (pk.versi !== m.versiSebelum) {
    throw new GalatRepoAdmin("KONFLIK", "Status paket sudah berubah. Muat ulang lalu coba lagi.");
  }
  if (!paketIndividuBolehDiubah({ metodeBayar: inv.metode_bayar, statusInvoice: inv.status })) {
    throw new GalatRepoAdmin("DITOLAK", "Pesanan paket ini sudah dibatalkan.");
  }
  const t = transisiPaket(pk.cara_kirim, pk.status, m.ke);
  if (!t.ok) throw new GalatRepoAdmin("DITOLAK", PESAN_TRANSISI[t.kode] ?? t.kode);
  const tr = t.transisi;
  if (tr.butuhTotp && m.totpLolos !== true) {
    throw new GalatRepoAdmin("DITOLAK", "Tandai tidak diambil butuh kode authenticator.");
  }
  const sumberBukti = periksaBuktiSerah(tr, m, bukti);
  if (tr.antarGagal && inv.metode_bayar === "COD") {
    throw new GalatRepoAdmin(
      "DITOLAK",
      "Gagal antar pesanan bayar di tempat dicatat lewat menu COD (jadwal ulang / batal).",
    );
  }
  const dpTujuan = tr.antarGagal ? inv.dp_zona : pk.drop_point_id;
  if (tr.antarGagal && dpTujuan === null) {
    throw new GalatRepoAdmin("DITOLAK", "Zona pesanan belum punya drop point untuk antar gagal.");
  }
  const kolomWaktu =
    tr.ke === "DIKIRIM"
      ? sql`dikirim_pada = ${sekarang}`
      : tr.ke === "SIAP_DIAMBIL"
        ? sql`siap_diambil_pada = ${sekarang}`
        : tr.ke === "TIDAK_DIAMBIL"
          ? sql`tidak_diambil_pada = ${sekarang}`
          : sql`diterima_pada = ${sekarang}`;
  const u = await tx.execute(sql`
    UPDATE paket SET status = ${tr.ke}, ${kolomWaktu},
           antar_gagal = ${tr.antarGagal ? sql`true` : sql`antar_gagal`},
           drop_point_id = ${dpTujuan}
     WHERE id = ${m.paketId} AND status = ${tr.dari}`);
  if ((u.rowCount ?? 0) !== 1) {
    throw new GalatRepoAdmin("KONFLIK", "Status paket sudah berubah. Muat ulang lalu coba lagi.");
  }
  await catatAdmin(
    tx,
    m.log,
    "paket",
    m.paketId,
    { status: tr.dari },
    {
      status: tr.ke,
      antarGagal: tr.antarGagal,
      totp: sumberBukti === "TOTP" || tr.butuhTotp,
      buktiSerah: sumberBukti,
      invoiceId,
    },
  );
  await tx.insert(logAudit).values({
    jenis: "PAKET_STATUS",
    aktor: "ADMIN",
    refJenis: "paket",
    refId: m.paketId,
    data: {
      invoiceId,
      dari: tr.dari,
      ke: tr.ke,
      antarGagal: tr.antarGagal,
      adminId: m.log.adminId,
      grupSelesai: false,
      buktiSerah: sumberBukti,
    },
  });
  await tutupTinjauanKodeAmbil(tx, m.paketId, tr.ke, m.log.adminId, sekarang);
  return { status: tr.ke, grupSelesai: false };
}

/** T-080a (MG-I7): paket dalam cakupan admin? `undefined`/null = SEMUA. Gudang NULL (jendela deploy) = di luar. */
function paketDalamCakupan(
  gudangId: string | null,
  saringan: SaringanGudangPengiriman | undefined,
): boolean {
  if (saringan === undefined || saringan === null) return true;
  return gudangId !== null && saringan.includes(gudangId);
}

/** IDOR + cakupan sebelum kunci: paket milik slot di URL dan gudangnya dalam cakupan; selain itu TIDAK_ADA. */
async function pastikanPaketTerlihat(
  tx: Tx | Db,
  slotId: string,
  paketId: string,
  saringan: SaringanGudangPengiriman | undefined,
): Promise<void> {
  const r = await tx.execute<{ slot_kirim_id: string; gudang_id: string | null }>(
    sql`SELECT slot_kirim_id, gudang_id FROM paket WHERE id = ${paketId}`,
  );
  const b = r.rows[0];
  if (b?.slot_kirim_id !== slotId || !paketDalamCakupan(b.gudang_id, saringan)) {
    throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
  }
}

/**
 * Inti ubah status paket di dalam transaksi pemanggil (dipakai `ubahStatusPaket` dan `serahDenganKode`).
 * `bukti.kodeAmbil` = true hanya dari `serahDenganKode` setelah kode ambil cocok (tidak bisa diisi dari rute).
 */
async function ubahStatusPaketTx(
  tx: Tx,
  m: PerintahUbahStatusPaket,
  sekarang: Date,
  bukti: BuktiSerah,
): Promise<HasilUbahStatusPaket> {
  // IDOR: paket wajib milik slot di URL DAN dalam cakupan gudang (T-080a, dari `paket.gudang_id` yang tetap,
  // dibaca SEBELUM kunci apa pun); selain itu "tidak ditemukan" (tanpa membocorkan keberadaan).
  const awal = await tx.execute<{
    grup_id: string | null;
    invoice_id: string | null;
    slot_kirim_id: string;
    gudang_id: string | null;
  }>(sql`SELECT grup_id, invoice_id, slot_kirim_id, gudang_id FROM paket WHERE id = ${m.paketId}`);
  const a0 = awal.rows[0];
  if (a0?.slot_kirim_id !== m.slotId || !paketDalamCakupan(a0.gudang_id, m.saringanGudang)) {
    throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
  }
  if (a0.invoice_id !== null) {
    return ubahStatusPaketIndividu(tx, m, a0.invoice_id, sekarang, bukti);
  }
  if (a0.grup_id === null) throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
  const a = { grup_id: a0.grup_id, slot_kirim_id: a0.slot_kirim_id };
  // Urutan kunci: grup → paket → peserta.
  const g = await tx.execute<{
    status: string;
    zona_id: string;
    dp_zona: string | null;
    akhir_slot: Date | string;
  }>(sql`
      SELECT g.status, g.zona_id, z.drop_point_pusat_id AS dp_zona,
             ((s.tanggal + s.selesai) AT TIME ZONE 'Asia/Jakarta') AS akhir_slot
        FROM grup g JOIN zona z ON z.id = g.zona_id JOIN slot_kirim s ON s.id = g.slot_kirim_id
       WHERE g.id = ${a.grup_id} FOR UPDATE OF g`);
  const grup = g.rows[0];
  if (!grup) throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
  const p = await tx.execute<{
    peserta_id: string;
    akun_id: string;
    cara_kirim: string;
    status: string;
    drop_point_id: string | null;
    versi: string;
  }>(sql`
      SELECT p.peserta_id, pg.akun_id, p.cara_kirim, p.status, p.drop_point_id,
             ${VERSI(sql`p.diubah_pada`)} AS versi
        FROM paket p JOIN peserta_grup pg ON pg.id = p.peserta_id
       WHERE p.id = ${m.paketId} FOR UPDATE OF p`);
  const pk = p.rows[0];
  if (!pk) throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
  if (pk.versi !== m.versiSebelum) {
    throw new GalatRepoAdmin("KONFLIK", "Status paket sudah berubah. Muat ulang lalu coba lagi.");
  }
  if (grup.status !== "DIPROSES") {
    throw new GalatRepoAdmin("DITOLAK", "Grup paket ini tidak sedang diproses kirim.");
  }
  const t = transisiPaket(pk.cara_kirim, pk.status, m.ke);
  if (!t.ok) throw new GalatRepoAdmin("DITOLAK", PESAN_TRANSISI[t.kode] ?? t.kode);
  const tr = t.transisi;
  if (tr.butuhTotp && m.totpLolos !== true) {
    throw new GalatRepoAdmin("DITOLAK", "Tandai tidak diambil butuh kode authenticator.");
  }
  const sumberBukti = periksaBuktiSerah(tr, m, bukti);
  // O-11 DEFAULT: antar gagal → paket ke drop point pusat zona.
  const dpTujuan = tr.antarGagal ? grup.dp_zona : pk.drop_point_id;
  if (tr.antarGagal && dpTujuan === null) {
    throw new GalatRepoAdmin("DITOLAK", "Zona grup belum punya drop point untuk antar gagal.");
  }
  const kolomWaktu =
    tr.ke === "DIKIRIM"
      ? sql`dikirim_pada = ${sekarang}`
      : tr.ke === "SIAP_DIAMBIL"
        ? sql`siap_diambil_pada = ${sekarang}`
        : tr.ke === "TIDAK_DIAMBIL"
          ? sql`tidak_diambil_pada = ${sekarang}`
          : sql`diterima_pada = ${sekarang}`;
  await tx.execute(sql`
      UPDATE paket SET status = ${tr.ke}, ${kolomWaktu},
             antar_gagal = ${tr.antarGagal ? sql`true` : sql`antar_gagal`},
             drop_point_id = ${dpTujuan}
       WHERE id = ${m.paketId} AND status = ${tr.dari}`);
  const ps = await tx.execute(sql`
      UPDATE peserta_grup SET status = ${tr.pesertaKe}, diubah_pada = ${sekarang}
       WHERE id = ${pk.peserta_id} AND status = ${tr.pesertaDari}`);
  if ((ps.rowCount ?? 0) !== 1) {
    throw new GalatRepoAdmin(
      "KONFLIK",
      "Status peserta tidak sesuai paket. Muat ulang lalu coba lagi.",
    );
  }
  // WA-12/13/13c/14 lewat outbox (katalog T-035), satu per paket per status. TIDAK_DIAMBIL: tanpa WA
  // (belum ada template, PK-13).
  const akhirSlot = tgl(grup.akhir_slot) ?? sekarang;
  const template = tr.template;
  if (template !== null) {
    await tx
      .insert(outbox)
      .values({
        grupId: a.grup_id,
        jenis: "WA",
        kunciIdempotensi: kunciWaPaket(template, m.paketId, pk.akun_id),
        payload: {
          template,
          versi: 1,
          peristiwa: "STATUS_KIRIM",
          kritis: waPaketKritis(template),
          akunId: pk.akun_id,
          ref: { jenis: "paket", id: m.paketId },
          parameter: { grupId: a.grup_id, dropPointId: dpTujuan },
        },
        kirimSetelah: sekarang,
        kedaluwarsaPesan: kedaluwarsaWaPaket(template, akhirSlot, sekarang),
      })
      .onConflictDoNothing({ target: outbox.kunciIdempotensi });
  }
  // G13: semua paket berstatus akhir (DITERIMA / TIDAK_DIAMBIL F-28) → grup SELESAI. Tanpa uang.
  let grupSelesai = false;
  if (tr.ke === "DITERIMA" || tr.ke === "TIDAK_DIAMBIL") {
    const st = await tx.execute<{ paket: string[]; peserta: string[] }>(sql`
        SELECT (SELECT coalesce(array_agg(status), '{}') FROM paket WHERE grup_id = ${a.grup_id}) AS paket,
               (SELECT coalesce(array_agg(status), '{}') FROM peserta_grup WHERE grup_id = ${a.grup_id})
                 AS peserta`);
    const s = st.rows[0];
    if (s && grupSelesaiKirim(s.paket, s.peserta)) {
      const u = await tx.execute(sql`
          UPDATE grup SET status = 'SELESAI', diubah_pada = ${sekarang}
           WHERE id = ${a.grup_id} AND status = 'DIPROSES'`);
      grupSelesai = (u.rowCount ?? 0) === 1;
      if (grupSelesai)
        await audit(tx, "GRUP_SELESAI", "grup", a.grup_id, {
          sumber: tr.ke === "DITERIMA" ? "PAKET_DITERIMA" : "PAKET_TIDAK_DIAMBIL",
        });
    }
  }
  await catatAdmin(
    tx,
    m.log,
    "paket",
    m.paketId,
    { status: tr.dari },
    {
      status: tr.ke,
      antarGagal: tr.antarGagal,
      statusPeserta: STATUS_PESERTA_PAKET[tr.ke],
      totp: sumberBukti === "TOTP" || tr.butuhTotp,
      buktiSerah: sumberBukti,
    },
  );
  await tutupTinjauanKodeAmbil(tx, m.paketId, tr.ke, m.log.adminId, sekarang);
  await tx.insert(logAudit).values({
    jenis: "PAKET_STATUS",
    aktor: "ADMIN",
    refJenis: "paket",
    refId: m.paketId,
    data: {
      grupId: a.grup_id,
      dari: tr.dari,
      ke: tr.ke,
      antarGagal: tr.antarGagal,
      adminId: m.log.adminId,
      grupSelesai,
      buktiSerah: sumberBukti,
    },
  });
  return { status: tr.ke, grupSelesai };
}

export function buatRepoAdminPengiriman(
  db: Db,
  opsi: OpsiRepoAdminPengiriman = {},
): RepoAdminPengiriman {
  const penyandi = opsi.kodeAmbil ?? null;
  return {
    kontakPaket: async (slotId, paketId, log, saringan) => {
      // Cakupan dari `paket.gudang_id` (tetap) sebelum transaksi tampil; tampil mengulang syarat slot.
      await pastikanPaketTerlihat(db, slotId, paketId, saringan);
      return tampilkanKontakPaket(db, slotId, paketId, log);
    },
    paketMilikSlot: async (slotId, paketId, saringan) => {
      if (!(await paketMilikSlot(db, slotId, paketId))) return false;
      if (saringan === undefined || saringan === null) return true;
      const r = await db.execute<{ gudang_id: string | null }>(
        sql`SELECT gudang_id FROM paket WHERE id = ${paketId}`,
      );
      return paketDalamCakupan(r.rows[0]?.gudang_id ?? null, saringan);
    },
    async gudangAda(gudangId) {
      const r = await db.execute(sql`SELECT 1 FROM gudang WHERE id = ${gudangId}`);
      return r.rows.length > 0;
    },
    async daftarSlot(f, halaman, perHalaman, saringan = null) {
      // Gudang yang terlihat: filter (sudah dipastikan dalam cakupan oleh rute) atau cakupan sesi.
      const g: SaringanGudangPengiriman = f.gudangId ? [f.gudangId] : saringan;
      const syarat: SQL[] = [
        sql`(EXISTS (SELECT 1 FROM grup g WHERE g.slot_kirim_id = s.id AND g.status IN ${STATUS_GRUP_PENGIRIMAN}
                       AND ${dalamGudang(sql`g.gudang_id`, g)})
             OR EXISTS (SELECT 1 FROM pesanan_individu pi
                          JOIN outbox o ON o.invoice_id = pi.invoice_id AND o.jenis = 'PICKING'
                         WHERE pi.slot_kirim_id = s.id AND ${dalamGudang(sql`pi.gudang_id`, g)}))`,
      ];
      if (f.zonaId) syarat.push(sql`s.zona_id = ${f.zonaId}`);
      if (f.dariTanggal) syarat.push(sql`s.tanggal >= ${f.dariTanggal}::date`);
      const where = sql.join(syarat, sql` AND `);
      const total = await db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM slot_kirim s WHERE ${where}`,
      );
      const r = await db.execute(sql`
        SELECT ${SLOT_SELECT} FROM slot_kirim s JOIN zona z ON z.id = s.zona_id
         WHERE ${where}
         ORDER BY s.tanggal DESC, s.mulai DESC, s.id
         LIMIT ${perHalaman} OFFSET ${(halaman - 1) * perHalaman}`);
      const per = await bacaPerGudang(
        db,
        r.rows.map((b) => String(b["id"])),
        g,
      );
      return {
        total: total.rows[0]?.n ?? 0,
        isi: r.rows.map((b) => slotDari(b, per.get(String(b["id"])) ?? [])),
      };
    },

    async gudangSlot(slotId, saringan = null) {
      const t = await bagianTerlihat(db, slotId, saringan);
      return t ? t.bagian.map((b) => b.gudang) : null;
    },

    async detailSlot(slotId, o = {}) {
      const t = await bagianTerlihat(db, slotId, o.saringan ?? null);
      if (!t) return null;
      const pilihan = o.gudangId ? t.bagian.filter((b) => b.gudang.id === o.gudangId) : t.bagian;
      // `gudangId` bukan gudang pemenuhan terlihat (di luar cakupan / tak ada / tanpa pekerjaan) → 404 identik.
      if (o.gudangId && pilihan.length === 0) return null;
      const slot = slotDari(t.dasar, t.bagian);
      const ids = pilihan.map((b) => b.gudang.id);
      const dipilih = pilihan.length === 1 ? (pilihan[0]?.gudang ?? null) : null;
      const pk = await db.execute<{
        grup_id: string | null;
        invoice_id: string | null;
        kode_link: string;
        status_grup: string;
        kunci: string;
        status: string;
        percobaan: number;
        galat_terakhir: string | null;
        terkirim_pada: Date | string | null;
        kirim_setelah: Date | string;
        jadwal_beda: boolean;
        kode_gudang: string;
      }>(sql`
        SELECT * FROM (
          SELECT g.id AS grup_id, NULL::uuid AS invoice_id, g.kode_link, g.status AS status_grup,
                 o.kunci_idempotensi AS kunci, o.status, o.percobaan, o.galat_terakhir, o.terkirim_pada,
                 o.kirim_setelah,
                 (o.payload->'slotKirim'->>'tanggal' IS DISTINCT FROM s.tanggal::text
                  OR o.payload->'slotKirim'->>'mulai' IS DISTINCT FROM to_char(s.mulai, 'HH24:MI'))
                   AS jadwal_beda, gd.kode_konfig AS kode_gudang
            FROM outbox o
            JOIN grup g ON g.id = o.grup_id
            JOIN slot_kirim s ON s.id = g.slot_kirim_id
            JOIN gudang gd ON gd.id = g.gudang_id
           WHERE o.jenis = 'PICKING' AND g.slot_kirim_id = ${slotId}
             AND ${dalamGudang(sql`g.gudang_id`, ids)}
          UNION ALL
          -- T-052c: pesanan individu (slot tidak bisa diganti setelah terbit → jadwal tidak pernah beda).
          SELECT NULL::uuid AS grup_id, i.id AS invoice_id, i.nomor AS kode_link, i.status AS status_grup,
                 o.kunci_idempotensi AS kunci, o.status, o.percobaan, o.galat_terakhir, o.terkirim_pada,
                 o.kirim_setelah, false AS jadwal_beda, gd.kode_konfig AS kode_gudang
            FROM outbox o
            JOIN invoice i ON i.id = o.invoice_id
            JOIN pesanan_individu pi ON pi.invoice_id = o.invoice_id
            JOIN gudang gd ON gd.id = pi.gudang_id
           WHERE o.jenis = 'PICKING' AND pi.slot_kirim_id = ${slotId}
             AND ${dalamGudang(sql`pi.gudang_id`, ids)}
        ) x
         ORDER BY (x.grup_id IS NULL), x.kode_link, x.kunci`);
      const paket = await db.execute<{
        id: string;
        kode: string;
        kode_gudang: string;
        kode_grup: string;
        grup_id: string | null;
        invoice_id: string | null;
        metode_bayar: string | null;
        status_invoice: string | null;
        sisa_bayar_rp: string | null;
        cara_kirim: string;
        drop_point: string | null;
        status: string;
        antar_gagal: boolean;
        berat_gram: string;
        berat_tidak_lengkap: boolean;
        jumlah_unit: number;
        versi: string;
        titik_diverifikasi_pada: Date | string | null;
        ka_ada: boolean;
        ka_dipakai: boolean | null;
        ka_terkunci: Date | string | null;
        ka_gagal_total: number | null;
      }>(sql`
        SELECT p.id, ${KODE_PAKET} AS kode, gd.kode_konfig AS kode_gudang,
               COALESCE(g.kode_link, i.nomor) AS kode_grup, p.grup_id,
               p.invoice_id, i.metode_bayar, i.status AS status_invoice, i.sisa_bayar_rp::text AS sisa_bayar_rp,
               p.cara_kirim, dp.nama AS drop_point, p.status,
               p.antar_gagal, p.berat_gram::text, p.berat_tidak_lengkap, p.jumlah_unit,
               ${VERSI(sql`p.diubah_pada`)} AS versi, p.titik_diverifikasi_pada,
               ka.paket_id IS NOT NULL AS ka_ada, ka.dipakai_pada IS NOT NULL AS ka_dipakai,
               CASE WHEN ka.terkunci_sampai > now() THEN ka.terkunci_sampai END AS ka_terkunci,
               ka.gagal_total AS ka_gagal_total
          FROM paket p
          JOIN gudang gd ON gd.id = p.gudang_id
          LEFT JOIN grup g ON g.id = p.grup_id
          LEFT JOIN invoice i ON i.id = p.invoice_id
          LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
          LEFT JOIN kode_ambil_paket ka ON ka.paket_id = p.id
         WHERE p.slot_kirim_id = ${slotId} AND ${dalamGudang(sql`p.gudang_id`, ids)}
         ORDER BY g.kode_link NULLS LAST, p.nomor, i.nomor`);
      return {
        slot,
        gudang: t.bagian.map((b) => b.gudang),
        gudangDipilih: dipilih,
        picking: pk.rows.map((b) => ({
          jenis: b.invoice_id ? ("INDIVIDU" as const) : ("GRUP" as const),
          grupId: b.grup_id,
          invoiceId: b.invoice_id,
          kodeGrup: b.kode_link,
          statusGrup: b.status_grup,
          kunci: b.kunci,
          status: b.status,
          percobaan: b.percobaan,
          galatTerakhir: b.galat_terakhir,
          terkirimPada: tgl(b.terkirim_pada),
          kirimSetelah: tgl(b.kirim_setelah) ?? new Date(0),
          jadwalBeda: b.jadwal_beda,
          kodeGudang: b.kode_gudang,
        })),
        daftarPicking: await bacaDaftarPicking(db, slotId, ids),
        paket: paket.rows.map((b) => ({
          id: b.id,
          kode: b.kode,
          kodeGudang: b.kode_gudang,
          jenis: b.invoice_id ? ("INDIVIDU" as const) : ("GRUP" as const),
          grupId: b.grup_id,
          invoiceId: b.invoice_id,
          kodeGrup: b.kode_grup,
          bayarTunaiRp: bayarTunai(b),
          caraKirim: b.cara_kirim,
          dropPoint: b.drop_point,
          status: b.status,
          antarGagal: b.antar_gagal,
          beratGram: angka(b.berat_gram),
          beratTidakLengkap: b.berat_tidak_lengkap,
          jumlahUnit: b.jumlah_unit,
          versi: b.versi,
          titikDiverifikasiPada: tgl(b.titik_diverifikasi_pada)?.toISOString() ?? null,
          statusBerikut: statusBerikutPaket(b.cara_kirim, b.status),
          kodeAmbil: b.ka_ada
            ? {
                dipakai: b.ka_dipakai === true,
                terkunciSampai: tgl(b.ka_terkunci)?.toISOString() ?? null,
                diblokir: kodeAmbilDiblokir(b.ka_gagal_total ?? 0),
              }
            : null,
        })),
        // Daftar antar per (slot, gudang): hanya bila tepat satu gudang dipilih/terlihat.
        daftarAntar: dipilih ? await bacaDaftarAntar(db, slotId, dipilih.id) : null,
      };
    },

    async unduhPicking(slotId, gudangId, log) {
      return db.transaction(async (tx) => {
        if (!(await bacaSlotDasar(tx, slotId))) {
          throw new GalatRepoAdmin("TIDAK_ADA", "Slot tidak ditemukan.");
        }
        const daftar = await bacaDaftarPicking(tx, slotId, gudangId === null ? [] : [gudangId]);
        await catatAdmin(tx, log, "daftar_picking", slotId, null, {
          gudangId,
          sku: daftar.length,
          baris: daftar.reduce((n, d) => n + d.rincian.length, 0),
        });
        return daftar;
      });
    },

    async unduhDaftarAntar(slotId, gudangId, o, log) {
      return db.transaction(async (tx) => {
        if (!(await bacaSlotDasar(tx, slotId))) {
          throw new GalatRepoAdmin("TIDAK_ADA", "Slot tidak ditemukan.");
        }
        const v = await tx.execute<{ id: string; versi: number }>(sql`
          SELECT id, versi FROM daftar_antar
           WHERE slot_kirim_id = ${slotId} AND ${dalamGudang(sql`gudang_id`, gudangId === null ? [] : [gudangId])}
           ORDER BY versi DESC LIMIT 1`);
        const d = v.rows[0];
        if (!d) throw new GalatRepoAdmin("TIDAK_ADA", "Daftar antar slot ini belum dibuat.");
        // Kolom kontak hanya DIBACA bila kontak=true (bukan dibaca lalu dibuang).
        const kontak = o.kontak
          ? sql`a.nama_panggilan, a.nomor_hp_e164, COALESCE(pg.alamat_snapshot, pi.alamat_snapshot) AS alamat_snapshot`
          : sql`NULL::text AS nama_panggilan, NULL::text AS nomor_hp_e164, NULL::jsonb AS alamat_snapshot`;
        const r = await tx.execute<{
          unit_ke: number | null;
          armada_kode: string | null;
          urutan: number;
          kode: string;
          cara_kirim: string;
          antar_gagal: boolean;
          metode_bayar: string | null;
          status_invoice: string | null;
          sisa_bayar_rp: string | null;
          drop_point: string | null;
          status: string;
          berat_gram: string;
          jumlah_unit: number;
          titik_diverifikasi: boolean;
          nama_panggilan: string | null;
          nomor_hp_e164: string | null;
          alamat_snapshot: unknown;
        }>(sql`
          SELECT st.unit_ke, st.armada_kode, st.urutan, ${KODE_PAKET} AS kode, p.cara_kirim, p.antar_gagal,
                 i.metode_bayar, i.status AS status_invoice, i.sisa_bayar_rp::text AS sisa_bayar_rp,
                 dp.nama AS drop_point, p.status, p.berat_gram::text, p.jumlah_unit,
                 p.titik_diverifikasi_pada IS NOT NULL AS titik_diverifikasi, ${kontak}
            FROM daftar_antar_stop st
            JOIN paket p ON p.id = st.paket_id
            LEFT JOIN grup g ON g.id = p.grup_id
            LEFT JOIN peserta_grup pg ON pg.id = p.peserta_id
            -- T-052c: paket individu → tujuan & penerima dari pesanan_individu (salinan alamat F-25).
            LEFT JOIN invoice i ON i.id = p.invoice_id
            LEFT JOIN pesanan_individu pi ON pi.invoice_id = p.invoice_id
            JOIN akun a ON a.id = COALESCE(pg.akun_id, pi.akun_id)
            LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
           WHERE st.daftar_antar_id = ${d.id}
           ORDER BY st.unit_ke NULLS LAST, st.urutan`);
        const baris: BarisUnduhAntar[] = r.rows.map((b) => {
          // Antar rumah (belum gagal) butuh kontak & alamat lengkap untuk kurir; serah di drop point cukup
          // nama samaran (ongkir-slot §8, "tanpa PII berlebih").
          const keRumah = b.cara_kirim === "ANTAR_RUMAH" && !b.antar_gagal;
          const alamat = keRumah ? b.alamat_snapshot : null;
          return {
            unitKe: b.unit_ke,
            armadaKode: b.armada_kode,
            urutan: b.urutan,
            kodePaket: b.kode,
            caraKirim: b.cara_kirim,
            dropPoint: b.drop_point,
            status: b.status,
            beratGram: angka(b.berat_gram),
            jumlahUnit: b.jumlah_unit,
            bayarTunaiRp: bayarTunai(b),
            verifikasiTitik: keRumah ? (b.titik_diverifikasi ? "SUDAH" : "PERLU") : null,
            penerima: !o.kontak
              ? null
              : keRumah
                ? (b.nama_panggilan ?? null)
                : namaSamaran(b.nama_panggilan),
            hp: o.kontak && keRumah ? b.nomor_hp_e164 : null,
            alamat: teks(alamat, "alamatTeks"),
            patokan: teks(alamat, "patokan"),
            catatanKurir: teks(alamat, "catatanKurir"),
          };
        });
        // Setiap unduhan tercatat (O-12): siapa, kapan, versi, dengan/tanpa kontak, jumlah baris.
        const catatan = {
          versi: d.versi,
          gudangId,
          kontak: o.kontak,
          format: o.format,
          baris: baris.length,
        };
        await catatAdmin(tx, log, "daftar_antar", slotId, null, catatan);
        await tx.insert(logAudit).values({
          jenis: "DAFTAR_ANTAR_DIUNDUH",
          aktor: "ADMIN",
          refJenis: "slot",
          refId: slotId,
          data: { ...catatan, adminId: log.adminId },
        });
        return { versi: d.versi, baris };
      });
    },

    async ubahVerifikasiTitik(m) {
      const sekarang = m.sekarang ?? new Date();
      return db.transaction(async (tx) => {
        // T-080a: IDOR + cakupan dari kolom tetap SEBELUM kunci paket.
        await pastikanPaketTerlihat(tx, m.slotId, m.paketId, m.saringanGudang);
        const a = await tx.execute<{
          slot_kirim_id: string;
          cara_kirim: string;
          status: string;
          titik_diverifikasi_pada: Date | string | null;
          versi: string;
        }>(sql`
          SELECT p.slot_kirim_id, p.cara_kirim, p.status, p.titik_diverifikasi_pada,
                 ${VERSI(sql`p.diubah_pada`)} AS versi
            FROM paket p WHERE p.id = ${m.paketId} FOR UPDATE OF p`);
        const pk = a.rows[0];
        // IDOR: paket wajib milik slot di URL (sama dengan ubahStatusPaket).
        if (pk?.slot_kirim_id !== m.slotId)
          throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
        if (pk.cara_kirim !== "ANTAR_RUMAH") {
          throw new GalatRepoAdmin("DITOLAK", "Verifikasi titik hanya untuk paket antar ke rumah.");
        }
        // Hanya selama paket belum sampai (dikemas / sedang diantar); sesudahnya tanda dibekukan.
        if (pk.status !== "DIKEMAS" && pk.status !== "DIKIRIM") {
          throw new GalatRepoAdmin(
            "DITOLAK",
            "Verifikasi titik hanya untuk paket yang masih dikemas atau sedang diantar.",
          );
        }
        const lama = tgl(pk.titik_diverifikasi_pada);
        if ((lama !== null) === m.terverifikasi) {
          return { versi: pk.versi, titikDiverifikasiPada: lama?.toISOString() ?? null };
        }
        if (pk.versi !== m.versiSebelum) {
          throw new GalatRepoAdmin("KONFLIK", "Paket sudah berubah. Muat ulang lalu coba lagi.");
        }
        const baru = m.terverifikasi ? sekarang : null;
        const u = await tx.execute<{ versi: string }>(sql`
          UPDATE paket
             SET titik_diverifikasi_pada = ${baru},
                 titik_diverifikasi_oleh = ${m.terverifikasi ? m.log.adminId : null}
           WHERE id = ${m.paketId}
          RETURNING ${VERSI(sql`diubah_pada`)} AS versi`);
        await catatAdmin(
          tx,
          m.log,
          "paket",
          m.paketId,
          { titikDiverifikasi: lama !== null },
          { titikDiverifikasi: m.terverifikasi },
        );
        await tx.execute(sql`
          INSERT INTO log_audit (jenis, aktor, ref_jenis, ref_id, data)
          VALUES ('PAKET_VERIFIKASI_TITIK', 'ADMIN', 'paket', ${m.paketId},
                  ${JSON.stringify({ terverifikasi: m.terverifikasi, adminId: m.log.adminId })}::jsonb)`);
        return {
          versi: u.rows[0]?.versi ?? pk.versi,
          titikDiverifikasiPada: baru?.toISOString() ?? null,
        };
      });
    },

    async ubahStatusPaket(m) {
      const sekarang = m.sekarang ?? new Date();
      return db.transaction((tx) => ubahStatusPaketTx(tx, m, sekarang, { kodeAmbil: false }));
    },

    async serahDenganKode(m) {
      const sekarang = m.sekarang ?? new Date();
      if (!penyandi) throw new GalatRepoAdmin("DITOLAK", "Kode ambil belum aktif di server ini.");
      return db.transaction(async (tx): Promise<HasilSerahKode> => {
        // IDOR + cakupan (T-080a): paket wajib milik slot di URL dan gudangnya dalam cakupan, sebelum kunci.
        await pastikanPaketTerlihat(tx, m.slotId, m.paketId, m.saringanGudang);
        // Baris kode dikunci lebih dulu: percobaan bersamaan pada paket yang sama antre (hitungan tepat, kode
        // cocok hanya dipakai sekali). Urutan sesudahnya sama dengan ubahStatusPaket (grup → paket).
        const k = await tx.execute<{
          kode_sandi: Buffer;
          kode_hmac: Buffer;
          versi_kunci: number;
          percobaan_gagal: number;
          gagal_total: number;
          terkunci_sampai: Date | string | null;
          dipakai_pada: Date | string | null;
        }>(sql`
          SELECT kode_sandi, kode_hmac, versi_kunci, percobaan_gagal, gagal_total, terkunci_sampai,
                 dipakai_pada
            FROM kode_ambil_paket WHERE paket_id = ${m.paketId} FOR UPDATE`);
        const kd = k.rows[0];
        if (kd?.dipakai_pada !== null && kd?.dipakai_pada !== undefined) {
          throw new GalatRepoAdmin(
            "DITOLAK",
            "Kode ambil paket ini sudah dipakai (paket sudah diserahkan).",
          );
        }
        // Keadaan paket dibaca ULANG setelah kunci kode, dan semua syarat non-kode (status, versi, grup/pesanan)
        // diperiksa SEBELUM kode dicocokkan: layar basi tidak memakan jatah percobaan (diperiksa lagi di bawah
        // kunci grup/paket oleh ubahStatusPaketTx).
        const b = await tx.execute<{
          status: string;
          drop_point_id: string | null;
          versi: string;
          status_grup: string | null;
          invoice_id: string | null;
          metode_bayar: string | null;
          status_invoice: string | null;
        }>(sql`
          SELECT p.status, p.drop_point_id, ${VERSI(sql`p.diubah_pada`)} AS versi, g.status AS status_grup,
                 p.invoice_id, i.metode_bayar, i.status AS status_invoice
            FROM paket p
            LEFT JOIN grup g ON g.id = p.grup_id
            LEFT JOIN invoice i ON i.id = p.invoice_id
           WHERE p.id = ${m.paketId}`);
        const pb = b.rows[0];
        if (!pb) throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
        if (!paketDiambilDiDropPoint({ status: pb.status, dropPointId: pb.drop_point_id })) {
          throw new GalatRepoAdmin("DITOLAK", "Paket tidak sedang menunggu diambil di drop point.");
        }
        if (pb.versi !== m.versiSebelum) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Status paket sudah berubah. Muat ulang lalu coba lagi.",
          );
        }
        if (
          pb.invoice_id === null
            ? pb.status_grup !== "DIPROSES"
            : !paketIndividuBolehDiubah({
                metodeBayar: pb.metode_bayar ?? "",
                statusInvoice: pb.status_invoice ?? "",
              })
        ) {
          throw new GalatRepoAdmin(
            "DITOLAK",
            pb.invoice_id === null
              ? "Grup paket ini tidak sedang diproses kirim."
              : "Pesanan paket ini sudah dibatalkan.",
          );
        }
        if (!kd) {
          throw new GalatRepoAdmin(
            "DITOLAK",
            "Pembeli belum membuka kode ambil. Minta pembeli membuka halaman pesanan di aplikasi, atau serahkan tanpa kode (kode authenticator + alasan).",
          );
        }
        const logPercobaan = (hasil: string, tambahan: Record<string, unknown> = {}) =>
          catatAdmin(tx, m.log, "paket", m.paketId, null, { serahKode: hasil, ...tambahan });
        if (kodeAmbilDiblokir(kd.gagal_total)) {
          await logPercobaan("DIBLOKIR");
          return { hasil: "DIBLOKIR" };
        }
        // Rotasi kunci: kode dibuat dengan kunci lain → bukan salah pembeli. Tidak dihitung, tanpa tinjauan.
        let kunciCocok = kd.versi_kunci === penyandi.versiKunci;
        if (kunciCocok) {
          try {
            penyandi.buka(m.paketId, kd.kode_sandi);
          } catch {
            kunciCocok = false;
          }
        }
        if (!kunciCocok) {
          throw new GalatRepoAdmin("DITOLAK", PESAN_KODE_KUNCI_LAMA);
        }
        const keadaan = {
          percobaanGagal: kd.percobaan_gagal,
          terkunciSampai: tgl(kd.terkunci_sampai),
        };
        if (kodeAmbilTerkunci(keadaan, sekarang) && keadaan.terkunciSampai) {
          await logPercobaan("TERKUNCI");
          return { hasil: "TERKUNCI", terkunciSampai: keadaan.terkunciSampai };
        }
        if (!penyandi.cocok(m.paketId, m.kode, kd.kode_hmac)) {
          const h = catatPercobaanSalah(keadaan, sekarang);
          const gagalTotal = kd.gagal_total + 1;
          const diblokir = kodeAmbilDiblokir(gagalTotal);
          await tx.execute(sql`
            UPDATE kode_ambil_paket
               SET percobaan_gagal = ${h.percobaanGagal}, gagal_total = ${gagalTotal},
                   terkunci_sampai = ${h.terkunciSampai ?? keadaan.terkunciSampai}
             WHERE paket_id = ${m.paketId}`);
          await logPercobaan("SALAH", { sisaPercobaan: h.sisaPercobaan, diblokir });
          if (diblokir || (h.baruTerkunci && h.terkunciSampai)) {
            const data = { slotId: m.slotId, gagalTotal, diblokir };
            await tx.execute(sql`
              INSERT INTO antrean_tinjauan (jenis, entitas_jenis, entitas_id, data)
              VALUES ('KODE_AMBIL_TERKUNCI', 'paket', ${m.paketId}, ${JSON.stringify(data)}::jsonb)
              ON CONFLICT (jenis, entitas_jenis, entitas_id) WHERE status = 'TERBUKA'
              DO UPDATE SET data = EXCLUDED.data, diubah_pada = now()`);
            await tx.insert(logAudit).values({
              jenis: diblokir ? "KODE_AMBIL_DIBLOKIR" : "KODE_AMBIL_TERKUNCI",
              aktor: "ADMIN",
              refJenis: "paket",
              refId: m.paketId,
              data: {
                ...data,
                adminId: m.log.adminId,
                terkunciSampai: h.terkunciSampai?.toISOString() ?? null,
              },
            });
            if (diblokir) return { hasil: "DIBLOKIR" };
            if (h.terkunciSampai) return { hasil: "TERKUNCI", terkunciSampai: h.terkunciSampai };
          }
          return { hasil: "SALAH", sisaPercobaan: h.sisaPercobaan };
        }
        await tx.execute(sql`
          UPDATE kode_ambil_paket
             SET dipakai_pada = ${sekarang}, dipakai_admin_id = ${m.log.adminId}, percobaan_gagal = 0,
                 terkunci_sampai = NULL
           WHERE paket_id = ${m.paketId} AND dipakai_pada IS NULL`);
        const r = await ubahStatusPaketTx(
          tx,
          {
            slotId: m.slotId,
            paketId: m.paketId,
            saringanGudang: m.saringanGudang ?? null,
            ke: "DITERIMA",
            versiSebelum: m.versiSebelum,
            log: m.log,
          },
          sekarang,
          { kodeAmbil: true },
        );
        return { hasil: "DITERIMA", status: r.status, grupSelesai: r.grupSelesai };
      });
    },
  };
}
