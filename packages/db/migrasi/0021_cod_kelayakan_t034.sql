-- T-034 COD: kelayakan per akun, cabut manual, nilai KPI (docs/flow/pembayaran.md §4.3, §10, §12.4;
-- keputusan.md §2, §14 "2", K-31, P-18, K-59). EXPAND-ONLY: hanya menambah kolom/tabel/trigger/baris.
--   1. `status_cod.versi` (kunci optimistik panel admin) + `log_terakhir_id` (log terakhir yang "dipakai") +
--      trigger jaga: baris baru hanya netral (nonaktif, 0, tanpa jejak cabut); identitas tetap; hitungan hanya
--      +1 / tetap / reset 0; jejak cabut manual tidak bisa dihapus/ditulis ulang tanpa cabut baru; setiap
--      perubahan aktif/hitungan/jejak cabut WAJIB memakai SATU baris log_status_cod yang belum dipakai, dari
--      transaksi yang sama, dengan nilai sebelum = OLD dan sesudah = NEW (dicek SEGERA di BEFORE UPDATE; repo
--      selalu menulis log lebih dulu). Satu log tidak bisa menutupi beberapa langkah (0→1→2→3).
--   2. `log_status_cod`: riwayat perubahan status COD yang TIDAK bisa diubah/dihapus (append-only + TRUNCATE
--      ditolak). `id`, `txid`, `dibuat_pada` selalu diisi trigger (tidak bisa dipalsukan klien). Evaluasi
--      mingguan (job T-042, belum dibangun) idempoten per (akun, minggu) lewat UK parsial.
--   3. `ambang_kpi_cod`: kolom `sumber` (ADMIN / BAWAAN_KEPUTUSAN) + `alasan`; versi append-only (UPDATE/DELETE/
--      TRUNCATE ditolak). Satu versi bawaan = nilai usulan keputusan §2 yang sudah final (§14 "2"): minimal 2
--      pesanan selesai/minggu, sukses ≥ 95%, 0 penolakan, 0 batal setelah dikirim. Tanpa admin pembuat
--      (`dibuat_oleh` boleh NULL hanya untuk versi bawaan).
--   4. `konfigurasi` `cod.batas_per_pesanan_rp` = 500000 (keputusan §2; P-18 dibanding total sebelum saldo) +
--      pagar DB: NULL (gagal tertutup → COD tidak tersedia) atau bilangan bulat 1..500000 (tidak bisa dinaikkan
--      tanpa migrasi & keputusan baru, pembayaran.md §10.2.3).
--   5. Izin per tindakan: `cod.lihat`, `cod.cabut`, `cod.ambang_ubah` (owner & admin; DB baru: seed).
-- Ambang four-eyes konfirmasi tunai (K-60) TIDAK diisi (kosong = gagal tertutup; konfirmasi tunai belum ada
-- karena pesanan individu belum ada, K-57/T-5).
-- `when` 0021 = 1797100000000 (> 0020). Tanpa snapshot meta (sama dengan 0012–0020).
ALTER TABLE "status_cod" ADD COLUMN "versi" bigint DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "status_cod" ADD CONSTRAINT "status_cod_versi_positif" CHECK (versi >= 1);
--> statement-breakpoint
ALTER TABLE "status_cod" ADD COLUMN "log_terakhir_id" bigint;
--> statement-breakpoint
CREATE TABLE "log_status_cod" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "akun_id" uuid NOT NULL,
  "jenis" text NOT NULL,
  "aktif_sebelum" boolean NOT NULL,
  "aktif_sesudah" boolean NOT NULL,
  "minggu_sebelum" smallint NOT NULL,
  "minggu_sesudah" smallint NOT NULL,
  "minggu_mulai" date,
  "ambang_id" uuid,
  "admin_id" uuid,
  "alasan" text,
  "txid" bigint DEFAULT txid_current() NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "log_status_cod_jenis" CHECK (jenis IN ('EVALUASI_MINGGUAN', 'CABUT_MANUAL')),
  CONSTRAINT "log_status_cod_minggu_nonneg" CHECK (minggu_sebelum >= 0 AND minggu_sesudah >= 0),
  CONSTRAINT "log_status_cod_aktif_tiga_minggu" CHECK (NOT aktif_sesudah OR minggu_sesudah >= 3),
  -- Evaluasi mingguan: lolos +1 atau gagal → 0 (keputusan §2); pemicu & ambang tercatat; tanpa admin.
  CONSTRAINT "log_status_cod_evaluasi" CHECK (jenis <> 'EVALUASI_MINGGUAN' OR (
    minggu_mulai IS NOT NULL AND ambang_id IS NOT NULL AND admin_id IS NULL
    AND minggu_sesudah IN (0, minggu_sebelum + 1)
    AND (minggu_sesudah > 0 OR NOT aktif_sesudah))),
  -- Cabut manual: admin + alasan wajib (§10.5), selalu nonaktif.
  CONSTRAINT "log_status_cod_cabut" CHECK (jenis <> 'CABUT_MANUAL' OR (
    admin_id IS NOT NULL AND alasan IS NOT NULL AND char_length(btrim(alasan)) BETWEEN 3 AND 500
    AND NOT aktif_sesudah AND minggu_mulai IS NULL AND ambang_id IS NULL))
);
--> statement-breakpoint
ALTER TABLE "log_status_cod" ADD CONSTRAINT "log_status_cod_akun_id_akun_id_fk"
  FOREIGN KEY ("akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "log_status_cod" ADD CONSTRAINT "log_status_cod_admin_id_admin_id_fk"
  FOREIGN KEY ("admin_id") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "log_status_cod" ADD CONSTRAINT "log_status_cod_ambang_id_ambang_kpi_cod_id_fk"
  FOREIGN KEY ("ambang_id") REFERENCES "public"."ambang_kpi_cod"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "log_status_cod_akun_idx" ON "log_status_cod" ("akun_id", "id" DESC);
--> statement-breakpoint
CREATE INDEX "log_status_cod_txid_idx" ON "log_status_cod" ("akun_id", "txid");
--> statement-breakpoint
-- T-042: satu evaluasi per (akun, minggu) — rerun minggu yang sama = konflik, bukan perubahan ganda (TC-COD-04).
CREATE UNIQUE INDEX "log_status_cod_evaluasi_uk" ON "log_status_cod" ("akun_id", "minggu_mulai")
  WHERE jenis = 'EVALUASI_MINGGUAN';
--> statement-breakpoint
CREATE TRIGGER "log_status_cod_append_only" BEFORE UPDATE OR DELETE ON "log_status_cod"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "log_status_cod_tolak_truncate" BEFORE TRUNCATE ON "log_status_cod"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
-- id/txid/dibuat_pada log selalu dari server: log tidak bisa "ditanam" untuk transaksi lain atau diberi id besar.
CREATE OR REPLACE FUNCTION log_status_cod_isi_server() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  NEW.id := nextval(pg_get_serial_sequence('log_status_cod', 'id'));
  NEW.txid := txid_current();
  NEW.dibuat_pada := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "log_status_cod_isi_server" BEFORE INSERT ON "log_status_cod"
  FOR EACH ROW EXECUTE FUNCTION log_status_cod_isi_server();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION status_cod_jaga() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  cabut_baru boolean;
  log_id bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.aktif OR NEW.minggu_lolos_berturut <> 0 OR NEW.dicabut_manual_pada IS NOT NULL
       OR NEW.dicabut_oleh IS NOT NULL OR NEW.alasan_cabut IS NOT NULL THEN
      RAISE EXCEPTION 'status_cod: baris baru hanya boleh netral (nonaktif, 0 minggu, tanpa jejak cabut)'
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
  NEW.versi := OLD.versi + 1;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "status_cod_jaga" BEFORE INSERT OR UPDATE ON "status_cod"
  FOR EACH ROW EXECUTE FUNCTION status_cod_jaga();
--> statement-breakpoint
CREATE TRIGGER "status_cod_tanpa_hapus" BEFORE DELETE ON "status_cod"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "status_cod_tolak_truncate" BEFORE TRUNCATE ON "status_cod"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
ALTER TABLE "ambang_kpi_cod" ADD COLUMN "sumber" text DEFAULT 'ADMIN' NOT NULL;
--> statement-breakpoint
ALTER TABLE "ambang_kpi_cod" ADD COLUMN "alasan" text;
--> statement-breakpoint
ALTER TABLE "ambang_kpi_cod" ALTER COLUMN "dibuat_oleh" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "ambang_kpi_cod" ADD CONSTRAINT "ambang_cod_sumber"
  CHECK (sumber IN ('ADMIN', 'BAWAAN_KEPUTUSAN'));
--> statement-breakpoint
ALTER TABLE "ambang_kpi_cod" ADD CONSTRAINT "ambang_cod_sumber_pembuat"
  CHECK ((sumber = 'ADMIN') = (dibuat_oleh IS NOT NULL));
--> statement-breakpoint
-- Versi baru wajib lengkap (nilai kosong = evaluasi tidak bisa jalan) dan ber-alasan bila dari admin.
-- NOT VALID: baris lama (bila ada) tidak diperiksa ulang; baris baru tetap wajib lolos.
ALTER TABLE "ambang_kpi_cod" ADD CONSTRAINT "ambang_cod_lengkap"
  CHECK (min_pesanan_selesai IS NOT NULL AND min_sukses_persen IS NOT NULL
         AND maks_penolakan IS NOT NULL AND maks_batal_setelah_kirim IS NOT NULL) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ambang_kpi_cod" ADD CONSTRAINT "ambang_cod_alasan_admin"
  CHECK (sumber <> 'ADMIN' OR (alasan IS NOT NULL AND char_length(btrim(alasan)) BETWEEN 3 AND 500)) NOT VALID;
--> statement-breakpoint
CREATE INDEX "ambang_kpi_cod_berlaku_idx" ON "ambang_kpi_cod" ("berlaku_mulai" DESC, "id" DESC);
--> statement-breakpoint
CREATE TRIGGER "ambang_kpi_cod_append_only" BEFORE UPDATE OR DELETE ON "ambang_kpi_cod"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "ambang_kpi_cod_tolak_truncate" BEFORE TRUNCATE ON "ambang_kpi_cod"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
-- Nilai KPI final = usulan keputusan §2 (keputusan §14 "2", diputuskan 18 Nov 2026).
INSERT INTO "ambang_kpi_cod" ("min_pesanan_selesai", "min_sukses_persen", "maks_penolakan",
  "maks_batal_setelah_kirim", "berlaku_mulai", "dibuat_oleh", "sumber", "alasan")
SELECT 2, 95.00, 0, 0, TIMESTAMPTZ '2026-11-18 00:00:00+07', NULL, 'BAWAAN_KEPUTUSAN',
       'Nilai usulan keputusan §2, final per keputusan §14 "2"'
 WHERE NOT EXISTS (SELECT 1 FROM "ambang_kpi_cod" WHERE "sumber" = 'BAWAAN_KEPUTUSAN');
--> statement-breakpoint
-- Batas COD per pesanan (keputusan §2). Pagar: NULL (gagal tertutup) atau 1..500000; menaikkan butuh migrasi.
CREATE OR REPLACE FUNCTION konfigurasi_jaga_batas_cod() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.kunci = 'cod.batas_per_pesanan_rp' AND NEW.nilai IS NOT NULL
     AND jsonb_typeof(NEW.nilai) <> 'null'
     AND (jsonb_typeof(NEW.nilai) <> 'number'
          OR (NEW.nilai #>> '{}') !~ '^[0-9]+$'
          OR (NEW.nilai #>> '{}')::numeric < 1
          OR (NEW.nilai #>> '{}')::numeric > 500000) THEN
    RAISE EXCEPTION 'cod.batas_per_pesanan_rp harus bilangan bulat 1..500000 (keputusan §2)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "konfigurasi_jaga_batas_cod" BEFORE INSERT OR UPDATE ON "konfigurasi"
  FOR EACH ROW EXECUTE FUNCTION konfigurasi_jaga_batas_cod();
--> statement-breakpoint
INSERT INTO "konfigurasi" ("kunci", "nilai") VALUES ('cod.batas_per_pesanan_rp', '500000'::jsonb)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('cod.lihat', 'Lihat status COD akun, riwayat, dan nilai KPI COD'),
  ('cod.cabut', 'Cabut COD akun secara manual (alasan wajib, TOTP, tercatat)'),
  ('cod.ambang_ubah', 'Ubah nilai KPI COD (versi baru, alasan wajib, TOTP, tercatat)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
   CROSS JOIN (VALUES ('cod.lihat'), ('cod.cabut'), ('cod.ambang_ubah')) AS i(kode)
   WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
