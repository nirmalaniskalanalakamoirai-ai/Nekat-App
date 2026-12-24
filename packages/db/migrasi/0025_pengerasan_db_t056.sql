-- T-056 pengerasan DB sebelum production (AH-12, keputusan-terbuka; audit O-3 T-055). EXPAND-ONLY: hanya
-- menambah atribut fungsi, trigger, dan indeks; tidak ada kolom/tabel yang dihapus, tidak ada data diubah.
--   1. `search_path = pg_catalog, public, pg_temp` untuk SEMUA fungsi/prosedur di skema public (CWE-426:
--      tanpa search_path tetap, TEMP TABLE / objek bernama sama di skema lain bisa "menyamar" sebagai tabel
--      yang dibaca fungsi trigger). Fungsi 0018+ sudah; ~50 fungsi 0000–0017 (tolak_ubah_append_only,
--      cek_reservasi_invoice_final, status_invoice_terkunci, outbox_wa_isi_kolom, uuid_v7, …) belum, dan
--      anonimkan_akun / pangkas_webhook_payload memakai `public, pg_temp` (tanpa pg_catalog di depan).
--      Lewat ALTER ROUTINE … SET (tanpa menulis ulang badan fungsi): semua rujukan tak berkualifikasi di
--      badan fungsi memang tabel/fungsi public atau pg_catalog. Fungsi anggota extension dilewati.
--      Fungsi BARU wajib menulis `SET search_path = pg_catalog, public, pg_temp` sendiri; tes
--      `pengerasan-db.int.test.ts` menolak fungsi public tanpa search_path itu.
--   2. TRUNCATE ditolak (BEFORE TRUNCATE FOR EACH STATEMENT) pada semua tabel yang punya trigger penjaga
--      DELETE: trigger baris UPDATE/DELETE TIDAK berjalan untuk TRUNCATE, jadi ledger/log/riwayat bisa dikosongkan
--      diam-diam. laporan_harian, log_status_cod, status_cod, ambang_kpi_cod sudah (0020/0021). Role aplikasi
--      `nekat_app` juga tidak diberi hak TRUNCATE (lihat docs/panduan/peran-database.md); trigger ini
--      menahan pemilik/migrator dan sesi lain yang punya hak itu.
--   3. Baris BARANG `baris_invoice` WAJIB memuat φ PPN (ppn_faktor_pembilang/penyebut) saat INSERT (O-3
--      T-055). Tanpa φ, CHECK lantai harga tanpa PPN (0014/0024) lolos begitu saja (cabang "φ kosong").
--      Penulis production (checkout grup `repo/checkout.ts`, pesanan individu `repo/pesanan-individu.ts`)
--      sudah selalu mengisi φ. Trigger BEFORE INSERT (bukan CHECK) agar baris lama tanpa φ tetap sah.
--   4. Satu kejadian antar COD yang MEMBATALKAN per invoice (indeks unik parsial). Sebelum deploy:
--        SELECT invoice_id FROM kejadian_antar_cod WHERE membatalkan GROUP BY 1 HAVING count(*) > 1;
--      (wajib kosong; belum ada production, jadi aman).
-- `when` 0025 = 1797500000000 (> 0024). Tanpa snapshot meta (sama dengan 0012–0024).

-- 1. search_path tetap ---------------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.prokind IN ('f', 'p')
       AND NOT EXISTS (
         SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
       AND NOT COALESCE('search_path=pg_catalog, public, pg_temp' = ANY (p.proconfig), false)
  LOOP
    EXECUTE format('ALTER ROUTINE public.%I(%s) SET search_path = pg_catalog, public, pg_temp',
                   r.proname, r.args);
  END LOOP;
END
$$;
--> statement-breakpoint

-- 2. tolak TRUNCATE ------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION tolak_truncate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'tabel % dilindungi: TRUNCATE tidak diizinkan', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  -- Daftar = semua tabel public dengan trigger baris yang berjalan pada DELETE (penjaga append-only, ledger,
  -- snapshot tagihan, riwayat harga), dikurangi 4 tabel yang sudah punya trigger TRUNCATE.
  FOREACH t IN ARRAY ARRAY[
    'akun_saldo', 'aturan_diskon', 'aturan_gratis_ongkir', 'baris_invoice', 'daftar_antar',
    'daftar_antar_stop', 'harga_level', 'impor_produk', 'invoice_peserta', 'invoice_penggantian',
    'item_keranjang', 'kejadian_antar_cod', 'keputusan_koreksi_saldo', 'konfigurasi_ppn',
    'konfirmasi_tunai_cod', 'ledger_saldo', 'log_admin', 'log_audit', 'paket', 'pemakaian_promo',
    'pengajuan_koreksi_saldo', 'permintaan_lepas_tahan', 'persetujuan_legal', 'pesanan_individu',
    'reservasi_stok', 'riwayat_harga_level', 'tarif_armada', 'webhook_event', 'webhook_payload'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate()',
      t || '_tolak_truncate', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- 3. φ wajib pada baris BARANG -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cek_phi_baris_barang() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.jenis = 'BARANG' AND (NEW.ppn_faktor_pembilang IS NULL OR NEW.ppn_faktor_penyebut IS NULL) THEN
    RAISE EXCEPTION 'baris_invoice_phi_wajib: baris BARANG wajib memuat faktor PPN (ppn_faktor_pembilang/penyebut)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "baris_invoice_phi_wajib" BEFORE INSERT ON "baris_invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_phi_baris_barang();
--> statement-breakpoint

-- 4. satu kejadian pembatal per invoice ----------------------------------------------------------------
CREATE UNIQUE INDEX "kejadian_antar_cod_batal_uk" ON "kejadian_antar_cod" USING btree ("invoice_id")
  WHERE membatalkan;
