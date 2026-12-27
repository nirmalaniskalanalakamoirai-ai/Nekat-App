// Logika murni alamat & cara terima barang (T-052a). Tanpa React agar bisa dites.
// Aturan: alamat hanya bisa dipakai untuk antar rumah bila zonanya SAMA dengan zona terpilih dan titiknya
// sudah dipin. Server tetap memeriksa ulang (kepemilikan, zona, titik) di pratinjau & saat pesanan dibuat.
import type { AlamatPembeli, DataAlamatBaru } from "./api";

export type CaraTerima = "DROP_POINT" | "ANTAR_RUMAH";

/** Batas panjang sama dengan server (apps/api/src/alamat/rute.ts). */
export const BATAS_ALAMAT = {
  label: 30,
  alamatTeksMin: 10,
  alamatTeks: 300,
  patokan: 120,
  catatanKurir: 200,
} as const;

export const T_ALAMAT = {
  caraTerima: "Cara terima barang",
  ambilDp: (nama: string) => `Ambil sendiri di drop point ${nama}`,
  ambilDpKet: "Tanpa ongkir antar.",
  antar: "Antar ke rumah",
  antarKet: "Ongkir dihitung dari jarak gudang ke titik rumahmu.",
  // T-071 AL-02: ongkir minimum zona belum diisi pemilik.
  antarTidakTersedia:
    "Antar ke rumah belum tersedia di zona ini. Pilih ambil sendiri di drop point.",
  pilihAlamat: "Alamat antar",
  memuatAlamat: "Memuat alamat…",
  belumAdaAlamat: "Belum ada alamat di zona ini. Tambahkan alamat rumahmu dulu.",
  pilihDulu: "Pilih atau tambah alamat dulu untuk melihat ongkir dan jadwal.",
  alamatZonaLain: (n: number, kelurahan: string) =>
    `${String(n)} alamat tersimpan berada di luar ${kelurahan}, jadi tidak bisa dipakai untuk pesanan ini. Ganti zona bila ingin memakainya.`,
  tanpaTitik:
    "Titik lokasi belum ada, jadi alamat ini belum bisa dipakai. Tambahkan ulang alamatnya.",
  ringkasDiantar: "Diantar ke",
  ringkasAmbil: "Ambil di drop point",
  tambah: "Tambah alamat baru",
  batalTambah: "Batal",
  simpan: "Simpan alamat",
  menyimpan: "Menyimpan…",
  hapus: "Hapus",
  hapusYakin: "Hapus alamat ini?",
  hapusYa: "Ya, hapus",
  hapusBatal: "Batal",
  label: "Nama alamat (opsional)",
  labelContoh: "Misal: Rumah, Kos, Toko",
  alamatTeks: "Alamat lengkap",
  alamatTeksKet: "Nama jalan, nomor rumah, RT/RW, gang.",
  patokan: "Patokan (opsional)",
  patokanContoh: "Misal: depan musala, pagar hijau",
  catatanKurir: "Catatan untuk kurir (opsional)",
  titik: "Titik lokasi rumah",
  titikKet:
    "Wajib supaya ongkir bisa dihitung. Tekan tombol saat kamu berada di rumah. Titik tidak disimpan di HP ini.",
  ambilTitik: "Pakai lokasiku sekarang",
  mencariTitik: "Mencari lokasimu…",
  titikAda: "Titik lokasi sudah diambil.",
  titikUlang: "Ambil ulang titik",
  galat: {
    alamatPendek: `Alamat lengkap minimal ${String(BATAS_ALAMAT.alamatTeksMin)} huruf.`,
    alamatPanjang: `Alamat lengkap maksimal ${String(BATAS_ALAMAT.alamatTeks)} huruf.`,
    labelPanjang: `Nama alamat maksimal ${String(BATAS_ALAMAT.label)} huruf.`,
    patokanPanjang: `Patokan maksimal ${String(BATAS_ALAMAT.patokan)} huruf.`,
    catatanPanjang: `Catatan kurir maksimal ${String(BATAS_ALAMAT.catatanKurir)} huruf.`,
    karakterTerlarang: "Ada karakter tak terlihat atau tidak dikenal. Ketik ulang teksnya.",
    titikBelum: "Ambil titik lokasi rumah dulu.",
    izinDitolak:
      "Izin lokasi ditolak. Aktifkan izin lokasi untuk NEKAT di pengaturan browser, lalu coba lagi.",
    gpsGagal: "Lokasimu belum ketemu. Pastikan GPS menyala lalu coba lagi.",
    gpsTidakDidukung: "Browser ini tidak bisa mengambil lokasi.",
    kurangAkurat: (meter: number) =>
      `Lokasi kurang tepat (selisih sekitar ${String(meter)} m). Nyalakan GPS, pindah ke dekat jendela atau luar rumah, lalu coba lagi.`,
  },
} as const;

