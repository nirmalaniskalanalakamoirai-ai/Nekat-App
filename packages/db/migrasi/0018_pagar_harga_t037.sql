-- T-037 panel admin Harga & Margin, EXPAND-ONLY (docs/spec/T-037-admin-harga.md §4.1).
--   1. Lapis DB pagar harga (melengkapi domain, M9 → AH-01): setiap INSERT/UPDATE `harga_level` diperiksa
--      SAAT COMMIT (constraint trigger DEFERRABLE INITIALLY DEFERRED, sehingga satu transaksi boleh menulis
--      beberapa level dalam urutan apa pun) atas keadaan akhir satuan jual itu:
--        a. harga RUPIAH > modal efektif (P-16 margin 0 ditolak, K-41). Modal efektif = timpaan aktif,
--           lalu `modal_satuan_jual.modal_rp`. Modal kosong → hanya pagar urutan yang bisa diperiksa.
--           Mode PERSEN selalu > modal (CHECK `harga_level_margin_positif`).
--        b. pagar KETAT P-22: SATUAN ≥ MITRA_GROSIR ≥ FRANCHISE (sama besar boleh, K-14), SEMUA level
--           termasuk yang belum aktif. Dua PERSEN dibandingkan persennya (tidak bergantung modal), dua RUPIAH
--           dibandingkan rupiahnya, campuran dihitung dengan modal efektif (tanpa pembulatan, H6).
--      Tidak memeriksa PPN (faktor ada di konfigurasi aplikasi), pecahan (K-28), dan pagar kemasan (P-14):
--      itu tetap di domain. Perubahan MODAL (job sinkron Gudang, timpaan) sengaja TIDAK diblokir: bila modal
--      naik melewati harga RUPIAH, engine katalog menutup produk (gagal tertutup), bukan job yang gagal.
--   2. `riwayat_harga_level`: riwayat setiap perubahan `harga_level` (INSERT/UPDATE/DELETE) diisi trigger,
--      apa pun jalurnya (panel, import CSV T-038, SQL manual). Append-only seperti `tarif_armada` (T-031).
--      `admin_id` dari `set_config('nekat.admin_id', …, true)` yang dipasang transaksi panel (boleh NULL).
--
--   3. CWE-426: ketiga fungsi memakai `SET search_path = pg_catalog, public, pg_temp` (pg_temp EKSPLISIT di
--      akhir; tanpa itu pg_temp dicari PERTAMA untuk tabel), sehingga TEMP TABLE bernama `modal_timpaan`,
--      `harga_level`, atau `riwayat_harga_level` tidak bisa menyamar. Semua fungsi lain: T-045 (AH-12).
--
-- URUTAN: 0017 dipakai T-040 (`when` 1796700000000). 0018 `when` 1796800000000. MERGE SETELAH T-040.
-- Tanpa snapshot meta 0018 (sama dengan 0012–0017).
CREATE OR REPLACE FUNCTION cek_pagar_harga_satuan(p_satuan_jual_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_modal numeric;
  v_levels text[] := ARRAY['SATUAN', 'MITRA_GROSIR', 'FRANCHISE'];
  a record;
  b record;
  i int;
  j int;
  ha numeric;
  hb numeric;
BEGIN
  SELECT t.modal_rp INTO v_modal FROM modal_timpaan t
    WHERE t.satuan_jual_id = p_satuan_jual_id AND t.dicabut_pada IS NULL;
  IF v_modal IS NULL THEN
    SELECT m.modal_rp INTO v_modal FROM modal_satuan_jual m WHERE m.satuan_jual_id = p_satuan_jual_id;
  END IF;

  -- a. Harga RUPIAH wajib > modal efektif.
  IF v_modal IS NOT NULL THEN
    FOR a IN
      SELECT h.level, h.harga_jual_rp FROM harga_level h
      WHERE h.satuan_jual_id = p_satuan_jual_id AND h.mode = 'RUPIAH' AND h.harga_jual_rp <= v_modal
    LOOP
      RAISE EXCEPTION 'PAGAR_HARGA: harga % (Rp%) tidak lebih dari modal (Rp%) pada satuan jual %',
        a.level, a.harga_jual_rp, v_modal, p_satuan_jual_id
        USING ERRCODE = 'check_violation', CONSTRAINT = 'harga_level_di_atas_modal';
    END LOOP;
  END IF;

  -- b. Pagar urutan level (P-22 ketat, semua level).
  FOR i IN 1..2 LOOP
    FOR j IN (i + 1)..3 LOOP
      SELECT h.mode, h.margin_persen, h.harga_jual_rp INTO a FROM harga_level h
        WHERE h.satuan_jual_id = p_satuan_jual_id AND h.level = v_levels[i];
      IF NOT FOUND THEN CONTINUE; END IF;
      SELECT h.mode, h.margin_persen, h.harga_jual_rp INTO b FROM harga_level h
        WHERE h.satuan_jual_id = p_satuan_jual_id AND h.level = v_levels[j];
      IF NOT FOUND THEN CONTINUE; END IF;
      IF a.mode = 'PERSEN' AND b.mode = 'PERSEN' THEN
        ha := a.margin_persen; hb := b.margin_persen;
      ELSIF a.mode = 'RUPIAH' AND b.mode = 'RUPIAH' THEN
        ha := a.harga_jual_rp; hb := b.harga_jual_rp;
      ELSIF v_modal IS NOT NULL THEN
        ha := CASE WHEN a.mode = 'RUPIAH' THEN a.harga_jual_rp
                   ELSE v_modal + v_modal * a.margin_persen / 100 END;
        hb := CASE WHEN b.mode = 'RUPIAH' THEN b.harga_jual_rp
                   ELSE v_modal + v_modal * b.margin_persen / 100 END;
      ELSE
        CONTINUE; -- campuran tanpa modal: tidak bisa dibandingkan (produk tetap tidak tayang, MODAL_KOSONG)
      END IF;
      IF ha < hb THEN
        RAISE EXCEPTION 'PAGAR_HARGA: harga % lebih tinggi dari % pada satuan jual % (wajib Satuan ≥ Mitra Grosir ≥ Franchise)',
          v_levels[j], v_levels[i], p_satuan_jual_id
          USING ERRCODE = 'check_violation', CONSTRAINT = 'harga_level_pagar_urutan';
      END IF;
    END LOOP;
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_pagar_harga_level() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM cek_pagar_harga_satuan(NEW.satuan_jual_id);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "harga_level_pagar"
  AFTER INSERT OR UPDATE ON "harga_level"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION cek_pagar_harga_level();
--> statement-breakpoint
CREATE TABLE "riwayat_harga_level" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "harga_level_id" uuid NOT NULL,
  "satuan_jual_id" uuid NOT NULL,
  "level" text NOT NULL,
  "operasi" text NOT NULL,
  "mode_lama" text,
  "margin_persen_lama" numeric(9, 4),
  "harga_jual_rp_lama" bigint,
  "mode_baru" text,
  "margin_persen_baru" numeric(9, 4),
  "harga_jual_rp_baru" bigint,
  "admin_id" uuid,
  "txid" bigint DEFAULT txid_current() NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "riwayat_harga_operasi" CHECK (operasi IN ('INSERT', 'UPDATE', 'DELETE'))
);
--> statement-breakpoint
CREATE INDEX "riwayat_harga_satuan_idx" ON "riwayat_harga_level" USING btree ("satuan_jual_id", "dibuat_pada");
--> statement-breakpoint
CREATE TRIGGER "riwayat_harga_level_append_only" BEFORE UPDATE OR DELETE ON "riwayat_harga_level"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION catat_riwayat_harga_level() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin uuid := NULLIF(current_setting('nekat.admin_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO riwayat_harga_level (harga_level_id, satuan_jual_id, level, operasi,
      mode_baru, margin_persen_baru, harga_jual_rp_baru, admin_id)
    VALUES (NEW.id, NEW.satuan_jual_id, NEW.level, TG_OP,
      NEW.mode, NEW.margin_persen, NEW.harga_jual_rp, v_admin);
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.mode IS NOT DISTINCT FROM OLD.mode AND NEW.margin_persen IS NOT DISTINCT FROM OLD.margin_persen
       AND NEW.harga_jual_rp IS NOT DISTINCT FROM OLD.harga_jual_rp
       AND NEW.satuan_jual_id = OLD.satuan_jual_id AND NEW.level = OLD.level THEN
      RETURN NULL;
    END IF;
    INSERT INTO riwayat_harga_level (harga_level_id, satuan_jual_id, level, operasi,
      mode_lama, margin_persen_lama, harga_jual_rp_lama, mode_baru, margin_persen_baru, harga_jual_rp_baru, admin_id)
    VALUES (NEW.id, NEW.satuan_jual_id, NEW.level, TG_OP,
      OLD.mode, OLD.margin_persen, OLD.harga_jual_rp, NEW.mode, NEW.margin_persen, NEW.harga_jual_rp, v_admin);
  ELSE
    INSERT INTO riwayat_harga_level (harga_level_id, satuan_jual_id, level, operasi,
      mode_lama, margin_persen_lama, harga_jual_rp_lama, admin_id)
    VALUES (OLD.id, OLD.satuan_jual_id, OLD.level, TG_OP,
      OLD.mode, OLD.margin_persen, OLD.harga_jual_rp, v_admin);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "harga_level_riwayat"
  AFTER INSERT OR UPDATE OR DELETE ON "harga_level"
  FOR EACH ROW EXECUTE FUNCTION catat_riwayat_harga_level();
