// KPI COD mingguan (T-042; docs/flow/pembayaran.md §10.1, T-010 J-11). Fungsi murni, tanpa DB.
// Keputusan yang mengikat:
//   §2 / §14 "2"  nilai KPI final = usulan §2, disimpan di `ambang_kpi_cod` (bisa diubah admin, TIDAK di-hardcode
//                 di sini — `AMBANG_KPI_COD_KEPUTUSAN` hanya pembanding tampilan/tes).
//   §2            gagal 1 minggu → COD dicabut & hitungan mulai lagi; lolos 3 minggu berturut → aktif
//                 (transisi = `evaluasiMingguCod` di aturan.ts).
// Masih terbuka (Randy) — DEFAULT SEMENTARA dokumen flow, bukan keputusan agen:
//   K-52  (a) pesanan grup + individu; (b) pembatalan karena NEKAT tidak dihitung; penolakan, tidak diambil,
//         batal setelah kirim dihitung gagal; (c) minggu Senin 00.00 – Minggu 23.59 WIB menurut waktu pesanan
//         mencapai status akhir.
// DIPUTUSKAN 24 Des 2026 (sementara, keputusan.md §17):
//   CD-02 versi KPI baru berlaku mulai minggu evaluasi BERIKUTNYA: versi yang dipakai = versi yang berlaku
//         pada AWAL minggu yang dievaluasi (versi yang disimpan di tengah minggu baru dipakai minggu
//         berikutnya, TC-COD-10). Satu fungsi: `waktuPemilihanAmbangKpiCod`.
import {
  geserTanggalWib,
  jendelaHariWib,
  tanggalWibDari,
  tanggalWibSah,
} from "../laporan/laporan-harian.js";
import { persenDariBp, type NilaiAmbangKpiCod } from "./aturan.js";

const HARI_MS = 86_400_000;

// ---- Minggu WIB (K-52 c DEFAULT) ----

