// T-052c: jalur tunggal "pesanan individu siap diproses" → outbox PICKING `picking:{invoice_id}:v1`.
// Spesifikasi: docs/flow/pembayaran.md §10.2.5 & §12.4 (CodDiterbitkan → picking; Xendit setelah LUNAS),
// docs/spec/T-040-picking-daftar-antar.md (picking & paket pasca cut-off).
//
// Dua sumber, satu fungsi (`siapkanPickingIndividuDalamTx`):
//   1. Konsumen outbox `COD_DITERBITKAN` (kunci `cod-terbit:{invoice_id}`, ditulis transaksi terbit T-051).
//   2. Sapuan invoice INDIVIDU XENDIT LUNAS yang belum punya outbox picking (LUNAS lewat webhook T-030 atau
//      saldo menutup penuh I2). Sapuan dipilih daripada menyisipkan event di setiap jalur LUNAS: tidak ada jalur
//      yang bisa terlewat dan transaksi webhook tidak berubah. Idempoten lewat kunci outbox deterministik.
// Pembersihan: picking individu MENUNGGU yang invoicenya sudah batal → KEDALUWARSA (tidak dikirim ke Gudang).
//
// URUTAN KUNCI (pembayaran.md §3.5, pesanan individu: invoice → …): satu transaksi per invoice:
//   invoice FOR SHARE → baris outbox (UPDATE bersyarat / INSERT ON CONFLICT DO NOTHING).
// Tidak mengunci slot/stok (slot dibaca tanpa kunci: tanggal/jam/cut-off tidak diubah setelah ada pesanan).
// Payload outbox & audit tanpa PII dan tanpa nominal.
import {
  keputusanSiapIndividu,
  kirimSetelahPickingIndividu,
  susunPickingIndividu,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { antreanTinjauan, logAudit, outbox } from "../skema/index.js";
import type { Tx } from "./ledger-saldo.js";

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const waktu = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));

export type HasilSiapIndividu =
  | { readonly hasil: "DIANTREKAN"; readonly kunci: string }
  | { readonly hasil: "SUDAH_ADA"; readonly kunci: string }
  | { readonly hasil: "TUNGGU" }
  | { readonly hasil: "DILEWATI"; readonly alasan: string };

/**
 * Masukkan pesanan individu ke outbox picking bila sudah boleh diproses. Invoice dikunci FOR SHARE (status
 * tidak berubah sampai commit: pembatalan COD / kedaluwarsa menunggu). Idempoten: `picking:{invoice}:v1` unik.
 */
export async function siapkanPickingIndividuDalamTx(
  tx: Tx,
  invoiceId: string,
  sekarang: Date,
): Promise<HasilSiapIndividu> {
  const inv = await tx.execute<{
    jenis_pesanan: string;
    metode_bayar: string;
    status: string;
    gudang_id: string | null;
    slot_kirim_id: string | null;
    cara_kirim: "ANTAR_RUMAH" | "DROP_POINT" | null;
    drop_point_id: string | null;
  }>(sql`
    SELECT i.jenis_pesanan, i.metode_bayar, i.status, p.gudang_id, p.slot_kirim_id, p.cara_kirim, p.drop_point_id
      FROM invoice i LEFT JOIN pesanan_individu p ON p.invoice_id = i.id
     WHERE i.id = ${invoiceId}
     FOR SHARE OF i`);
  const i = inv.rows[0];
  if (!i) return { hasil: "DILEWATI", alasan: "INVOICE_TIDAK_ADA" };
  const k = keputusanSiapIndividu({
    jenisPesanan: i.jenis_pesanan,
    metodeBayar: i.metode_bayar,
    statusInvoice: i.status,
  });
  if (k === "TUNGGU") return { hasil: "TUNGGU" };
  if (k === "LEWATI") return { hasil: "DILEWATI", alasan: `STATUS_${i.status}` };
  if (!i.gudang_id || !i.slot_kirim_id || !i.cara_kirim) {
    return { hasil: "DILEWATI", alasan: "PESANAN_INDIVIDU_TIDAK_ADA" };
  }
  const s = await tx.execute<{
    tanggal: string;
    mulai: string;
    selesai: string;
    cut_off_pada: Date | string;
  }>(sql`
    SELECT tanggal::text AS tanggal, to_char(mulai, 'HH24:MI') AS mulai, to_char(selesai, 'HH24:MI') AS selesai,
           cut_off_pada
      FROM slot_kirim WHERE id = ${i.slot_kirim_id}`);
  const slot = s.rows[0];
  if (!slot) return { hasil: "DILEWATI", alasan: "SLOT_TIDAK_ADA" };
  const b = await tx.execute<{ sku_id: string; qty: string }>(sql`
    SELECT sj.sku_id, SUM(b.qty::bigint * sj.isi_satuan_dasar)::text AS qty
      FROM baris_invoice b JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
     WHERE b.invoice_id = ${invoiceId} AND b.jenis = 'BARANG' AND NOT b.dibatalkan
     GROUP BY sj.sku_id
     ORDER BY sj.sku_id`);
  const payload = susunPickingIndividu({
    invoiceId,
    gudangId: i.gudang_id,
    slot: { tanggal: slot.tanggal, mulai: slot.mulai, selesai: slot.selesai },
    caraKirim: i.cara_kirim,
    dropPointId: i.drop_point_id,
    baris: b.rows.map((r) => ({ skuId: r.sku_id, qtySatuanDasar: Number(r.qty) })),
  });
  if (!payload) return { hasil: "DILEWATI", alasan: "TANPA_BARANG" };
  const masuk = await tx
    .insert(outbox)
    .values({
      invoiceId,
      jenis: "PICKING",
      kunciIdempotensi: payload.kunciIdempotensi,
      payload,
      kirimSetelah: kirimSetelahPickingIndividu(waktu(slot.cut_off_pada), sekarang),
    })
    .onConflictDoNothing({ target: outbox.kunciIdempotensi })
    .returning({ id: outbox.id });
  if (masuk.length === 0) return { hasil: "SUDAH_ADA", kunci: payload.kunciIdempotensi };
  await tx.insert(logAudit).values({
    jenis: "PESANAN_INDIVIDU_SIAP",
    aktor: "SISTEM",
    refJenis: "invoice",
    refId: invoiceId,
    data: {
      metode: i.metode_bayar,
      slotId: i.slot_kirim_id,
      caraKirim: i.cara_kirim,
      sku: payload.baris.length,
    },
  });
  return { hasil: "DIANTREKAN", kunci: payload.kunciIdempotensi };
}

