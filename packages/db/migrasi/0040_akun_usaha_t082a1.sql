-- T-082a1 Akun usaha: skema & anonimisasi (docs/spec/T-081-akun-usaha.md v0.3.1 §3.1–§3.4, §3.6, §3.8, §16).
-- EXPAND-ONLY: 4 tabel baru, 1 fungsi + 4 constraint trigger baru, CHECK lama diperluas (pola DROP … ADD … NOT VALID
-- lalu VALIDATE, sama dengan `outbox_jenis` 0022), 2 izin baru, dan `CREATE OR REPLACE anonimkan_akun` di atas versi
-- 0038 (T-075a). Tidak ada kolom lama yang dihapus/diubah tipenya, tidak ada backfill, TIDAK ADA baris `konfigurasi`
-- (`mitra.pengajuan_aktif` kosong = fitur mati, gagal tertutup). Tanpa angka bisnis (aturan 4).
--
-- PENOMORAN: 0040 = berikutnya setelah 0039 (T-078b) di `main`; `when` 1799500000000. Branch paralel
-- juga memakai 0040–0041: koordinator menomori ulang saat merge TANPA mengubah isi (pagar `periksaJurnalMigrasi`).
--
--   1. `pengajuan_mitra`: satu baris per pengajuan (riwayat). Maksimal satu pengajuan hidup per akun (UK parsial).
--      PII (alamat, patokan, titik, NPWP terenkripsi) boleh NULL hanya setelah anonimisasi (`dianonimkan_pada`).
--   2. `foto_pengajuan_mitra`: metadata foto (isi berkas TIDAK pernah di DB). FK komposit (pengajuan, akun) →
--      foto hanya bisa dilampirkan ke pengajuan milik pengunggahnya (jaring pengaman IDOR di bawah repo).
--   3. `outlet_franchise`: outlet + tautan akun (dibuat di sini karena `akun_usaha` merujuknya; rute & izin
--      `franchise.kelola` tetap T-084a). `dicabut_oleh` boleh NULL hanya untuk `alasan_cabut = 'AKUN_DIHAPUS'`.
--   4. `akun_usaha`: jangkar status usaha, satu baris per akun; tulis hanya lewat upsert bersyarat di bawah advisory
--      `akun-usaha:{akun}` (repo `akun-usaha.ts`). FK komposit ke pengajuan/outlet milik akun yang SAMA.
--   5. Constraint trigger `akun_usaha_selaras` (DEFERRABLE INITIALLY DEFERRED) pada `akun_usaha` (INSERT/UPDATE/
--      DELETE) dan pada `akun` (INSERT, UPDATE OF jenis_pelanggan): saat commit `akun.jenis_pelanggan` wajib =
--      jenis `akun_usaha` AKTIF, selain itu 'PERORANGAN'. Pembacaan biasa tanpa kunci; ketepatan terhadap tulisan
--      bersamaan dijamin advisory `akun-usaha:{akun}` di semua jalur tulis (§3.8). DELETE ikut diperiksa (spec
--      hanya INSERT/UPDATE): tanpa itu menghapus baris AKTIF meninggalkan akun ber-harga B2B tanpa jangkar.
--      Pertahanan berlapis (O4): baris AKTIF wajib merujuk pengajuan DIVERIFIKASI / outlet AKTIF milik akun itu
--      (trigger yang sama juga pada UPDATE status/akun_id `pengajuan_mitra` & `outlet_franchise`).
--   0. DO block prasyarat (O5): migrasi gagal bila sudah ada akun ber-jenis_pelanggan bukan PERORANGAN.
--   6. CHECK diperluas: `dokumen_legal.jenis` + 'SK_MITRA', `antrean_tinjauan.jenis` + 'PENGAJUAN_MITRA',
--      `outbox.jenis` + 'HAPUS_BERKAS'. `JENIS_LEGAL` aplikasi (gerbang F-23 pembeli) TIDAK diubah di sini (T-082a3).
--   7. Izin `mitra.lihat` (owner, admin, operasional_senior, cs) dan `mitra.verifikasi` (owner, admin,
--      operasional_senior: AG-01/T-072 operasional_senior ⊇ admin; lihat catatan PR).
--   8. `anonimkan_akun`: isi 0038 dipertahankan persis; langkah (b) ditambahkan SETELAH kunci lingkaran dan
--      SEBELUM UPDATE akun; UPDATE akun ikut mereset `jenis_pelanggan = 'PERORANGAN'`.
-- Semua fungsi baru: `SET search_path = pg_catalog, public, pg_temp` (CWE-426, T-056).

