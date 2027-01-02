-- T-080a multi-gudang: paket & daftar antar bergudang (ADR-0002 K5 §6; docs/spec/T-077-multi-gudang.md §7.2). Tanpa
-- angka bisnis.
-- EXPAND-ONLY: kolom NULL baru, indeks, fungsi/trigger baru atau diganti. Tidak ada DROP, RENAME, perubahan tipe.
--   1. `paket.gudang_id` & `daftar_antar.gudang_id` (uuid NULL, FK `gudang` RESTRICT — pagar `periksaFkLokasi`).
--      NOT NULL baru di T-080b, sesudah kode T-080a berjalan (jendela deploy).
--   2. Isi ulang `paket` ← gudang pemenuhan grup / pesanan individu, TANPA bypass: `cek_paket_status_maju` (versi
--      0030) tidak memeriksa kolom baru dan status tidak berubah. Catatan: `paket_diubah_pada` menaikkan
--      `diubah_pada` (= versi optimistik panel) sekali; panel yang terbuka saat migrasi mendapat KONFLIK sekali.
--   3. Isi ulang `daftar_antar` di bawah append-only (B2): DISABLE TRIGGER → UPDATE dari gudang paket stop (wajib
--      tepat satu per daftar; > 1 → RAISE → migrasi gagal) / tanpa stop ← gudang zona slot → ENABLE TRIGGER. Satu
--      transaksi migrasi (ALTER TABLE memegang SHARE ROW EXCLUSIVE sampai commit). Pintu GUC permanen TIDAK dipakai.
--   4. Trigger jendela deploy (kode lama di atas skema baru):
--      - `paket_gudang_pemenuhan` BEFORE INSERT: NULL → diisi gudang pemenuhan; diisi berbeda → tolak (MG-I3).
--      - `daftar_antar_isi_gudang` BEFORE INSERT: HANYA bila NULL ← gudang zona slot (benar selama
--        MULTI_GUDANG_AKTIF=false, K7). Diganti "tolak bila NULL" di T-080b. Nilai eksplisit dipakai apa adanya.
--      - `daftar_antar_stop_gudang` BEFORE INSERT: `paket.gudang_id` wajib = `daftar_antar.gudang_id` (MG-I3).
--   5. `cek_paket_status_maju` (CREATE OR REPLACE dari versi terakhir 0030) + `gudang_id` sebagai identitas tetap
--      (MG-I1), dipasang SESUDAH isi ulang. `daftar_antar.gudang_id` tetap lewat `daftar_antar_append_only`.
--   6. Indeks `paket (gudang_id, slot_kirim_id, status)`, `daftar_antar (slot_kirim_id, gudang_id, versi DESC)`.
--      UK `daftar_antar_slot_versi_uk` dipertahankan (versi tetap berurutan per slot, K5).
--   7. Carry-over review T-079: `admin_gudang` menolak TRUNCATE (pola `tolak_truncate` 0025).
-- Urutan kunci (pembayaran.md §3.5): trigger hanya MEMBACA grup / pesanan_individu / slot / zona / paket /
-- daftar_antar tanpa FOR SHARE/UPDATE; INSERT paket tetap hanya KEY SHARE gudang & drop point lewat FK.
-- NOMOR: 0041 (sesudah 0040_stok_gudang_t079). `when` 1799400000000 > 0040 (1799300000000).

-- 1. Kolom ------------------------------------------------------------------------------------------------------
ALTER TABLE "paket" ADD COLUMN "gudang_id" uuid REFERENCES "gudang"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "daftar_antar" ADD COLUMN "gudang_id" uuid REFERENCES "gudang"("id") ON DELETE RESTRICT;
--> statement-breakpoint

-- 2. Isi ulang paket (tanpa bypass) -----------------------------------------------------------------------------
UPDATE "paket" p
   SET gudang_id = COALESCE(
     (SELECT g.gudang_id FROM grup g WHERE g.id = p.grup_id),
     (SELECT pi.gudang_id FROM pesanan_individu pi WHERE pi.invoice_id = p.invoice_id))
 WHERE p.gudang_id IS NULL;