export interface HasilPutaranSiap {
  readonly diantrekan: number;
  readonly sudahAda: number;
  readonly dilewati: number;
  readonly gagal: number;
}

export interface RepoPesananIndividuSiap {
  /** Konsumen outbox `COD_DITERBITKAN` (MENUNGGU & jatuh tempo). */
  prosesCodDiterbitkan(batas: number, sekarang: Date): Promise<HasilPutaranSiap>;
  /** Invoice INDIVIDU XENDIT LUNAS tanpa outbox picking. */
  sapuLunasXendit(batas: number, sekarang: Date): Promise<HasilPutaranSiap>;
  /** Picking individu MENUNGGU yang invoicenya tidak lagi boleh diproses → KEDALUWARSA. */
  hentikanPickingBatal(batas: number, sekarang: Date): Promise<number>;
}

const kosong = (): { diantrekan: number; sudahAda: number; dilewati: number; gagal: number } => ({
  diantrekan: 0,
  sudahAda: 0,
  dilewati: 0,
  gagal: 0,
});

function hitung(h: ReturnType<typeof kosong>, r: HasilSiapIndividu) {
  if (r.hasil === "DIANTREKAN") h.diantrekan++;
  else if (r.hasil === "SUDAH_ADA") h.sudahAda++;
  else if (r.hasil === "DILEWATI") h.dilewati++;
}

