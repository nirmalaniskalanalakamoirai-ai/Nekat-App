-- T-065 operasi pembayaran admin (docs/spec/T-065-operasi-pembayaran.md; docs/flow/pembayaran.md §4.2, §8, §11).
-- Keputusan §17 (DIPUTUSKAN 2026-12-24, sementara): TT-04/AG-02 "tutup tagihan" four-eyes, AG-03 pelepasan
-- DANA_DITAHAN four-eyes setelah akun AKTIF, AG-01 izin per tindakan, C16-02 hapus akun mencabut semua sesi.
-- CATATAN NOMOR: dicadangkan sebagai 0029 (0026–0028 dipakai branch lain yang belum merge). Pagar jurnal
-- (`periksaJurnalMigrasi`) mewajibkan idx berurutan, jadi di branch ini berkas bernomor 0026 dengan `when`
-- 1797900000000 (> 0026–0028 branch lain); saat merge diganti nomornya menjadi 0029 tanpa mengubah isi.
--   1. `antrean_tinjauan.versi`: kunci optimistik tindakan admin atas satu tinjauan (naik di setiap tindakan).
--   2. `pengajuan_tinjauan`: pengajuan admin A + keputusan admin B (four-eyes, CHECK DB pemutus ≠ pengaju).
--      Satu pengajuan hidup (MENUNGGU_PERSETUJUAN/DISETUJUI) per tinjauan. Trigger: insert hanya untuk tinjauan
--      TERBUKA dengan jenis yang cocok; status hanya maju dari MENUNGGU_PERSETUJUAN; isi pengajuan tetap;
--      DELETE ditolak.
--   3. Trigger status akhir pembayaran: NOMINAL_TIDAK_COCOK → LUNAS (TERIMA_NOMINAL) / LUNAS_TERLAMBAT
--      (KEMBALIKAN_KE_SALDO) HANYA bila ada pengajuan DISETUJUI yang cocok untuk tinjauan pembayaran itu
--      (K-58: tidak pernah otomatis). Aturan lama tetap.
--   4. Izin per tindakan (AG-01): `tagihan.tutup_ajukan`, `dana.lepas_ajukan` (owner & admin),
--      `tagihan.tutup_setujui`, `dana.lepas_setujui` (owner saja, setara `saldo.setujui`).
--   5. C16-02: akun → DIHAPUS mencabut semua sesi akun itu (trigger, termasuk lewat anonimkan_akun()).
--      Pembekuan TIDAK mencabut sesi (C16-01: akun beku tetap boleh membaca saldo & status tagihan).
-- Semua fungsi baru: `SET search_path = pg_catalog, public, pg_temp` (CWE-426, T-056).

-- 1. antrean_tinjauan.versi ------------------------------------------------------------------------------
ALTER TABLE "antrean_tinjauan" ADD COLUMN "versi" bigint DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" ADD CONSTRAINT "tinjauan_versi_positif" CHECK (versi >= 1);
--> statement-breakpoint

-- 2. pengajuan_tinjauan ------------------------------------------------------------------------------------
CREATE TABLE "pengajuan_tinjauan" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "tinjauan_id" uuid NOT NULL,
  "tindakan" text NOT NULL,
  "jumlah_rp" bigint NOT NULL,
  "status" text NOT NULL,
  "diajukan_oleh" uuid NOT NULL,
  "alasan_ajukan" text NOT NULL,
  "diajukan_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diputus_oleh" uuid,
  "alasan_putus" text,
  "diputus_pada" timestamp with time zone,
  "pengajuan_koreksi_id" uuid,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "pengajuan_tinjauan_tindakan"
    CHECK (tindakan IN ('TERIMA_NOMINAL', 'KEMBALIKAN_KE_SALDO', 'LEPAS_DANA')),
  CONSTRAINT "pengajuan_tinjauan_status" CHECK (status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI', 'DITOLAK')),
  CONSTRAINT "pengajuan_tinjauan_jumlah_nonneg" CHECK (jumlah_rp >= 0),
  CONSTRAINT "pengajuan_tinjauan_alasan" CHECK (char_length(btrim(alasan_ajukan)) BETWEEN 3 AND 500),
  CONSTRAINT "pengajuan_tinjauan_four_eyes" CHECK (diputus_oleh IS NULL OR diputus_oleh <> diajukan_oleh),
  CONSTRAINT "pengajuan_tinjauan_diputus" CHECK (
    (status = 'MENUNGGU_PERSETUJUAN' AND diputus_oleh IS NULL AND diputus_pada IS NULL AND alasan_putus IS NULL
       AND pengajuan_koreksi_id IS NULL)
    OR (status IN ('DISETUJUI', 'DITOLAK') AND diputus_oleh IS NOT NULL AND diputus_pada IS NOT NULL
        AND char_length(btrim(COALESCE(alasan_putus, ''))) BETWEEN 3 AND 500)),
  CONSTRAINT "pengajuan_tinjauan_koreksi_hanya_disetujui"
    CHECK (pengajuan_koreksi_id IS NULL OR status = 'DISETUJUI')
);
--> statement-breakpoint
ALTER TABLE "pengajuan_tinjauan" ADD CONSTRAINT "pengajuan_tinjauan_tinjauan_id_fk"
  FOREIGN KEY ("tinjauan_id") REFERENCES "public"."antrean_tinjauan"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pengajuan_tinjauan" ADD CONSTRAINT "pengajuan_tinjauan_diajukan_oleh_admin_id_fk"
  FOREIGN KEY ("diajukan_oleh") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pengajuan_tinjauan" ADD CONSTRAINT "pengajuan_tinjauan_diputus_oleh_admin_id_fk"
  FOREIGN KEY ("diputus_oleh") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pengajuan_tinjauan" ADD CONSTRAINT "pengajuan_tinjauan_koreksi_fk"
  FOREIGN KEY ("pengajuan_koreksi_id") REFERENCES "public"."pengajuan_koreksi_saldo"("id")
  ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "pengajuan_tinjauan_satu_hidup_uk" ON "pengajuan_tinjauan" USING btree ("tinjauan_id")
  WHERE status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI');
