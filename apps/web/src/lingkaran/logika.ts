// Logika tampilan Lingkaran Belanja (T-076; spec T-074 §9). Fungsi murni: galat/respons API → teks & aksi.
// Teks UI Bahasa Indonesia, tanpa angka bisnis (batas, harga) — semua angka yang tampil berasal dari server.
import type { GalatRingkas } from "../grup/tampilan";
import type {
  AlasanTidakBisa,
  KeadaanUndangan,
  PeranLingkaran,
  RingkasanUndanganBelanja,
} from "./api";

/** Grup "berhasil" yang boleh disimpan sebagai lingkaran (§5.1; sama dengan STATUS_GRUP_BERHASIL domain). */
export const STATUS_GRUP_BERHASIL: ReadonlySet<string> = new Set([
  "HARGA_TERKUNCI",
  "DIPROSES",
  "SELESAI",
]);

/** Batas teknis panjang nama (PRD A-1; sama dengan PANJANG_NAMA_LINGKARAN domain). Aturan lain di server. */
export const MAKS_NAMA_LINGKARAN = 40;

/**
 * Teks persetujuan WAJIB (§9, R-03). Isi tidak boleh dikurangi: undangan ulang oleh pemilik, hanya samaran yang
 * terlihat, pemilik melihat JUMLAH anggota di zona lain yang dihitung dari zona belanja terakhir (riwayat
 * belanja), dan cara keluar.
 */
export function teksPersetujuan(samaranPemilik: string): string {
  return (
    `Kalau kamu bergabung, ${samaranPemilik} bisa mengundangmu lagi ke Belanja Bareng berikutnya. ` +
    "Anggota lain hanya melihat nama samaranmu, tanpa nomor HP, alamat, atau isi belanjaanmu. " +
    "Saat mengundang, pemilik melihat jumlah anggota yang berada di zona lain, yang kami hitung dari zona " +
    "belanja terakhirmu, tanpa menyebut nama. Kamu bisa keluar kapan saja dari Pengaturan → Lingkaran."
  );
}

/** Kalimat hitungan zona di teks persetujuan (diperiksa LB-E-12). */
export const KALIMAT_HITUNGAN_ZONA = "hitung dari zona belanja terakhirmu";

/** "Lingkaran {nama}" tanpa menggandakan kata bila nama (mis. nama bawaan) sudah diawali "Lingkaran". */
export function judulLingkaran(nama: string): string {
  return /^lingkaran(\s|$)/i.test(nama.trim()) ? nama.trim() : `Lingkaran ${nama.trim()}`;
}

/** Nama dari isian: kosong = nama bawaan (null). Panjang dipotong di input; aturan URL/angka di server. */
export function namaDariIsian(isi: string): string | null {
  const t = isi.replace(/[\r\n\t]+/g, " ").trim();
  return t === "" ? null : t;
}

/** "{a} diundang · {b} beda zona · {c} belum bisa diundang" (b dan c angka saja, §9). */
export function teksRingkasanUndangan(u: RingkasanUndanganBelanja): string {
  return [
    `${String(u.diundang.length)} diundang`,
    `${String(u.bedaZona)} beda zona`,
    `${String(u.belumBisa)} belum bisa diundang`,
  ].join(" · ");
}

/** Keadaan kartu undangan (§9 Kotak Undangan). BARU = kartu aktif tanpa keterangan tambahan. */
export function teksKeadaanUndangan(k: KeadaanUndangan): string | null {
  switch (k) {
    case "DITERIMA":
      return "Kamu sudah ikut";
    case "KEDALUWARSA":
      return "Undangan ini sudah tidak berlaku";
    case "BENTROK_SLOT":
      return "Kamu sudah ikut grup lain di jadwal ini";
    case "BARU":
      return null;
  }
}

/** Jumlah undangan yang masih bisa dijawab (lencana navigasi). */
export function jumlahUndanganBaru(u: readonly { keadaan: KeadaanUndangan }[] | undefined): number {
  return u ? u.filter((x) => x.keadaan === "BARU").length : 0;
}

/** Alasan tombol "Belanja Bareng lagi" nonaktif (petunjuk dari server; diperiksa ulang saat ditekan). */
export function teksAlasanTidakBisa(a: AlasanTidakBisa | null): string | null {
  switch (a) {
    case "AKUN_DIBEKUKAN":
      return "Akunmu sedang dibekukan, hubungi CS.";
    case "LINGKARAN_KOSONG":
      return "Belum ada anggota yang bergabung. Anggota grup perlu menekan “Ya” dulu.";
    case "LINGKARAN_BELUM_SIAP":
      return "Belanja Bareng lagi belum tersedia. Coba lagi nanti.";
    case "BUKAN_PEMILIK":
    case null:
      return null;
  }
}

