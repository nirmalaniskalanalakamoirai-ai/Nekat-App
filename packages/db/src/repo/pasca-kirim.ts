// Repositori tindakan pasca-terbit pesanan individu (T-063; keputusan.md §17 sementara):
//   IND-04  jadwal ulang antar COD yang gagal antar (paket DIKIRIM/DIKEMAS → DIKEMAS di slot baru),
//   IND-05  barang pesanan individu yang dibatalkan kembali ke gudang (paket KEMBALI + retur stok),
//   IND-08  slot batal (F-21) berisi pesanan individu → batal + dana kembali (dipanggil dari batalkanSlot),
//   AC-02   selisih tunai COD → catatan piutang/kerugian yang wajib disetujui owner lain.
// Semua tindakan admin: alasan wajib, kunci optimistik `pesanan_individu.versi` (naik 1), log_admin + log_audit di
// transaksi yang sama. TOTP ulang & izin dicek lapisan rute.
//
// URUTAN KUNCI (pembayaran.md §3.5):
//   jadwalUlang: slot_kirim asal & tujuan FOR SHARE (urut id) → satuan_jual baris FOR SHARE (urut id; berat tetap)
//     → [kapasitas: advisory `slot-kapasitas:{tujuan}` + Σ muatan, CD-06] → invoice FOR UPDATE
//     → pesanan_individu FOR UPDATE → paket FOR UPDATE → konfirmasi/selisih (baca).
//   retur: [LOKAL: stok_lokasi gudang FOR UPDATE, urut sku_id (posisi "stok SKU")] → reservasi_stok invoice
//     FOR UPDATE (urut id) → invoice FOR UPDATE → pesanan_individu FOR UPDATE → paket FOR UPDATE.
//   selisih: invoice FOR UPDATE → pesanan_individu FOR UPDATE → konfirmasi_tunai_cod / selisih_tunai_cod FOR UPDATE.
//   slot batal (di dalam transaksi batalkanSlot, setelah grup & slot): reservasi_stok semua pesanan individu slot
//     FOR UPDATE (urut id) → invoice FOR UPDATE (urut id) → pesanan_individu FOR UPDATE (urut invoice) →
//     pembayaran FOR UPDATE (urut id) → kunciLedgerBatch (akun FOR SHARE → akun_saldo) → SALDO_BALIK / REFUND.
// Tidak ada tagihan tambahan (P-19) dan tidak ada perubahan harga.
import {
  aksiBatalSlotIndividu,
  awalSlotWib,
  cekJadwalUlangCod,
  cekReturPaket,
  cekSelisihTunai,
  GalatCheckout,
  GalatPascaKirim,
  kunciWaIndividuJadwalUlang,
  kunciWaIndividuSlotBatal,
  nominalRefundSlotBatalIndividu,
  payloadWaIndividu,
  PESAN_HALANGAN_BATAL_SLOT_INDIVIDU,
  PESAN_JADWAL_ULANG,
  PESAN_RETUR,
  sumberStokRetur,
  templateWaSlotBatalIndividu,
  validasiAlasanCod,
  validasiJenisSelisih,
  validasiNomorBuktiCod,
  type AksiBatalSlotIndividu,
  type JenisSelisihTunai,
  type SumberStokRetur,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { antreanTinjauan, logAdmin, logAudit, outbox } from "../skema/index.js";
import { GalatRepoAdmin, type KonteksLog } from "./admin-katalog.js";
import { kunciDanCekKapasitasSlot } from "./checkout.js";
import { kunciBatalXendit } from "./konfirmasi-pembayaran.js";
import { kembalikanSaldoInvoice, kredit, kunciLedgerBatch, type Tx } from "./ledger-saldo.js";

const tgl = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;

const daftarUuid = (ids: readonly string[]) =>
  sql.join(
    ids.map((x) => sql`${x}::uuid`),
    sql`, `,
  );

export interface OpsiRepoPascaKirim {
  /** `INVENTORY_SOURCE` (`local` | `gudang`): menentukan retur stok lokal atau tinjauan Gudang. */
  readonly sumberInventori: string;
}

export interface SlotPascaKirim {
  readonly id: string;
  readonly tanggal: string;
  readonly mulai: string;
  readonly selesai: string;
  readonly status: string;
}

export interface JadwalUlangAdmin {
  readonly ke: number;
  readonly slotAsal: SlotPascaKirim;
  readonly slotTujuan: SlotPascaKirim;
  readonly adminNama: string | null;
  readonly alasan: string;
  readonly dibuatPada: Date;
}

export interface SelisihTunaiAdmin {
  readonly id: string;
  readonly sisaBayarRp: number;
  readonly jumlahDiterimaRp: number;
  readonly selisihRp: number;
  readonly jenis: string;
  readonly nomorBukti: string;
  readonly status: string;
  readonly dicatatOlehId: string;
  readonly dicatatOlehNama: string | null;
  readonly dicatatPada: Date;
  readonly diputusOlehNama: string | null;
  readonly diputusPada: Date | null;
}

/** Ringkasan pasca-terbit satu pesanan individu (tanpa PII). */
export interface DetailPascaKirim {
  readonly invoiceId: string;
  readonly metodeBayar: string;
  readonly statusInvoice: string;
  readonly versi: string;
  readonly sisaBayarRp: number;
  readonly zonaId: string;
  readonly slot: SlotPascaKirim;
  readonly jumlahGagalAntar: number;
  readonly jumlahJadwalUlang: number;
  readonly dibatalkanPada: Date | null;
  readonly paket: {
    readonly id: string;
    readonly status: string;
    readonly caraKirim: string;
    readonly antarGagal: boolean;
    readonly kembaliPada: Date | null;
  } | null;
  readonly jadwalUlang: readonly JadwalUlangAdmin[];
  readonly retur: {
    readonly sumberStok: string;
    readonly stokDikembalikan: boolean;
    readonly adminNama: string | null;
    readonly alasan: string;
    readonly dibuatPada: Date;
  } | null;
  readonly selisih: readonly SelisihTunaiAdmin[];
  readonly selisihMenunggu: SelisihTunaiAdmin | null;
  /** Sumber retur stok yang berlaku di server ini (LOKAL / GUDANG). */
  readonly sumberStokRetur: SumberStokRetur;
}

export interface HasilPascaKirim {
  readonly statusInvoice: string;
  readonly versi: string;
  readonly statusPaket?: string;
  readonly statusSelisih?: string;
  readonly stokDikembalikan?: boolean;
}

/** IND-05: pesanan individu batal yang barangnya sudah dikemas/diantar dan belum dicatat kembali. */
export interface PerluReturAdmin {
  readonly invoiceId: string;
  readonly nomor: string;
  readonly metodeBayar: string;
  readonly statusPaket: string;
  readonly slot: SlotPascaKirim;
  readonly dibatalkanPada: Date | null;
}

export interface RepoPascaKirim {
  detail(invoiceId: string): Promise<DetailPascaKirim | null>;
  daftarPerluRetur(batas: number): Promise<PerluReturAdmin[]>;
  /** Slot calon jadwal ulang: zona sama, belum batal, mulai setelah `sekarang` dan setelah slot asal. */
  calonSlot(invoiceId: string, sekarang: Date, batas?: number): Promise<SlotPascaKirim[]>;
  jadwalUlang(m: {
    readonly invoiceId: string;
    readonly versiSebelum: string;
    readonly slotTujuanId: string;
    readonly log: KonteksLog & { readonly alasan: string };
    readonly sekarang?: Date;
  }): Promise<HasilPascaKirim>;
  retur(m: {
    readonly invoiceId: string;
    readonly versiSebelum: string;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<HasilPascaKirim>;
  catatSelisih(m: {
    readonly invoiceId: string;
    readonly versiSebelum: string;
    readonly jumlahDiterimaRp: number;
    readonly jenis: JenisSelisihTunai;
    readonly nomorBukti: string;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<HasilPascaKirim>;
  putuskanSelisih(m: {
    readonly invoiceId: string;
    readonly selisihId: string;
    readonly versiSebelum: string;
    readonly setuju: boolean;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<HasilPascaKirim>;
}

function galat(e: unknown): never {
  if (e instanceof GalatPascaKirim) {
    const konflik: readonly string[] = [
      "KONFLIK",
      "TIDAK_TERBUKA",
      "ADA_KONFIRMASI",
      "ADA_SELISIH",
      "PAKET_TIDAK_BISA_DIRETUR",
    ];
    throw new GalatRepoAdmin(konflik.includes(e.kode) ? "KONFLIK" : "DITOLAK", e.message);
  }
  if (e instanceof GalatCheckout && e.kode === "SLOT_PENUH") {
    throw new GalatRepoAdmin("DITOLAK", "Slot baru sudah penuh (kapasitas slot). Pilih slot lain.");
  }
  throw e;
}

const KOLOM_SLOT = (a: string) =>
  sql.raw(`${a}.tanggal::text AS ${a}_tanggal,
  to_char(${a}.mulai, 'HH24:MI') AS ${a}_mulai, to_char(${a}.selesai, 'HH24:MI') AS ${a}_selesai,
  ${a}.status AS ${a}_status, ${a}.id AS ${a}_id`);

function slotDari(r: Record<string, unknown>, a: string): SlotPascaKirim {
  return {
    id: String(r[`${a}_id`]),
    tanggal: String(r[`${a}_tanggal`]),
    mulai: String(r[`${a}_mulai`]),
    selesai: String(r[`${a}_selesai`]),
    status: String(r[`${a}_status`]),
  };
}

const SELECT_SELISIH = sql`
  SELECT s.id, s.sisa_bayar_rp::text AS sisa, s.jumlah_diterima_rp::text AS diterima, s.selisih_rp::text AS selisih,
         s.jenis, s.nomor_bukti, s.status, s.dicatat_oleh, a1.nama AS dicatat_nama, s.dicatat_pada,
         a2.nama AS diputus_nama, s.diputus_pada
    FROM selisih_tunai_cod s
    LEFT JOIN admin a1 ON a1.id = s.dicatat_oleh
    LEFT JOIN admin a2 ON a2.id = s.diputus_oleh`;

function keSelisih(r: Record<string, unknown>): SelisihTunaiAdmin {
  return {
    id: String(r["id"]),
    sisaBayarRp: Number(r["sisa"]),
    jumlahDiterimaRp: Number(r["diterima"]),
    selisihRp: Number(r["selisih"]),
    jenis: String(r["jenis"]),
    nomorBukti: String(r["nomor_bukti"]),
    status: String(r["status"]),
    dicatatOlehId: String(r["dicatat_oleh"]),
    dicatatOlehNama: (r["dicatat_nama"] as string | null) ?? null,
    dicatatPada: tgl(r["dicatat_pada"]) ?? new Date(0),
    diputusOlehNama: (r["diputus_nama"] as string | null) ?? null,
    diputusPada: tgl(r["diputus_pada"]),
  };
}

interface PesananTerkunci {
  readonly status: string;
  readonly metodeBayar: string;
  readonly jenisPesanan: string;
  readonly sisaBayarRp: number;
  readonly pembayarAkunId: string;
  readonly versi: string;
  readonly slotId: string;
  readonly gudangId: string;
  readonly jumlahGagalAntar: number;
  readonly jumlahJadwalUlang: number;
  readonly dibatalkan: boolean;
}

/** invoice FOR UPDATE → pesanan_individu FOR UPDATE; versi beda → KONFLIK. */
async function kunciPesanan(
  tx: Tx,
  invoiceId: string,
  versiSebelum: string,
): Promise<PesananTerkunci> {
  const ir = await tx.execute<{
    status: string;
    metode_bayar: string;
    jenis_pesanan: string;
    sisa_bayar_rp: string;
    pembayar_akun_id: string;
  }>(sql`
    SELECT status, metode_bayar, jenis_pesanan, sisa_bayar_rp::text AS sisa_bayar_rp, pembayar_akun_id
      FROM invoice WHERE id = ${invoiceId} FOR UPDATE`);
  const i = ir.rows[0];
  if (!i) throw new GalatRepoAdmin("TIDAK_ADA", "Pesanan tidak ditemukan.");
  const pr = await tx.execute<{
    versi: string;
    slot_kirim_id: string;
    gudang_id: string;
    jumlah_gagal_antar: number;
    jumlah_jadwal_ulang: number;
    dibatalkan_pada: Date | string | null;
  }>(sql`
    SELECT versi::text AS versi, slot_kirim_id, gudang_id, jumlah_gagal_antar, jumlah_jadwal_ulang, dibatalkan_pada
      FROM pesanan_individu WHERE invoice_id = ${invoiceId} FOR UPDATE`);
  const p = pr.rows[0];
  if (!p) throw new GalatRepoAdmin("TIDAK_ADA", "Pesanan tidak ditemukan.");
  if (p.versi !== versiSebelum) {
    throw new GalatPascaKirim(
      "KONFLIK",
      "Pesanan ini sudah berubah. Muat ulang lalu periksa lagi.",
    );
  }
  return {
    status: i.status,
    metodeBayar: i.metode_bayar,
    jenisPesanan: i.jenis_pesanan,
    sisaBayarRp: Number(i.sisa_bayar_rp),
    pembayarAkunId: i.pembayar_akun_id,
    versi: p.versi,
    slotId: p.slot_kirim_id,
    gudangId: p.gudang_id,
    jumlahGagalAntar: p.jumlah_gagal_antar,
    jumlahJadwalUlang: p.jumlah_jadwal_ulang,
    dibatalkan: p.dibatalkan_pada !== null,
  };
}

async function naikVersi(tx: Tx, invoiceId: string): Promise<string> {
  const r = await tx.execute<{ versi: string }>(sql`
    UPDATE pesanan_individu SET versi = versi + 1, diubah_pada = now()
     WHERE invoice_id = ${invoiceId} RETURNING versi::text AS versi`);
  const v = r.rows[0]?.versi;
  if (v === undefined) throw new Error("pesanan_individu hilang di dalam kunci");
  return v;
}

/** Ada konfirmasi tunai MENUNGGU atau selisih MENUNGGU → tindakan lain menunggu keputusan itu. */
async function adaKeputusanTunaiMenunggu(tx: Tx, invoiceId: string): Promise<boolean> {
  const r = await tx.execute<{ ada: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM konfirmasi_tunai_cod WHERE invoice_id = ${invoiceId}
                     AND status = 'MENUNGGU_PERSETUJUAN')
        OR EXISTS (SELECT 1 FROM selisih_tunai_cod WHERE invoice_id = ${invoiceId}
                     AND status = 'MENUNGGU_PERSETUJUAN') AS ada`);
  return r.rows[0]?.ada === true;
}

async function catatLog(
  tx: Tx,
  log: KonteksLog & { readonly alasan: string },
  entitas: { readonly jenis: string; readonly id: string },
  sebelum: Record<string, unknown>,
  sesudah: Record<string, unknown>,
  audit: {
    readonly jenis: string;
    readonly invoiceId: string;
    readonly data: Record<string, unknown>;
  },
): Promise<void> {
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis: entitas.jenis,
    entitasId: entitas.id,
    sebelum,
    sesudah,
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
  await tx.insert(logAudit).values({
    jenis: audit.jenis,
    aktor: "ADMIN",
    refJenis: "invoice",
    refId: audit.invoiceId,
    data: { adminId: log.adminId, ...audit.data },
  });
}

export function buatRepoPascaKirim(db: Db, o: OpsiRepoPascaKirim): RepoPascaKirim {
  const sumberStok = sumberStokRetur(o.sumberInventori);
  return {
    async detail(invoiceId) {
      const r = await db.execute(sql`
        SELECT i.id, i.metode_bayar, i.status, i.sisa_bayar_rp::text AS sisa, p.versi::text AS versi, p.zona_id,
               p.jumlah_gagal_antar, p.jumlah_jadwal_ulang, p.dibatalkan_pada, ${KOLOM_SLOT("s")},
               pk.id AS paket_id, pk.status AS paket_status, pk.cara_kirim, pk.antar_gagal, pk.kembali_pada
          FROM invoice i JOIN pesanan_individu p ON p.invoice_id = i.id
          JOIN slot_kirim s ON s.id = p.slot_kirim_id
          LEFT JOIN paket pk ON pk.invoice_id = i.id
         WHERE i.id = ${invoiceId} AND i.jenis_pesanan = 'INDIVIDU'`);
      const b = r.rows[0];
      if (!b) return null;
      const [ju, rt, sl] = await Promise.all([
        db.execute(sql`
          SELECT j.ke, j.alasan, j.dibuat_pada, a.nama AS admin_nama, ${KOLOM_SLOT("sa")}, ${KOLOM_SLOT("st")}
            FROM jadwal_ulang_antar j
            JOIN slot_kirim sa ON sa.id = j.slot_asal_id
            JOIN slot_kirim st ON st.id = j.slot_tujuan_id
            LEFT JOIN admin a ON a.id = j.admin_id
           WHERE j.invoice_id = ${invoiceId} ORDER BY j.ke`),
        db.execute(sql`
          SELECT r.sumber_stok, r.stok_dikembalikan, r.alasan, r.dibuat_pada, a.nama AS admin_nama
            FROM retur_paket r LEFT JOIN admin a ON a.id = r.admin_id
           WHERE r.invoice_id = ${invoiceId}`),
        db.execute(
          sql`${SELECT_SELISIH} WHERE s.invoice_id = ${invoiceId} ORDER BY s.dicatat_pada DESC`,
        ),
      ]);
      const selisih = sl.rows.map(keSelisih);
      const r0 = rt.rows[0];
      return {
        invoiceId: String(b["id"]),
        metodeBayar: String(b["metode_bayar"]),
        statusInvoice: String(b["status"]),
        versi: String(b["versi"]),
        sisaBayarRp: Number(b["sisa"]),
        zonaId: String(b["zona_id"]),
        slot: slotDari(b, "s"),
        jumlahGagalAntar: Number(b["jumlah_gagal_antar"]),
        jumlahJadwalUlang: Number(b["jumlah_jadwal_ulang"]),
        dibatalkanPada: tgl(b["dibatalkan_pada"]),
        paket:
          typeof b["paket_id"] !== "string"
            ? null
            : {
                id: b["paket_id"],
                status: String(b["paket_status"]),
                caraKirim: String(b["cara_kirim"]),
                antarGagal: b["antar_gagal"] === true,
                kembaliPada: tgl(b["kembali_pada"]),
              },
        jadwalUlang: ju.rows.map((x) => ({
          ke: Number(x["ke"]),
          slotAsal: slotDari(x, "sa"),
          slotTujuan: slotDari(x, "st"),
          adminNama: (x["admin_nama"] as string | null) ?? null,
          alasan: String(x["alasan"]),
          dibuatPada: tgl(x["dibuat_pada"]) ?? new Date(0),
        })),
        retur: r0
          ? {
              sumberStok: String(r0["sumber_stok"]),
              stokDikembalikan: r0["stok_dikembalikan"] === true,
              adminNama: (r0["admin_nama"] as string | null) ?? null,
              alasan: String(r0["alasan"]),
              dibuatPada: tgl(r0["dibuat_pada"]) ?? new Date(0),
            }
          : null,
        selisih,
        selisihMenunggu: selisih.find((s) => s.status === "MENUNGGU_PERSETUJUAN") ?? null,
        sumberStokRetur: sumberStok,
      };
    },

    async daftarPerluRetur(batas) {
      const r = await db.execute(sql`
        SELECT i.id, i.nomor, i.metode_bayar, pk.status AS paket_status, i.diubah_pada, ${KOLOM_SLOT("s")}
          FROM paket pk
          JOIN invoice i ON i.id = pk.invoice_id
          JOIN slot_kirim s ON s.id = pk.slot_kirim_id
         WHERE pk.invoice_id IS NOT NULL AND pk.status IN ('DIKEMAS', 'DIKIRIM') AND i.status = 'DIBATALKAN'
         ORDER BY s.tanggal, s.mulai, i.id
         LIMIT ${batas}`);
      return r.rows.map((x) => ({
        invoiceId: String(x["id"]),
        nomor: String(x["nomor"]),
        metodeBayar: String(x["metode_bayar"]),
        statusPaket: String(x["paket_status"]),
        slot: slotDari(x, "s"),
        dibatalkanPada: tgl(x["diubah_pada"]),
      }));
    },

    async calonSlot(invoiceId, sekarang, batas = 20) {
      const r = await db.execute(sql`
        SELECT ${KOLOM_SLOT("s")}
          FROM pesanan_individu p
          JOIN slot_kirim asal ON asal.id = p.slot_kirim_id
          JOIN slot_kirim s ON s.zona_id = p.zona_id AND s.id <> asal.id
         WHERE p.invoice_id = ${invoiceId} AND s.status IN ('DIBUKA', 'DITUTUP')
           AND (s.tanggal + s.mulai) > (asal.tanggal + asal.mulai)
           AND ((s.tanggal + s.mulai) AT TIME ZONE 'Asia/Jakarta') > ${sekarang}
         ORDER BY s.tanggal, s.mulai, s.id
         LIMIT ${batas}`);
      return r.rows.map((x) => slotDari(x, "s"));
    },

    jadwalUlang: (m) =>
      db
        .transaction(async (tx): Promise<HasilPascaKirim> => {
          const alasan = validasiAlasanCod(m.log.alasan);
          const sekarang = m.sekarang ?? new Date();
          // Baca tanpa kunci: slot asal + baris barang (untuk kapasitas). Diperiksa ulang di dalam kunci.
          const awal = await tx.execute<{ slot_kirim_id: string }>(sql`
            SELECT slot_kirim_id FROM pesanan_individu WHERE invoice_id = ${m.invoiceId}`);
          const slotAsalId = awal.rows[0]?.slot_kirim_id;
          if (!slotAsalId) throw new GalatRepoAdmin("TIDAK_ADA", "Pesanan tidak ditemukan.");
          // 1. Kedua slot FOR SHARE (urut id): status/zona/kapasitas tetap sampai commit; batal slot menunggu.
          const sr = await tx.execute<{
            id: string;
            zona_id: string;
            status: string;
            tanggal: string;
            mulai: string;
            selesai: string;
          }>(sql`
            SELECT id, zona_id, status, tanggal::text AS tanggal, to_char(mulai, 'HH24:MI') AS mulai,
                   to_char(selesai, 'HH24:MI') AS selesai
              FROM slot_kirim WHERE id IN (${slotAsalId}, ${m.slotTujuanId}) ORDER BY id FOR SHARE`);
          const asal = sr.rows.find((s) => s.id === slotAsalId);
          const tujuan = sr.rows.find((s) => s.id === m.slotTujuanId);
          if (!asal) throw new GalatRepoAdmin("TIDAK_ADA", "Slot pesanan tidak ditemukan.");
          if (!tujuan) throw new GalatRepoAdmin("TIDAK_ADA", "Slot baru tidak ditemukan.");
          // 2. Baris barang aktif + satuan_jual FOR SHARE (berat tetap), lalu kapasitas slot tujuan (CD-06).
          const br = await tx.execute<{ satuan_jual_id: string; qty: number }>(sql`
            SELECT b.satuan_jual_id, COALESCE(b.qty_teralokasi, b.qty)::int AS qty
              FROM baris_invoice b
             WHERE b.invoice_id = ${m.invoiceId} AND b.jenis = 'BARANG' AND NOT b.dibatalkan
               AND b.satuan_jual_id IS NOT NULL`);
          const satuan = [...new Set(br.rows.map((b) => b.satuan_jual_id))].sort();
          if (satuan.length > 0) {
            await tx.execute(sql`
              SELECT id FROM satuan_jual WHERE id IN (${daftarUuid(satuan)}) ORDER BY id FOR SHARE`);
          }
          await kunciDanCekKapasitasSlot(
            tx,
            m.slotTujuanId,
            br.rows.map((b) => ({ satuanJualId: b.satuan_jual_id, qty: b.qty })),
          );
          // 3. invoice → pesanan_individu → paket.
          const t = await kunciPesanan(tx, m.invoiceId, m.versiSebelum);
          if (t.slotId !== slotAsalId) {
            throw new GalatPascaKirim(
              "KONFLIK",
              "Slot pesanan berubah. Muat ulang lalu coba lagi.",
            );
          }
          const pr = await tx.execute<{
            id: string;
            status: string;
            cara_kirim: string;
            antar_gagal: boolean;
          }>(sql`
            SELECT id, status, cara_kirim, antar_gagal FROM paket
             WHERE invoice_id = ${m.invoiceId} FOR UPDATE`);
          const pk = pr.rows[0] ?? null;
          if (t.status === "DITERBITKAN" && (await adaKeputusanTunaiMenunggu(tx, m.invoiceId))) {
            throw new GalatPascaKirim(
              "ADA_KONFIRMASI",
              "Tunai pesanan ini sudah dicatat dan menunggu persetujuan. Putuskan catatan itu dulu.",
            );
          }
          const mulai = (s: { tanggal: string; mulai: string }) =>
            awalSlotWib(s.tanggal, s.mulai) ?? new Date(0);
          const h = cekJadwalUlangCod({
            metodeBayar: t.metodeBayar,
            statusInvoice: t.status,
            dibatalkan: t.dibatalkan,
            paket: pk
              ? { status: pk.status, caraKirim: pk.cara_kirim, antarGagal: pk.antar_gagal }
              : null,
            jumlahGagalAntar: t.jumlahGagalAntar,
            jumlahJadwalUlang: t.jumlahJadwalUlang,
            slotAsal: {
              id: asal.id,
              zonaId: asal.zona_id,
              status: asal.status,
              mulaiPada: mulai(asal),
            },
            slotTujuan: {
              id: tujuan.id,
              zonaId: tujuan.zona_id,
              status: tujuan.status,
              mulaiPada: mulai(tujuan),
            },
            sekarang,
          });
          if (h) {
            throw new GalatPascaKirim(
              h,
              PESAN_JADWAL_ULANG[h] ?? "Jadwal ulang tidak bisa dilakukan.",
            );
          }
          if (!pk) throw new Error("paket hilang setelah cek domain");
          const ke = t.jumlahJadwalUlang + 1;
          // 4. Catatan jadwal ulang (trigger memeriksa ulang) → pesanan & paket pindah slot (trigger cocokkan).
          await tx.execute(sql`
            INSERT INTO jadwal_ulang_antar (invoice_id, paket_id, ke, slot_asal_id, slot_tujuan_id,
                                            dikirim_pada_lama, admin_id, alasan)
            SELECT ${m.invoiceId}, ${pk.id}, ${ke}, ${asal.id}, ${tujuan.id}, p.dikirim_pada, ${m.log.adminId},
                   ${alasan}
              FROM paket p WHERE p.id = ${pk.id}`);
          const v = await tx.execute<{ versi: string }>(sql`
            UPDATE pesanan_individu
               SET slot_kirim_id = ${tujuan.id}, jumlah_jadwal_ulang = ${ke}, versi = versi + 1, diubah_pada = now()
             WHERE invoice_id = ${m.invoiceId} RETURNING versi::text AS versi`);
          const versi = v.rows[0]?.versi;
          if (versi === undefined) throw new Error("pesanan_individu hilang di dalam kunci");
          const u = await tx.execute(sql`
            UPDATE paket SET slot_kirim_id = ${tujuan.id}, status = 'DIKEMAS', dikirim_pada = NULL,
                             jadwal_ulang_ke = jadwal_ulang_ke + 1
             WHERE id = ${pk.id} AND status = ${pk.status}`);
          if (u.rowCount !== 1) throw new Error("paket berubah di dalam kunci");
          // 5. WA ke pembeli (jadwal baru dibaca pengirim dari slot pesanan saat kirim). Basi = awal slot baru.
          await tx
            .insert(outbox)
            .values({
              jenis: "WA",
              kunciIdempotensi: kunciWaIndividuJadwalUlang(m.invoiceId, t.pembayarAkunId, ke),
              payload: payloadWaIndividu({
                template: "individu_jadwal_ulang",
                peristiwa: "PESANAN_INDIVIDU_JADWAL_ULANG",
                akunId: t.pembayarAkunId,
                ref: { jenis: "invoice", id: m.invoiceId },
                invoiceId: m.invoiceId,
                nominalRp: 0,
              }),
              kirimSetelah: sekarang,
              kedaluwarsaPesan: mulai(tujuan),
            })
            .onConflictDoNothing({ target: outbox.kunciIdempotensi });
          await catatLog(
            tx,
            { ...m.log, alasan },
            { jenis: "pesanan_individu", id: m.invoiceId },
            { slotId: asal.id, statusPaket: pk.status, versi: t.versi },
            { slotId: tujuan.id, statusPaket: "DIKEMAS", jadwalUlangKe: ke },
            {
              jenis: "INDIVIDU_JADWAL_ULANG",
              invoiceId: m.invoiceId,
              data: { ke, slotAsalId: asal.id, slotTujuanId: tujuan.id, paketId: pk.id },
            },
          );
          return { statusInvoice: t.status, versi, statusPaket: "DIKEMAS" };
        })
        .catch(galat),

    retur: (m) =>
      db
        .transaction(async (tx): Promise<HasilPascaKirim> => {
          const alasan = validasiAlasanCod(m.log.alasan);
          // Baca tanpa kunci: reservasi invoice (sku, gudang, qty). Pada invoice final isinya tidak bisa berubah
          // (trigger reservasi_invoice_final); statusnya diperiksa ulang di dalam kunci.
          const rr0 = await tx.execute<{ sku_id: string; gudang_id: string }>(sql`
            SELECT DISTINCT r.sku_id, r.gudang_id FROM reservasi_stok r
              JOIN baris_invoice b ON b.id = r.baris_invoice_id
             WHERE b.invoice_id = ${m.invoiceId} AND r.status = 'TERPAKAI'`);
          // 1. LOKAL: stok_lokasi FOR UPDATE urut sku (posisi "stok SKU", sama dengan checkout).
          if (sumberStok === "LOKAL") {
            for (const g of [...new Set(rr0.rows.map((x) => x.gudang_id))].sort()) {
              const sku = rr0.rows
                .filter((x) => x.gudang_id === g)
                .map((x) => x.sku_id)
                .sort();
              await tx.execute(sql`
                SELECT sku_id FROM stok_lokasi WHERE gudang_id = ${g} AND sku_id IN (${daftarUuid(sku)})
                 ORDER BY sku_id FOR UPDATE`);
            }
          }
          // 2. reservasi_stok invoice FOR UPDATE (urut id) → invoice → pesanan_individu → paket.
          const rr = await tx.execute<{
            id: string;
            sku_id: string;
            gudang_id: string;
            qty: number;
            status: string;
          }>(sql`
            SELECT r.id, r.sku_id, r.gudang_id, r.qty_satuan_dasar AS qty, r.status
              FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
             WHERE b.invoice_id = ${m.invoiceId} ORDER BY r.id FOR UPDATE OF r`);
          const t = await kunciPesanan(tx, m.invoiceId, m.versiSebelum);
          const pr = await tx.execute<{ id: string; status: string }>(sql`
            SELECT id, status FROM paket WHERE invoice_id = ${m.invoiceId} FOR UPDATE`);
          const pk = pr.rows[0] ?? null;
          const h = cekReturPaket({
            jenisPesanan: t.jenisPesanan,
            statusInvoice: t.status,
            statusPaket: pk?.status ?? null,
          });
          if (h) throw new GalatPascaKirim(h, PESAN_RETUR[h] ?? "Retur tidak bisa dicatat.");
          if (!pk) throw new Error("paket hilang setelah cek domain");
          const terpakai = rr.rows.filter((r) => r.status === "TERPAKAI");
          const kunciLokal = new Set(rr0.rows.map((x) => `${x.gudang_id}:${x.sku_id}`));
          if (terpakai.some((r) => !kunciLokal.has(`${r.gudang_id}:${r.sku_id}`))) {
            // Reservasi menjadi TERPAKAI setelah bacaan awal (tidak wajar untuk invoice final) → ulang.
            throw new GalatPascaKirim(
              "KONFLIK",
              "Data stok pesanan berubah. Muat ulang lalu coba lagi.",
            );
          }
          const stokDikembalikan = sumberStok === "LOKAL";
          // 3. Catatan retur (trigger) → paket KEMBALI → reservasi DIKEMBALIKAN → stok lokal bertambah.
          const rt = await tx.execute<{ id: string }>(sql`
            INSERT INTO retur_paket (paket_id, invoice_id, sumber_stok, stok_dikembalikan, admin_id, alasan)
            VALUES (${pk.id}, ${m.invoiceId}, ${sumberStok}, ${stokDikembalikan}, ${m.log.adminId}, ${alasan})
            RETURNING id`);
          const returId = String(rt.rows[0]?.id);
          const u = await tx.execute(sql`
            UPDATE paket SET status = 'KEMBALI', kembali_pada = clock_timestamp()
             WHERE id = ${pk.id} AND status = ${pk.status}`);
          if (u.rowCount !== 1) throw new Error("paket berubah di dalam kunci");
          if (terpakai.length > 0) {
            await tx.execute(sql`
              UPDATE reservasi_stok SET status = 'DIKEMBALIKAN'
               WHERE id IN (${daftarUuid(terpakai.map((r) => r.id))}) AND status = 'TERPAKAI'`);
          }
          const perStok = new Map<string, { gudang: string; sku: string; qty: number }>();
          for (const r of terpakai) {
            const k = `${r.gudang_id}:${r.sku_id}`;
            const x = perStok.get(k) ?? { gudang: r.gudang_id, sku: r.sku_id, qty: 0 };
            x.qty += r.qty;
            perStok.set(k, x);
          }
          if (stokDikembalikan) {
            for (const x of perStok.values()) {
              // Hanya baris stok yang sudah ada (reservasi FK ke stok_lokasi), di bawah kunci langkah 1.
              const s = await tx.execute(sql`
                UPDATE stok_lokasi SET tersedia = tersedia + ${x.qty}, diubah_pada = now()
                 WHERE sku_id = ${x.sku} AND gudang_id = ${x.gudang}`);
              if (s.rowCount !== 1) throw new Error("stok_lokasi hilang di dalam kunci");
            }
          } else {
            await tx
              .insert(antreanTinjauan)
              .values({
                jenis: "RETUR_GUDANG",
                entitasJenis: "invoice",
                entitasId: m.invoiceId,
                data: {
                  returId,
                  paketId: pk.id,
                  baris: [...perStok.values()].map((x) => ({
                    skuId: x.sku,
                    gudangId: x.gudang,
                    qtySatuanDasar: x.qty,
                  })),
                },
              })
              .onConflictDoNothing();
          }
          const versi = await naikVersi(tx, m.invoiceId);
          await catatLog(
            tx,
            { ...m.log, alasan },
            { jenis: "paket", id: pk.id },
            { statusPaket: pk.status, versi: t.versi },
            { statusPaket: "KEMBALI", sumberStok, stokDikembalikan },
            {
              jenis: "INDIVIDU_BARANG_KEMBALI",
              invoiceId: m.invoiceId,
              data: {
                returId,
                paketId: pk.id,
                sumberStok,
                stokDikembalikan,
                baris: [...perStok.values()].map((x) => ({ skuId: x.sku, qty: x.qty })),
              },
            },
          );
          return { statusInvoice: t.status, versi, statusPaket: "KEMBALI", stokDikembalikan };
        })
        .catch(galat),

    catatSelisih: (m) =>
      db
        .transaction(async (tx): Promise<HasilPascaKirim> => {
          const alasan = validasiAlasanCod(m.log.alasan);
          const bukti = validasiNomorBuktiCod(m.nomorBukti);
          const jenis = validasiJenisSelisih(m.jenis);
          const t = await kunciPesanan(tx, m.invoiceId, m.versiSebelum);
          if (t.metodeBayar !== "COD") {
            throw new GalatPascaKirim(
              "BUKAN_COD",
              "Selisih tunai hanya untuk pesanan bayar di tempat.",
            );
          }
          if (t.status !== "DITERBITKAN" || t.dibatalkan) {
            throw new GalatPascaKirim(
              "TIDAK_TERBUKA",
              "Pesanan ini sudah lunas atau dibatalkan. Muat ulang lalu periksa lagi.",
            );
          }
          const k = await tx.execute<{ ada: boolean }>(sql`
            SELECT EXISTS (SELECT 1 FROM konfirmasi_tunai_cod WHERE invoice_id = ${m.invoiceId}
                             AND status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI')) AS ada`);
          if (k.rows[0]?.ada === true) {
            throw new GalatPascaKirim(
              "ADA_KONFIRMASI",
              "Tunai pesanan ini sudah dicatat dan menunggu persetujuan. Putuskan catatan itu dulu.",
            );
          }
          const s = await tx.execute(sql`
            SELECT id FROM selisih_tunai_cod WHERE invoice_id = ${m.invoiceId}
               AND status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI') FOR UPDATE`);
          if (s.rows.length > 0) {
            throw new GalatPascaKirim(
              "ADA_SELISIH",
              "Selisih tunai pesanan ini sudah dicatat dan menunggu persetujuan owner.",
            );
          }
          const selisihRp = cekSelisihTunai(m.jumlahDiterimaRp, t.sisaBayarRp);
          const r = await tx.execute<{ id: string }>(sql`
            INSERT INTO selisih_tunai_cod (invoice_id, sisa_bayar_rp, jumlah_diterima_rp, jenis, nomor_bukti,
                                           dicatat_oleh, alasan_catat)
            VALUES (${m.invoiceId}, ${t.sisaBayarRp}, ${m.jumlahDiterimaRp}, ${jenis}, ${bukti},
                    ${m.log.adminId}, ${alasan})
            RETURNING id`);
          const selisihId = String(r.rows[0]?.id);
          const versi = await naikVersi(tx, m.invoiceId);
          await catatLog(
            tx,
            { ...m.log, alasan },
            { jenis: "selisih_tunai_cod", id: selisihId },
            { statusInvoice: t.status, versi: t.versi },
            {
              status: "MENUNGGU_PERSETUJUAN",
              sisaBayarRp: t.sisaBayarRp,
              jumlahDiterimaRp: m.jumlahDiterimaRp,
              selisihRp,
              jenis,
              nomorBukti: bukti,
              invoiceId: m.invoiceId,
            },
            {
              jenis: "COD_SELISIH_DICATAT",
              invoiceId: m.invoiceId,
              data: { selisihId, jenis, selisihRp },
            },
          );
          return { statusInvoice: t.status, versi, statusSelisih: "MENUNGGU_PERSETUJUAN" };
        })
        .catch(galat),

    putuskanSelisih: (m) =>
      db
        .transaction(async (tx): Promise<HasilPascaKirim> => {
          const alasan = validasiAlasanCod(m.log.alasan);
          const t = await kunciPesanan(tx, m.invoiceId, m.versiSebelum);
          if (t.status !== "DITERBITKAN") {
            throw new GalatPascaKirim(
              "TIDAK_TERBUKA",
              "Pesanan ini sudah lunas atau dibatalkan. Muat ulang lalu periksa lagi.",
            );
          }
          const r = await tx.execute(sql`
            ${SELECT_SELISIH}
             WHERE s.invoice_id = ${m.invoiceId} AND s.status = 'MENUNGGU_PERSETUJUAN'
             FOR UPDATE OF s`);
          const s = r.rows[0] ? keSelisih(r.rows[0]) : null;
          if (s?.id !== m.selisihId) {
            throw new GalatPascaKirim(
              "TIDAK_ADA_SELISIH",
              "Tidak ada catatan selisih tunai yang menunggu untuk pesanan ini.",
            );
          }
          if (s.dicatatOlehId === m.log.adminId) {
            throw new GalatPascaKirim(
              "ADMIN_SAMA",
              "Selisih tunai harus diputus owner lain, bukan admin yang mencatatnya.",
            );
          }
          // Sisa bayar tidak berubah sejak dicatat (COD tanpa perubahan total; trigger juga mencocokkan).
          if (m.setuju && s.sisaBayarRp !== t.sisaBayarRp) {
            throw new GalatPascaKirim(
              "KONFLIK",
              "Sisa bayar pesanan berubah. Catat ulang selisihnya.",
            );
          }
          const status = m.setuju ? "DISETUJUI" : "DITOLAK";
          const u = await tx.execute(sql`
            UPDATE selisih_tunai_cod
               SET status = ${status}, diputus_oleh = ${m.log.adminId}, diputus_pada = clock_timestamp(),
                   alasan_putus = ${alasan}
             WHERE id = ${s.id} AND status = 'MENUNGGU_PERSETUJUAN'`);
          if (u.rowCount !== 1) throw new Error("selisih tunai berubah di dalam kunci");
          if (m.setuju) {
            const l = await tx.execute(sql`
              UPDATE invoice SET status = 'LUNAS', lunas_pada = clock_timestamp()
               WHERE id = ${m.invoiceId} AND status = 'DITERBITKAN' AND metode_bayar = 'COD'`);
            if (l.rowCount !== 1) throw new Error("invoice COD tidak DITERBITKAN di dalam kunci");
          }
          const versi = await naikVersi(tx, m.invoiceId);
          await catatLog(
            tx,
            { ...m.log, alasan },
            { jenis: "selisih_tunai_cod", id: s.id },
            { status: "MENUNGGU_PERSETUJUAN", versi: t.versi },
            { status, invoiceId: m.invoiceId },
            {
              jenis: m.setuju ? "COD_SELISIH_DISETUJUI" : "COD_SELISIH_DITOLAK",
              invoiceId: m.invoiceId,
              data: {
                selisihId: s.id,
                pencatatId: s.dicatatOlehId,
                selisihRp: s.selisihRp,
                jenis: s.jenis,
              },
            },
          );
          return {
            statusInvoice: m.setuju ? "LUNAS" : "DITERBITKAN",
            versi,
            statusSelisih: status,
          };
        })
        .catch(galat),
  };
}

// ---------- IND-08: slot batal berisi pesanan individu (dipanggil di dalam transaksi batalkanSlot) ----------

export interface HasilBatalSlotIndividu {
  /** Pesanan DITERBITKAN yang dibatalkan (COD / Xendit belum bayar). */
  readonly dibatalkan: number;
  /** Pesanan Xendit LUNAS yang dananya dikembalikan ke saldo. */
  readonly direfund: number;
  /** Σ SALDO_BALIK + REFUND yang benar-benar dikredit transaksi ini. */
  readonly danaKembaliRp: number;
  /** Pesanan yang dananya ditahan (akun pembayar tidak aktif) → tinjauan DANA_DITAHAN. */
  readonly danaDitahan: number;
}

/**
 * IND-08 (keputusan.md §17 sementara): semua pesanan individu di slot yang sedang dibatalkan. Pemanggil WAJIB sudah
 * memegang `slot_kirim` slot itu FOR UPDATE (pesanan baru tidak bisa masuk; jadwal ulang ke/dari slot menunggu).
 * Halangan (pesanan sudah dipaketkan, catatan tunai menunggu, pembayaran ditinjau) → GalatRepoAdmin DITOLAK dan
 * seluruh pembatalan slot dibatalkan (rollback). Idempoten: pesanan yang sudah ditandai batal / final dilewati;
 * kunci ledger & WA deterministik.
 */
export async function batalkanPesananIndividuSlotDalamTx(
  tx: Tx,
  m: { readonly slotId: string; readonly sekarang: Date },
): Promise<HasilBatalSlotIndividu> {
  const kosong = { dibatalkan: 0, direfund: 0, danaKembaliRp: 0, danaDitahan: 0 };
  const calon = await tx.execute<{ invoice_id: string }>(sql`
    SELECT invoice_id FROM pesanan_individu WHERE slot_kirim_id = ${m.slotId} ORDER BY invoice_id`);
  const ids = calon.rows.map((r) => r.invoice_id);
  if (ids.length === 0) return kosong;
  // Posisi "stok SKU": reservasi semua pesanan (urut id) → invoice (urut id) → pesanan_individu → pembayaran.
  await tx.execute(sql`
    SELECT r.id FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
     WHERE b.invoice_id IN (${daftarUuid(ids)}) ORDER BY r.id FOR UPDATE OF r`);
  const inv = await tx.execute<{
    id: string;
    status: string;
    metode_bayar: string;
    total_rp: string;
    pembayar_akun_id: string;
  }>(sql`
    SELECT id, status, metode_bayar, total_rp::text AS total_rp, pembayar_akun_id
      FROM invoice WHERE id IN (${daftarUuid(ids)}) ORDER BY id FOR UPDATE`);
  const pes = await tx.execute<{
    invoice_id: string;
    slot_kirim_id: string;
    dibatalkan_pada: Date | string | null;
  }>(sql`
    SELECT invoice_id, slot_kirim_id, dibatalkan_pada FROM pesanan_individu
     WHERE invoice_id IN (${daftarUuid(ids)}) ORDER BY invoice_id FOR UPDATE`);
  const bayar = await tx.execute<{
    id: string;
    invoice_id: string;
    status: string;
    xendit_ref: string | null;
  }>(sql`
    SELECT id, invoice_id, status, xendit_ref FROM pembayaran
     WHERE invoice_id IN (${daftarUuid(ids)}) ORDER BY id FOR UPDATE`);
  const fakta = await tx.execute<{ invoice_id: string; paket: boolean; tunai: boolean }>(sql`
    SELECT x.id AS invoice_id,
           EXISTS (SELECT 1 FROM paket p WHERE p.invoice_id = x.id) AS paket,
           (EXISTS (SELECT 1 FROM konfirmasi_tunai_cod k WHERE k.invoice_id = x.id
                     AND k.status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI'))
            OR EXISTS (SELECT 1 FROM selisih_tunai_cod s WHERE s.invoice_id = x.id
                        AND s.status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI'))) AS tunai
      FROM unnest(${sql`ARRAY[${daftarUuid(ids)}]`}) AS x(id)`);
  const peta = new Map(fakta.rows.map((f) => [f.invoice_id, f]));
  const pesanan = new Map(pes.rows.map((p) => [p.invoice_id, p]));

  interface Rencana {
    id: string;
    akun: string;
    total: number;
    aksi: AksiBatalSlotIndividu;
  }
  const rencana: Rencana[] = [];
  for (const i of inv.rows) {
    const p = pesanan.get(i.id);
    // Jadwal ulang yang commit lebih dulu memindahkan pesanan keluar dari slot ini → bukan urusan slot ini.
    if (p?.slot_kirim_id !== m.slotId) continue;
    const f = peta.get(i.id);
    const aksi = aksiBatalSlotIndividu({
      metodeBayar: i.metode_bayar,
      statusInvoice: i.status,
      dibatalkan: p.dibatalkan_pada !== null,
      adaPaket: f?.paket === true,
      adaKonfirmasiAtauSelisihHidup: f?.tunai === true,
      adaPembayaranTinjauan: bayar.rows.some(
        (b) => b.invoice_id === i.id && b.status === "NOMINAL_TIDAK_COCOK",
      ),
    });
    if (aksi.jenis === "HALANGAN") {
      throw new GalatRepoAdmin("DITOLAK", PESAN_HALANGAN_BATAL_SLOT_INDIVIDU[aksi.kode]);
    }
    if (aksi.jenis !== "LEWATI") {
      rencana.push({ id: i.id, akun: i.pembayar_akun_id, total: Number(i.total_rp), aksi });
    }
  }
  if (rencana.length === 0) return kosong;

  // Efek status (sebelum akun/akun_saldo, urutan R2 sama dengan job TTL).
  for (const r of rencana) {
    if (r.aksi.jenis === "BATALKAN") {
      for (const b of bayar.rows.filter((x) => x.invoice_id === r.id && x.status === "MENUNGGU")) {
        const u = await tx.execute(sql`
          UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = ${b.id} AND status = 'MENUNGGU'`);
        if (u.rowCount !== 1) throw new Error("pembayaran berubah di dalam kunci");
        // Tagihan gateway ditutup di luar transaksi oleh rekonsiliasi (X-05); terbayar belakangan →
        // LUNAS_TERLAMBAT + BAYAR_TERLAMBAT ke saldo (FP-09).
        await tx
          .insert(outbox)
          .values({
            jenis: "BATAL_PEMBAYARAN_XENDIT",
            kunciIdempotensi: kunciBatalXendit(b.id, b.xendit_ref ?? "tanpa-ref"),
            payload: { pembayaranId: b.id, xenditRef: b.xendit_ref, alasan: "SLOT_BATAL" },
            kirimSetelah: m.sekarang,
          })
          .onConflictDoNothing({ target: outbox.kunciIdempotensi });
      }
      const u = await tx.execute(sql`
        UPDATE invoice SET status = 'DIBATALKAN' WHERE id = ${r.id} AND status = 'DITERBITKAN'`);
      if (u.rowCount !== 1) throw new Error("invoice tidak DITERBITKAN di dalam kunci");
    }
    await tx.execute(sql`
      UPDATE pesanan_individu
         SET dibatalkan_pada = ${m.sekarang}, alasan_batal = 'SLOT_BATAL', versi = versi + 1, diubah_pada = now()
       WHERE invoice_id = ${r.id} AND dibatalkan_pada IS NULL`);
    await tx.execute(sql`
      UPDATE reservasi_stok SET status = 'DILEPAS', selesai_pada = ${m.sekarang}
       WHERE status = 'AKTIF'
         AND baris_invoice_id IN (SELECT id FROM baris_invoice WHERE invoice_id = ${r.id})`);
  }
  await kunciLedgerBatch(tx, {
    invoiceIds: rencana.map((r) => r.id),
    akunIds: rencana.map((r) => r.akun),
  });
  let dibatalkan = 0;
  let direfund = 0;
  let danaKembaliRp = 0;
  let danaDitahan = 0;
  for (const r of rencana) {
    let danaRp = 0;
    let ditahan: string | null = null;
    if (r.aksi.jenis === "BATALKAN") {
      dibatalkan++;
      const sb = await kembalikanSaldoInvoice(tx, { invoiceId: r.id });
      if (sb.ok) danaRp = sb.jumlahRp;
      else ditahan = sb.kode;
    } else {
      direfund++;
      const k = await tx.execute<{ n: string }>(sql`
        SELECT COALESCE(sum(jumlah_rp), 0)::text AS n FROM ledger_saldo
         WHERE invoice_id = ${r.id} AND jenis IN ('REFUND', 'REFUND_ONGKIR', 'SELISIH_HARGA')`);
      const nominal = nominalRefundSlotBatalIndividu(r.total, Number(k.rows[0]?.n ?? "0"));
      if (nominal > 0) {
        const h = await kredit(tx, {
          akunId: r.akun,
          jumlahRp: nominal,
          sumber: {
            jenis: "REFUND",
            alasan: "SLOT_BATAL_INDIVIDU",
            invoiceId: r.id,
            slotId: m.slotId,
          },
        });
        if (h.ok) danaRp = h.jumlahRp;
        else ditahan = h.kode;
      }
    }
    if (ditahan) {
      danaDitahan++;
      await tx
        .insert(antreanTinjauan)
        .values({
          jenis: "DANA_DITAHAN",
          entitasJenis: "invoice",
          entitasId: r.id,
          data: {
            jenis: r.aksi.jenis === "BATALKAN" ? "SALDO_BALIK" : "REFUND",
            kode: ditahan,
            sumber: "SLOT_BATAL",
            slotId: m.slotId,
          },
        })
        .onConflictDoNothing();
    }
    danaKembaliRp += danaRp;
    await tx
      .insert(outbox)
      .values({
        jenis: "WA",
        kunciIdempotensi: kunciWaIndividuSlotBatal(r.id, r.akun),
        payload: payloadWaIndividu({
          template: templateWaSlotBatalIndividu(danaRp),
          peristiwa: "PESANAN_INDIVIDU_SLOT_BATAL",
          akunId: r.akun,
          ref: { jenis: "invoice", id: r.id },
          invoiceId: r.id,
          nominalRp: danaRp,
        }),
        kirimSetelah: m.sekarang,
        kedaluwarsaPesan: new Date(m.sekarang.getTime() + 72 * 3_600_000),
      })
      .onConflictDoNothing({ target: outbox.kunciIdempotensi });
    await tx.insert(logAudit).values({
      jenis: "INDIVIDU_SLOT_BATAL",
      aktor: "ADMIN",
      refJenis: "invoice",
      refId: r.id,
      data: { slotId: m.slotId, aksi: r.aksi.jenis, danaRp, ditahan },
    });
  }
  return { dibatalkan, direfund, danaKembaliRp, danaDitahan };
}
