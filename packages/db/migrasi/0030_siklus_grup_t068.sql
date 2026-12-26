-- T-068 (siklus grup, keputusan sementara §17): pagar DB untuk O-09 — host memindah grup ke slot lain SEBELUM
-- tagihan terbit. Mengganti fungsi trigger `grup_pindah_slot` (0016) tanpa mengubah cabang F-21.
--
-- PENOMORAN: dibuat dari main (0029). PR #92/#93/#94 menambah 0030/0031; bila salah satunya masuk lebih dulu,
-- berkas ini WAJIB dinomori ulang menjadi 0032 (idx jurnal 32). `when` (1798400000000) sudah lebih besar dari
-- 0031 (1798200000000) sehingga cukup ganti nama berkas + idx/tag jurnal.
--
-- Cabang yang diizinkan (selain itu ditolak `check_violation`):
--   a. F-21: slot asal DIBATALKAN, tujuan DIBUKA zona sama dengan cut-off setelah now() (BT-02, baru), grup
--      HARGA_TERKUNCI.
--   b. O-09: grup DIBUKA/AKTIF tanpa tagihan (lama & baru), slot asal DIBUKA, tujuan DIBUKA di zona yang
--      sama dengan cut-off setelah now(). Status slot dibaca FOR SHARE (pemindah sudah memegang kedua slot
--      FOR SHARE urut id; tidak menambah antrean baru).
CREATE OR REPLACE FUNCTION cek_grup_pindah_slot() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  asal record;
  tujuan record;
BEGIN
  IF NEW.slot_kirim_id IS NOT DISTINCT FROM OLD.slot_kirim_id THEN
    RETURN NEW;
  END IF;
  SELECT status, zona_id INTO asal FROM public.slot_kirim WHERE id = OLD.slot_kirim_id FOR SHARE;
  SELECT status, zona_id, cut_off_pada INTO tujuan FROM public.slot_kirim WHERE id = NEW.slot_kirim_id FOR SHARE;
  IF tujuan.status IS DISTINCT FROM 'DIBUKA' OR tujuan.zona_id IS DISTINCT FROM asal.zona_id
     OR NEW.zona_id IS DISTINCT FROM tujuan.zona_id THEN
    RAISE EXCEPTION 'grup_pindah_slot: slot tujuan wajib DIBUKA di zona yang sama'
      USING ERRCODE = 'check_violation';
  END IF;
  -- b. O-09: sebelum tagihan terbit.
  IF OLD.status IN ('DIBUKA', 'AKTIF') AND NEW.status IN ('DIBUKA', 'AKTIF')
     AND OLD.tagihan_diterbitkan_pada IS NULL AND NEW.tagihan_diterbitkan_pada IS NULL THEN
    IF asal.status IS DISTINCT FROM 'DIBUKA' THEN
      RAISE EXCEPTION 'grup_pindah_slot: slot asal tidak DIBUKA (O-09)' USING ERRCODE = 'check_violation';
    END IF;
    IF tujuan.cut_off_pada IS NULL OR tujuan.cut_off_pada <= now() THEN
      RAISE EXCEPTION 'grup_pindah_slot: cut-off slot tujuan sudah lewat (O-09)'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- a. F-21.
  IF asal.status IS DISTINCT FROM 'DIBATALKAN' THEN
    RAISE EXCEPTION 'grup_pindah_slot: slot asal belum DIBATALKAN' USING ERRCODE = 'check_violation';
  END IF;
  -- BT-02 (pertahanan berlapis): cut-off slot pengganti F-21 belum lewat.
  IF tujuan.cut_off_pada IS NULL OR tujuan.cut_off_pada <= now() THEN
    RAISE EXCEPTION 'grup_pindah_slot: cut-off slot tujuan sudah lewat (F-21, BT-02)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'HARGA_TERKUNCI' OR NEW.status <> 'HARGA_TERKUNCI' THEN
    RAISE EXCEPTION 'grup_pindah_slot: hanya grup HARGA_TERKUNCI yang dipindah (F-21), status %', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
