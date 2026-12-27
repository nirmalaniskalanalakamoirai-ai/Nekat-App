-- T-071 checkout & web pembeli. Keputusan: keputusan.md §17 + keputusan-terbuka.md BS-04 (DIPUTUSKAN 25 Des 2026
-- SEMENTARA: snapshot berat + tolak SKU tanpa berat di slot berkapasitas). Tanpa angka bisnis.
-- EXPAND-ONLY: satu kolom baru nullable di baris_invoice + satu trigger baru. Data lama tidak diubah (baris lama
-- tetap NULL = muatan slot memakai berat satuan saat ini, perilaku sebelum migrasi ini).
--   1. `baris_invoice.berat_gram_snapshot`: berat satuan jual (gram) saat tagihan TERBIT, ditulis di transaksi
--      penerbitan grup & pesanan individu dari `satuan_jual.berat_gram` yang sedang dikunci FOR SHARE. Hanya baris
--      BARANG. Kapasitas slot (CD-06) & berat paket membaca COALESCE(snapshot, berat satuan saat ini).
--   2. Sekali tulis: setelah terisi tidak bisa diubah atau dikosongkan (trigger `baris_invoice_berat_tetap`).
-- Semua fungsi baru: `SET search_path = pg_catalog, public, pg_temp` (CWE-426).
-- NOMOR: 0032 di cabang T-071 (setelah 0031 T-067 di main). Akan dinomori ulang saat merge setelah PR #95
-- (yang juga memakai 0032). `when` 1798300000000 > 0031 (1798200000000).

ALTER TABLE "baris_invoice" ADD COLUMN "berat_gram_snapshot" integer;
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD CONSTRAINT "baris_berat_snapshot_valid" CHECK (
  berat_gram_snapshot IS NULL OR (jenis = 'BARANG' AND berat_gram_snapshot >= 0)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "baris_invoice" VALIDATE CONSTRAINT "baris_berat_snapshot_valid";
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_berat_snapshot_baris() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.berat_gram_snapshot IS NOT NULL
     AND NEW.berat_gram_snapshot IS DISTINCT FROM OLD.berat_gram_snapshot THEN
    RAISE EXCEPTION 'baris_berat_snapshot: berat snapshot baris % sekali tulis', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "baris_invoice_berat_tetap" BEFORE UPDATE OF berat_gram_snapshot ON "baris_invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_berat_snapshot_baris();
