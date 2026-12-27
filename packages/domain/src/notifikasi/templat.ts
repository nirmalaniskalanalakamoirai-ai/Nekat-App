// Katalog template WhatsApp utility untuk pembeli (T-010 §1.3–§1.5, T-035). SUMBER KEBENARAN nama template
// Meta + jumlah & urutan parameter. Teks di sini SALINAN PERSIS teks T-010 (dipakai tes TC-NJ-27 dan
// pratinjau mode log); teks yang terkirim adalah teks yang disetujui Meta untuk nama template itu.
//
// Tidak termasuk: WA-01 OTP (tidak lewat outbox, §3.3a), WA-22/23 (cabut COD manual & legal: pemicu belum
// ada; WA-20/21 COD masuk T-042, CD-04),
// WA-31 (alert admin: pemicu belum ada), WA-40/41 marketing (SK-05/WA-41 belum aktif).
// WA-30 (laporan harian, penerima ADMIN) ada di katalog terpisah `KATALOG_TEMPLATE_WA_ADMIN` (T-041).

import type { KategoriTemplate } from "./whatsapp.js";

/** Nama nilai yang bisa diisi pengirim (lihat `susunParameterWa`). */
export type NamaParameterWa =
  | "namaGrup"
  | "jumlahAkun"
  | "kurangRp"
  | "jamBatas"
  | "jamKedaluwarsa"
  | "jamTutup"
  | "jamKeluar"
  | "nominalRp"
  | "poin"
  | "alasan"
  | "waktuKabar"
  | "jadwalBaru"
  | "namaDropPoint"
  | "namaProduk"
  // T-041 WA-30 (penerima admin; hanya hitungan, N-11)
  | "tanggalLaporan"
  | "jumlahGrupTutup"
  | "jumlahPesanan"
  | "jumlahButir"
  // T-042 WA-20/21 (status COD hasil evaluasi KPI mingguan J-11)
  | "tanggalCod"
  | "alasanKpiCod"
  // T-053a pesanan individu: jadwal slot kirim pesanan (dari `pesanan_individu` → `slot_kirim`)
  | "jadwalKirim";

/**
 * Tujuan tombol URL dinamis. `pesanan` → `/pesanan/{peserta_id}` (bukan `/p/{id}` T-010: `/p/:slug` sudah
 * dipakai detail produk H-03; SP-02). `grup` → `/g/{kode}`. null = tombol statis / tanpa tombol.
 */
export type TombolWa = "grup" | "pesanan" | null;

export interface DefinisiTemplateWa {
  readonly kodeWa: string;
  /** Nama template di WhatsApp Manager (bahasa `id`). */
  readonly nama: string;
  readonly kategori: KategoriTemplate;
  /** T-010 kolom Krit.: tidak kena jam tenang & batas harian. */
  readonly kritis: boolean;
  readonly parameter: readonly NamaParameterWa[];
  readonly tombol: TombolWa;
  /** Teks persis T-010 (dengan {{n}}). */
  readonly teks: string;
  /** WA-05/05b: tunduk pada toggle "pengingat ajak teman" (N-10). */
  readonly pengingatAjak?: true;
  /**
   * T-041: penerima = admin (`payload.adminId`, nomor dari tabel `admin`), bukan akun pembeli. Tanpa opt-in
   * pembeli (N-13 khusus pembeli) dan tanpa batas harian per akun; jam tenang & basi tetap berlaku (LH-04).
   */
  readonly penerima?: "admin";
}

const t = (d: Omit<DefinisiTemplateWa, "kategori">): DefinisiTemplateWa => ({
  kategori: "UTILITY",
  ...d,
});