/** Hari dalam minggu ISO (1 = Senin … 7 = Minggu) untuk tanggal kalender YYYY-MM-DD. */
function hariIso(tanggal: string): number {
  const d = new Date(`${tanggal}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** `minggu_mulai` sah = tanggal WIB yang jatuh pada hari Senin. */
export function mingguMulaiSah(v: unknown): v is string {
  return tanggalWibSah(v) && hariIso(v) === 1;
}

/** Senin (YYYY-MM-DD) dari minggu yang memuat tanggal WIB ini. */
export function mingguMulaiDari(tanggal: string): string {
  return geserTanggalWib(tanggal, 1 - hariIso(tanggal));
}

/** Geser `minggu_mulai` sebanyak n minggu (boleh negatif). */
export function geserMinggu(mingguMulai: string, n: number): string {
  return geserTanggalWib(mingguMulai, n * 7);
}

/**
 * Minggu yang dievaluasi J-11 bila tidak ada input: minggu LALU (Senin 00.00 WIB minggu lalu). Job berjalan
 * Senin 02.17 WIB, sehingga minggu lalu sudah tutup penuh.
 */
export function mingguEvaluasiBawaan(sekarang: Date): string {
  return geserMinggu(mingguMulaiDari(tanggalWibDari(sekarang)), -1);
}

/** Jendela [Senin 00.00, Senin berikutnya 00.00) WIB sebagai instan UTC. WIB tanpa DST: tepat 7 × 24 jam. */
export function jendelaMingguWib(mingguMulai: string): {
  readonly mulai: Date;
  readonly akhir: Date;
} {
  if (!mingguMulaiSah(mingguMulai)) {
    throw new RangeError(`minggu_mulai harus hari Senin (WIB): ${JSON.stringify(mingguMulai)}`);
  }
  const { mulai } = jendelaHariWib(mingguMulai);
  return { mulai, akhir: new Date(mulai.getTime() + 7 * HARI_MS) };
}

/** Minggu sudah tutup penuh pada `sekarang` (akhir minggu ≤ sekarang). Minggu berjalan tidak dievaluasi. */
export function mingguSudahTutup(mingguMulai: string, sekarang: Date): boolean {
  return jendelaMingguWib(mingguMulai).akhir.getTime() <= sekarang.getTime();
}

/** Label minggu ISO `YYYY-Www` (dipakai kunci `job_run` `kpi-cod:{…}` dan kunci WA J-11). */
export function labelMingguIso(mingguMulai: string): string {
  if (!mingguMulaiSah(mingguMulai)) {
    throw new RangeError(`minggu_mulai harus hari Senin (WIB): ${JSON.stringify(mingguMulai)}`);
  }
  // Tahun ISO = tahun hari Kamis minggu itu; minggu ke-n = urutan Kamis itu dalam tahunnya.
  const kamis = new Date(`${geserTanggalWib(mingguMulai, 3)}T00:00:00Z`);
  const tahun = kamis.getUTCFullYear();
  const hariKe = Math.floor((kamis.getTime() - Date.UTC(tahun, 0, 1)) / HARI_MS);
  const minggu = 1 + Math.floor(hariKe / 7);
  return `${String(tahun)}-W${String(minggu).padStart(2, "0")}`;
}

/** Kebalikan `labelMingguIso`: `YYYY-Www` → Senin minggu itu. Format/nomor tidak sah → null. */
export function mingguMulaiDariLabel(label: string): string | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(label);
  if (!m) return null;
  const tahun = Number(m[1]);
  const minggu = Number(m[2]);
  if (minggu < 1 || minggu > 53) return null;
  // 4 Januari selalu berada di minggu ISO pertama.
  const empatJan = `${String(tahun)}-01-04`;
  if (!tanggalWibSah(empatJan)) return null;
  const senin = geserMinggu(mingguMulaiDari(empatJan), minggu - 1);
  return labelMingguIso(senin) === label ? senin : null;
}

/** Kunci `job_run` J-11 per minggu (T-010 §4.2). */
export function kunciJobKpiCod(mingguMulai: string): string {
  return `kpi-cod:${labelMingguIso(mingguMulai)}`;
}

/**
 * CD-02 (DIPUTUSKAN 24 Des 2026 sementara): waktu acuan pemilihan versi `ambang_kpi_cod` untuk minggu yang
 * dievaluasi = AWAL minggu itu (Senin 00.00 WIB). Versi yang disimpan di tengah minggu baru berlaku mulai
 * minggu evaluasi berikutnya. Bila keputusan berubah, cukup ubah fungsi ini.
 */
export function waktuPemilihanAmbangKpiCod(mingguMulai: string): Date {
  return jendelaMingguWib(mingguMulai).mulai;
}

// ---- Hitung KPI ----

/**
 * Hitungan mentah satu akun untuk satu minggu (dijumlah dari semua sumber pesanan; K-52 DEFAULT). Pembatalan
 * karena NEKAT (grup batal, stok habis, slot dibatalkan) TIDAK masuk hitungan mana pun.
 */
export interface MentahKpiCod {
  /** Pesanan yang selesai (diterima pembeli) minggu itu. */
  readonly selesai: number;
  /** Gagal selain penolakan & batal setelah kirim (mis. paket tidak diambil di drop point). */
  readonly gagalLain: number;
  /** Penolakan barang saat diantar. */
  readonly penolakan: number;
  /** Pembatalan setelah barang dikirim. */
  readonly batalSetelahKirim: number;
}

export const MENTAH_KPI_COD_KOSONG: MentahKpiCod = {
  selesai: 0,
  gagalLain: 0,
  penolakan: 0,
  batalSetelahKirim: 0,
};

export function jumlahkanMentahKpiCod(a: MentahKpiCod, b: MentahKpiCod): MentahKpiCod {
  return {
    selesai: a.selesai + b.selesai,
    gagalLain: a.gagalLain + b.gagalLain,
    penolakan: a.penolakan + b.penolakan,
    batalSetelahKirim: a.batalSetelahKirim + b.batalSetelahKirim,
  };
}

/** Syarat KPI yang tidak terpenuhi (urutan = prioritas alasan di WA-21). */
export const ALASAN_GAGAL_KPI_COD = [
  "PENOLAKAN_MELEBIHI",
  "BATAL_SETELAH_KIRIM_MELEBIHI",
  "TINGKAT_SUKSES_KURANG",
  "PESANAN_SELESAI_KURANG",
] as const;
export type AlasanGagalKpiCod = (typeof ALASAN_GAGAL_KPI_COD)[number];

export interface HasilKpiCod {
  readonly pesananSelesai: number;
  /** Penyebut tingkat sukses: selesai + semua kegagalan yang dihitung (K-52 b DEFAULT). */
  readonly pesananTotal: number;
  readonly penolakan: number;
  readonly batalSetelahKirim: number;
  /** Tingkat sukses (basis poin, dibulatkan ke bawah); null bila tidak ada pesanan yang dihitung. */
  readonly suksesBp: number | null;
  /** Teks numeric(5,2) untuk kolom `kpi_cod_mingguan.sukses_persen`; null bila `suksesBp` null. */
  readonly suksesPersen: string | null;
  readonly lolos: boolean;
  /**
   * Kosong bila lolos; selain itu berurutan menurut `ALASAN_GAGAL_KPI_COD`, kecuali tanpa pesanan dihitung:
   * PESANAN_SELESAI_KURANG di depan.
   */
  readonly alasanGagal: readonly AlasanGagalKpiCod[];
}

const hitunganSah = (n: number) => Number.isSafeInteger(n) && n >= 0;

/**
 * KPI satu akun satu minggu terhadap satu versi ambang (§10.1.2). Perbandingan tingkat sukses memakai bilangan
 * bulat (selesai × 10000 ≥ ambang_bp × total) — tanpa pembulatan float. Tidak ada pesanan yang dihitung →
 * tingkat sukses tidak terdefinisi → syarat sukses dianggap TIDAK terpenuhi (gagal tertutup), kecuali
 * ambang sukses 0%.
 */
export function hitungKpiCod(m: MentahKpiCod, ambang: NilaiAmbangKpiCod): HasilKpiCod {
  for (const v of [m.selesai, m.gagalLain, m.penolakan, m.batalSetelahKirim]) {
    if (!hitunganSah(v)) throw new RangeError("hitungan KPI COD tidak valid");
  }
  const total = m.selesai + m.gagalLain + m.penolakan + m.batalSetelahKirim;
  const suksesBp = total === 0 ? null : Math.floor((m.selesai * 10_000) / total);
  const gagal = new Set<AlasanGagalKpiCod>();
  if (m.penolakan > ambang.maksPenolakan) gagal.add("PENOLAKAN_MELEBIHI");
  if (m.batalSetelahKirim > ambang.maksBatalSetelahKirim) gagal.add("BATAL_SETELAH_KIRIM_MELEBIHI");
  const suksesCukup =
    total === 0 ? ambang.minSuksesBp === 0 : m.selesai * 10_000 >= ambang.minSuksesBp * total;
  if (!suksesCukup) gagal.add("TINGKAT_SUKSES_KURANG");
  if (m.selesai < ambang.minPesananSelesai) gagal.add("PESANAN_SELESAI_KURANG");
  let alasanGagal: AlasanGagalKpiCod[] = ALASAN_GAGAL_KPI_COD.filter((a) => gagal.has(a));
  // Tanpa pesanan yang dihitung: alasan utama = pesanan selesai kurang (tingkat sukses tak bermakna).
  if (total === 0 && gagal.has("PESANAN_SELESAI_KURANG")) {
    alasanGagal = [
      "PESANAN_SELESAI_KURANG",
      ...alasanGagal.filter((a) => a !== "PESANAN_SELESAI_KURANG"),
    ];
  }
  return {
    pesananSelesai: m.selesai,
    pesananTotal: total,
    penolakan: m.penolakan,
    batalSetelahKirim: m.batalSetelahKirim,
    suksesBp,
    suksesPersen: suksesBp === null ? null : persenDariBp(suksesBp),
    lolos: alasanGagal.length === 0,
    alasanGagal,
  };
}

// ---- Notifikasi WA-20 / WA-21 (T-010 §1.x, §2.1 J-11) ----

/** Kunci outbox J-11: satu WA per akun per minggu untuk WA-20 dan WA-21 (satu evaluasi = satu perubahan). */
export function kunciWaStatusCod(akunId: string, mingguMulai: string): string {
  return `wa:cod_status:akun:${akunId}:${akunId}:${labelMingguIso(mingguMulai)}`;
}

/** T-010 §2.1 J-11: pesan basi + 7 hari. */
export const BASI_WA_STATUS_COD_MS = 7 * HARI_MS;