/** Status fitur dari jawaban `GET /api/lingkaran` (flag mati → semua pintu masuk disembunyikan). */
export type StatusFitur = "AKTIF" | "MATI" | "BELUM_MASUK" | "BELUM_SIAP" | "GALAT";

export function statusFiturDari(g: { status: number; kode: string } | null): StatusFitur {
  if (g === null) return "AKTIF";
  if (g.status === 404) return "MATI";
  if (g.status === 401) return "BELUM_MASUK";
  if (g.status === 503) return "BELUM_SIAP";
  return "GALAT";
}

export type AksiGalatLingkaran =
  | "MASUK"
  | "SETUJU_SK"
  | "PILIH_JADWAL"
  | "COBA_LAGI"
  /** Ajakan/kartu disembunyikan setelah pesan netral (penuh / batas, §9). */
  | "SEMBUNYIKAN"
  | null;

export interface PesanGalatLingkaran {
  readonly pesan: string;
  readonly aksi: AksiGalatLingkaran;
  /** Detik hitung mundur dari Retry-After (429/503), null bila tidak ada. */
  readonly tunggu: number | null;
}

const PESAN_BELUM_SIAP = "Lingkaran Belanja belum tersedia. Coba lagi nanti.";
const PESAN_SIBUK = "Sedang ramai, coba lagi.";

/** Galat semua aksi lingkaran (simpan, Ya/Tidak, ubah nama, keluar, belanja lagi, tolak undangan). */
export function pesanGalatLingkaran(g: GalatRingkas): PesanGalatLingkaran {
  const p = (pesan: string, aksi: AksiGalatLingkaran = null): PesanGalatLingkaran => ({
    pesan,
    aksi,
    tunggu: null,
  });
  if (g.status === 401) return p("Silakan masuk dulu.", "MASUK");
  switch (g.kode) {
    case "BELUM_SETUJU_SK":
      return p(
        "Setujui Syarat & Ketentuan dan Kebijakan Privasi terbaru dulu, lalu kembali ke sini.",
        "SETUJU_SK",
      );
    case "PERLU_SETUJU_KEBIJAKAN_BARU":
      return p("Setujui Kebijakan Privasi terbaru dulu, lalu kembali ke sini.", "SETUJU_SK");
    case "AKUN_DIBEKUKAN":
      return p("Akunmu sedang dibekukan, hubungi CS.");
    case "AKUN_DIHAPUS":
      return p("Akun ini sudah dihapus.");
    case "CSRF_TIDAK_VALID":
      return p("Permintaan ditolak. Muat ulang halaman lalu coba lagi.");
    // Simpan / persetujuan
    case "LINGKARAN_PENUH":
      return p("Lingkaran ini sudah penuh.", "SEMBUNYIKAN");
    case "BATAS_LINGKARAN_AKUN":
      return p("Kamu sudah mencapai batas jumlah lingkaran.", "SEMBUNYIKAN");
    case "PEMILIK_TIDAK_BISA_GABUNG":
      return p("Kamu pemilik lingkaran ini.", "SEMBUNYIKAN");
    case "GRUP_BELUM_BERHASIL":
      return p("Grup ini belum berhasil, jadi belum bisa disimpan.");
    case "GRUP_SUDAH_TERTAUT":
      return p("Grup ini sudah tersimpan di sebuah lingkaran.", "SEMBUNYIKAN");
    case "BUKAN_HOST":
      return p("Hanya pembuat grup yang bisa menyimpan grup ini.", "SEMBUNYIKAN");
    case "BUKAN_PEMILIK":
      return p("Hanya pemilik lingkaran yang bisa melakukan ini.");
    case "NAMA_TIDAK_VALID":
      return p("Nama lingkaran belum sesuai. Pakai 1–40 huruf tanpa link atau nomor.");
    // Belanja Bareng lagi (§9 lembar)
    case "TIDAK_ADA_SLOT":
      return p("Belum ada jadwal kirim yang bisa dipakai. Coba lagi nanti.");
    case "SLOT_PENUH":
      return p("Jadwal kirim terdekat sudah penuh. Pilih jadwal lain.", "PILIH_JADWAL");
    case "SLOT_DITUTUP":
      return p("Jadwal kirim ini sudah ditutup. Pilih jadwal lain.", "PILIH_JADWAL");
    case "SLOT_TERLALU_DEKAT_CUTOFF":
      return p(
        "Jadwal ini sudah terlalu dekat dengan jam tutup. Pilih jadwal lain.",
        "PILIH_JADWAL",
      );
    case "SLOT_TIDAK_DITEMUKAN":
      return p("Jadwal kirim tidak ditemukan. Pilih jadwal lain.", "PILIH_JADWAL");
    case "SUDAH_PUNYA_GRUP_DI_SLOT":
      return p("Kamu sudah punya grup di jadwal ini. Pilih jadwal lain.", "PILIH_JADWAL");
    case "BATAS_ULANG_SLOT":
      return p("Jadwal ini sudah dipakai lingkaran ini. Pilih jadwal lain.", "PILIH_JADWAL");
    case "LINGKARAN_BEDA_ZONA":
      return p("Tempat ambil ini di zona lain. Lingkaran hanya bisa belanja di zonanya.");
    case "LUAR_ZONA":
    case "ZONA_BERBEDA":
      return p("Tempat ambil ini di luar zona lingkaran. Pilih tempat ambil lain.");
    case "LINGKARAN_KOSONG":
      return p("Belum ada anggota yang bisa diajak. Tunggu anggota menyetujui dulu.");
    // Undangan
    case "UNDANGAN_SUDAH_DITERIMA":
      return p("Kamu sudah ikut grup ini.");
    case "UNDANGAN_TIDAK_DITEMUKAN":
      return p("Undangan tidak ditemukan.");
    case "LINGKARAN_BELUM_SIAP":
      return p(PESAN_BELUM_SIAP);
    case "LINGKARAN_SIBUK":
    case "GRUP_SIBUK":
    case "KATALOG_TIDAK_TERSEDIA":
      return { pesan: PESAN_SIBUK, aksi: "COBA_LAGI", tunggu: g.cobaLagiDetik };
    default:
      break;
  }
  if (g.status === 429) {
    return {
      pesan: "Terlalu banyak permintaan. Coba lagi sebentar lagi.",
      aksi: "COBA_LAGI",
      tunggu: g.cobaLagiDetik,
    };
  }
  if (g.status === 503) return { pesan: PESAN_SIBUK, aksi: "COBA_LAGI", tunggu: g.cobaLagiDetik };
  // 404 (tidak ada / tidak berhak / fitur mati): satu pesan untuk semua sebab (§7.2).
  if (g.status === 404) return p("Lingkaran tidak ditemukan.");
  if (g.status === 0) return p("Gagal terhubung. Periksa sinyal lalu coba lagi.", "COBA_LAGI");
  return p(g.pesan || "Terjadi gangguan. Coba lagi.");
}

