// Logika murni layar "Beli sendiri" (T-051, F-27). Tanpa React agar bisa dites.
// Aturan tampilan: opsi "Bayar di tempat" HANYA muncul bila server menyatakan COD tersedia untuk pesanan ini
// (kelayakan §2, K-31, P-18, K-59 diputuskan server; server mengulang cek saat terbit). Untuk akun yang belum
// layak tidak ada teks apa pun tentang COD (tanpa hitungan minggu / alasan, pola T-034).
import type { ItemKeranjang } from "../keranjang/keranjang";
import type { BarisPesanan, MetodeBayar, PesananIndividu, PratinjauIndividu } from "./api";

export interface OpsiMetode {
  readonly metode: MetodeBayar;
  readonly label: string;
  readonly keterangan: string;
}

export const T_BELI_SENDIRI = {
  judul: "Beli sendiri",
  pengantar: "Beli tanpa grup dengan harga satuan. Barang diambil di drop point zonamu.",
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
} as const;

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
