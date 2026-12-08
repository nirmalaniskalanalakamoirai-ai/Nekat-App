-- T-032 aturan diskon & gratis ongkir, EXPAND-ONLY (docs/spec/T-032-diskon-gratis-ongkir.md §5):
--   1. Kolom baru NULLABLE di `aturan_diskon`: `label_tampil` (chip promo U-09) dan
--      `minimal_belanja_rp` (backlog "minimal belanja"; DS-02). Tanpa nilai bawaan.
--   2. Izin `promo.ubah` (panel "Diskon & Gratis Ongkir"). Pemetaan peran hanya bila peran sudah ada
--      (DB baru: dibuat seed `jalankanSeed`, yang juga memuat izin ini).
--   3. Kuota: tagihan KEDALUWARSA/DIBATALKAN → reservasi DIRESERVASI dilepas; LUNAS → TERPAKAI, untuk
--      SELURUH rantai tagihan yang digantikan (K-37, `rantai_invoice`, transitif). `terpakai` dihitung
--      HANYA oleh trigger `pemakaian_promo` (satu sumber kebenaran); versi aturan tidak berubah karena kuota.
--   5. K-37: `invoice_penggantian` + validasi `menggantikan_invoice_ids` (grup sama, sudah DIGANTI, sekali,
--      tidak bisa diubah) + tagihan DIGANTI wajib punya pengganti saat COMMIT.
--   6. Kolom `versi` bigint pada aturan (kunci optimistik panel, selalu naik).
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
-- Versi aturan untuk kunci optimistik panel: bigint yang SELALU naik per perubahan admin (trigger
-- `jaga_aturan_promo`), tidak berubah karena kuota. Menggantikan `diubah_pada` (now() = awal transaksi).
ALTER TABLE "aturan_diskon" ADD COLUMN "versi" bigint DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "aturan_gratis_ongkir" ADD COLUMN "versi" bigint DEFAULT 1 NOT NULL;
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
-- K-37: satu baris per tagihan yang DIGANTIKAN. PK `lama_id` → satu tagihan hanya bisa digantikan
-- SEKALI (audit P6). Diisi trigger saat tagihan gabungan disisipkan; tidak pernah diubah.
CREATE TABLE "invoice_penggantian" (
  "lama_id" uuid PRIMARY KEY REFERENCES "invoice"("id") ON DELETE RESTRICT,
  "baru_id" uuid NOT NULL REFERENCES "invoice"("id") ON DELETE RESTRICT,
  "grup_id" uuid NOT NULL REFERENCES "grup"("id") ON DELETE RESTRICT,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "penggantian_bukan_diri_sendiri" CHECK (lama_id <> baru_id)
);
--> statement-breakpoint
CREATE INDEX "invoice_penggantian_baru_idx" ON "invoice_penggantian" ("baru_id");
--> statement-breakpoint
CREATE TRIGGER "invoice_penggantian_append_only" BEFORE UPDATE OR DELETE ON "invoice_penggantian"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
-- INSERT hanya dari trigger `catat_penggantian_invoice` (pg_trigger_depth() >= 2), dan isinya wajib
-- konsisten dengan tagihan pengganti (grup sama, lama_id ada di menggantikan_invoice_ids).
CREATE OR REPLACE FUNCTION cek_tulis_penggantian() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'invoice_penggantian: hanya diisi trigger tagihan pengganti' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM invoice b
     WHERE b.id = NEW.baru_id AND b.grup_id = NEW.grup_id AND NEW.lama_id = ANY (b.menggantikan_invoice_ids)
  ) OR NOT EXISTS (SELECT 1 FROM invoice l WHERE l.id = NEW.lama_id AND l.grup_id = NEW.grup_id) THEN
    RAISE EXCEPTION 'invoice_penggantian: baris tidak konsisten dengan tagihan pengganti' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "invoice_penggantian_hanya_trigger" BEFORE INSERT ON "invoice_penggantian"
  FOR EACH ROW EXECUTE FUNCTION cek_tulis_penggantian();
