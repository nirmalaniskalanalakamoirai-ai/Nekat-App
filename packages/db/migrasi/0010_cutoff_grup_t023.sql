-- T-023 cut-off grup, expand-only (docs/spec/T-023-cutoff-grup.md §6):
--   Pertahanan berlapis "tolak perubahan keranjang setelah cut-off": selain tagihan terbit (0004 §6),
--   isi keranjang grup & anggota baru kini juga ditolak DB bila status grup bukan tahap pengumpulan
--   (DIBUKA/AKTIF), mis. grup BATAL karena cut-off tanpa tagihan (G9) atau DITAHAN/HARGA_TERKUNCI.
--   Aplikasi (T-022a) sudah menolak lebih dulu (cekBolehUbahKeranjang, SLOT_DITUTUP); trigger ini hanya
--   jaring pengaman. Tidak ada tabel/kolom yang diubah; hanya fungsi trigger yang diperketat.
--
-- URUTAN MERGE: migrasi ini WAJIB diterapkan SETELAH 0009 (PR #42, T-030). Drizzle hanya menjalankan
-- migrasi yang `when`-nya lebih baru dari migrasi terakhir yang tercatat, jadi 0009 yang di-merge
-- belakangan akan dilewati di database yang sudah menjalankan 0010. Merge #42 dulu, lalu PR ini.
CREATE OR REPLACE FUNCTION tolak_peserta_setelah_tagihan() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  terbit timestamptz;
  st text;
BEGIN
  SELECT g.tagihan_diterbitkan_pada, g.status INTO terbit, st FROM grup g WHERE g.id = NEW.grup_id FOR SHARE;
  IF terbit IS NOT NULL THEN
    RAISE EXCEPTION 'grup_tagihan_terbit: tidak bisa menambah anggota setelah tagihan terbit'
      USING ERRCODE = 'check_violation';
  END IF;
  IF st NOT IN ('DIBUKA', 'AKTIF') THEN
    RAISE EXCEPTION 'grup_tutup: tidak bisa menambah anggota pada grup berstatus %', st
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION tolak_item_setelah_tagihan() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  k_baru uuid;
  k_lama uuid;
BEGIN
  IF TG_OP <> 'DELETE' THEN
    k_baru := NEW.keranjang_id;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    k_lama := OLD.keranjang_id;
  END IF;
  -- Kunci baris grup terkait (bila keranjang grup) lalu periksa; keranjang pribadi tidak terkena.
  PERFORM 1 FROM keranjang k JOIN grup g ON g.id = k.grup_id
    WHERE k.id IN (k_baru, k_lama)
    FOR SHARE OF g;
  PERFORM 1 FROM keranjang k JOIN grup g ON g.id = k.grup_id
    WHERE k.id IN (k_baru, k_lama) AND g.tagihan_diterbitkan_pada IS NOT NULL;
  IF FOUND THEN
    RAISE EXCEPTION 'grup_tagihan_terbit: isi keranjang grup terkunci setelah tagihan terbit (%)', TG_OP
      USING ERRCODE = 'check_violation';
  END IF;
  -- T-023: grup yang sudah keluar dari tahap pengumpulan (cut-off, batal, ditahan, …) juga terkunci.
  PERFORM 1 FROM keranjang k JOIN grup g ON g.id = k.grup_id
    WHERE k.id IN (k_baru, k_lama) AND g.status NOT IN ('DIBUKA', 'AKTIF');
  IF FOUND THEN
    RAISE EXCEPTION 'grup_tutup: isi keranjang grup terkunci, grup tidak lagi mengumpulkan (%)', TG_OP
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
