// Repositori COD (T-034; docs/flow/pembayaran.md §4.3, §10, §12.4). Aturan ada di @nekat/domain `cod/aturan.ts`.
//
// URUTAN KUNCI (pembayaran.md §3.5; posisi `status_cod` ditetapkan T-034):
//   … invoice → pembayaran → akun (FOR SHARE) → status_cod (FOR SHARE / FOR UPDATE) → akun_saldo (terakhir).
//   - Cek kelayakan di transaksi penerbitan: `akun` FOR SHARE (status tidak berubah) lalu `status_cod` FOR UPDATE
//     (T-060/CD-10: penerbitan COD akun yang sama berurutan sehingga hitungan "pesanan COD terbuka" tidak bisa
//     dibalap) → cabut manual yang bersamaan menunggu sampai penerbitan selesai (atau sebaliknya): COD tidak
//     pernah diterbitkan untuk akun yang pencabutannya sudah COMMIT. Tampilan (pratinjau) tetap FOR SHARE.
//   - Cabut manual: `akun` FOR SHARE → `status_cod` FOR UPDATE → log_status_cod + log_admin + log_audit.
//   - Job T-042 (belum dibangun) WAJIB memakai urutan yang sama per akun.
// Ubah nilai KPI: kunci advisory `ambang_kpi_cod` (satu penyimpan pada satu waktu) + kunci optimistik id versi.
// Batas Rp per pesanan hanya DIBACA (keputusan §2; tidak diubah lewat panel, pagar DB di migrasi 0021).
import {
  AMBANG_KPI_COD_KEPUTUSAN,
  bacaBatasCod,
  bpDariPersen,
  cabutCodManual,
  cekKelayakanCod,
  ubahBlokirCod,
  galatAmbangKpiCod,
  GalatCod,
  KUNCI_KONFIG_COD,
  persenDariBp,
  samarkanHp,
  validasiAlasanCabut,
  type CaraKirimCod,
  type HasilKelayakanCod,
  type JenisPesananCod,
  type NilaiAmbangKpiCod,
  type StatusCodAkun,
} from "@nekat/domain";
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { logAdmin, logAudit } from "../skema/index.js";
import { GalatRepoAdmin, type Halaman, type KonteksLog } from "./admin-katalog.js";
import type { Tx } from "./ledger-saldo.js";

const tgl = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;

/** Kunci advisory transaksi untuk penyimpanan versi nilai KPI COD (serial, tanpa UPDATE tabel append-only). */
const KUNCI_ADVISORY_AMBANG = "ambang_kpi_cod";

// ---------------------------------------------------------------------------------------------------
// Cek kelayakan (dipanggil DI DALAM transaksi penerbitan pesanan individu)
// ---------------------------------------------------------------------------------------------------

export interface MasukanCekCodTx {
  /** Selalu dari sesi pembeli. */
  readonly akunId: string;
  readonly jenisPesanan: JenisPesananCod;
  /** P-18: total sebelum potongan saldo, dihitung server. */
  readonly totalSebelumSaldoRp: number;
  readonly caraKirim: CaraKirimCod;
  /**
   * "TERBIT" = transaksi penerbitan: `status_cod` FOR UPDATE (CD-10, serial per akun). Bawaan "TAMPILAN" =
   * FOR SHARE (pratinjau; penerbitan selalu cek ulang).
   */
  readonly mode?: "TERBIT" | "TAMPILAN";
  /** Invoice yang sedang diterbitkan transaksi ini (sudah disisipkan) — tidak ikut dihitung "terbuka". */
  readonly invoiceIdBaru?: string;
}

/**
 * CD-10: pesanan COD akun yang masih TERBUKA = invoice COD (selalu INDIVIDU, K-31) berstatus `DITERBITKAN`
 * (belum LUNAS, belum DIBATALKAN). Dibaca SETELAH `status_cod` dikunci FOR UPDATE di jalur terbit, sehingga
 * penerbitan COD lain akun yang sama (yang memegang kunci itu sampai COMMIT) sudah terlihat.
 */