/** Konfirmasi keluar: pemilik diberi tahu perpindahan kepemilikan (§9). */
export function teksKonfirmasiKeluar(peran: "PEMILIK" | "ANGGOTA"): string {
  return peran === "PEMILIK"
    ? "Yakin keluar? Kepemilikan lingkaran pindah ke anggota yang paling awal bergabung. Bila tidak ada anggota lain, lingkaran dihapus."
    : "Yakin keluar dari lingkaran? Pemilik hanya melihat jumlah anggota berkurang, tanpa nama.";
}

export function teksSetelahKeluar(h: { pemilikDipindah: boolean; lingkaranDihapus: boolean }) {
  if (h.lingkaranDihapus)
    return "Kamu sudah keluar. Lingkaran dihapus karena tidak ada anggota lain.";
  if (h.pemilikDipindah) return "Kamu sudah keluar. Kepemilikan pindah ke anggota lain.";
  return "Kamu sudah keluar dari lingkaran.";
}

// ---------- Banner "Kamu sekarang pemilik" (WF-4; diturunkan dari peran yang terakhir terlihat di HP ini) ----------

export const KUNCI_PERAN_TERLIHAT = "nekat:lingkaran:peran";
const MAKS_ENTRI_PERAN = 50;

export type PetaPeran = Readonly<Record<string, PeranLingkaran>>;

export function bacaPetaPeran(mentah: string | null): PetaPeran {
  if (!mentah) return {};
  try {
    const x = JSON.parse(mentah) as unknown;
    if (typeof x !== "object" || x === null || Array.isArray(x)) return {};
    const hasil: Record<string, PeranLingkaran> = {};
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (v === "PEMILIK" || v === "ANGGOTA" || v === "CALON") hasil[k] = v;
    }
    return hasil;
  } catch {
    return {};
  }
}

/** Peta baru dengan peran `id` diperbarui (entri terlama dibuang bila melebihi batas). */
export function catatPeran(peta: PetaPeran, id: string, peran: PeranLingkaran): PetaPeran {
  const tanpa = Object.entries(peta).filter(([k]) => k !== id);
  const sisa = tanpa.slice(Math.max(0, tanpa.length - (MAKS_ENTRI_PERAN - 1)));
  return Object.fromEntries([...sisa, [id, peran]]);
}

/** Sebelumnya anggota di HP ini, sekarang pemilik → banner pemilik baru. */
export function jadiPemilikBaru(sebelum: PeranLingkaran | undefined, sekarang: PeranLingkaran) {
  return sebelum === "ANGGOTA" && sekarang === "PEMILIK";
}
