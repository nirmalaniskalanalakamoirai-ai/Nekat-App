-- T-032 aturan diskon & gratis ongkir, EXPAND-ONLY (docs/spec/T-032-diskon-gratis-ongkir.md §5):
--   1. Kolom baru NULLABLE di `aturan_diskon`: `label_tampil` (chip promo U-09) dan
--      `minimal_belanja_rp` (backlog "minimal belanja"; DS-02). Tanpa nilai bawaan.
--   2. Izin `promo.ubah` (panel "Diskon & Gratis Ongkir"). Pemetaan peran hanya bila peran sudah ada
--      (DB baru: dibuat seed `jalankanSeed`, yang juga memuat izin ini).
--   3. Kuota: tagihan KEDALUWARSA/DIBATALKAN → reservasi DIRESERVASI dilepas; LUNAS → TERPAKAI, untuk
--      SELURUH rantai tagihan yang digantikan (K-37, `rantai_invoice`, transitif). `terpakai` dihitung
--      HANYA oleh trigger `pemakaian_promo` (satu sumber kebenaran); versi aturan tidak berubah karena kuota.
--   4. Jaring pengaman: status `pemakaian_promo` hanya maju (DIRESERVASI → TERPAKAI | DILEPAS), kunci
--      (aturan, tagihan, akun) tetap, baris tidak bisa dihapus; aturan promo tidak bisa dihapus
--      (nonaktifkan saja; riwayat pemakaian menunjuk ke aturan).
--
-- URUTAN: nomor 0013 setelah T-031 (0012) dan T-023 (0010, 0011). PR T-032 WAJIB di-merge SETELAH
-- #49 (T-023) dan #50 (T-031). `when` jurnal 0013 (1796300000000) > `when` 0012 (1796200000000).
-- Konflik _journal.json saat merge: pertahankan entri 10, 11, 12, lalu 13 (urut `when`).
-- Tanpa snapshot meta 0013 (sama seperti 0012): kolom baru juga ditulis di skema Drizzle
-- `skema/ongkir-promo-cod.ts`; snapshot dibuat ulang saat migrasi Drizzle berikutnya di-generate.
ALTER TABLE "aturan_diskon" ADD COLUMN "label_tampil" text;
--> statement-breakpoint
ALTER TABLE "aturan_diskon" ADD COLUMN "minimal_belanja_rp" bigint;
--> statement-breakpoint
ALTER TABLE "aturan_diskon" ADD CONSTRAINT "diskon_label_tampil"
  CHECK (label_tampil IS NULL OR char_length(btrim(label_tampil)) BETWEEN 1 AND 40);
--> statement-breakpoint
ALTER TABLE "aturan_diskon" ADD CONSTRAINT "diskon_minimal_belanja"
  CHECK (minimal_belanja_rp IS NULL OR minimal_belanja_rp > 0);
--> statement-breakpoint
INSERT INTO "izin" ("kode", "keterangan")
  VALUES ('promo.ubah', 'Kelola aturan diskon & gratis ongkir')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, 'promo.ubah' FROM "peran" p WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Rantai tagihan: tagihan itu sendiri + semua yang digantikannya, TRANSITIF (K-37; gabungan yang
-- diganti lagi). UNION (bukan UNION ALL) → berhenti walau ada siklus data rusak.
CREATE OR REPLACE FUNCTION rantai_invoice(p_invoice uuid) RETURNS TABLE (id uuid)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE r(id) AS (
    SELECT p_invoice
    UNION
    SELECT g.x FROM r JOIN invoice i ON i.id = r.id CROSS JOIN LATERAL unnest(i.menggantikan_invoice_ids) AS g(x)
  )
  SELECT id FROM r;