export function buatRepoPesananIndividuSiap(db: Db): RepoPesananIndividuSiap {
  return {
    async prosesCodDiterbitkan(batas, sekarang) {
      const calon = await db.execute<{ id: string; invoice_id: string | null }>(sql`
        SELECT id, payload->>'invoiceId' AS invoice_id FROM outbox
         WHERE jenis = 'COD_DITERBITKAN' AND status = 'MENUNGGU' AND kirim_setelah <= ${sekarang}
         ORDER BY kirim_setelah, id
         LIMIT ${batas}`);
      const h = kosong();
      for (const c of calon.rows) {
        const invoiceId = c.invoice_id;
        if (invoiceId === null || !POLA_UUID.test(invoiceId)) {
          // Payload rusak: tidak diulang, admin meninjau (tanpa menebak invoice).
          await db.transaction(async (tx) => {
            const u = await tx.execute(sql`
              UPDATE outbox SET status = 'GAGAL', galat_terakhir = 'DATA_TIDAK_VALID',
                     percobaan = LEAST(percobaan + 1, 32767)
               WHERE id = ${c.id} AND status = 'MENUNGGU'`);
            if ((u.rowCount ?? 0) === 0) return;
            await tx
              .insert(antreanTinjauan)
              .values({
                jenis: "PICKING_GAGAL",
                entitasJenis: "outbox",
                entitasId: c.id,
                data: { outboxId: c.id, galat: "DATA_TIDAK_VALID", sumber: "COD_DITERBITKAN" },
              })
              .onConflictDoNothing();
          });
          h.gagal++;
          continue;
        }
        try {
          const r = await db.transaction(async (tx) => {
            // Invoice dikunci lebih dulu (di dalam fungsi), baru baris event ditandai: urutan invoice → anak.
            const hasil = await siapkanPickingIndividuDalamTx(tx, invoiceId, sekarang);
            if (hasil.hasil === "TUNGGU") return hasil;
            const ke = hasil.hasil === "DILEWATI" ? "KEDALUWARSA" : "TERKIRIM";
            const u = await tx.execute(sql`
              UPDATE outbox SET status = ${ke}, terkirim_pada = ${ke === "TERKIRIM" ? sekarang : null},
                     galat_terakhir = ${hasil.hasil === "DILEWATI" ? hasil.alasan.slice(0, 40) : null},
                     percobaan = LEAST(percobaan + 1, 32767)
               WHERE id = ${c.id} AND status = 'MENUNGGU'`);
            // Konsumen lain sudah menandai event ini: picking (bila ada) sudah ditulis olehnya / kunci unik.
            if ((u.rowCount ?? 0) === 0) return { hasil: "SUDAH_ADA", kunci: "" } as const;
            return hasil;
          });
          hitung(h, r);
        } catch {
          // Galat DB sesaat: event tetap MENUNGGU, putaran berikutnya mencoba lagi.
          h.gagal++;
        }
      }
      return h;
    },

    async sapuLunasXendit(batas, sekarang) {
      const calon = await db.execute<{ id: string }>(sql`
        SELECT i.id FROM invoice i
         WHERE i.jenis_pesanan = 'INDIVIDU' AND i.metode_bayar = 'XENDIT' AND i.status = 'LUNAS'
           AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.invoice_id = i.id AND o.jenis = 'PICKING')
           AND NOT EXISTS (SELECT 1 FROM paket p WHERE p.invoice_id = i.id)
         ORDER BY i.lunas_pada, i.id
         LIMIT ${batas}`);
      const h = kosong();
      for (const c of calon.rows) {
        try {
          hitung(
            h,
            await db.transaction((tx) => siapkanPickingIndividuDalamTx(tx, c.id, sekarang)),
          );
        } catch {
          h.gagal++;
        }
      }
      return h;
    },

    async hentikanPickingBatal(batas, sekarang) {
      let n = 0;
      const calon = await db.execute<{ id: string; invoice_id: string }>(sql`
        SELECT o.id, o.invoice_id FROM outbox o JOIN invoice i ON i.id = o.invoice_id
         WHERE o.jenis = 'PICKING' AND o.status = 'MENUNGGU'
           AND NOT ((i.metode_bayar = 'COD' AND i.status IN ('DITERBITKAN', 'LUNAS'))
                    OR (i.metode_bayar = 'XENDIT' AND i.status = 'LUNAS'))
         ORDER BY o.id
         LIMIT ${batas}`);
      for (const c of calon.rows) {
        await db.transaction(async (tx) => {
          // Invoice FOR SHARE dulu, baca ulang status di dalam kunci (urutan invoice → outbox).
          const r = await tx.execute<{ metode_bayar: string; status: string }>(sql`
            SELECT metode_bayar, status FROM invoice WHERE id = ${c.invoice_id} FOR SHARE`);
          const i = r.rows[0];
          if (
            !i ||
            keputusanSiapIndividu({
              jenisPesanan: "INDIVIDU",
              metodeBayar: i.metode_bayar,
              statusInvoice: i.status,
            }) === "SIAP"
          ) {
            return;
          }
          // Entri yang sedang diklaim worker picking (lease berjalan: percobaan > 0 dan kirim_setelah di depan)
          // tidak disentuh; penandaan TERKIRIM-nya tidak membuat paket karena invoice sudah tidak SIAP.
          const u = await tx.execute(sql`
            UPDATE outbox SET status = 'KEDALUWARSA', galat_terakhir = ${`STATUS_${i.status}`.slice(0, 40)}
             WHERE id = ${c.id} AND status = 'MENUNGGU'
               AND (percobaan = 0 OR kirim_setelah <= ${sekarang})`);
          if ((u.rowCount ?? 0) === 0) return;
          await tx.insert(logAudit).values({
            jenis: "PICKING_INDIVIDU_DIHENTIKAN",
            aktor: "SISTEM",
            refJenis: "invoice",
            refId: c.invoice_id,
            data: { statusInvoice: i.status, pada: sekarang.toISOString() },
          });
          n++;
        });
      }
      return n;
    },
  };
}
