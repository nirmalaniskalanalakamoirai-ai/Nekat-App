-- T-072 admin, COD, pengerasan login (keputusan.md §17; keputusan-terbuka.md AG-01, AG-06, K-53, K-54, W-06, AL-04
-- DIPUTUSKAN 24 Des 2026 SEMENTARA, dapat diubah Randy/Joseph). Tanpa angka bisnis.
-- EXPAND-ONLY: kolom/tabel/izin/peran baru + CHECK diperluas + fungsi trigger `status_cod_jaga` diganti (perilaku
-- lama dipertahankan, aturan blokir ditambahkan). Tidak ada kolom/tabel yang dihapus.
--   1. AG-01: peran `operasional_senior` & `cs`. `grup.batalkan` & `slot.batalkan` HANYA owner + operasional_senior
--      (hak peran `admin` dicabut). operasional_senior = izin admin + dua izin itu. cs = baca saja (grup, pesanan,
--      COD, pengiriman) + `pii.lihat` (kontak penuh per peserta/paket lewat tombol tercatat AG-06); TANPA
--      `pesanan.ekspor` dan TANPA `pengiriman.unduh_kontak`. Izin baru `pengiriman.unduh_kontak`: unduh/cetak daftar
--      antar BERKONTAK (massal, + pii.lihat + TOTP) untuk owner, admin, operasional_senior.
--      DB baru: peran dibuat di sini, pemetaan peran `admin` oleh seed (`seed.ts`, sumber kebenaran pemetaan).
--   2. K-53: `status_cod.blokir_cod` (+ jejak siapa/kapan/alasan). Blokir → COD tidak pernah aktif (CHECK) dan
--      hitungan minggu tidak naik (trigger) sampai blokir dilepas. Perubahan blokir wajib log_status_cod BLOKIR /
--      BUKA_BLOKIR dari transaksi yang sama (trigger, pola 0021). Izin baru `cod.blokir`.
--   3. K-54: pembatalan manual pesanan COD oleh admin → `pesanan_individu.alasan_batal = 'ADMIN_COD'`. Izin baru
--      `cod.batal_pesanan`. Aturan SEMENTARA (kode): hanya sebelum barang berangkat (paket belum ada / DIKEMAS);
--      sesudah dikirim / ditolak lewat catat antar agar KPI COD tetap menghitungnya.
--   4. W-06: penghitung gagal OTP per (nomor, IP, hari WIB) `otp_gagal_ip_harian` + waktu gagal terakhir (jeda
--      bertahap dihitung di API). Penghitung per nomor `otp_gagal_harian.gagal` tetap dicatat (pemantauan) tetapi
--      tidak lagi memblokir nomor (penyerang yang tahu nomor korban tidak bisa mengunci korban).
--   5. AL-04: `alamat.dianonimkan_pada` — job harian menghapus alamat terhapus yang tidak dirujuk, atau
--      mengosongkan kolom PII alamat terhapus yang masih dirujuk FK (pesanan menyimpan salinan F-25 sendiri).
-- NOMOR: 0033 (setelah 0032 T-068 siklus grup di main). `when` 1798600000000 > 0032 (1798400000000).

