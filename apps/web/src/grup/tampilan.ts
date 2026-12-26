// Keputusan tampilan H-05 `/g/:kode` (T-024). Fungsi murni: data/galat API → apa yang dirender.
// Teks status mengikuti T-007 §H-05; angka syarat dari server (`minAkun` tidak di-hardcode).
import type { BacaGrup, TujuanKirim } from "./api";
import type { SyaratAjakan } from "./link";

/** Tahap pengumpulan (sebelum tagihan terbit): boleh ikut, keluar, ajak (K-22, K-33). */
const PENGUMPULAN = new Set(["DIBUKA", "AKTIF"]);

export interface GalatRingkas {
  readonly status: number;
  readonly kode: string;
  readonly pesan: string;
  readonly cobaLagiDetik: number | null;
}

export type Tampilan =
  | { jenis: "MEMUAT" }
  | { jenis: "TIDAK_DITEMUKAN" }
  | { jenis: "BELUM_MASUK" }
  | { jenis: "TERLALU_SERING"; detik: number | null }
  | { jenis: "SIBUK"; detik: number | null }
  | { jenis: "OFFLINE" }
  /** 403 T-016c: akun dibekukan / dihapus. Tanpa "Coba lagi" (mencoba ulang tidak mengubah apa pun). */
  | { jenis: "AKUN_TIDAK_AKTIF"; pesan: string }
  | { jenis: "GALAT"; pesan: string }
  | { jenis: "BUKAN_ANGGOTA"; bisaIkut: boolean; bisaAjak: boolean }
  | { jenis: "ANGGOTA"; bisaKeluar: boolean; bisaAjak: boolean };

export interface MasukanTampilan {
  /** false = format kode di URL salah (API tidak dipanggil). */
  readonly kodeValid: boolean;
  readonly data: BacaGrup | undefined;
  readonly galat: GalatRingkas | null;
  /** `navigator.onLine`. Query TanStack dijeda saat offline (tanpa galat), jadi perlu masukan ini. */
  readonly online: boolean;
}

/** Kode 403 T-016c: akun tidak aktif (bukan masalah grup). */
export function akunTidakAktif(kode: string): boolean {
  return kode === "AKUN_DIBEKUKAN" || kode === "AKUN_DIHAPUS";
}

export const PESAN_AKUN_TIDAK_AKTIF: Record<string, string> = {
  AKUN_DIBEKUKAN: "Akunmu sedang dibekukan, jadi belum bisa ikut grup. Hubungi CS NEKAT.",
  AKUN_DIHAPUS: "Akun ini sudah dihapus dan tidak bisa ikut grup lagi.",
};

export function masihMengumpulkan(status: string, tagihanTerbit: boolean): boolean {
  return PENGUMPULAN.has(status) && !tagihanTerbit;
}

export function putuskanTampilan(m: MasukanTampilan): Tampilan {
  // Format salah = sama persis dengan "tidak ada" (tidak membocorkan apa pun, B-02.2).
  if (!m.kodeValid) return { jenis: "TIDAK_DITEMUKAN" };
  // Offline tanpa data: query dijeda (bukan galat) → jangan skeleton tanpa akhir.
  if (!m.online && !m.data) return { jenis: "OFFLINE" };
  if (m.galat) {
    const g = m.galat;
    if (g.status === 404) return { jenis: "TIDAK_DITEMUKAN" };
    if (g.status === 401) return { jenis: "BELUM_MASUK" };
    if (g.status === 429) return { jenis: "TERLALU_SERING", detik: g.cobaLagiDetik };
    if (g.status === 503 && g.kode === "GRUP_SIBUK")
      return { jenis: "SIBUK", detik: g.cobaLagiDetik };
    if (g.status === 0) return { jenis: "OFFLINE" };
    if (g.status === 403 && akunTidakAktif(g.kode))
      return { jenis: "AKUN_TIDAK_AKTIF", pesan: PESAN_AKUN_TIDAK_AKTIF[g.kode] ?? g.pesan };
    return { jenis: "GALAT", pesan: g.pesan };
  }
  const d = m.data;
  if (!d) return { jenis: "MEMUAT" };
  const aktif = masihMengumpulkan(d.grup.status, d.grup.tagihanTerbit);
  if (d.jenis === "ANGGOTA") return { jenis: "ANGGOTA", bisaKeluar: aktif, bisaAjak: aktif };
  return { jenis: "BUKAN_ANGGOTA", bisaIkut: aktif && d.grup.bisaGabung, bisaAjak: aktif };
}

