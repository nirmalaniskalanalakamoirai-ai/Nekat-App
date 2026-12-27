-- T-070 cut-off per peserta + akuntansi ongkir. Keputusan: keputusan.md §17 + keputusan-terbuka.md CO-05, L-02,
-- PK-14, O-13, LH-03 (DIPUTUSKAN 24 Des 2026 SEMENTARA). Tanpa angka bisnis.
-- EXPAND-ONLY: tiga tabel baru + kolom nullable di `kuotasi_ongkir`. Data lama tidak diubah.
--   1. `kredit_tertahan` (CO-05, L-02): rincian kredit cut-off yang DITAHAN untuk peserta yang akun peserta/pembayarnya
--      tidak AKTIF (DIBEKUKAN/DIHAPUS) saat harga dikunci. Satu baris per sumber ledger yang AKAN ditulis (selisih,
--      refund alokasi per baris, refund ongkir A8, biaya admin A8) — sumber & nominal dikunci di transaksi cut-off,
--      sehingga pelepasan admin (T-065 four-eyes) menulis entri ledger dengan kunci idempotensi ASLI tanpa menghitung
--      ulang. Σ baris belum dilepas = `peserta_grup.kredit_tertahan_rp`. Baris tidak pernah dihapus; hanya
--      `dilepas_pada` yang boleh diisi sekali (trigger); TRUNCATE ditolak (pola T-056).
--   2. `penanggungan_ongkir` (PK-14, O-13): ongkir yang ditanggung NEKAT per grup/peserta/alasan, kunci idempotensi
--      `tanggung:{grup_id}:{alasan}:{peserta_id atau -}`. Append-only (trigger menolak UPDATE/DELETE/TRUNCATE).
--   3. `kuotasi_ongkir` (PK-14): + `urutan_armada`, `rincian` (tanpa PII/koordinat), `dipakai_pada`; satu baris per
--      unit armada kuotasi grup yang dipakai saat tagihan terbit (UK grup + urutan untuk kuotasi grup).
-- Semua fungsi baru: `SET search_path = pg_catalog, public, pg_temp` (CWE-426).
-- NOMOR: 0035 di branch ini; T-069 juga memakai 0035 secara paralel → dinomori ulang saat merge.