--> statement-breakpoint
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM paket WHERE gudang_id IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION 'T-080a: % paket tanpa gudang pemenuhan (grup/pesanan individu) — perbaiki data (tercatat), lalu ulangi migrasi', n
      USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint

-- 3. Isi ulang daftar antar di bawah append-only ----------------------------------------------------------------
DO $$
DECLARE n bigint; contoh text;
BEGIN
  SELECT count(*), min(x.id::text) INTO n, contoh FROM (
    SELECT s.daftar_antar_id AS id FROM daftar_antar_stop s JOIN paket p ON p.id = s.paket_id
     GROUP BY s.daftar_antar_id HAVING count(DISTINCT p.gudang_id) > 1) x;
  IF n > 0 THEN
    RAISE EXCEPTION 'T-080a DAFTAR_ANTAR_CAMPUR_GUDANG: % daftar antar memuat paket > 1 gudang (mis. %) — jalankan periksa-multi-gudang, perbaiki data (tercatat), lalu ulangi migrasi', n, contoh
      USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "daftar_antar" DISABLE TRIGGER "daftar_antar_append_only";
--> statement-breakpoint
UPDATE "daftar_antar" d
   SET gudang_id = COALESCE(
     (SELECT min(p.gudang_id::text)::uuid FROM daftar_antar_stop s JOIN paket p ON p.id = s.paket_id
       WHERE s.daftar_antar_id = d.id),
     (SELECT z.gudang_id FROM slot_kirim sk JOIN zona z ON z.id = sk.zona_id WHERE sk.id = d.slot_kirim_id))
 WHERE d.gudang_id IS NULL;
--> statement-breakpoint
ALTER TABLE "daftar_antar" ENABLE TRIGGER "daftar_antar_append_only";
--> statement-breakpoint

-- 4. Trigger jendela deploy & konsistensi (MG-I3) ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION paket_gudang_pemenuhan() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE v_gudang uuid;
BEGIN
  IF NEW.grup_id IS NOT NULL THEN
    SELECT g.gudang_id INTO v_gudang FROM public.grup g WHERE g.id = NEW.grup_id;
  ELSE
    SELECT pi.gudang_id INTO v_gudang FROM public.pesanan_individu pi WHERE pi.invoice_id = NEW.invoice_id;
  END IF;
  IF v_gudang IS NULL THEN
    RAISE EXCEPTION 'paket_gudang (MG-I3): gudang pemenuhan paket tidak ditemukan' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.gudang_id IS NULL THEN
    NEW.gudang_id := v_gudang;
  ELSIF NEW.gudang_id IS DISTINCT FROM v_gudang THEN
    RAISE EXCEPTION 'paket_gudang (MG-I3): gudang paket wajib = gudang pemenuhan grup/pesanan'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "paket_gudang_pemenuhan" BEFORE INSERT ON "paket"
  FOR EACH ROW EXECUTE FUNCTION paket_gudang_pemenuhan();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION daftar_antar_isi_gudang() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Jendela deploy (K7: satu gudang aktif): kode lama tanpa gudang → gudang zona slot. T-080b: tolak bila NULL.
  IF NEW.gudang_id IS NULL THEN
    SELECT z.gudang_id INTO NEW.gudang_id
      FROM public.slot_kirim s JOIN public.zona z ON z.id = s.zona_id
     WHERE s.id = NEW.slot_kirim_id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "daftar_antar_isi_gudang" BEFORE INSERT ON "daftar_antar"
  FOR EACH ROW EXECUTE FUNCTION daftar_antar_isi_gudang();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_daftar_antar_stop_gudang() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE v_paket uuid; v_daftar uuid;
