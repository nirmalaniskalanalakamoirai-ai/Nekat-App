// Dokumen legal (T-017): jenis, slug URL, dan teks persetujuan yang tampil di aplikasi.
// Dipakai API (rute `/api/legal/:jenis`) dan web (H-08, `/legal/syarat`, `/legal/privasi`).

/**
 * Jenis dokumen yang wajib disetujui SEMUA pembeli (gerbang F-23). Subset `JENIS_DOKUMEN_LEGAL` di skema DB
 * (packages/db/src/skema/akun.ts): `SK_MITRA` (T-082a1) hanya untuk pemohon Mitra dan tidak masuk daftar ini.
 */
export const JENIS_LEGAL = ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"] as const;
export type JenisLegal = (typeof JENIS_LEGAL)[number];

/** Slug URL publik → jenis dokumen. */
export const SLUG_LEGAL = {
  syarat: "SYARAT_KETENTUAN",
  privasi: "KEBIJAKAN_PRIVASI",
} as const satisfies Record<string, JenisLegal>;
export type SlugLegal = keyof typeof SLUG_LEGAL;

export function slugDariJenisLegal(jenis: JenisLegal): SlugLegal {
  return jenis === "SYARAT_KETENTUAN" ? "syarat" : "privasi";
}

export const JUDUL_LEGAL: Record<JenisLegal, string> = {
  SYARAT_KETENTUAN: "Syarat & Ketentuan",
  KEBIJAKAN_PRIVASI: "Kebijakan Privasi",
};

/**
 * Kotak wajib H-08: teks PERSIS dari bagian akhir `docs/legal/kebijakan-privasi.md` (tanpa "☐ ").
 * Dijaga tes `legal.test.ts`: bila dokumen berubah, konstanta ini wajib ikut diubah.
 */
export const TEKS_PERSETUJUAN_WAJIB =
  "Saya telah membaca dan menyetujui Syarat & Ketentuan dan Kebijakan Privasi NEKAT, termasuk penggunaan nomor HP dan lokasi saya untuk pesanan dan group order.";

/** Kanal persetujuan (CHECK `persetujuan_kanal`). APP baru dipakai Fase 5. */
export const KANAL_PERSETUJUAN = ["PWA", "APP"] as const;
export type KanalPersetujuan = (typeof KANAL_PERSETUJUAN)[number];
