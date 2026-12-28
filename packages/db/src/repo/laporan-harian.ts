// Repo laporan harian owner (T-041; T-010 §4.3 J-16, N-11). Dua bagian:
//
// 1. Worker (`buatRepoLaporanHarian`): SATU transaksi per tanggal:
//      advisory lock `laporan:{tanggal}` → sudah ada? selesai (idempoten) → agregat dalam SATU pernyataan SQL
//      (satu snapshot konsisten walau READ COMMITTED) → domain `susunLaporanHarian` → INSERT laporan_harian →
//      outbox WA-30 per admin penerima (kunci unik, ON CONFLICT DO NOTHING).
//    Run ganda / dua worker / `missed: once` → paling banyak satu laporan & satu WA per penerima per tanggal.
//    Penerima dari `konfigurasi` `laporan.penerima_admin` (array id admin); kunci tidak ada / null → admin AKTIF
//    berperan owner (DEFAULT T-010). Nilai tidak sah → tanpa penerima (hanya panel) + tanda di hasil.
// 2. Panel (`buatRepoAdminLaporan`): daftar/detail TANPA nominal; nominal & unduhan tercatat di `log_admin`
//    (pemeriksaan izin + TOTP di rute API).
//
// Tidak ada PII yang dibaca: agregat hanya count/sum; payload outbox hanya id admin + hitungan.
import {
  kunciWaLaporanHarian,
  parameterWaLaporanHarian,
  periksaVersiLaporan,
  susunLaporanHarian,
  tanggalWibSah,
  tanggalWibDari,
  jendelaHariWib,
  geserTanggalWib,
  JENDELA_REPEAT_HARI,
  STATUS_GRUP_TERCAPAI,
  type HitunganLaporanHarian,
  type MentahLaporanHarian,
  type NominalLaporanHarian,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { STATUS_PESERTA_NONAKTIF } from "../skema/grup.js";
import { logAdmin } from "../skema/index.js";
import type { KonteksLog } from "./admin-katalog.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Jenis kredit saldo yang dilaporkan (refund & selisih dari pesanan, F-03/G-03). */
export const JENIS_KREDIT_LAPORAN = [
  "REFUND",
  "REFUND_ONGKIR",
  "SELISIH_HARGA",
  "SALDO_BALIK",
  "BAYAR_TERLAMBAT",
] as const;

export const KUNCI_KONFIG_PENERIMA_LAPORAN = "laporan.penerima_admin";
/** Umur pesan WA-30 sebelum basi (T-010 §2.1 J-16: + 24 jam). */
const BASI_WA_MS = 24 * 3_600_000;
/** Batas entri `laporan.penerima_admin` (pengaman; lebih → konfigurasi tidak sah + alert). */
export const MAKS_PENERIMA_LAPORAN = 50;
const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const daftar = (nilai: readonly string[]) =>
  sql.join(
    nilai.map((n) => sql`${n}`),
    sql`, `,
  );

export interface HasilBuatLaporan {
  readonly tanggal: string;
  /** false = laporan tanggal itu sudah ada (run ganda) → tidak ada efek. */
  readonly dibuat: boolean;
  readonly penerima: number;
  /** true = `laporan.penerima_admin` berisi nilai tidak sah (bukan array id) → tanpa WA. */
  readonly konfigurasiPenerimaTidakSah: boolean;
}

export interface RepoLaporanHarian {
  buatLaporan(tanggal: string, sekarang: Date): Promise<HasilBuatLaporan>;
}

interface BarisAgregat {
  readonly a: {
    grupDibuka: number;
    grupDitutup: { status: string; alasan: string | null; jumlah: number }[] | null;
    pesertaGrupTercapai: number;
    tagihanLunas: number;
    totalRp: string;
    saldoDipakaiRp: string;
    ongkirRp: string;
    subsidiOngkirRp: string;
    biayaAdminRp: string;
    pesananLunas: number;
    pembeliUnik: number;
    pesananSelesai: number;
    repeatPembeli: number;
    repeatBerulang: number;
    kreditSaldo: { jenis: string; jumlah: number; totalRp: string }[] | null;
    tinjauanTerbuka: { jenis: string; jumlah: number }[] | null;
    grupDitahanTerbuka: number;
    outboxGagal: { jenis: string; jumlah: number }[] | null;
    rekonsiliasi: { selesai: boolean; dicek: number; beda: number; galat: number } | null;
    individuLunas: number;
    individuCodTerbit: number;
    individuSelesai: number;
    codLewatSlot: number;
    biayaKirimRp: string;
    biayaKirimPesananLunas: number;
    biayaKirimGrupTercapai: number;
    grupTanpaKuotasi: number;
    penanggungan: { jenis: string; jumlah: number; totalRp: string }[] | null;
  };
}

/**
 * Agregat mentah satu tanggal dalam SATU pernyataan (snapshot konsisten). Diekspor untuk tes.
 * Definisi tiap angka: docs/spec/T-041-laporan-harian.md §3.
 */
export async function kumpulkanAgregatLaporan(
  db: Db | Tx,
  tanggal: string,
  penerimaWa: number,
): Promise<MentahLaporanHarian> {
  const { mulai, akhir } = jendelaHariWib(tanggal);
  const mulaiRepeat = jendelaHariWib(geserTanggalWib(tanggal, -(JENDELA_REPEAT_HARI - 1))).mulai;
  const r = await db.execute<BarisAgregat & Record<string, unknown>>(sql`
    WITH kohort AS (
      SELECT g.id, g.status, g.alasan_status
        FROM grup g JOIN slot_kirim s ON s.id = g.slot_kirim_id
       WHERE s.cut_off_pada >= ${mulai} AND s.cut_off_pada < ${akhir}
    ), lunas AS (
      SELECT i.id, i.total_rp, i.saldo_dipakai_rp, i.ongkir_rp, i.subsidi_ongkir_rp, i.biaya_admin_rp
        FROM invoice i
       WHERE i.status = 'LUNAS' AND i.lunas_pada >= ${mulai} AND i.lunas_pada < ${akhir}
    ), pesanan_lunas AS (
      SELECT DISTINCT ip.peserta_id, pg.akun_id
        FROM invoice_peserta ip JOIN lunas l ON l.id = ip.invoice_id
        JOIN peserta_grup pg ON pg.id = ip.peserta_id
    ), selesai AS (
      SELECT pg.akun_id, COALESCE(pk.diterima_pada, pk.tidak_diambil_pada) AS pada
        FROM peserta_grup pg JOIN paket pk ON pk.peserta_id = pg.id
       WHERE pg.status = 'DITERIMA'
         AND COALESCE(pk.diterima_pada, pk.tidak_diambil_pada) >= ${mulaiRepeat}
         AND COALESCE(pk.diterima_pada, pk.tidak_diambil_pada) < ${akhir}
    ), selesai_individu AS (
      -- T-052c: paket pesanan individu yang selesai (diterima / tidak diambil F-28) di tanggal D.
      SELECT pk.invoice_id FROM paket pk
       WHERE pk.invoice_id IS NOT NULL
         AND COALESCE(pk.diterima_pada, pk.tidak_diambil_pada) >= ${mulai}
         AND COALESCE(pk.diterima_pada, pk.tidak_diambil_pada) < ${akhir}
    ), repeat_akun AS (
      SELECT akun_id, count(*) AS n FROM selesai GROUP BY akun_id
    ), tercapai AS (
      -- T-070 LH-03: kohort grup tutup D yang tercapai (dasar biaya kirim per order).
      SELECT id FROM kohort WHERE status IN (${daftar(STATUS_GRUP_TERCAPAI)})
    ), kuotasi_dipakai AS (
      SELECT ko.grup_id, ko.ongkir_rp FROM kuotasi_ongkir ko JOIN tercapai t ON t.id = ko.grup_id
       WHERE ko.peserta_id IS NULL AND ko.dipakai_pada IS NOT NULL
    ), lunas_tercapai AS (
      SELECT DISTINCT ip.peserta_id, i.grup_id
        FROM invoice_peserta ip JOIN invoice i ON i.id = ip.invoice_id JOIN tercapai t ON t.id = i.grup_id
       WHERE ip.aktif AND i.status = 'LUNAS'
    )
    SELECT json_build_object(
      'grupDibuka', (SELECT count(*)::int FROM grup WHERE dibuat_pada >= ${mulai} AND dibuat_pada < ${akhir}),
      'grupDitutup', (SELECT json_agg(json_build_object('status', status, 'alasan', alasan_status, 'jumlah', n))
                        FROM (SELECT status, alasan_status, count(*)::int AS n FROM kohort
                               GROUP BY status, alasan_status) x),
      'pesertaGrupTercapai', (SELECT count(*)::int FROM peserta_grup p JOIN kohort k ON k.id = p.grup_id
                               WHERE k.status IN (${daftar(STATUS_GRUP_TERCAPAI)})
                                 AND p.status NOT IN (${daftar(STATUS_PESERTA_NONAKTIF)})),
      'tagihanLunas', (SELECT count(*)::int FROM lunas),
      'totalRp', (SELECT COALESCE(sum(total_rp), 0)::text FROM lunas),
      'saldoDipakaiRp', (SELECT COALESCE(sum(saldo_dipakai_rp), 0)::text FROM lunas),
      'ongkirRp', (SELECT COALESCE(sum(ongkir_rp), 0)::text FROM lunas),
      'subsidiOngkirRp', (SELECT COALESCE(sum(subsidi_ongkir_rp), 0)::text FROM lunas),
      'biayaAdminRp', (SELECT COALESCE(sum(biaya_admin_rp), 0)::text FROM lunas),
      'pesananLunas', (SELECT count(DISTINCT peserta_id)::int FROM pesanan_lunas),
      'pembeliUnik', (SELECT count(DISTINCT akun_id)::int FROM pesanan_lunas),
      'pesananSelesai', (SELECT count(*)::int FROM selesai WHERE pada >= ${mulai}),
      'repeatPembeli', (SELECT count(*)::int FROM repeat_akun),
      'repeatBerulang', (SELECT count(*)::int FROM repeat_akun WHERE n >= 2),
      'kreditSaldo', (SELECT json_agg(json_build_object('jenis', jenis, 'jumlah', n, 'totalRp', t))
                        FROM (SELECT jenis, count(*)::int AS n, sum(jumlah_rp)::text AS t FROM ledger_saldo
                               WHERE jenis IN (${daftar(JENIS_KREDIT_LAPORAN)})
                                 AND dibuat_pada >= ${mulai} AND dibuat_pada < ${akhir}
                               GROUP BY jenis) x),
      'tinjauanTerbuka', (SELECT json_agg(json_build_object('jenis', jenis, 'jumlah', n))
                            FROM (SELECT jenis, count(*)::int AS n FROM antrean_tinjauan
                                   WHERE status = 'TERBUKA' GROUP BY jenis) x),
      'grupDitahanTerbuka', (SELECT count(*)::int FROM grup WHERE status = 'DITAHAN'),
      'outboxGagal', (SELECT json_agg(json_build_object('jenis', jenis, 'jumlah', n))
                        FROM (SELECT jenis, count(*)::int AS n FROM outbox
                               WHERE status = 'GAGAL' GROUP BY jenis) x),
      'individuLunas', (SELECT count(*)::int FROM lunas l JOIN invoice i ON i.id = l.id
                         WHERE i.jenis_pesanan = 'INDIVIDU'),
      'individuCodTerbit', (SELECT count(*)::int FROM invoice
                             WHERE jenis_pesanan = 'INDIVIDU' AND metode_bayar = 'COD'
                               AND diterbitkan_pada >= ${mulai} AND diterbitkan_pada < ${akhir}),
      'individuSelesai', (SELECT count(*)::int FROM selesai_individu),
      -- pembayaran.md §10.3: invoice COD masih DITERBITKAN padahal slot antarnya sudah lewat (akhir D, snapshot).
      'codLewatSlot', (SELECT count(*)::int FROM invoice i
                         JOIN pesanan_individu pi ON pi.invoice_id = i.id
                         JOIN slot_kirim s ON s.id = pi.slot_kirim_id
                        WHERE i.metode_bayar = 'COD' AND i.status = 'DITERBITKAN'
                          AND ((s.tanggal + s.selesai) AT TIME ZONE 'Asia/Jakarta') < ${akhir}),
      'biayaKirimRp', (SELECT COALESCE(sum(ongkir_rp), 0)::text FROM kuotasi_dipakai),
      'biayaKirimPesananLunas', (SELECT count(DISTINCT peserta_id)::int FROM lunas_tercapai),
      'biayaKirimGrupTercapai', (SELECT count(*)::int FROM tercapai),
      'grupTanpaKuotasi', (SELECT count(*)::int FROM tercapai t
                            WHERE EXISTS (SELECT 1 FROM lunas_tercapai l JOIN peserta_grup p ON p.id = l.peserta_id
                                           WHERE l.grup_id = t.id AND p.cara_kirim = 'ANTAR_RUMAH')
                              AND NOT EXISTS (SELECT 1 FROM kuotasi_dipakai k WHERE k.grup_id = t.id)),
      'penanggungan', (SELECT json_agg(json_build_object('jenis', alasan, 'jumlah', n, 'totalRp', t))
                         FROM (SELECT po.alasan, count(*)::int AS n, sum(po.nilai_rp)::text AS t
                                 FROM penanggungan_ongkir po JOIN kohort k ON k.id = po.grup_id
                                GROUP BY po.alasan) x),
      'rekonsiliasi', (SELECT json_build_object('selesai', selesai_pada IS NOT NULL, 'dicek', jumlah_dicek,
                                                'beda', jumlah_beda, 'galat', jumlah_galat)
                         FROM rekonsiliasi_harian WHERE tanggal = ${tanggal}::date)
    ) AS a`);
  const a = r.rows[0]?.a;
  if (!a) throw new Error("agregat laporan kosong");
  return {
    grupDibuka: a.grupDibuka,
    grupDitutup: a.grupDitutup ?? [],
    pesertaGrupTercapai: a.pesertaGrupTercapai,
    tagihanLunas: a.tagihanLunas,
    pesananLunas: a.pesananLunas,
    pembeliUnik: a.pembeliUnik,
    pesananSelesai: a.pesananSelesai,
    repeat: { pembeli: a.repeatPembeli, pembeliBerulang: a.repeatBerulang },
    uangTagihanLunas: {
      totalRp: BigInt(a.totalRp),
      saldoDipakaiRp: BigInt(a.saldoDipakaiRp),
      ongkirRp: BigInt(a.ongkirRp),
      subsidiOngkirRp: BigInt(a.subsidiOngkirRp),
      biayaAdminRp: BigInt(a.biayaAdminRp),
    },
    kreditSaldo: (a.kreditSaldo ?? []).map((k) => ({
      jenis: k.jenis,
      jumlah: k.jumlah,
      totalRp: BigInt(k.totalRp),
    })),
    tinjauanTerbuka: a.tinjauanTerbuka ?? [],
    grupDitahanTerbuka: a.grupDitahanTerbuka,
    outboxGagal: a.outboxGagal ?? [],
    rekonsiliasi: a.rekonsiliasi,
    individu: {
      lunas: a.individuLunas,
      codTerbit: a.individuCodTerbit,
      selesai: a.individuSelesai,
      codLewatSlot: a.codLewatSlot,
    },
    biayaKirim: {
      biayaKirimRp: BigInt(a.biayaKirimRp),
      pesananLunas: a.biayaKirimPesananLunas,
      grupTercapai: a.biayaKirimGrupTercapai,
      grupTanpaKuotasi: a.grupTanpaKuotasi,
      penanggungan: (a.penanggungan ?? []).map((k) => ({
        jenis: k.jenis,
        jumlah: k.jumlah,
        totalRp: BigInt(k.totalRp),
      })),
    },
    penerimaWa,
  };
}

/** Admin penerima WA-30 (T-010 §4.3 `laporan.penerima_admin`, DEFAULT owner). Diekspor untuk tes. */
export async function penerimaLaporan(
  db: Db | Tx,
): Promise<{ readonly adminIds: readonly string[]; readonly tidakSah: boolean }> {
  const k = await db.execute<{ nilai: unknown }>(
    sql`SELECT nilai FROM konfigurasi WHERE kunci = ${KUNCI_KONFIG_PENERIMA_LAPORAN}`,
  );
  const baris = k.rows[0];
  if (baris === undefined || baris.nilai === null) {
    const r = await db.execute<{ id: string }>(sql`
      SELECT DISTINCT a.id FROM admin a JOIN admin_peran ap ON ap.admin_id = a.id
       WHERE ap.peran_kode = 'owner' AND a.status = 'AKTIF' ORDER BY a.id`);
    return { adminIds: r.rows.map((x) => x.id), tidakSah: false };
  }
  const nilai = baris.nilai;
  if (
    !Array.isArray(nilai) ||
    nilai.length > MAKS_PENERIMA_LAPORAN ||
    nilai.some((v) => typeof v !== "string" || !POLA_UUID.test(v))
  ) {
    return { adminIds: [], tidakSah: true };
  }
  const ids = [...new Set((nilai as string[]).map((v) => v.toLowerCase()))];
  if (ids.length === 0) return { adminIds: [], tidakSah: false };
  const r = await db.execute<{ id: string }>(sql`
    SELECT id FROM admin WHERE status = 'AKTIF' AND id = ANY(${`{${ids.join(",")}}`}::uuid[]) ORDER BY id`);
  return { adminIds: r.rows.map((x) => x.id), tidakSah: false };
}

export function buatRepoLaporanHarian(db: Db): RepoLaporanHarian {
  return {
    async buatLaporan(tanggal, sekarang) {
      if (!tanggalWibSah(tanggal)) throw new RangeError("tanggal laporan tidak sah");
      // Hari berjalan (WIB) belum selesai: snapshot tidak bisa diubah, jadi jangan kunci data parsial.
      if (tanggal >= tanggalWibDari(sekarang)) {
        throw new RangeError("tanggal laporan harus sebelum hari ini (WIB)");
      }
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`laporan:${tanggal}`}, 0))`,
        );
        const ada = await tx.execute(
          sql`SELECT 1 FROM laporan_harian WHERE tanggal = ${tanggal}::date`,
        );
        if (ada.rows.length > 0) {
          return { tanggal, dibuat: false, penerima: 0, konfigurasiPenerimaTidakSah: false };
        }
        const penerima = await penerimaLaporan(tx);
        const mentah = await kumpulkanAgregatLaporan(tx, tanggal, penerima.adminIds.length);
        const { hitungan, nominal } = susunLaporanHarian(tanggal, mentah);
        await tx.execute(sql`
          INSERT INTO laporan_harian (tanggal, versi, hitungan, nominal, penerima_wa)
          VALUES (${tanggal}::date, ${hitungan.versi}, ${JSON.stringify(hitungan)}::jsonb,
                  ${JSON.stringify(nominal)}::jsonb, ${penerima.adminIds.length})`);
        const parameter = parameterWaLaporanHarian(hitungan);
        const basi = new Date(sekarang.getTime() + BASI_WA_MS);
        for (const adminId of penerima.adminIds) {
          // Payload: id admin + hitungan saja (N-11; T-010 §2.1 "tanpa nomor HP di payload").
          const payload = {
            template: "admin_laporan_harian",
            adminId,
            ref: { jenis: "laporan", id: tanggal },
            parameter,
            kritis: false,
          };
          await tx.execute(sql`
            INSERT INTO outbox (jenis, kunci_idempotensi, payload, kirim_setelah, kedaluwarsa_pesan, kritis)
            VALUES ('WA', ${kunciWaLaporanHarian(tanggal, adminId)}, ${JSON.stringify(payload)}::jsonb,
                    ${sekarang}, ${basi}, false)
            ON CONFLICT (kunci_idempotensi) DO NOTHING`);
        }
        return {
          tanggal,
          dibuat: true,
          penerima: penerima.adminIds.length,
          konfigurasiPenerimaTidakSah: penerima.tidakSah,
        };
      });
    },
  };
}

// ---------------------------------------------------------------- panel admin

export interface RingkasLaporanAdmin {
  readonly tanggal: string;
  readonly versi: number;
  readonly hitungan: HitunganLaporanHarian;
  readonly penerimaWa: number;
  readonly kirimUlangKe: number;
  readonly dibuatPada: Date;
}

export interface RepoAdminLaporan {
  daftar(
    halaman: number,
    perHalaman: number,
  ): Promise<{ readonly total: number; readonly isi: readonly RingkasLaporanAdmin[] }>;
  detail(tanggal: string): Promise<RingkasLaporanAdmin | null>;
  /** Nominal satu tanggal; tercatat di `log_admin` (pemanggil sudah memeriksa izin + TOTP). */
  nominal(tanggal: string, log: KonteksLog): Promise<NominalLaporanHarian | null>;
  /** Rentang tanggal (urut naik) untuk CSV; `denganNominal` tercatat di `log_admin`. */
  unduh(
    o: { readonly dari: string; readonly sampai: string; readonly denganNominal: boolean },
    log: KonteksLog,
  ): Promise<
    readonly {
      readonly hitungan: HitunganLaporanHarian;
      readonly nominal: NominalLaporanHarian | null;
    }[]
  >;
}

interface BarisLaporanDb {
  tanggal: string;
  versi: number;
  hitungan: unknown;
  penerima_wa: number;
  kirim_ulang_ke: number;
  dibuat_pada: Date | string;
}

function keRingkas(b: BarisLaporanDb): RingkasLaporanAdmin {
  periksaVersiLaporan(b.hitungan);
  return {
    tanggal: b.tanggal,
    versi: b.versi,
    hitungan: b.hitungan as HitunganLaporanHarian,
    penerimaWa: b.penerima_wa,
    kirimUlangKe: b.kirim_ulang_ke,
    dibuatPada: new Date(b.dibuat_pada),
  };
}

const KOLOM_RINGKAS = sql`tanggal::text AS tanggal, versi, hitungan, penerima_wa, kirim_ulang_ke, dibuat_pada`;

async function catatLog(
  tx: Tx,
  log: KonteksLog,
  entitasId: string,
  sesudah: Record<string, unknown>,
): Promise<void> {
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis: "laporan_harian",
    entitasId,
    sebelum: null,
    sesudah,
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
}

export function buatRepoAdminLaporan(db: Db): RepoAdminLaporan {
  return {
    async daftar(halaman, perHalaman) {
      const [t, r] = await Promise.all([
        db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM laporan_harian`),
        db.execute<BarisLaporanDb & Record<string, unknown>>(sql`
          SELECT ${KOLOM_RINGKAS} FROM laporan_harian ORDER BY tanggal DESC
           LIMIT ${perHalaman} OFFSET ${(halaman - 1) * perHalaman}`),
      ]);
      return { total: t.rows[0]?.n ?? 0, isi: r.rows.map(keRingkas) };
    },

    async detail(tanggal) {
      const r = await db.execute<BarisLaporanDb & Record<string, unknown>>(
        sql`SELECT ${KOLOM_RINGKAS} FROM laporan_harian WHERE tanggal = ${tanggal}::date`,
      );
      const b = r.rows[0];
      return b ? keRingkas(b) : null;
    },

    async nominal(tanggal, log) {
      return db.transaction(async (tx) => {
        const r = await tx.execute<{ nominal: unknown }>(
          sql`SELECT nominal FROM laporan_harian WHERE tanggal = ${tanggal}::date`,
        );
        const b = r.rows[0];
        if (!b) return null;
        periksaVersiLaporan(b.nominal);
        await catatLog(tx, log, tanggal, { aksi: "LIHAT_NOMINAL" });
        return b.nominal as NominalLaporanHarian;
      });
    },

    async unduh(o, log) {
      return db.transaction(async (tx) => {
        const r = await tx.execute<{ hitungan: unknown; nominal: unknown }>(sql`
          SELECT hitungan, ${o.denganNominal ? sql`nominal` : sql`NULL::jsonb AS nominal`}
            FROM laporan_harian WHERE tanggal BETWEEN ${o.dari}::date AND ${o.sampai}::date
           ORDER BY tanggal`);
        const isi = r.rows.map((b) => {
          periksaVersiLaporan(b.hitungan);
          if (o.denganNominal) periksaVersiLaporan(b.nominal);
          return {
            hitungan: b.hitungan as HitunganLaporanHarian,
            nominal: o.denganNominal ? (b.nominal as NominalLaporanHarian) : null,
          };
        });
        await catatLog(tx, log, `${o.dari}..${o.sampai}`, {
          aksi: "UNDUH_CSV",
          dari: o.dari,
          sampai: o.sampai,
          nominal: o.denganNominal,
          baris: isi.length,
        });
        return isi;
      });
    },
  };
}
