-- T-079 multi-gudang: stok per gudang (ADR-0002 §5/§6; docs/spec/T-077-multi-gudang.md §6). Tanpa angka bisnis.
-- EXPAND-ONLY: izin, tabel, dan fungsi trigger baru/diganti. Tidak ada DROP, RENAME, perubahan tipe, atau isi ulang.
--   1. Izin `stok.impor` (impor CSV stok per gudang, S-16; TOTP ulang + alasan) → owner, admin, operasional_senior,
--      operasional_gudang (spec §6.2). Impor stok TERPISAH dari impor produk (IC-06 tetap berlaku).
--   2. `impor_stok`: jejak setiap konfirmasi impor stok yang DITERAPKAN (pola `impor_produk` 0019, append-only).
--      `kunci` = idempotensi (satu pratinjau → satu kunci), `hash_berkas` = SHA-256 byte mentah, `ringkasan` =
--      hitungan per aksi & per gudang TANPA isi baris. Rincian per baris ada di `log_admin` (`stok_lokasi`).
--   3. Audit T-078b: `admin_peran_lepas_cakupan` mengambil advisory `admin-peran` dan menolak selain READ COMMITTED
--      (sama dengan trigger eksklusivitas 0039). Tanpa ini, DELETE peran di REPEATABLE READ tidak melihat baris
--      `admin_gudang` yang di-commit transaksi lain sesudah snapshot → cakupan yatim (CWE-362).
-- `log_audit.jenis` tidak dibatasi CHECK: jenis baru `STOK_DI_BAWAH_TERIKAT` (MG-10), `IMPOR_STOK`.
-- `SINKRON_STOK_LOKASI_GAGAL` & trigger `reservasi_gudang_pemenuhan` (§6.2) sudah dipasang 0037 (T-078a).
-- NOMOR: 0040 (sesudah 0039_peran_gudang_t078b). `when` 1799300000000 > 0039 (1799200000000).

-- 1. Izin -------------------------------------------------------------------------------------------------------
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('stok.impor', 'Impor stok per gudang dari CSV (mode lokal; TOTP + alasan; tercatat)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, 'stok.impor' FROM "peran" p
   WHERE p.kode IN ('owner', 'admin', 'operasional_senior', 'operasional_gudang')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 2. Jejak impor stok -------------------------------------------------------------------------------------------
CREATE TABLE "impor_stok" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "kunci" uuid NOT NULL,
  "hash_berkas" text NOT NULL,
  "nama_berkas" text,
  "admin_id" uuid NOT NULL REFERENCES "admin"("id") ON DELETE RESTRICT,
  "alasan" text NOT NULL,
  "ringkasan" jsonb NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "impor_stok_hash_format" CHECK (hash_berkas ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "impor_stok_alasan_wajib" CHECK (char_length(btrim(alasan)) BETWEEN 3 AND 500),
  CONSTRAINT "impor_stok_nama_berkas" CHECK (nama_berkas IS NULL OR char_length(nama_berkas) <= 200)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "impor_stok_kunci_uk" ON "impor_stok" ("kunci");
--> statement-breakpoint
CREATE INDEX "impor_stok_hash_idx" ON "impor_stok" ("hash_berkas", "dibuat_pada" DESC);
--> statement-breakpoint
CREATE TRIGGER "impor_stok_append_only" BEFORE UPDATE OR DELETE ON "impor_stok"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "impor_stok_tolak_truncate" BEFORE TRUNCATE ON "impor_stok"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint

-- 3. Lepas peran → cakupan ikut terhapus, di bawah advisory `admin-peran` + READ COMMITTED ----------------------
CREATE OR REPLACE FUNCTION admin_peran_lepas_cakupan() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.peran_kode = 'operasional_gudang'
     AND (TG_OP = 'DELETE' OR NEW.peran_kode <> 'operasional_gudang' OR NEW.admin_id <> OLD.admin_id) THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'admin_peran: lepas peran operasional_gudang wajib di READ COMMITTED (sekarang %), T-079',
        current_setting('transaction_isolation') USING ERRCODE = 'check_violation';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('admin-peran'));
    DELETE FROM admin_gudang WHERE admin_id = OLD.admin_id;
  END IF;
  RETURN NULL;
END $$;
