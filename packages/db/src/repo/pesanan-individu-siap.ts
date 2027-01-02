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
  kunciPickingIndividu,
  MAKS_GALAT_SIAP_INDIVIDU,
  perluTinjauanSiapIndividu,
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
    dibatalkan: boolean | null;
  }>(sql`
    SELECT i.jenis_pesanan, i.metode_bayar, i.status, p.gudang_id, p.slot_kirim_id, p.cara_kirim, p.drop_point_id,
           (p.dibatalkan_pada IS NOT NULL) AS dibatalkan
      FROM invoice i LEFT JOIN pesanan_individu p ON p.invoice_id = i.id
     WHERE i.id = ${invoiceId}
     FOR SHARE OF i`);
  const i = inv.rows[0];
  if (!i) return { hasil: "DILEWATI", alasan: "INVOICE_TIDAK_ADA" };
  const k = keputusanSiapIndividu({
    jenisPesanan: i.jenis_pesanan,
    metodeBayar: i.metode_bayar,
    statusInvoice: i.status,
    dibatalkan: i.dibatalkan === true,
  });
  if (k === "TUNGGU") return { hasil: "TUNGGU" };
  if (k === "LEWATI") {
    return {
      hasil: "DILEWATI",
      alasan: i.dibatalkan === true ? "STATUS_DIBATALKAN_SLOT" : `STATUS_${i.status}`,
    };
  }
  if (!i.gudang_id || !i.slot_kirim_id || !i.cara_kirim) {
    return { hasil: "DILEWATI", alasan: "PESANAN_INDIVIDU_TIDAK_ADA" };
  }
  const s = await tx.execute<{
    tanggal: string;
    mulai: string;
    selesai: string;
    cut_off_pada: Date | string;
    akhir: Date | string;
  }>(sql`
    SELECT tanggal::text AS tanggal, to_char(mulai, 'HH24:MI') AS mulai, to_char(selesai, 'HH24:MI') AS selesai,
           cut_off_pada, ((tanggal + selesai) AT TIME ZONE 'Asia/Jakarta') AS akhir
      FROM slot_kirim WHERE id = ${i.slot_kirim_id}`);
  const slot = s.rows[0];
  if (!slot) return { hasil: "DILEWATI", alasan: "SLOT_TIDAK_ADA" };
  const kunci = kunciPickingIndividu(invoiceId);
  const ada = await tx.execute(sql`SELECT 1 FROM outbox WHERE kunci_idempotensi = ${kunci}`);
  if (ada.rows.length > 0) return { hasil: "SUDAH_ADA", kunci };
  // Backfill / tertinggal: slot antar sudah berakhir → jangan picking sekarang (barang tidak akan sampai di
  // slotnya); admin meninjau (antrean PICKING_GAGAL) dan menghubungi pembeli.
  if (waktu(slot.akhir).getTime() <= sekarang.getTime()) {
    return { hasil: "DILEWATI", alasan: "SLOT_SUDAH_LEWAT" };
  }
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
  if (masuk.length === 0) return { hasil: "SUDAH_ADA", kunci };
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
  /** Invoice yang baru masuk antrean tinjauan (data rusak / slot lewat / galat berulang) → alert. */
  readonly tinjauanBaru: readonly { readonly invoiceId: string; readonly alasan: string }[];
}

export interface RepoPesananIndividuSiap {
  /** Konsumen outbox `COD_DITERBITKAN` (MENUNGGU & jatuh tempo). */
  prosesCodDiterbitkan(batas: number, sekarang: Date): Promise<HasilPutaranSiap>;
  /** Invoice INDIVIDU XENDIT LUNAS (dalam jendela sapuan) tanpa outbox picking & tanpa tinjauan. */
  sapuLunasXendit(batas: number, sekarang: Date): Promise<HasilPutaranSiap>;
  /** Picking individu MENUNGGU (termasuk yang menunggu retry) yang invoicenya tidak lagi siap → KEDALUWARSA. */
  hentikanPickingBatal(batas: number, sekarang: Date): Promise<number>;
}

