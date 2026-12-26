// Kontrak API status pesanan pembeli (T-035, H-11): GET /api/pesanan dan GET /api/pesanan/:id.
// "Pesanan" = keikutsertaan akun di satu grup (`peserta_grup.id`). Respons hanya berisi data milik akun sesi:
// tanpa nama/HP/alamat/barang anggota lain (K-32), tanpa nominal tagihan gabungan bila akun bukan pembayar.
import { z } from "zod";
import { rupiahSchema } from "./rupiah.js";

const isoWaktu = z.iso.datetime({ offset: true });

export const KELOMPOK_PESANAN = ["BERJALAN", "SELESAI", "BATAL"] as const;
export type KelompokPesanan = (typeof KELOMPOK_PESANAN)[number];

/** Kode status tampilan (T-007 H-11 "Teks status"); teks disusun di web. */
export const KODE_STATUS_PESANAN = [
  /** Grup masih mengumpulkan anggota/barang (sebelum tagihan terbit). */
  "MENGUMPULKAN",
  /** Tagihan terbit, akun ini pembayar, belum lunas. */
  "MENUNGGU_BAYAR",
  /** Tagihan terbit dibayar host (K-37), host belum lunas. */
  "MENUNGGU_HOST",
  /** Lunas, grup belum tutup. */
  "LUNAS",
  /** Grup DITAHAN (P-09/P-26, F-13). */
  "DIPERIKSA",
  /** Harga final dikunci, sedang disiapkan. */
  "DIKUNCI",
  /** Grup GAGAL: pilihan K-11 terbuka. */
  "GRUP_GAGAL",
  "DIKIRIM",
  "SIAP_DIAMBIL",
  "DITERIMA",
  /** Ditolak / tidak diambil. */
  "TIDAK_DITERIMA",
  /** Dikeluarkan dari grup (belum bayar / belum Siap, K-12/K-39). */
  "DIKELUARKAN",
  /** Grup / pesanan batal. */
  "BATAL",
] as const;
export type KodeStatusPesanan = (typeof KODE_STATUS_PESANAN)[number];

export const KODE_LANGKAH_PESANAN = [
  "GRUP_DIBUAT",
  "TAGIHAN_TERBIT",
  "DIBAYAR",
  "DIKUNCI",
  "DISIAPKAN",
  "DIANTAR",
  "SIAP_DIAMBIL",
  "DITERIMA",
  "BERHENTI",
] as const;

export const KEADAAN_LANGKAH = ["selesai", "aktif", "belum", "berhenti"] as const;

export const langkahPesananSchema = z.strictObject({
  kode: z.enum(KODE_LANGKAH_PESANAN),
  waktu: isoWaktu.nullable(),
  keadaan: z.enum(KEADAAN_LANGKAH),
});
export type LangkahPesanan = z.infer<typeof langkahPesananSchema>;

export const slotPesananSchema = z.strictObject({
  /** YYYY-MM-DD (WIB). */
  tanggal: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** HH:MM (WIB). */
  mulai: z.string().regex(/^\d{2}:\d{2}$/),
  selesai: z.string().regex(/^\d{2}:\d{2}$/),
  cutOffPada: isoWaktu,
});

export const ringkasanPesananSchema = z.strictObject({
  id: z.uuid(),
  kelompok: z.enum(KELOMPOK_PESANAN),
  status: z.enum(KODE_STATUS_PESANAN),
  peran: z.enum(["HOST", "ANGGOTA"]),
  slot: slotPesananSchema,
  /** Total tagihan yang dibayar akun ini; null bila belum ada tagihan atau dibayar host (K-32). */
  totalRp: rupiahSchema.nullable(),
  /** Tenggat bayar (MENUNGGU_BAYAR). */
  kedaluwarsaPada: isoWaktu.nullable(),
  bergabungPada: isoWaktu,
});
export type RingkasanPesanan = z.infer<typeof ringkasanPesananSchema>;

export const daftarPesananSchema = z.strictObject({
  pesanan: z.array(ringkasanPesananSchema),
  waktuServer: isoWaktu,
});
export type DaftarPesanan = z.infer<typeof daftarPesananSchema>;