async function hitungCodTerbuka(
  tx: Tx,
  akunId: string,
  kecuali: string | undefined,
): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM invoice
     WHERE pembayar_akun_id = ${akunId} AND metode_bayar = 'COD' AND status = 'DITERBITKAN'
       ${kecuali === undefined ? sql`` : sql`AND id <> ${kecuali}`}`);
  return r.rows[0]?.n ?? 0;
}

async function bacaBatas(q: Tx | Db): Promise<number | null> {
  const r = await q.execute<{ nilai: unknown }>(
    sql`SELECT nilai FROM konfigurasi WHERE kunci = ${KUNCI_KONFIG_COD.batasPerPesananRp}`,
  );
  return bacaBatasCod(r.rows[0]?.nilai ?? null);
}

/**
 * `COD.cekKelayakan` (§12.4) di dalam transaksi pemanggil, setelah invoice/pembayaran dikunci dan SEBELUM
 * `akun_saldo`. Pesanan grup ditolak tanpa menyentuh DB (K-31). Akun tidak ada → ditolak (AKUN_DIBEKUKAN).
 * Kunci FOR SHARE dipegang sampai transaksi pemanggil selesai.
 */
export async function cekKelayakanCodDalamTx(
  tx: Tx,
  m: MasukanCekCodTx,
): Promise<HasilKelayakanCod> {
  if (m.jenisPesanan !== "INDIVIDU") {
    return cekKelayakanCod({
      jenisPesanan: m.jenisPesanan,
      statusAkun: "",
      statusCod: null,
      totalSebelumSaldoRp: m.totalSebelumSaldoRp,
      caraKirim: m.caraKirim,
      batasRp: null,
      jumlahCodTerbuka: 0,
    });
  }
  const a = await tx.execute<{ status: string }>(
    sql`SELECT status FROM akun WHERE id = ${m.akunId} FOR SHARE`,
  );
  const kunci = m.mode === "TERBIT" ? sql`FOR UPDATE` : sql`FOR SHARE`;
  const s = await tx.execute<{ aktif: boolean; minggu: number }>(
    sql`SELECT aktif, minggu_lolos_berturut AS minggu FROM status_cod WHERE akun_id = ${m.akunId} ${kunci}`,
  );
  const baris = s.rows[0];
  return cekKelayakanCod({
    jenisPesanan: m.jenisPesanan,
    statusAkun: a.rows[0]?.status ?? "TIDAK_ADA",
    statusCod: baris ? { aktif: baris.aktif, mingguLolosBerturut: baris.minggu } : null,
    totalSebelumSaldoRp: m.totalSebelumSaldoRp,
    caraKirim: m.caraKirim,
    batasRp: await bacaBatas(tx),
    jumlahCodTerbuka: await hitungCodTerbuka(tx, m.akunId, m.invoiceIdBaru),
  });
}

// ---------------------------------------------------------------------------------------------------
// Pembeli: status COD akun sesi (tanpa kunci; hanya tampilan — penerbitan selalu cek ulang di dalam kunci)
// ---------------------------------------------------------------------------------------------------

export interface StatusCodPembeli {
  /** true hanya bila akun AKTIF, COD aktif (≥ 3 minggu), dan batas terkonfigurasi. */
  readonly tersedia: boolean;
  /** Batas per pesanan; null bila tidak tersedia (tidak dibocorkan ke akun yang belum layak). */
  readonly batasRp: number | null;
}

export interface RepoCodPembeli {
  statusSaya(akunId: string): Promise<StatusCodPembeli>;
}

export function buatRepoCodPembeli(db: Db): RepoCodPembeli {
  return {
    async statusSaya(akunId) {
      const r = await db.execute<{
        status: string;
        aktif: boolean | null;
        minggu: number | null;
      }>(sql`
        SELECT a.status, s.aktif, s.minggu_lolos_berturut AS minggu
          FROM akun a LEFT JOIN status_cod s ON s.akun_id = a.id
         WHERE a.id = ${akunId}`);
      const b = r.rows[0];
      if (!b) return { tersedia: false, batasRp: null };
      // Cek "contoh" pesanan individu antar rumah senilai 1 rupiah: hanya status akun, kelayakan, & batas.
      const h = cekKelayakanCod({
        jenisPesanan: "INDIVIDU",
        statusAkun: b.status,
        statusCod:
          b.aktif === null ? null : { aktif: b.aktif, mingguLolosBerturut: Number(b.minggu) },
        totalSebelumSaldoRp: 1,
        caraKirim: "ANTAR_RUMAH",
        batasRp: await bacaBatas(db),
        // Status kelayakan AKUN (bukan per pesanan): pesanan COD terbuka (CD-10) dicek di pratinjau/terbit.
        jumlahCodTerbuka: 0,
      });
      return h.boleh ? { tersedia: true, batasRp: h.batasRp } : { tersedia: false, batasRp: null };
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------------------------------

export const KATEGORI_COD = [
  "LAYAK",
  "BERJALAN",
  "DIBLOKIR",
  "DICABUT_MANUAL",
  "BELUM_LAYAK",
] as const;
export type KategoriCod = (typeof KATEGORI_COD)[number];

/**
 * Kategori tampilan: DIBLOKIR (K-53, T-072) › LAYAK (aktif) › BERJALAN (hitungan > 0) › DICABUT_MANUAL (jejak
 * cabut) › BELUM_LAYAK. Akun diblokir tidak pernah aktif/berjalan (CHECK + trigger 0032).
 */
export function kategoriCod(s: {
  aktif: boolean;
  mingguLolosBerturut: number;
  dicabutManualPada: Date | null;
  blokirCod?: boolean;
}): KategoriCod {
  if (s.blokirCod === true) return "DIBLOKIR";
  if (s.aktif) return "LAYAK";
  if (s.mingguLolosBerturut > 0) return "BERJALAN";
  if (s.dicabutManualPada !== null) return "DICABUT_MANUAL";
  return "BELUM_LAYAK";
}

export interface BarisCodAdmin {
  readonly akunId: string;
  /** HP tersamar hanya untuk admin ber-izin `pii.lihat`; selain itu null. */
  readonly hpSamar: string | null;
  readonly statusAkun: string;
  readonly kategori: KategoriCod;
  readonly aktif: boolean;
  readonly mingguLolosBerturut: number;
  readonly dicabutManualPada: Date | null;
  /** K-53 (T-072): akun ditandai "blokir COD" (COD tidak bisa lolos lagi sampai dilepas admin). */
  readonly blokirCod: boolean;
  /** "0" = akun belum punya baris status_cod. */
  readonly versi: string;
  readonly diubahPada: Date | null;
}

export interface LogCodAdmin {
  readonly id: number;
  readonly jenis: string;
  readonly aktifSebelum: boolean;
  readonly aktifSesudah: boolean;
  readonly mingguSebelum: number;
  readonly mingguSesudah: number;
  readonly mingguMulai: string | null;
  readonly adminNama: string | null;
  readonly alasan: string | null;
  readonly dibuatPada: Date;
}

export interface DetailCodAdmin extends BarisCodAdmin {
  readonly alasanCabut: string | null;
  readonly dicabutOlehNama: string | null;
  /** Jejak blokir / lepas blokir terakhir (K-53). */
  readonly blokirDiubahPada: Date | null;
  readonly blokirOlehNama: string | null;
  readonly alasanBlokir: string | null;
  readonly log: readonly LogCodAdmin[];
}

export interface AmbangCodTersimpan extends NilaiAmbangKpiCod {
  readonly id: string;
  readonly sumber: "ADMIN" | "BAWAAN_KEPUTUSAN";
  readonly berlakuMulai: Date;
  readonly dibuatOlehNama: string | null;
  readonly alasan: string | null;
}

export interface PanelAmbangCod {
  /** Versi terbaru (berlaku sejak `berlakuMulai`). null = belum ada versi → evaluasi tidak bisa jalan. */
  readonly berlaku: AmbangCodTersimpan | null;
  readonly riwayat: readonly AmbangCodTersimpan[];
  /** Batas per pesanan dari konfigurasi (keputusan §2); hanya dibaca. null = kosong/rusak (COD mati). */
  readonly batasRp: number | null;
  /** Nilai usulan keputusan §2 (untuk tampilan pembanding). */
  readonly usulan: NilaiAmbangKpiCod;
}

export interface FilterCodAdmin {
  readonly kategori?: KategoriCod;
  /** Nomor HP E.164 persis (rute hanya mengizinkan untuk pemegang `pii.lihat`). */
  readonly hp?: string;
}

export interface RepoAdminCod {
  daftar(
    f: FilterCodAdmin,
    halaman: number,
    perHalaman: number,
    o: { readonly pii: boolean },
  ): Promise<Halaman<BarisCodAdmin>>;
  detail(akunId: string, o: { readonly pii: boolean }): Promise<DetailCodAdmin | null>;
  /** §10.5: cabut manual. Versi beda → KONFLIK; tidak ada yang dicabut → DITOLAK. */
  cabut(m: {
    readonly akunId: string;
    readonly versiSebelum: string;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<{
    readonly aktif: boolean;
    readonly mingguLolosBerturut: number;
    readonly versi: string;
  }>;
  /**
   * K-53 (T-072): tandai / lepas "blokir COD". Blokir ikut mencabut COD aktif / hitungan berjalan (CABUT_MANUAL,
   * hitungan 0). Versi beda → KONFLIK; blokir sudah sama → DITOLAK.
   */
  ubahBlokir(m: {
    readonly akunId: string;
    readonly versiSebelum: string;
    readonly blokir: boolean;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<{
    readonly aktif: boolean;
    readonly mingguLolosBerturut: number;
    readonly blokirCod: boolean;
    readonly versi: string;
  }>;
  panelAmbang(): Promise<PanelAmbangCod>;
  /** Versi baru nilai KPI (append-only). `versiSebelumId` = id versi yang dilihat admin (null = belum ada). */
  simpanAmbang(m: {
    readonly nilai: NilaiAmbangKpiCod;
    readonly versiSebelumId: string | null;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<AmbangCodTersimpan>;
  /** Port T-042: versi yang berlaku pada waktu tertentu (berlaku_mulai ≤ waktu, terbaru). */
  ambangBerlakuPada(waktu: Date): Promise<AmbangCodTersimpan | null>;
}

const SELECT_AMBANG = sql`
  SELECT k.id, k.min_pesanan_selesai, k.min_sukses_persen::text AS persen, k.maks_penolakan,
         k.maks_batal_setelah_kirim, k.sumber, k.berlaku_mulai, k.alasan, ad.nama AS admin_nama
    FROM ambang_kpi_cod k LEFT JOIN admin ad ON ad.id = k.dibuat_oleh`;

function keAmbang(r: Record<string, unknown>): AmbangCodTersimpan {
  const angka = (v: unknown) => (v === null || v === undefined ? -1 : Number(v));
  return {
    id: String(r["id"]),
    // Versi lama tak lengkap (sebelum 0021) → -1: tampil "tidak valid", evaluasi wajib menolak.
    minPesananSelesai: angka(r["min_pesanan_selesai"]),
    minSuksesBp: typeof r["persen"] === "string" ? (bpDariPersen(r["persen"]) ?? -1) : -1,
    maksPenolakan: angka(r["maks_penolakan"]),
    maksBatalSetelahKirim: angka(r["maks_batal_setelah_kirim"]),
    sumber: r["sumber"] === "BAWAAN_KEPUTUSAN" ? "BAWAAN_KEPUTUSAN" : "ADMIN",
    berlakuMulai: tgl(r["berlaku_mulai"]) ?? new Date(0),
    dibuatOlehNama: (r["admin_nama"] as string | null) ?? null,
    alasan: (r["alasan"] as string | null) ?? null,
  };
}

const KOLOM_BARIS = sql`
  a.id AS akun_id, a.status AS status_akun, a.nomor_hp_e164,
  COALESCE(s.aktif, false) AS aktif, COALESCE(s.minggu_lolos_berturut, 0) AS minggu,
  s.dicabut_manual_pada, COALESCE(s.blokir_cod, false) AS blokir_cod,
  COALESCE(s.versi, 0)::text AS versi, s.diubah_pada`;

function keBaris(r: Record<string, unknown>, pii: boolean): BarisCodAdmin {
  const dasar = {
    aktif: r["aktif"] === true,
    mingguLolosBerturut: Number(r["minggu"]),
    dicabutManualPada: tgl(r["dicabut_manual_pada"]),
    blokirCod: r["blokir_cod"] === true,
  };
  return {
    akunId: String(r["akun_id"]),
    hpSamar: pii ? samarkanHp((r["nomor_hp_e164"] as string | null) ?? null) : null,
    statusAkun: String(r["status_akun"]),
    kategori: kategoriCod(dasar),
    ...dasar,
    versi: String(r["versi"]),
    diubahPada: tgl(r["diubah_pada"]),
  };
}

function filterKategori(k: KategoriCod | undefined): SQL {
  switch (k) {
    case "LAYAK":
      return sql`s.aktif AND NOT s.blokir_cod`;
    case "BERJALAN":
      return sql`NOT s.aktif AND s.minggu_lolos_berturut > 0 AND NOT s.blokir_cod`;
    case "DIBLOKIR":
      return sql`s.blokir_cod`;
    case "DICABUT_MANUAL":
      return sql`NOT s.aktif AND s.minggu_lolos_berturut = 0 AND s.dicabut_manual_pada IS NOT NULL
                 AND NOT s.blokir_cod`;
    case "BELUM_LAYAK":
      return sql`NOT s.aktif AND s.minggu_lolos_berturut = 0 AND s.dicabut_manual_pada IS NULL
                 AND NOT s.blokir_cod`;
    default:
      return sql`TRUE`;
  }
}

export function buatRepoAdminCod(db: Db): RepoAdminCod {
  return {
    async daftar(f, halaman, perHalaman, o) {
      // Pencarian HP: semua akun (termasuk tanpa baris status_cod). Tanpa HP: hanya akun yang punya status COD.
      const dari =
        f.hp !== undefined
          ? sql`akun a LEFT JOIN status_cod s ON s.akun_id = a.id WHERE a.nomor_hp_e164 = ${f.hp}`
          : sql`status_cod s JOIN akun a ON a.id = s.akun_id WHERE ${filterKategori(f.kategori)}`;
      const [isi, total] = await Promise.all([
        db.execute(sql`
          SELECT ${KOLOM_BARIS} FROM ${dari}
           ORDER BY COALESCE(s.aktif, false) DESC, COALESCE(s.minggu_lolos_berturut, 0) DESC,
                    s.diubah_pada DESC NULLS LAST, a.id
           LIMIT ${perHalaman} OFFSET ${(halaman - 1) * perHalaman}`),
        db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${dari}`),
      ]);
      return { isi: isi.rows.map((r) => keBaris(r, o.pii)), total: total.rows[0]?.n ?? 0 };
    },

    async detail(akunId, o) {
      const r = await db.execute(sql`
        SELECT ${KOLOM_BARIS}, s.alasan_cabut, ad.nama AS dicabut_oleh_nama,
               s.blokir_diubah_pada, s.alasan_blokir, ab.nama AS blokir_oleh_nama
          FROM akun a LEFT JOIN status_cod s ON s.akun_id = a.id
          LEFT JOIN admin ad ON ad.id = s.dicabut_oleh
          LEFT JOIN admin ab ON ab.id = s.blokir_oleh
         WHERE a.id = ${akunId}`);
      const b = r.rows[0];
      if (!b) return null;
      const log = await db.execute(sql`
        SELECT l.id, l.jenis, l.aktif_sebelum, l.aktif_sesudah, l.minggu_sebelum, l.minggu_sesudah,
               l.minggu_mulai::text AS minggu_mulai, l.alasan, l.dibuat_pada, ad.nama AS admin_nama
          FROM log_status_cod l LEFT JOIN admin ad ON ad.id = l.admin_id
         WHERE l.akun_id = ${akunId}
         ORDER BY l.id DESC LIMIT 50`);
      return {
        ...keBaris(b, o.pii),
        alasanCabut: (b["alasan_cabut"] as string | null) ?? null,
        dicabutOlehNama: (b["dicabut_oleh_nama"] as string | null) ?? null,
        blokirDiubahPada: tgl(b["blokir_diubah_pada"]),
        blokirOlehNama: (b["blokir_oleh_nama"] as string | null) ?? null,
        alasanBlokir: (b["alasan_blokir"] as string | null) ?? null,
        log: log.rows.map((l) => ({
          id: Number(l["id"]),
          jenis: String(l["jenis"]),
          aktifSebelum: l["aktif_sebelum"] === true,
          aktifSesudah: l["aktif_sesudah"] === true,
          mingguSebelum: Number(l["minggu_sebelum"]),
          mingguSesudah: Number(l["minggu_sesudah"]),
          mingguMulai: (l["minggu_mulai"] as string | null) ?? null,
          adminNama: (l["admin_nama"] as string | null) ?? null,
          alasan: (l["alasan"] as string | null) ?? null,
          dibuatPada: tgl(l["dibuat_pada"]) ?? new Date(0),
        })),
      };
    },

    cabut: (m) =>
      db.transaction(async (tx) => {
        let alasan: string;
        try {
          alasan = validasiAlasanCabut(m.log.alasan);
        } catch (e) {
          if (e instanceof GalatCod) throw new GalatRepoAdmin("DITOLAK", e.message);
          throw e;
        }
        // 1. akun FOR SHARE (status tidak berubah selama transaksi) → 2. status_cod FOR UPDATE.
        const a = await tx.execute<{ id: string }>(
          sql`SELECT id FROM akun WHERE id = ${m.akunId} FOR SHARE`,
        );
        if (!a.rows[0]) throw new GalatRepoAdmin("TIDAK_ADA", "Akun tidak ditemukan.");
        const s = await tx.execute<{ aktif: boolean; minggu: number; versi: string }>(sql`
          SELECT aktif, minggu_lolos_berturut AS minggu, versi::text AS versi
            FROM status_cod WHERE akun_id = ${m.akunId} FOR UPDATE`);
        const b = s.rows[0];
        const versiKini = b?.versi ?? "0";
        if (versiKini !== m.versiSebelum) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Status COD akun ini sudah berubah. Muat ulang lalu periksa lagi.",
          );
        }
        const sebelum: StatusCodAkun = b
          ? { aktif: b.aktif, mingguLolosBerturut: b.minggu }
          : { aktif: false, mingguLolosBerturut: 0 };
        let sesudah: StatusCodAkun;
        try {
          sesudah = cabutCodManual(b ? sebelum : null);
        } catch (e) {
          if (e instanceof GalatCod) {
            throw new GalatRepoAdmin("DITOLAK", e.message);
          }
          throw e;
        }
        // Log dulu: trigger status_cod_jaga memakai SATU log yang cocok (transaksi ini, OLD → NEW) saat UPDATE.
        await tx.execute(sql`
          INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum,
                                      minggu_sesudah, admin_id, alasan)
          VALUES (${m.akunId}, 'CABUT_MANUAL', ${sebelum.aktif}, ${sesudah.aktif},
                  ${sebelum.mingguLolosBerturut}, ${sesudah.mingguLolosBerturut}, ${m.log.adminId}, ${alasan})`);
        const u = await tx.execute<{ versi: string }>(sql`
          UPDATE status_cod
             SET aktif = ${sesudah.aktif}, minggu_lolos_berturut = ${sesudah.mingguLolosBerturut},
                 dicabut_manual_pada = clock_timestamp(), dicabut_oleh = ${m.log.adminId},
                 alasan_cabut = ${alasan}
           WHERE akun_id = ${m.akunId} AND versi::text = ${versiKini}
          RETURNING versi::text AS versi`);
        const versiBaru = u.rows[0]?.versi;
        if (versiBaru === undefined) {
          throw new GalatRepoAdmin("KONFLIK", "Status COD akun ini sudah berubah. Coba lagi.");
        }
        await tx.insert(logAdmin).values({
          adminId: m.log.adminId,
          izinKode: m.log.izinKode,
          entitasJenis: "status_cod",
          entitasId: m.akunId,
          sebelum: { ...sebelum },
          sesudah: { ...sesudah },
          alasan,
          ipHmac: m.log.ipHmac,
        });
        await tx.insert(logAudit).values({
          jenis: "COD_DICABUT_MANUAL",
          aktor: "ADMIN",
          refJenis: "akun",
          refId: m.akunId,
          data: { adminId: m.log.adminId, sebelum: { ...sebelum }, sesudah: { ...sesudah } },
        });
        return { ...sesudah, versi: versiBaru };
      }),

    ubahBlokir: (m) =>
      db.transaction(async (tx) => {
        let alasan: string;
        try {
          alasan = validasiAlasanCabut(m.log.alasan);
        } catch (e) {
          if (e instanceof GalatCod) throw new GalatRepoAdmin("DITOLAK", e.message);
          throw e;
        }
        // Urutan kunci sama dengan cabut manual & job KPI: akun FOR SHARE → status_cod FOR UPDATE.
        const a = await tx.execute<{ id: string }>(
          sql`SELECT id FROM akun WHERE id = ${m.akunId} FOR SHARE`,
        );
        if (!a.rows[0]) throw new GalatRepoAdmin("TIDAK_ADA", "Akun tidak ditemukan.");
        const baca = () =>
          tx.execute<{ aktif: boolean; minggu: number; versi: string; blokir: boolean }>(sql`
            SELECT aktif, minggu_lolos_berturut AS minggu, versi::text AS versi, blokir_cod AS blokir
              FROM status_cod WHERE akun_id = ${m.akunId} FOR UPDATE`);
        let b = (await baca()).rows[0];
        const versiKini = b?.versi ?? "0";
        if (versiKini !== m.versiSebelum) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Status COD akun ini sudah berubah. Muat ulang lalu periksa lagi.",
          );
        }
        const sebelum: StatusCodAkun = b
          ? { aktif: b.aktif, mingguLolosBerturut: b.minggu }
          : { aktif: false, mingguLolosBerturut: 0 };
        let hasil: ReturnType<typeof ubahBlokirCod>;
        try {
          hasil = ubahBlokirCod(sebelum, b?.blokir === true, m.blokir);
        } catch (e) {
          if (e instanceof GalatCod) throw new GalatRepoAdmin("DITOLAK", e.message);
          throw e;
        }
        if (!b) {
          // Baris baru hanya netral (trigger), lalu dikunci di posisi status_cod.
          await tx.execute(
            sql`INSERT INTO status_cod (akun_id) VALUES (${m.akunId}) ON CONFLICT DO NOTHING`,
          );
          b = (await baca()).rows[0];
          if (!b || b.aktif || b.minggu !== 0 || b.blokir) {
            throw new GalatRepoAdmin("KONFLIK", "Status COD akun ini sudah berubah. Coba lagi.");
          }
        }
        const sesudah = hasil.sesudah;
        // Log dulu (trigger status_cod_jaga mencocokkan log dari transaksi ini): CABUT_MANUAL bila ada yang
        // dicabut, lalu BLOKIR / BUKA_BLOKIR (aktif & minggu = nilai sesudah pencabutan).
        if (hasil.ikutCabut) {
          await tx.execute(sql`
            INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum,
                                        minggu_sesudah, admin_id, alasan)
            VALUES (${m.akunId}, 'CABUT_MANUAL', ${sebelum.aktif}, ${sesudah.aktif},
                    ${sebelum.mingguLolosBerturut}, ${sesudah.mingguLolosBerturut}, ${m.log.adminId},
                    ${alasan})`);
        }
        await tx.execute(sql`
          INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum,
                                      minggu_sesudah, admin_id, alasan)
          VALUES (${m.akunId}, ${m.blokir ? "BLOKIR" : "BUKA_BLOKIR"}, ${sesudah.aktif}, ${sesudah.aktif},
                  ${sesudah.mingguLolosBerturut}, ${sesudah.mingguLolosBerturut}, ${m.log.adminId},
                  ${alasan})`);
        const cabut = hasil.ikutCabut
          ? sql`, dicabut_manual_pada = clock_timestamp(), dicabut_oleh = ${m.log.adminId},
                 alasan_cabut = ${alasan}`
          : sql``;
        const u = await tx.execute<{ versi: string }>(sql`
          UPDATE status_cod
             SET aktif = ${sesudah.aktif}, minggu_lolos_berturut = ${sesudah.mingguLolosBerturut},
                 blokir_cod = ${m.blokir}, blokir_diubah_pada = clock_timestamp(),
                 blokir_oleh = ${m.log.adminId}, alasan_blokir = ${alasan}, diubah_pada = now() ${cabut}
           WHERE akun_id = ${m.akunId}
          RETURNING versi::text AS versi`);
        const versiBaru = u.rows[0]?.versi;
        if (versiBaru === undefined) {
          throw new GalatRepoAdmin("KONFLIK", "Status COD akun ini sudah berubah. Coba lagi.");
        }
        const ringkas = (x: StatusCodAkun, blokir: boolean) => ({ ...x, blokirCod: blokir });
        await tx.insert(logAdmin).values({
          adminId: m.log.adminId,
          izinKode: m.log.izinKode,
          entitasJenis: "status_cod",
          entitasId: m.akunId,
          sebelum: ringkas(sebelum, !m.blokir),
          sesudah: ringkas(sesudah, m.blokir),
          alasan,
          ipHmac: m.log.ipHmac,
        });
        await tx.insert(logAudit).values({
          jenis: m.blokir ? "COD_DIBLOKIR" : "COD_BLOKIR_DILEPAS",
          aktor: "ADMIN",
          refJenis: "akun",
          refId: m.akunId,
          data: {
            adminId: m.log.adminId,
            ikutCabut: hasil.ikutCabut,
            sebelum: ringkas(sebelum, !m.blokir),
            sesudah: ringkas(sesudah, m.blokir),
          },
        });
        return { ...sesudah, blokirCod: m.blokir, versi: versiBaru };
      }),

    async panelAmbang() {
      const [r, batasRp] = await Promise.all([
        db.execute(sql`${SELECT_AMBANG} ORDER BY k.berlaku_mulai DESC, k.id DESC LIMIT 20`),
        bacaBatas(db),
      ]);
      const riwayat = r.rows.map(keAmbang);
      return { berlaku: riwayat[0] ?? null, riwayat, batasRp, usulan: AMBANG_KPI_COD_KEPUTUSAN };
    },

    simpanAmbang: (m) =>
      db.transaction(async (tx) => {
        if (galatAmbangKpiCod(m.nilai).length > 0) {
          throw new GalatRepoAdmin("DITOLAK", "Nilai KPI COD tidak valid.");
        }
        const alasan = m.log.alasan.trim();
        if (alasan.length < 3 || alasan.length > 500) {
          throw new GalatRepoAdmin("DITOLAK", "Alasan wajib diisi (3–500 karakter).");
        }
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${KUNCI_ADVISORY_AMBANG}))`);
        const kini = await tx.execute(
          sql`${SELECT_AMBANG} ORDER BY k.berlaku_mulai DESC, k.id DESC LIMIT 1`,
        );
        const lama = kini.rows[0] ? keAmbang(kini.rows[0]) : null;
        if ((lama?.id ?? null) !== m.versiSebelumId) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Nilai KPI COD sudah diubah admin lain. Muat ulang lalu periksa lagi.",
          );
        }
        // Berlaku sejak sekarang, selalu lebih baru dari versi sebelumnya (urutan versi tegas).
        const baru = await tx.execute<{ id: string }>(sql`
          INSERT INTO ambang_kpi_cod (min_pesanan_selesai, min_sukses_persen, maks_penolakan,
                                      maks_batal_setelah_kirim, berlaku_mulai, dibuat_oleh, sumber, alasan)
          VALUES (${m.nilai.minPesananSelesai}, ${persenDariBp(m.nilai.minSuksesBp)}::numeric,
                  ${m.nilai.maksPenolakan}, ${m.nilai.maksBatalSetelahKirim},
                  GREATEST(clock_timestamp(),
                           COALESCE((SELECT max(berlaku_mulai) FROM ambang_kpi_cod), '-infinity')
                             + interval '1 microsecond'),
                  ${m.log.adminId}, 'ADMIN', ${alasan})
          RETURNING id`);
        const id = String(baru.rows[0]?.id);
        const r = await tx.execute(sql`${SELECT_AMBANG} WHERE k.id = ${id}`);
        const simpan = keAmbang(r.rows[0] ?? {});
        const nilai = (a: NilaiAmbangKpiCod) => ({
          minPesananSelesai: a.minPesananSelesai,
          minSuksesBp: a.minSuksesBp,
          maksPenolakan: a.maksPenolakan,
          maksBatalSetelahKirim: a.maksBatalSetelahKirim,
        });
        await tx.insert(logAdmin).values({
          adminId: m.log.adminId,
          izinKode: m.log.izinKode,
          entitasJenis: "ambang_kpi_cod",
          entitasId: id,
          sebelum: lama ? { id: lama.id, ...nilai(lama) } : null,
          sesudah: { id, ...nilai(simpan) },
          alasan,
          ipHmac: m.log.ipHmac,
        });
        await tx.insert(logAudit).values({
          jenis: "COD_AMBANG_DIUBAH",
          aktor: "ADMIN",
          refJenis: "ambang_kpi_cod",
          refId: id,
          data: { adminId: m.log.adminId, sebelumId: lama?.id ?? null, nilai: nilai(simpan) },
        });
        return simpan;
      }),

    async ambangBerlakuPada(waktu) {
      const r = await db.execute(sql`
        ${SELECT_AMBANG} WHERE k.berlaku_mulai <= ${waktu.toISOString()}::timestamptz
        ORDER BY k.berlaku_mulai DESC, k.id DESC LIMIT 1`);
      return r.rows[0] ? keAmbang(r.rows[0]) : null;
    },
  };
}