/**
 * Jendela sapuan Xendit LUNAS (TEKNIS, bukan angka bisnis): membatasi pindaian agar tidak tumbuh terus.
 * Pesanan individu hanya bisa memilih slot DIBUKA yang cut-off-nya di depan, jadi invoice yang lunas jauh lebih
 * lama dari ini pasti sudah lewat slotnya dan, tanpa picking, sudah masuk tinjauan (SLOT_SUDAH_LEWAT) di putaran
 * sebelumnya. Jendela dibuat lebar agar worker yang mati beberapa hari tetap tersapu.
 */
export const JENDELA_SAPUAN_LUNAS_HARI = 30;

interface Hitung {
  diantrekan: number;
  sudahAda: number;
  dilewati: number;
  gagal: number;
  tinjauanBaru: { invoiceId: string; alasan: string }[];
}
const kosong = (): Hitung => ({
  diantrekan: 0,
  sudahAda: 0,
  dilewati: 0,
  gagal: 0,
  tinjauanBaru: [],
});

function hitung(h: Hitung, r: HasilSiapIndividu) {
  if (r.hasil === "DIANTREKAN") h.diantrekan++;
  else if (r.hasil === "SUDAH_ADA") h.sudahAda++;
  else if (r.hasil === "DILEWATI") h.dilewati++;
}

/** Label sumber tinjauan/log sapuan: Xendit LUNAS atau tagihan tempo terbit (T-087). */
const sumberSapuan = (metode: string) => (metode === "TEMPO" ? "TEMPO_TERBIT" : "XENDIT_LUNAS");

const alasanAman = (a: string) => (/^[A-Z_]{1,40}$/.test(a) ? a : "GALAT_LAIN");

