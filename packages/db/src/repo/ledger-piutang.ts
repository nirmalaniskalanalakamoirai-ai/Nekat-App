// Ledger piutang tempo (T-087, PIU). Kontrak: docs/spec/T-086-tempo.md §2.
//
// Satu-satunya jalan menulis `jurnal_piutang` / `entri_piutang` / `piutang_tempo` adalah fungsi DB SECURITY
// DEFINER `posting_jurnal_piutang` (migrasi 0040). Peran aplikasi hanya SELECT + EXECUTE. Fungsi posting mencari
// kunci dulu (duplikat = jurnal lama, tanpa hitung ulang pembagian), memvalidasi pasangan & sumber, dan
// memperbarui proyeksi. Fungsi posting TIDAK menulis `ledger_saldo` atau tinjauan: pemanggil (layanan PIU,
// T-088a) menulis pasangan saldo lewat SAL (`kreditRefundTempo`, `kreditKelebihanTempo`) dan tinjauan di transaksi
// yang sama; trigger tertunda menolak commit bila pasangannya tidak ada.
//
// Dipanggil DI DALAM transaksi pemanggil, di bawah urutan kunci §5 (invoice → pembayaran → akun FOR SHARE →
// piutang_tempo → akun_saldo). E0: tidak ada rute dan tidak ada job yang memanggil modul ini.
import {
  GalatPiutang,
  validasiJurnal,
  type EntriRencana,
  type JenisJurnalPiutang,
  type KodeGalatPiutang,
  type StatusPiutang,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { Db } from "../koneksi.js";
import type { Tx } from "./ledger-saldo.js";

export type ReferensiJurnalPiutang =
  | "INVOICE"
  | "PEMBAYARAN"
  | "PERMINTAAN_PELUNASAN"
  | "BARIS_INVOICE"
  | "PENGAJUAN_TEMPO"
  | "PENGAJUAN_TINJAUAN";

export interface RencanaJurnal {
  readonly jenis: JenisJurnalPiutang;
  readonly invoiceId: string;
  readonly akunId: string;
  readonly kunciIdempotensi: string;
  readonly referensiJenis: ReferensiJurnalPiutang;
  readonly referensiId: string;
  readonly entri: readonly EntriRencana[];
}

export interface EntriTerposting {
  readonly akunBuku: string;
  readonly arah: "D" | "K";
  readonly jumlahRp: number;
  readonly kunciLedgerSaldo: string | null;
}

export interface HasilPosting {
  readonly jurnalId: number;
  readonly duplikat: boolean;
  readonly statusPiutang: StatusPiutang;
  readonly sisaRp: number;
  readonly waktuEkonomi: Date;
  readonly entri: readonly EntriTerposting[];
}

const KODE_GALAT: readonly KodeGalatPiutang[] = [
  "PASANGAN_TIDAK_SAH",
  "TIDAK_SEIMBANG",
  "NOMINAL_TIDAK_VALID",
  "JENIS_BELUM_AKTIF",
  "ID_TIDAK_VALID",
  "KUNCI_BENTROK",
  "SUMBER_TIDAK_SESUAI",
  "MELEBIHI_DIBAYAR",
  "TEMPO_ANGKA_BELUM_DIATUR",
];

/** Galat fungsi posting (`KODE: pesan`, SQLSTATE P0001) → GalatPiutang; galat lain diteruskan apa adanya. */
export function petakanGalatPiutang(e: unknown): never {
  let x: unknown = e;
  for (let i = 0; i < 5 && x instanceof Error; i++) {
    const c = x as Error & { code?: string };
    if (c.code === "P0001") {
      const m = /^([A-Z_]+): /.exec(c.message);
      const kode = m?.[1] as KodeGalatPiutang | undefined;
      if (kode !== undefined && KODE_GALAT.includes(kode)) {
        throw new GalatPiutang(kode, c.message.slice(kode.length + 2));
      }
    }
    if (typeof c.code === "string") break;
    x = x.cause;
  }
  throw e;
}

interface BarisHasil {
  jurnal_id: number | string;
  duplikat: boolean;
  status_piutang: StatusPiutang;
  sisa_rp: number | string;
  waktu_ekonomi: string;
  entri:
    | {
        akun_buku: string;
        arah: "D" | "K";
        jumlah_rp: number | string;
        kunci_ledger_saldo: string | null;
      }[]
    | null;
}

/**
 * PIU.postingJurnal: validasi bentuk di domain (gagal cepat), lalu fungsi posting DB (cari kunci → validasi sumber →
 * tulis). Bila piutang menjadi LUNAS, invoice TEMPO → LUNAS (`lunas_pada` = waktu ekonomi jurnal terakhir, K-10)
 * di transaksi yang sama; idempoten (hanya bila invoice masih TEMPO).
 */
export async function postingJurnal(tx: Tx, r: RencanaJurnal): Promise<HasilPosting> {
  if (!(tx instanceof PgTransaction)) {
    throw new GalatPiutang("ID_TIDAK_VALID", "Ledger piutang wajib dipanggil di dalam transaksi");
  }
  validasiJurnal(r.jenis, r.entri);
  const masukan = {
    jenis: r.jenis,
    invoice_id: r.invoiceId,
    akun_id: r.akunId,
    kunci_idempotensi: r.kunciIdempotensi,
    referensi_jenis: r.referensiJenis,
    referensi_id: r.referensiId,
    entri: r.entri.map((e) => ({
      akun_buku: e.akunBuku,
      arah: e.arah,
      jumlah_rp: e.jumlahRp,
      ...(e.kunciLedgerSaldo === undefined ? {} : { kunci_ledger_saldo: e.kunciLedgerSaldo }),
    })),
  };
  let b: BarisHasil | undefined;
  try {
    const hasil = await tx.execute<{ h: BarisHasil }>(
      sql`SELECT posting_jurnal_piutang(${JSON.stringify(masukan)}::jsonb) AS h`,
    );
    b = hasil.rows[0]?.h;
  } catch (e) {
    petakanGalatPiutang(e);
  }
  if (!b) throw new GalatPiutang("SUMBER_TIDAK_SESUAI", "Fungsi posting tidak mengembalikan hasil");
  const waktu = new Date(b.waktu_ekonomi);
  if (b.status_piutang === "LUNAS") {
    await tx.execute(sql`
      UPDATE invoice SET status = 'LUNAS', lunas_pada = ${waktu}
       WHERE id = ${r.invoiceId} AND status = 'TEMPO' AND metode_bayar = 'TEMPO'`);
  }
  return {
    jurnalId: Number(b.jurnal_id),
    duplikat: b.duplikat,
    statusPiutang: b.status_piutang,
    sisaRp: Number(b.sisa_rp),
    waktuEkonomi: waktu,
    entri: (b.entri ?? []).map((e) => ({
      akunBuku: e.akun_buku,
      arah: e.arah,
      jumlahRp: Number(e.jumlah_rp),
      kunciLedgerSaldo: e.kunci_ledger_saldo,
    })),
  };
}

export interface PiutangTempo {
  readonly invoiceId: string;
  readonly akunId: string;
  readonly pokokRp: number;
  readonly sisaRp: number;
  readonly dibayarRp: number;
  readonly dikembalikanRp: number;
  readonly jangkaHari: number;
  readonly jatuhTempoPada: Date;
  readonly status: StatusPiutang;
  readonly selesaiPada: Date | null;
  readonly versi: number;
}

/** Baca proyeksi satu tagihan tempo (tanpa kunci; pemanggil yang butuh kunci memakai fungsi posting). */
export async function bacaPiutang(db: Db | Tx, invoiceId: string): Promise<PiutangTempo | null> {
  const r = await db.execute(sql`
    SELECT invoice_id, akun_id, pokok_rp::text, sisa_rp::text, dibayar_rp::text, dikembalikan_rp::text,
           jangka_hari, jatuh_tempo_pada, status, selesai_pada, versi::text
      FROM piutang_tempo WHERE invoice_id = ${invoiceId}`);
  const b = r.rows[0];
  if (!b) return null;
  return {
    invoiceId: String(b["invoice_id"]),
    akunId: String(b["akun_id"]),
    pokokRp: Number(b["pokok_rp"]),
    sisaRp: Number(b["sisa_rp"]),
    dibayarRp: Number(b["dibayar_rp"]),
    dikembalikanRp: Number(b["dikembalikan_rp"]),
    jangkaHari: Number(b["jangka_hari"]),
    jatuhTempoPada: new Date(b["jatuh_tempo_pada"] as string | Date),
    status: b["status"] as StatusPiutang,
    selesaiPada: b["selesai_pada"] === null ? null : new Date(b["selesai_pada"] as string | Date),
    versi: Number(b["versi"]),
  };
}

export interface SelisihPiutang {
  /** Kode pemeriksaan §7.2 (R1…R11). */
  readonly pemeriksaan: string;
  /** Id invoice / jurnal / pembayaran (tanpa PII). */
  readonly id: string;
}

/**
 * Rekonsiliasi piutang, HANYA BACA (pola `cariSelisihSaldo`, tanpa koreksi otomatis). E0 memuat pemeriksaan yang
 * bisa dihitung dari DB saja: R1–R6, R10, R11. R7 (silang Xendit), R8 (plafon) dan R9 (`akun_tempo`) ditambahkan
 * T-088a bersama J-23. Hasil kosong = bersih.
 */
export async function cariSelisihPiutang(db: Db | Tx, batas = 100): Promise<SelisihPiutang[]> {
  const r = await db.execute<{ pemeriksaan: string; id: string }>(sql`
    WITH jur AS (
      SELECT j.id, j.invoice_id, j.jenis, j.kunci_idempotensi,
             count(e.id) AS n,
             COALESCE(sum(e.jumlah_rp) FILTER (WHERE e.arah = 'D'), 0) AS d,
             COALESCE(sum(e.jumlah_rp) FILTER (WHERE e.arah = 'K'), 0) AS k
        FROM jurnal_piutang j LEFT JOIN entri_piutang e ON e.jurnal_id = j.id
       GROUP BY j.id),
    buku AS (
      SELECT p.invoice_id,
             COALESCE(sum(CASE e.arah WHEN 'D' THEN e.jumlah_rp ELSE -e.jumlah_rp END)
                        FILTER (WHERE e.akun_buku = 'PIUTANG_TEMPO'), 0) AS sisa,
             COALESCE(sum(e.jumlah_rp) FILTER (WHERE e.akun_buku = 'PIUTANG_TEMPO' AND e.arah = 'K'
                        AND j.jenis IN ('BAYAR_GATEWAY', 'BAYAR_SALDO', 'LEPAS_TAMPUNGAN')), 0) AS dibayar,
             COALESCE(sum(e.jumlah_rp) FILTER (WHERE e.akun_buku IN ('SALDO_PELANGGAN', 'TAMPUNGAN_TINJAUAN')
                        AND e.arah = 'K' AND j.jenis = 'PENGURANGAN'), 0) AS dikembalikan,
             count(*) FILTER (WHERE j.jenis = 'HAPUS_BUKU' AND e.akun_buku = 'PIUTANG_TEMPO') AS hapus
        FROM piutang_tempo p
        LEFT JOIN jurnal_piutang j ON j.invoice_id = p.invoice_id
        LEFT JOIN entri_piutang e ON e.jurnal_id = j.id
       GROUP BY p.invoice_id)
    SELECT 'R1' AS pemeriksaan, id::text AS id FROM jur WHERE n < 2 OR d <> k
    UNION ALL
    SELECT 'R2', p.invoice_id::text FROM piutang_tempo p JOIN buku b ON b.invoice_id = p.invoice_id
     WHERE p.sisa_rp <> b.sisa OR p.dibayar_rp <> b.dibayar OR p.dikembalikan_rp <> b.dikembalikan
    UNION ALL
    SELECT 'R3', p.invoice_id::text FROM piutang_tempo p JOIN buku b ON b.invoice_id = p.invoice_id
      JOIN invoice i ON i.id = p.invoice_id
     WHERE (p.status = 'LUNAS') IS DISTINCT FROM (p.sisa_rp = 0 AND b.hapus = 0)
        OR (p.status = 'TERBUKA') IS DISTINCT FROM (p.sisa_rp > 0)
        OR (i.status = 'LUNAS') IS DISTINCT FROM (p.status = 'LUNAS')
    UNION ALL
    SELECT 'R4', i.id::text FROM invoice i
     WHERE i.metode_bayar = 'TEMPO'
       AND (SELECT count(*) FROM jur WHERE jur.invoice_id = i.id AND jur.jenis = 'TERBIT' AND jur.d = i.total_rp) <> 1
    UNION ALL
    SELECT 'R5', e.id::text FROM entri_piutang e
     WHERE e.akun_buku = 'SALDO_PELANGGAN' AND NOT EXISTS (
       SELECT 1 FROM ledger_saldo l WHERE l.kunci_idempotensi = e.kunci_ledger_saldo AND l.akun_id = e.akun_id
          AND l.jumlah_rp = CASE e.arah WHEN 'K' THEN e.jumlah_rp ELSE -e.jumlah_rp END)
    UNION ALL
    SELECT 'R5', l.id::text FROM ledger_saldo l JOIN invoice i ON i.id = l.invoice_id
     WHERE l.jenis IN ('PAKAI_TEMPO', 'KELEBIHAN_TEMPO', 'REFUND') AND i.metode_bayar = 'TEMPO'
       AND NOT EXISTS (SELECT 1 FROM entri_piutang e WHERE e.kunci_ledger_saldo = l.kunci_idempotensi)
    UNION ALL
    SELECT 'R6', b.id::text FROM pembayaran b
     WHERE b.status = 'DITERIMA_TEMPO'
       AND (SELECT count(*) FROM jur WHERE jur.jenis IN ('BAYAR_GATEWAY', 'TAMPUNG')
              AND jur.kunci_idempotensi IN ('piutang-bayar:' || b.id::text, 'piutang-tampung:' || b.id::text)
              AND jur.d = b.jumlah_diterima_rp AND jur.k = jur.d) <> 1
    UNION ALL
    SELECT 'R10', x.kunci FROM (
      SELECT j.kunci_idempotensi AS kunci, j.invoice_id,
             sum(CASE e.arah WHEN 'K' THEN e.jumlah_rp ELSE -e.jumlah_rp END) AS sisa
        FROM jurnal_piutang j JOIN entri_piutang e ON e.jurnal_id = j.id
       WHERE e.akun_buku = 'TAMPUNGAN_TINJAUAN' AND j.jenis IN ('BAYAR_GATEWAY', 'TAMPUNG', 'PENGURANGAN')
       GROUP BY j.kunci_idempotensi, j.invoice_id) x
     WHERE x.sisa < 0 OR (x.sisa > 0) IS DISTINCT FROM EXISTS (
       SELECT 1 FROM antrean_tinjauan t WHERE t.status = 'TERBUKA' AND t.entitas_jenis = 'invoice'
          AND t.entitas_id = x.invoice_id AND t.data ->> 'kunci_jurnal' = x.kunci)
    UNION ALL
    SELECT 'R11', v.baris_id::text FROM pengembalian_per_baris v JOIN baris_invoice b ON b.id = v.baris_id
      JOIN invoice i ON i.id = b.invoice_id
     WHERE i.metode_bayar = 'TEMPO'
       AND v.jumlah_rp > COALESCE(b.harga_dibayar_rp, 0)::numeric * b.qty - b.potongan_baris_rp
    UNION ALL
    SELECT 'R11', v.invoice_id::text FROM pengembalian_per_invoice v JOIN invoice i ON i.id = v.invoice_id
     WHERE i.metode_bayar = 'TEMPO' AND v.jumlah_rp > i.total_rp
    LIMIT ${batas}`);
  return r.rows.map((x) => ({ pemeriksaan: x.pemeriksaan, id: x.id }));
}