/** Kunci = `payload.template` di outbox (tanpa versi). */
export const KATALOG_TEMPLATE_WA = {
  // §1.3 grup sebelum tagihan
  grup_kurang_akun: t({
    kodeWa: "WA-05",
    nama: "grup_kurang_akun_v1",
    kritis: false,
    parameter: ["namaGrup", "jumlahAkun", "jamBatas"],
    tombol: "grup",
    pengingatAjak: true,
    teks: "Grup {{1}} masih kurang {{2}} akun yang menambah barang. Tagihan grup paling lambat terbit pukul {{3}} WIB. Ajak tetangga lewat tombol di bawah.",
  }),
  grup_kurang_total: t({
    kodeWa: "WA-05b",
    nama: "grup_kurang_total_v1",
    kritis: false,
    parameter: ["namaGrup", "kurangRp", "jamBatas"],
    tombol: "grup",
    pengingatAjak: true,
    teks: "Total belanja grup {{1}} kurang Rp{{2}} lagi agar harga Belanja Bareng berlaku. Tagihan grup paling lambat terbit pukul {{3}} WIB. Lihat grup lewat tombol di bawah.",
  }),
  grup_pengingat_siap: t({
    kodeWa: "WA-06",
    nama: "grup_pengingat_siap_v1",
    kritis: true,
    parameter: ["namaGrup", "jamBatas"],
    tombol: "grup",
    teks: "Pesananmu di grup {{1}} belum ditandai Siap. Tekan Siap di keranjang sebelum pukul {{2}} WIB agar pesananmu ikut tagihan grup.",
  }),
  grup_pengingat_terbit: t({
    kodeWa: "WA-06b",
    nama: "grup_pengingat_terbit_v1",
    kritis: true,
    parameter: ["namaGrup", "jamBatas"],
    tombol: "grup",
    teks: "Semua anggota grup {{1}} sudah Siap. Terbitkan tagihan sebelum pukul {{2}} WIB. Bila belum, tagihan terbit otomatis pada jam itu.",
  }),
  grup_peringatan_keluar: t({
    kodeWa: "WA-06c",
    nama: "grup_peringatan_keluar_v1",
    kritis: true,
    parameter: ["namaGrup", "jamKeluar"],
    tombol: "grup",
    teks: "Pesananmu di grup {{1}} akan dikeluarkan pukul {{2}} WIB karena belum ditandai Siap. Buka keranjang dan tekan Siap sekarang.",
  }),
  grup_dikeluarkan_belum_siap: t({
    kodeWa: "WA-06d",
    nama: "grup_dikeluarkan_belum_siap_v1",
    kritis: true,
    parameter: ["namaGrup", "jamKeluar"],
    tombol: null,
    teks: "Pesananmu dikeluarkan dari grup {{1}} karena belum ditandai Siap sampai pukul {{2}} WIB. Kamu bisa ikut grup lain atau beli sendiri di aplikasi.",
  }),
  grup_gagal_pilih: t({
    kodeWa: "WA-08c",
    nama: "grup_gagal_pilih_v1",
    kritis: true,
    parameter: ["namaGrup", "jamBatas"],
    tombol: "pesanan",
    teks: "Grup {{1}} tidak memenuhi syarat. Pilih lanjut dengan harga satuan atau batalkan pesanan sebelum pukul {{2}} WIB. Tanpa pilihan, pesanan dibatalkan.",
  }),
  // §1.4 tagihan & pembayaran
  tagihan_terbit: t({
    kodeWa: "WA-04",
    nama: "tagihan_terbit_v1",
    kritis: true,
    parameter: ["namaGrup", "jamKedaluwarsa"],
    tombol: "pesanan",
    teks: "Tagihan grup {{1}} sudah terbit. Bayar lewat QRIS atau Virtual Account di aplikasi sebelum pukul {{2}} WIB.",
  }),
  tagihan_dibayar_host: t({
    kodeWa: "WA-04b",
    nama: "tagihan_dibayar_host_v1",
    kritis: true,
    parameter: ["namaGrup"],
    tombol: "pesanan",
    teks: "Tagihan grup {{1}} sudah terbit dan dibayar oleh host. Kamu tidak perlu membayar tagihan ini.",
  }),
  tagihan_kirim_dialihkan: t({
    kodeWa: "WA-04c",
    nama: "tagihan_kirim_dialihkan_v1",
    kritis: true,
    parameter: ["namaGrup", "namaDropPoint"],
    tombol: "pesanan",
    teks: "Ongkir antar untuk grup {{1}} belum bisa dihitung, jadi pesananmu diubah ke ambil sendiri di {{2}}. Rinciannya ada di tagihan.",
  }),
  tagihan_pengingat_bayar: t({
    kodeWa: "WA-03a",
    nama: "tagihan_pengingat_bayar_v1",
    kritis: true,
    parameter: ["namaGrup", "jamKedaluwarsa"],
    tombol: "pesanan",
    teks: "Tagihan grup {{1}} belum dibayar. Batas bayar pukul {{2}} WIB. Lewat batas itu, pesananmu dikeluarkan dari grup.",
  }),
  tagihan_kedaluwarsa: t({
    kodeWa: "WA-03",
    nama: "tagihan_kedaluwarsa_v1",
    kritis: true,
    parameter: ["namaGrup"],
    tombol: null,
    teks: "Waktu bayar tagihan grup {{1}} sudah habis, jadi pesananmu dikeluarkan dari grup. Kamu bisa ikut grup lain atau beli sendiri di aplikasi.",
  }),
  tagihan_kedaluwarsa_poin: t({
    kodeWa: "WA-03s",
    nama: "tagihan_kedaluwarsa_poin_v1",
    kritis: true,
    parameter: ["namaGrup", "poin"],
    tombol: null,
    teks: "Waktu bayar tagihan grup {{1}} sudah habis, jadi pesananmu dikeluarkan dari grup. Sebanyak {{2}} poin yang dipakai sudah kembali ke Poin NEKAT kamu.",
  }),
  pembayaran_diterima: t({
    kodeWa: "WA-02",
    nama: "pembayaran_diterima_v1",
    kritis: true,
    parameter: ["nominalRp", "namaGrup", "jamTutup"],
    tombol: "pesanan",
    teks: "Pembayaran Rp{{1}} untuk grup {{2}} sudah kami terima. Harga final dikunci saat grup tutup pukul {{3}} WIB.",
  }),
  pembayaran_terlambat: t({
    kodeWa: "WA-15",
    nama: "pembayaran_terlambat_v1",
    kritis: true,
    parameter: ["nominalRp", "namaGrup"],
    tombol: null,
    teks: "Pembayaran Rp{{1}} masuk setelah batas waktu tagihan grup {{2}}. Dananya sudah masuk Poin NEKAT kamu.",
  }),
  stok_habis_baris: t({
    kodeWa: "WA-03b",
    nama: "stok_habis_baris_v1",
    kritis: true,
    parameter: ["namaProduk", "namaGrup"],
    tombol: "pesanan",
    teks: "Maaf, stok {{1}} di tagihan grup {{2}} habis. Nilai barang itu masuk Poin NEKAT kamu setelah tagihan lunas.",
  }),
  // §1.5 setelah grup tutup & pengiriman
  grup_dikunci: t({
    kodeWa: "WA-07",
    nama: "grup_dikunci_v1",
    kritis: false,
    parameter: ["namaGrup"],
    tombol: "pesanan",
    teks: "Grup {{1}} sudah tutup dan harga final dikunci. Pesananmu sedang disiapkan.",
  }),
  grup_dikunci_poin: t({
    kodeWa: "WA-07b",
    nama: "grup_dikunci_poin_v1",
    kritis: false,
    parameter: ["namaGrup", "poin"],
    tombol: null,
    teks: "Grup {{1}} sudah tutup dan harga final dikunci. Selisih {{2}} poin masuk Poin NEKAT kamu.",
  }),
  alokasi_parsial: t({
    kodeWa: "WA-11",
    nama: "alokasi_parsial_v1",
    kritis: false,
    parameter: ["namaGrup", "poin"],
    tombol: "pesanan",
    teks: "Maaf, sebagian barang di grup {{1}} tidak tersedia. Senilai {{2}} poin masuk Poin NEKAT kamu, rinciannya ada di aplikasi.",
  }),
  grup_ditahan: t({
    kodeWa: "WA-09",
    nama: "grup_ditahan_v1",
    kritis: false,
    parameter: ["namaGrup", "waktuKabar"],
    tombol: "pesanan",
    teks: "Pesanan grup {{1}} sedang kami periksa. Kabar paling lambat {{2}} WIB.",
  }),
  grup_batal_dana: t({
    kodeWa: "WA-08",
    nama: "grup_batal_dana_v1",
    kritis: true,
    parameter: ["namaGrup", "alasan", "nominalRp"],
    tombol: null,
    teks: "Grup {{1}} batal karena {{2}}. Dana Rp{{3}} sudah masuk Poin NEKAT kamu.",
  }),
  grup_batal: t({
    kodeWa: "WA-08b",
    nama: "grup_batal_v1",
    kritis: true,
    parameter: ["namaGrup", "alasan"],
    tombol: null,
    teks: "Grup {{1}} batal karena {{2}}. Tidak ada dana yang perlu dikembalikan.",
  }),
  slot_dipindah: t({
    kodeWa: "WA-16",
    nama: "slot_dipindah_v1",
    kritis: true,
    parameter: ["namaGrup", "jadwalBaru"],
    tombol: "pesanan",
    teks: "Jadwal kirim grup {{1}} dipindah ke {{2}}. Harga tidak berubah. Pilih tetap kirim atau batalkan di aplikasi.",
  }),
  // T-068 (O-09, DIPUTUSKAN 2026-12-24 sementara): host memindah jadwal sebelum tagihan terbit. Template baru,
  // MENUNGGU persetujuan Meta (N-01); sampai disetujui hanya mode log.
  grup_slot_diubah_host: t({
    kodeWa: "WA-16b",
    nama: "grup_slot_diubah_host_v1",
    kritis: true,
    parameter: ["namaGrup", "jadwalBaru"],
    tombol: "grup",
    teks: "Host grup {{1}} memindah jadwal kirim ke {{2}}. Cek keranjangmu lalu tekan Siap lagi sebelum tagihan terbit.",
  }),
  pesanan_diantar: t({
    kodeWa: "WA-12",
    nama: "pesanan_diantar_v1",
    kritis: true,
    parameter: ["namaGrup"],
    tombol: "pesanan",
    teks: "Pesanan grup {{1}} sedang diantar hari ini. Pastikan ada yang menerima di alamatmu.",
  }),
  pesanan_siap_diambil: t({
    kodeWa: "WA-13",
    nama: "pesanan_siap_diambil_v1",
    kritis: true,
    parameter: ["namaGrup", "namaDropPoint"],
    tombol: "pesanan",
    teks: "Pesanan grup {{1}} siap diambil di {{2}}. Tunjukkan kode ambil dari aplikasi saat mengambil.",
  }),
  pesanan_antar_gagal: t({
    kodeWa: "WA-13c",
    nama: "pesanan_antar_gagal_v1",
    kritis: true,
    parameter: ["namaGrup", "namaDropPoint"],
    tombol: "pesanan",
    teks: "Pesanan grup {{1}} belum berhasil diantar. Paketmu bisa diambil di {{2}}, kode ambil ada di aplikasi.",
  }),
  pesanan_diterima: t({
    kodeWa: "WA-14",
    nama: "pesanan_diterima_v1",
    kritis: false,
    parameter: ["namaGrup"],
    tombol: "pesanan",
    teks: "Pesanan grup {{1}} sudah diterima. Terima kasih sudah belanja bareng di NEKAT.",
  }),
  // §1.x COD (T-042, J-11). Template perlu disetujui Meta (CD-04, tindakan Joseph); WA_MODE=log mencatat saja.
  cod_aktif: t({
    kodeWa: "WA-20",
    nama: "cod_aktif_v1",
    kritis: false,
    parameter: ["tanggalCod"],
    tombol: null,
    teks: "Mulai {{1}}, bayar di tempat (COD) tersedia untuk pesanan Beli sendiri di akunmu.",
  }),
  cod_dicabut_kpi: t({
    kodeWa: "WA-21",
    nama: "cod_dicabut_kpi_v1",
    kritis: false,
    parameter: ["alasanKpiCod"],
    tombol: null,
    teks: "Bayar di tempat (COD) di akunmu dinonaktifkan karena {{1}} minggu lalu. COD bisa aktif lagi setelah 3 minggu berturut-turut memenuhi syarat.",
  }),
  // §1.4 catatan T-010 "template `individu_*`" — pesanan individu "Beli sendiri" (T-053a, IND-06). Teks = teks
  // grup tanpa nama grup; versi tanpa harga dikunci (harga individu tetap sejak terbit). Tanpa tombol (tombol
  // `/pesanan/{peserta}` khusus grup; tombol URL menunggu domain #6). Payload tanpa grup id.
  // MENUNGGU PERSETUJUAN META (tindakan Joseph, seperti WA-20/21); WA_MODE=log mencatat saja. Teks WA-04i
  // ("siapkan uang tunai") belum ada di T-010 → perlu disalin ke T-010 §1.4 (sinkron dokumen).
  individu_pembayaran_diterima: t({
    kodeWa: "WA-02i",
    nama: "individu_pembayaran_diterima_v1",
    kritis: true,
    parameter: ["nominalRp", "jadwalKirim"],
    tombol: null,
    teks: "Pembayaran Rp{{1}} untuk pesanan Beli sendiri sudah kami terima. Pesananmu dikirim pada {{2}} WIB sesuai jadwal yang kamu pilih.",
  }),
  // T-061 (K-47 DIPUTUSKAN 2026-12-24 sementara): WA-15 versi individu, teks sama tanpa nama grup (T-010 §1.5).
  individu_pembayaran_terlambat: t({
    kodeWa: "WA-15i",
    nama: "individu_pembayaran_terlambat_v1",
    kritis: true,
    parameter: ["nominalRp"],
    tombol: null,
    teks: "Pembayaran Rp{{1}} masuk setelah batas waktu tagihan pesanan Beli sendiri. Dananya sudah masuk Poin NEKAT kamu.",
  }),
  individu_tagihan_kedaluwarsa: t({
    kodeWa: "WA-03i",
    nama: "individu_tagihan_kedaluwarsa_v1",
    kritis: true,
    parameter: [],
    tombol: null,
    teks: "Waktu bayar pesanan Beli sendiri sudah habis, jadi pesanan itu dibatalkan. Kamu bisa memesan lagi di aplikasi.",
  }),
  individu_tagihan_kedaluwarsa_poin: t({
    kodeWa: "WA-03si",
    nama: "individu_tagihan_kedaluwarsa_poin_v1",
    kritis: true,
    parameter: ["poin"],
    tombol: null,
    teks: "Waktu bayar pesanan Beli sendiri sudah habis, jadi pesanan itu dibatalkan. Sebanyak {{1}} poin yang dipakai sudah kembali ke Poin NEKAT kamu.",
  }),
  individu_cod_diterbitkan: t({
    kodeWa: "WA-04i",
    nama: "individu_cod_diterbitkan_v1",
    kritis: true,
    parameter: ["nominalRp", "jadwalKirim"],
    tombol: null,
    teks: "Pesanan bayar di tempat (COD) sudah kami terima. Siapkan uang tunai Rp{{1}} untuk dibayar saat pesanan diantar pada {{2}} WIB.",
  }),
  // T-063 (keputusan.md §17 sementara): IND-04 jadwal ulang antar COD, IND-08 slot batal berisi pesanan individu.
  // Pola teks WA-16/WA-08 tanpa nama grup. MENUNGGU PERSETUJUAN META & salin ke T-010 §1.4 (sinkron dokumen).
  individu_jadwal_ulang: t({
    kodeWa: "WA-16i",
    nama: "individu_jadwal_ulang_v1",
    kritis: true,
    parameter: ["jadwalKirim"],
    tombol: null,
    teks: "Pesanan Beli sendiri belum berhasil diantar. Pengantaran dijadwalkan ulang pada {{1}} WIB. Siapkan pembayaran seperti sebelumnya.",
  }),
  individu_slot_batal: t({
    kodeWa: "WA-16bi",
    nama: "individu_slot_batal_v1",
    kritis: true,
    parameter: [],
    tombol: null,
    teks: "Jadwal kirim pesanan Beli sendiri dibatalkan, jadi pesanan itu dibatalkan. Kamu bisa memesan lagi di aplikasi.",
  }),
  individu_slot_batal_dana: t({
    kodeWa: "WA-16di",
    nama: "individu_slot_batal_dana_v1",
    kritis: true,
    parameter: ["nominalRp"],
    tombol: null,
    teks: "Jadwal kirim pesanan Beli sendiri dibatalkan, jadi pesanan itu dibatalkan. Dana Rp{{1}} sudah masuk Poin NEKAT kamu.",
  }),
} as const satisfies Record<string, DefinisiTemplateWa>;

