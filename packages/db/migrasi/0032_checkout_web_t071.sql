-- T-071 checkout & web pembeli. Keputusan: keputusan.md §17 + keputusan-terbuka.md BS-04 (DIPUTUSKAN 25 Des 2026
-- SEMENTARA: snapshot berat + tolak SKU tanpa berat di slot berkapasitas). Tanpa angka bisnis.
-- EXPAND-ONLY: kolom baru nullable (baris_invoice, paket, zona) + satu trigger baru. Data lama tidak diubah (baris lama
-- tetap NULL = muatan slot memakai berat satuan saat ini, perilaku sebelum migrasi ini).
--   1. `baris_invoice.berat_gram_snapshot`: berat satuan jual (gram) saat tagihan TERBIT, ditulis di transaksi
--      penerbitan grup & pesanan individu dari `satuan_jual.berat_gram` yang sedang dikunci FOR SHARE. Hanya baris
--      BARANG dan hanya bila berat > 0: berat 0 = "belum diisi" (T-038) → snapshot NULL, sehingga kapasitas slot
--      (CD-06), berat paket, dan jadwal ulang membaca COALESCE(snapshot, berat satuan saat ini) = berat yang
--      diisi belakangan.
--   2. Hanya INSERT yang boleh mengisi snapshot: UPDATE apa pun yang mengubahnya (termasuk NULL → nilai, nilai →
--      NULL) ditolak trigger `baris_invoice_berat_tetap`.
--   3. AL-02: `paket.titik_diverifikasi_pada/_oleh` (verifikasi titik antar oleh kurir, lihat bagian 3 di bawah).
--   4. AL-02: `zona.ongkir_minimum_rp` (angka pemilik; NULL = antar rumah zona itu tidak tersedia, bagian 4).
-- Semua fungsi baru: `SET search_path = pg_catalog, public, pg_temp` (CWE-426).
-- NOMOR: 0032 di cabang T-071 (setelah 0031 T-067 di main). Akan dinomori ulang saat merge setelah PR #95
-- (yang juga memakai 0032). `when` 1798300000000 > 0031 (1798200000000).

ALTER TABLE "baris_invoice" ADD COLUMN "berat_gram_snapshot" integer;
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD CONSTRAINT "baris_berat_snapshot_valid" CHECK (
  berat_gram_snapshot IS NULL OR (jenis = 'BARANG' AND berat_gram_snapshot > 0)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "baris_invoice" VALIDATE CONSTRAINT "baris_berat_snapshot_valid";
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_berat_snapshot_baris() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.berat_gram_snapshot IS DISTINCT FROM OLD.berat_gram_snapshot THEN
    RAISE EXCEPTION 'baris_berat_snapshot: berat snapshot baris % hanya diisi saat INSERT', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "baris_invoice_berat_tetap" BEFORE UPDATE OF berat_gram_snapshot ON "baris_invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_berat_snapshot_baris();
--> statement-breakpoint
-- 3. AL-02 (keputusan.md §17, DIPUTUSKAN 24 Des 2026 sementara): verifikasi titik antar oleh kurir saat antar.
--    `paket.titik_diverifikasi_pada/_oleh` diisi/dikosongkan bersama (kotak centang di panel pengiriman, tercatat
--    log_admin + log_audit). Hanya paket ANTAR_RUMAH. Tidak terikat status paket (trigger status 0017/0023 tidak
--    memeriksa kolom ini).
ALTER TABLE "paket" ADD COLUMN "titik_diverifikasi_pada" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "paket" ADD COLUMN "titik_diverifikasi_oleh" uuid REFERENCES "admin"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "paket" ADD CONSTRAINT "paket_verifikasi_titik_valid" CHECK (
  (titik_diverifikasi_pada IS NULL) = (titik_diverifikasi_oleh IS NULL)
  AND (titik_diverifikasi_pada IS NULL OR cara_kirim = 'ANTAR_RUMAH')
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "paket" VALIDATE CONSTRAINT "paket_verifikasi_titik_valid";
--> statement-breakpoint
-- 4. AL-02 (keputusan.md §17): ongkir minimum antar rumah per zona. ANGKA DIISI PEMILIK (panel ongkir); NULL =
--    belum diisi → antar rumah di zona itu tidak tersedia (gagal tertutup, checkout grup / pesanan individu /
--    pratinjau ongkir menolak dengan ONGKIR_MINIMUM_KOSONG). 0 = diisi tanpa batas bawah. Tidak diisi agen.
ALTER TABLE "zona" ADD COLUMN "ongkir_minimum_rp" bigint;
--> statement-breakpoint
ALTER TABLE "zona" ADD CONSTRAINT "zona_ongkir_minimum_nonneg" CHECK (
  ongkir_minimum_rp IS NULL OR ongkir_minimum_rp >= 0
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "zona" VALIDATE CONSTRAINT "zona_ongkir_minimum_nonneg";
