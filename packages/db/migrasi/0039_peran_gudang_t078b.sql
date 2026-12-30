-- T-078b multi-gudang: peran `operasional_gudang`, cakupan `admin_gudang`, eksklusivitas peran (ADR-0002 K4, §5
-- butir 7, §6; docs/spec/T-077-multi-gudang.md §5A). Tanpa angka bisnis.
-- EXPAND-ONLY: peran, izin peran, tabel, dan trigger baru. Tidak ada DROP, RENAME, atau perubahan tipe. Tidak ada
-- isi ulang: admin lama tidak berperan `operasional_gudang`, jadi cakupannya SEMUA (perilaku lama).
--   1. Peran `operasional_gudang` (F2-09, MG-03 bawaan): stok.ubah, pengiriman.lihat, pengiriman.ubah_status,
--      pengiriman.serah_kode, pengiriman.unduh_kontak, pii.lihat. TANPA retur, laporan, harga, promo, saldo,
--      tagihan, dana, konfigurasi, COD, grup, pesanan, produk, admin. `stok.impor` menyusul di T-079.
--   2. `admin_gudang (admin_id, gudang_id)`: nol baris = tanpa akses rute GUDANG. FK RESTRICT (pagar
--      `periksaFkLokasi`: gudang yang dirujuk tidak dihapus sinkron, hanya dinonaktifkan).
--   3. MG-04/O5 `admin_peran_operasional_eksklusif` (AFTER INSERT OR UPDATE ON admin_peran): mengambil advisory
--      `admin-peran` (sama dengan `gantiPeranAdmin`), lalu menolak admin yang memegang `operasional_gudang` bersama
--      peran lain. AFTER ROW: baris lain dari perintah yang sama sudah terlihat; advisory menyerialkan dua transaksi
--      yang menambah peran berbeda (READ COMMITTED: setiap query plpgsql memakai snapshot baru sesudah kunci).
--      Audit O1 (CWE-362): di REPEATABLE READ/SERIALIZABLE snapshot transaksi tetap, sehingga baris yang baru di-commit
--      transaksi lain sesudah kunci didapat TIDAK terlihat → pemeriksaan bisa dilewati. Trigger menolak (gagal
--      tertutup) bila `transaction_isolation` ≠ 'read committed'. Semua jalur aplikasi/CLI memakai READ COMMITTED.
--   4. `admin_gudang_butuh_peran` (BEFORE INSERT OR UPDATE ON admin_gudang): admin wajib berperan
--      `operasional_gudang` (di bawah advisory yang sama, juga hanya READ COMMITTED).
--   5. Audit O2 `admin_peran_lepas_cakupan` (AFTER DELETE OR UPDATE ON admin_peran): baris `operasional_gudang` yang
--      dihapus / diubah menjadi peran lain / dipindah admin → `admin_gudang` admin lama dihapus di transaksi yang sama
--      (tidak ada cakupan yatim, apa pun jalurnya; `gantiPeranAdmin` juga menghapusnya lebih dulu). TRUNCATE
--      `admin_peran` ditolak (`tolak_truncate`, pola 0025) karena melewati trigger baris DELETE.
-- `log_audit.jenis` tidak dibatasi CHECK: jenis baru `ADMIN_CAKUPAN_GUDANG`, `ALERT_ADMIN_TANPA_CAKUPAN`.
-- NOMOR: 0039 (sesudah 0038_lingkaran_t075a di main). `when` 1799200000000 > 0038 (1799100000000).

-- 1. Peran & izin -----------------------------------------------------------------------------------------------
INSERT INTO "peran" ("kode", "nama") VALUES ('operasional_gudang', 'Operasional gudang')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT 'operasional_gudang', i.kode
    FROM (VALUES ('stok.ubah'), ('pengiriman.lihat'), ('pengiriman.ubah_status'), ('pengiriman.serah_kode'),
                 ('pengiriman.unduh_kontak'), ('pii.lihat')) AS i(kode)
   WHERE EXISTS (SELECT 1 FROM "izin" z WHERE z.kode = i.kode)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 2. Cakupan gudang admin ---------------------------------------------------------------------------------------
CREATE TABLE "admin_gudang" (
  "admin_id" uuid NOT NULL REFERENCES "admin"("id") ON DELETE RESTRICT,
  "gudang_id" uuid NOT NULL REFERENCES "gudang"("id") ON DELETE RESTRICT,
  "dibuat_oleh" text NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "admin_gudang_pk" PRIMARY KEY ("admin_id", "gudang_id"),
  CONSTRAINT "admin_gudang_oleh" CHECK (char_length(btrim(dibuat_oleh)) BETWEEN 1 AND 100)
);
--> statement-breakpoint
CREATE INDEX "admin_gudang_gudang_idx" ON "admin_gudang" ("gudang_id");
--> statement-breakpoint

-- 3. Eksklusivitas peran operasional_gudang ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION admin_peran_operasional_eksklusif() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'admin_peran: perubahan peran wajib di READ COMMITTED (sekarang %), O1',
      current_setting('transaction_isolation') USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin-peran'));
  IF EXISTS (SELECT 1 FROM admin_peran WHERE admin_id = NEW.admin_id AND peran_kode = 'operasional_gudang')
     AND EXISTS (SELECT 1 FROM admin_peran WHERE admin_id = NEW.admin_id AND peran_kode <> 'operasional_gudang')
  THEN
    RAISE EXCEPTION 'admin_peran: peran operasional_gudang tidak bisa digabung dengan peran lain (MG-04)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER "admin_peran_operasional_eksklusif" AFTER INSERT OR UPDATE ON "admin_peran"
  FOR EACH ROW EXECUTE FUNCTION admin_peran_operasional_eksklusif();
--> statement-breakpoint

-- 4. Cakupan hanya untuk operasional_gudang ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION admin_gudang_butuh_peran() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'admin_gudang: perubahan cakupan wajib di READ COMMITTED (sekarang %), O1',
      current_setting('transaction_isolation') USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin-peran'));
  IF NOT EXISTS (SELECT 1 FROM admin_peran WHERE admin_id = NEW.admin_id AND peran_kode = 'operasional_gudang')
  THEN
    RAISE EXCEPTION 'admin_gudang: admin wajib berperan operasional_gudang (T-078b)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "admin_gudang_butuh_peran" BEFORE INSERT OR UPDATE ON "admin_gudang"
  FOR EACH ROW EXECUTE FUNCTION admin_gudang_butuh_peran();
--> statement-breakpoint

-- 5. Lepas peran → cakupan ikut terhapus -----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION admin_peran_lepas_cakupan() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.peran_kode = 'operasional_gudang'
     AND (TG_OP = 'DELETE' OR NEW.peran_kode <> 'operasional_gudang' OR NEW.admin_id <> OLD.admin_id) THEN
    DELETE FROM admin_gudang WHERE admin_id = OLD.admin_id;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER "admin_peran_lepas_cakupan" AFTER DELETE OR UPDATE ON "admin_peran"
  FOR EACH ROW EXECUTE FUNCTION admin_peran_lepas_cakupan();
--> statement-breakpoint
-- TRUNCATE melewati trigger baris DELETE di atas (cakupan yatim) → ditolak, pola 0025 (pagar pengerasan DB).
CREATE TRIGGER "admin_peran_tolak_truncate" BEFORE TRUNCATE ON "admin_peran"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