$$;
--> statement-breakpoint
-- Status tagihan → status reservasi pada SELURUH rantainya. `terpakai` diurus trigger pemakaian
-- (satu sumber kebenaran).
CREATE OR REPLACE FUNCTION sinkron_pemakaian_promo_invoice() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  tujuan text;
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NULL;
  END IF;
  IF NEW.status IN ('KEDALUWARSA', 'DIBATALKAN') THEN
    tujuan := 'DILEPAS';
  ELSIF NEW.status = 'LUNAS' THEN
    tujuan := 'TERPAKAI';
  ELSE
    RETURN NULL; -- DIGANTI: reservasi ikut tagihan gabungan pengganti (K-37)
  END IF;
  UPDATE "pemakaian_promo" SET status = tujuan, diubah_pada = now()
   WHERE status = 'DIRESERVASI'
     AND invoice_id IN (SELECT id FROM rantai_invoice(NEW.id));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "invoice_sinkron_pemakaian_promo" AFTER UPDATE OF status ON "invoice"
  FOR EACH ROW EXECUTE FUNCTION sinkron_pemakaian_promo_invoice();
--> statement-breakpoint
-- `terpakai` = jumlah reservasi hidup (DIRESERVASI + TERPAKAI), dijaga HANYA oleh trigger ini:
-- INSERT hidup → +1; hidup → DILEPAS → −1. Repo tidak pernah menulis `terpakai` langsung.
CREATE OR REPLACE FUNCTION hitung_terpakai_promo() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  delta integer := 0;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IN ('DIRESERVASI', 'TERPAKAI') THEN delta := 1; END IF;
  ELSIF OLD.status IN ('DIRESERVASI', 'TERPAKAI') AND NEW.status = 'DILEPAS' THEN
    delta := -1;
  END IF;
  IF delta = 0 THEN
    RETURN NULL;
  END IF;
  IF NEW.aturan_diskon_id IS NOT NULL THEN
    UPDATE "aturan_diskon" SET terpakai = terpakai + delta WHERE id = NEW.aturan_diskon_id;
  ELSE
    UPDATE "aturan_gratis_ongkir" SET terpakai = terpakai + delta WHERE id = NEW.aturan_gratis_ongkir_id;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "pemakaian_promo_hitung_terpakai" AFTER INSERT OR UPDATE OF status ON "pemakaian_promo"
  FOR EACH ROW EXECUTE FUNCTION hitung_terpakai_promo();
--> statement-breakpoint
-- Versi aturan (kunci optimistik panel = `diubah_pada`) tidak berubah bila yang berubah HANYA
-- `terpakai` (reservasi/pelepasan kuota), agar admin dengan versi yang sama tidak mendapat KONFLIK palsu.
CREATE OR REPLACE FUNCTION pertahankan_versi_aturan_promo() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'terpakai' - 'diubah_pada') = (to_jsonb(OLD) - 'terpakai' - 'diubah_pada') THEN
    NEW.diubah_pada := OLD.diubah_pada;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "aturan_diskon_versi_tetap" BEFORE UPDATE ON "aturan_diskon"
  FOR EACH ROW EXECUTE FUNCTION pertahankan_versi_aturan_promo();
--> statement-breakpoint
CREATE TRIGGER "aturan_gratis_ongkir_versi_tetap" BEFORE UPDATE ON "aturan_gratis_ongkir"
  FOR EACH ROW EXECUTE FUNCTION pertahankan_versi_aturan_promo();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_pemakaian_promo_maju() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pemakaian_promo: baris tidak bisa dihapus'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.aturan_diskon_id IS DISTINCT FROM OLD.aturan_diskon_id
     OR NEW.aturan_gratis_ongkir_id IS DISTINCT FROM OLD.aturan_gratis_ongkir_id
     OR NEW.invoice_id <> OLD.invoice_id
     OR NEW.akun_id <> OLD.akun_id THEN
    RAISE EXCEPTION 'pemakaian_promo: aturan, tagihan, dan akun tidak bisa diubah'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status
     AND NOT (OLD.status = 'DIRESERVASI' AND NEW.status IN ('TERPAKAI', 'DILEPAS')) THEN
    RAISE EXCEPTION 'pemakaian_promo: status % tidak bisa berubah ke %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "pemakaian_promo_maju" BEFORE UPDATE OR DELETE ON "pemakaian_promo"
  FOR EACH ROW EXECUTE FUNCTION cek_pemakaian_promo_maju();
--> statement-breakpoint
CREATE TRIGGER "aturan_diskon_tanpa_hapus" BEFORE DELETE ON "aturan_diskon"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "aturan_gratis_ongkir_tanpa_hapus" BEFORE DELETE ON "aturan_gratis_ongkir"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
