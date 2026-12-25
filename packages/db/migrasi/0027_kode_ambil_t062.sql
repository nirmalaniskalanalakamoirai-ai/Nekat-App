-- T-062 (PK-11) kode ambil drop point, EXPAND-ONLY: tabel baru, izin baru, satu jenis tinjauan baru (CHECK
-- dilonggarkan). Tidak ada kolom/tabel yang dihapus, tidak ada data lama yang diubah.
--   1. `kode_ambil_paket`: satu kode acak per paket yang diambil di drop point (paket DROP_POINT, atau antar
--      gagal → drop point O-11). Dibuat API saat pemilik paket membuka halaman pesanan (H-11) dan paket sudah
--      SIAP_DIAMBIL (trigger INSERT memeriksa). Disimpan DUA bentuk, keduanya dari KODE_AMBIL_KUNCI (env):
--        - `kode_sandi`  = AES-256-GCM iv(12)‖tag(16)‖ciphertext, AAD terikat paket_id → bisa ditampilkan ulang
--          ke pembeli (N-10: kode hanya di aplikasi), tidak bisa dipindah ke paket lain.
--        - `kode_hmac`   = HMAC-SHA256 terikat paket_id → pencocokan constant-time di panel tanpa dekripsi.
--      Bocornya DB saja tidak membuka kode (butuh kunci env). Kode TIDAK pernah ditulis ke log.
--      Percobaan salah dihitung per paket; batas → `terkunci_sampai` + antrean tinjauan KODE_AMBIL_TERKUNCI.
--      Isi sandi/hmac/paket/waktu dibuat tidak bisa diubah; `dipakai_pada` sekali isi (anti pakai ulang);
--      tanpa DELETE/TRUNCATE.
--   2. Izin `pengiriman.serah_kode` (owner, admin): serah di drop point dengan kode ambil. Serah TANPA kode tetap
--      `pengiriman.ubah_status` + TOTP ulang (aplikasi; lapis repo).
--   3. `antrean_tinjauan.jenis` + 'KODE_AMBIL_TERKUNCI' (CHECK lama diganti CHECK lebih longgar, NOT VALID +
--      VALIDATE).
-- Fungsi baru: `SET search_path = pg_catalog, public, pg_temp` (CWE-426, T-056).
--
-- URUTAN: branch paralel memakai 0026/0027. Berkas ini bernomor 0026 di branch-nya sendiri (jurnal wajib idx
-- berurutan) dengan `when` = 1797800000000 (di atas 0026/0027 paralel = 1797600000000/1797700000000), sehingga
-- saat merge cukup diganti nama/tag/idx menjadi 0028 tanpa mengubah isi atau `when`.

-- 1. kode_ambil_paket -------------------------------------------------------------------------------------
CREATE TABLE "kode_ambil_paket" (
  "paket_id" uuid PRIMARY KEY NOT NULL REFERENCES "paket"("id") ON DELETE RESTRICT,
  "kode_sandi" bytea NOT NULL,
  "kode_hmac" bytea NOT NULL,
  -- Versi KODE_AMBIL_KUNCI saat dibuat (rotasi kunci menyusul; kode lama tetap bisa dibaca selama versinya ada).
  "versi_kunci" smallint DEFAULT 1 NOT NULL,
  "percobaan_gagal" smallint DEFAULT 0 NOT NULL,
  "gagal_total" integer DEFAULT 0 NOT NULL,
  "terkunci_sampai" timestamp with time zone,
  "dipakai_pada" timestamp with time zone,
  "dipakai_admin_id" uuid REFERENCES "admin"("id") ON DELETE RESTRICT,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "kode_ambil_hmac_panjang" CHECK (octet_length(kode_hmac) = 32),
  -- iv 12 + tag 16 + kode 6 byte (ASCII).
  CONSTRAINT "kode_ambil_sandi_panjang" CHECK (octet_length(kode_sandi) BETWEEN 29 AND 64),
  CONSTRAINT "kode_ambil_versi" CHECK (versi_kunci > 0),
  CONSTRAINT "kode_ambil_hitungan" CHECK (percobaan_gagal >= 0 AND gagal_total >= percobaan_gagal),
  CONSTRAINT "kode_ambil_dipakai_lengkap" CHECK ((dipakai_pada IS NULL) = (dipakai_admin_id IS NULL))
);
--> statement-breakpoint
CREATE TRIGGER "kode_ambil_paket_diubah_pada" BEFORE UPDATE ON "kode_ambil_paket"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint
CREATE TRIGGER "kode_ambil_paket_tanpa_hapus" BEFORE DELETE ON "kode_ambil_paket"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "kode_ambil_paket_tolak_truncate" BEFORE TRUNCATE ON "kode_ambil_paket"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint
-- INSERT hanya untuk paket yang sedang menunggu diambil di drop point.
CREATE OR REPLACE FUNCTION cek_kode_ambil_baru() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE p record;
BEGIN
  SELECT status, drop_point_id INTO p FROM public.paket WHERE id = NEW.paket_id;
  IF NOT FOUND OR p.status <> 'SIAP_DIAMBIL' OR p.drop_point_id IS NULL THEN
    RAISE EXCEPTION 'kode_ambil: paket % tidak sedang menunggu diambil di drop point', NEW.paket_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.dipakai_pada IS NOT NULL OR NEW.percobaan_gagal <> 0 OR NEW.gagal_total <> 0
     OR NEW.terkunci_sampai IS NOT NULL THEN
    RAISE EXCEPTION 'kode_ambil: kode baru wajib bersih (belum dipakai, tanpa percobaan)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "kode_ambil_paket_baru" BEFORE INSERT ON "kode_ambil_paket"
  FOR EACH ROW EXECUTE FUNCTION cek_kode_ambil_baru();
