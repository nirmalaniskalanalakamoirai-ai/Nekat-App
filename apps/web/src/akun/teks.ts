// Teks & logika murni H-13 Akun, H-12 Saldo, dan ringkasan H-08 (T-071). Keputusan: keputusan.md §17 —
// W-05 (cabut opt-in WA hanya lewat Pengaturan), N-10 (pengingat ajak teman bisa dimatikan), SK-08 (c) tautan
// legal di akun, (d) judul H-08 netral + angka ringkasan dari konfigurasi (kosong → teks tanpa angka).
import type { RingkasanAturan } from "./api";

export const T_AKUN = {
  judul: "Akun",
  memuat: "Memuat pengaturan…",
  gangguan: "Pengaturan belum bisa dimuat. Coba lagi.",
  cobaLagi: "Coba lagi",
  notifikasi: "Notifikasi",
  waOptin: "Kabar pesanan lewat WhatsApp",
  waOptinKet:
    "Status grup, tagihan, dan pengiriman dikirim ke nomor WhatsApp-mu. Matikan kapan saja di sini.",
  waOptinMati:
    "WhatsApp dimatikan: kabar pesanan hanya tampil di aplikasi. Nyalakan lagi bila ingin menerima kabar.",
  pengingatAjak: 'Pengingat "ajak teman"',
  pengingatAjakKet:
    "Pengingat lewat WhatsApp saat grupmu masih kurang anggota atau kurang total belanja.",
  tersimpan: "Pengaturan disimpan.",
  gagalSimpan: "Pengaturan belum tersimpan. Coba lagi.",
  tampilan: "Tampilan",
  tema: { "ikuti-hp": "Ikuti HP", terang: "Terang", gelap: "Gelap" },
  lainnya: "Lainnya",
  saldo: "Saldo NEKAT",
  syarat: "Syarat & Ketentuan",
  privasi: "Kebijakan Privasi",
  keluar: "Keluar",
  keluarGagal: "Belum bisa keluar. Coba lagi.",
} as const;

export const T_SALDO = {
  judul: "Saldo NEKAT",
  memuat: "Memuat saldo…",
  gangguan: "Saldo belum bisa dimuat. Coba lagi.",
  cobaLagi: "Coba lagi",
  saldoKamu: "Saldo kamu",
  ket: "Selisih harga dan pengembalian dana masuk ke sini. Dipakai otomatis saat kamu memilih Pakai Saldo NEKAT di checkout.",
  riwayat: "Riwayat",
  kosong: "Belum ada riwayat saldo.",
  muatLagi: "Muat lebih banyak",
  sesudah: (rp: string) => `Saldo sesudahnya ${rp}`,
} as const;

/** Judul H-08 netral (SK-08 d): berlaku untuk ikut grup, buat grup, maupun beli sendiri. */
export const JUDUL_H08 = "Sebelum mulai belanja";

/**
 * Butir ringkasan H-08 (SK-08 d). Angka hanya dari konfigurasi server; kosong → kalimat tanpa angka
 * (tidak pernah memakai angka tetap di klien).
 */
export function butirRingkasanH08(r: RingkasanAturan | null): string[] {
  const minAkun = r?.minAkun ?? null;
  const menit = r?.batasBayarMenit ?? null;
  return [
    minAkun === null
      ? "Grup jalan bila jumlah orang yang ikut memenuhi syarat minimal grup."
      : `Grup jalan bila minimal ${String(minAkun)} orang ikut.`,
    menit === null
      ? "Tagihan harus dibayar sebelum batas waktu yang tertulis di tagihan."
      : `Tagihan harus dibayar dalam ${String(menit)} menit sejak terbit.`,
    "Selisih harga dan pengembalian dana masuk ke Saldo NEKAT.",
  ];
}

/** Tanda & kelas nominal mutasi saldo (nilai dari server; hanya format). */
export function arahMutasi(jumlahRp: number): "masuk" | "keluar" | "nol" {
  if (jumlahRp > 0) return "masuk";
  if (jumlahRp < 0) return "keluar";
  return "nol";
}

const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const WIB_MS = 7 * 60 * 60 * 1000;

/** "27 Des 2026, 14.05 WIB" dari ISO UTC (WIB = UTC+7, tanpa DST). ISO rusak → "—". */
export function waktuWib(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const d = new Date(t + WIB_MS);
  const jam = d.toISOString().slice(11, 16).replace(":", ".");
  return `${String(d.getUTCDate())} ${BULAN[d.getUTCMonth()] ?? ""} ${String(d.getUTCFullYear())}, ${jam} WIB`;
}
