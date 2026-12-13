-- T-033b checkout (penerbitan tagihan), EXPAND-ONLY (docs/spec/T-033b-checkout-tagihan.md §6):
--   1. `keranjang.pakai_saldo` (CK-03) dan `keranjang.siap_total_rp` (CK-11): pilihan "Pakai Poin NEKAT" anggota saat menekan Siap (K-22), dipakai
--      penerbit tagihan mode SENDIRI. Bawaan false (tidak ada saldo terpakai tanpa pilihan eksplisit).
--   2. Snapshot faktor PPN φ dan β (K-16) per baris BARANG (K-15), NULLABLE, sekali tulis.
--   3. Rekomendasi auditor: lantai harga DB diperketat dengan φ dan β. CHECK lama
--      `baris_bersih_tidak_di_bawah_modal` (harga TERMASUK PPN, tanpa β) TETAP ada. CHECK baru berlaku
--      bila snapshot φ terisi; penerbit T-033b selalu mengisinya, sehingga setiap baris tagihan baru
--      dijaga pagar yang SAMA dengan domain (engine-harga §3.5/§4, T-032 PG-3):
--        PG-1 tanpa PPN : D × φpen > M × φpemb
--        lantai bersih  : (D×q − P − S) × φpen ≥ M × q × φpemb
--        PG-3 (promo)   : P + S > 0 ⇒ (D×q − P − S) × φpen × 10000 ≥ M × q × φpemb × (10000 + β)
--      Baris lama / fixture yang menulis langsung tanpa φ tetap dijaga CHECK lama (expand-only, tanpa
--      backfill). Kontrak (NOT NULL untuk BARANG) dicatat CK-07 untuk migrasi berikutnya.
--   Aritmetika memakai numeric agar perkalian bigint tidak overflow.
--
-- URUTAN: setelah 0013 (T-032, PR #52). `when` jurnal 0014 (1796400000000) > 0013 (1796300000000).
-- Tanpa snapshot meta 0014 (sama seperti 0012/0013): kolom baru juga ditulis di skema Drizzle.
ALTER TABLE "keranjang" ADD COLUMN "pakai_saldo" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Putaran 1 (CK-11, probe P11): total tagihan perkiraan yang DISETUJUI anggota saat menekan Siap. Saldo
-- anggota hanya didebit bila total saat terbit ≤ nilai ini. NULL = belum siap / tidak bisa dihitung.
ALTER TABLE "keranjang" ADD COLUMN "siap_total_rp" bigint;
--> statement-breakpoint
ALTER TABLE "keranjang" ADD CONSTRAINT "keranjang_siap_total" CHECK (
  siap_total_rp IS NULL OR (siap_total_rp >= 0 AND siap_pada IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD COLUMN "ppn_faktor_pembilang" integer;
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD COLUMN "ppn_faktor_penyebut" integer;
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD COLUMN "promo_batas_bawah_bp" integer;
--> statement-breakpoint
-- Putaran 1 (audit): logika tiga nilai. CHECK hanya menolak bila ekspresinya FALSE, jadi setiap ekspresi
-- dibuat tidak pernah NULL saat φ terisi (COALESCE(…, false)), φ wajib lengkap atau kosong sama sekali
-- (num_nonnulls), dan produk kena PPN wajib φ > 1. Ditambahkan NOT VALID lalu VALIDATE (R-5: pola aman
-- untuk tabel besar; validasi baris lama terpisah dari kunci ACCESS EXCLUSIVE singkat ALTER).
ALTER TABLE "baris_invoice" ADD CONSTRAINT "baris_phi_konsisten" CHECK (
  num_nonnulls(ppn_faktor_pembilang, ppn_faktor_penyebut) IN (0, 2)
  AND (ppn_faktor_pembilang IS NULL OR COALESCE(
    jenis = 'BARANG' AND ppn_faktor_pembilang > 0 AND ppn_faktor_penyebut > 0
    AND CASE WHEN COALESCE(bebas_ppn, false) THEN ppn_faktor_pembilang = ppn_faktor_penyebut
             ELSE ppn_faktor_pembilang > ppn_faktor_penyebut END,
    false))
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "baris_invoice" VALIDATE CONSTRAINT "baris_phi_konsisten";
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD CONSTRAINT "baris_batas_bawah_valid" CHECK (
  promo_batas_bawah_bp IS NULL
  OR COALESCE(jenis = 'BARANG' AND ppn_faktor_penyebut IS NOT NULL
              AND promo_batas_bawah_bp BETWEEN 0 AND 1000000, false)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "baris_invoice" VALIDATE CONSTRAINT "baris_batas_bawah_valid";
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD CONSTRAINT "baris_harga_tanpa_ppn_di_atas_modal" CHECK (
  (ppn_faktor_pembilang IS NULL AND ppn_faktor_penyebut IS NULL)
  OR COALESCE(
    harga_dibayar_rp::numeric * ppn_faktor_penyebut > modal_snapshot_rp::numeric * ppn_faktor_pembilang,
    false)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "baris_invoice" VALIDATE CONSTRAINT "baris_harga_tanpa_ppn_di_atas_modal";
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD CONSTRAINT "baris_bersih_tanpa_ppn_tidak_di_bawah_modal" CHECK (
  (ppn_faktor_pembilang IS NULL AND ppn_faktor_penyebut IS NULL)
  OR COALESCE(
    (harga_dibayar_rp::numeric * qty - potongan_baris_rp - subsidi_ongkir_baris_rp) * ppn_faktor_penyebut
      >= modal_snapshot_rp::numeric * qty * ppn_faktor_pembilang,
    false)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "baris_invoice" VALIDATE CONSTRAINT "baris_bersih_tanpa_ppn_tidak_di_bawah_modal";
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD CONSTRAINT "baris_promo_di_atas_batas_bawah" CHECK (
  (ppn_faktor_pembilang IS NULL AND ppn_faktor_penyebut IS NULL)
  OR potongan_baris_rp + subsidi_ongkir_baris_rp = 0
  OR COALESCE(
    (harga_dibayar_rp::numeric * qty - potongan_baris_rp - subsidi_ongkir_baris_rp)
      * ppn_faktor_penyebut * 10000
      >= modal_snapshot_rp::numeric * qty * ppn_faktor_pembilang * (10000 + promo_batas_bawah_bp),
    false)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "baris_invoice" VALIDATE CONSTRAINT "baris_promo_di_atas_batas_bawah";
--> statement-breakpoint
-- Snapshot φ/β sekali tulis (K-15): tidak bisa diubah setelah terisi, juga tidak bisa dikosongkan.
CREATE OR REPLACE FUNCTION cek_snapshot_pagar_baris() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.ppn_faktor_pembilang IS NOT NULL OR OLD.ppn_faktor_penyebut IS NOT NULL
      OR OLD.promo_batas_bawah_bp IS NOT NULL)
     AND (NEW.ppn_faktor_pembilang IS DISTINCT FROM OLD.ppn_faktor_pembilang
          OR NEW.ppn_faktor_penyebut IS DISTINCT FROM OLD.ppn_faktor_penyebut
          OR NEW.promo_batas_bawah_bp IS DISTINCT FROM OLD.promo_batas_bawah_bp) THEN
    RAISE EXCEPTION 'baris_snapshot_pagar: φ/β baris % sekali tulis', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "baris_invoice_snapshot_pagar_tetap" BEFORE UPDATE ON "baris_invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_snapshot_pagar_baris();