--> statement-breakpoint
-- Isi kode tetap; dipakai sekali (tidak bisa dikosongkan/ditimpa); kode terpakai tidak menerima percobaan lagi.
CREATE OR REPLACE FUNCTION cek_kode_ambil_tetap() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.paket_id IS DISTINCT FROM OLD.paket_id OR NEW.kode_sandi IS DISTINCT FROM OLD.kode_sandi
     OR NEW.kode_hmac IS DISTINCT FROM OLD.kode_hmac OR NEW.versi_kunci IS DISTINCT FROM OLD.versi_kunci
     OR NEW.dibuat_pada IS DISTINCT FROM OLD.dibuat_pada THEN
    RAISE EXCEPTION 'kode_ambil_tetap: isi kode tidak bisa diubah' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.dipakai_pada IS NOT NULL AND (
       NEW.dipakai_pada IS DISTINCT FROM OLD.dipakai_pada
       OR NEW.dipakai_admin_id IS DISTINCT FROM OLD.dipakai_admin_id
       OR NEW.percobaan_gagal IS DISTINCT FROM OLD.percobaan_gagal
       OR NEW.gagal_total IS DISTINCT FROM OLD.gagal_total
       OR NEW.terkunci_sampai IS DISTINCT FROM OLD.terkunci_sampai) THEN
    RAISE EXCEPTION 'kode_ambil_tetap: kode sudah dipakai' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.gagal_total < OLD.gagal_total THEN
    RAISE EXCEPTION 'kode_ambil_tetap: hitungan gagal total tidak bisa turun' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "kode_ambil_paket_tetap" BEFORE UPDATE ON "kode_ambil_paket"
  FOR EACH ROW EXECUTE FUNCTION cek_kode_ambil_tetap();
--> statement-breakpoint

-- 2. izin -------------------------------------------------------------------------------------------------
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('pengiriman.serah_kode', 'Serah paket di drop point dengan mencocokkan kode ambil pembeli (salah berulang dikunci)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, 'pengiriman.serah_kode' FROM "peran" p WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 3. jenis tinjauan ---------------------------------------------------------------------------------------
ALTER TABLE "antrean_tinjauan" DROP CONSTRAINT "tinjauan_jenis";
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" ADD CONSTRAINT "tinjauan_jenis" CHECK (jenis IN ('MODAL_PECAHAN', 'HARGA_PECAHAN',
  'INVOICE_FINAL_BELUM_LUNAS', 'KATEGORI', 'SKU_BELUM_DIPETAKAN', 'TIMPAAN_KEDALUWARSA', 'GRUP_DITAHAN',
  'DANA_DITAHAN', 'PEMBAYARAN_YATIM', 'NOMINAL_TIDAK_COCOK', 'PICKING_GAGAL', 'KONFLIK_IDEMPOTENSI',
  'KODE_AMBIL_TERKUNCI')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" VALIDATE CONSTRAINT "tinjauan_jenis";