--> statement-breakpoint
-- Validasi `menggantikan_invoice_ids` (audit P5, P6, P7): tidak boleh berubah setelah insert; setiap id
-- wajib ada, grup sama, sudah DIGANTI (dikunci FOR UPDATE), dan belum digantikan tagihan lain.
CREATE OR REPLACE FUNCTION cek_penggantian_invoice() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  x uuid;
  r record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.menggantikan_invoice_ids IS DISTINCT FROM OLD.menggantikan_invoice_ids THEN
      RAISE EXCEPTION 'invoice_penggantian: menggantikan_invoice_ids tidak bisa diubah'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- Tagihan baru tidak pernah lahir DIGANTI; tagihan pengganti wajib lahir DITERBITKAN.
  IF NEW.status = 'DIGANTI' THEN
    RAISE EXCEPTION 'invoice_penggantian: tagihan baru tidak boleh berstatus DIGANTI' USING ERRCODE = 'check_violation';
  END IF;
  IF cardinality(NEW.menggantikan_invoice_ids) > 0 AND NEW.status <> 'DITERBITKAN' THEN
    RAISE EXCEPTION 'invoice_penggantian: tagihan pengganti wajib disisipkan DITERBITKAN (status %)', NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF cardinality(NEW.menggantikan_invoice_ids) <> (SELECT count(DISTINCT u) FROM unnest(NEW.menggantikan_invoice_ids) u) THEN
    RAISE EXCEPTION 'invoice_penggantian: id ganda' USING ERRCODE = 'check_violation';
  END IF;
  FOREACH x IN ARRAY NEW.menggantikan_invoice_ids LOOP
    SELECT id, grup_id, status INTO r FROM invoice WHERE id = x FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invoice_penggantian: tagihan % tidak ada', x USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF r.grup_id <> NEW.grup_id THEN
      RAISE EXCEPTION 'invoice_penggantian: tagihan % beda grup', x USING ERRCODE = 'check_violation';
    END IF;
    IF r.status <> 'DIGANTI' THEN
      RAISE EXCEPTION 'invoice_penggantian: tagihan % belum DIGANTI (status %)', x, r.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM invoice_penggantian WHERE lama_id = x) THEN
      RAISE EXCEPTION 'invoice_penggantian: tagihan % sudah digantikan', x USING ERRCODE = 'unique_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "invoice_cek_penggantian" BEFORE INSERT OR UPDATE OF menggantikan_invoice_ids ON "invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_penggantian_invoice();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION catat_penggantian_invoice() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO invoice_penggantian (lama_id, baru_id, grup_id)
    SELECT u, NEW.id, NEW.grup_id FROM unnest(NEW.menggantikan_invoice_ids) u;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "invoice_catat_penggantian" AFTER INSERT ON "invoice"
  FOR EACH ROW WHEN (cardinality(NEW.menggantikan_invoice_ids) > 0)
  EXECUTE FUNCTION catat_penggantian_invoice();
--> statement-breakpoint
-- Tagihan yang menjadi DIGANTI wajib sudah digantikan tagihan gabungan saat COMMIT (reservasinya
-- tidak boleh menggantung tanpa pemilik).
CREATE OR REPLACE FUNCTION cek_digantikan_saat_commit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'DIGANTI' AND NOT EXISTS (SELECT 1 FROM invoice_penggantian WHERE lama_id = NEW.id) THEN
    RAISE EXCEPTION 'invoice_penggantian: tagihan % DIGANTI tanpa tagihan pengganti', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "invoice_digantikan_saat_commit" AFTER UPDATE OF status ON "invoice"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'DIGANTI' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION cek_digantikan_saat_commit();
--> statement-breakpoint
-- Rantai tagihan: tagihan itu + semua yang digantikannya secara TRANSITIF, hanya lewat
-- `invoice_penggantian` dan hanya tagihan berstatus DIGANTI. UNION → berhenti walau ada siklus.
CREATE OR REPLACE FUNCTION rantai_invoice(p_invoice uuid) RETURNS TABLE (id uuid)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE r(id) AS (
    SELECT p_invoice
    UNION
    SELECT p.lama_id FROM r
      JOIN invoice_penggantian p ON p.baru_id = r.id
      JOIN invoice i ON i.id = p.lama_id AND i.status = 'DIGANTI'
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
-- Jaga aturan promo:
--  - `terpakai` HANYA boleh ditulis trigger `hitung_terpakai_promo` (pg_trigger_depth() > 1); INSERT
--    wajib 0. UPDATE langsung ditolak (satu sumber kebenaran kuota).
--  - Perubahan yang HANYA menyentuh `terpakai` tidak mengubah `diubah_pada` & `versi` (tidak ada
--    KONFLIK palsu di panel); perubahan lain menaikkan `versi` +1 (selalu naik, tahan ABA).
--  Nama trigger berawalan "zz_" agar berjalan SETELAH `<tabel>_diubah_pada` (0002, urut abjad).
CREATE OR REPLACE FUNCTION jaga_aturan_promo() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.terpakai <> 0 THEN
      RAISE EXCEPTION '%: terpakai hanya diisi trigger kuota', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
    NEW.versi := 1;
    RETURN NEW;
  END IF;
  IF NEW.terpakai IS DISTINCT FROM OLD.terpakai AND pg_trigger_depth() <= 1 THEN
    RAISE EXCEPTION '%: terpakai hanya diubah trigger kuota', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - 'terpakai' - 'diubah_pada' - 'versi') = (to_jsonb(OLD) - 'terpakai' - 'diubah_pada' - 'versi') THEN
    NEW.diubah_pada := OLD.diubah_pada;
    NEW.versi := OLD.versi;
  ELSE
    NEW.versi := OLD.versi + 1;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "zz_aturan_diskon_jaga" BEFORE INSERT OR UPDATE ON "aturan_diskon"
  FOR EACH ROW EXECUTE FUNCTION jaga_aturan_promo();