-- 1. AG-01 peran & izin ---------------------------------------------------------------------------------------
INSERT INTO "peran" ("kode", "nama") VALUES
  ('operasional_senior', 'Operasional senior'),
  ('cs', 'Customer service')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('cod.blokir', 'Blokir / lepas blokir COD akun (K-53: alasan wajib, TOTP, tercatat)'),
  ('cod.batal_pesanan', 'Batalkan pesanan COD secara manual (K-54: alasan wajib, TOTP, tercatat)'),
  ('pengiriman.unduh_kontak',
   'Unduh/cetak daftar antar berisi nama, HP & alamat penerima (+ pii.lihat, TOTP, tercatat)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
DELETE FROM "peran_izin"
 WHERE "izin_kode" IN ('grup.batalkan', 'slot.batalkan')
   AND "peran_kode" NOT IN ('owner', 'operasional_senior');
--> statement-breakpoint
-- operasional_senior mewarisi izin admin yang ada SEKARANG (setelah pencabutan di atas) + dua izin pembatalan.
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT 'operasional_senior', pi.izin_kode FROM "peran_izin" pi WHERE pi.peran_kode = 'admin'
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
    CROSS JOIN (VALUES ('grup.batalkan'), ('slot.batalkan')) AS i(kode)
   WHERE p.kode IN ('owner', 'operasional_senior')
     AND EXISTS (SELECT 1 FROM "izin" z WHERE z.kode = i.kode)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
    CROSS JOIN (VALUES ('cod.blokir'), ('cod.batal_pesanan'), ('pengiriman.unduh_kontak')) AS i(kode)
   WHERE p.kode IN ('owner', 'admin', 'operasional_senior')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT 'cs', i.kode
    FROM (VALUES ('grup.lihat'), ('pesanan.lihat'), ('cod.lihat'), ('pengiriman.lihat'), ('pii.lihat')) AS i(kode)
   WHERE EXISTS (SELECT 1 FROM "izin" z WHERE z.kode = i.kode)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 2. K-53 blokir COD --------------------------------------------------------------------------------------------
ALTER TABLE "status_cod" ADD COLUMN "blokir_cod" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "status_cod" ADD COLUMN "blokir_diubah_pada" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "status_cod" ADD COLUMN "blokir_oleh" uuid REFERENCES "admin"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "status_cod" ADD COLUMN "alasan_blokir" text;
--> statement-breakpoint
-- Blokir → COD tidak pernah aktif (lapis DB untuk "job KPI tidak pernah mengaktifkan COD selama diblokir").
ALTER TABLE "status_cod" ADD CONSTRAINT "status_cod_blokir_nonaktif" CHECK (NOT (blokir_cod AND aktif));
--> statement-breakpoint
-- Jejak blokir terakhir lengkap (diisi saat blokir maupun lepas blokir), atau belum pernah diblokir sama sekali.
ALTER TABLE "status_cod" ADD CONSTRAINT "status_cod_blokir_lengkap" CHECK (
  (NOT blokir_cod AND blokir_diubah_pada IS NULL AND blokir_oleh IS NULL AND alasan_blokir IS NULL)
  OR (blokir_diubah_pada IS NOT NULL AND blokir_oleh IS NOT NULL AND alasan_blokir IS NOT NULL
      AND char_length(btrim(alasan_blokir)) BETWEEN 3 AND 500));
--> statement-breakpoint
ALTER TABLE "log_status_cod" DROP CONSTRAINT "log_status_cod_jenis";
--> statement-breakpoint
ALTER TABLE "log_status_cod" ADD CONSTRAINT "log_status_cod_jenis" CHECK (
  jenis IN ('EVALUASI_MINGGUAN', 'CABUT_MANUAL', 'BLOKIR', 'BUKA_BLOKIR'));
--> statement-breakpoint
-- BLOKIR/BUKA_BLOKIR tidak mengubah aktif/minggu sendiri (pencabutan saat memblokir dicatat CABUT_MANUAL terpisah).
ALTER TABLE "log_status_cod" ADD CONSTRAINT "log_status_cod_blokir_admin" CHECK (
  jenis NOT IN ('BLOKIR', 'BUKA_BLOKIR')
  OR (admin_id IS NOT NULL AND alasan IS NOT NULL AND char_length(btrim(alasan)) BETWEEN 3 AND 500
      AND aktif_sebelum = aktif_sesudah AND minggu_sebelum = minggu_sesudah));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION status_cod_jaga() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  cabut_baru boolean;
  blokir_berubah boolean;
  log_id bigint;
  log_blokir_id bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.aktif OR NEW.minggu_lolos_berturut <> 0 OR NEW.dicabut_manual_pada IS NOT NULL
       OR NEW.dicabut_oleh IS NOT NULL OR NEW.alasan_cabut IS NOT NULL
       OR NEW.blokir_cod OR NEW.blokir_diubah_pada IS NOT NULL OR NEW.blokir_oleh IS NOT NULL
       OR NEW.alasan_blokir IS NOT NULL THEN
      RAISE EXCEPTION 'status_cod: baris baru hanya boleh netral (nonaktif, 0 minggu, tanpa jejak cabut/blokir)'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.versi := 1;
    NEW.log_terakhir_id := NULL;
    RETURN NEW;
  END IF;
  IF NEW.akun_id IS DISTINCT FROM OLD.akun_id OR NEW.dibuat_pada IS DISTINCT FROM OLD.dibuat_pada THEN
    RAISE EXCEPTION 'status_cod: akun_id/dibuat_pada tidak boleh diubah' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.minggu_lolos_berturut <> OLD.minggu_lolos_berturut
     AND NEW.minggu_lolos_berturut <> 0
     AND NEW.minggu_lolos_berturut <> OLD.minggu_lolos_berturut + 1 THEN
    RAISE EXCEPTION 'status_cod: hitungan minggu hanya boleh +1 atau kembali 0'
      USING ERRCODE = 'check_violation';
  END IF;
  -- K-53: selama diblokir hitungan tidak naik (COD tidak bisa lolos lagi sampai blokir dilepas).
  IF NEW.blokir_cod AND NEW.minggu_lolos_berturut > OLD.minggu_lolos_berturut THEN
    RAISE EXCEPTION 'status_cod: akun diblokir COD, hitungan minggu tidak boleh naik (K-53)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.dicabut_manual_pada IS NOT NULL AND NEW.dicabut_manual_pada IS NULL THEN
    RAISE EXCEPTION 'status_cod: jejak cabut manual tidak boleh dihapus' USING ERRCODE = 'check_violation';
  END IF;
  cabut_baru := NEW.dicabut_manual_pada IS DISTINCT FROM OLD.dicabut_manual_pada;
  IF NOT cabut_baru AND (NEW.dicabut_oleh IS DISTINCT FROM OLD.dicabut_oleh
                         OR NEW.alasan_cabut IS DISTINCT FROM OLD.alasan_cabut) THEN
    RAISE EXCEPTION 'status_cod: jejak cabut manual hanya berubah lewat pencabutan baru'
      USING ERRCODE = 'check_violation';
  END IF;
  IF cabut_baru AND NEW.aktif THEN
    RAISE EXCEPTION 'status_cod: cabut manual wajib menonaktifkan COD' USING ERRCODE = 'check_violation';
  END IF;
  blokir_berubah := NEW.blokir_cod IS DISTINCT FROM OLD.blokir_cod
                    OR NEW.blokir_diubah_pada IS DISTINCT FROM OLD.blokir_diubah_pada
                    OR NEW.blokir_oleh IS DISTINCT FROM OLD.blokir_oleh
                    OR NEW.alasan_blokir IS DISTINCT FROM OLD.alasan_blokir;
  IF blokir_berubah AND (NEW.blokir_cod = OLD.blokir_cod
                         OR NEW.blokir_diubah_pada IS NOT DISTINCT FROM OLD.blokir_diubah_pada) THEN
    RAISE EXCEPTION 'status_cod: jejak blokir hanya berubah lewat blokir / lepas blokir baru'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.log_terakhir_id := OLD.log_terakhir_id;
  IF cabut_baru OR NEW.aktif <> OLD.aktif OR NEW.minggu_lolos_berturut <> OLD.minggu_lolos_berturut THEN
    -- Satu log per perubahan: belum dipakai (id > log terakhir), transaksi ini, OLD → NEW persis, jenis sesuai.
    SELECT l.id INTO log_id FROM log_status_cod l
     WHERE l.akun_id = NEW.akun_id AND l.txid = txid_current()
       AND l.id > COALESCE(OLD.log_terakhir_id, 0)
       AND l.aktif_sebelum = OLD.aktif AND l.aktif_sesudah = NEW.aktif
       AND l.minggu_sebelum = OLD.minggu_lolos_berturut AND l.minggu_sesudah = NEW.minggu_lolos_berturut
       AND ((cabut_baru AND l.jenis = 'CABUT_MANUAL' AND l.admin_id = NEW.dicabut_oleh
             AND l.alasan = NEW.alasan_cabut)
            OR (NOT cabut_baru AND l.jenis = 'EVALUASI_MINGGUAN'))
     ORDER BY l.id LIMIT 1;
    IF log_id IS NULL THEN
      RAISE EXCEPTION 'status_cod_wajib_log: perubahan status COD akun % tanpa log_status_cod yang cocok',
        NEW.akun_id USING ERRCODE = 'check_violation';
    END IF;
    NEW.log_terakhir_id := log_id;
  END IF;
  IF blokir_berubah THEN
    -- K-53: satu log BLOKIR / BUKA_BLOKIR belum terpakai dari transaksi ini, admin & alasan sama dengan jejak baru.
    SELECT l.id INTO log_blokir_id FROM log_status_cod l
     WHERE l.akun_id = NEW.akun_id AND l.txid = txid_current()
       AND l.id > COALESCE(OLD.log_terakhir_id, 0)
       AND l.jenis = CASE WHEN NEW.blokir_cod THEN 'BLOKIR' ELSE 'BUKA_BLOKIR' END
       AND l.admin_id = NEW.blokir_oleh AND l.alasan = NEW.alasan_blokir
     ORDER BY l.id LIMIT 1;
    IF log_blokir_id IS NULL THEN
      RAISE EXCEPTION 'status_cod_wajib_log: perubahan blokir COD akun % tanpa log_status_cod yang cocok',
        NEW.akun_id USING ERRCODE = 'check_violation';
    END IF;
    NEW.log_terakhir_id := GREATEST(COALESCE(NEW.log_terakhir_id, 0), log_blokir_id);
  END IF;
  NEW.versi := OLD.versi + 1;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- 3. K-54 pembatalan manual pesanan COD ------------------------------------------------------------------------
ALTER TABLE "pesanan_individu" DROP CONSTRAINT "pesanan_individu_batal";
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_batal" CHECK (
  (dibatalkan_pada IS NULL AND alasan_batal IS NULL)
  OR (dibatalkan_pada IS NOT NULL AND alasan_batal IN ('SLOT_BATAL', 'ADMIN_COD')));
