-- T-069 J-04 terbit otomatis tagihan grup (K-39). Keputusan: keputusan.md §17 + keputusan-terbuka.md CO-01, GR-02,
-- N-06, N-07, O-08, CK-12 (DIPUTUSKAN 24 Des 2026 SEMENTARA sesuai rekomendasi). Tanpa angka bisnis.
-- EXPAND-ONLY: kolom baru nullable / ber-DEFAULT; satu CHECK invoice dilonggarkan HANYA untuk tagihan terbit otomatis.
--   1. CK-12: `keranjang.siap_dicabut_pada/_penyebab/_oleh_akun_id` — kapan & karena apa "Siap" dicabut. Anggota yang
--      Siap-nya dicabut perubahan ORANG LAIN (oleh_akun_id ≠ pemilik keranjang, atau tindakan admin) tidak dikeluarkan
--      otomatis oleh J-04. N menit perlindungan = konfigurasi `grup.menit_perlindungan_siap` (ANGKA PEMILIK, tidak
--      di-seed); kosong → perlindungan berlaku penuh (gagal tertutup).
--   2. CO-01/K-11: `grup.pilihan_gagal_dibuka_pada` (pilihan "lanjut harga satuan / batal" ditawarkan SEBELUM batas
--      terbit) dan `grup.lanjut_satuan` (grup gagal yang dilanjutkan dengan harga satuan untuk anggota yang memilih
--      LANJUT_SATUAN; cut-off/J-01 tidak membatalkannya karena akun lunas < minimum).
--   3. `peserta_grup.alasan_keluar`: alasan pengeluaran oleh J-04 (BELUM_SIAP, K11_TIDAK_LANJUT). Baris lama NULL.
--   4. N-07: `invoice.terbit_otomatis`; tagihan terbit otomatis kedaluwarsa TEPAT di cut-off (A-04 tidak pernah
--      dilonggarkan), jadi `kedaluwarsa_pada` boleh KURANG dari terbit + TTL hanya untuk tagihan itu.
--   5. CWE-367: `grup.persiapan_j04_pada` — penanda tahan lama bahwa persiapan J-04 (pengeluaran/K-11) sudah ditulis
--      di bawah kunci grup. Semua jalur perubahan isi grup memeriksanya di bawah kunci grup yang sama (409
--      MELEWATI_BATAS_CHECKOUT), sehingga permintaan yang `sekarang`-nya diambil sebelum batas lalu menunggu kunci
--      tidak bisa mengubah grup sesudah persiapan.
-- NOMOR: 0036 (dinomori ulang dari 0035 saat ditumpuk di atas T-070 0035_cutoff_per_peserta_t070).
--   `when` 1798900000000 > 0035 T-070 (1798800000000).

ALTER TABLE "keranjang" ADD COLUMN "siap_dicabut_pada" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "keranjang" ADD COLUMN "siap_dicabut_penyebab" text;
--> statement-breakpoint
ALTER TABLE "keranjang" ADD COLUMN "siap_dicabut_oleh_akun_id" uuid REFERENCES "akun"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "keranjang" ADD CONSTRAINT "keranjang_siap_dicabut_valid" CHECK (
  (siap_dicabut_pada IS NULL) = (siap_dicabut_penyebab IS NULL)
  AND (siap_dicabut_oleh_akun_id IS NULL OR siap_dicabut_pada IS NOT NULL)
  AND (siap_dicabut_penyebab IS NULL OR siap_dicabut_penyebab IN
       ('SENDIRI', 'KERANJANG', 'GABUNG', 'KELUAR', 'TUJUAN', 'PINDAH_SLOT', 'ADMIN'))
  AND (siap_pada IS NULL OR siap_dicabut_pada IS NULL)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "keranjang" VALIDATE CONSTRAINT "keranjang_siap_dicabut_valid";
--> statement-breakpoint
ALTER TABLE "grup" ADD COLUMN "pilihan_gagal_dibuka_pada" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "grup" ADD COLUMN "lanjut_satuan" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "grup" ADD CONSTRAINT "grup_lanjut_satuan_butuh_pilihan" CHECK (
  NOT lanjut_satuan OR pilihan_gagal_dibuka_pada IS NOT NULL
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "grup" VALIDATE CONSTRAINT "grup_lanjut_satuan_butuh_pilihan";
--> statement-breakpoint
ALTER TABLE "grup" ADD COLUMN "persiapan_j04_pada" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "peserta_grup" ADD COLUMN "alasan_keluar" text;
--> statement-breakpoint
ALTER TABLE "peserta_grup" ADD CONSTRAINT "peserta_alasan_keluar_valid" CHECK (
  alasan_keluar IS NULL
  OR (alasan_keluar IN ('BELUM_SIAP', 'K11_TIDAK_LANJUT') AND status IN ('DIKELUARKAN', 'BATAL'))
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "peserta_grup" VALIDATE CONSTRAINT "peserta_alasan_keluar_valid";
--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "terbit_otomatis" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice" DROP CONSTRAINT "invoice_kedaluwarsa_ttl";
--> statement-breakpoint
-- Tagihan biasa tetap: kedaluwarsa = terbit + TTL (K-07). Gabungan: ikut tagihan tertua (K-37). Terbit otomatis
-- (N-07): kedaluwarsa = cut_off ≤ terbit + TTL (proses berjalan beberapa detik setelah batas memendekkan TTL).
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_kedaluwarsa_ttl" CHECK (
  gabungan
  OR kedaluwarsa_pada = diterbitkan_pada + make_interval(mins => ttl_menit)
  OR (terbit_otomatis AND kedaluwarsa_pada <= diterbitkan_pada + make_interval(mins => ttl_menit))
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "invoice" VALIDATE CONSTRAINT "invoice_kedaluwarsa_ttl";