-- 0. Prasyarat data (O5): sebelum tabel jangkar ada, tidak boleh ada akun ber-jenis usaha (tanpa akun_usaha, trigger
--    selaras akan menolak setiap UPDATE berikutnya pada akun itu). Gagal = migrasi berhenti; bereskan data dulu.
DO $$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM akun WHERE jenis_pelanggan <> 'PERORANGAN';
  IF n > 0 THEN
    RAISE EXCEPTION 'T-082a1: % akun ber-jenis_pelanggan bukan PERORANGAN tanpa baris akun_usaha; bereskan sebelum migrasi', n
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;
--> statement-breakpoint

-- 1. pengajuan_mitra -----------------------------------------------------------------------------------------
CREATE TABLE "pengajuan_mitra" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "akun_id" uuid NOT NULL,
  "status" text NOT NULL,
  "nama_usaha" text NOT NULL,
  "jenis_usaha" text NOT NULL,
  "jenis_usaha_lain" text,
  "alamat_usaha_teks" text,
  "patokan" text,
  "lat" numeric(9, 6),
  "lng" numeric(9, 6),
  "zona_id" uuid NOT NULL,
  "nib" text,
  "npwp_enc" bytea,
  "npwp_kunci_versi" smallint,
  "sk_mitra_dokumen_id" uuid NOT NULL,
  "kp_dokumen_id" uuid NOT NULL,
  "catatan_admin" text,
  "alasan_kode" text,
  "diajukan_pada" timestamp with time zone NOT NULL,
  "diputus_oleh" uuid,
  "diputus_pada" timestamp with time zone,
  "boleh_ajukan_ulang_sejak" timestamp with time zone,
  "dianonimkan_pada" timestamp with time zone,
  "versi" bigint DEFAULT 1 NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "pengajuan_mitra_status" CHECK (
    status IN ('AJUAN', 'PERLU_PERBAIKAN', 'DIVERIFIKASI', 'DITOLAK', 'DICABUT', 'DITARIK')),
  CONSTRAINT "pengajuan_mitra_nama_usaha" CHECK (char_length(nama_usaha) BETWEEN 1 AND 80),
  CONSTRAINT "pengajuan_mitra_jenis_usaha" CHECK (jenis_usaha ~ '^[A-Z][A-Z_]{0,39}$'),
  CONSTRAINT "pengajuan_mitra_jenis_usaha_lain" CHECK (
    (jenis_usaha_lain IS NULL OR (jenis_usaha = 'LAINNYA' AND char_length(jenis_usaha_lain) BETWEEN 1 AND 40))
    AND (jenis_usaha <> 'LAINNYA' OR jenis_usaha_lain IS NOT NULL OR dianonimkan_pada IS NOT NULL)),
  CONSTRAINT "pengajuan_mitra_alamat" CHECK (
    alamat_usaha_teks IS NULL OR char_length(alamat_usaha_teks) BETWEEN 3 AND 300),
  CONSTRAINT "pengajuan_mitra_patokan" CHECK (patokan IS NULL OR char_length(patokan) <= 120),
  CONSTRAINT "pengajuan_mitra_lat" CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  CONSTRAINT "pengajuan_mitra_lng" CHECK (lng IS NULL OR lng BETWEEN -180 AND 180),
  -- PII lokasi boleh NULL hanya setelah anonimisasi (§3.2).
  CONSTRAINT "pengajuan_mitra_lokasi_wajib" CHECK (
    dianonimkan_pada IS NOT NULL OR (lat IS NOT NULL AND lng IS NOT NULL AND alamat_usaha_teks IS NOT NULL)),
  CONSTRAINT "pengajuan_mitra_nib" CHECK (nib IS NULL OR nib ~ '^[0-9]{13}$'),
  CONSTRAINT "pengajuan_mitra_npwp" CHECK ((npwp_enc IS NULL) = (npwp_kunci_versi IS NULL)),
  CONSTRAINT "pengajuan_mitra_catatan" CHECK (catatan_admin IS NULL OR char_length(catatan_admin) BETWEEN 3 AND 500),
  CONSTRAINT "pengajuan_mitra_alasan_kode" CHECK (alasan_kode IS NULL OR alasan_kode IN (
    'DATA_TIDAK_LENGKAP', 'FOTO_TIDAK_JELAS', 'LUAR_ZONA', 'BUKAN_USAHA', 'DUPLIKAT', 'PERMINTAAN_PEMOHON',
    'BERALIH_FRANCHISE', 'LAINNYA')),
  CONSTRAINT "pengajuan_mitra_diputus" CHECK (
    status NOT IN ('PERLU_PERBAIKAN', 'DIVERIFIKASI', 'DITOLAK', 'DICABUT')
    OR (diputus_oleh IS NOT NULL AND diputus_pada IS NOT NULL)),
  CONSTRAINT "pengajuan_mitra_ditolak_jeda" CHECK (status <> 'DITOLAK' OR boleh_ajukan_ulang_sejak IS NOT NULL),
  CONSTRAINT "pengajuan_mitra_versi_positif" CHECK (versi >= 1)
);
--> statement-breakpoint
ALTER TABLE "pengajuan_mitra" ADD CONSTRAINT "pengajuan_mitra_akun_id_akun_id_fk"
  FOREIGN KEY ("akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pengajuan_mitra" ADD CONSTRAINT "pengajuan_mitra_zona_id_zona_id_fk"
  FOREIGN KEY ("zona_id") REFERENCES "public"."zona"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pengajuan_mitra" ADD CONSTRAINT "pengajuan_mitra_sk_mitra_dokumen_id_dokumen_legal_id_fk"
  FOREIGN KEY ("sk_mitra_dokumen_id") REFERENCES "public"."dokumen_legal"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pengajuan_mitra" ADD CONSTRAINT "pengajuan_mitra_kp_dokumen_id_dokumen_legal_id_fk"
  FOREIGN KEY ("kp_dokumen_id") REFERENCES "public"."dokumen_legal"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pengajuan_mitra" ADD CONSTRAINT "pengajuan_mitra_diputus_oleh_admin_id_fk"
  FOREIGN KEY ("diputus_oleh") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- Maksimal satu pengajuan hidup per akun (gagal ganda → 409 PENGAJUAN_SUDAH_ADA).
CREATE UNIQUE INDEX "pengajuan_mitra_hidup_uk" ON "pengajuan_mitra" USING btree ("akun_id")
  WHERE status IN ('AJUAN', 'PERLU_PERBAIKAN', 'DIVERIFIKASI');
--> statement-breakpoint
-- Target FK komposit (foto & akun_usaha hanya merujuk pengajuan milik akun yang sama).
CREATE UNIQUE INDEX "pengajuan_mitra_id_akun_uk" ON "pengajuan_mitra" USING btree ("id", "akun_id");
--> statement-breakpoint
CREATE INDEX "pengajuan_mitra_antrean_idx" ON "pengajuan_mitra" USING btree ("status", "diajukan_pada");
--> statement-breakpoint
CREATE INDEX "pengajuan_mitra_akun_idx" ON "pengajuan_mitra" USING btree ("akun_id", "diajukan_pada" DESC);
--> statement-breakpoint
-- Sinyal duplikat NIB di panel (bukan UK: NIB sama dari dua akun ditandai, tidak ditolak otomatis).
CREATE INDEX "pengajuan_mitra_nib_idx" ON "pengajuan_mitra" USING btree ("nib")
  WHERE nib IS NOT NULL AND status IN ('AJUAN', 'PERLU_PERBAIKAN', 'DIVERIFIKASI');
--> statement-breakpoint
CREATE TRIGGER "pengajuan_mitra_diubah_pada" BEFORE UPDATE ON "pengajuan_mitra"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint

-- 2. foto_pengajuan_mitra ------------------------------------------------------------------------------------
CREATE TABLE "foto_pengajuan_mitra" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "akun_id" uuid NOT NULL,
  "pengajuan_id" uuid,
  "urutan" smallint,
  "kunci_objek" text NOT NULL,
  "sha256" bytea NOT NULL,
  "mime" text NOT NULL,
  "ukuran_byte" integer NOT NULL,
  "lebar" integer NOT NULL,
  "tinggi" integer NOT NULL,
  "kedaluwarsa_pada" timestamp with time zone,
  "dihapus_pada" timestamp with time zone,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "foto_pengajuan_mitra_urutan" CHECK (
    (pengajuan_id IS NULL AND urutan IS NULL) OR (pengajuan_id IS NOT NULL AND urutan BETWEEN 1 AND 3)),
  -- Kunci acak dari server (≥ 128 bit), tanpa nama asli atau id akun; format persis ditetapkan T-082a2.
  CONSTRAINT "foto_pengajuan_mitra_kunci_objek" CHECK (kunci_objek ~ '^[A-Za-z0-9/_-]{16,200}$'),
  CONSTRAINT "foto_pengajuan_mitra_sha256" CHECK (octet_length(sha256) = 32),
  CONSTRAINT "foto_pengajuan_mitra_mime" CHECK (mime IN ('image/jpeg', 'image/webp')),
  CONSTRAINT "foto_pengajuan_mitra_ukuran" CHECK (ukuran_byte > 0 AND lebar > 0 AND tinggi > 0),
  CONSTRAINT "foto_pengajuan_mitra_sementara" CHECK (pengajuan_id IS NOT NULL OR kedaluwarsa_pada IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "foto_pengajuan_mitra" ADD CONSTRAINT "foto_pengajuan_mitra_akun_id_akun_id_fk"
  FOREIGN KEY ("akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "foto_pengajuan_mitra" ADD CONSTRAINT "foto_pengajuan_mitra_pengajuan_akun_fk"
  FOREIGN KEY ("pengajuan_id", "akun_id") REFERENCES "public"."pengajuan_mitra"("id", "akun_id")
  ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "foto_pengajuan_mitra_kunci_objek_uk" ON "foto_pengajuan_mitra" USING btree ("kunci_objek");
--> statement-breakpoint
CREATE UNIQUE INDEX "foto_pengajuan_mitra_urutan_uk" ON "foto_pengajuan_mitra" USING btree ("pengajuan_id", "urutan")
  WHERE pengajuan_id IS NOT NULL AND dihapus_pada IS NULL;
--> statement-breakpoint
CREATE INDEX "foto_pengajuan_mitra_akun_idx" ON "foto_pengajuan_mitra" USING btree ("akun_id", "dibuat_pada");
--> statement-breakpoint
-- Sapuan foto sementara kedaluwarsa (job `sapu-foto-mitra`, T-082a2).
CREATE INDEX "foto_pengajuan_mitra_sementara_idx" ON "foto_pengajuan_mitra" USING btree ("kedaluwarsa_pada")
  WHERE pengajuan_id IS NULL AND dihapus_pada IS NULL;
--> statement-breakpoint

-- 3. outlet_franchise ----------------------------------------------------------------------------------------
CREATE TABLE "outlet_franchise" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "nama_outlet" text NOT NULL,
  "alamat_usaha_teks" text NOT NULL,
  "lat" numeric(9, 6) NOT NULL,
  "lng" numeric(9, 6) NOT NULL,
  "zona_id" uuid NOT NULL,
  "nomor_rujukan_perjanjian" text NOT NULL,
  "status" text DEFAULT 'DRAF' NOT NULL,
  "akun_id" uuid,
  "dibuat_oleh" uuid NOT NULL,
  "ditautkan_oleh" uuid,
  "dicabut_oleh" uuid,
  "dicabut_pada" timestamp with time zone,
  "alasan_cabut" text,
  "versi" bigint DEFAULT 1 NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "outlet_franchise_status" CHECK (status IN ('DRAF', 'AKTIF', 'DICABUT')),
  CONSTRAINT "outlet_franchise_nama" CHECK (char_length(nama_outlet) BETWEEN 1 AND 80),
  CONSTRAINT "outlet_franchise_alamat" CHECK (char_length(alamat_usaha_teks) BETWEEN 3 AND 300),
  CONSTRAINT "outlet_franchise_lat" CHECK (lat BETWEEN -90 AND 90),
  CONSTRAINT "outlet_franchise_lng" CHECK (lng BETWEEN -180 AND 180),
  CONSTRAINT "outlet_franchise_rujukan" CHECK (nomor_rujukan_perjanjian ~ '^[A-Za-z0-9/._-]{1,64}$'),
  -- DRAF = belum tertaut akun; AKTIF/DICABUT = pernah ditautkan (akun & penaut tetap tercatat sebagai riwayat).
  CONSTRAINT "outlet_franchise_tautan" CHECK (
    (status = 'DRAF' AND akun_id IS NULL AND ditautkan_oleh IS NULL)
    OR (status <> 'DRAF' AND akun_id IS NOT NULL AND ditautkan_oleh IS NOT NULL)),
  -- Pola CHECK §3.1: dicabut_oleh wajib bila DICABUT, kecuali pencabutan sistem oleh anonimkan_akun.
  CONSTRAINT "outlet_franchise_dicabut" CHECK (
    status <> 'DICABUT'
    OR (dicabut_pada IS NOT NULL AND alasan_cabut IS NOT NULL
        AND (dicabut_oleh IS NOT NULL OR alasan_cabut = 'AKUN_DIHAPUS'))),
  CONSTRAINT "outlet_franchise_belum_dicabut" CHECK (
    status = 'DICABUT' OR (dicabut_pada IS NULL AND dicabut_oleh IS NULL AND alasan_cabut IS NULL)),
  CONSTRAINT "outlet_franchise_alasan" CHECK (alasan_cabut IS NULL OR char_length(alasan_cabut) BETWEEN 3 AND 500),
  CONSTRAINT "outlet_franchise_versi_positif" CHECK (versi >= 1)
);
--> statement-breakpoint
ALTER TABLE "outlet_franchise" ADD CONSTRAINT "outlet_franchise_zona_id_zona_id_fk"
  FOREIGN KEY ("zona_id") REFERENCES "public"."zona"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "outlet_franchise" ADD CONSTRAINT "outlet_franchise_akun_id_akun_id_fk"
  FOREIGN KEY ("akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "outlet_franchise" ADD CONSTRAINT "outlet_franchise_dibuat_oleh_admin_id_fk"
  FOREIGN KEY ("dibuat_oleh") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "outlet_franchise" ADD CONSTRAINT "outlet_franchise_ditautkan_oleh_admin_id_fk"
  FOREIGN KEY ("ditautkan_oleh") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "outlet_franchise" ADD CONSTRAINT "outlet_franchise_dicabut_oleh_admin_id_fk"
  FOREIGN KEY ("dicabut_oleh") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- 1 akun per outlet dan 1 outlet AKTIF per akun (F2-19).
CREATE UNIQUE INDEX "outlet_franchise_akun_aktif_uk" ON "outlet_franchise" USING btree ("akun_id")
  WHERE status = 'AKTIF';
--> statement-breakpoint
CREATE UNIQUE INDEX "outlet_franchise_id_akun_uk" ON "outlet_franchise" USING btree ("id", "akun_id");
--> statement-breakpoint
CREATE INDEX "outlet_franchise_akun_idx" ON "outlet_franchise" USING btree ("akun_id", "id")
  WHERE akun_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER "outlet_franchise_diubah_pada" BEFORE UPDATE ON "outlet_franchise"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint

-- 4. akun_usaha ----------------------------------------------------------------------------------------------
CREATE TABLE "akun_usaha" (
  "akun_id" uuid PRIMARY KEY NOT NULL,
  "jenis" text NOT NULL,
  "status" text NOT NULL,
  "pengajuan_mitra_id" uuid,
  "outlet_franchise_id" uuid,
  "aktif_sejak" timestamp with time zone NOT NULL,
  "dicabut_pada" timestamp with time zone,
  "dicabut_oleh" uuid,
  "alasan_cabut" text,
  "izinkan_ajukan_ulang" boolean DEFAULT false NOT NULL,
  "versi" bigint DEFAULT 1 NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "akun_usaha_jenis" CHECK (jenis IN ('MITRA_GROSIR', 'FRANCHISE')),
  CONSTRAINT "akun_usaha_status" CHECK (status IN ('AKTIF', 'DICABUT')),
  CONSTRAINT "akun_usaha_satu_rujukan" CHECK (num_nonnulls(pengajuan_mitra_id, outlet_franchise_id) = 1),
  CONSTRAINT "akun_usaha_rujukan_jenis" CHECK (
    (jenis = 'MITRA_GROSIR' AND pengajuan_mitra_id IS NOT NULL)
    OR (jenis = 'FRANCHISE' AND outlet_franchise_id IS NOT NULL)),
  -- §3.1: dicabut_oleh wajib bila DICABUT, kecuali pencabutan sistem `anonimkan_akun` (AKUN_DIHAPUS).
  CONSTRAINT "akun_usaha_dicabut" CHECK (
    status <> 'DICABUT'
    OR (dicabut_pada IS NOT NULL AND alasan_cabut IS NOT NULL
        AND (dicabut_oleh IS NOT NULL OR alasan_cabut = 'AKUN_DIHAPUS'))),
  CONSTRAINT "akun_usaha_aktif_bersih" CHECK (
    status <> 'AKTIF'
    OR (dicabut_pada IS NULL AND dicabut_oleh IS NULL AND alasan_cabut IS NULL AND NOT izinkan_ajukan_ulang)),
  CONSTRAINT "akun_usaha_alasan" CHECK (alasan_cabut IS NULL OR char_length(alasan_cabut) BETWEEN 3 AND 500),
  CONSTRAINT "akun_usaha_versi_positif" CHECK (versi >= 1)
);
--> statement-breakpoint
ALTER TABLE "akun_usaha" ADD CONSTRAINT "akun_usaha_akun_id_akun_id_fk"
  FOREIGN KEY ("akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "akun_usaha" ADD CONSTRAINT "akun_usaha_pengajuan_akun_fk"
  FOREIGN KEY ("pengajuan_mitra_id", "akun_id") REFERENCES "public"."pengajuan_mitra"("id", "akun_id")
  ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "akun_usaha" ADD CONSTRAINT "akun_usaha_outlet_akun_fk"
  FOREIGN KEY ("outlet_franchise_id", "akun_id") REFERENCES "public"."outlet_franchise"("id", "akun_id")
  ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "akun_usaha" ADD CONSTRAINT "akun_usaha_dicabut_oleh_admin_id_fk"
  FOREIGN KEY ("dicabut_oleh") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "akun_usaha_status_idx" ON "akun_usaha" USING btree ("jenis", "status");
--> statement-breakpoint
CREATE TRIGGER "akun_usaha_diubah_pada" BEFORE UPDATE ON "akun_usaha"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint
REVOKE ALL ON "pengajuan_mitra", "foto_pengajuan_mitra", "outlet_franchise", "akun_usaha" FROM PUBLIC;
--> statement-breakpoint

-- 5. Constraint trigger akun_usaha_selaras (§3.1) ------------------------------------------------------------
--    Dijalankan saat commit (INITIALLY DEFERRED) untuk setiap akun yang tersentuh. Pembacaan biasa tanpa kunci
--    (tanpa FOR SHARE/UPDATE): ketepatan terhadap tulisan bersamaan dijamin advisory `akun-usaha:{akun}` di
--    semua jalur tulis (§3.8); trigger hanya jaring pengaman untuk SQL yang melewati domain. Pesan galat tanpa
--    id akun (log server bisa memuat pesan).
CREATE OR REPLACE FUNCTION akun_usaha_selaras() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  ids uuid[];
  a uuid;
  jp text;
  harap text;
  u record;
BEGIN
  IF TG_TABLE_NAME = 'akun' THEN
    ids := ARRAY[NEW.id];
  ELSIF TG_OP = 'DELETE' THEN
    ids := ARRAY[OLD.akun_id];
  ELSIF TG_OP = 'UPDATE' THEN
    ids := ARRAY[OLD.akun_id, NEW.akun_id];
  ELSE
    ids := ARRAY[NEW.akun_id];
  END IF;
  FOREACH a IN ARRAY ids LOOP
    CONTINUE WHEN a IS NULL;
    SELECT ak.jenis_pelanggan INTO jp FROM public.akun ak WHERE ak.id = a;
    CONTINUE WHEN NOT FOUND;
    SELECT au.jenis, au.status, au.pengajuan_mitra_id, au.outlet_franchise_id INTO u
      FROM public.akun_usaha au WHERE au.akun_id = a;
    harap := CASE WHEN FOUND AND u.status = 'AKTIF' THEN u.jenis ELSE 'PERORANGAN' END;
    IF jp IS DISTINCT FROM harap THEN
      RAISE EXCEPTION 'akun_usaha_selaras: akun.jenis_pelanggan (%) tidak sesuai status akun_usaha (%)', jp, harap
        USING ERRCODE = 'check_violation', CONSTRAINT = 'akun_usaha_selaras';
    END IF;
    -- O4 (pertahanan berlapis): status usaha AKTIF hanya dengan rujukan yang masih sah — pengajuan DIVERIFIKASI
    -- (Mitra) atau outlet AKTIF milik akun itu (Franchise).
    IF harap = 'MITRA_GROSIR' AND NOT EXISTS (
         SELECT 1 FROM public.pengajuan_mitra p WHERE p.id = u.pengajuan_mitra_id AND p.status = 'DIVERIFIKASI') THEN
      RAISE EXCEPTION 'akun_usaha_selaras: akun_usaha AKTIF MITRA_GROSIR tanpa pengajuan DIVERIFIKASI'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'akun_usaha_selaras';
    ELSIF harap = 'FRANCHISE' AND NOT EXISTS (
         SELECT 1 FROM public.outlet_franchise o
          WHERE o.id = u.outlet_franchise_id AND o.status = 'AKTIF' AND o.akun_id = a) THEN
      RAISE EXCEPTION 'akun_usaha_selaras: akun_usaha AKTIF FRANCHISE tanpa outlet AKTIF'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'akun_usaha_selaras';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "akun_usaha_selaras" AFTER INSERT OR UPDATE OR DELETE ON "akun_usaha"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION akun_usaha_selaras();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "akun_usaha_selaras" AFTER INSERT OR UPDATE OF jenis_pelanggan ON "akun"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION akun_usaha_selaras();
--> statement-breakpoint
-- O4: pengajuan/outlet rujukan yang berubah status (mis. DIVERIFIKASI → DICABUT tanpa mencabut akun_usaha) ikut dicek.
CREATE CONSTRAINT TRIGGER "akun_usaha_selaras" AFTER UPDATE OF status, akun_id ON "pengajuan_mitra"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION akun_usaha_selaras();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "akun_usaha_selaras" AFTER UPDATE OF status, akun_id ON "outlet_franchise"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION akun_usaha_selaras();
--> statement-breakpoint
-- Trigger baris DELETE tidak berjalan untuk TRUNCATE (pagar T-056 §2): TRUNCATE akun_usaha ditolak.
CREATE TRIGGER "akun_usaha_tolak_truncate" BEFORE TRUNCATE ON "akun_usaha"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint

-- 6. Perluasan CHECK lama ------------------------------------------------------------------------------------
ALTER TABLE "dokumen_legal" DROP CONSTRAINT "dokumen_legal_jenis";
--> statement-breakpoint
ALTER TABLE "dokumen_legal" ADD CONSTRAINT "dokumen_legal_jenis"
  CHECK (jenis IN ('SYARAT_KETENTUAN', 'KEBIJAKAN_PRIVASI', 'SK_MITRA')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "dokumen_legal" VALIDATE CONSTRAINT "dokumen_legal_jenis";
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" DROP CONSTRAINT "tinjauan_jenis";
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" ADD CONSTRAINT "tinjauan_jenis" CHECK (jenis IN ('MODAL_PECAHAN', 'HARGA_PECAHAN',
  'INVOICE_FINAL_BELUM_LUNAS', 'KATEGORI', 'SKU_BELUM_DIPETAKAN', 'TIMPAAN_KEDALUWARSA', 'GRUP_DITAHAN',
  'DANA_DITAHAN', 'PEMBAYARAN_YATIM', 'NOMINAL_TIDAK_COCOK', 'PICKING_GAGAL', 'KONFLIK_IDEMPOTENSI',
  'KODE_AMBIL_TERKUNCI', 'RETUR_STOK', 'PENGAJUAN_MITRA')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" VALIDATE CONSTRAINT "tinjauan_jenis";
--> statement-breakpoint
ALTER TABLE "outbox" DROP CONSTRAINT "outbox_jenis";
--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_jenis"
  CHECK (jenis IN ('WA', 'PICKING', 'BATAL_PEMBAYARAN_XENDIT', 'CEK_PEMBAYARAN', 'COD_DITERBITKAN',
                   'HAPUS_BERKAS')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "outbox" VALIDATE CONSTRAINT "outbox_jenis";
--> statement-breakpoint

-- 7. Izin ------------------------------------------------------------------------------------------------------
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('mitra.lihat', 'Lihat antrean & data pengajuan Mitra (tersamar; foto & alamat lengkap butuh mitra.verifikasi + pii.lihat)'),
  ('mitra.verifikasi', 'Setujui / tolak / minta perbaikan / cabut Mitra (alasan wajib, TOTP, tercatat)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
    CROSS JOIN (VALUES ('mitra.lihat'), ('mitra.verifikasi')) AS i(kode)
   WHERE p.kode IN ('owner', 'admin', 'operasional_senior')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, 'mitra.lihat' FROM "peran" p WHERE p.kode = 'cs'
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 8. anonimkan_akun: isi 0038 dipertahankan persis; (b) ditambahkan setelah (a). CREATE OR REPLACE mengganti
--    atribut fungsi, jadi SECURITY DEFINER dan search_path ditulis ulang eksplisit. Urutan kunci (§3.6, §3.8):
--    advisory `anonimkan_akun` → lingkaran → advisory `akun-usaha:{akun}` → `akun_usaha` → pengajuan/outlet →
--    UPDATE akun. Tidak ada jalur status usaha yang mengunci lingkaran → tanpa siklus.
--    (b) Pengajuan AJUAN/PERLU_PERBAIKAN → DITARIK; DIVERIFIKASI → DICABUT (mesin status §4.1: status usaha
--        dicabut); PII semua pengajuan akun di-NULL-kan, `nama_usaha` → '[dihapus]'. Foto belum dihapus → outbox
--        HAPUS_BERKAS (idempoten per kunci objek) + `dihapus_pada`. `akun_usaha`/outlet AKTIF → DICABUT dengan
--        `alasan_cabut = 'AKUN_DIHAPUS'`, `dicabut_oleh` NULL. Baris yang SUDAH DICABUT admin: `alasan_cabut` → 'AKUN_DIHAPUS'
--        (O1, CWE-359; teks alasan admin bisa memuat data pribadi). UPDATE akun ikut `jenis_pelanggan = 'PERORANGAN'`
--        (tanpa ini `akun_usaha_selaras` menggagalkan commit hapus akun Mitra/Franchise).
CREATE OR REPLACE FUNCTION anonimkan_akun(p_akun_id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- (a0) Serialkan semua hapus akun (N1, LB-I-53).
  PERFORM pg_advisory_xact_lock(hashtext('anonimkan_akun'));
  -- (a)  Kunci lingkaran milik akun SEBELUM baris akun (urutan lingkaran → akun, §3.8).
  PERFORM 1 FROM lingkaran WHERE pemilik_akun_id = p_akun_id ORDER BY id FOR UPDATE;
  -- (b)  Akun usaha (T-082a1): advisory per akun (kunci pertama semua jalur status usaha) → akun_usaha →
  --      pengajuan/outlet (urut id) → foto → UPDATE akun.
  PERFORM pg_advisory_xact_lock(hashtext('akun-usaha:' || p_akun_id::text));
  PERFORM 1 FROM akun_usaha WHERE akun_id = p_akun_id FOR UPDATE;
  PERFORM 1 FROM pengajuan_mitra WHERE akun_id = p_akun_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM outlet_franchise WHERE akun_id = p_akun_id ORDER BY id FOR UPDATE;
  UPDATE akun_usaha SET status = 'DICABUT', dicabut_pada = now(), dicabut_oleh = NULL,
                        alasan_cabut = 'AKUN_DIHAPUS', versi = versi + 1
   WHERE akun_id = p_akun_id AND status = 'AKTIF';
  UPDATE outlet_franchise SET status = 'DICABUT', dicabut_pada = now(), dicabut_oleh = NULL,
                              alasan_cabut = 'AKUN_DIHAPUS', versi = versi + 1
   WHERE akun_id = p_akun_id AND status = 'AKTIF';
  -- O1 (CWE-359): alasan cabut admin yang sudah ada (teks bebas, bisa memuat data pribadi) diganti penanda netral.
  --    `dicabut_oleh`/`dicabut_pada` tetap (jejak admin).
  UPDATE akun_usaha SET alasan_cabut = 'AKUN_DIHAPUS', versi = versi + 1
   WHERE akun_id = p_akun_id AND status = 'DICABUT' AND alasan_cabut <> 'AKUN_DIHAPUS';
  UPDATE outlet_franchise SET alasan_cabut = 'AKUN_DIHAPUS', versi = versi + 1
   WHERE akun_id = p_akun_id AND status = 'DICABUT' AND alasan_cabut <> 'AKUN_DIHAPUS';
  UPDATE pengajuan_mitra
     SET status = CASE WHEN status = 'DIVERIFIKASI' THEN 'DICABUT'
                       WHEN status IN ('AJUAN', 'PERLU_PERBAIKAN') THEN 'DITARIK'
                       ELSE status END,
         nama_usaha = '[dihapus]', jenis_usaha_lain = NULL, alamat_usaha_teks = NULL, patokan = NULL,
         lat = NULL, lng = NULL, nib = NULL, npwp_enc = NULL, npwp_kunci_versi = NULL, catatan_admin = NULL,
         dianonimkan_pada = COALESCE(dianonimkan_pada, now()), versi = versi + 1
   WHERE akun_id = p_akun_id
     AND (dianonimkan_pada IS NULL OR status IN ('AJUAN', 'PERLU_PERBAIKAN', 'DIVERIFIKASI'));
  INSERT INTO outbox (jenis, kunci_idempotensi, payload)
    SELECT 'HAPUS_BERKAS', 'hapus-berkas:' || f.kunci_objek, jsonb_build_object('kunciObjek', f.kunci_objek)
      FROM foto_pengajuan_mitra f
     WHERE f.akun_id = p_akun_id AND f.dihapus_pada IS NULL
     ORDER BY f.id
    ON CONFLICT (kunci_idempotensi) DO NOTHING;
  UPDATE foto_pengajuan_mitra SET dihapus_pada = now() WHERE akun_id = p_akun_id AND dihapus_pada IS NULL;
  -- Isi 0002/0038 (dipertahankan persis; UPDATE akun + jenis_pelanggan).
  PERFORM set_config('nekat.anonimisasi', 'on', true);
  UPDATE persetujuan_legal SET ip_hmac = NULL, user_agent_ringkas = NULL WHERE akun_id = p_akun_id;
  UPDATE alamat SET alamat_teks = NULL, patokan = NULL, catatan_kurir = NULL, lat = NULL, lng = NULL,
                    dihapus_pada = COALESCE(dihapus_pada, now())
   WHERE akun_id = p_akun_id;
  UPDATE akun SET nomor_hp_e164 = NULL, nama_panggilan = NULL, status = 'DIHAPUS', jenis_pelanggan = 'PERORANGAN',
                  dianonimkan_pada = now(), diubah_pada = now()
   WHERE id = p_akun_id;
  PERFORM set_config('nekat.anonimisasi', 'off', true);
  INSERT INTO log_audit (jenis, aktor, ref_jenis, ref_id) VALUES ('ANONIMISASI_AKUN', 'SISTEM', 'akun', p_akun_id::text);
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION anonimkan_akun(uuid) FROM PUBLIC;
