-- T-069 (J-04 batas terbit tagihan, K-39; keputusan sementara §17: N-06, N-07, CK-12, O-08).
--
-- PENOMORAN: dibuat di atas branch T-068 (0030). Bila migrasi lain masuk lebih dulu, berkas ini WAJIB dinomori
-- ulang (nama berkas + idx/tag jurnal); `when` (1798500000000) sudah lebih besar dari 0030.
--
-- 1. CK-12: jejak pencabutan Siap terakhir per keranjang. `siap_dicabut_oleh_akun_id` NULL = sistem.
ALTER TABLE "keranjang" ADD COLUMN "siap_dicabut_pada" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "keranjang" ADD COLUMN "siap_dicabut_oleh_akun_id" uuid;
--> statement-breakpoint
ALTER TABLE "keranjang" ADD CONSTRAINT "keranjang_siap_dicabut_oleh_akun_id_akun_id_fk"
  FOREIGN KEY ("siap_dicabut_oleh_akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- 2. O-08: penanda cara kirim dialihkan ke drop point saat terbit otomatis (keterangan di tagihan).
ALTER TABLE "peserta_grup" ADD COLUMN "kirim_dialihkan_pada" timestamp with time zone;
--> statement-breakpoint
-- 3. N-07(b): tagihan terbit otomatis kedaluwarsa tepat di cut-off (A-04 didahulukan dari K-07): TTL efektif
--    boleh LEBIH PENDEK dari ttl_menit beberapa detik, tidak pernah lebih panjang.
ALTER TABLE "invoice" ADD COLUMN "terbit_otomatis" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice" DROP CONSTRAINT "invoice_kedaluwarsa_ttl";
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_kedaluwarsa_ttl" CHECK (gabungan OR kedaluwarsa_pada = diterbitkan_pada + make_interval(mins => ttl_menit) OR (terbit_otomatis AND kedaluwarsa_pada <= diterbitkan_pada + make_interval(mins => ttl_menit)));
--> statement-breakpoint
-- 4. Sapuan J-04 tiap menit: grup tahap pengumpulan tanpa tagihan per slot.
CREATE INDEX "grup_pengumpulan_slot_idx" ON "grup" USING btree ("slot_kirim_id")
  WHERE status IN ('DIBUKA', 'AKTIF') AND tagihan_diterbitkan_pada IS NULL;