--> statement-breakpoint

-- 4. W-06 gagal OTP per (nomor, IP, hari WIB) ------------------------------------------------------------------
CREATE TABLE "otp_gagal_ip_harian" (
  "hp_hmac" bytea NOT NULL,
  "ip_hmac" bytea NOT NULL,
  "tanggal" date NOT NULL,
  "gagal" integer DEFAULT 0 NOT NULL,
  "gagal_terakhir_pada" timestamp with time zone,
  CONSTRAINT "otp_gagal_ip_harian_pk" PRIMARY KEY ("hp_hmac", "ip_hmac", "tanggal"),
  CONSTRAINT "otp_gagal_ip_nonneg" CHECK (gagal >= 0)
);
--> statement-breakpoint
CREATE INDEX "otp_gagal_ip_harian_tanggal_idx" ON "otp_gagal_ip_harian" ("tanggal");
--> statement-breakpoint

-- 5. AL-04 pembersihan alamat terhapus --------------------------------------------------------------------------
ALTER TABLE "alamat" ADD COLUMN "dianonimkan_pada" timestamp with time zone;
--> statement-breakpoint
-- Alamat yang dikosongkan wajib sudah dihapus (soft delete) dan kolom PII-nya kosong.
ALTER TABLE "alamat" ADD CONSTRAINT "alamat_anonim_kosong" CHECK (
  dianonimkan_pada IS NULL
  OR (dihapus_pada IS NOT NULL AND alamat_teks IS NULL AND patokan IS NULL AND catatan_kurir IS NULL
      AND lat IS NULL AND lng IS NULL));
--> statement-breakpoint
CREATE INDEX "alamat_dihapus_idx" ON "alamat" ("dihapus_pada")
  WHERE dihapus_pada IS NOT NULL AND dianonimkan_pada IS NULL;
