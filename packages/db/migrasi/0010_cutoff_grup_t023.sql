-- T-023 cut-off grup, expand-only (docs/spec/T-023-cutoff-grup.md §6):
--   Pertahanan berlapis "tolak perubahan keranjang setelah cut-off": selain tagihan terbit (0004 §6),
--   isi keranjang grup & anggota baru kini juga ditolak DB bila status grup bukan tahap pengumpulan
--   (DIBUKA/AKTIF), mis. grup BATAL karena cut-off tanpa tagihan (G9) atau DITAHAN/HARGA_TERKUNCI.
--   Aplikasi (T-022a) sudah menolak lebih dulu (cekBolehUbahKeranjang, SLOT_DITUTUP); trigger ini hanya
--   jaring pengaman. Tidak ada tabel/kolom yang diubah; hanya fungsi trigger yang diperketat.
--
-- URUTAN: setelah 0009 (PR #42, T-030, sudah di main). `when` jurnal 0010 > 0009 — Drizzle hanya
-- menjalankan migrasi yang `when`-nya lebih baru dari migrasi terakhir yang tercatat.
-- Tanpa snapshot meta 0010: perubahan hanya fungsi trigger (tidak tercatat di snapshot Drizzle).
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
--> statement-breakpoint

-- T-023 putaran 1 (audit keamanan): status & snapshot cut-off hanya maju. Mencegah "reset lalu ulang"
-- (status/kolom dikembalikan lalu cut-off berjalan lagi → kredit kedua).
--
-- 1. Grup: status akhir (BATAL, GAGAL, SELESAI) tidak berubah; status pasca cut-off tidak kembali ke tahap
--    pengumpulan/tagihan (DIBUKA, AKTIF, TAGIHAN_TERBIT).
CREATE OR REPLACE FUNCTION cek_grup_status_maju() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status IN ('BATAL', 'GAGAL', 'SELESAI') THEN
      RAISE EXCEPTION 'grup_status_akhir: % tidak bisa berubah ke %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status NOT IN ('DIBUKA', 'AKTIF', 'TAGIHAN_TERBIT')
       AND NEW.status IN ('DIBUKA', 'AKTIF', 'TAGIHAN_TERBIT') THEN
      RAISE EXCEPTION 'grup_status_mundur: % tidak bisa kembali ke %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "grup_status_maju" BEFORE UPDATE OF status ON "grup"
  FOR EACH ROW EXECUTE FUNCTION cek_grup_status_maju();
--> statement-breakpoint

-- 2. Peserta: setelah harga dikunci (TERKUNCI dan sesudahnya) tidak kembali ke LUNAS (melengkapi 0004 §7).
CREATE OR REPLACE FUNCTION cek_peserta_tidak_mundur_setelah_kunci() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('TERKUNCI', 'DIPROSES', 'DIKIRIM', 'SIAP_DIAMBIL', 'DITERIMA', 'DITOLAK', 'TIDAK_DIAMBIL')
     AND NEW.status = 'LUNAS' THEN
    RAISE EXCEPTION 'peserta_status_mundur: % → LUNAS tidak diizinkan', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "peserta_grup_tidak_mundur_setelah_kunci" BEFORE UPDATE OF status ON "peserta_grup"
  FOR EACH ROW EXECUTE FUNCTION cek_peserta_tidak_mundur_setelah_kunci();
--> statement-breakpoint

-- 3. Baris invoice: kolom cut-off sekali tulis; snapshot harga (K-15) tidak berubah setelah invoice LUNAS.
CREATE OR REPLACE FUNCTION cek_baris_invoice_snapshot() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF (OLD.harga_final_rp IS NOT NULL AND NEW.harga_final_rp IS DISTINCT FROM OLD.harga_final_rp)
     OR (OLD.modal_cutoff_rp IS NOT NULL AND NEW.modal_cutoff_rp IS DISTINCT FROM OLD.modal_cutoff_rp)
     OR (OLD.nilai_bersih_final_rp IS NOT NULL
         AND NEW.nilai_bersih_final_rp IS DISTINCT FROM OLD.nilai_bersih_final_rp)
     OR (OLD.qty_teralokasi IS NOT NULL AND NEW.qty_teralokasi IS DISTINCT FROM OLD.qty_teralokasi) THEN
    RAISE EXCEPTION 'baris_cutoff_sekali_tulis: kolom cut-off baris % sudah terisi', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.harga_dibayar_rp IS DISTINCT FROM OLD.harga_dibayar_rp
     OR NEW.modal_snapshot_rp IS DISTINCT FROM OLD.modal_snapshot_rp
     OR NEW.qty IS DISTINCT FROM OLD.qty
     OR NEW.potongan_baris_rp IS DISTINCT FROM OLD.potongan_baris_rp
     OR NEW.subsidi_ongkir_baris_rp IS DISTINCT FROM OLD.subsidi_ongkir_baris_rp
     OR NEW.nilai_rp IS DISTINCT FROM OLD.nilai_rp
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
     OR NEW.peserta_id IS DISTINCT FROM OLD.peserta_id THEN
    SELECT i.status INTO st FROM invoice i WHERE i.id = OLD.invoice_id;
    IF st = 'LUNAS' THEN
      RAISE EXCEPTION 'baris_snapshot_lunas: snapshot baris % tidak bisa diubah setelah lunas', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "baris_invoice_snapshot_tetap" BEFORE UPDATE ON "baris_invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_baris_invoice_snapshot();
--> statement-breakpoint

-- 4. Keranjang tidak bisa dipindah/dibuat ke grup yang tidak lagi mengumpulkan (temuan audit 4).
CREATE OR REPLACE FUNCTION tolak_keranjang_ke_grup_tutup() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  st text;
  terbit timestamptz;
BEGIN
  IF NEW.grup_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.grup_id IS DISTINCT FROM OLD.grup_id) THEN
    SELECT g.status, g.tagihan_diterbitkan_pada INTO st, terbit FROM grup g WHERE g.id = NEW.grup_id FOR SHARE;
    IF terbit IS NOT NULL THEN
      RAISE EXCEPTION 'grup_tagihan_terbit: tidak bisa menambah anggota setelah tagihan terbit'
        USING ERRCODE = 'check_violation';
    END IF;
    IF st NOT IN ('DIBUKA', 'AKTIF') THEN
      RAISE EXCEPTION 'grup_tutup: keranjang tidak bisa masuk grup berstatus %', st
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "keranjang_tolak_grup_tutup" BEFORE INSERT OR UPDATE OF grup_id ON "keranjang"
  FOR EACH ROW EXECUTE FUNCTION tolak_keranjang_ke_grup_tutup();