/** Tinjauan admin per invoice (PICKING_GAGAL; UK tinjauan terbuka). true = baris baru. */
async function tinjauanInvoice(
  tx: Tx | Db,
  invoiceId: string,
  alasan: string,
  sumber: string,
): Promise<boolean> {
  const r = await tx
    .insert(antreanTinjauan)
    .values({
      jenis: "PICKING_GAGAL",
      entitasJenis: "invoice",
      entitasId: invoiceId,
      data: { galat: alasanAman(alasan), sumber },
    })
    .onConflictDoNothing()
    .returning({ id: antreanTinjauan.id });
  return r.length > 0;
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
            if (hasil.hasil === "TUNGGU") return { hasil, tinjauan: false };
            // Dilewati karena status (batal) → KEDALUWARSA; karena data rusak / slot lewat → GAGAL + tinjauan.
            const tinjau = hasil.hasil === "DILEWATI" && perluTinjauanSiapIndividu(hasil.alasan);
            const ke = hasil.hasil === "DILEWATI" ? (tinjau ? "GAGAL" : "KEDALUWARSA") : "TERKIRIM";
            const u = await tx.execute(sql`
              UPDATE outbox SET status = ${ke}, terkirim_pada = ${ke === "TERKIRIM" ? sekarang : null},
                     galat_terakhir = ${hasil.hasil === "DILEWATI" ? alasanAman(hasil.alasan) : null},
                     percobaan = LEAST(percobaan + 1, 32767)
               WHERE id = ${c.id} AND status = 'MENUNGGU'`);
            // Konsumen lain sudah menandai event ini: picking (bila ada) sudah ditulis olehnya / kunci unik.
            if ((u.rowCount ?? 0) === 0) {
              return { hasil: { hasil: "SUDAH_ADA", kunci: "" } as const, tinjauan: false };
            }
            const baru = tinjau
              ? await tinjauanInvoice(tx, invoiceId, hasil.alasan, "COD_DITERBITKAN")
              : false;
            return { hasil, tinjauan: baru };
          });
          hitung(h, r.hasil);
          if (r.tinjauan && r.hasil.hasil === "DILEWATI") {
            h.tinjauanBaru.push({ invoiceId, alasan: alasanAman(r.hasil.alasan) });
          }
        } catch {
          // Galat sesaat: event tetap MENUNGGU, dicoba lagi putaran berikutnya. Pil racun (galat berulang):
          // setelah MAKS_GALAT_SIAP_INDIVIDU percobaan → GAGAL + tinjauan + alert (tidak berputar selamanya).
          h.gagal++;
          const t = await db
            .transaction(async (tx) => {
              const u = await tx.execute<{ percobaan: number }>(sql`
                UPDATE outbox SET percobaan = LEAST(percobaan + 1, 32767), galat_terakhir = 'GALAT_LAIN',
                       status = CASE WHEN percobaan + 1 >= ${MAKS_GALAT_SIAP_INDIVIDU} THEN 'GAGAL'
                                     ELSE status END
                 WHERE id = ${c.id} AND status = 'MENUNGGU'
                 RETURNING percobaan`);
              const n = u.rows[0]?.percobaan ?? 0;
              if (n < MAKS_GALAT_SIAP_INDIVIDU) return false;
              return tinjauanInvoice(tx, invoiceId, "GALAT_BERULANG", "COD_DITERBITKAN");
            })
            .catch(() => false);
          if (t) h.tinjauanBaru.push({ invoiceId, alasan: "GALAT_BERULANG" });
        }
      }
      return h;
    },

    async sapuLunasXendit(batas, sekarang) {
      const dari = new Date(sekarang.getTime() - JENDELA_SAPUAN_LUNAS_HARI * 86_400_000);
      // Dua cabang UNION ALL, masing-masing dengan indeks parsialnya sendiri: Xendit LUNAS (jendela lunas_pada,
      // invoice_individu_lunas_idx — predikat sama persis dengan sebelum T-087) dan, T-087 (K-4), tagihan tempo
      // TEMPO/LUNAS (jendela terbit, invoice_individu_tempo_idx). COD disalurkan outbox COD_DITERBITKAN.
      // Invoice yang sudah punya picking, paket, atau tinjauan PICKING_GAGAL (status apa pun) tidak disapu lagi.
      const belumDiproses = sql`
           -- T-063 IND-08: pesanan yang slotnya batal (dana sudah kembali) tidak dipicking.
           AND NOT EXISTS (SELECT 1 FROM pesanan_individu pi WHERE pi.invoice_id = i.id
                            AND pi.dibatalkan_pada IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.invoice_id = i.id AND o.jenis = 'PICKING')
           AND NOT EXISTS (SELECT 1 FROM paket p WHERE p.invoice_id = i.id)
           AND NOT EXISTS (SELECT 1 FROM antrean_tinjauan t
                            WHERE t.jenis = 'PICKING_GAGAL' AND t.entitas_jenis = 'invoice'
                              AND t.entitas_id = i.id)`;
      const calon = await db.execute<{ id: string; metode_bayar: string }>(sql`
        SELECT id, metode_bayar FROM (
          (SELECT i.id, i.metode_bayar, i.lunas_pada AS urut FROM invoice i
            WHERE i.jenis_pesanan = 'INDIVIDU' AND i.metode_bayar = 'XENDIT' AND i.status = 'LUNAS'
              AND i.lunas_pada >= ${dari} ${belumDiproses}
            ORDER BY i.lunas_pada, i.id LIMIT ${batas})
          UNION ALL
          (SELECT i.id, i.metode_bayar, i.diterbitkan_pada AS urut FROM invoice i
            WHERE i.jenis_pesanan = 'INDIVIDU' AND i.metode_bayar = 'TEMPO'
              AND invoice_siap_diproses(i.metode_bayar, i.status)
              AND i.diterbitkan_pada >= ${dari} ${belumDiproses}
            ORDER BY i.diterbitkan_pada, i.id LIMIT ${batas})
        ) c
        ORDER BY urut, id
        LIMIT ${batas}`);
      const h = kosong();
      for (const c of calon.rows) {
        try {
          const r = await db.transaction(async (tx) => {
            const hasil = await siapkanPickingIndividuDalamTx(tx, c.id, sekarang);
            // Sapuan hanya memilih yang siap (Xendit LUNAS / tempo): setiap DILEWATI di sini = data rusak / slot lewat → tinjauan
            // (deterministik; invoice itu tidak disapu lagi).
            const baru =
              hasil.hasil === "DILEWATI"
                ? await tinjauanInvoice(tx, c.id, hasil.alasan, sumberSapuan(c.metode_bayar))
                : false;
            return { hasil, baru };
          });
          hitung(h, r.hasil);
          if (r.baru && r.hasil.hasil === "DILEWATI") {
            h.tinjauanBaru.push({ invoiceId: c.id, alasan: alasanAman(r.hasil.alasan) });
          }
        } catch {
          h.gagal++;
          // Galat berulang: dihitung lewat log_audit per invoice; setelah batas → tinjauan (sapuan berhenti).
          const t = await db
            .transaction(async (tx) => {
              await tx.insert(logAudit).values({
                jenis: "PESANAN_INDIVIDU_SIAP_GALAT",
                aktor: "SISTEM",
                refJenis: "invoice",
                refId: c.id,
                data: { sumber: sumberSapuan(c.metode_bayar) },
              });
              const n = await tx.execute<{ n: number }>(sql`
                SELECT count(*)::int AS n FROM log_audit
                 WHERE jenis = 'PESANAN_INDIVIDU_SIAP_GALAT' AND ref_jenis = 'invoice' AND ref_id = ${c.id}`);
              if ((n.rows[0]?.n ?? 0) < MAKS_GALAT_SIAP_INDIVIDU) return false;
              return tinjauanInvoice(tx, c.id, "GALAT_BERULANG", sumberSapuan(c.metode_bayar));
            })
            .catch(() => false);
          if (t) h.tinjauanBaru.push({ invoiceId: c.id, alasan: "GALAT_BERULANG" });
        }
      }
      return h;
    },

    async hentikanPickingBatal(batas, sekarang) {
      let n = 0;
      const calon = await db.execute<{ id: string; invoice_id: string }>(sql`
        SELECT o.id, o.invoice_id FROM outbox o JOIN invoice i ON i.id = o.invoice_id
         WHERE o.jenis = 'PICKING' AND o.status = 'MENUNGGU'
           AND (NOT invoice_siap_diproses(i.metode_bayar, i.status)
                OR EXISTS (SELECT 1 FROM pesanan_individu pi WHERE pi.invoice_id = i.id
                            AND pi.dibatalkan_pada IS NOT NULL))
         ORDER BY o.id
         LIMIT ${batas}`);
      for (const c of calon.rows) {
        await db.transaction(async (tx) => {
          // Invoice FOR SHARE dulu, baca ulang status di dalam kunci (urutan invoice → outbox).
          const r = await tx.execute<{
            metode_bayar: string;
            status: string;
            dibatalkan: boolean;
          }>(sql`
            SELECT i.metode_bayar, i.status,
                   EXISTS (SELECT 1 FROM pesanan_individu pi WHERE pi.invoice_id = i.id
                            AND pi.dibatalkan_pada IS NOT NULL) AS dibatalkan
              FROM invoice i WHERE i.id = ${c.invoice_id} FOR SHARE OF i`);
          const i = r.rows[0];
          if (
            !i ||
            keputusanSiapIndividu({
              jenisPesanan: "INDIVIDU",
              metodeBayar: i.metode_bayar,
              statusInvoice: i.status,
              dibatalkan: i.dibatalkan,
            }) === "SIAP"
          ) {
            return;
          }
          // Semua entri MENUNGGU dihentikan, termasuk yang sedang menunggu retry (backoff). Klaim baru tidak
          // mungkin lagi: `klaim` hanya mengambil picking individu yang invoicenya masih siap (CWE-367). Entri
          // yang terlanjur diklaim sebelum batal: penandaannya kalah (bukan MENUNGGU) dan tidak membuat paket.
          const u = await tx.execute(sql`
            UPDATE outbox SET status = 'KEDALUWARSA', galat_terakhir = ${alasanAman(`STATUS_${i.status}`)}
             WHERE id = ${c.id} AND status = 'MENUNGGU'`);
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
