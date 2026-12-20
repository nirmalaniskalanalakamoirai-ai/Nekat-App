-- T-041 laporan harian owner (J-16), EXPAND-ONLY (docs/spec/T-041-laporan-harian.md §5; T-010 §4.3, §7):
--   1. `laporan_harian`: satu snapshot per tanggal WIB (PK = idempotensi job: run ganda / `missed: once` / dua
--      worker → satu laporan). `hitungan` = KPI tanpa uang (boleh tampil tanpa TOTP & jadi isi WA-30);
--      `nominal` = angka Rupiah (hanya panel ber-TOTP + izin laporan.keuangan, N-11). Keduanya tanpa PII.
--      Isi tidak bisa diubah/dihapus (trigger); hanya `kirim_ulang_ke` boleh NAIK (kirim ulang T-010 §4.3,
--      endpoint menyusul — LH-07). TRUNCATE ditolak (pola usulan AH-12c).
--   2. Izin baru `laporan.lihat` (owner & admin; DB baru: seed). Nominal memakai izin lama `laporan.keuangan`
--      (seed T-013, hanya owner) + TOTP ulang.
--   Tidak mengubah tabel lama. Penerima WA-30 dibaca dari `konfigurasi` kunci `laporan.penerima_admin` (tanpa
--   baris bawaan: kosong → admin AKTIF berperan owner, DEFAULT T-010), outbox WA memakai `payload.adminId`.
--
-- URUTAN: 0019 = T-038 (#61, BELUM di main saat branch ini dibuat; branch memuat merge task/T-038-import-csv).
-- `when` 0020 = 1797000000000. MERGE SETELAH #61. Tanpa snapshot meta 0020 (sama dengan 0012–0019).
CREATE TABLE "laporan_harian" (
  "tanggal" date PRIMARY KEY NOT NULL,
  "versi" smallint NOT NULL,
  "hitungan" jsonb NOT NULL,
  "nominal" jsonb NOT NULL,
  "penerima_wa" integer DEFAULT 0 NOT NULL,
  "kirim_ulang_ke" integer DEFAULT 0 NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "laporan_harian_versi" CHECK (versi >= 1),
  CONSTRAINT "laporan_harian_hitungan_objek" CHECK (jsonb_typeof(hitungan) = 'object'
    AND (hitungan->>'versi')::int = versi AND hitungan->>'tanggal' = tanggal::text),
  CONSTRAINT "laporan_harian_nominal_objek" CHECK (jsonb_typeof(nominal) = 'object'
    AND (nominal->>'versi')::int = versi),
  CONSTRAINT "laporan_harian_hitungan_nonneg" CHECK (penerima_wa >= 0 AND kirim_ulang_ke >= 0)
);
--> statement-breakpoint
CREATE INDEX "laporan_harian_dibuat_idx" ON "laporan_harian" ("dibuat_pada" DESC);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION laporan_harian_jaga_ubah() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'laporan_harian tidak boleh dihapus' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.tanggal IS DISTINCT FROM OLD.tanggal OR NEW.versi IS DISTINCT FROM OLD.versi
     OR NEW.hitungan IS DISTINCT FROM OLD.hitungan OR NEW.nominal IS DISTINCT FROM OLD.nominal
     OR NEW.penerima_wa IS DISTINCT FROM OLD.penerima_wa OR NEW.dibuat_pada IS DISTINCT FROM OLD.dibuat_pada
     OR NEW.kirim_ulang_ke < OLD.kirim_ulang_ke THEN
    RAISE EXCEPTION 'laporan_harian: snapshot tidak boleh diubah (hanya kirim_ulang_ke boleh naik)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.diubah_pada := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "laporan_harian_jaga_ubah" BEFORE UPDATE OR DELETE ON "laporan_harian"
  FOR EACH ROW EXECUTE FUNCTION laporan_harian_jaga_ubah();
--> statement-breakpoint
CREATE TRIGGER "laporan_harian_tolak_truncate" BEFORE TRUNCATE ON "laporan_harian"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('laporan.lihat', 'Lihat laporan harian (hitungan) & unduh CSV tanpa nominal uang')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, 'laporan.lihat' FROM "peran" p WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