BEGIN
  SELECT p.gudang_id INTO v_paket FROM public.paket p WHERE p.id = NEW.paket_id;
  SELECT d.gudang_id INTO v_daftar FROM public.daftar_antar d WHERE d.id = NEW.daftar_antar_id;
  IF v_paket IS NULL OR v_daftar IS NULL OR v_paket <> v_daftar THEN
    RAISE EXCEPTION 'daftar_antar_stop_gudang (MG-I3): gudang paket wajib = gudang daftar antar'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "daftar_antar_stop_gudang" BEFORE INSERT ON "daftar_antar_stop"
  FOR EACH ROW EXECUTE FUNCTION cek_daftar_antar_stop_gudang();
--> statement-breakpoint

-- 5. Status paket hanya maju (0030) + gudang_id identitas tetap (MG-I1). Isi lain fungsi SAMA dengan 0030. -------
CREATE OR REPLACE FUNCTION cek_paket_status_maju() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.grup_id IS DISTINCT FROM OLD.grup_id OR NEW.peserta_id IS DISTINCT FROM OLD.peserta_id
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
     OR NEW.nomor IS DISTINCT FROM OLD.nomor
     OR NEW.cara_kirim IS DISTINCT FROM OLD.cara_kirim OR NEW.berat_gram IS DISTINCT FROM OLD.berat_gram
     OR NEW.jumlah_unit IS DISTINCT FROM OLD.jumlah_unit
     OR NEW.berat_tidak_lengkap IS DISTINCT FROM OLD.berat_tidak_lengkap THEN
    RAISE EXCEPTION 'paket_tetap: identitas/isi paket tidak bisa diubah' USING ERRCODE = 'check_violation';
  END IF;
  -- T-080a (MG-I1): gudang pemenuhan paket tidak berubah setelah INSERT (termasuk jadwal ulang & antar gagal).
  IF NEW.gudang_id IS DISTINCT FROM OLD.gudang_id THEN
    RAISE EXCEPTION 'paket_gudang_tetap (MG-I1): gudang paket tidak bisa diubah' USING ERRCODE = 'check_violation';
  END IF;
  -- (a) jadwal ulang (IND-04).
  IF NEW.slot_kirim_id IS DISTINCT FROM OLD.slot_kirim_id OR NEW.jadwal_ulang_ke IS DISTINCT FROM OLD.jadwal_ulang_ke THEN
    IF OLD.invoice_id IS NULL OR OLD.cara_kirim <> 'ANTAR_RUMAH' OR OLD.antar_gagal OR NEW.antar_gagal
       OR OLD.status NOT IN ('DIKEMAS', 'DIKIRIM') OR NEW.status <> 'DIKEMAS'
       OR NEW.jadwal_ulang_ke <> OLD.jadwal_ulang_ke + 1
       OR NEW.dikirim_pada IS NOT NULL OR NEW.siap_diambil_pada IS NOT NULL OR NEW.diterima_pada IS NOT NULL
       OR NEW.tidak_diambil_pada IS NOT NULL OR NEW.kembali_pada IS NOT NULL OR NEW.drop_point_id IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM public.jadwal_ulang_antar j
                       WHERE j.paket_id = OLD.id AND j.ke = NEW.jadwal_ulang_ke
                         AND j.slot_asal_id = OLD.slot_kirim_id AND j.slot_tujuan_id = NEW.slot_kirim_id) THEN
      RAISE EXCEPTION 'paket_jadwal_ulang: slot paket hanya berubah lewat jadwal ulang yang tercatat (IND-04)'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.kembali_pada IS DISTINCT FROM OLD.kembali_pada AND NOT (NEW.status = 'KEMBALI' AND OLD.status <> 'KEMBALI') THEN
    RAISE EXCEPTION 'paket_tetap: waktu kembali hanya diisi saat status KEMBALI' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    IF NEW.antar_gagal IS DISTINCT FROM OLD.antar_gagal OR NEW.drop_point_id IS DISTINCT FROM OLD.drop_point_id
       OR NEW.dikirim_pada IS DISTINCT FROM OLD.dikirim_pada
       OR NEW.siap_diambil_pada IS DISTINCT FROM OLD.siap_diambil_pada
       OR NEW.diterima_pada IS DISTINCT FROM OLD.diterima_pada
       OR NEW.tidak_diambil_pada IS DISTINCT FROM OLD.tidak_diambil_pada THEN
      RAISE EXCEPTION 'paket_tetap: kolom status hanya berubah bersama status' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- (b) barang kembali (IND-05).
  IF NEW.status = 'KEMBALI' THEN
    IF OLD.invoice_id IS NULL OR OLD.status NOT IN ('DIKEMAS', 'DIKIRIM') OR NEW.kembali_pada IS NULL
       OR NEW.antar_gagal IS DISTINCT FROM OLD.antar_gagal OR NEW.drop_point_id IS DISTINCT FROM OLD.drop_point_id
       OR NEW.dikirim_pada IS DISTINCT FROM OLD.dikirim_pada
       OR NEW.siap_diambil_pada IS DISTINCT FROM OLD.siap_diambil_pada
       OR NEW.diterima_pada IS DISTINCT FROM OLD.diterima_pada
       OR NEW.tidak_diambil_pada IS DISTINCT FROM OLD.tidak_diambil_pada
       OR NOT EXISTS (SELECT 1 FROM public.retur_paket r WHERE r.paket_id = OLD.id) THEN
      RAISE EXCEPTION 'paket_kembali: % → KEMBALI hanya untuk paket individu dengan retur tercatat', OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT (
       (OLD.cara_kirim = 'ANTAR_RUMAH' AND (
          (OLD.status = 'DIKEMAS' AND NEW.status = 'DIKIRIM')
          OR (OLD.status = 'DIKIRIM' AND NEW.status IN ('DITERIMA', 'SIAP_DIAMBIL'))
          OR (OLD.status = 'SIAP_DIAMBIL' AND NEW.status IN ('DITERIMA', 'TIDAK_DIAMBIL'))))
       OR (OLD.cara_kirim = 'DROP_POINT' AND (
          (OLD.status = 'DIKEMAS' AND NEW.status = 'SIAP_DIAMBIL')
          OR (OLD.status = 'SIAP_DIAMBIL' AND NEW.status IN ('DITERIMA', 'TIDAK_DIAMBIL'))))
     ) THEN
    RAISE EXCEPTION 'paket_status_maju: % → % tidak diizinkan untuk %', OLD.status, NEW.status, OLD.cara_kirim
      USING ERRCODE = 'check_violation';
  END IF;
  IF (OLD.dikirim_pada IS NOT NULL AND NEW.dikirim_pada IS DISTINCT FROM OLD.dikirim_pada)
     OR (OLD.siap_diambil_pada IS NOT NULL AND NEW.siap_diambil_pada IS DISTINCT FROM OLD.siap_diambil_pada)
     OR (OLD.antar_gagal AND NOT NEW.antar_gagal)
     OR (OLD.drop_point_id IS NOT NULL AND NEW.drop_point_id IS DISTINCT FROM OLD.drop_point_id) THEN
    RAISE EXCEPTION 'paket_tetap: riwayat tahap tidak bisa ditimpa' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- 6. Indeks -----------------------------------------------------------------------------------------------------
CREATE INDEX "paket_gudang_slot_status_idx" ON "paket" ("gudang_id", "slot_kirim_id", "status");
--> statement-breakpoint
CREATE INDEX "daftar_antar_slot_gudang_versi_idx" ON "daftar_antar" ("slot_kirim_id", "gudang_id", "versi" DESC);
--> statement-breakpoint

-- 7. admin_gudang menolak TRUNCATE (carry-over review T-079) ----------------------------------------------------
CREATE TRIGGER "admin_gudang_tolak_truncate" BEFORE TRUNCATE ON "admin_gudang"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