/**
 * Teks status grup (T-007 §H-05). U-08 (DIPUTUSKAN 2026-12-24 sementara): akun berbarang < minimum
 * (`minAkun` server, F-15) → "Kurang {x} orang"; tercapai → "Grup terbuka".
 */
export function teksStatusGrup(status: string, tagihanTerbit: boolean, kurangAkun: number): string {
  if (masihMengumpulkan(status, tagihanTerbit)) {
    return kurangAkun > 0 ? `Kurang ${String(kurangAkun)} orang` : "Grup terbuka";
  }
  if (tagihanTerbit || status === "TAGIHAN_TERBIT") return "Tagihan sudah terbit";
  if (status === "DITAHAN") return "Pesanan sedang kami periksa";
  if (status === "BATAL" || status === "GAGAL") return "Grup batal";
  return "Grup sudah ditutup";
}

/** Progres orang: "2 akun · syarat 3 akun" (bukan anggota juga melihat ini; tanpa PII, K-32). */
export function teksProgresAkun(akunBerbarang: number, minAkun: number): string {
  return `${String(akunBerbarang)} akun · syarat ${String(minAkun)} akun`;
}

/** Persen batang progres orang (0–100). */
export function persenAkun(akunBerbarang: number, minAkun: number): number {
  if (minAkun <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((akunBerbarang / minAkun) * 100)));
}

export function kurangAkunDari(akunBerbarang: number, minAkun: number): number {
  return Math.max(0, minAkun - akunBerbarang);
}

export interface RingkasanSyarat {
  readonly akunBerbarang: number;
  readonly minAkun: number;
  readonly kurangAkun: number;
  /** Untuk pesan ajakan; bukan anggota tidak tahu total belanja (kurangRupiah null). */
  readonly syaratAjakan: SyaratAjakan;
}

/** Satu bentuk syarat untuk anggota (syarat lengkap) & bukan anggota (hanya jumlah akun). */
export function ringkasanSyarat(d: BacaGrup): RingkasanSyarat {
  if (d.jenis === "ANGGOTA") {
    const s = d.grup.syarat;
    return {
      akunBerbarang: s.akunBerbarang,
      minAkun: s.minAkun,
      kurangAkun: s.kurangAkun,
      syaratAjakan: {
        kurangAkun: s.kurangAkun,
        kurangRupiah: s.kurangRupiah,
        terpenuhi: s.terpenuhi,
      },
    };
  }
  const { akunBerbarang, minAkun } = d.grup;
  const kurangAkun = kurangAkunDari(akunBerbarang, minAkun);
  return {
    akunBerbarang,
    minAkun,
    kurangAkun,
    syaratAjakan: { kurangAkun, kurangRupiah: null, terpenuhi: false },
  };
}

/** Langkah saat menekan "Ikut grup" (sudah masuk; belum masuk ditangani tampilan BELUM_MASUK). */
export type LangkahIkut = "PILIH_ZONA" | "MEMUAT_ZONA" | "TUJUAN_BELUM_TERSEDIA" | "GABUNG";

/**
 * `memuatZona` (T-033c putaran 2): daftar zona (GET /api/zona) masih dimuat pertama kali → tahan "Ikut
 * grup" agar bawaan drop point PUSAT zona (CU-01) yang dipakai, bukan cadangan drop point dari HP.
 */
export function langkahIkut(
  adaZona: boolean,
  tujuan: TujuanKirim | null,
  memuatZona = false,
): LangkahIkut {
  if (!adaZona) return "PILIH_ZONA";
  if (memuatZona) return "MEMUAT_ZONA";
  if (!tujuan) return "TUJUAN_BELUM_TERSEDIA";
  return "GABUNG";
}

/** Aksi lanjutan untuk galat gabung/keluar. */
export type AksiGalat = "MASUK" | "SETUJU_SK" | "PILIH_ZONA" | "MUAT_ULANG" | "COBA_LAGI" | null;

export interface PesanGalatAksi {
  readonly pesan: string;
  readonly aksi: AksiGalat;
}

