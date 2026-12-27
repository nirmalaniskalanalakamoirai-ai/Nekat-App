// Repositori job evaluasi KPI COD mingguan J-11 (T-042; docs/flow/pembayaran.md §10.1, §12.4; T-010 §4.2/§4.3).
// Aturan murni ada di @nekat/domain `cod/kpi.ts` (hitung KPI, minggu WIB) dan `cod/aturan.ts` (transisi status).
//
// URUTAN KUNCI per akun (pembayaran.md §3.5, posisi `status_cod` T-034):
//   `akun` FOR SHARE → `status_cod` FOR UPDATE → (baris netral bila belum ada) → `kpi_cod_mingguan` →
//   `log_status_cod` → UPDATE `status_cod` → outbox WA. Sama dengan cabut manual (repo cod.ts), sehingga job dan
//   cabut manual pada akun yang sama saling menunggu, tidak pernah saling menimpa.
// Trigger `status_cod_jaga` (0021) mewajibkan SATU log EVALUASI_MINGGUAN dari transaksi yang sama dengan nilai
// sebelum/sesudah = OLD/NEW persis, ditulis SEBELUM UPDATE; baris `status_cod` baru hanya netral.
// Idempoten per (akun, minggu): PK `kpi_cod_mingguan (akun_id, minggu_mulai)` + UK parsial log evaluasi → rerun
// minggu yang sama = no-op (TC-COD-04, TC-NJ-29). `job_run(kpi-cod:{YYYY-Www})` hanya mencegah putaran ganda
// yang boros + menyimpan cursor (akun terakhir); bukan pagar efek.
//
// SUMBER PESANAN (K-52 DEFAULT SEMENTARA: grup + individu, menurut waktu mencapai status akhir, pembatalan karena
// NEKAT tidak dihitung) lewat port `SumberKpiCod`:
//   - `SUMBER_KPI_COD_GRUP` (ada): `paket` T-040 — DITERIMA (`diterima_pada`) = selesai; TIDAK_DIAMBIL
//     (`tidak_diambil_pada`) = gagal lain (K-52 b "tidak diambil dihitung gagal"; untuk UANG tetap F-28
//     "dianggap diterima"). Grup BATAL/GAGAL, stok habis, slot batal tidak pernah punya paket berstatus akhir →
//     tidak dihitung. Penolakan & batal setelah kirim belum ada sumbernya di pesanan grup (tidak ada status
//     paket "ditolak"; K-40 tidak bisa batal setelah bayar) → 0.
//   - `SUMBER_KPI_COD_INDIVIDU` (T-053a): pesanan individu (T-051 + paket individu T-052c) — lihat komentar sumber.
import {
  evaluasiMingguCod,
  galatAmbangKpiCod,
  hitungKpiCod,
  jendelaMingguWib,
  jumlahkanMentahKpiCod,
  kunciJobKpiCod,
  kunciWaStatusCod,
  mingguEvaluasiBawaan,
  mingguMulaiDariLabel,
  tahanLolosKarenaBlokir,
  waktuPemilihanAmbangKpiCod,
  BASI_WA_STATUS_COD_MS,
  MENTAH_KPI_COD_KOSONG,
  tanggalWibDari,
  type AlasanGagalKpiCod,
  type MentahKpiCod,
  type StatusCodAkun,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { buatRepoAdminCod, type AmbangCodTersimpan } from "./cod.js";
import { ambilLeaseJob } from "./cutoff-grup.js";
import type { Tx } from "./ledger-saldo.js";

/** Minggu yang dievaluasi + jendelanya (instan UTC, [mulai, akhir)). */
export interface RentangMingguKpi {
  readonly mingguMulai: string;
  readonly mulai: Date;
  readonly akhir: Date;
}

export function rentangMingguKpi(mingguMulai: string): RentangMingguKpi {
  return { mingguMulai, ...jendelaMingguWib(mingguMulai) };
}

/** Port sumber pesanan KPI COD (satu per jenis pesanan). Semua hitungan menurut waktu status akhir. */
export interface SumberKpiCod {
  readonly nama: string;
  /** Akun yang punya pesanan berstatus akhir di rentang, `akun_id > setelah`, urut naik, maks `batas`. */
  akunBerpesanan(
    q: Db | Tx,
    r: RentangMingguKpi,
    setelah: string | null,
    batas: number,
  ): Promise<string[]>;
  /** Hitungan mentah satu akun (dipanggil di dalam transaksi evaluasi, setelah kunci akun & status_cod). */
  hitung(tx: Tx, akunId: string, r: RentangMingguKpi): Promise<MentahKpiCod>;
}

const setelahSql = (kolom: ReturnType<typeof sql.raw>, setelah: string | null) =>
  setelah === null ? sql`TRUE` : sql`${kolom} > ${setelah}::uuid`;

/** Pesanan grup: paket T-040 berstatus akhir (lihat header). */
export const SUMBER_KPI_COD_GRUP: SumberKpiCod = {
  nama: "grup",
  async akunBerpesanan(q, r, setelah, batas) {
    const h = await q.execute<{ akun_id: string }>(sql`
      SELECT DISTINCT pg.akun_id
        FROM paket p JOIN peserta_grup pg ON pg.id = p.peserta_id
       WHERE ((p.status = 'DITERIMA' AND p.diterima_pada >= ${r.mulai} AND p.diterima_pada < ${r.akhir})
           OR (p.status = 'TIDAK_DIAMBIL' AND p.tidak_diambil_pada >= ${r.mulai}
               AND p.tidak_diambil_pada < ${r.akhir}))
         AND ${setelahSql(sql.raw("pg.akun_id"), setelah)}
       ORDER BY pg.akun_id
       LIMIT ${batas}`);
    return h.rows.map((b) => b.akun_id);
  },
  async hitung(tx, akunId, r) {
    const h = await tx.execute<{ selesai: number; tidak_diambil: number }>(sql`
      SELECT count(*) FILTER (WHERE p.status = 'DITERIMA' AND p.diterima_pada >= ${r.mulai}
                                AND p.diterima_pada < ${r.akhir})::int AS selesai,
             count(*) FILTER (WHERE p.status = 'TIDAK_DIAMBIL' AND p.tidak_diambil_pada >= ${r.mulai}
                                AND p.tidak_diambil_pada < ${r.akhir})::int AS tidak_diambil
        FROM paket p JOIN peserta_grup pg ON pg.id = p.peserta_id
       WHERE pg.akun_id = ${akunId}`);
    const b = h.rows[0];
    return {
      ...MENTAH_KPI_COD_KOSONG,
      selesai: b?.selesai ?? 0,
      gagalLain: b?.tidak_diambil ?? 0,
    };
  },
};

/**
 * Pesanan individu (T-051, paket individu T-052c / 0023; pembayaran.md §10.3; K-52 DEFAULT). Satu invoice paling
 * banyak satu status akhir:
 *   - selesai          = COD: invoice LUNAS (`lunas_pada`; hanya lewat konfirmasi tunai DISETUJUI, trigger
 *                        `invoice_cod_lunas` = barang diterima & tunai lunas). XENDIT: paket individu DITERIMA
 *                        (`diterima_pada`), sama dengan grup. Paket COD yang DITERIMA tidak dihitung lagi (tunai
 *                        yang menutup pesanan COD).
 *   - gagal lain       = XENDIT: paket individu TIDAK_DIAMBIL (`tidak_diambil_pada`, K-52 b, seperti grup).
 *                        COD: gagal antar yang MEMBATALKAN tanpa paket yang sudah DIKIRIM (tidak terbukti dikirim).
 *   - penolakan        = `kejadian_antar_cod` DITOLAK (`dibuat_pada`; selalu membatalkan, CHECK DB).
 *   - batal setelah kirim = COD dibatalkan lewat gagal antar (batas jadwal ulang terlampaui) SETELAH paketnya
 *                        DIKIRIM (`paket.dikirim_pada` ≤ waktu kejadian). Satu-satunya jalur batal COD di main
 *                        adalah `catatAntar`; XENDIT tidak bisa batal setelah bayar (K-40); pembeli tidak bisa
 *                        membatalkan pesanan individu. Pembatalan karena NEKAT (stok habis, slot batal) tidak
 *                        dihitung (K-52 b).
 * Waktu = waktu status akhir; jendela minggu WIB [mulai, akhir) sama dengan sumber grup.
 */
export const SUMBER_KPI_COD_INDIVIDU: SumberKpiCod = {
  nama: "individu",
  async akunBerpesanan(q, r, setelah, batas) {
    const h = await q.execute<{ akun_id: string }>(sql`
      SELECT akun_id FROM (
        SELECT i.pembayar_akun_id AS akun_id
          FROM invoice i
         WHERE i.jenis_pesanan = 'INDIVIDU' AND i.metode_bayar = 'COD' AND i.status = 'LUNAS'
           AND i.lunas_pada >= ${r.mulai} AND i.lunas_pada < ${r.akhir}
        UNION
        SELECT i.pembayar_akun_id
          FROM kejadian_antar_cod e JOIN invoice i ON i.id = e.invoice_id
         WHERE e.membatalkan AND e.dibuat_pada >= ${r.mulai} AND e.dibuat_pada < ${r.akhir}
        UNION
        SELECT i.pembayar_akun_id
          FROM paket p JOIN invoice i ON i.id = p.invoice_id
         WHERE p.invoice_id IS NOT NULL AND i.metode_bayar = 'XENDIT'
           AND ((p.status = 'DITERIMA' AND p.diterima_pada >= ${r.mulai} AND p.diterima_pada < ${r.akhir})
             OR (p.status = 'TIDAK_DIAMBIL' AND p.tidak_diambil_pada >= ${r.mulai}
                 AND p.tidak_diambil_pada < ${r.akhir}))
      ) x
       WHERE ${setelahSql(sql.raw("akun_id"), setelah)}
       ORDER BY akun_id
       LIMIT ${batas}`);
    return h.rows.map((b) => b.akun_id);
  },
  async hitung(tx, akunId, r) {
    const h = await tx.execute<{
      selesai: number;
      tidak_diambil: number;
      penolakan: number;
      gagal_tanpa_kirim: number;
      batal_setelah_kirim: number;
    }>(sql`
      SELECT count(*) FILTER (WHERE (i.metode_bayar = 'COD' AND i.status = 'LUNAS'
                                     AND i.lunas_pada >= ${r.mulai} AND i.lunas_pada < ${r.akhir})
                                 OR (i.metode_bayar = 'XENDIT' AND pk.status = 'DITERIMA'
                                     AND pk.diterima_pada >= ${r.mulai} AND pk.diterima_pada < ${r.akhir})
                             )::int AS selesai,
             count(*) FILTER (WHERE i.metode_bayar = 'XENDIT' AND pk.status = 'TIDAK_DIAMBIL'
                                AND pk.tidak_diambil_pada >= ${r.mulai}
                                AND pk.tidak_diambil_pada < ${r.akhir})::int AS tidak_diambil,
             count(*) FILTER (WHERE e.jenis = 'DITOLAK')::int AS penolakan,
             count(*) FILTER (WHERE e.jenis = 'GAGAL_ANTAR'
                                AND (kirim.pertama IS NULL OR kirim.pertama > e.dibuat_pada))::int
               AS gagal_tanpa_kirim,
             count(*) FILTER (WHERE e.jenis = 'GAGAL_ANTAR'
                                AND kirim.pertama <= e.dibuat_pada)::int AS batal_setelah_kirim
        FROM pesanan_individu pi
        JOIN invoice i ON i.id = pi.invoice_id
        LEFT JOIN paket pk ON pk.invoice_id = i.id
        -- T-063 IND-04: jadwal ulang mengosongkan dikirim_pada paket; keberangkatan pertama dari riwayatnya.
        LEFT JOIN LATERAL (
          SELECT LEAST(pk.dikirim_pada, (SELECT min(j.dikirim_pada_lama) FROM jadwal_ulang_antar j
                                          WHERE j.invoice_id = i.id)) AS pertama) kirim ON true
        LEFT JOIN kejadian_antar_cod e
          ON e.invoice_id = i.id AND e.membatalkan
         AND e.dibuat_pada >= ${r.mulai} AND e.dibuat_pada < ${r.akhir}
       WHERE pi.akun_id = ${akunId}`);
    const b = h.rows[0];
    return {
      selesai: b?.selesai ?? 0,
      gagalLain: (b?.tidak_diambil ?? 0) + (b?.gagal_tanpa_kirim ?? 0),
      penolakan: b?.penolakan ?? 0,
      batalSetelahKirim: b?.batal_setelah_kirim ?? 0,
    };
  },
};

/** Sumber yang tersedia saat ini: pesanan grup (paket T-040) + pesanan individu (T-051/T-052c). */
export const SUMBER_KPI_COD_BAWAAN: readonly SumberKpiCod[] = [
  SUMBER_KPI_COD_GRUP,
  SUMBER_KPI_COD_INDIVIDU,
];

export type HasilEvaluasiAkunKpi =
  | {
      readonly jenis: "DIEVALUASI";
      readonly lolos: boolean;
      readonly diaktifkan: boolean;
      readonly dicabut: boolean;
      readonly sebelum: StatusCodAkun;
      readonly sesudah: StatusCodAkun;
      readonly alasanGagal: readonly AlasanGagalKpiCod[];
      /** Lolos, tetapi minggu berakhir sebelum cabut manual → tidak dihitung (K-53 DEFAULT). */
      readonly sebelumCabutManual: boolean;
      /** Lolos, tetapi akun diblokir COD (atau minggu masih masa blokir) → tidak dihitung (K-53, T-072). */
      readonly ditahanBlokir: boolean;
      /** WA-20/21 masuk outbox (false: tanpa perubahan, akun beku, atau WA-21 minggu susulan lama). */
      readonly waDiantre: boolean;
    }
  /** Minggu ini sudah dievaluasi untuk akun ini (rerun) → tanpa perubahan. */
  | { readonly jenis: "SUDAH_ADA" }
  | {
      readonly jenis: "DILEWATI";
      readonly alasan: "AKUN_TIDAK_ADA" | "AKUN_DIHAPUS" | "MINGGU_LEBIH_BARU_SUDAH_DIEVALUASI";
    };

/** Ringkasan `job_run` J-11 untuk menentukan minggu yang perlu dievaluasi (minggu terlewat, §10.1.5). */
export interface StatusJobKpiCod {
  /** `minggu_mulai` terbaru yang SELESAI. */
  readonly terakhirSelesai: string | null;
  /** `minggu_mulai` tertua yang belum SELESAI dan lebih baru dari `terakhirSelesai`. */
  readonly tertuaBelumSelesai: string | null;
}

export interface RepoKpiCod {
  statusJob(): Promise<StatusJobKpiCod>;
  /** Status `job_run` satu minggu (null = belum pernah dijalankan). */
  statusMinggu(mingguMulai: string): Promise<string | null>;
  /** Lease `job_run(kpi-cod:{YYYY-Www})`; null = SELESAI atau dipegang pemegang lain. */
  ambilLease(
    mingguMulai: string,
    pemegang: string,
    sekarang: Date,
    leaseMs: number,
  ): Promise<{ readonly cursor: string | null } | null>;
  /** Simpan cursor (akun terakhir) + perpanjang lease. false = lease sudah bukan milik pemegang ini. */
  simpanKemajuan(
    mingguMulai: string,
    pemegang: string,
    cursor: string,
    leaseSampai: Date,
  ): Promise<boolean>;
  /** SELESAI, atau GAGAL (cursor di-reset agar putaran ulang memeriksa semua akun lagi; yang sudah = no-op). */
  selesaikan(
    mingguMulai: string,
    pemegang: string,
    status: "SELESAI" | "GAGAL",
    sekarang: Date,
  ): Promise<boolean>;
  /** Versi `ambang_kpi_cod` untuk minggu itu (CD-02: `waktuPemilihanAmbangKpiCod`). */
  ambangUntukMinggu(mingguMulai: string): Promise<AmbangCodTersimpan | null>;
  /** Akun yang dievaluasi minggu itu, `akun_id > setelah`, urut naik, maks `batas` (§10.1.2). */
  kandidat(mingguMulai: string, setelah: string | null, batas: number): Promise<string[]>;
  /** Satu transaksi per akun (§10.1.5). */
  evaluasiAkun(
    akunId: string,
    mingguMulai: string,
    ambang: AmbangCodTersimpan,
    sekarang: Date,
  ): Promise<HasilEvaluasiAkunKpi>;
}

export function buatRepoKpiCod(
  db: Db,
  o: { readonly sumber?: readonly SumberKpiCod[] } = {},
): RepoKpiCod {
  const sumber = o.sumber ?? SUMBER_KPI_COD_BAWAAN;
  return {
    async statusJob() {
      const r = await db.execute<{ kunci: string; status: string }>(
        sql`SELECT kunci, status FROM job_run WHERE kunci LIKE 'kpi-cod:%'`,
      );
      let terakhir: string | null = null;
      const belum: string[] = [];
      for (const b of r.rows) {
        const m = mingguMulaiDariLabel(b.kunci.slice("kpi-cod:".length));
        if (m === null) continue;
        if (b.status === "SELESAI") {
          if (terakhir === null || m > terakhir) terakhir = m;
        } else belum.push(m);
      }
      const tertua =
        belum
          .filter((m) => terakhir === null || m > terakhir)
          .sort()
          .at(0) ?? null;
      return { terakhirSelesai: terakhir, tertuaBelumSelesai: tertua };
    },

    async statusMinggu(minggu) {
      const r = await db.execute<{ status: string }>(
        sql`SELECT status FROM job_run WHERE kunci = ${kunciJobKpiCod(minggu)}`,
      );
      return r.rows[0]?.status ?? null;
    },

    ambilLease: (minggu, pemegang, sekarang, leaseMs) =>
      ambilLeaseJob(db, kunciJobKpiCod(minggu), pemegang, sekarang, leaseMs),

    async simpanKemajuan(minggu, pemegang, cursor, leaseSampai) {
      const r = await db.execute(sql`
        UPDATE job_run SET cursor = ${cursor}, lease_sampai = ${leaseSampai}, diubah_pada = now()
         WHERE kunci = ${kunciJobKpiCod(minggu)} AND pemegang = ${pemegang} AND status = 'BERJALAN'`);
      return (r.rowCount ?? 0) === 1;
    },

    async selesaikan(minggu, pemegang, status, sekarang) {
      const r = await db.execute(sql`
        UPDATE job_run SET status = ${status}, selesai_pada = ${sekarang}, lease_sampai = NULL,
               cursor = ${status === "SELESAI" ? sql`cursor` : sql`NULL`}, diubah_pada = now()
         WHERE kunci = ${kunciJobKpiCod(minggu)} AND pemegang = ${pemegang} AND status = 'BERJALAN'`);
      return (r.rowCount ?? 0) === 1;
    },

    ambangUntukMinggu: (minggu) =>
      buatRepoAdminCod(db).ambangBerlakuPada(waktuPemilihanAmbangKpiCod(minggu)),

    async kandidat(minggu, setelah, batas) {
      const r = rentangMingguKpi(minggu);
      // §10.1.2: akun dengan pesanan berstatus akhir minggu itu + akun yang sedang punya hitungan/COD aktif
      // (tanpa pesanan → tetap dievaluasi, sehingga hitungan putus). Gabungan daftar terurut terbatas → ambil
      // `batas` terkecil (benar karena tiap daftar memuat `batas` terkecilnya sendiri).
      const daftar = await Promise.all([
        ...sumber.map((s) => s.akunBerpesanan(db, r, setelah, batas)),
        db
          .execute<{ akun_id: string }>(
            sql`
            SELECT akun_id FROM status_cod
             WHERE (aktif OR minggu_lolos_berturut > 0) AND ${setelahSql(sql.raw("akun_id"), setelah)}
             ORDER BY akun_id LIMIT ${batas}`,
          )
          .then((h) => h.rows.map((b) => b.akun_id)),
      ]);
      return [...new Set(daftar.flat())].sort().slice(0, batas);
    },

    evaluasiAkun: (akunId, minggu, ambang, sekarang) =>
      db.transaction(async (tx): Promise<HasilEvaluasiAkunKpi> => {
        if (galatAmbangKpiCod(ambang).length > 0) {
          // Penjaga lapis kedua (job sudah memeriksa): versi tak lengkap tidak pernah dipakai menilai.
          throw new RangeError("ambang KPI COD tidak valid");
        }
        const r = rentangMingguKpi(minggu);
        // 1. akun FOR SHARE: status akun tidak berubah selama evaluasi (pembekuan menunggu).
        const a = await tx.execute<{ status: string }>(
          sql`SELECT status FROM akun WHERE id = ${akunId} FOR SHARE`,
        );
        const statusAkun = a.rows[0]?.status;
        if (statusAkun === undefined) return { jenis: "DILEWATI", alasan: "AKUN_TIDAK_ADA" };
        // DIBEKUKAN tetap dievaluasi & dicatat (§10.1.6; COD tetap tidak bisa dipakai selama beku).
        if (statusAkun === "DIHAPUS") return { jenis: "DILEWATI", alasan: "AKUN_DIHAPUS" };
        // 2. status_cod FOR UPDATE (cabut manual yang bersamaan menunggu / ditunggu).
        const bacaStatus = async () =>
          (
            await tx.execute<{
              aktif: boolean;
              minggu: number;
              dicabut_manual_pada: Date | string | null;
              blokir_cod: boolean;
              blokir_diubah_pada: Date | string | null;
            }>(sql`
              SELECT aktif, minggu_lolos_berturut AS minggu, dicabut_manual_pada, blokir_cod,
                     blokir_diubah_pada
                FROM status_cod
               WHERE akun_id = ${akunId} FOR UPDATE`)
          ).rows[0];
        let baris = await bacaStatus();
        // 3. Idempoten & urutan: minggu ini (atau minggu lebih baru) sudah dinilai → tidak diubah lagi.
        const sudah = await tx.execute<{ persis: boolean; lebih_baru: boolean }>(sql`
          SELECT COALESCE(bool_or(minggu_mulai = ${minggu}::date), false) AS persis,
                 COALESCE(bool_or(minggu_mulai > ${minggu}::date), false) AS lebih_baru
            FROM kpi_cod_mingguan WHERE akun_id = ${akunId} AND minggu_mulai >= ${minggu}::date`);
        if (sudah.rows[0]?.persis === true) return { jenis: "SUDAH_ADA" };
        if (sudah.rows[0]?.lebih_baru === true) {
          return { jenis: "DILEWATI", alasan: "MINGGU_LEBIH_BARU_SUDAH_DIEVALUASI" };
        }
        // 4. Hitung KPI dari semua sumber.
        let mentah = MENTAH_KPI_COD_KOSONG;
        for (const s of sumber)
          mentah = jumlahkanMentahKpiCod(mentah, await s.hitung(tx, akunId, r));
        const kpi = hitungKpiCod(mentah, ambang);
        const sebelum: StatusCodAkun = baris
          ? { aktif: baris.aktif, mingguLolosBerturut: baris.minggu }
          : { aktif: false, mingguLolosBerturut: 0 };
        // K-53 DEFAULT ("3 minggu baru" setelah cabut manual): minggu lolos yang sudah berakhir sebelum/tepat saat
        // cabut manual tidak menaikkan hitungan (status tetap); minggu gagal tetap mereset.
        const dicabutPada =
          baris?.dicabut_manual_pada === null || baris?.dicabut_manual_pada === undefined
            ? null
            : new Date(baris.dicabut_manual_pada);
        const sebelumCabut = dicabutPada !== null && r.akhir.getTime() <= dicabutPada.getTime();
        // K-53 (T-072): akun diblokir COD tidak pernah naik / aktif lewat KPI; minggu yang berakhir sebelum blokir
        // dilepas juga tidak dihitung. Minggu gagal tetap diproses (hitungan sudah 0 karena blokir mereset).
        const tahanBlokir = tahanLolosKarenaBlokir(
          {
            blokirCod: baris?.blokir_cod === true,
            blokirDiubahPada:
              baris?.blokir_diubah_pada === null || baris?.blokir_diubah_pada === undefined
                ? null
                : new Date(baris.blokir_diubah_pada),
          },
          r.akhir,
          kpi.lolos,
        );
        const t =
          kpi.lolos && (sebelumCabut || tahanBlokir)
            ? { sesudah: sebelum, diaktifkan: false, dicabutOtomatis: false }
            : evaluasiMingguCod(baris ? sebelum : null, kpi.lolos);
        // 5. Riwayat KPI (PK menjaga rerun paralel: yang kalah tidak menulis apa pun).
        const masuk = await tx.execute(sql`
          INSERT INTO kpi_cod_mingguan (akun_id, minggu_mulai, pesanan_selesai, pesanan_total, penolakan,
                                        batal_setelah_kirim, sukses_persen, lolos, ambang_id, dihitung_pada)
          VALUES (${akunId}, ${minggu}::date, ${kpi.pesananSelesai}, ${kpi.pesananTotal}, ${kpi.penolakan},
                  ${kpi.batalSetelahKirim}, ${kpi.suksesPersen}::numeric, ${kpi.lolos}, ${ambang.id},
                  ${sekarang})
          ON CONFLICT (akun_id, minggu_mulai) DO NOTHING
          RETURNING akun_id`);
        if (masuk.rows.length === 0) return { jenis: "SUDAH_ADA" };
        const berubah =
          t.sesudah.aktif !== sebelum.aktif ||
          t.sesudah.mingguLolosBerturut !== sebelum.mingguLolosBerturut;
        if (berubah) {
          if (!baris) {
            // Baris baru hanya netral (trigger); kunci baris yang baru disisipkan tetap posisi status_cod.
            await tx.execute(
              sql`INSERT INTO status_cod (akun_id) VALUES (${akunId}) ON CONFLICT DO NOTHING`,
            );
            baris = await bacaStatus();
            if (!baris || baris.aktif || baris.minggu !== 0) {
              throw new Error("status_cod berubah di tengah evaluasi");
            }
          }
          // 6. Log dulu (trigger memakai SATU log cocok dari transaksi ini), lalu UPDATE.
          await tx.execute(sql`
            INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum,
                                        minggu_sesudah, minggu_mulai, ambang_id)
            VALUES (${akunId}, 'EVALUASI_MINGGUAN', ${sebelum.aktif}, ${t.sesudah.aktif},
                    ${sebelum.mingguLolosBerturut}, ${t.sesudah.mingguLolosBerturut}, ${minggu}::date,
                    ${ambang.id})`);
          const u = await tx.execute(sql`
            UPDATE status_cod
               SET aktif = ${t.sesudah.aktif}, minggu_lolos_berturut = ${t.sesudah.mingguLolosBerturut},
                   diubah_pada = ${sekarang}
             WHERE akun_id = ${akunId} AND aktif = ${sebelum.aktif}
               AND minggu_lolos_berturut = ${sebelum.mingguLolosBerturut}`);
          if ((u.rowCount ?? 0) !== 1) throw new Error("status_cod berubah di tengah evaluasi");
        }
        // 7. WA-20 / WA-21 lewat outbox (jam tenang → 07.00; satu kunci per akun per minggu).
        //    WA-20 tidak ke akun DIBEKUKAN (COD tidak bisa dipakai selama beku, §10.1.6).
        //    WA-21 berbunyi "minggu lalu": hanya untuk minggu lalu; minggu susulan yang lebih lama → tanpa WA.
        const kirimWa =
          (t.diaktifkan && statusAkun === "AKTIF") ||
          (t.dicabutOtomatis && minggu === mingguEvaluasiBawaan(sekarang));
        if (kirimWa) {
          const payload = t.diaktifkan
            ? {
                template: "cod_aktif",
                akunId,
                ref: { jenis: "akun", id: akunId },
                parameter: { tanggal: tanggalWibDari(sekarang) },
                kritis: false,
              }
            : {
                template: "cod_dicabut_kpi",
                akunId,
                ref: { jenis: "akun", id: akunId },
                parameter: {
                  alasanKpi: kpi.alasanGagal[0] ?? "PESANAN_SELESAI_KURANG",
                  alasanLain: kpi.alasanGagal.length > 1,
                },
                kritis: false,
              };
          await tx.execute(sql`
            INSERT INTO outbox (jenis, kunci_idempotensi, payload, kirim_setelah, kedaluwarsa_pesan, kritis)
            VALUES ('WA', ${kunciWaStatusCod(akunId, minggu)}, ${JSON.stringify(payload)}::jsonb,
                    ${sekarang}, ${new Date(sekarang.getTime() + BASI_WA_STATUS_COD_MS)}, false)
            ON CONFLICT (kunci_idempotensi) DO NOTHING`);
        }
        return {
          jenis: "DIEVALUASI",
          lolos: kpi.lolos,
          diaktifkan: t.diaktifkan,
          dicabut: t.dicabutOtomatis,
          sebelum,
          sesudah: t.sesudah,
          alasanGagal: kpi.alasanGagal,
          sebelumCabutManual: kpi.lolos && sebelumCabut,
          ditahanBlokir: tahanBlokir,
          waDiantre: kirimWa,
        };
      }),
  };
}