--> statement-breakpoint
CREATE TRIGGER "zz_aturan_gratis_ongkir_jaga" BEFORE INSERT OR UPDATE ON "aturan_gratis_ongkir"
  FOR EACH ROW EXECUTE FUNCTION jaga_aturan_promo();
--> statement-breakpoint
-- Jaring `pemakaian_promo`:
--  INSERT: status DIRESERVASI / TIDAK_MEMENUHI saja; tagihan DITERBITKAN (FOR SHARE); akun = pembayar
--          atau peserta aktif; reservasi hidup akun < maks_per_akun (aturan dikunci FOR UPDATE, urutan
--          kunci sama dengan repo: invoice → aturan → pemakaian).
--  UPDATE: aturan/tagihan/akun tetap; status hanya maju DIRESERVASI → TERPAKAI | DILEPAS, dan hanya lewat
--          trigger status tagihan (pg_trigger_depth() >= 2) atau `lepasPemakaian` (penanda SET LOCAL
--          `nekat.lepas_pemakaian`, hanya → DILEPAS). Penanda ini mencegah salah pakai kode aplikasi,
--          BUKAN batas keamanan terhadap sesi DB yang sama (ia bisa men-set penanda sendiri).
--  DELETE: ditolak.
CREATE OR REPLACE FUNCTION cek_pemakaian_promo_maju() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  inv record;
  maks integer;
  n integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pemakaian_promo: baris tidak bisa dihapus'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('DIRESERVASI', 'TIDAK_MEMENUHI') THEN
      RAISE EXCEPTION 'pemakaian_promo: status awal % tidak diizinkan', NEW.status USING ERRCODE = 'check_violation';
    END IF;
    SELECT status, pembayar_akun_id INTO inv FROM invoice WHERE id = NEW.invoice_id FOR SHARE;
    IF NOT FOUND OR inv.status <> 'DITERBITKAN' THEN
      RAISE EXCEPTION 'pemakaian_promo: tagihan tidak aktif' USING ERRCODE = 'check_violation';
    END IF;
    IF inv.pembayar_akun_id <> NEW.akun_id AND NOT EXISTS (
      SELECT 1 FROM invoice_peserta ip JOIN peserta_grup pg ON pg.id = ip.peserta_id
       WHERE ip.invoice_id = NEW.invoice_id AND ip.aktif AND pg.akun_id = NEW.akun_id
    ) THEN
      RAISE EXCEPTION 'pemakaian_promo: akun bukan pembayar/peserta tagihan' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'DIRESERVASI' THEN
      IF NEW.aturan_diskon_id IS NOT NULL THEN
        SELECT maks_per_akun INTO maks FROM aturan_diskon WHERE id = NEW.aturan_diskon_id FOR UPDATE;
        SELECT count(*) INTO n FROM pemakaian_promo
         WHERE aturan_diskon_id = NEW.aturan_diskon_id AND akun_id = NEW.akun_id
           AND status IN ('DIRESERVASI', 'TERPAKAI');
      ELSE
        SELECT maks_per_akun INTO maks FROM aturan_gratis_ongkir WHERE id = NEW.aturan_gratis_ongkir_id FOR UPDATE;
        SELECT count(*) INTO n FROM pemakaian_promo
         WHERE aturan_gratis_ongkir_id = NEW.aturan_gratis_ongkir_id AND akun_id = NEW.akun_id
           AND status IN ('DIRESERVASI', 'TERPAKAI');
      END IF;
      IF maks IS NOT NULL AND n >= maks THEN
        RAISE EXCEPTION 'pemakaian_promo: batas per akun tercapai' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.aturan_diskon_id IS DISTINCT FROM OLD.aturan_diskon_id
     OR NEW.aturan_gratis_ongkir_id IS DISTINCT FROM OLD.aturan_gratis_ongkir_id
     OR NEW.invoice_id <> OLD.invoice_id
     OR NEW.akun_id <> OLD.akun_id THEN
    RAISE EXCEPTION 'pemakaian_promo: aturan, tagihan, dan akun tidak bisa diubah'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT (OLD.status = 'DIRESERVASI' AND NEW.status IN ('TERPAKAI', 'DILEPAS')) THEN
      RAISE EXCEPTION 'pemakaian_promo: status % tidak bisa berubah ke %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF pg_trigger_depth() < 2
       AND NOT (NEW.status = 'DILEPAS' AND coalesce(current_setting('nekat.lepas_pemakaian', true), '') = 'on') THEN
      RAISE EXCEPTION 'pemakaian_promo: status hanya diubah trigger tagihan atau lepasPemakaian'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "pemakaian_promo_maju" BEFORE INSERT OR UPDATE OR DELETE ON "pemakaian_promo"
  FOR EACH ROW EXECUTE FUNCTION cek_pemakaian_promo_maju();
--> statement-breakpoint
CREATE TRIGGER "aturan_diskon_tanpa_hapus" BEFORE DELETE ON "aturan_diskon"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "aturan_gratis_ongkir_tanpa_hapus" BEFORE DELETE ON "aturan_gratis_ongkir"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
