// Keputusan tampilan KartuProduk (T-008 §1.5, T-027) sebagai fungsi murni agar bisa diuji tanpa DOM.
import { hariRelatif, tanggalWib } from "../../grup/link";
import { ID_PITA_OFFLINE } from "../../jaringan/online";
import type { KartuProdukApi, PromoKartu } from "../../katalog/api";
import { TEKS } from "../../teks/id";

export type AksiKartu =
  /** K-20 / TC-UI-06: stok habis & belum di keranjang → teks biasa, bukan tombol. */
  | "TEKS_HABIS"
  /** Tombol "+" 48 px (aktif atau disabled dengan alasan). */
  | "TOMBOL_TAMBAH"
  /** Sudah di keranjang → stepper di bawah harga. */
  | "STEPPER";

export interface TampilanKartu {
  readonly aksi: AksiKartu;
  /** "+" (atau "+" stepper) boleh ditekan. */
  readonly bolehBeli: boolean;
  /** id elemen alasan tingkat halaman (offline / zona) atau null. */
  readonly alasanHalaman: string | null;
  /** Label stok produk di atas foto (K-20 / IG-02) atau null bila tersedia. */
  readonly labelStok: string | null;
  /** Foto diabukan hanya untuk stok HABIS (bukan "sedang dicek"). */
  readonly fotoAbu: boolean;
  /** Harga, chip, label stok tampil (offline → disembunyikan, T-008 §1.5). */
  readonly tampilHarga: boolean;
}

export interface MasukanKartu {
  readonly data: KartuProdukApi;
  readonly qty: number;
  readonly online: boolean;
  readonly alasanHalaman: string | null;
}

export function putuskanKartu({ data, qty, online, alasanHalaman }: MasukanKartu): TampilanKartu {
  const s = data.satuan;
  const habisProduk = data.statusStok === "HABIS";
  const labelStok =
    data.statusStok === "TERSEDIA"
      ? null
      : (data.labelStok ?? (habisProduk ? TEKS.stokHabis : TEKS.stokDicek));
  // Urut prioritas alasan: offline → halaman (zona) → stok.
  const alasan = !online ? ID_PITA_OFFLINE : alasanHalaman;
  const bolehBeli = alasan === null && s.tersedia;
  let aksi: AksiKartu = "STEPPER";
  if (qty <= 0) aksi = s.statusStok === "HABIS" && alasan === null ? "TEKS_HABIS" : "TOMBOL_TAMBAH";
  return {
    aksi,
    bolehBeli,
    alasanHalaman: alasan,
    labelStok,
    fotoAbu: habisProduk,
    tampilHarga: online,
  };
}

/**
 * Teks chip promo (T-008 §1.5 "Dengan promo", U-09 DEFAULT: label saja, tanpa nominal). Ditambah
 * "s.d. {hari}" bila ada batas tanggal yang valid. null = tidak ada chip (tanpa ruang kosong).
 */
export function teksPromo(promo: PromoKartu | null, sekarangMs: number): string | null {
  if (promo === null) return null;
  if (promo.berlakuSampai === null) return promo.label;
  const t = Date.parse(promo.berlakuSampai);
  if (Number.isNaN(t)) return promo.label;
  // Promo yang sudah lewat tidak ditampilkan (server seharusnya sudah membuangnya; pertahanan klien).
  if (t <= sekarangMs) return null;
  return `${promo.label} · s.d. ${hariRelatif(tanggalWib(t), sekarangMs)}`;
}
