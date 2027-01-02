// Kunci konfigurasi tempo (T-086 §3.1). Flag penyalaan = jsonb boolean KETAT (trigger DB
// `konfigurasi_tempo_aktif_ketat`); angka tempo tidak punya nilai bawaan (F2-29) dan dibaca T-088a.
// Pagar CI `scripts/cek-flag-tempo.js` menolak kode non-tes yang menulis flag ini menyala.

/** Kunci flag penyalaan tempo. Hanya owner lewat tab Gerbang (T-088b) yang boleh menyalakan. */
export const KUNCI_TEMPO_AKTIF = "tempo.aktif";

/** Kunci jangka tempo (hari). Kosong / tidak sah = tempo tidak tersedia (gagal tertutup). */
export const KUNCI_TEMPO_JANGKA_HARI = "tempo.jangka_hari";
