-- T-078a multi-gudang: config & sinkron, kunci lokasi, trigger gudang tetap (ADR-0002 K1/K2/K3, §5, §6;
-- docs/spec/T-077-multi-gudang.md §5). Tanpa angka bisnis.
-- EXPAND-ONLY: hanya trigger/fungsi baru dan satu baris `konfigurasi`. Tidak ada DROP, RENAME, atau perubahan tipe.
--   1. MG-I1 `grup_gudang_tetap`: `grup.gudang_id` tidak bisa diubah setelah INSERT (`IS DISTINCT FROM`). Pemindahan
--      grup belum bertagihan ke gudang baru (MG-01) TIDAK dibangun selama MG-01 masih bawaan.
--   2. MG-I4 (Z-02) `drop_point_ikut_gudang_zona`: constraint trigger DEFERRABLE INITIALLY DEFERRED pada `zona` (AFTER
--      UPDATE OF gudang_id) dan `drop_point` (AFTER INSERT / UPDATE OF gudang_id, zona_id). Saat commit,
--      `drop_point.gudang_id` wajib = `zona.gudang_id` zonanya. Sinkron memindah zona + semua drop point zona itu
--      dalam satu transaksi.
--   3. MG-I2 `reservasi_gudang_pemenuhan`: constraint trigger DEFERRABLE INITIALLY DEFERRED pada `reservasi_stok`
--      (AFTER INSERT / UPDATE OF gudang_id, baris_invoice_id): gudang reservasi wajib = gudang pemenuhan pemilik baris
--      invoice (`grup.gudang_id` lewat invoice grup, atau `pesanan_individu.gudang_id`).
--   4. K3/O2: stempel versi `konfigurasi['lokasi.versi_sinkron']` = {"versi": 1}; dinaikkan HANYA oleh sinkron lokasi
--      di transaksi yang sama dengan perubahannya. Proses API membuang cache pemetaan zona → gudang bila stempel
--      berubah (proses CLI ≠ proses API).
-- GAGAL KERAS: data lama yang melanggar Z-02 atau MG-I2 → migrasi berhenti (tanpa perbaikan diam-diam). Operator
-- menjalankan pra-cek baca-saja `node dist/cli.js periksa-multi-gudang` sebelum deploy (spec §10).
-- NOMOR: 0037 (sesudah 0036_terbit_otomatis_t069 di main). `when` 1799000000000 > 0036 (1798900000000).

DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM drop_point d JOIN zona z ON z.id = d.zona_id WHERE d.gudang_id <> z.gudang_id;
  IF n > 0 THEN
    RAISE EXCEPTION 'T-078a: % drop point gudangnya berbeda dari gudang zonanya (Z-02); jalankan periksa-multi-gudang', n
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO n
    FROM reservasi_stok r
    JOIN baris_invoice b ON b.id = r.baris_invoice_id
    JOIN invoice i ON i.id = b.invoice_id
    LEFT JOIN grup g ON g.id = i.grup_id
    LEFT JOIN pesanan_individu pi ON pi.invoice_id = i.id
   WHERE r.gudang_id IS DISTINCT FROM COALESCE(g.gudang_id, pi.gudang_id);
  IF n > 0 THEN
    RAISE EXCEPTION 'T-078a: % reservasi stok gudangnya berbeda dari gudang pemenuhan (MG-I2); jalankan periksa-multi-gudang', n
      USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION grup_gudang_tetap() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.gudang_id IS DISTINCT FROM OLD.gudang_id THEN
    RAISE EXCEPTION 'grup: gudang pemenuhan tidak bisa diubah (MG-I1, ADR-0002 K1)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "grup_gudang_tetap" BEFORE UPDATE OF gudang_id ON "grup"
  FOR EACH ROW EXECUTE FUNCTION grup_gudang_tetap();
--> statement-breakpoint
-- Deferred: dibaca ulang dari tabel saat commit (bukan dari NEW), sehingga zona + drop point boleh diubah berurutan
-- di transaksi yang sama.
CREATE OR REPLACE FUNCTION cek_drop_point_ikut_gudang_zona() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'zona' THEN
    IF EXISTS (
      SELECT 1 FROM drop_point d JOIN zona z ON z.id = d.zona_id
       WHERE z.id = NEW.id AND d.gudang_id <> z.gudang_id
    ) THEN
      RAISE EXCEPTION 'zona %: gudang drop point wajib sama dengan gudang zona (Z-02)', NEW.kode_konfig
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM drop_point d JOIN zona z ON z.id = d.zona_id
     WHERE d.id = NEW.id AND d.gudang_id <> z.gudang_id
  ) THEN
    RAISE EXCEPTION 'drop point %: gudang wajib sama dengan gudang zonanya (Z-02)', NEW.kode_konfig
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "drop_point_ikut_gudang_zona"
  AFTER UPDATE OF gudang_id ON "zona"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION cek_drop_point_ikut_gudang_zona();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "drop_point_ikut_gudang_zona"
  AFTER INSERT OR UPDATE OF gudang_id, zona_id ON "drop_point"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION cek_drop_point_ikut_gudang_zona();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_reservasi_gudang_pemenuhan() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r_gudang uuid;
  pemenuhan uuid;
BEGIN
  -- Baris dibaca ulang saat commit (deferred); baris yang sudah dihapus tidak diperiksa.
  SELECT r.gudang_id, COALESCE(g.gudang_id, pi.gudang_id) INTO r_gudang, pemenuhan
    FROM reservasi_stok r
    JOIN baris_invoice b ON b.id = r.baris_invoice_id
    JOIN invoice i ON i.id = b.invoice_id
    LEFT JOIN grup g ON g.id = i.grup_id
    LEFT JOIN pesanan_individu pi ON pi.invoice_id = i.id
   WHERE r.id = NEW.id;
  IF FOUND AND r_gudang IS DISTINCT FROM pemenuhan THEN
    RAISE EXCEPTION 'reservasi_stok %: gudang wajib sama dengan gudang pemenuhan grup/pesanan (MG-I2)', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "reservasi_gudang_pemenuhan"
  AFTER INSERT OR UPDATE OF gudang_id, baris_invoice_id ON "reservasi_stok"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION cek_reservasi_gudang_pemenuhan();
--> statement-breakpoint
INSERT INTO "konfigurasi" ("kunci", "nilai") VALUES ('lokasi.versi_sinkron', '{"versi": 1}'::jsonb)
  ON CONFLICT ("kunci") DO NOTHING;