export const tagihanPesananSchema = z.strictObject({
  /** id tagihan untuk H-10; null bila akun bukan pembayar (tagihan host). */
  id: z.uuid().nullable(),
  status: z.enum(["DITERBITKAN", "LUNAS", "KEDALUWARSA", "DIBATALKAN", "DIGANTI"]),
  sayaPembayar: z.boolean(),
  totalRp: rupiahSchema.nullable(),
  saldoDipakaiRp: rupiahSchema.nullable(),
  sisaBayarRp: rupiahSchema.nullable(),
  kedaluwarsaPada: isoWaktu,
  lunasPada: isoWaktu.nullable(),
  /** Masih bisa dibayar sekarang (pembayar, DITERBITKAN, sebelum tenggat). */
  bisaDibayar: z.boolean(),
  /** Status pembayaran terbaru milik tagihan ini (pembayar saja). */
  statusPembayaran: z
    .enum(["MENUNGGU", "LUNAS", "KEDALUWARSA", "GAGAL", "NOMINAL_TIDAK_COCOK", "LUNAS_TERLAMBAT"])
    .nullable(),
});
export type TagihanPesanan = z.infer<typeof tagihanPesananSchema>;

export const barangPesananSchema = z.strictObject({
  nama: z.string(),
  qty: z.number().int().positive(),
  /** Diisi saat cut-off; < qty = alokasi parsial. */
  qtyTeralokasi: z.number().int().nonnegative().nullable(),
  dibatalkan: z.boolean(),
});

export const detailPesananSchema = z.strictObject({
  ringkasan: ringkasanPesananSchema,
  caraBayar: z.enum(["SENDIRI", "HOST"]),
  caraKirim: z.enum(["ANTAR_RUMAH", "DROP_POINT"]).nullable(),
  /** Nama drop point (tempat umum) bila ambil sendiri. Alamat rumah tidak dikirim di sini. */
  namaDropPoint: z.string().nullable(),
  /**
   * T-069 (O-08): cara kirim antar rumah dialihkan ke ambil di drop point saat tagihan terbit otomatis karena
   * ongkir belum bisa dihitung (keterangan pesanan/tagihan; WA-04c).
   */
  kirimDialihkan: z.boolean(),
  /** Kode link grup — hanya selama grup masih mengumpulkan (untuk "Lihat grup"). */
  kodeGrup: z.string().nullable(),
  tagihan: tagihanPesananSchema.nullable(),
  barang: z.array(barangPesananSchema),
  /** Σ kredit Poin NEKAT dari tagihan akun ini (selisih/refund/saldo balik). */
  kreditSaldoRp: rupiahSchema,
  langkah: z.array(langkahPesananSchema),
  waktuServer: isoWaktu,
});
export type DetailPesanan = z.infer<typeof detailPesananSchema>;

/**
 * T-062 (PK-11): kode ambil drop point untuk pemilik paket (GET /api/pesanan/:id/kode-ambil dan
 * GET /api/pesanan-individu/:id/kode-ambil). Kode hanya diisi saat paket SIAP_DIAMBIL di drop point; tidak
 * pernah dikirim lewat WA (N-10). Dibuat saat pertama dibuka.
 */
export const kodeAmbilPesananSchema = z.strictObject({
  /** Status paket (DIKEMAS/DIKIRIM/SIAP_DIAMBIL/DITERIMA/TIDAK_DIAMBIL); null = paket belum dibuat. */
  statusPaket: z
    .enum(["DIKEMAS", "DIKIRIM", "SIAP_DIAMBIL", "DITERIMA", "TIDAK_DIAMBIL"])
    .nullable(),
  /** 6 simbol tanpa karakter ambigu (tampilan `ABC-DEF` disusun web). */
  kode: z
    .string()
    .regex(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/)
    .nullable(),
  namaDropPoint: z.string().nullable(),
  /** Serah dengan kode dikunci sementara (salah berulang di drop point). */
  terkunciSampai: isoWaktu.nullable(),
});
export type KodeAmbilPesanan = z.infer<typeof kodeAmbilPesananSchema>;