export type KodeTemplateWa = keyof typeof KATALOG_TEMPLATE_WA;

export function definisiTemplateWa(kode: string): DefinisiTemplateWa | null {
  return Object.hasOwn(KATALOG_TEMPLATE_WA, kode)
    ? KATALOG_TEMPLATE_WA[kode as KodeTemplateWa]
    : null;
}

/**
 * Template ke ADMIN (T-010 §1.6). WA-30 teks persis T-010; tombol "Panel → /admin/laporan" adalah tombol URL
 * STATIS (tanpa parameter), sehingga `tombol: null`. Isi hanya hitungan + tanggal (N-11).
 */
export const KATALOG_TEMPLATE_WA_ADMIN = {
  admin_laporan_harian: t({
    kodeWa: "WA-30",
    nama: "admin_laporan_harian_v1",
    kritis: false,
    penerima: "admin",
    parameter: ["tanggalLaporan", "jumlahGrupTutup", "jumlahPesanan", "jumlahButir"],
    tombol: null,
    teks: "Laporan NEKAT tanggal {{1}} siap: {{2}} grup tutup, {{3}} pesanan, {{4}} butir perlu tindakan. Rincian di panel admin.",
  }),
} as const satisfies Record<string, DefinisiTemplateWa>;

export type KodeTemplateWaAdmin = keyof typeof KATALOG_TEMPLATE_WA_ADMIN;

