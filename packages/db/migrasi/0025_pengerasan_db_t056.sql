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
--   5. Penanda transaksi-lokal `nekat.ledger` / `nekat.retensi` / `nekat.anonimisasi` /
--      `nekat.lepas_pemakaian` tidak lagi cukup sendirian (CWE-863: role aplikasi bisa set_config sendiri lalu
--      mengubah saldo tanpa ledger, menghapus payload webhook, dsb.). Jalur sah kini fungsi SECURITY DEFINER
--      milik PEMILIK tabel (nekat_migrator; dev lokal: role tunggal), dan trigger penjaga mewajibkan
--      penanda + `current_user` = pemilik tabel (`jalur_pemilik`). Di dalam fungsi SECURITY DEFINER
--      current_user = pemilik fungsi. Fungsi: terapkan_ledger_saldo (trigger), pangkas_webhook_payload,
--      anonimkan_akun, lepas_pemakaian_promo (baru, dipakai repo promo). EXECUTE dicabut dari PUBLIC;
--      `cli.js siapkan-peran` memberi EXECUTE ke nekat_app.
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
-- Juga pada UPDATE kolom yang menentukan (jenis tidak boleh diubah jadi BARANG tanpa φ; φ tidak bisa
-- dikosongkan — cek_snapshot_pagar_baris sudah menolak, trigger ini jaring kedua).
CREATE TRIGGER "baris_invoice_phi_wajib"
  BEFORE INSERT OR UPDATE OF jenis, ppn_faktor_pembilang, ppn_faktor_penyebut ON "baris_invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_phi_baris_barang();
--> statement-breakpoint

-- 4. satu kejadian pembatal per invoice ----------------------------------------------------------------
CREATE UNIQUE INDEX "kejadian_antar_cod_batal_uk" ON "kejadian_antar_cod" USING btree ("invoice_id")
  WHERE membatalkan;
--> statement-breakpoint

-- 5. penanda GUC hanya sah lewat fungsi SECURITY DEFINER milik pemilik tabel ------------------------------
CREATE OR REPLACE FUNCTION jalur_pemilik(p_tabel oid) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT current_user::text = (SELECT pg_get_userbyid(c.relowner)::text FROM pg_class c WHERE c.oid = p_tabel);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION jaga_akun_saldo() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'DELETE' AND current_setting('nekat.ledger', true) = 'on' AND jalur_pemilik(TG_RELID) THEN
    RETURN NEW;
  END IF;
  -- Baris awal bersaldo 0 boleh dibuat langsung (mis. saat akun dibuat).
  IF TG_OP = 'INSERT' AND NEW.saldo_rp = 0 THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'akun_saldo hanya berubah lewat ledger_saldo (%)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
ALTER FUNCTION terapkan_ledger_saldo() SECURITY DEFINER;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION terapkan_ledger_saldo() FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION tolak_ubah_webhook_payload() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('nekat.retensi', true) = 'on' AND jalur_pemilik(TG_RELID) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'tabel webhook_payload append-only: % hanya lewat pangkas_webhook_payload()', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
-- Re-audit N1: `konfigurasi` bisa ditulis role aplikasi, jadi nilainya hanya boleh MEMPERPANJANG masa simpan;
-- lantai 90 hari (T-004 §6.3) dikunci di sini. SECURITY DEFINER; EXECUTE hanya untuk pemilik (job retensi
-- dijalankan sebagai migrator/operator — tidak ada kode aplikasi yang memanggilnya).
CREATE OR REPLACE FUNCTION pangkas_webhook_payload(p_batas timestamptz) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  n integer;
  hari integer;
BEGIN
  SELECT CASE WHEN jsonb_typeof(k.nilai) = 'number' THEN (k.nilai #>> '{}')::integer END
    INTO hari FROM konfigurasi k WHERE k.kunci = 'retensi.webhook_payload_hari';
  hari := GREATEST(COALESCE(hari, 90), 90);
  IF p_batas IS NULL OR p_batas > now() - make_interval(days => hari) THEN
    RAISE EXCEPTION 'pangkas_webhook_payload: batas % lebih baru dari masa simpan minimal % hari', p_batas, hari
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('nekat.retensi', 'on', true);
  DELETE FROM webhook_payload WHERE dibuat_pada < p_batas;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('nekat.retensi', 'off', true);
  INSERT INTO log_audit (jenis, aktor, data)
  VALUES ('PANGKAS_WEBHOOK_PAYLOAD', 'SISTEM', jsonb_build_object('batas', p_batas, 'jumlah', n));
  RETURN n;
END;
$$;
--> statement-breakpoint
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION pangkas_webhook_payload(timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION tolak_ubah_persetujuan_legal() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND current_setting('nekat.anonimisasi', true) = 'on' AND jalur_pemilik(TG_RELID)
     AND NEW.id = OLD.id AND NEW.akun_id = OLD.akun_id AND NEW.dokumen_legal_id = OLD.dokumen_legal_id
     AND NEW.disetujui_pada = OLD.disetujui_pada AND NEW.kanal = OLD.kanal AND NEW.dibuat_pada = OLD.dibuat_pada
     AND NEW.ip_hmac IS NULL AND NEW.user_agent_ringkas IS NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'tabel persetujuan_legal append-only: % tidak diizinkan', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
ALTER FUNCTION anonimkan_akun(uuid) SECURITY DEFINER;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION anonimkan_akun(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Lepas reservasi promo (repo `lepasPemakaian`): sempit — hanya DIRESERVASI di rantai tagihan DITERBITKAN.
CREATE OR REPLACE FUNCTION lepas_pemakaian_promo(p_invoice uuid, p_pemakaian uuid) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  st text;
  n integer;
BEGIN
  SELECT status INTO st FROM invoice WHERE id = p_invoice FOR SHARE;
  IF st IS DISTINCT FROM 'DITERBITKAN' THEN
    RETURN false;
  END IF;
  PERFORM set_config('nekat.lepas_pemakaian', 'on', true);
  UPDATE pemakaian_promo SET status = 'DILEPAS', diubah_pada = now()
   WHERE id = p_pemakaian AND status = 'DIRESERVASI'
     AND invoice_id IN (SELECT id FROM rantai_invoice(p_invoice));
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('nekat.lepas_pemakaian', 'off', true);
  RETURN n = 1;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION lepas_pemakaian_promo(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
-- cek_pemakaian_promo_maju (0013) menerima perubahan status bila penanda `nekat.lepas_pemakaian` = on. Trigger
-- tambahan ini mewajibkan jalur pemilik (fungsi di atas) untuk perubahan status langsung (bukan dari trigger
-- status tagihan, pg_trigger_depth() >= 2).
CREATE OR REPLACE FUNCTION cek_pemakaian_promo_jalur() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND pg_trigger_depth() < 2 AND NOT jalur_pemilik(TG_RELID) THEN
    RAISE EXCEPTION 'pemakaian_promo: status hanya diubah trigger tagihan atau lepas_pemakaian_promo()'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "pemakaian_promo_jalur" BEFORE UPDATE ON "pemakaian_promo"
  FOR EACH ROW EXECUTE FUNCTION cek_pemakaian_promo_jalur();
