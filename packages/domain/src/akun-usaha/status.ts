// T-082a1: aturan murni status akun usaha (docs/spec/T-081-akun-usaha.md v0.3.1 §3.1, §4.1, §4.6).
//   - Mesin status `pengajuan_mitra.status` (§4.1): transisi sah per aksi; selain itu ditolak (AU-U-15).
//   - `jenisPelangganSelaras`: aturan yang sama dengan constraint trigger `akun_usaha_selaras` (migrasi 0040).
// Tanpa angka bisnis.

export const STATUS_PENGAJUAN_MITRA = [
  "AJUAN",
  "PERLU_PERBAIKAN",
  "DIVERIFIKASI",
  "DITOLAK",
  "DICABUT",
  "DITARIK",
] as const;
export type StatusPengajuanMitra = (typeof STATUS_PENGAJUAN_MITRA)[number];

/** Pengajuan hidup: maksimal satu per akun (UK parsial di DB). */
export const STATUS_PENGAJUAN_MITRA_HIDUP = [
  "AJUAN",
  "PERLU_PERBAIKAN",
  "DIVERIFIKASI",
] as const satisfies readonly StatusPengajuanMitra[];

export function pengajuanMitraHidup(s: StatusPengajuanMitra): boolean {
  return (STATUS_PENGAJUAN_MITRA_HIDUP as readonly string[]).includes(s);
}

/**
 * Aksi pada pengajuan. P1–P3 = pemohon, A1–A5 = admin `mitra.verifikasi`, HAPUS_AKUN = sistem (`anonimkan_akun`).
 * A5 (izinkan ajukan ulang) tidak mengubah status pengajuan; flagnya ada di `akun_usaha`.
 */
export const AKSI_PENGAJUAN_MITRA = [
  "KIRIM", // P1: (tidak ada pengajuan hidup) → AJUAN
  "KIRIM_PERBAIKAN", // P2
  "TARIK", // P3
  "SETUJUI", // A1
  "TOLAK", // A2
  "MINTA_PERBAIKAN", // A3
  "CABUT", // A4
  "IZINKAN_AJUKAN_ULANG", // A5
  "HAPUS_AKUN", // anonimkan_akun
] as const;
export type AksiPengajuanMitra = (typeof AKSI_PENGAJUAN_MITRA)[number];

type Tabel = Readonly<
  Record<AksiPengajuanMitra, Readonly<Partial<Record<StatusPengajuanMitra, StatusPengajuanMitra>>>>
>;

/** asal → tujuan per aksi (§4.1). KIRIM tidak punya asal (dicek terpisah). */
const TRANSISI: Tabel = {
  KIRIM: {},
  KIRIM_PERBAIKAN: { PERLU_PERBAIKAN: "AJUAN" },
  TARIK: { AJUAN: "DITARIK", PERLU_PERBAIKAN: "DITARIK" },
  SETUJUI: { AJUAN: "DIVERIFIKASI" },
  TOLAK: { AJUAN: "DITOLAK", PERLU_PERBAIKAN: "DITOLAK" },
  MINTA_PERBAIKAN: { AJUAN: "PERLU_PERBAIKAN" },
  CABUT: { DIVERIFIKASI: "DICABUT" },
  IZINKAN_AJUKAN_ULANG: { DICABUT: "DICABUT" },
  // Sama dengan `anonimkan_akun` (0040): hidup → berhenti; status akhir tetap (PII tetap dianonimkan).
  HAPUS_AKUN: {
    AJUAN: "DITARIK",
    PERLU_PERBAIKAN: "DITARIK",
    DIVERIFIKASI: "DICABUT",
    DITOLAK: "DITOLAK",
    DICABUT: "DICABUT",
    DITARIK: "DITARIK",
  },
};

export type HasilTransisiPengajuan =
  | { readonly ok: true; readonly tujuan: StatusPengajuanMitra }
  | { readonly ok: false; readonly kode: "TRANSISI_TIDAK_SAH" };

/**
 * Transisi status pengajuan. `asal = null` = belum ada pengajuan hidup (hanya KIRIM yang sah). Syarat lain P1
 * (jeda ajukan ulang, izin setelah dicabut, legal, zona) dan konkurensi (`versi`) diperiksa di lapis lain.
 */
export function transisiPengajuanMitra(
  asal: StatusPengajuanMitra | null,
  aksi: AksiPengajuanMitra,
): HasilTransisiPengajuan {
  if (asal === null) {
    return aksi === "KIRIM"
      ? { ok: true, tujuan: "AJUAN" }
      : { ok: false, kode: "TRANSISI_TIDAK_SAH" };
  }
  const tujuan = TRANSISI[aksi][asal];
  return tujuan === undefined ? { ok: false, kode: "TRANSISI_TIDAK_SAH" } : { ok: true, tujuan };
}

export const JENIS_AKUN_USAHA = ["MITRA_GROSIR", "FRANCHISE"] as const;
export type JenisAkunUsaha = (typeof JENIS_AKUN_USAHA)[number];
export type StatusAkunUsaha = "AKTIF" | "DICABUT";

/**
 * `akun.jenis_pelanggan` yang wajib berlaku untuk status usaha ini (aturan `akun_usaha_selaras`): jenis akun usaha
 * bila AKTIF, selain itu (dicabut / tanpa baris) PERORANGAN.
 */
export function jenisPelangganSelaras(
  usaha: { readonly jenis: JenisAkunUsaha; readonly status: StatusAkunUsaha } | null,
): "PERORANGAN" | JenisAkunUsaha {
  return usaha?.status === "AKTIF" ? usaha.jenis : "PERORANGAN";
}
