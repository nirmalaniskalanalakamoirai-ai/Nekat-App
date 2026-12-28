// Repositori operasi pembayaran admin (T-065; docs/spec/T-065-operasi-pembayaran.md, pembayaran.md §6.2, §8, §11).
// Keputusan §17 (DIPUTUSKAN 2026-12-24, sementara): TT-04/AG-02 "tutup tagihan" four-eyes atas tinjauan
// NOMINAL_TIDAK_COCOK; AG-03 pelepasan DANA_DITAHAN four-eyes setelah akun AKTIF dengan kunci ledger yang sama.
// K-58: tidak pernah otomatis LUNAS; dana ke saldo lewat KOREKSI_ADMIN four-eyes (pengaju koreksi = admin A,
// penyetuju = admin B, ditulis saat keputusan, kunci `koreksi:{pengajuan_koreksi_id}`).
//
// Alur: admin A `ajukan` (alasan, TOTP, versi tinjauan) → baris `pengajuan_tinjauan` MENUNGGU_PERSETUJUAN;
// admin B (≠ A, CHECK DB) `putuskan` → DISETUJUI (efek uang di transaksi yang sama) atau DITOLAK (tanpa uang).
// Semua tindakan menaikkan `antrean_tinjauan.versi` dan menulis log_admin + log_audit di transaksi yang sama.
//
// URUTAN KUNCI (pembayaran.md §3.5; tabel baru T-065 ditempatkan SETELAH pembayaran, SEBELUM akun):
//   tutup tagihan disetujui: grup → peserta invoice (urut id) → invoice → pembayaran invoice (urut id)
//     → antrean_tinjauan → pengajuan_tinjauan → admin (FOR SHARE, urut id; koreksi) → akun → akun_saldo
//   lepas dana disetujui: [grup → peserta] → invoice → [pembayaran] → antrean_tinjauan → pengajuan_tinjauan
//     → admin (FOR SHARE) → akun → akun_saldo (di dalam `kredit` / `kembalikanSaldoInvoice`)
//   ajukan / tolak: antrean_tinjauan → pengajuan_tinjauan saja (tanpa uang; data sumber dibaca tanpa kunci dan
//     diperiksa ulang di bawah kunci saat disetujui).
import {
  alasanKoreksiOperasi,
  bacaDataNominal,
  BASI_WA_INDIVIDU_JAM,
  BASI_WA_INDIVIDU_TERLAMBAT_JAM,
  cekBolehTerimaNominal,
  GalatOperasiPembayaran,
  GalatSaldo,
  hitungTutupTagihan,
  KODE_KONFLIK_OPERASI,
  kunciWaIndividuPembayaran,
  kunciWaIndividuTerlambat,
  payloadWaIndividu,
  validasiAlasanOperasi,
  type DataNominalTidakCocok,
  type TindakanPengajuanTinjauan,
  type TindakanTutupTagihan,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { logAdmin, logAudit, outbox } from "../skema/index.js";
import { GalatRepoAdmin, type KonteksLog } from "./admin-katalog.js";
import {
  kunciBatalXendit,
  sisipkanOutboxWa,
  STATUS_PESERTA_SUDAH_BAYAR,
} from "./konfirmasi-pembayaran.js";
import {
  ajukanKoreksiSaldo,
  kembalikanSaldoInvoice,
  kredit,
  putuskanKoreksiSaldo,
  type Tx,
} from "./ledger-saldo.js";

const JAM_MS = 3_600_000;
const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type KelompokOperasi = "TUTUP_TAGIHAN" | "LEPAS_DANA";

const TINDAKAN_KELOMPOK: Readonly<Record<KelompokOperasi, readonly TindakanPengajuanTinjauan[]>> = {
  TUTUP_TAGIHAN: ["TERIMA_NOMINAL", "KEMBALIKAN_KE_SALDO"],
  LEPAS_DANA: ["LEPAS_DANA"],
};

/** CUTOFF (T-070, CO-05/L-02): kredit cut-off peserta berakun tidak aktif, rinciannya di `kredit_tertahan`. */
export type SumberDanaDitahan = "GRUP_BATAL" | "BAYAR_TERLAMBAT" | "SALDO_BALIK" | "CUTOFF";

export interface PengajuanTinjauanAdmin {
  readonly id: string;
  readonly tindakan: TindakanPengajuanTinjauan;
  readonly jumlahRp: number;
  readonly status: string;
  readonly diajukanOlehId: string;
  readonly diajukanOlehNama: string | null;
  readonly diajukanPada: Date;
  readonly alasanAjukan: string;
  readonly diputusOlehNama: string | null;
  readonly diputusPada: Date | null;
  readonly alasanPutus: string | null;
}

/** Rencana satu tindakan (pratinjau panel; server menghitung ulang di bawah kunci saat disetujui). */
export interface RencanaTindakan {
  readonly boleh: boolean;
  readonly jumlahSaldoRp: number | null;
  readonly alasanTidakBoleh: string | null;
}

/** Detail operasi untuk satu tinjauan NOMINAL_TIDAK_COCOK / DANA_DITAHAN. Tanpa PII pembeli. */
export interface DetailOperasiTinjauan {
  readonly tinjauan: {
    readonly id: string;
    readonly jenis: string;
    readonly entitasJenis: string;
    readonly status: string;
    readonly versi: string;
    readonly dibuatPada: Date;
    readonly catatan: string | null;
  };
  readonly invoice: {
    readonly id: string;
    readonly nomor: string;
    readonly status: string;
    readonly jenisPesanan: string;
    readonly totalRp: number;
    readonly sisaBayarRp: number;
    readonly kedaluwarsaPada: Date | null;
    readonly grup: { readonly id: string; readonly kode: string; readonly status: string } | null;
  } | null;
  readonly pembayaran: {
    readonly id: string;
    readonly status: string;
    readonly metode: string;
    readonly jumlahRp: number;
    readonly paidAt: Date | null;
  } | null;
  readonly nominal: DataNominalTidakCocok | null;
  readonly dana: { readonly sumber: SumberDanaDitahan; readonly jumlahRp: number } | null;
  readonly statusAkunPembayar: string | null;
  readonly rencana: Partial<Record<TindakanPengajuanTinjauan, RencanaTindakan>>;
  readonly pengajuan: readonly PengajuanTinjauanAdmin[];
  readonly menunggu: PengajuanTinjauanAdmin | null;
}

export interface HasilOperasi {
  readonly pengajuanId: string;
  readonly status: string;
  readonly versi: string;
  readonly jumlahSaldoRp: number;
  readonly statusTinjauan: string;
  readonly statusInvoice?: string;
  readonly statusPembayaran?: string;
}

export interface RepoOperasiPembayaran {
  detail(tinjauanId: string): Promise<DetailOperasiTinjauan | null>;
  /** Admin A mengajukan. `jumlahDiterimaRp` (tutup tagihan) = konfirmasi nominal dari dasbor Xendit. */
  ajukan(m: {
    readonly tinjauanId: string;
    readonly versiSebelum: string;
    readonly tindakan: TindakanPengajuanTinjauan;
    readonly jumlahDiterimaRp?: number;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<HasilOperasi>;
  /** Admin B (≠ A) memutus pengajuan yang menunggu. */
  putuskan(m: {
    readonly tinjauanId: string;
    readonly kelompok: KelompokOperasi;
    readonly pengajuanId: string;
    readonly versiSebelum: string;
    readonly setuju: boolean;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<HasilOperasi>;
}

// ---- util ----

const tgl = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;
const angka = (v: unknown): number => Number(v);

function constraintPg(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && e && typeof e === "object"; i++) {
    const c = (e as { constraint?: unknown }).constraint;
    if (typeof c === "string") return c;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

function galat(e: unknown): never {
  if (e instanceof GalatOperasiPembayaran) {
    throw new GalatRepoAdmin(
      KODE_KONFLIK_OPERASI.includes(e.kode) ? "KONFLIK" : "DITOLAK",
      e.message,
    );
  }
  if (e instanceof GalatSaldo) {
    // Pagar ledger (mis. batas koreksi konfigurasi, SALDO_KURANG): ditolak tanpa efek (transaksi rollback).
    throw new GalatRepoAdmin("DITOLAK", `Ditolak pagar saldo (${e.kode}). Tidak ada yang berubah.`);
  }
  const c = constraintPg(e);
  if (c === "pengajuan_tinjauan_satu_hidup_uk") {
    throw new GalatRepoAdmin("KONFLIK", "Sudah ada pengajuan untuk tinjauan ini. Muat ulang.");
  }
  if (c === "pengajuan_tinjauan_four_eyes") {
    throw new GalatRepoAdmin("DITOLAK", "Pengajuan harus diputus admin lain, bukan pengajunya.");
  }
  throw e;
}

const SELECT_PENGAJUAN = sql`
  SELECT pt.id, pt.tindakan, pt.jumlah_rp::text AS jumlah_rp, pt.status, pt.diajukan_oleh, a1.nama AS aju_nama,
         pt.diajukan_pada, pt.alasan_ajukan, a2.nama AS putus_nama, pt.diputus_pada, pt.alasan_putus
    FROM pengajuan_tinjauan pt
    LEFT JOIN admin a1 ON a1.id = pt.diajukan_oleh
    LEFT JOIN admin a2 ON a2.id = pt.diputus_oleh`;

function kePengajuan(r: Record<string, unknown>): PengajuanTinjauanAdmin {
  return {
    id: String(r["id"]),
    tindakan: String(r["tindakan"]) as TindakanPengajuanTinjauan,
    jumlahRp: angka(r["jumlah_rp"]),
    status: String(r["status"]),
    diajukanOlehId: String(r["diajukan_oleh"]),
    diajukanOlehNama: (r["aju_nama"] as string | null) ?? null,
    diajukanPada: tgl(r["diajukan_pada"]) ?? new Date(0),
    alasanAjukan: String(r["alasan_ajukan"]),
    diputusOlehNama: (r["putus_nama"] as string | null) ?? null,
    diputusPada: tgl(r["diputus_pada"]),
    alasanPutus: (r["alasan_putus"] as string | null) ?? null,
  };
}

interface BarisTinjauan {
  readonly id: string;
  readonly jenis: string;
  readonly entitasJenis: string;
  readonly entitasId: string;
  readonly status: string;
  readonly versi: string;
  readonly data: Record<string, unknown> | null;
  readonly dibuatPada: Date;
  readonly catatan: string | null;
}

async function bacaTinjauan(q: Db | Tx, id: string, kunci: boolean): Promise<BarisTinjauan | null> {
  const r = await q.execute(sql`
    SELECT id, jenis, entitas_jenis, entitas_id, status, versi::text AS versi, data, dibuat_pada, catatan
      FROM antrean_tinjauan WHERE id = ${id} ${kunci ? sql`FOR UPDATE` : sql``}`);
  const b = r.rows[0];
  if (!b) return null;
  return {
    id: String(b["id"]),
    jenis: String(b["jenis"]),
    entitasJenis: String(b["entitas_jenis"]),
    entitasId: String(b["entitas_id"]),
    status: String(b["status"]),
    versi: String(b["versi"]),
    data: (b["data"] as Record<string, unknown> | null) ?? null,
    dibuatPada: tgl(b["dibuat_pada"]) ?? new Date(0),
    catatan: (b["catatan"] as string | null) ?? null,
  };
}

function wajibTerbuka(t: BarisTinjauan | null, versiSebelum: string): BarisTinjauan {
  if (!t) throw new GalatRepoAdmin("TIDAK_ADA", "Tinjauan tidak ditemukan.");
  if (t.versi !== versiSebelum) {
    throw new GalatOperasiPembayaran(
      "KONFLIK",
      "Tinjauan ini sudah berubah. Muat ulang lalu periksa lagi.",
    );
  }
  if (t.status !== "TERBUKA") {
    throw new GalatOperasiPembayaran("TIDAK_TERBUKA", "Tinjauan ini sudah selesai. Muat ulang.");
  }
  return t;
}

async function naikVersiTinjauan(
  tx: Tx,
  id: string,
  tutup: { readonly adminId: string; readonly catatan: string } | null,
): Promise<string> {
  const r = await tx.execute<{ versi: string }>(sql`
    UPDATE antrean_tinjauan
       SET versi = versi + 1, diubah_pada = now()
           ${tutup ? sql`, status = 'SELESAI', ditangani_oleh = ${tutup.adminId}, catatan = ${tutup.catatan}, selesai_pada = clock_timestamp()` : sql``}
     WHERE id = ${id} AND status = 'TERBUKA'
    RETURNING versi::text AS versi`);
  const v = r.rows[0]?.versi;
  if (v === undefined) throw new Error("tinjauan berubah di dalam kunci");
  return v;
}

// ---- Sumber data (tanpa kunci untuk detail/ajukan; dengan kunci saat disetujui) ----

interface InfoPembayaran {
  readonly id: string;
  readonly invoiceId: string;
  readonly status: string;
  readonly metode: string;
  readonly jumlahRp: number;
  readonly paidAt: Date | null;
  readonly xenditRef: string | null;
}

interface InfoInvoice {
  readonly id: string;
  readonly nomor: string;
  readonly status: string;
  readonly jenisPesanan: string;
  readonly grupId: string | null;
  readonly pembayarAkunId: string;
  readonly totalRp: number;
  readonly saldoDipakaiRp: number;
  readonly sisaBayarRp: number;
  readonly kedaluwarsaPada: Date | null;
}

async function bacaPembayaran(q: Db | Tx, id: string): Promise<InfoPembayaran | null> {
  const r = await q.execute(sql`
    SELECT id, invoice_id, status, metode, jumlah_rp::text AS jumlah_rp, paid_at_gateway, xendit_ref
      FROM pembayaran WHERE id = ${id}`);
  const b = r.rows[0];
  if (!b) return null;
  return {
    id: String(b["id"]),
    invoiceId: String(b["invoice_id"]),
    status: String(b["status"]),
    metode: String(b["metode"]),
    jumlahRp: angka(b["jumlah_rp"]),
    paidAt: tgl(b["paid_at_gateway"]),
    xenditRef: (b["xendit_ref"] as string | null) ?? null,
  };
}

async function bacaInvoice(q: Db | Tx, id: string, kunci: boolean): Promise<InfoInvoice | null> {
  const r = await q.execute(sql`
    SELECT id, nomor, status, jenis_pesanan, grup_id, pembayar_akun_id, total_rp::text AS total_rp,
           saldo_dipakai_rp::text AS saldo_dipakai_rp, sisa_bayar_rp::text AS sisa_bayar_rp, kedaluwarsa_pada
      FROM invoice WHERE id = ${id} ${kunci ? sql`FOR UPDATE` : sql``}`);
  const b = r.rows[0];
  if (!b) return null;
  return {
    id: String(b["id"]),
    nomor: String(b["nomor"]),
    status: String(b["status"]),
    jenisPesanan: String(b["jenis_pesanan"]),
    grupId: (b["grup_id"] as string | null) ?? null,
    pembayarAkunId: String(b["pembayar_akun_id"]),
    totalRp: angka(b["total_rp"]),
    saldoDipakaiRp: angka(b["saldo_dipakai_rp"]),
    sisaBayarRp: angka(b["sisa_bayar_rp"]),
    kedaluwarsaPada: tgl(b["kedaluwarsa_pada"]),
  };
}

async function statusAkun(q: Db | Tx, akunId: string, kunci: boolean): Promise<string | null> {
  const r = await q.execute<{ status: string }>(sql`
    SELECT status FROM akun WHERE id = ${akunId} ${kunci ? sql`FOR SHARE` : sql``}`);
  return r.rows[0]?.status ?? null;
}

/** Status grup & peserta aktif invoice (tanpa kunci; versi terkunci dibaca di `kunciTutupTagihan`). */
async function kondisiGrup(
  q: Db | Tx,
  inv: InfoInvoice,
): Promise<{ grupMenerimaBayar: boolean; pesertaMenungguBayar: boolean }> {
  if (inv.grupId === null) return { grupMenerimaBayar: true, pesertaMenungguBayar: true };
  const r = await q.execute<{ status: string; menunggu: boolean }>(sql`
    SELECT g.status,
           (EXISTS (SELECT 1 FROM invoice_peserta ip WHERE ip.invoice_id = ${inv.id} AND ip.aktif)
            AND NOT EXISTS (SELECT 1 FROM invoice_peserta ip JOIN peserta_grup p ON p.id = ip.peserta_id
                             WHERE ip.invoice_id = ${inv.id} AND ip.aktif AND p.status <> 'MENUNGGU_BAYAR'))
             AS menunggu
      FROM grup g WHERE g.id = ${inv.grupId}`);
  const b = r.rows[0];
  return {
    grupMenerimaBayar: b?.status === "TAGIHAN_TERBIT",
    pesertaMenungguBayar: b?.menunggu === true,
  };
}

interface SumberDana {
  readonly sumber: SumberDanaDitahan;
  readonly jumlahRp: number;
  readonly invoiceId: string;
  readonly akunId: string;
  readonly pesertaId?: string;
  readonly grupId?: string;
  readonly pembayaranId?: string;
  /** CUTOFF: akun peserta (wajib AKTIF juga saat dilepas, CO-05). */
  readonly akunPesertaId?: string;
}

/** DANA_DITAHAN → sumber kredit yang tertahan (F-10). Bentuk lain → SUMBER_TIDAK_DIKENAL. */
async function sumberDana(q: Db | Tx, t: BarisTinjauan): Promise<SumberDana> {
  const tidakDikenal = () =>
    new GalatOperasiPembayaran(
      "SUMBER_TIDAK_DIKENAL",
      "Sumber dana ditahan ini belum didukung panel. Hubungi tim teknis.",
    );
  if (t.entitasJenis === "peserta_grup" && t.data?.["alasan"] === "CUTOFF") {
    // T-070 CO-05/L-02: Σ rincian `kredit_tertahan` yang belum dilepas WAJIB = `kredit_tertahan_rp` peserta.
    const r = await q.execute(sql`
      SELECT p.id, p.grup_id, p.akun_id, p.dana_ditahan, p.kredit_tertahan_rp::text AS kredit,
             i.id AS invoice_id, i.pembayar_akun_id,
             (SELECT COALESCE(sum(k.jumlah_rp), 0)::text FROM kredit_tertahan k
               WHERE k.peserta_id = p.id AND k.invoice_id = i.id AND k.dilepas_pada IS NULL) AS rinci,
             (SELECT count(*)::int FROM kredit_tertahan k
               WHERE k.peserta_id = p.id AND k.dilepas_pada IS NULL AND k.invoice_id <> i.id) AS lain
        FROM peserta_grup p
        -- Deterministik: invoice dari rincian BELUM dilepas yang paling awal (rincian invoice lain → kolom lain > 0).
        JOIN LATERAL (SELECT k.invoice_id FROM kredit_tertahan k
                       WHERE k.peserta_id = p.id AND k.dilepas_pada IS NULL
                       ORDER BY k.id LIMIT 1) kt ON true
        JOIN invoice i ON i.id = kt.invoice_id
       WHERE p.id = ${t.entitasId}`);
    const b = r.rows[0];
    if (b?.["dana_ditahan"] !== true) {
      throw new GalatOperasiPembayaran(
        "KONFLIK",
        "Peserta ini sudah tidak berstatus dana ditahan.",
      );
    }
    const jumlah = angka(b["kredit"]);
    if (jumlah <= 0 || angka(b["rinci"]) !== jumlah || Number(b["lain"]) !== 0) {
      throw new GalatOperasiPembayaran(
        "KONFLIK",
        "Rincian dana ditahan tidak cocok. Hubungi tim teknis.",
      );
    }
    return {
      sumber: "CUTOFF",
      jumlahRp: jumlah,
      invoiceId: String(b["invoice_id"]),
      akunId: String(b["pembayar_akun_id"]),
      pesertaId: String(b["id"]),
      grupId: String(b["grup_id"]),
      akunPesertaId: String(b["akun_id"]),
    };
  }
  if (t.entitasJenis === "peserta_grup") {
    if (t.data?.["alasan"] !== "GRUP_BATAL") throw tidakDikenal();
    // Reviewer #4: invoice dari data tinjauan (ditulis cut-off) diutamakan; tanpa itu → tautan aktif.
    const invData = t.data["invoiceId"];
    const invoiceData = typeof invData === "string" && POLA_UUID.test(invData) ? invData : null;
    const r = await q.execute(sql`
      SELECT p.id, p.grup_id, p.status, p.kredit_tertahan_rp::text AS kredit, ip.invoice_id, i.pembayar_akun_id
        FROM peserta_grup p
        JOIN invoice_peserta ip ON ip.peserta_id = p.id
         AND ${invoiceData === null ? sql`ip.aktif` : sql`ip.invoice_id = ${invoiceData}`}
        JOIN invoice i ON i.id = ip.invoice_id
       WHERE p.id = ${t.entitasId}`);
    const b = r.rows[0];
    if (b?.["status"] !== "DANA_DITAHAN") {
      throw new GalatOperasiPembayaran(
        "KONFLIK",
        "Peserta ini sudah tidak berstatus dana ditahan.",
      );
    }
    return {
      sumber: "GRUP_BATAL",
      jumlahRp: angka(b["kredit"]),
      invoiceId: String(b["invoice_id"]),
      akunId: String(b["pembayar_akun_id"]),
      pesertaId: String(b["id"]),
      grupId: String(b["grup_id"]),
    };
  }
  if (t.entitasJenis === "pembayaran") {
    if (t.data?.["jenis"] !== "BAYAR_TERLAMBAT") throw tidakDikenal();
    const p = await bacaPembayaran(q, t.entitasId);
    if (p?.status !== "LUNAS_TERLAMBAT") throw tidakDikenal();
    // Audit O-1: pembayaran yang dananya sudah diselesaikan lewat tutup tagihan (pengajuan DISETUJUI pada
    // tinjauan lain / kredit KOREKSI_ADMIN darinya) tidak boleh dikredit lagi lewat baris DANA_DITAHAN.
    const sudah = await q.execute<{ ada: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM pengajuan_tinjauan pt JOIN antrean_tinjauan a ON a.id = pt.tinjauan_id
         WHERE a.entitas_jenis = 'pembayaran' AND a.entitas_id = ${p.id} AND a.id <> ${t.id}
           AND (pt.status = 'DISETUJUI'
                OR EXISTS (SELECT 1 FROM ledger_saldo l
                            WHERE l.jenis = 'KOREKSI_ADMIN' AND l.referensi_id = pt.pengajuan_koreksi_id))
      ) AS ada`);
    if (sudah.rows[0]?.ada === true) {
      throw new GalatOperasiPembayaran(
        "KONFLIK",
        "Dana pembayaran ini sudah diselesaikan lewat tutup tagihan; tidak bisa dilepas lagi.",
      );
    }
    const inv = await bacaInvoice(q, p.invoiceId, false);
    if (!inv) throw tidakDikenal();
    return {
      sumber: "BAYAR_TERLAMBAT",
      jumlahRp: p.jumlahRp,
      invoiceId: inv.id,
      akunId: inv.pembayarAkunId,
      pembayaranId: p.id,
    };
  }
  if (t.entitasJenis === "invoice") {
    if (t.data?.["jenis"] !== "SALDO_BALIK") throw tidakDikenal();
    const inv = await bacaInvoice(q, t.entitasId, false);
    if (!inv || !["KEDALUWARSA", "DIBATALKAN", "DIGANTI"].includes(inv.status)) {
      throw tidakDikenal();
    }
    return {
      sumber: "SALDO_BALIK",
      jumlahRp: inv.saldoDipakaiRp,
      invoiceId: inv.id,
      akunId: inv.pembayarAkunId,
    };
  }
  throw tidakDikenal();
}

/**
 * T-070 CO-05/L-02: tulis setiap rincian `kredit_tertahan` peserta ke ledger dengan sumber & kunci ASLI cut-off
 * (pembayaran.md §8.2: selisih:/refund_ongkir:/refund:…), tandai dilepas, lalu bersihkan flag peserta. A8 yang
 * ditahan (status DANA_DITAHAN) → DIREFUND; peserta yang barangnya dikirim tetap pada status pengirimannya.
 * Pemanggil sudah mengunci grup → peserta → invoice → akun (FOR SHARE).
 */
async function lepasKreditTertahanCutoff(tx: Tx, s: SumberDana, sekarang: Date): Promise<number> {
  const pesertaId = s.pesertaId ?? "";
  const grupId = s.grupId ?? "";
  const rinci = await tx.execute<{
    id: number;
    jenis: string;
    baris_invoice_id: string | null;
    job_cutoff_id: string | null;
    jumlah_rp: string;
  }>(sql`
    SELECT id, jenis, baris_invoice_id, job_cutoff_id, jumlah_rp::text AS jumlah_rp FROM kredit_tertahan
     WHERE peserta_id = ${pesertaId} AND invoice_id = ${s.invoiceId} AND dilepas_pada IS NULL
     ORDER BY id`);
  let dikredit = 0;
  for (const r of rinci.rows) {
    const jumlahRp = angka(r.jumlah_rp);
    const sumber: Parameters<typeof kredit>[1]["sumber"] =
      r.jenis === "SELISIH_HARGA"
        ? { jenis: "SELISIH_HARGA", invoiceId: s.invoiceId, grupId, pesertaId }
        : r.jenis === "REFUND_ONGKIR"
          ? { jenis: "REFUND_ONGKIR", invoiceId: s.invoiceId, pesertaId }
          : r.jenis === "REFUND_BIAYA_ADMIN_A8"
            ? {
                jenis: "REFUND",
                alasan: "BIAYA_ADMIN_A8",
                invoiceId: s.invoiceId,
                pesertaId,
                grupId,
              }
            : {
                jenis: "REFUND",
                alasan: "ALOKASI",
                barisInvoiceId: r.baris_invoice_id ?? "",
                jobCutoffId: r.job_cutoff_id ?? "",
              };
    const k = await kredit(tx, { akunId: s.akunId, jumlahRp, sumber });
    if (!k.ok) throw akunBelumAktif();
    if (!k.duplikat) dikredit += k.jumlahRp;
    await tx.execute(sql`
      UPDATE kredit_tertahan SET dilepas_pada = ${sekarang} WHERE id = ${r.id} AND dilepas_pada IS NULL`);
  }
  const u = await tx.execute(sql`
    UPDATE peserta_grup
       SET status = CASE WHEN status = 'DANA_DITAHAN' THEN 'DIREFUND' ELSE status END,
           dana_ditahan = false, kredit_tertahan_rp = 0, diubah_pada = ${sekarang}
     WHERE id = ${pesertaId} AND dana_ditahan AND kredit_tertahan_rp = ${s.jumlahRp}`);
  if (u.rowCount !== 1) throw new Error("peserta berubah di dalam kunci");
  return dikredit;
}

const akunBelumAktif = () =>
  new GalatOperasiPembayaran(
    "AKUN_BELUM_AKTIF",
    "Akun pembayar belum AKTIF. Dana hanya dilepas setelah akun aktif kembali (AG-03).",
  );

/** Tanpa kunci (pratinjau & ajukan): pembayar AKTIF; CUTOFF (CO-05) juga akun peserta AKTIF. */
async function wajibAkunSumberAktif(q: Db | Tx, s: SumberDana): Promise<void> {
  for (const a of [s.akunId, ...(s.akunPesertaId ? [s.akunPesertaId] : [])]) {
    if ((await statusAkun(q, a, false)) !== "AKTIF") throw akunBelumAktif();
  }
}

/** Rencana tutup tagihan dari data tanpa kunci (pratinjau & ajukan). */
async function rencanaTutup(
  q: Db | Tx,
  t: BarisTinjauan,
  tindakan: TindakanTutupTagihan,
): Promise<{ jumlahSaldoRp: number; nominal: DataNominalTidakCocok }> {
  if (t.jenis !== "NOMINAL_TIDAK_COCOK" || t.entitasJenis !== "pembayaran") {
    throw new GalatOperasiPembayaran(
      "TINDAKAN_TIDAK_SESUAI",
      "Tutup tagihan hanya untuk tinjauan nominal tidak cocok atas pembayaran.",
    );
  }
  const p = await bacaPembayaran(q, t.entitasId);
  if (p?.status !== "NOMINAL_TIDAK_COCOK") {
    throw new GalatOperasiPembayaran(
      "KONFLIK",
      "Pembayaran ini sudah tidak berstatus nominal tidak cocok. Muat ulang.",
    );
  }
  const nominal = bacaDataNominal(t.data);
  const { jumlahSaldoRp } = hitungTutupTagihan(nominal, p.jumlahRp, tindakan);
  const inv = await bacaInvoice(q, p.invoiceId, false);
  if (!inv) throw new Error("invoice pembayaran hilang");
  if (tindakan === "TERIMA_NOMINAL") {
    cekBolehTerimaNominal({
      invoiceStatus: inv.status,
      paidAt: p.paidAt,
      kedaluwarsaPada: inv.kedaluwarsaPada,
      ...(await kondisiGrup(q, inv)),
    });
  }
  if (jumlahSaldoRp > 0 && (await statusAkun(q, inv.pembayarAkunId, false)) !== "AKTIF") {
    throw new GalatOperasiPembayaran(
      "AKUN_BELUM_AKTIF",
      "Akun pembayar tidak AKTIF; dana tidak bisa masuk saldo sekarang. Selesaikan pembekuan akun dulu.",
    );
  }
  return { jumlahSaldoRp, nominal };
}

function rencanaAman(f: () => Promise<{ jumlahSaldoRp: number }>): Promise<RencanaTindakan> {
  return f().then(
    (r) => ({ boleh: true, jumlahSaldoRp: r.jumlahSaldoRp, alasanTidakBoleh: null }),
    (e: unknown) => {
      if (e instanceof GalatOperasiPembayaran) {
        return { boleh: false, jumlahSaldoRp: null, alasanTidakBoleh: e.message };
      }
      throw e;
    },
  );
}

async function catatLog(
  tx: Tx,
  log: KonteksLog & { readonly alasan: string },
  pengajuanId: string,
  sebelum: Record<string, unknown>,
  sesudah: Record<string, unknown>,
  jenisAudit: string,
  dataAudit: Record<string, unknown>,
): Promise<void> {
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis: "pengajuan_tinjauan",
    entitasId: pengajuanId,
    sebelum,
    sesudah,
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
  await tx.insert(logAudit).values({
    jenis: jenisAudit,
    aktor: "ADMIN",
    refJenis: "pengajuan_tinjauan",
    refId: pengajuanId,
    data: { adminId: log.adminId, ...dataAudit },
  });
}

/** Tutup pembayaran MENUNGGU lain milik invoice yang dilunasi (QR/VA hidup) + outbox batal Xendit (X-05). */
export async function tutupPembayaranHidupLain(
  tx: Tx,
  invoiceId: string,
  kecualiId: string | null,
  alasan: string,
  sekarang: Date,
): Promise<number> {
  const r = await tx.execute<{ id: string; xendit_ref: string | null }>(sql`
    UPDATE pembayaran SET status = 'KEDALUWARSA'
     WHERE invoice_id = ${invoiceId} AND status = 'MENUNGGU'
       ${kecualiId === null ? sql`` : sql`AND id <> ${kecualiId}`}
    RETURNING id, xendit_ref`);
  for (const p of r.rows) {
    await tx
      .insert(outbox)
      .values({
        jenis: "BATAL_PEMBAYARAN_XENDIT",
        kunciIdempotensi: kunciBatalXendit(p.id, p.xendit_ref ?? "tanpa-ref"),
        payload: { pembayaranId: p.id, xenditRef: p.xendit_ref, alasan },
        kirimSetelah: sekarang,
      })
      .onConflictDoNothing({ target: outbox.kunciIdempotensi });
  }
  return r.rows.length;
}

/** Peserta invoice grup → LUNAS + cache akun_lunas (sama dengan I3, konfirmasi-pembayaran.ts). */
export async function lunaskanPesertaGrup(
  tx: Tx,
  invoiceId: string,
  grupId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE peserta_grup p SET status = 'LUNAS'
      FROM invoice_peserta ip
     WHERE ip.peserta_id = p.id AND ip.invoice_id = ${invoiceId} AND ip.aktif AND p.status = 'MENUNGGU_BAYAR'`);
  await tx.execute(sql`
    UPDATE grup SET akun_lunas = (
      SELECT count(DISTINCT akun_id) FROM peserta_grup
       WHERE grup_id = ${grupId}
         AND status IN (${sql.join(
           STATUS_PESERTA_SUDAH_BAYAR.map((s) => sql`${s}`),
           sql`, `,
         )})
    ) WHERE id = ${grupId}`);
}

/** Kunci grup → peserta invoice (urut id) → invoice. Mengembalikan invoice terkunci. */
async function kunciGrupPesertaInvoice(tx: Tx, invoiceId: string): Promise<InfoInvoice> {
  const awal = await bacaInvoice(tx, invoiceId, false);
  if (!awal) throw new Error("invoice hilang");
  if (awal.grupId !== null) {
    await tx.execute(sql`SELECT id FROM grup WHERE id = ${awal.grupId} FOR UPDATE`);
    await tx.execute(sql`
      SELECT p.id FROM peserta_grup p JOIN invoice_peserta ip ON ip.peserta_id = p.id
       WHERE ip.invoice_id = ${invoiceId} AND ip.aktif ORDER BY p.id FOR UPDATE OF p`);
  }
  const inv = await bacaInvoice(tx, invoiceId, true);
  if (!inv) throw new Error("invoice hilang di dalam kunci");
  return inv;
}

async function kunciPengajuanMenunggu(
  tx: Tx,
  tinjauanId: string,
  pengajuanId: string,
  kelompok: KelompokOperasi,
  pemutus: string,
): Promise<PengajuanTinjauanAdmin> {
  const r = await tx.execute(sql`
    ${SELECT_PENGAJUAN}
     WHERE pt.tinjauan_id = ${tinjauanId} AND pt.status = 'MENUNGGU_PERSETUJUAN' FOR UPDATE OF pt`);
  const b = r.rows[0];
  const pj = b ? kePengajuan(b) : null;
  if (pj?.id !== pengajuanId || !TINDAKAN_KELOMPOK[kelompok].includes(pj.tindakan)) {
    throw new GalatOperasiPembayaran(
      "TIDAK_ADA_PENGAJUAN",
      "Tidak ada pengajuan yang menunggu untuk tinjauan ini. Muat ulang.",
    );
  }
  if (pj.diajukanOlehId === pemutus) {
    throw new GalatOperasiPembayaran(
      "ADMIN_SAMA",
      "Pengajuan harus diputus admin lain, bukan admin yang mengajukannya.",
    );
  }
  return pj;
}

async function tandaiPutus(
  tx: Tx,
  pengajuanId: string,
  status: "DISETUJUI" | "DITOLAK",
  adminId: string,
  alasan: string,
  pengajuanKoreksiId: string | null,
): Promise<void> {
  const r = await tx.execute(sql`
    UPDATE pengajuan_tinjauan
       SET status = ${status}, diputus_oleh = ${adminId}, diputus_pada = clock_timestamp(),
           alasan_putus = ${alasan}, pengajuan_koreksi_id = ${pengajuanKoreksiId}
     WHERE id = ${pengajuanId} AND status = 'MENUNGGU_PERSETUJUAN'`);
  if (r.rowCount !== 1) throw new Error("pengajuan berubah di dalam kunci");
}

// ---- Persetujuan per kelompok (di dalam transaksi, kunci urutan kepala berkas) ----

async function setujuiTutupTagihan(
  tx: Tx,
  t0: BarisTinjauan,
  m: Parameters<RepoOperasiPembayaran["putuskan"]>[0],
  alasan: string,
  sekarang: Date,
): Promise<HasilOperasi> {
  const p0 = await bacaPembayaran(tx, t0.entitasId);
  if (!p0) throw new GalatRepoAdmin("TIDAK_ADA", "Pembayaran tidak ditemukan.");
  const inv = await kunciGrupPesertaInvoice(tx, p0.invoiceId);
  // pembayaran invoice (urut id) FOR UPDATE.
  await tx.execute(
    sql`SELECT id FROM pembayaran WHERE invoice_id = ${inv.id} ORDER BY id FOR UPDATE`,
  );
  const p = await bacaPembayaran(tx, p0.id);
  if (!p) throw new Error("pembayaran hilang di dalam kunci");
  const t = wajibTerbuka(await bacaTinjauan(tx, m.tinjauanId, true), m.versiSebelum);
  const pj = await kunciPengajuanMenunggu(tx, t.id, m.pengajuanId, m.kelompok, m.log.adminId);
  const tindakan = pj.tindakan as TindakanTutupTagihan;

  if (p.status !== "NOMINAL_TIDAK_COCOK") {
    throw new GalatOperasiPembayaran(
      "KONFLIK",
      "Pembayaran ini sudah tidak berstatus nominal tidak cocok.",
    );
  }
  const nominal = bacaDataNominal(t.data);
  const { jumlahSaldoRp } = hitungTutupTagihan(nominal, p.jumlahRp, tindakan);
  if (jumlahSaldoRp !== pj.jumlahRp) {
    throw new GalatOperasiPembayaran(
      "KONFLIK",
      "Nominal berubah sejak diajukan. Tolak lalu ajukan ulang.",
    );
  }
  if (tindakan === "TERIMA_NOMINAL") {
    cekBolehTerimaNominal({
      invoiceStatus: inv.status,
      paidAt: p.paidAt,
      kedaluwarsaPada: inv.kedaluwarsaPada,
      ...(await kondisiGrup(tx, inv)),
    });
  }

  // K-58: kredit saldo lewat KOREKSI_ADMIN four-eyes (pengaju koreksi = admin A, penyetuju = admin B).
  let pengajuanKoreksiId: string | null = null;
  if (jumlahSaldoRp > 0) {
    // Posisi admin (FOR SHARE, urut id) sebelum akun: pengaju & pemutus koreksi.
    await tx.execute(sql`
      SELECT id FROM admin WHERE id IN (${pj.diajukanOlehId}, ${m.log.adminId}) ORDER BY id FOR SHARE`);
    const k = await ajukanKoreksiSaldo(tx, {
      akunId: inv.pembayarAkunId,
      jumlahRp: jumlahSaldoRp,
      alasan: alasanKoreksiOperasi(tindakan, inv.nomor, pj.alasanAjukan),
      adminId: pj.diajukanOlehId,
    });
    pengajuanKoreksiId = k.pengajuanId;
    // Posisi akun (FOR SHARE) setelah admin, sebelum akun_saldo.
    if ((await statusAkun(tx, inv.pembayarAkunId, true)) !== "AKTIF") {
      throw new GalatOperasiPembayaran(
        "AKUN_BELUM_AKTIF",
        "Akun pembayar tidak AKTIF; dana tidak bisa masuk saldo sekarang.",
      );
    }
  }
  // Pengajuan DISETUJUI dulu: trigger status akhir pembayaran mensyaratkannya.
  await tandaiPutus(tx, pj.id, "DISETUJUI", m.log.adminId, alasan, pengajuanKoreksiId);

  let statusInvoice = inv.status;
  let statusPembayaran: string;
  if (tindakan === "TERIMA_NOMINAL") {
    // I3 lewat admin: pembayaran & invoice LUNAS (lunas_pada = paid_at, F-11). QR/VA hidup lain ditutup.
    await tutupPembayaranHidupLain(tx, inv.id, p.id, "TUTUP_TAGIHAN", sekarang);
    const up = await tx.execute(sql`
      UPDATE pembayaran SET status = 'LUNAS' WHERE id = ${p.id} AND status = 'NOMINAL_TIDAK_COCOK'`);
    if (up.rowCount !== 1) throw new Error("pembayaran berubah di dalam kunci");
    const ui = await tx.execute(sql`
      UPDATE invoice SET status = 'LUNAS', lunas_pada = ${p.paidAt}
       WHERE id = ${inv.id} AND status = 'DITERBITKAN'`);
    if (ui.rowCount !== 1) throw new Error("invoice tidak DITERBITKAN di dalam kunci");
    statusInvoice = "LUNAS";
    statusPembayaran = "LUNAS";
    if (inv.grupId === null) {
      await tx.insert(logAudit).values({
        jenis: "PESANAN_INDIVIDU_LUNAS",
        aktor: "ADMIN",
        refJenis: "invoice",
        refId: inv.id,
        data: { pembayaranId: p.id, sumber: "TUTUP_TAGIHAN", pengajuanId: pj.id },
      });
      await tx
        .insert(outbox)
        .values({
          jenis: "WA",
          kunciIdempotensi: kunciWaIndividuPembayaran(p.id, inv.pembayarAkunId),
          payload: payloadWaIndividu({
            template: "individu_pembayaran_diterima",
            peristiwa: "PESANAN_INDIVIDU_LUNAS",
            akunId: inv.pembayarAkunId,
            ref: { jenis: "pembayaran", id: p.id },
            invoiceId: inv.id,
            nominalRp: nominal.jumlahGatewayRp,
          }),
          kirimSetelah: sekarang,
          kedaluwarsaPesan: new Date(sekarang.getTime() + BASI_WA_INDIVIDU_JAM * JAM_MS),
        })
        .onConflictDoNothing({ target: outbox.kunciIdempotensi });
    } else {
      await lunaskanPesertaGrup(tx, inv.id, inv.grupId);
      await sisipkanOutboxWa(tx, {
        template: "pembayaran_diterima",
        peristiwa: "TAGIHAN_LUNAS",
        pembayaranId: p.id,
        invoiceId: inv.id,
        grupId: inv.grupId,
        akunId: inv.pembayarAkunId,
        nominalRp: nominal.jumlahGatewayRp,
        sekarang,
        basiJam: 24,
      });
    }
  } else {
    // Uang diterima tetapi tidak melunasi tagihan (§4.2): seluruh nominal ke saldo; tagihan tetap DITERBITKAN
    // → pembeli bisa melunasinya dengan saldo (T-065 bayar-saldo) atau kedaluwarsa normal lewat J-01.
    const up = await tx.execute(sql`
      UPDATE pembayaran SET status = 'LUNAS_TERLAMBAT'
       WHERE id = ${p.id} AND status = 'NOMINAL_TIDAK_COCOK'`);
    if (up.rowCount !== 1) throw new Error("pembayaran berubah di dalam kunci");
    statusPembayaran = "LUNAS_TERLAMBAT";
  }
  if (pengajuanKoreksiId !== null) {
    await putuskanKoreksiSaldo(tx, {
      pengajuanId: pengajuanKoreksiId,
      hasil: "DISETUJUI",
      adminId: m.log.adminId,
      catatan: alasan,
      // Masa tahan pencairan K-34: konfigurasi belum ada (pencairan dikunci sampai H5).
      dapatDicairkanSejak: null,
    });
  }
  const versi = await naikVersiTinjauan(tx, t.id, { adminId: m.log.adminId, catatan: alasan });
  await catatLog(
    tx,
    m.log,
    pj.id,
    { status: "MENUNGGU_PERSETUJUAN", versiTinjauan: t.versi, statusPembayaran: p.status },
    { status: "DISETUJUI", tindakan, jumlahSaldoRp, statusInvoice, statusPembayaran },
    "TUTUP_TAGIHAN_DISETUJUI",
    {
      tinjauanId: t.id,
      pengajuId: pj.diajukanOlehId,
      tindakan,
      invoiceId: inv.id,
      pembayaranId: p.id,
      jumlahSaldoRp,
      pengajuanKoreksiId,
    },
  );
  return {
    pengajuanId: pj.id,
    status: "DISETUJUI",
    versi,
    jumlahSaldoRp,
    statusTinjauan: "SELESAI",
    statusInvoice,
    statusPembayaran,
  };
}

async function setujuiLepasDana(
  tx: Tx,
  t0: BarisTinjauan,
  m: Parameters<RepoOperasiPembayaran["putuskan"]>[0],
  alasan: string,
  sekarang: Date,
): Promise<HasilOperasi> {
  const s0 = await sumberDana(tx, t0);
  // Kunci sumber: [grup → peserta] → invoice → [pembayaran].
  if (s0.sumber === "GRUP_BATAL" || s0.sumber === "CUTOFF") {
    await tx.execute(sql`SELECT id FROM grup WHERE id = ${s0.grupId ?? null} FOR UPDATE`);
    await tx.execute(
      sql`SELECT id FROM peserta_grup WHERE id = ${s0.pesertaId ?? null} FOR UPDATE`,
    );
  }
  await bacaInvoice(tx, s0.invoiceId, true);
  if (s0.sumber === "BAYAR_TERLAMBAT") {
    await tx.execute(
      sql`SELECT id FROM pembayaran WHERE id = ${s0.pembayaranId ?? null} FOR SHARE`,
    );
  }
  const t = wajibTerbuka(await bacaTinjauan(tx, m.tinjauanId, true), m.versiSebelum);
  const pj = await kunciPengajuanMenunggu(tx, t.id, m.pengajuanId, m.kelompok, m.log.adminId);
  const s = await sumberDana(tx, t); // dibaca ulang di bawah kunci
  if (s.jumlahRp !== pj.jumlahRp || s.akunId !== s0.akunId) {
    throw new GalatOperasiPembayaran(
      "KONFLIK",
      "Nominal berubah sejak diajukan. Tolak lalu ajukan ulang.",
    );
  }
  // Pengaju & pemutus masih AKTIF (seperti koreksi saldo, reviewer #5); admin FOR SHARE urut id, sebelum akun.
  const ad = await tx.execute<{ id: string; status: string }>(sql`
    SELECT id, status FROM admin WHERE id IN (${pj.diajukanOlehId}, ${m.log.adminId})
     ORDER BY id FOR SHARE`);
  for (const a of [pj.diajukanOlehId, m.log.adminId]) {
    if (ad.rows.find((x) => x.id === a)?.status !== "AKTIF") {
      throw new GalatOperasiPembayaran(
        "KONFLIK",
        a === m.log.adminId
          ? "Admin pemutus tidak aktif."
          : "Admin pengaju sudah tidak aktif. Ajukan ulang.",
      );
    }
  }
  // AG-03: hanya setelah akun AKTIF kembali (akun FOR SHARE: pembekuan menunggu transaksi ini). CUTOFF (CO-05):
  // akun peserta juga wajib AKTIF; kedua akun dikunci FOR SHARE urut id.
  const akunWajib = [...new Set([s.akunId, ...(s.akunPesertaId ? [s.akunPesertaId] : [])])].sort();
  for (const a of akunWajib) {
    if ((await statusAkun(tx, a, true)) !== "AKTIF") throw akunBelumAktif();
  }
  await tandaiPutus(tx, pj.id, "DISETUJUI", m.log.adminId, alasan, null);

  let dikreditRp: number;
  if (s.sumber === "CUTOFF") {
    dikreditRp = await lepasKreditTertahanCutoff(tx, s, sekarang);
  } else if (s.sumber === "GRUP_BATAL") {
    const k = await kredit(tx, {
      akunId: s.akunId,
      jumlahRp: s.jumlahRp,
      sumber: {
        jenis: "REFUND",
        alasan: "GRUP_BATAL",
        invoiceId: s.invoiceId,
        pesertaId: s.pesertaId ?? "",
        grupId: s.grupId ?? "",
      },
    });
    if (!k.ok) throw akunBelumAktif();
    dikreditRp = k.duplikat ? 0 : k.jumlahRp;
    const u = await tx.execute(sql`
      UPDATE peserta_grup SET status = 'DIREFUND', dana_ditahan = false, kredit_tertahan_rp = 0
       WHERE id = ${s.pesertaId ?? null} AND status = 'DANA_DITAHAN'`);
    if (u.rowCount !== 1) throw new Error("peserta berubah di dalam kunci");
  } else if (s.sumber === "BAYAR_TERLAMBAT") {
    const pid = s.pembayaranId ?? "";
    const k = await kredit(tx, {
      akunId: s.akunId,
      jumlahRp: s.jumlahRp,
      sumber: { jenis: "BAYAR_TERLAMBAT", pembayaranId: pid },
      dapatDicairkanSejak: null,
    });
    if (!k.ok) throw akunBelumAktif();
    dikreditRp = k.duplikat ? 0 : k.jumlahRp;
    if (!k.duplikat) {
      const inv = await bacaInvoice(tx, s.invoiceId, false);
      if (inv?.grupId === null) {
        // Audit O-4 T-061: pesanan individu → WA-15i saat dana dilepas (kunci sama per pembayaran).
        await tx
          .insert(outbox)
          .values({
            jenis: "WA",
            kunciIdempotensi: kunciWaIndividuTerlambat(pid, s.akunId),
            payload: payloadWaIndividu({
              template: "individu_pembayaran_terlambat",
              peristiwa: "PESANAN_INDIVIDU_TERLAMBAT",
              akunId: s.akunId,
              ref: { jenis: "pembayaran", id: pid },
              invoiceId: s.invoiceId,
              nominalRp: s.jumlahRp,
            }),
            kirimSetelah: sekarang,
            kedaluwarsaPesan: new Date(
              sekarang.getTime() + BASI_WA_INDIVIDU_TERLAMBAT_JAM * JAM_MS,
            ),
          })
          .onConflictDoNothing({ target: outbox.kunciIdempotensi });
      } else if (inv?.grupId) {
        await sisipkanOutboxWa(tx, {
          template: "pembayaran_terlambat",
          peristiwa: "PEMBAYARAN_TERLAMBAT",
          pembayaranId: pid,
          invoiceId: s.invoiceId,
          grupId: inv.grupId,
          akunId: s.akunId,
          nominalRp: s.jumlahRp,
          sekarang,
          basiJam: 72,
        });
      }
    }
  } else {
    const k = await kembalikanSaldoInvoice(tx, { invoiceId: s.invoiceId });
    if (!k.ok) throw akunBelumAktif();
    dikreditRp = k.duplikat ? 0 : k.jumlahRp;
  }
  const versi = await naikVersiTinjauan(tx, t.id, { adminId: m.log.adminId, catatan: alasan });
  await catatLog(
    tx,
    m.log,
    pj.id,
    { status: "MENUNGGU_PERSETUJUAN", versiTinjauan: t.versi },
    { status: "DISETUJUI", tindakan: "LEPAS_DANA", sumber: s.sumber, jumlahRp: s.jumlahRp },
    "DANA_DITAHAN_DILEPAS",
    {
      tinjauanId: t.id,
      pengajuId: pj.diajukanOlehId,
      sumber: s.sumber,
      invoiceId: s.invoiceId,
      jumlahRp: s.jumlahRp,
      dikreditRp,
    },
  );
  return {
    pengajuanId: pj.id,
    status: "DISETUJUI",
    versi,
    jumlahSaldoRp: s.jumlahRp,
    statusTinjauan: "SELESAI",
  };
}

export function buatRepoOperasiPembayaran(
  db: Db,
  opsi: { readonly jam?: () => Date } = {},
): RepoOperasiPembayaran {
  const jam = opsi.jam ?? (() => new Date());
  return {
    async detail(tinjauanId) {
      const t = await bacaTinjauan(db, tinjauanId, false);
      if (!t || (t.jenis !== "NOMINAL_TIDAK_COCOK" && t.jenis !== "DANA_DITAHAN")) return null;
      const pr = await db.execute(
        sql`${SELECT_PENGAJUAN} WHERE pt.tinjauan_id = ${t.id} ORDER BY pt.diajukan_pada DESC, pt.id DESC`,
      );
      const pengajuan = pr.rows.map(kePengajuan);
      let pembayaranInfo: InfoPembayaran | null = null;
      let invoiceId: string | null = null;
      let nominal: DataNominalTidakCocok | null = null;
      let dana: DetailOperasiTinjauan["dana"] = null;
      const rencana: Partial<Record<TindakanPengajuanTinjauan, RencanaTindakan>> = {};
      const terbuka = t.status === "TERBUKA";
      if (t.jenis === "NOMINAL_TIDAK_COCOK") {
        if (t.entitasJenis === "pembayaran") {
          pembayaranInfo = await bacaPembayaran(db, t.entitasId);
          invoiceId = pembayaranInfo?.invoiceId ?? null;
          try {
            nominal = bacaDataNominal(t.data);
          } catch {
            nominal = null;
          }
        }
        if (terbuka) {
          for (const tindakan of ["TERIMA_NOMINAL", "KEMBALIKAN_KE_SALDO"] as const) {
            rencana[tindakan] = await rencanaAman(() => rencanaTutup(db, t, tindakan));
          }
        }
      } else {
        try {
          const s = await sumberDana(db, t);
          dana = { sumber: s.sumber, jumlahRp: s.jumlahRp };
          invoiceId = s.invoiceId;
          if (s.pembayaranId) pembayaranInfo = await bacaPembayaran(db, s.pembayaranId);
        } catch (e) {
          if (!(e instanceof GalatOperasiPembayaran)) throw e;
        }
        if (terbuka) {
          rencana.LEPAS_DANA = await rencanaAman(async () => {
            const s = await sumberDana(db, t);
            await wajibAkunSumberAktif(db, s);
            return { jumlahSaldoRp: s.jumlahRp };
          });
        }
      }
      const inv = invoiceId === null ? null : await bacaInvoice(db, invoiceId, false);
      let grupInfo: { id: string; kode: string; status: string } | null = null;
      if (inv?.grupId) {
        const g = await db.execute<{ id: string; kode_link: string; status: string }>(
          sql`SELECT id, kode_link, status FROM grup WHERE id = ${inv.grupId}`,
        );
        const b = g.rows[0];
        if (b) grupInfo = { id: b.id, kode: b.kode_link, status: b.status };
      }
      return {
        tinjauan: {
          id: t.id,
          jenis: t.jenis,
          entitasJenis: t.entitasJenis,
          status: t.status,
          versi: t.versi,
          dibuatPada: t.dibuatPada,
          catatan: t.catatan,
        },
        invoice: inv
          ? {
              id: inv.id,
              nomor: inv.nomor,
              status: inv.status,
              jenisPesanan: inv.jenisPesanan,
              totalRp: inv.totalRp,
              sisaBayarRp: inv.sisaBayarRp,
              kedaluwarsaPada: inv.kedaluwarsaPada,
              grup: grupInfo,
            }
          : null,
        pembayaran: pembayaranInfo
          ? {
              id: pembayaranInfo.id,
              status: pembayaranInfo.status,
              metode: pembayaranInfo.metode,
              jumlahRp: pembayaranInfo.jumlahRp,
              paidAt: pembayaranInfo.paidAt,
            }
          : null,
        nominal,
        dana,
        statusAkunPembayar: inv ? await statusAkun(db, inv.pembayarAkunId, false) : null,
        rencana,
        pengajuan,
        menunggu: pengajuan.find((p) => p.status === "MENUNGGU_PERSETUJUAN") ?? null,
      };
    },

    ajukan: (m) =>
      db
        .transaction(async (tx): Promise<HasilOperasi> => {
          const alasan = validasiAlasanOperasi(m.log.alasan);
          const t = wajibTerbuka(await bacaTinjauan(tx, m.tinjauanId, true), m.versiSebelum);
          const ada = await tx.execute(sql`
            SELECT 1 FROM pengajuan_tinjauan
             WHERE tinjauan_id = ${t.id} AND status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI')`);
          if (ada.rows.length > 0) {
            throw new GalatOperasiPembayaran(
              "SUDAH_ADA_PENGAJUAN",
              "Sudah ada pengajuan yang menunggu persetujuan untuk tinjauan ini.",
            );
          }
          let jumlahSaldoRp: number;
          if (m.tindakan === "LEPAS_DANA") {
            if (t.jenis !== "DANA_DITAHAN") {
              throw new GalatOperasiPembayaran(
                "TINDAKAN_TIDAK_SESUAI",
                "Lepas dana hanya untuk tinjauan dana ditahan.",
              );
            }
            const s = await sumberDana(tx, t);
            await wajibAkunSumberAktif(tx, s);
            jumlahSaldoRp = s.jumlahRp;
          } else {
            const r = await rencanaTutup(tx, t, m.tindakan);
            if (m.jumlahDiterimaRp !== r.nominal.jumlahGatewayRp) {
              throw new GalatOperasiPembayaran(
                "JUMLAH_BEDA",
                "Nominal yang kamu ketik tidak sama dengan nominal yang diterima Xendit. Periksa lagi di dasbor Xendit.",
              );
            }
            jumlahSaldoRp = r.jumlahSaldoRp;
          }
          const ins = await tx.execute<{ id: string }>(sql`
            INSERT INTO pengajuan_tinjauan (tinjauan_id, tindakan, jumlah_rp, status, diajukan_oleh, alasan_ajukan)
            VALUES (${t.id}, ${m.tindakan}, ${jumlahSaldoRp}, 'MENUNGGU_PERSETUJUAN', ${m.log.adminId}, ${alasan})
            RETURNING id`);
          const pengajuanId = String(ins.rows[0]?.id);
          const versi = await naikVersiTinjauan(tx, t.id, null);
          await catatLog(
            tx,
            { ...m.log, alasan },
            pengajuanId,
            { versiTinjauan: t.versi },
            {
              status: "MENUNGGU_PERSETUJUAN",
              tindakan: m.tindakan,
              jumlahSaldoRp,
              tinjauanId: t.id,
            },
            m.tindakan === "LEPAS_DANA" ? "DANA_DITAHAN_DIAJUKAN" : "TUTUP_TAGIHAN_DIAJUKAN",
            { tinjauanId: t.id, tindakan: m.tindakan, jumlahSaldoRp },
          );
          return {
            pengajuanId,
            status: "MENUNGGU_PERSETUJUAN",
            versi,
            jumlahSaldoRp,
            statusTinjauan: "TERBUKA",
          };
        })
        .catch(galat),

    putuskan: (m) =>
      db
        .transaction(async (tx): Promise<HasilOperasi> => {
          const alasan = validasiAlasanOperasi(m.log.alasan);
          const t0 = await bacaTinjauan(tx, m.tinjauanId, false);
          if (!t0) throw new GalatRepoAdmin("TIDAK_ADA", "Tinjauan tidak ditemukan.");
          if (!m.setuju) {
            // Tanpa uang: tinjauan → pengajuan saja.
            const t = wajibTerbuka(await bacaTinjauan(tx, m.tinjauanId, true), m.versiSebelum);
            const pj = await kunciPengajuanMenunggu(
              tx,
              t.id,
              m.pengajuanId,
              m.kelompok,
              m.log.adminId,
            );
            await tandaiPutus(tx, pj.id, "DITOLAK", m.log.adminId, alasan, null);
            const versi = await naikVersiTinjauan(tx, t.id, null);
            await catatLog(
              tx,
              { ...m.log, alasan },
              pj.id,
              { status: "MENUNGGU_PERSETUJUAN", versiTinjauan: t.versi },
              { status: "DITOLAK", tindakan: pj.tindakan },
              m.kelompok === "LEPAS_DANA"
                ? "DANA_DITAHAN_PENGAJUAN_DITOLAK"
                : "TUTUP_TAGIHAN_DITOLAK",
              { tinjauanId: t.id, pengajuId: pj.diajukanOlehId, tindakan: pj.tindakan },
            );
            return {
              pengajuanId: pj.id,
              status: "DITOLAK",
              versi,
              jumlahSaldoRp: 0,
              statusTinjauan: "TERBUKA",
            };
          }
          const log = { ...m, log: { ...m.log, alasan } };
          return m.kelompok === "TUTUP_TAGIHAN"
            ? setujuiTutupTagihan(tx, t0, log, alasan, jam())
            : setujuiLepasDana(tx, t0, log, alasan, jam());
        })
        .catch(galat),
  };
}
