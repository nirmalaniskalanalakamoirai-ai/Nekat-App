// Logika murni layar "Beli sendiri" (T-051, F-27). Tanpa React agar bisa dites.
// Aturan tampilan: opsi "Bayar di tempat" HANYA muncul bila server menyatakan COD tersedia untuk pesanan ini
// (kelayakan §2, K-31, P-18, K-59 diputuskan server; server mengulang cek saat terbit). Untuk akun yang belum
// layak tidak ada teks apa pun tentang COD (tanpa hitungan minggu / alasan, pola T-034).
import type { ItemKeranjang } from "../keranjang/keranjang";
import type {
  BarisPesanan,
  MetodeBayar,
  PesananIndividu,
  PesananIndividuDetail,
  PesananIndividuRingkas,
  PratinjauIndividu,
} from "./api";

export interface OpsiMetode {
  readonly metode: MetodeBayar;
  readonly label: string;
  readonly keterangan: string;
}

export const T_BELI_SENDIRI = {
  judul: "Beli sendiri",
  pengantar:
    "Beli tanpa grup dengan harga satuan. Ambil sendiri di drop point zonamu atau minta diantar ke rumah.",
  belumMasuk: "Masuk dulu untuk membuat pesanan.",
  barang: "Barang",
  rincian: "Rincian biaya",
  subtotal: "Subtotal barang",
  ongkir: "Ongkir",
  total: "Total",
  jadwal: "Jadwal kirim",
  tanpaJadwal: "Belum ada jadwal kirim yang bisa dipilih di zonamu.",
  metode: "Cara bayar",
  xendit: "QRIS / Virtual Account",
  xenditKet: "Bayar sekarang lewat aplikasi bank atau e-wallet yang mendukung QRIS.",
  xenditTidakTersedia: "Pembayaran online sedang tidak tersedia.",
  cod: "Bayar di tempat (tunai)",
  codKet: (batas: string) => `Bayar tunai saat barang diterima. Maksimal ${batas} per pesanan.`,
  pakaiSaldo: "Pakai Saldo NEKAT",
  buat: "Buat pesanan",
  membuat: "Membuat pesanan…",
  kosong: "Keranjangmu kosong.",
  zonaBelum: "Pilih zonamu dulu supaya kami tahu drop point terdekat.",
  berubah: "Harga atau ongkir baru saja berubah. Periksa rincian terbaru lalu buat pesanan lagi.",
  codDibuat: (nomor: string, sisa: string) =>
    `Pesanan ${nomor} dibuat. Siapkan uang tunai ${sisa} saat barang diterima.`,
  lunasDibuat: (nomor: string) => `Pesanan ${nomor} dibuat dan sudah dibayar dengan Saldo NEKAT.`,
  kembaliKeranjang: "Kembali ke keranjang",
  lihatPesanan: "Lihat pesanan",
  barangBermasalah: (nama: string) => `Barang: ${nama}.`,
  keKeranjang: "Ubah keranjang",
  // Daftar di /pesanan
  daftarJudul: "Beli sendiri",
  status: {
    DITERBITKAN_XENDIT: "Menunggu pembayaran",
    DITERBITKAN_COD: "Bayar tunai saat diterima",
    LUNAS: "Lunas",
    KEDALUWARSA: "Waktu bayar habis",
    DIBATALKAN: "Dibatalkan",
  } as Record<string, string>,
  bayarSekarang: "Bayar sekarang",
  lihatDetail: "Lihat detail",
  // Detail /pesanan/sendiri/:id (T-053a)
  detailJudul: "Detail pesanan",
  garisWaktu: "Garis waktu",
  langkah: {
    DIBUAT: "Pesanan dibuat",
    DIBAYAR: "Dibayar",
    MENUNGGU_BAYAR: "Menunggu pembayaran",
    KEDALUWARSA: "Waktu bayar habis",
    DIBATALKAN: "Dibatalkan",
    ANTAR_RUMAH: "Diantar ke alamatmu",
    DROP_POINT: "Diambil di drop point",
    DITERIMA: "Diterima",
    DITERIMA_TUNAI: "Diterima & dibayar tunai",
  },
  tunaiDisiapkan: (sisa: string) => `Siapkan uang tunai ${sisa} saat pesanan diantar.`,
  tidakDitemukan: "Pesanan tidak ditemukan.",
  gangguan: "Pesanan belum bisa dimuat. Coba lagi.",
  kembali: "Kembali ke daftar pesanan",
  cobaLagi: "Coba lagi",
} as const;