/**
 * Galat POST gabung/keluar → pesan + aksi. Pesan server sudah berbahasa Indonesia dan aman ditampilkan;
 * beberapa diganti teks yang lebih jelas untuk ibu rumah tangga.
 * 403 BELUM_SETUJU_SK: layar S&K T-017 (PR #46) belum di-merge; tautan ke /persetujuan tetap disiapkan.
 */
export function pesanGalatAksi(g: GalatRingkas): PesanGalatAksi {
  if (g.status === 401)
    return { pesan: "Silakan masuk dulu untuk ikut Belanja Bareng.", aksi: "MASUK" };
  if (akunTidakAktif(g.kode))
    return { pesan: PESAN_AKUN_TIDAK_AKTIF[g.kode] ?? g.pesan, aksi: null };
  switch (g.kode) {
    case "CSRF_TIDAK_VALID":
      // Sudah dicoba ulang sekali dengan token baru (api.ts); sisanya muat ulang halaman.
      return {
        pesan: "Permintaan ditolak. Muat ulang halaman lalu coba lagi.",
        aksi: "MUAT_ULANG",
      };
    case "BELUM_SETUJU_SK":
      return {
        pesan: "Setujui Syarat & Ketentuan dan Kebijakan Privasi dulu sebelum ikut grup.",
        aksi: "SETUJU_SK",
      };
    case "LUAR_ZONA":
    case "ZONA_BERBEDA":
      return {
        pesan: "Grup ini untuk zona lain. Kamu bisa buat grup di zonamu.",
        aksi: "PILIH_ZONA",
      };
    case "SUDAH_ANGGOTA":
      return { pesan: "Kamu sudah ikut grup ini.", aksi: "MUAT_ULANG" };
    case "GRUP_TUTUP":
    case "SLOT_DITUTUP":
    case "SLOT_TERLALU_DEKAT_CUTOFF":
      return { pesan: "Grup sudah ditutup.", aksi: "MUAT_ULANG" };
    case "SUDAH_PUNYA_GRUP_DI_SLOT":
      return {
        pesan: "Kamu sudah ikut grup lain untuk jadwal kirim yang sama.",
        aksi: null,
      };
    case "GRUP_SIBUK":
      return { pesan: "Grup sedang ramai. Coba lagi beberapa detik lagi.", aksi: "COBA_LAGI" };
    default:
      break;
  }
  if (g.status === 429) {
    return { pesan: "Terlalu banyak permintaan. Coba lagi sebentar lagi.", aksi: "COBA_LAGI" };
  }
  if (g.status === 404) return { pesan: "Link grup tidak ditemukan.", aksi: "MUAT_ULANG" };
  if (g.status === 0) return { pesan: g.pesan, aksi: "COBA_LAGI" };
  return { pesan: g.pesan, aksi: null };
}

/** T-033c: tombol H-05 → checkout (H-09). */
export function teksTombolCheckout(peran: "HOST" | "ANGGOTA", tagihanTerbit: boolean): string {
  if (tagihanTerbit) return "Lihat tagihan";
  return peran === "HOST" ? "Checkout & terbitkan tagihan" : "Checkout & tandai Siap";
}

/**
 * GR-02 (DIPUTUSKAN 2026-12-24 sementara): harga & syarat grup dihitung ulang saat tagihan terbit dari akun
 * yang siap bayar, jadi angka sebelum terbit hanya perkiraan.
 */
export const TEKS_HARGA_BELUM_FINAL =
  "Harga belum final sampai tagihan terbit; syarat grup dihitung ulang dari anggota yang siap bayar.";

/** O-09 (T-068): slot pilihan pindah jadwal = daftar slot buat grup selain slot grup sekarang. */
export function pilihanPindahJadwal<T extends { readonly id: string }>(
  slot: readonly T[],
  slotSekarangId: string,
): T[] {
  return slot.filter((s) => s.id !== slotSekarangId);
}

/** Kalimat setelah keluar (K-33; GR-04: tanpa anggota AKTIF pengganti host → grup batal). */
export function teksSetelahKeluar(h: { hostDipindah: boolean; grupBatal: boolean }): string {
  if (h.grupBatal)
    return "Kamu keluar. Grup dibatalkan karena tidak ada anggota lain yang bisa menjadi host.";
  if (h.hostDipindah) return "Kamu keluar dari grup. Peran host pindah ke anggota berikutnya.";
  return "Kamu keluar dari grup.";
}
