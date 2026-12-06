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
    -- Harga sudah dikunci (putaran 2 audit N3): tidak kembali ke evaluasi/tahan.
    IF OLD.status IN ('HARGA_TERKUNCI', 'DIPROSES')
       AND NEW.status IN ('CUT_OFF', 'DITAHAN', 'LANJUT_SATUAN') THEN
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

-- 2. Peserta: setelah harga dikunci (TERKUNCI dan sesudahnya) dan dari DANA_DITAHAN (F-10, hanya ke
--    DIREFUND lewat admin) tidak kembali ke LUNAS (melengkapi 0004 §7).
CREATE OR REPLACE FUNCTION cek_peserta_tidak_mundur_setelah_kunci() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('TERKUNCI', 'DIPROSES', 'DIKIRIM', 'SIAP_DIAMBIL', 'DITERIMA', 'DITOLAK', 'TIDAK_DIAMBIL',
                    'DANA_DITAHAN')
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

-- 3. Baris invoice: kolom cut-off sekali tulis; snapshot (K-15) tetap setelah invoice berstatus final
--    (LUNAS, KEDALUWARSA, DIBATALKAN, DIGANTI): tidak ada INSERT/DELETE baris, kolom snapshot tidak berubah.
--    `dibatalkan` hanya boleh berubah selama invoice belum LUNAS — jalur K-29 (batal per baris setelah
--    lunas) belum ada; bila dibangun (T-033/T-034), trigger ini dilonggarkan khusus jalur itu.
CREATE OR REPLACE FUNCTION cek_baris_invoice_snapshot() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT i.status INTO st FROM invoice i
   WHERE i.id = CASE WHEN TG_OP = 'INSERT' THEN NEW.invoice_id ELSE OLD.invoice_id END;
  IF TG_OP IN ('INSERT', 'DELETE') THEN
    IF st IN ('LUNAS', 'KEDALUWARSA', 'DIBATALKAN', 'DIGANTI') THEN
      RAISE EXCEPTION 'baris_snapshot_final: % baris tidak diizinkan pada invoice %', TG_OP, st
        USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  IF (OLD.harga_final_rp IS NOT NULL AND NEW.harga_final_rp IS DISTINCT FROM OLD.harga_final_rp)
     OR (OLD.modal_cutoff_rp IS NOT NULL AND NEW.modal_cutoff_rp IS DISTINCT FROM OLD.modal_cutoff_rp)
     OR (OLD.nilai_bersih_final_rp IS NOT NULL
         AND NEW.nilai_bersih_final_rp IS DISTINCT FROM OLD.nilai_bersih_final_rp)
     OR (OLD.qty_teralokasi IS NOT NULL AND NEW.qty_teralokasi IS DISTINCT FROM OLD.qty_teralokasi) THEN
    RAISE EXCEPTION 'baris_cutoff_sekali_tulis: kolom cut-off baris % sudah terisi', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF st IN ('LUNAS', 'KEDALUWARSA', 'DIBATALKAN', 'DIGANTI') AND (
       NEW.harga_dibayar_rp IS DISTINCT FROM OLD.harga_dibayar_rp
       OR NEW.modal_snapshot_rp IS DISTINCT FROM OLD.modal_snapshot_rp
       OR NEW.qty IS DISTINCT FROM OLD.qty
       OR NEW.potongan_baris_rp IS DISTINCT FROM OLD.potongan_baris_rp
       OR NEW.subsidi_ongkir_baris_rp IS DISTINCT FROM OLD.subsidi_ongkir_baris_rp
       OR NEW.nilai_rp IS DISTINCT FROM OLD.nilai_rp
       OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
       OR NEW.peserta_id IS DISTINCT FROM OLD.peserta_id
       OR NEW.level_harga IS DISTINCT FROM OLD.level_harga
       OR NEW.satuan_jual_id IS DISTINCT FROM OLD.satuan_jual_id
       OR NEW.bebas_ppn IS DISTINCT FROM OLD.bebas_ppn
       OR NEW.jenis IS DISTINCT FROM OLD.jenis
       OR NEW.versi_harga IS DISTINCT FROM OLD.versi_harga
       OR NEW.ppn_baris_rp IS DISTINCT FROM OLD.ppn_baris_rp
       OR NEW.dpp_baris_rp IS DISTINCT FROM OLD.dpp_baris_rp) THEN
    RAISE EXCEPTION 'baris_snapshot_lunas: snapshot baris % tidak bisa diubah setelah invoice %', OLD.id, st
      USING ERRCODE = 'check_violation';
  END IF;
  IF st = 'LUNAS' AND (NEW.dibatalkan IS DISTINCT FROM OLD.dibatalkan
                         OR NEW.dibatalkan_alasan IS DISTINCT FROM OLD.dibatalkan_alasan) THEN
    RAISE EXCEPTION 'baris_snapshot_lunas: pembatalan baris % setelah lunas belum didukung (K-29)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "baris_invoice_snapshot_tetap" BEFORE INSERT OR UPDATE OR DELETE ON "baris_invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_baris_invoice_snapshot();