/** Rapikan seperti server: NFC + spasi dirapikan. */
export function rapikan(s: string): string {
  return s.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Karakter yang ditolak server (kontrol, format tak terlihat/bidi, surrogate tunggal, privat). */
const POLA_TERLARANG = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/u;

/** Akurasi titik maksimum (meter) yang diterima untuk alamat antar (ongkir dihitung dari titik). */
export const AKURASI_MAKS_METER = 200;

/** null = titik cukup tepat; selain itu pesan galat. Akurasi tidak diketahui → diterima. */
export function periksaAkurasi(akurasiMeter: number | null | undefined): string | null {
  if (akurasiMeter == null || !Number.isFinite(akurasiMeter)) return null;
  return akurasiMeter > AKURASI_MAKS_METER
    ? T_ALAMAT.galat.kurangAkurat(Math.round(akurasiMeter))
    : null;
}

export interface AlamatTerbagi {
  /** Bisa dipakai: zona sama + titik ada. */
  readonly bisa: readonly AlamatPembeli[];
  /** Zona sama tetapi tanpa titik (data lama). */
  readonly tanpaTitik: readonly AlamatPembeli[];
  /** Zona lain / di luar zona. */
  readonly zonaLain: number;
}

export function bagiAlamat(daftar: readonly AlamatPembeli[], zonaKode: string): AlamatTerbagi {
  const diZona = daftar.filter((a) => a.zonaKode === zonaKode);
  return {
    bisa: diZona.filter((a) => a.adaTitik),
    tanpaTitik: diZona.filter((a) => !a.adaTitik),
    zonaLain: daftar.length - diZona.length,
  };
}

/** Alamat terpilih tetap sah bila masih ada di daftar yang bisa dipakai; selain itu yang pertama (atau null). */
export function alamatSah(dipilih: string | null, bisa: readonly AlamatPembeli[]): string | null {
  if (dipilih !== null && bisa.some((a) => a.id === dipilih)) return dipilih;
  return bisa[0]?.id ?? null;
}

/** Tujuan untuk API pesanan individu; null = belum lengkap (antar rumah tanpa alamat sah). */
export function tujuanDari(
  cara: CaraTerima,
  dropPointKode: string,
  alamatId: string | null,
):
  | { readonly jenis: "DROP_POINT"; readonly dropPointKode: string }
  | { readonly jenis: "ALAMAT"; readonly alamatId: string }
  | null {
  if (cara === "DROP_POINT") return { jenis: "DROP_POINT", dropPointKode };
  return alamatId === null ? null : { jenis: "ALAMAT", alamatId };
}

/** Teks satu baris alamat untuk pilihan (label — alamat · patokan). */
export function ringkasAlamat(a: AlamatPembeli): { judul: string; detail: string } {
  return {
    judul: a.label ?? a.alamatTeks,
    detail: [a.label ? a.alamatTeks : null, a.patokan].filter(Boolean).join(" · "),
  };
}

export interface FormAlamat {
  readonly label: string;
  readonly alamatTeks: string;
  readonly patokan: string;
  readonly catatanKurir: string;
  readonly titik: { readonly lat: number; readonly lng: number } | null;
}

export const FORM_ALAMAT_KOSONG: FormAlamat = {
  label: "",
  alamatTeks: "",
  patokan: "",
  catatanKurir: "",
  titik: null,
};

export type GalatFormAlamat = Partial<Record<keyof FormAlamat, string>>;

/** Validasi sisi klien (pesan Indonesia). Server tetap memvalidasi ulang. */
export function periksaFormAlamat(f: FormAlamat): GalatFormAlamat {
  const g: GalatFormAlamat = {};
  const alamat = rapikan(f.alamatTeks);
  if (alamat.length < BATAS_ALAMAT.alamatTeksMin) g.alamatTeks = T_ALAMAT.galat.alamatPendek;
  else if (alamat.length > BATAS_ALAMAT.alamatTeks) g.alamatTeks = T_ALAMAT.galat.alamatPanjang;
  if (rapikan(f.label).length > BATAS_ALAMAT.label) g.label = T_ALAMAT.galat.labelPanjang;
  if (rapikan(f.patokan).length > BATAS_ALAMAT.patokan) g.patokan = T_ALAMAT.galat.patokanPanjang;
  if (rapikan(f.catatanKurir).length > BATAS_ALAMAT.catatanKurir) {
    g.catatanKurir = T_ALAMAT.galat.catatanPanjang;
  }
  for (const k of ["alamatTeks", "label", "patokan", "catatanKurir"] as const) {
    if (!g[k] && POLA_TERLARANG.test(f[k])) g[k] = T_ALAMAT.galat.karakterTerlarang;
  }
  if (f.titik === null) g.titik = T_ALAMAT.galat.titikBelum;
  return g;
}

/** Body POST /api/alamat; null bila form belum sah. */
export function keDataAlamat(f: FormAlamat, zonaKode: string): DataAlamatBaru | null {
  if (Object.keys(periksaFormAlamat(f)).length > 0 || f.titik === null) return null;
  const opsional = (s: string) => {
    const r = rapikan(s);
    return r === "" ? null : r;
  };
  return {
    label: opsional(f.label),
    alamatTeks: rapikan(f.alamatTeks),
    patokan: opsional(f.patokan),
    catatanKurir: opsional(f.catatanKurir),
    lat: f.titik.lat,
    lng: f.titik.lng,
    zonaKode,
  };
}

/** Pesan galat geolokasi (kode GeolocationPositionError; 1 = izin ditolak). */
export function pesanGagalTitik(kode: number | null): string {
  if (kode === null) return T_ALAMAT.galat.gpsTidakDidukung;
  return kode === 1 ? T_ALAMAT.galat.izinDitolak : T_ALAMAT.galat.gpsGagal;
}
