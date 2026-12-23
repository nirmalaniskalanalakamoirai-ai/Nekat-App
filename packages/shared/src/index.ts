// @nekat/shared — skema Zod, tipe Rupiah, kode error, teks UI bersama (ADR-0001 §3.1).
// Boleh dipakai semua paket & app. Tidak boleh mengimpor paket NEKAT lain.

export { isRupiah, keRupiah, rupiahSchema, RupiahTidakValidError, type Rupiah } from "./rupiah.js";

export const NAMA_APLIKASI = "NEKAT";
export * from "./inventori.js";
export * from "./konfig-lokasi.js";
export * from "./nomor-hp.js";
export * from "./lingkungan.js";
export * from "./pembayaran.js";
export * from "./legal.js";
export * from "./pesanan.js";
export * from "./cod.js";
export * from "./csv.js";