--> statement-breakpoint

-- 3b. Reservasi stok baris invoice final: tidak dibuat/dihapus/dipindah; status hanya maju
--     (AKTIF → TERPAKAI/DILEPAS, TERPAKAI → DILEPAS). Perubahan status oleh cut-off & pelepasan tetap boleh.
CREATE OR REPLACE FUNCTION cek_reservasi_invoice_final() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT i.status INTO st FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
   WHERE b.id = CASE WHEN TG_OP = 'INSERT' THEN NEW.baris_invoice_id ELSE OLD.baris_invoice_id END;
  IF TG_OP IN ('INSERT', 'DELETE') THEN
    IF st IN ('LUNAS', 'KEDALUWARSA', 'DIBATALKAN', 'DIGANTI') THEN
      RAISE EXCEPTION 'reservasi_invoice_final: % reservasi tidak diizinkan pada invoice %', TG_OP, st
        USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  IF st IN ('LUNAS', 'KEDALUWARSA', 'DIBATALKAN', 'DIGANTI') AND (
       NEW.baris_invoice_id IS DISTINCT FROM OLD.baris_invoice_id
       OR NEW.sku_id IS DISTINCT FROM OLD.sku_id
       OR NEW.gudang_id IS DISTINCT FROM OLD.gudang_id
       OR NEW.qty_satuan_dasar IS DISTINCT FROM OLD.qty_satuan_dasar) THEN
    RAISE EXCEPTION 'reservasi_invoice_final: reservasi % tidak bisa diubah setelah invoice %', OLD.id, st
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND (OLD.status = 'DILEPAS' OR NEW.status = 'AKTIF') THEN
    RAISE EXCEPTION 'reservasi_status_mundur: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "reservasi_stok_invoice_final" BEFORE INSERT OR UPDATE OR DELETE ON "reservasi_stok"
  FOR EACH ROW EXECUTE FUNCTION cek_reservasi_invoice_final();
--> statement-breakpoint

-- 3c. Putaran 2 audit N2: refund ALOKASI cut-off maksimal SATU entri per baris, apa pun slotnya (kunci
--     memuat `cutoff:{slot}`). Pagar kode di ledger T-021 memeriksa lebih dulu; indeks ini lapis terakhir.
--     Tidak dimodelkan di skema Drizzle (indeks ekspresi LIKE), sama seperti aturan 0002/0004.
CREATE UNIQUE INDEX "ledger_refund_alokasi_satu_per_baris_uk" ON "ledger_saldo" ("referensi_id")
  WHERE jenis = 'REFUND' AND referensi_jenis = 'BARIS_INVOICE'
    AND kunci_idempotensi LIKE 'refund:%:ALOKASI:%';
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