CREATE TABLE "kredit_tertahan" (
  "id" bigserial PRIMARY KEY,
  "peserta_id" uuid NOT NULL,
  "grup_id" uuid NOT NULL,
  "invoice_id" uuid NOT NULL REFERENCES "invoice"("id") ON DELETE restrict,
  "jenis" text NOT NULL,
  "baris_invoice_id" uuid REFERENCES "baris_invoice"("id") ON DELETE restrict,
  "job_cutoff_id" text,
  "jumlah_rp" bigint NOT NULL,
  "kode_tolak" text NOT NULL,
  "dibuat_pada" timestamptz NOT NULL DEFAULT now(),
  "dilepas_pada" timestamptz,
  CONSTRAINT "kredit_tertahan_peserta_grup_fk" FOREIGN KEY ("peserta_id", "grup_id")
    REFERENCES "peserta_grup"("id", "grup_id") ON DELETE restrict,
  CONSTRAINT "kredit_tertahan_jenis" CHECK (jenis IN ('SELISIH_HARGA', 'REFUND_ALOKASI', 'REFUND_ONGKIR',
                                                       'REFUND_BIAYA_ADMIN_A8')),
  CONSTRAINT "kredit_tertahan_jumlah_positif" CHECK (jumlah_rp > 0),
  CONSTRAINT "kredit_tertahan_kode" CHECK (kode_tolak IN ('AKUN_DIBEKUKAN', 'AKUN_TIDAK_AKTIF')),
  CONSTRAINT "kredit_tertahan_baris_konsisten" CHECK (
    (jenis = 'REFUND_ALOKASI') = (baris_invoice_id IS NOT NULL AND job_cutoff_id IS NOT NULL)
  ),
  CONSTRAINT "kredit_tertahan_sumber_uk" UNIQUE NULLS NOT DISTINCT ("peserta_id", "jenis", "baris_invoice_id")
);
--> statement-breakpoint
CREATE INDEX "kredit_tertahan_grup_idx" ON "kredit_tertahan" USING btree ("grup_id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_kredit_tertahan_tetap() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'kredit_tertahan: baris % tidak boleh dihapus', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - 'dilepas_pada') IS DISTINCT FROM (to_jsonb(OLD) - 'dilepas_pada')
     OR OLD.dilepas_pada IS NOT NULL OR NEW.dilepas_pada IS NULL THEN
    RAISE EXCEPTION 'kredit_tertahan: baris % hanya boleh ditandai dilepas sekali', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "kredit_tertahan_tetap" BEFORE UPDATE OR DELETE ON "kredit_tertahan"
  FOR EACH ROW EXECUTE FUNCTION cek_kredit_tertahan_tetap();
--> statement-breakpoint
CREATE TRIGGER "kredit_tertahan_tolak_truncate" BEFORE TRUNCATE ON "kredit_tertahan"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint

CREATE TABLE "penanggungan_ongkir" (
  "id" bigserial PRIMARY KEY,
  "grup_id" uuid NOT NULL REFERENCES "grup"("id") ON DELETE restrict,
  "peserta_id" uuid,
  "alasan" text NOT NULL,
  "nilai_rp" bigint NOT NULL,
  "kunci_idempotensi" text NOT NULL,
  "dibuat_pada" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "penanggungan_peserta_grup_fk" FOREIGN KEY ("peserta_id", "grup_id")
    REFERENCES "peserta_grup"("id", "grup_id") ON DELETE restrict,
  CONSTRAINT "penanggungan_alasan" CHECK (alasan IN ('PESERTA_DIKELUARKAN', 'ALOKASI_PARSIAL', 'PECAHAN_DIBUANG',
                                                     'ARMADA_AKTUAL_LEBIH_MAHAL', 'GRATIS_ONGKIR', 'ANTAR_GAGAL')),
  CONSTRAINT "penanggungan_nilai_nonneg" CHECK (nilai_rp >= 0),
  CONSTRAINT "penanggungan_kunci_format" CHECK (
    kunci_idempotensi = 'tanggung:' || grup_id::text || ':' || alasan || ':' || COALESCE(peserta_id::text, '-')
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX "penanggungan_ongkir_kunci_uk" ON "penanggungan_ongkir" USING btree ("kunci_idempotensi");
--> statement-breakpoint
CREATE INDEX "penanggungan_ongkir_grup_idx" ON "penanggungan_ongkir" USING btree ("grup_id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION tolak_ubah_penanggungan_ongkir() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'penanggungan_ongkir: append-only (% ditolak)', TG_OP USING ERRCODE = 'check_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "penanggungan_ongkir_append_only" BEFORE UPDATE OR DELETE ON "penanggungan_ongkir"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_penanggungan_ongkir();
--> statement-breakpoint
CREATE TRIGGER "penanggungan_ongkir_tolak_truncate" BEFORE TRUNCATE ON "penanggungan_ongkir"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint

ALTER TABLE "kuotasi_ongkir" ADD COLUMN "urutan_armada" smallint;
--> statement-breakpoint
ALTER TABLE "kuotasi_ongkir" ADD COLUMN "rincian" jsonb;
--> statement-breakpoint
ALTER TABLE "kuotasi_ongkir" ADD COLUMN "dipakai_pada" timestamptz;
--> statement-breakpoint
ALTER TABLE "kuotasi_ongkir" ADD CONSTRAINT "kuotasi_urutan_positif" CHECK (
  urutan_armada IS NULL OR urutan_armada >= 1
);
--> statement-breakpoint
CREATE UNIQUE INDEX "kuotasi_grup_urutan_uk" ON "kuotasi_ongkir" USING btree ("grup_id", "urutan_armada")
  WHERE peserta_id IS NULL AND urutan_armada IS NOT NULL;