--> statement-breakpoint
CREATE UNIQUE INDEX "pengajuan_tinjauan_koreksi_uk" ON "pengajuan_tinjauan" USING btree ("pengajuan_koreksi_id")
  WHERE pengajuan_koreksi_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "pengajuan_tinjauan_menunggu_idx" ON "pengajuan_tinjauan" USING btree ("diajukan_pada")
  WHERE status = 'MENUNGGU_PERSETUJUAN';
--> statement-breakpoint
CREATE TRIGGER "pengajuan_tinjauan_diubah_pada" BEFORE UPDATE ON "pengajuan_tinjauan"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_pengajuan_tinjauan() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  t record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pengajuan_tinjauan: DELETE tidak diizinkan' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'MENUNGGU_PERSETUJUAN' THEN
      RAISE EXCEPTION 'pengajuan_tinjauan: pengajuan baru wajib MENUNGGU_PERSETUJUAN' USING ERRCODE = 'check_violation';
    END IF;
    SELECT a.jenis, a.entitas_jenis, a.status INTO t FROM public.antrean_tinjauan a WHERE a.id = NEW.tinjauan_id;
    IF t.status IS DISTINCT FROM 'TERBUKA' THEN
      RAISE EXCEPTION 'pengajuan_tinjauan: tinjauan % tidak TERBUKA', NEW.tinjauan_id USING ERRCODE = 'check_violation';
    END IF;
    IF NOT ((NEW.tindakan IN ('TERIMA_NOMINAL', 'KEMBALIKAN_KE_SALDO')
              AND t.jenis = 'NOMINAL_TIDAK_COCOK' AND t.entitas_jenis = 'pembayaran')
            OR (NEW.tindakan = 'LEPAS_DANA' AND t.jenis = 'DANA_DITAHAN')) THEN
      RAISE EXCEPTION 'pengajuan_tinjauan: tindakan % tidak cocok dengan tinjauan %', NEW.tindakan, t.jenis
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'MENUNGGU_PERSETUJUAN'
     OR NEW.tinjauan_id IS DISTINCT FROM OLD.tinjauan_id OR NEW.tindakan IS DISTINCT FROM OLD.tindakan
     OR NEW.jumlah_rp IS DISTINCT FROM OLD.jumlah_rp OR NEW.diajukan_oleh IS DISTINCT FROM OLD.diajukan_oleh
     OR NEW.alasan_ajukan IS DISTINCT FROM OLD.alasan_ajukan OR NEW.diajukan_pada IS DISTINCT FROM OLD.diajukan_pada
     OR NEW.dibuat_pada IS DISTINCT FROM OLD.dibuat_pada THEN
    RAISE EXCEPTION 'pengajuan_tinjauan: hanya pengajuan yang menunggu yang bisa diputus, isinya tetap'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "pengajuan_tinjauan_jaga" BEFORE INSERT OR UPDATE OR DELETE ON "pengajuan_tinjauan"
  FOR EACH ROW EXECUTE FUNCTION cek_pengajuan_tinjauan();
--> statement-breakpoint
-- T-056: tabel berpenjaga DELETE juga menolak TRUNCATE.
CREATE TRIGGER "pengajuan_tinjauan_tolak_truncate" BEFORE TRUNCATE ON "pengajuan_tinjauan"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint

-- 3. Status akhir pembayaran: jalan keluar NOMINAL_TIDAK_COCOK hanya lewat pengajuan DISETUJUI ---------------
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

-- 4. Izin per tindakan (AG-01) ----------------------------------------------------------------------------
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('tagihan.tutup_ajukan', 'Ajukan tutup tagihan untuk tinjauan nominal tidak cocok (alasan, TOTP, tercatat)'),
  ('tagihan.tutup_setujui', 'Setujui/tolak pengajuan tutup tagihan admin lain (four-eyes, TOTP)'),
  ('dana.lepas_ajukan', 'Ajukan pelepasan dana ditahan setelah akun aktif (alasan, TOTP, tercatat)'),
  ('dana.lepas_setujui', 'Setujui/tolak pengajuan pelepasan dana ditahan admin lain (four-eyes, TOTP)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
   CROSS JOIN (VALUES ('tagihan.tutup_ajukan'), ('dana.lepas_ajukan')) AS i(kode)
   WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
   CROSS JOIN (VALUES ('tagihan.tutup_setujui'), ('dana.lepas_setujui')) AS i(kode)
   WHERE p.kode = 'owner'
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 5. C16-02: akun DIHAPUS → semua sesi dicabut ------------------------------------------------------------
CREATE OR REPLACE FUNCTION cabut_sesi_akun_dihapus() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.sesi SET dicabut_pada = now()
   WHERE akun_id = NEW.id AND dicabut_pada IS NULL;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER "akun_dihapus_cabut_sesi" AFTER UPDATE OF status ON "akun"
  FOR EACH ROW WHEN (NEW.status = 'DIHAPUS' AND OLD.status IS DISTINCT FROM 'DIHAPUS')
  EXECUTE FUNCTION cabut_sesi_akun_dihapus();
--> statement-breakpoint
-- Sesi akun yang sudah DIHAPUS sebelum migrasi ini ikut dicabut.
UPDATE "sesi" SET "dicabut_pada" = now()
 WHERE "dicabut_pada" IS NULL AND "akun_id" IN (SELECT "id" FROM "akun" WHERE "status" = 'DIHAPUS');
