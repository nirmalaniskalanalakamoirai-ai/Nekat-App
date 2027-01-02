-- T-087 — Tempo E0: ledger piutang berpasangan + perbaikan DB lintas modul (docs/spec/T-086-tempo.md v0.4 §2).
-- EXPAND-ONLY: tabel baru, kolom baru ber-default/nullable, CHECK diperluas, fungsi trigger diganti dengan versi
-- yang menerima lebih banyak kasus. Tidak ada kolom dihapus/diubah tipe, tidak ada data lama ditulis ulang.
-- Flag `tempo.aktif` MATI (jsonb false); fungsi posting menolak jurnal TERBIT selama flag mati, jadi E0 tidak punya
-- permukaan yang bisa dipakai pembeli (tanpa rute, tanpa job). Perilaku XENDIT/COD/grup tidak berubah.
--
--   A. invoice: metode & status TEMPO, TTL NULL untuk TEMPO (K-1), hanya individu, status TEMPO ⇔ metode TEMPO,
--      trigger `invoice_tempo_b2b` (pembayar Mitra/Franchise, `akun.jenis_pelanggan`; permanen, §2.4).
--   B. pembayaran: `tujuan` (TAGIHAN | PIUTANG_TEMPO), `jumlah_diterima_rp`, status DITERIMA_TEMPO, penjaga tujuan.
--   C. ledger_saldo: jenis KELEBIHAN_TEMPO (+) dan PAKAI_TEMPO (−).
--   D. antrean_tinjauan: TEMPO_LEWAT, TEMPO_PEMBAYARAN_DITAHAN, TEMPO_REFUND_DITAHAN, REKON_PIUTANG.
--   E. konfigurasi: baris flag (jsonb false) + trigger boolean ketat.
--   F. K-4: SATU predikat `invoice_siap_diproses(metode, status)` (padanan `SIAP_DIPROSES` di @nekat/domain);
--      `cek_paket_individu` memakainya. Repo picking/pengiriman memanggil fungsi yang sama.
--   G. K-10 (`cek_status_akhir_invoice`: TEMPO → LUNAS hanya bila piutang LUNAS), K-11
--      (`cek_status_akhir_pembayaran`: KEDALUWARSA/GAGAL → DITERIMA_TEMPO untuk tujuan PIUTANG_TEMPO), K-5
--      (`cek_pemakaian_promo_maju`: reservasi promo pada tagihan TEMPO).
--   H. Tabel piutang_tempo, jurnal_piutang, entri_piutang: append-only, penjaga GUC + `jalur_pemilik` pada
--      INSERT/UPDATE (B3), BEFORE TRUNCATE, empat trigger tertunda, UK parsial satu jurnal per pembayaran.
--   I. View `pengembalian_per_baris` / `pengembalian_per_invoice` (§2.6, B1) dipakai pagar SAL dan fungsi posting.
--   J. `posting_jurnal_piutang(jsonb)` SECURITY DEFINER: cari kunci dulu (§2.2.2), validasi pasangan & sumber
--      (§2.2.1) untuk TERBIT, BAYAR_GATEWAY, TAMPUNG, PENGURANGAN; jenis lain JENIS_BELUM_AKTIF.
--   K0. `invoice_tempo_berpiutang` (tertunda): invoice TEMPO wajib punya piutang saat commit; indeks sapuan tempo.
--   K. `akun_dihapus_tanpa_piutang`: akun tidak bisa DIHAPUS selama ada piutang TERBUKA (di bawah kunci baris).
-- Peran aplikasi: hanya SELECT pada tabel piutang + EXECUTE fungsi posting (`peran.ts` mencabut DML setelah
-- GRANT massal). `when` 0040 = 1799400000000. Nomor final ditetapkan koordinator saat merge.