/** Teks status pesanan individu (tanpa kata "grup"). */
export function teksStatusIndividu(
  p: Pick<PesananIndividuRingkas, "status" | "metodeBayar">,
): string {
  if (p.status === "DITERBITKAN") {
    return (
      T_BELI_SENDIRI.status[p.metodeBayar === "COD" ? "DITERBITKAN_COD" : "DITERBITKAN_XENDIT"] ??
      ""
    );
  }
  return T_BELI_SENDIRI.status[p.status] ?? p.status;
}

/**
 * Kunci idempotensi dibuat ulang HANYA setelah penolakan pasti dari server (4xx bisnis: isi/total berubah,
 * kunci dipakai, stok, slot, COD). Jaringan putus / timeout / 5xx / 429 → kunci TETAP sama, sehingga ulang
 * mengembalikan pesanan yang mungkin sudah dibuat (bukan pesanan kedua).
 */
export function kunciPerluDiganti(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/** Nama barang (dari keranjang) untuk id satuan pada rincian galat server. */
export function namaBarangBermasalah(
  ids: readonly string[] | undefined,
  item: readonly ItemKeranjang[],
): string | null {
  if (!ids || ids.length === 0) return null;
  const nama = ids.map((id) => item.find((i) => i.idSatuanJual === id)?.nama).filter(Boolean);
  return nama.length > 0 ? nama.join(", ") : null;
}

/** Hapus barang yang sudah dipesan dari keranjang lokal (sisa barang lain tetap). */
export function sisaKeranjang<T extends { readonly item: readonly ItemKeranjang[] }>(
  k: T,
  dipesan: readonly BarisPesanan[],
): T {
  const ids = new Set(dipesan.map((b) => b.satuanJualId));
  return { ...k, item: k.item.filter((i) => !ids.has(i.idSatuanJual)) };
}

/**
 * Baris pesanan dari keranjang lokal (qty bulat positif). Ketersediaan & harga diputuskan server (satuan tidak
 * tayang / sel SATUAN kosong → masalah PRODUK_TIDAK_TAYANG di pratinjau).
 */
export function barisDariKeranjang(item: readonly ItemKeranjang[]): BarisPesanan[] {
  return item
    .filter((i) => Number.isSafeInteger(i.qty) && i.qty > 0)
    .map((i) => ({ satuanJualId: i.idSatuanJual, qty: i.qty }));
}

/** Opsi cara bayar yang boleh ditampilkan. COD hanya bila server menyatakan tersedia. */
export function opsiMetode(p: PratinjauIndividu, rupiah: (n: number) => string): OpsiMetode[] {
  const hasil: OpsiMetode[] = [];
  if (p.metode.xendit.tersedia) {
    hasil.push({
      metode: "XENDIT",
      label: T_BELI_SENDIRI.xendit,
      keterangan: T_BELI_SENDIRI.xenditKet,
    });
  }
  const cod = p.metode.cod;
  if (cod.tersedia && cod.batasRp !== null) {
    hasil.push({
      metode: "COD",
      label: T_BELI_SENDIRI.cod,
      keterangan: T_BELI_SENDIRI.codKet(rupiah(cod.batasRp)),
    });
  }
  return hasil;
}

/**
 * Catatan COD untuk akun yang LAYAK tetapi pesanan ini tidak bisa COD (mis. ambil di drop point, total
 * melewati batas). Akun belum layak / konfigurasi kosong → null (tidak ada teks COD sama sekali).
 */
export function catatanCod(p: PratinjauIndividu): string | null {
  const c = p.metode.cod;
  if (c.tersedia) return null;
  return c.kode === "COD_HANYA_ANTAR_RUMAH" || c.kode === "COD_MELEBIHI_BATAS" ? c.pesan : null;
}

/** Metode terpilih tetap sah setelah pratinjau dimuat ulang; selain itu opsi pertama (atau null). */
export function metodeSah(
  dipilih: MetodeBayar | null,
  opsi: readonly OpsiMetode[],
): MetodeBayar | null {
  if (dipilih !== null && opsi.some((o) => o.metode === dipilih)) return dipilih;
  return opsi[0]?.metode ?? null;
}

/** Kunci idempotensi satu percobaan buat pesanan (8–100 karakter aman, pola server). */
export function kunciBaru(acak: () => string = () => crypto.randomUUID()): string {
  return `bs-${acak().replace(/[^A-Za-z0-9_-]/g, "")}`.slice(0, 100);
}

/** Setelah pesanan dibuat: XENDIT yang belum lunas → halaman tagihan (bayar QRIS/VA); lainnya null. */
export function tujuanSetelahTerbit(p: PesananIndividu): string | null {
  if (p.metodeBayar === "XENDIT" && p.status === "DITERBITKAN") {
    return `/tagihan/${encodeURIComponent(p.invoiceId)}`;
  }
  return null;
}

export type KeadaanLangkahIndividu = "selesai" | "aktif" | "belum" | "berhenti";

export interface LangkahIndividu {
  readonly kode: "DIBUAT" | "BAYAR" | "KIRIM" | "DITERIMA";
  readonly label: string;
  readonly keadaan: KeadaanLangkahIndividu;
  /** ISO; null = tidak tercatat / belum terjadi. */
  readonly waktu: string | null;
}

/**
 * Garis waktu pesanan individu (T-053a) dari data yang SUDAH ada di server: dibuat → bayar (Xendit) → kirim →
 * diterima. Status paket individu (dikemas/dikirim/diterima) belum ada di API (paket individu T-052c), sehingga
 * langkah kirim hanya "aktif" setelah lunas dan "Diterima" hanya pasti untuk COD LUNAS (tunai dikonfirmasi =
 * barang diterima). Tidak ada langkah yang ditebak selesai.
 */
export function langkahIndividu(
  p: Pick<
    PesananIndividuDetail,
    "status" | "metodeBayar" | "caraKirim" | "diterbitkanPada" | "lunasPada"
  >,
): LangkahIndividu[] {
  const L = T_BELI_SENDIRI.langkah;
  const dibuat: LangkahIndividu = {
    kode: "DIBUAT",
    label: L.DIBUAT,
    keadaan: "selesai",
    waktu: p.diterbitkanPada,
  };
  const berhenti = p.status === "KEDALUWARSA" || p.status === "DIBATALKAN";
  if (p.metodeBayar === "COD") {
    if (berhenti) {
      return [dibuat, { kode: "KIRIM", label: L.DIBATALKAN, keadaan: "berhenti", waktu: null }];
    }
    const lunas = p.status === "LUNAS";
    return [
      dibuat,
      { kode: "KIRIM", label: L.ANTAR_RUMAH, keadaan: lunas ? "selesai" : "aktif", waktu: null },
      {
        kode: "DITERIMA",
        label: L.DITERIMA_TUNAI,
        keadaan: lunas ? "selesai" : "belum",
        waktu: lunas ? p.lunasPada : null,
      },
    ];
  }
  if (berhenti) {
    return [
      dibuat,
      {
        kode: "BAYAR",
        label: p.status === "KEDALUWARSA" ? L.KEDALUWARSA : L.DIBATALKAN,
        keadaan: "berhenti",
        waktu: null,
      },
    ];
  }
  const lunas = p.status === "LUNAS";
  return [
    dibuat,
    {
      kode: "BAYAR",
      label: lunas ? L.DIBAYAR : L.MENUNGGU_BAYAR,
      keadaan: lunas ? "selesai" : "aktif",
      waktu: lunas ? p.lunasPada : null,
    },
    {
      kode: "KIRIM",
      label: p.caraKirim === "DROP_POINT" ? L.DROP_POINT : L.ANTAR_RUMAH,
      keadaan: lunas ? "aktif" : "belum",
      waktu: null,
    },
    { kode: "DITERIMA", label: L.DITERIMA, keadaan: "belum", waktu: null },
  ];
}

/** Tautan detail pesanan individu (dipisah dari `/pesanan/:id` grup yang memakai id peserta). */
export const linkDetailIndividu = (invoiceId: string) =>
  `/pesanan/sendiri/${encodeURIComponent(invoiceId)}`;