/** Definisi untuk pengirim outbox: katalog pembeli lalu katalog admin. Kode tak dikenal → null. */
export function definisiTemplateWaPengirim(kode: string): DefinisiTemplateWa | null {
  if (Object.hasOwn(KATALOG_TEMPLATE_WA, kode)) return KATALOG_TEMPLATE_WA[kode as KodeTemplateWa];
  return Object.hasOwn(KATALOG_TEMPLATE_WA_ADMIN, kode)
    ? KATALOG_TEMPLATE_WA_ADMIN[kode as KodeTemplateWaAdmin]
    : null;
}

/**
 * Daftar tetap `{{alasan}}` WA-08/08b (T-010 §1.5). Kunci = kode alasan dari penulis outbox
 * (`grup.alasan_status` / alasan batal). Teks bebas dilarang; kode tak dikenal → pesan tidak dikirim.
 */
export const TEKS_ALASAN_BATAL_WA: Readonly<Record<string, string>> = {
  KURANG_AKUN_LUNAS: "kurang dari 3 akun lunas",
  TAGIHAN_TIDAK_TERBIT: "tagihan tidak terbit sampai batas waktu",
  DIBATALKAN_HOST: "dibatalkan host",
  DIBATALKAN_ADMIN: "dibatalkan admin",
  TERBIT_OTOMATIS_GAGAL: "pesanan tidak dapat diproses",
  // T-069 (K-11 default / CO-01): akun siap bayar < minimum di batas terbit dan tidak ada yang memilih lanjut harga
  // satuan. Teks parameter baru (bukan template baru) — MENUNGGU persetujuan Randy (daftar tetap T-010 §1.5).
  SYARAT_GRUP_TIDAK_TERPENUHI: "grup tidak memenuhi syarat",
  // GR-04 lewat J-04 (tidak ada akun AKTIF pengganti host): teks T-010 §1.5 terdekat.
  TIDAK_ADA_HOST_AKTIF: "pesanan tidak dapat diproses",
  TIDAK_DAPAT_DIPROSES: "pesanan tidak dapat diproses",
  // T-039 / AG-14: J-10 batas tahan F-13 habis (grup DITAHAN → BATAL). Teks tetap T-010 §1.5 yang terdekat;
  // `grup.alasan_status` tetap DITAHAN_KEDALUWARSA. Teks menunggu persetujuan Randy.
  DITAHAN_KEDALUWARSA: "pesanan tidak dapat diproses",
  SLOT_DIBATALKAN: "jadwal kirim dibatalkan",
};

/**
 * Daftar tetap `{{1}}` WA-21 (alasan KPI COD, T-042). Kunci = `AlasanGagalKpiCod` (cod/kpi.ts). Teks tanpa angka
 * dan tanpa data orang lain (§10.1.4); kode tak dikenal → pesan tidak dikirim. Teks = daftar tetap T-010 (baris
 * di bawah tabel template §1.x).
 */
export const TEKS_ALASAN_KPI_COD_WA: Readonly<Record<string, string>> = {
  PESANAN_SELESAI_KURANG: "pesanan selesai kurang dari syarat",
  TINGKAT_SUKSES_KURANG: "tingkat sukses di bawah syarat",
  PENOLAKAN_MELEBIHI: "ada penolakan saat diantar",
  BATAL_SETELAH_KIRIM_MELEBIHI: "ada pembatalan setelah dikirim",
};

/** T-010 §1.x: lebih dari satu syarat gagal → alasan pertama + akhiran ini (`parameter.alasanLain = true`). */
export const AKHIRAN_ALASAN_LAIN_KPI_COD_WA = " dan syarat lain";