-- A. invoice ----------------------------------------------------------------------------------------------
ALTER TABLE "invoice" DROP CONSTRAINT "invoice_metode_bayar";
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_metode_bayar"
  CHECK (metode_bayar IN ('XENDIT', 'COD', 'TEMPO')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "invoice" VALIDATE CONSTRAINT "invoice_metode_bayar";
--> statement-breakpoint
ALTER TABLE "invoice" DROP CONSTRAINT "invoice_status";
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_status"
  CHECK (status IN ('DITERBITKAN', 'LUNAS', 'KEDALUWARSA', 'DIBATALKAN', 'DIGANTI', 'TEMPO')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "invoice" VALIDATE CONSTRAINT "invoice_status";
--> statement-breakpoint
-- K-1: tagihan tempo tidak punya TTL (sama dengan COD).
ALTER TABLE "invoice" DROP CONSTRAINT "invoice_ttl_sesuai_metode";
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_ttl_sesuai_metode" CHECK (
  CASE WHEN metode_bayar IN ('COD', 'TEMPO') THEN ttl_menit IS NULL AND kedaluwarsa_pada IS NULL
       ELSE ttl_menit IS NOT NULL AND kedaluwarsa_pada IS NOT NULL END) NOT VALID;
--> statement-breakpoint
ALTER TABLE "invoice" VALIDATE CONSTRAINT "invoice_ttl_sesuai_metode";
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_tempo_hanya_individu"
  CHECK (metode_bayar <> 'TEMPO' OR (jenis_pesanan = 'INDIVIDU' AND grup_id IS NULL));
--> statement-breakpoint
-- Job TTL J-01 hanya menyentuh DITERBITKAN, jadi tagihan tempo tidak pernah kedaluwarsa.
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_tempo_status"
  CHECK ((metode_bayar <> 'TEMPO' OR status IN ('TEMPO', 'LUNAS'))
         AND (status <> 'TEMPO' OR metode_bayar = 'TEMPO'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_invoice_tempo_b2b() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.akun a WHERE a.id = NEW.pembayar_akun_id
                    AND a.jenis_pelanggan IN ('MITRA_GROSIR', 'FRANCHISE')) THEN
    RAISE EXCEPTION 'invoice_tempo_b2b: tagihan tempo hanya untuk pembayar Mitra Grosir / Franchise'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "invoice_tempo_b2b" BEFORE INSERT ON "invoice"
  FOR EACH ROW WHEN (NEW.metode_bayar = 'TEMPO') EXECUTE FUNCTION cek_invoice_tempo_b2b();
--> statement-breakpoint

-- B. pembayaran -------------------------------------------------------------------------------------------
-- Default mengisi baris lama tanpa rewrite tabel (PG ≥ 11).
ALTER TABLE "pembayaran" ADD COLUMN "tujuan" text NOT NULL DEFAULT 'TAGIHAN';
--> statement-breakpoint
ALTER TABLE "pembayaran" ADD COLUMN "jumlah_diterima_rp" bigint;
--> statement-breakpoint
ALTER TABLE "pembayaran" ADD CONSTRAINT "pembayaran_tujuan" CHECK (tujuan IN ('TAGIHAN', 'PIUTANG_TEMPO'));
--> statement-breakpoint
ALTER TABLE "pembayaran" ADD CONSTRAINT "pembayaran_jumlah_diterima"
  CHECK ((jumlah_diterima_rp IS NULL OR jumlah_diterima_rp > 0)
         AND (status <> 'DITERIMA_TEMPO' OR jumlah_diterima_rp IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "pembayaran" DROP CONSTRAINT "pembayaran_status";
--> statement-breakpoint
ALTER TABLE "pembayaran" ADD CONSTRAINT "pembayaran_status" CHECK (status IN (
  'MENUNGGU', 'LUNAS', 'KEDALUWARSA', 'GAGAL', 'NOMINAL_TIDAK_COCOK', 'LUNAS_TERLAMBAT', 'DITERIMA_TEMPO')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "pembayaran" VALIDATE CONSTRAINT "pembayaran_status";
--> statement-breakpoint
ALTER TABLE "pembayaran" DROP CONSTRAINT "pembayaran_lunas_lengkap";
--> statement-breakpoint
ALTER TABLE "pembayaran" ADD CONSTRAINT "pembayaran_lunas_lengkap"
  CHECK (status NOT IN ('LUNAS', 'LUNAS_TERLAMBAT', 'DITERIMA_TEMPO') OR paid_at_gateway IS NOT NULL) NOT VALID;
--> statement-breakpoint
ALTER TABLE "pembayaran" VALIDATE CONSTRAINT "pembayaran_lunas_lengkap";
--> statement-breakpoint
-- PIUTANG_TEMPO ⇔ invoice TEMPO; tujuan tidak bisa diubah; PIUTANG_TEMPO tidak pernah LUNAS/LUNAS_TERLAMBAT (fallback
-- W6 yang hilang gagal keras → rollback → 5xx → Xendit mengulang, §4.3); TAGIHAN tidak pernah DITERIMA_TEMPO.
CREATE OR REPLACE FUNCTION cek_pembayaran_tujuan() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF (NEW.tujuan = 'PIUTANG_TEMPO') IS DISTINCT FROM EXISTS (
         SELECT 1 FROM public.invoice i WHERE i.id = NEW.invoice_id AND i.metode_bayar = 'TEMPO') THEN
      RAISE EXCEPTION 'pembayaran_tujuan: PIUTANG_TEMPO tepat untuk invoice tempo'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.tujuan IS DISTINCT FROM OLD.tujuan THEN
    RAISE EXCEPTION 'pembayaran_tujuan: tujuan pembayaran tidak bisa diubah' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tujuan = 'PIUTANG_TEMPO' AND NEW.status IN ('LUNAS', 'LUNAS_TERLAMBAT') THEN
    RAISE EXCEPTION 'pembayaran_tujuan: pelunasan piutang tempo tidak pernah % (wajib lewat penangan piutang)', NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tujuan = 'TAGIHAN' AND NEW.status = 'DITERIMA_TEMPO' THEN
    RAISE EXCEPTION 'pembayaran_tujuan: DITERIMA_TEMPO hanya untuk pelunasan piutang tempo'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "pembayaran_tujuan" BEFORE INSERT OR UPDATE OF tujuan, status ON "pembayaran"
  FOR EACH ROW EXECUTE FUNCTION cek_pembayaran_tujuan();
--> statement-breakpoint

-- C. ledger_saldo -----------------------------------------------------------------------------------------
ALTER TABLE "ledger_saldo" DROP CONSTRAINT "ledger_jenis";
--> statement-breakpoint
ALTER TABLE "ledger_saldo" ADD CONSTRAINT "ledger_jenis" CHECK (jenis IN (
  'SELISIH_HARGA', 'REFUND', 'REFUND_ONGKIR', 'BAYAR_TERLAMBAT', 'SALDO_BALIK', 'PENCAIRAN_BATAL', 'KELEBIHAN_TEMPO',
  'PAKAI_CHECKOUT', 'PENCAIRAN', 'PAKAI_TEMPO', 'KOREKSI_ADMIN')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "ledger_saldo" VALIDATE CONSTRAINT "ledger_jenis";
--> statement-breakpoint
ALTER TABLE "ledger_saldo" DROP CONSTRAINT "ledger_tanda_sesuai_jenis";
--> statement-breakpoint
ALTER TABLE "ledger_saldo" ADD CONSTRAINT "ledger_tanda_sesuai_jenis" CHECK (
  (jenis IN ('SELISIH_HARGA', 'REFUND', 'REFUND_ONGKIR', 'BAYAR_TERLAMBAT', 'SALDO_BALIK', 'PENCAIRAN_BATAL',
             'KELEBIHAN_TEMPO') AND jumlah_rp > 0)
  OR (jenis IN ('PAKAI_CHECKOUT', 'PENCAIRAN', 'PAKAI_TEMPO') AND jumlah_rp < 0)
  OR jenis = 'KOREKSI_ADMIN') NOT VALID;
--> statement-breakpoint
ALTER TABLE "ledger_saldo" VALIDATE CONSTRAINT "ledger_tanda_sesuai_jenis";
--> statement-breakpoint

-- D. antrean_tinjauan -------------------------------------------------------------------------------------
ALTER TABLE "antrean_tinjauan" DROP CONSTRAINT "tinjauan_jenis";
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" ADD CONSTRAINT "tinjauan_jenis" CHECK (jenis IN (
  'MODAL_PECAHAN', 'HARGA_PECAHAN', 'INVOICE_FINAL_BELUM_LUNAS', 'KATEGORI', 'SKU_BELUM_DIPETAKAN',
  'TIMPAAN_KEDALUWARSA', 'GRUP_DITAHAN', 'DANA_DITAHAN', 'PEMBAYARAN_YATIM', 'NOMINAL_TIDAK_COCOK', 'PICKING_GAGAL',
  'KONFLIK_IDEMPOTENSI', 'KODE_AMBIL_TERKUNCI', 'RETUR_STOK',
  'TEMPO_LEWAT', 'TEMPO_PEMBAYARAN_DITAHAN', 'TEMPO_REFUND_DITAHAN', 'REKON_PIUTANG')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" VALIDATE CONSTRAINT "tinjauan_jenis";
--> statement-breakpoint

-- E. konfigurasi: flag jsonb boolean ketat (string, angka, NULL ditolak). Angka tempo tanpa baris bawaan (F2-29).
CREATE OR REPLACE FUNCTION konfigurasi_tempo_aktif_ketat() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.nilai IS NULL OR jsonb_typeof(NEW.nilai) <> 'boolean' THEN
    RAISE EXCEPTION 'konfigurasi_tempo_aktif_ketat: nilai flag tempo wajib jsonb boolean'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "konfigurasi_tempo_aktif_ketat" BEFORE INSERT OR UPDATE ON "konfigurasi"
  FOR EACH ROW WHEN (NEW.kunci = 'tempo.aktif') EXECUTE FUNCTION konfigurasi_tempo_aktif_ketat();
--> statement-breakpoint
INSERT INTO "konfigurasi" ("kunci", "nilai") VALUES ('tempo.aktif', 'false'::jsonb)
  ON CONFLICT ("kunci") DO NOTHING;
--> statement-breakpoint

-- F. K-4: satu predikat "siap diproses" ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION invoice_siap_diproses(p_metode text, p_status text) RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE((p_metode = 'COD' AND p_status IN ('DITERBITKAN', 'LUNAS'))
                  OR (p_metode = 'XENDIT' AND p_status = 'LUNAS')
                  OR (p_metode = 'TEMPO' AND p_status IN ('TEMPO', 'LUNAS')), false);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_paket_individu() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE pi record;
BEGIN
  IF NEW.invoice_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT p.slot_kirim_id, p.cara_kirim, p.drop_point_id, p.dibatalkan_pada, i.jenis_pesanan, i.metode_bayar,
         i.status INTO pi
    FROM public.pesanan_individu p JOIN public.invoice i ON i.id = p.invoice_id
   WHERE p.invoice_id = NEW.invoice_id;
  IF NOT FOUND OR pi.jenis_pesanan IS DISTINCT FROM 'INDIVIDU' THEN
    RAISE EXCEPTION 'paket_individu: invoice % bukan pesanan individu', NEW.invoice_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT public.invoice_siap_diproses(pi.metode_bayar, pi.status) OR pi.dibatalkan_pada IS NOT NULL THEN
    RAISE EXCEPTION 'paket_individu: pesanan % tidak siap diproses (status %)', NEW.invoice_id, pi.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.slot_kirim_id IS DISTINCT FROM pi.slot_kirim_id OR NEW.cara_kirim IS DISTINCT FROM pi.cara_kirim
     OR NEW.drop_point_id IS DISTINCT FROM pi.drop_point_id OR NEW.status <> 'DIKEMAS' OR NEW.antar_gagal
     OR NEW.jadwal_ulang_ke <> 0 OR NEW.kembali_pada IS NOT NULL THEN
    RAISE EXCEPTION 'paket_individu: slot/tujuan paket wajib sama dengan pesanan individu dan baru DIKEMAS'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- H. tabel piutang (dibuat sebelum fungsi G yang membacanya) ---------------------------------------------
CREATE TABLE "piutang_tempo" (
  "invoice_id" uuid PRIMARY KEY REFERENCES "invoice"("id") ON DELETE RESTRICT,
  "akun_id" uuid NOT NULL REFERENCES "akun"("id") ON DELETE RESTRICT,
  "pokok_rp" bigint NOT NULL,
  "sisa_rp" bigint NOT NULL,
  "dibayar_rp" bigint NOT NULL DEFAULT 0,
  "dikembalikan_rp" bigint NOT NULL DEFAULT 0,
  "jangka_hari" smallint NOT NULL,
  "jatuh_tempo_pada" timestamptz NOT NULL,
  "status" text NOT NULL DEFAULT 'TERBUKA',
  "selesai_pada" timestamptz,
  "versi" bigint NOT NULL DEFAULT 1,
  "dibuat_pada" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "piutang_pokok_positif" CHECK (pokok_rp > 0),
  CONSTRAINT "piutang_sisa_rentang" CHECK (sisa_rp >= 0 AND sisa_rp <= pokok_rp),
  CONSTRAINT "piutang_dibayar_rentang" CHECK (dibayar_rp >= 0 AND dibayar_rp <= pokok_rp),
  CONSTRAINT "piutang_dikembalikan_rentang" CHECK (dikembalikan_rp >= 0 AND dikembalikan_rp <= dibayar_rp),
  CONSTRAINT "piutang_jangka_positif" CHECK (jangka_hari > 0),
  CONSTRAINT "piutang_status" CHECK (status IN ('TERBUKA', 'LUNAS', 'DIHAPUSBUKUKAN')),
  -- TERBUKA ⇔ sisa > 0; LUNAS dan DIHAPUSBUKUKAN → sisa 0.
  CONSTRAINT "piutang_status_sisa" CHECK ((status = 'TERBUKA') = (sisa_rp > 0)),
  CONSTRAINT "piutang_selesai_lengkap" CHECK ((status = 'TERBUKA') = (selesai_pada IS NULL)),
  CONSTRAINT "piutang_versi_positif" CHECK (versi >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "piutang_tempo_satu_terbuka_uk" ON "piutang_tempo" ("akun_id") WHERE status = 'TERBUKA';
--> statement-breakpoint
CREATE INDEX "piutang_tempo_jatuh_idx" ON "piutang_tempo" ("jatuh_tempo_pada") WHERE status = 'TERBUKA';
--> statement-breakpoint
CREATE TABLE "jurnal_piutang" (
  "id" bigserial PRIMARY KEY,
  "invoice_id" uuid NOT NULL REFERENCES "piutang_tempo"("invoice_id") ON DELETE RESTRICT,
  "akun_id" uuid NOT NULL REFERENCES "akun"("id") ON DELETE RESTRICT,
  "jenis" text NOT NULL,
  "kunci_idempotensi" text NOT NULL,
  "referensi_jenis" text,
  "referensi_id" uuid,
  "dibuat_oleh_admin_id" uuid REFERENCES "admin"("id") ON DELETE RESTRICT,
  "disetujui_oleh_admin_id" uuid REFERENCES "admin"("id") ON DELETE RESTRICT,
  "alasan" text,
  "waktu_ekonomi" timestamptz NOT NULL,
  "dibuat_pada" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "jurnal_piutang_jenis" CHECK (jenis IN (
    'TERBIT', 'BAYAR_GATEWAY', 'TAMPUNG', 'PENGURANGAN', 'BAYAR_SALDO', 'HAPUS_BUKU', 'LEPAS_TAMPUNGAN')),
  CONSTRAINT "jurnal_piutang_referensi_lengkap" CHECK ((referensi_jenis IS NULL) = (referensi_id IS NULL)),
  CONSTRAINT "jurnal_piutang_referensi_jenis" CHECK (referensi_jenis IS NULL OR referensi_jenis IN (
    'INVOICE', 'PEMBAYARAN', 'PERMINTAAN_PELUNASAN', 'BARIS_INVOICE', 'PENGAJUAN_TEMPO', 'PENGAJUAN_TINJAUAN')),
  CONSTRAINT "jurnal_piutang_four_eyes" CHECK (disetujui_oleh_admin_id IS NULL
                                               OR disetujui_oleh_admin_id <> dibuat_oleh_admin_id),
  CONSTRAINT "jurnal_piutang_alasan" CHECK (alasan IS NULL OR char_length(btrim(alasan)) BETWEEN 3 AND 500),
  CONSTRAINT "jurnal_piutang_admin_lengkap" CHECK (jenis NOT IN ('HAPUS_BUKU', 'LEPAS_TAMPUNGAN')
    OR (dibuat_oleh_admin_id IS NOT NULL AND disetujui_oleh_admin_id IS NOT NULL AND alasan IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "jurnal_piutang_kunci_uk" ON "jurnal_piutang" ("kunci_idempotensi");
--> statement-breakpoint
-- Satu pembayaran = paling banyak satu jurnal penerimaan, apa pun kuncinya (TMP-I-28).
CREATE UNIQUE INDEX "jurnal_piutang_satu_per_pembayaran_uk" ON "jurnal_piutang" ("referensi_id")
  WHERE jenis IN ('BAYAR_GATEWAY', 'TAMPUNG') AND referensi_jenis = 'PEMBAYARAN';
--> statement-breakpoint
CREATE INDEX "jurnal_piutang_invoice_idx" ON "jurnal_piutang" ("invoice_id", "id");
--> statement-breakpoint
CREATE INDEX "jurnal_piutang_referensi_idx" ON "jurnal_piutang" ("referensi_jenis", "referensi_id");
--> statement-breakpoint
CREATE TABLE "entri_piutang" (
  "id" bigserial PRIMARY KEY,
  "jurnal_id" bigint NOT NULL REFERENCES "jurnal_piutang"("id") ON DELETE RESTRICT,
  "akun_buku" text NOT NULL,
  "arah" char(1) NOT NULL,
  "jumlah_rp" bigint NOT NULL,
  "invoice_id" uuid NOT NULL,
  "akun_id" uuid NOT NULL,
  "kunci_ledger_saldo" text,
  CONSTRAINT "entri_piutang_akun_buku" CHECK (akun_buku IN (
    'PIUTANG_TEMPO', 'PENJUALAN_TEMPO', 'KLIRING_GATEWAY', 'SALDO_PELANGGAN', 'PENGURANGAN_PENJUALAN',
    'BEBAN_HAPUS_BUKU', 'PEMULIHAN_HAPUS_BUKU', 'TAMPUNGAN_TINJAUAN')),
  CONSTRAINT "entri_piutang_arah" CHECK (arah IN ('D', 'K')),
  CONSTRAINT "entri_piutang_jumlah_positif" CHECK (jumlah_rp > 0),
  CONSTRAINT "entri_piutang_kunci_saldo" CHECK ((akun_buku = 'SALDO_PELANGGAN') = (kunci_ledger_saldo IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "entri_piutang_kunci_ledger_saldo_uk" ON "entri_piutang" ("kunci_ledger_saldo");
--> statement-breakpoint
CREATE INDEX "entri_piutang_jurnal_idx" ON "entri_piutang" ("jurnal_id");
--> statement-breakpoint
CREATE INDEX "entri_piutang_invoice_idx" ON "entri_piutang" ("invoice_id");
--> statement-breakpoint

-- Penjaga tulis (B3): penanda GUC saja tidak cukup (peran aplikasi bisa set_config sendiri); wajib juga
-- current_user = pemilik tabel, yang hanya terjadi di dalam fungsi SECURITY DEFINER milik pemilik.
CREATE OR REPLACE FUNCTION jaga_tulis_piutang() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_setting('nekat.posting_piutang', true) = 'on' AND public.jalur_pemilik(TG_RELID) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'tabel % hanya ditulis lewat posting_jurnal_piutang() (%)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER "piutang_tempo_jaga_tulis" BEFORE INSERT OR UPDATE ON "piutang_tempo"
  FOR EACH ROW EXECUTE FUNCTION jaga_tulis_piutang();
--> statement-breakpoint
CREATE TRIGGER "jurnal_piutang_jaga_tulis" BEFORE INSERT ON "jurnal_piutang"
  FOR EACH ROW EXECUTE FUNCTION jaga_tulis_piutang();
--> statement-breakpoint
CREATE TRIGGER "entri_piutang_jaga_tulis" BEFORE INSERT ON "entri_piutang"
  FOR EACH ROW EXECUTE FUNCTION jaga_tulis_piutang();
--> statement-breakpoint
CREATE TRIGGER "jurnal_piutang_append_only" BEFORE UPDATE OR DELETE ON "jurnal_piutang"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "entri_piutang_append_only" BEFORE UPDATE OR DELETE ON "entri_piutang"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "piutang_tempo_tanpa_hapus" BEFORE DELETE ON "piutang_tempo"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "piutang_tempo_tolak_truncate" BEFORE TRUNCATE ON "piutang_tempo"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint
CREATE TRIGGER "jurnal_piutang_tolak_truncate" BEFORE TRUNCATE ON "jurnal_piutang"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint
CREATE TRIGGER "entri_piutang_tolak_truncate" BEFORE TRUNCATE ON "entri_piutang"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint
-- UPDATE piutang_tempo: hanya kolom proyeksi & status; status hanya maju; versi +1.
CREATE OR REPLACE FUNCTION cek_piutang_tempo_ubah() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.akun_id IS DISTINCT FROM OLD.akun_id
     OR NEW.pokok_rp IS DISTINCT FROM OLD.pokok_rp OR NEW.jangka_hari IS DISTINCT FROM OLD.jangka_hari
     OR NEW.jatuh_tempo_pada IS DISTINCT FROM OLD.jatuh_tempo_pada OR NEW.dibuat_pada IS DISTINCT FROM OLD.dibuat_pada THEN
    RAISE EXCEPTION 'piutang_tempo: identitas, pokok, dan jatuh tempo tidak bisa diubah'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.status = 'TERBUKA' AND NEW.status IN ('LUNAS', 'DIHAPUSBUKUKAN')) THEN
    RAISE EXCEPTION 'piutang_tempo: status % tidak bisa berubah ke %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.versi <> OLD.versi + 1 THEN
    RAISE EXCEPTION 'piutang_tempo: versi wajib naik satu' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "piutang_tempo_ubah" BEFORE UPDATE ON "piutang_tempo"
  FOR EACH ROW EXECUTE FUNCTION cek_piutang_tempo_ubah();
--> statement-breakpoint
-- Entri wajib membawa invoice & akun jurnalnya.
CREATE OR REPLACE FUNCTION cek_entri_piutang_sesuai_jurnal() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.jurnal_piutang j WHERE j.id = NEW.jurnal_id
                    AND j.invoice_id = NEW.invoice_id AND j.akun_id = NEW.akun_id) THEN
    RAISE EXCEPTION 'entri_piutang: invoice/akun entri wajib sama dengan jurnalnya'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "entri_piutang_sesuai_jurnal" BEFORE INSERT ON "entri_piutang"
  FOR EACH ROW EXECUTE FUNCTION cek_entri_piutang_sesuai_jurnal();
--> statement-breakpoint

-- Trigger tertunda (diperiksa saat commit) ---------------------------------------------------------------
-- TG_ARGV[0] = kolom id jurnal pada baris pemicu ('id' untuk jurnal_piutang, 'jurnal_id' untuk entri_piutang).
CREATE OR REPLACE FUNCTION cek_jurnal_piutang_seimbang() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  j bigint := (to_jsonb(NEW) ->> TG_ARGV[0])::bigint;
  n integer;
  d numeric;
  k numeric;
BEGIN
  SELECT count(*), COALESCE(sum(jumlah_rp) FILTER (WHERE arah = 'D'), 0),
         COALESCE(sum(jumlah_rp) FILTER (WHERE arah = 'K'), 0)
    INTO n, d, k FROM public.entri_piutang WHERE jurnal_id = j;
  IF n < 2 OR d <> k THEN
    RAISE EXCEPTION 'jurnal_piutang_seimbang: jurnal % wajib ≥ 2 entri dan Σ debit = Σ kredit', j
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "entri_piutang_seimbang" AFTER INSERT ON "entri_piutang"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cek_jurnal_piutang_seimbang('jurnal_id');
--> statement-breakpoint
-- Menolak jurnal TANPA entri (tidak terlihat oleh trigger pada entri_piutang).
CREATE CONSTRAINT TRIGGER "jurnal_piutang_berentri" AFTER INSERT ON "jurnal_piutang"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cek_jurnal_piutang_seimbang('id');
--> statement-breakpoint
-- Setiap entri SALDO_PELANGGAN punya pasangan ledger_saldo: kunci, akun, invoice sama; K ↔ +, D ↔ −, nominal sama.
CREATE OR REPLACE FUNCTION cek_entri_piutang_saldo_berpasangan() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM public.ledger_saldo l
          JOIN public.jurnal_piutang j ON j.id = NEW.jurnal_id
        WHERE l.kunci_idempotensi = NEW.kunci_ledger_saldo AND l.akun_id = NEW.akun_id
          AND l.invoice_id = NEW.invoice_id
          AND l.jumlah_rp = CASE NEW.arah WHEN 'K' THEN NEW.jumlah_rp ELSE -NEW.jumlah_rp END
          -- Jenis ledger sesuai jenis jurnal: refund → REFUND, kelebihan → KELEBIHAN_TEMPO, bayar saldo → PAKAI_TEMPO;
          -- pelepasan tampungan memakai jenis asli sumbernya.
          AND l.jenis = ANY (CASE
                WHEN NEW.arah = 'D' THEN ARRAY['PAKAI_TEMPO']
                WHEN j.jenis = 'PENGURANGAN' THEN ARRAY['REFUND']
                WHEN j.jenis = 'BAYAR_GATEWAY' THEN ARRAY['KELEBIHAN_TEMPO']
                WHEN j.jenis = 'LEPAS_TAMPUNGAN' THEN ARRAY['REFUND', 'KELEBIHAN_TEMPO']
                ELSE ARRAY[]::text[] END)) THEN
    RAISE EXCEPTION 'entri_piutang_saldo_berpasangan: entri % tanpa pasangan ledger_saldo yang cocok', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "entri_piutang_saldo_berpasangan" AFTER INSERT ON "entri_piutang"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.akun_buku = 'SALDO_PELANGGAN')
  EXECUTE FUNCTION cek_entri_piutang_saldo_berpasangan();
--> statement-breakpoint
-- Setiap K TAMPUNGAN_TINJAUAN punya tinjauan TERBUKA atas invoice itu dengan data.kunci_jurnal = kunci jurnalnya (B6).
CREATE OR REPLACE FUNCTION cek_entri_piutang_tampungan_bertinjauan() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM public.jurnal_piutang j JOIN public.antrean_tinjauan t
           ON t.entitas_jenis = 'invoice' AND t.entitas_id = j.invoice_id
          AND t.data ->> 'kunci_jurnal' = j.kunci_idempotensi
        WHERE j.id = NEW.jurnal_id AND t.status = 'TERBUKA'
          AND t.jenis IN ('DANA_DITAHAN', 'TEMPO_PEMBAYARAN_DITAHAN')) THEN
    RAISE EXCEPTION 'entri_piutang_tampungan_bertinjauan: entri % tanpa tinjauan terbuka', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "entri_piutang_tampungan_bertinjauan" AFTER INSERT ON "entri_piutang"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.akun_buku = 'TAMPUNGAN_TINJAUAN' AND NEW.arah = 'K')
  EXECUTE FUNCTION cek_entri_piutang_tampungan_bertinjauan();
--> statement-breakpoint

-- G. K-10, K-11, K-5 --------------------------------------------------------------------------------------
-- K-10: selain DITERBITKAN → *, hanya TEMPO → LUNAS saat piutangnya LUNAS. Transisi lain dari TEMPO ditolak.
CREATE OR REPLACE FUNCTION cek_status_akhir_invoice() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'TEMPO' AND NEW.status = 'LUNAS'
     AND EXISTS (SELECT 1 FROM public.piutang_tempo p WHERE p.invoice_id = NEW.id AND p.status = 'LUNAS') THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'DITERBITKAN' AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'invoice_status_akhir: % tidak bisa berubah ke %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- K-11: KEDALUWARSA/GAGAL → DITERIMA_TEMPO untuk pelunasan piutang tempo (PAID setelah instruksi kedaluwarsa tetap
-- diterapkan). Cabang NOMINAL_TIDAK_COCOK → DITERIMA_TEMPO ditambahkan T-088b.
CREATE OR REPLACE FUNCTION cek_status_akhir_pembayaran() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status = OLD.status OR OLD.status = 'MENUNGGU' THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('KEDALUWARSA', 'GAGAL') AND NEW.status = 'LUNAS_TERLAMBAT' THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('KEDALUWARSA', 'GAGAL') AND NEW.status = 'DITERIMA_TEMPO' AND NEW.tujuan = 'PIUTANG_TEMPO' THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'NOMINAL_TIDAK_COCOK' AND NEW.status IN ('LUNAS', 'LUNAS_TERLAMBAT')
     AND EXISTS (
       SELECT 1 FROM public.pengajuan_tinjauan pt
         JOIN public.antrean_tinjauan t ON t.id = pt.tinjauan_id
        WHERE t.jenis = 'NOMINAL_TIDAK_COCOK' AND t.entitas_jenis = 'pembayaran' AND t.entitas_id = NEW.id
          AND pt.status = 'DISETUJUI'
          AND pt.tindakan = CASE NEW.status WHEN 'LUNAS' THEN 'TERIMA_NOMINAL' ELSE 'KEMBALIKAN_KE_SALDO' END) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'pembayaran_status_akhir: % tidak bisa berubah ke %', OLD.status, NEW.status
    USING ERRCODE = 'check_violation';
END;
$$;
--> statement-breakpoint
-- K-5: tagihan tempo terbit langsung TEMPO (tidak pernah DITERBITKAN) → reservasi promo diterima untuk TEMPO.
CREATE OR REPLACE FUNCTION cek_pemakaian_promo_maju() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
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
    SELECT status, metode_bayar, pembayar_akun_id INTO inv FROM invoice WHERE id = NEW.invoice_id FOR SHARE;
    IF NOT FOUND OR NOT (inv.status = 'DITERBITKAN' OR (inv.status = 'TEMPO' AND inv.metode_bayar = 'TEMPO')) THEN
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

-- I. Pagar pengembalian bersama (§2.6, B1) -----------------------------------------------------------------
-- Σ pengembalian per baris: refund saldo yang TIDAK berpasangan dengan jurnal piutang + seluruh R jurnal PENGURANGAN
-- ber-referensi baris. Refund saldo berpasangan tidak dihitung lagi (sudah termasuk di R). Untuk invoice XENDIT/COD
-- tidak ada entri piutang, jadi hasilnya sama persis dengan suku lama (TMP-I-17).
CREATE VIEW "pengembalian_per_baris" WITH (security_invoker = true) AS
  SELECT s.referensi_id AS baris_id, SUM(s.jumlah_rp)::bigint AS jumlah_rp FROM (
    SELECT l.referensi_id, l.jumlah_rp FROM public.ledger_saldo l
     WHERE l.jenis = 'REFUND' AND l.referensi_jenis = 'BARIS_INVOICE'
       AND NOT EXISTS (SELECT 1 FROM public.entri_piutang e WHERE e.kunci_ledger_saldo = l.kunci_idempotensi)
    UNION ALL
    SELECT j.referensi_id, e.jumlah_rp FROM public.jurnal_piutang j JOIN public.entri_piutang e ON e.jurnal_id = j.id
     WHERE j.jenis = 'PENGURANGAN' AND j.referensi_jenis = 'BARIS_INVOICE'
       AND e.akun_buku = 'PENGURANGAN_PENJUALAN' AND e.arah = 'D'
  ) s GROUP BY s.referensi_id;
--> statement-breakpoint
-- Σ pengembalian per invoice: REFUND, REFUND_ONGKIR, SELISIH_HARGA yang tidak berpasangan + seluruh R jurnal
-- PENGURANGAN (referensi apa pun).
CREATE VIEW "pengembalian_per_invoice" WITH (security_invoker = true) AS
  SELECT s.invoice_id, SUM(s.jumlah_rp)::bigint AS jumlah_rp FROM (
    SELECT l.invoice_id, l.jumlah_rp FROM public.ledger_saldo l
     WHERE l.jenis IN ('REFUND', 'REFUND_ONGKIR', 'SELISIH_HARGA') AND l.invoice_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.entri_piutang e WHERE e.kunci_ledger_saldo = l.kunci_idempotensi)
    UNION ALL
    SELECT j.invoice_id, e.jumlah_rp FROM public.jurnal_piutang j JOIN public.entri_piutang e ON e.jurnal_id = j.id
     WHERE j.jenis = 'PENGURANGAN' AND e.akun_buku = 'PENGURANGAN_PENJUALAN' AND e.arah = 'D'
  ) s GROUP BY s.invoice_id;
--> statement-breakpoint

-- J. Fungsi posting -------------------------------------------------------------------------------------
-- Galat: MESSAGE berawalan kode (`SUMBER_TIDAK_SESUAI: …`), dipetakan repo ledger-piutang.ts ke GalatPiutang.
CREATE OR REPLACE FUNCTION posting_jurnal_piutang(p jsonb) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_jenis text := p ->> 'jenis';
  v_inv_id uuid;
  v_akun_id uuid;
  v_kunci text := p ->> 'kunci_idempotensi';
  v_ref_jenis text := p ->> 'referensi_jenis';
  v_ref_id uuid;
  inv record;
  lama record;
  pt record;
  pb record;
  v_akun_status text;
  v_aktif boolean;
  v_jangka integer;
  v_jangka_j jsonb;
  e record;
  v_n integer := 0;
  v_d_akun text[] := '{}';
  v_k_akun text[] := '{}';
  v_d numeric := 0;
  v_k numeric := 0;
  v_jml bigint;
  v_k_piutang bigint := 0;
  v_k_saldo bigint := 0;
  v_k_tampung bigint := 0;
  v_debit_wajib text;
  v_kredit_boleh text[];
  v_kredit_wajib text[] := '{}';
  v_waktu timestamptz := now();
  v_jurnal_id bigint;
  v_baris record;
  v_sudah numeric;
  v_kunci_asli text;
  v_pola_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_sisa_baru bigint;
  v_status_baru text;
  v_hasil jsonb;
  v_awalan_kunci text;
  v_kunci_saldo text;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' OR v_jenis IS NULL OR v_kunci IS NULL
     OR char_length(v_kunci) NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'ID_TIDAK_VALID: masukan posting tidak lengkap' USING ERRCODE = 'P0001';
  END IF;
  BEGIN
    v_inv_id := (p ->> 'invoice_id')::uuid;
    v_akun_id := (p ->> 'akun_id')::uuid;
    v_ref_id := (p ->> 'referensi_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'ID_TIDAK_VALID: id harus UUID' USING ERRCODE = 'P0001';
  END;
  IF v_inv_id IS NULL OR v_akun_id IS NULL THEN
    RAISE EXCEPTION 'ID_TIDAK_VALID: invoice & akun wajib' USING ERRCODE = 'P0001';
  END IF;

  -- Invoice FOR UPDATE: no-op bila pemanggil sudah memegangnya (urutan §5: invoice paling depan). Menserialkan
  -- dua posting berkunci sama sehingga yang kedua melihat jurnal pertama (TMP-I-08).
  SELECT i.id, i.metode_bayar, i.status, i.jenis_pesanan, i.total_rp, i.pembayar_akun_id, i.diterbitkan_pada
    INTO inv FROM public.invoice i WHERE i.id = v_inv_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: invoice tidak ditemukan' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Cari kunci dulu (§2.2.2): bandingkan hanya identitas sumber, bukan pembagian.
  SELECT j.id, j.jenis, j.invoice_id, j.akun_id, j.referensi_jenis, j.referensi_id,
         (SELECT sum(x.jumlah_rp) FROM public.entri_piutang x WHERE x.jurnal_id = j.id AND x.arah = 'D') AS nominal
    INTO lama FROM public.jurnal_piutang j WHERE j.kunci_idempotensi = v_kunci;
  IF FOUND THEN
    SELECT COALESCE(sum((x ->> 'jumlah_rp')::numeric), 0) INTO v_d
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p -> 'entri') = 'array' THEN p -> 'entri' ELSE '[]' END) x
     WHERE x ->> 'arah' = 'D' AND jsonb_typeof(x -> 'jumlah_rp') = 'number';
    IF lama.jenis IS DISTINCT FROM v_jenis OR lama.invoice_id IS DISTINCT FROM v_inv_id
       OR lama.akun_id IS DISTINCT FROM v_akun_id OR lama.referensi_jenis IS DISTINCT FROM v_ref_jenis
       OR lama.referensi_id IS DISTINCT FROM v_ref_id OR lama.nominal IS DISTINCT FROM v_d THEN
      RAISE EXCEPTION 'KUNCI_BENTROK: kunci jurnal dipakai sumber berbeda' USING ERRCODE = 'P0001';
    END IF;
    SELECT jsonb_build_object(
             'jurnal_id', lama.id, 'duplikat', true, 'status_piutang', p2.status, 'sisa_rp', p2.sisa_rp,
             'waktu_ekonomi', (SELECT j.waktu_ekonomi FROM public.jurnal_piutang j WHERE j.id = lama.id),
             'entri', (SELECT jsonb_agg(jsonb_build_object('akun_buku', x.akun_buku, 'arah', x.arah,
                                                           'jumlah_rp', x.jumlah_rp,
                                                           'kunci_ledger_saldo', x.kunci_ledger_saldo) ORDER BY x.id)
                         FROM public.entri_piutang x WHERE x.jurnal_id = lama.id))
      INTO v_hasil FROM public.piutang_tempo p2 WHERE p2.invoice_id = v_inv_id;
    RETURN v_hasil;
  END IF;

  -- 2. Jenis aktif & pasangan (daftar putih §2.2, padanan PASANGAN_JURNAL di @nekat/domain).
  CASE v_jenis
    WHEN 'TERBIT' THEN
      v_debit_wajib := 'PIUTANG_TEMPO'; v_kredit_boleh := ARRAY['PENJUALAN_TEMPO']; v_kredit_wajib := ARRAY['PENJUALAN_TEMPO'];
    WHEN 'BAYAR_GATEWAY' THEN
      v_debit_wajib := 'KLIRING_GATEWAY'; v_kredit_boleh := ARRAY['PIUTANG_TEMPO', 'SALDO_PELANGGAN', 'TAMPUNGAN_TINJAUAN'];
    WHEN 'TAMPUNG' THEN
      v_debit_wajib := 'KLIRING_GATEWAY'; v_kredit_boleh := ARRAY['TAMPUNGAN_TINJAUAN']; v_kredit_wajib := ARRAY['TAMPUNGAN_TINJAUAN'];
    WHEN 'PENGURANGAN' THEN
      v_debit_wajib := 'PENGURANGAN_PENJUALAN'; v_kredit_boleh := ARRAY['PIUTANG_TEMPO', 'SALDO_PELANGGAN', 'TAMPUNGAN_TINJAUAN'];
    WHEN 'BAYAR_SALDO', 'HAPUS_BUKU', 'LEPAS_TAMPUNGAN' THEN
      RAISE EXCEPTION 'JENIS_BELUM_AKTIF: jenis jurnal % belum aktif', v_jenis USING ERRCODE = 'P0001';
    ELSE
      RAISE EXCEPTION 'PASANGAN_TIDAK_SAH: jenis jurnal tidak dikenal' USING ERRCODE = 'P0001';
  END CASE;

  IF jsonb_typeof(p -> 'entri') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'PASANGAN_TIDAK_SAH: entri wajib larik' USING ERRCODE = 'P0001';
  END IF;
  FOR e IN SELECT x ->> 'akun_buku' AS akun_buku, x ->> 'arah' AS arah, x -> 'jumlah_rp' AS jumlah,
                  x ->> 'kunci_ledger_saldo' AS kunci_saldo
             FROM jsonb_array_elements(p -> 'entri') x LOOP
    v_n := v_n + 1;
    IF jsonb_typeof(e.jumlah) IS DISTINCT FROM 'number' OR (e.jumlah #>> '{}') !~ '^[1-9][0-9]{0,15}$' THEN
      RAISE EXCEPTION 'NOMINAL_TIDAK_VALID: nominal entri harus bilangan bulat rupiah > 0' USING ERRCODE = 'P0001';
    END IF;
    v_jml := (e.jumlah #>> '{}')::bigint;
    IF (e.akun_buku = 'SALDO_PELANGGAN') IS DISTINCT FROM (e.kunci_saldo IS NOT NULL AND e.kunci_saldo <> '') THEN
      RAISE EXCEPTION 'PASANGAN_TIDAK_SAH: kunci ledger saldo wajib tepat untuk SALDO_PELANGGAN' USING ERRCODE = 'P0001';
    END IF;
    IF e.arah = 'D' THEN
      v_d_akun := v_d_akun || e.akun_buku;
      v_d := v_d + v_jml;
    ELSIF e.arah = 'K' THEN
      IF e.akun_buku = ANY (v_k_akun) OR NOT (e.akun_buku = ANY (v_kredit_boleh)) THEN
        RAISE EXCEPTION 'PASANGAN_TIDAK_SAH: akun kredit tidak sah atau berulang' USING ERRCODE = 'P0001';
      END IF;
      v_k_akun := v_k_akun || e.akun_buku;
      v_k := v_k + v_jml;
      CASE e.akun_buku
        WHEN 'PIUTANG_TEMPO' THEN v_k_piutang := v_jml;
        WHEN 'SALDO_PELANGGAN' THEN v_k_saldo := v_jml; v_kunci_saldo := e.kunci_saldo;
        WHEN 'TAMPUNGAN_TINJAUAN' THEN v_k_tampung := v_jml;
        ELSE NULL;
      END CASE;
    ELSE
      RAISE EXCEPTION 'PASANGAN_TIDAK_SAH: arah entri harus D atau K' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  IF v_n < 2 OR cardinality(v_d_akun) <> 1 OR v_d_akun[1] IS DISTINCT FROM v_debit_wajib
     OR cardinality(v_k_akun) = 0 OR NOT (v_k_akun @> v_kredit_wajib)
     OR (v_k_saldo > 0 AND v_k_tampung > 0) THEN
    RAISE EXCEPTION 'PASANGAN_TIDAK_SAH: pasangan akun buku tidak sesuai jenis %', v_jenis USING ERRCODE = 'P0001';
  END IF;
  IF v_d <> v_k THEN
    RAISE EXCEPTION 'TIDAK_SEIMBANG: Σ debit harus sama dengan Σ kredit' USING ERRCODE = 'P0001';
  END IF;

  -- 3. Validasi sumber (§2.2.1): fungsi berjalan sebagai pemilik tabel, jadi isi jurnal tidak dipercaya.
  IF inv.metode_bayar <> 'TEMPO' OR inv.jenis_pesanan <> 'INDIVIDU' THEN
    RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: ledger piutang hanya untuk tagihan tempo' USING ERRCODE = 'P0001';
  END IF;
  IF inv.pembayar_akun_id <> v_akun_id THEN
    RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: akun jurnal bukan pembayar invoice' USING ERRCODE = 'P0001';
  END IF;
  -- akun FOR SHARE (urutan §5: setelah invoice/pembayaran, sebelum piutang_tempo). Menahan UPDATE akun (beku/hapus)
  -- sampai commit; kebalikannya, posting yang menunggu membaca status terbaru (celah hapus akun, §5 aturan 4).
  SELECT a.status INTO v_akun_status FROM public.akun a WHERE a.id = v_akun_id FOR SHARE;

  IF v_jenis = 'TERBIT' THEN
    SELECT CASE WHEN jsonb_typeof(k.nilai) = 'boolean' THEN k.nilai::boolean END
      INTO v_aktif FROM public.konfigurasi k WHERE k.kunci = 'tempo.aktif';
    IF NOT COALESCE(v_aktif, false) THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: tempo belum diaktifkan' USING ERRCODE = 'P0001';
    END IF;
    SELECT k.nilai INTO v_jangka_j FROM public.konfigurasi k WHERE k.kunci = 'tempo.jangka_hari';
    -- 1..9999 hari (padanan JANGKA_HARI_MAKS di @nekat/domain); angka bisnisnya diisi pemilik (F2-29).
    IF jsonb_typeof(v_jangka_j) IS DISTINCT FROM 'number' OR (v_jangka_j #>> '{}') !~ '^[1-9][0-9]{0,3}$' THEN
      RAISE EXCEPTION 'TEMPO_ANGKA_BELUM_DIATUR: jangka tempo belum diatur' USING ERRCODE = 'P0001';
    END IF;
    v_jangka := (v_jangka_j #>> '{}')::integer;
    IF inv.status <> 'TEMPO' OR v_d <> inv.total_rp OR v_ref_jenis IS DISTINCT FROM 'INVOICE'
       OR v_ref_id IS DISTINCT FROM v_inv_id OR v_kunci <> 'piutang-terbit:' || v_inv_id::text
       OR EXISTS (SELECT 1 FROM public.piutang_tempo x WHERE x.invoice_id = v_inv_id)
       OR NOT EXISTS (SELECT 1 FROM public.pesanan_individu x WHERE x.invoice_id = v_inv_id) THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: tagihan bukan tempo terbuka / nominal ≠ total / pesanan tidak ada'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_akun_status IS DISTINCT FROM 'AKTIF' THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: akun pembayar tidak aktif' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    SELECT x.* INTO pt FROM public.piutang_tempo x WHERE x.invoice_id = v_inv_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: piutang tagihan tidak ada' USING ERRCODE = 'P0001';
    END IF;
    -- Kredit saldo hanya untuk akun AKTIF; tampungan (BAYAR_GATEWAY/PENGURANGAN) hanya untuk akun tidak AKTIF (B6).
    IF v_jenis IN ('BAYAR_GATEWAY', 'PENGURANGAN')
       AND ((v_k_saldo > 0 AND v_akun_status IS DISTINCT FROM 'AKTIF')
            OR (v_k_tampung > 0 AND v_akun_status = 'AKTIF')) THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: tujuan kelebihan tidak sesuai status akun pembayar' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF v_jenis IN ('BAYAR_GATEWAY', 'TAMPUNG') THEN
    v_awalan_kunci := CASE v_jenis WHEN 'BAYAR_GATEWAY' THEN 'piutang-bayar:' ELSE 'piutang-tampung:' END;
    SELECT b.invoice_id, b.tujuan, b.status, b.jumlah_diterima_rp, b.paid_at_gateway
      INTO pb FROM public.pembayaran b WHERE b.id = v_ref_id FOR SHARE;
    IF NOT FOUND OR v_ref_jenis IS DISTINCT FROM 'PEMBAYARAN' OR pb.invoice_id <> v_inv_id
       OR pb.tujuan <> 'PIUTANG_TEMPO' OR pb.status <> 'DITERIMA_TEMPO'
       OR pb.jumlah_diterima_rp IS NULL OR pb.jumlah_diterima_rp <> v_d
       OR v_kunci <> v_awalan_kunci || v_ref_id::text THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: pembayaran bukan pelunasan tempo yang diterima / nominal capture beda'
        USING ERRCODE = 'P0001';
    END IF;
    IF (v_jenis = 'TAMPUNG' AND pt.status <> 'DIHAPUSBUKUKAN')
       OR (v_jenis = 'BAYAR_GATEWAY' AND pt.status NOT IN ('TERBUKA', 'LUNAS')) THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: status piutang tidak sesuai jenis %', v_jenis USING ERRCODE = 'P0001';
    END IF;
    IF v_jenis = 'BAYAR_GATEWAY' AND v_k_saldo > 0
       AND v_kunci_saldo IS DISTINCT FROM 'kelebihan-tempo:' || v_ref_id::text THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: kunci ledger saldo wajib kelebihan-tempo:{pembayaran}' USING ERRCODE = 'P0001';
    END IF;
    IF v_jenis = 'BAYAR_GATEWAY' AND v_k_piutang <> LEAST(v_d, pt.sisa_rp) THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: bagian piutang wajib min(nominal, sisa)' USING ERRCODE = 'P0001';
    END IF;
    v_waktu := COALESCE(pb.paid_at_gateway, now());
  ELSIF v_jenis = 'PENGURANGAN' THEN
    IF pt.status = 'DIHAPUSBUKUKAN' THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: piutang dihapus buku tidak dikurangi (tinjauan §6.2)' USING ERRCODE = 'P0001';
    END IF;
    IF v_kunci NOT LIKE 'piutang-kurang:%' THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: kunci bukan bentuk pengurangan' USING ERRCODE = 'P0001';
    END IF;
    v_kunci_asli := substr(v_kunci, char_length('piutang-kurang:') + 1);
    IF v_ref_jenis = 'BARIS_INVOICE' THEN
      SELECT b.id, b.invoice_id, (COALESCE(b.harga_dibayar_rp, 0)::numeric * b.qty - b.potongan_baris_rp) AS nilai
        INTO v_baris FROM public.baris_invoice b WHERE b.id = v_ref_id;
      IF NOT FOUND OR v_baris.invoice_id <> v_inv_id
         OR NOT (v_kunci_asli = 'refund:' || v_ref_id::text || ':STOK_HABIS'
                 OR v_kunci_asli ~ ('^refund:' || v_ref_id::text || ':ALOKASI:cutoff:' || v_pola_uuid || '$')) THEN
        RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: baris bukan milik invoice / kunci bukan refund baris yang sah'
          USING ERRCODE = 'P0001';
      END IF;
      -- Satu ALOKASI per baris, apa pun cut-off-nya (pagar saldo wajibAlokasiPertama, lintas kedua ledger).
      IF v_kunci_asli LIKE 'refund:%:ALOKASI:%' AND (
           EXISTS (SELECT 1 FROM public.jurnal_piutang j
                    WHERE j.kunci_idempotensi LIKE 'piutang-kurang:refund:' || v_ref_id::text || ':ALOKASI:%')
           OR EXISTS (SELECT 1 FROM public.ledger_saldo l
                       WHERE l.jenis = 'REFUND' AND l.referensi_jenis = 'BARIS_INVOICE' AND l.referensi_id = v_ref_id
                         AND l.kunci_idempotensi LIKE 'refund:%:ALOKASI:%')) THEN
        RAISE EXCEPTION 'MELEBIHI_DIBAYAR: refund alokasi baris sudah ada' USING ERRCODE = 'P0001';
      END IF;
      SELECT COALESCE((SELECT v.jumlah_rp FROM public.pengembalian_per_baris v WHERE v.baris_id = v_ref_id), 0)
        INTO v_sudah;
      IF v_sudah + v_d > v_baris.nilai THEN
        RAISE EXCEPTION 'MELEBIHI_DIBAYAR: total pengembalian melebihi nilai baris' USING ERRCODE = 'P0001';
      END IF;
    ELSIF v_ref_jenis = 'INVOICE' THEN
      -- E0 (CWE-345): hanya slot batal individu (F-21), dengan slot yang TERBUKTI: slot pesanan invoice ini dan
      -- berstatus DIBATALKAN (pola ikatSumber SLOT_BATAL_INDIVIDU + status slot). `keluhan:` dan `refund_ongkir:`
      -- belum punya sumber yang bisa diverifikasi DB → ditolak sampai tabel sumbernya ada (T-088a / spec keluhan).
      IF v_ref_id IS DISTINCT FROM v_inv_id
         OR v_kunci_asli !~ ('^refund:' || v_inv_id::text || ':SLOT_BATAL:' || v_pola_uuid || '$')
         OR NOT EXISTS (
           SELECT 1 FROM public.pesanan_individu pi JOIN public.slot_kirim sk ON sk.id = pi.slot_kirim_id
            WHERE pi.invoice_id = v_inv_id AND sk.status = 'DIBATALKAN'
              AND pi.slot_kirim_id::text = substr(v_kunci_asli, char_length('refund:' || v_inv_id::text || ':SLOT_BATAL:') + 1)) THEN
        RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: referensi/kunci bukan refund slot batal yang terbukti' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: referensi pengurangan harus BARIS_INVOICE atau INVOICE' USING ERRCODE = 'P0001';
    END IF;
    SELECT COALESCE((SELECT v.jumlah_rp FROM public.pengembalian_per_invoice v WHERE v.invoice_id = v_inv_id), 0)
      INTO v_sudah;
    IF v_sudah + v_d > inv.total_rp THEN
      RAISE EXCEPTION 'MELEBIHI_DIBAYAR: total pengembalian melebihi nilai tagihan' USING ERRCODE = 'P0001';
    END IF;
    IF v_k_piutang <> LEAST(v_d, pt.sisa_rp) THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: bagian piutang wajib min(R, sisa)' USING ERRCODE = 'P0001';
    END IF;
    IF v_k_saldo > 0 AND v_kunci_saldo IS DISTINCT FROM v_kunci_asli THEN
      RAISE EXCEPTION 'SUMBER_TIDAK_SESUAI: kunci ledger saldo wajib kunci refund asli' USING ERRCODE = 'P0001';
    END IF;
    IF v_k_saldo + v_k_tampung > pt.dibayar_rp - pt.dikembalikan_rp THEN
      RAISE EXCEPTION 'MELEBIHI_DIBAYAR: pengembalian melebihi yang sudah dibayar' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- 4. Tulis (penanda + pemilik tabel), lalu proyeksi. Pelanggaran CHECK → rollback seluruh transaksi pemanggil.
  PERFORM set_config('nekat.posting_piutang', 'on', true);
  IF v_jenis = 'TERBIT' THEN
    INSERT INTO public.piutang_tempo (invoice_id, akun_id, pokok_rp, sisa_rp, jangka_hari, jatuh_tempo_pada)
    VALUES (v_inv_id, v_akun_id, inv.total_rp, inv.total_rp, v_jangka,
            ((((inv.diterbitkan_pada AT TIME ZONE 'Asia/Jakarta')::date + v_jangka + 1)::timestamp)
               AT TIME ZONE 'Asia/Jakarta'));
  END IF;
  INSERT INTO public.jurnal_piutang (invoice_id, akun_id, jenis, kunci_idempotensi, referensi_jenis, referensi_id,
                                     waktu_ekonomi)
  VALUES (v_inv_id, v_akun_id, v_jenis, v_kunci, v_ref_jenis, v_ref_id, v_waktu)
  RETURNING id INTO v_jurnal_id;
  INSERT INTO public.entri_piutang (jurnal_id, akun_buku, arah, jumlah_rp, invoice_id, akun_id, kunci_ledger_saldo)
  SELECT v_jurnal_id, x ->> 'akun_buku', x ->> 'arah', (x ->> 'jumlah_rp')::bigint, v_inv_id, v_akun_id,
         NULLIF(x ->> 'kunci_ledger_saldo', '')
    FROM jsonb_array_elements(p -> 'entri') WITH ORDINALITY AS t(x, n) ORDER BY t.n;
  IF v_jenis = 'TERBIT' THEN
    v_sisa_baru := inv.total_rp;
    v_status_baru := 'TERBUKA';
  ELSE
    v_sisa_baru := pt.sisa_rp - v_k_piutang;
    v_status_baru := CASE WHEN pt.status = 'TERBUKA' AND v_sisa_baru = 0 THEN 'LUNAS' ELSE pt.status END;
    UPDATE public.piutang_tempo
       SET sisa_rp = v_sisa_baru,
           dibayar_rp = dibayar_rp + CASE WHEN v_jenis = 'BAYAR_GATEWAY' THEN v_k_piutang ELSE 0 END,
           dikembalikan_rp = dikembalikan_rp
                             + CASE WHEN v_jenis = 'PENGURANGAN' THEN v_k_saldo + v_k_tampung ELSE 0 END,
           status = v_status_baru,
           selesai_pada = CASE WHEN status = 'TERBUKA' AND v_status_baru <> 'TERBUKA' THEN v_waktu ELSE selesai_pada END,
           versi = versi + 1
     WHERE invoice_id = v_inv_id;
    -- Piutang baru LUNAS → invoice TEMPO → LUNAS di statement yang sama transaksinya (K-10; lunas_pada = waktu
    -- ekonomi jurnal yang membuat sisa 0). Trigger promo memindah reservasi ke TERPAKAI lewat cabang LUNAS.
    IF pt.status = 'TERBUKA' AND v_status_baru = 'LUNAS' THEN
      UPDATE public.invoice SET status = 'LUNAS', lunas_pada = v_waktu
       WHERE id = v_inv_id AND status = 'TEMPO' AND metode_bayar = 'TEMPO';
    END IF;
  END IF;
  PERFORM set_config('nekat.posting_piutang', 'off', true);

  RETURN jsonb_build_object('jurnal_id', v_jurnal_id, 'duplikat', false, 'status_piutang', v_status_baru,
                            'sisa_rp', v_sisa_baru, 'waktu_ekonomi', v_waktu,
                            'entri', (SELECT jsonb_agg(jsonb_build_object('akun_buku', x.akun_buku, 'arah', x.arah,
                                                                           'jumlah_rp', x.jumlah_rp,
                                                                           'kunci_ledger_saldo', x.kunci_ledger_saldo)
                                                       ORDER BY x.id)
                                        FROM public.entri_piutang x WHERE x.jurnal_id = v_jurnal_id));
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION posting_jurnal_piutang(jsonb) FROM PUBLIC;
--> statement-breakpoint

-- K0. Setiap invoice TEMPO wajib punya piutang_tempo saat commit (posting TERBIT di transaksi yang sama). Selama
-- flag mati TERBIT ditolak, jadi invoice TEMPO pun tidak bisa tersimpan: gagal tertutup sampai ujung.
CREATE OR REPLACE FUNCTION cek_invoice_tempo_berpiutang() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.piutang_tempo p WHERE p.invoice_id = NEW.id) THEN
    RAISE EXCEPTION 'invoice_tempo_berpiutang: invoice tempo % tanpa jurnal TERBIT', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "invoice_tempo_berpiutang" AFTER INSERT ON "invoice"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.metode_bayar = 'TEMPO')
  EXECUTE FUNCTION cek_invoice_tempo_berpiutang();
--> statement-breakpoint
-- Sapuan picking tagihan tempo (pesanan-individu-siap.ts, cabang UNION ALL terpisah dari indeks XENDIT LUNAS).
CREATE INDEX "invoice_individu_tempo_idx" ON "invoice" USING btree (diterbitkan_pada, id)
  WHERE jenis_pesanan = 'INDIVIDU' AND metode_bayar = 'TEMPO';
--> statement-breakpoint

-- K. akun tidak bisa DIHAPUS selama ada piutang TERBUKA (TP-12, opsional 2). BEFORE UPDATE berjalan setelah kunci
-- baris akun diambil, jadi posting TERBIT yang memegang akun FOR SHARE selesai dulu (atau melihat DIHAPUS).
CREATE OR REPLACE FUNCTION cek_akun_dihapus_tanpa_piutang() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.piutang_tempo p WHERE p.akun_id = NEW.id AND p.status = 'TERBUKA') THEN
    RAISE EXCEPTION 'akun_dihapus_tanpa_piutang: akun masih punya tagihan tempo terbuka'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "akun_dihapus_tanpa_piutang" BEFORE UPDATE OF status ON "akun"
  FOR EACH ROW WHEN (NEW.status = 'DIHAPUS' AND OLD.status IS DISTINCT FROM 'DIHAPUS')
  EXECUTE FUNCTION cek_akun_dihapus_tanpa_piutang();
--> statement-breakpoint

-- L. Hak: tabel piutang hanya ditulis lewat fungsi posting. Peran aplikasi dicabut lagi DML-nya oleh
-- `cli.js siapkan-peran` (TABEL_KHUSUS_BACA_APP) setelah GRANT massal; di sini dicabut dari PUBLIC.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "piutang_tempo", "jurnal_piutang", "entri_piutang" FROM PUBLIC;
