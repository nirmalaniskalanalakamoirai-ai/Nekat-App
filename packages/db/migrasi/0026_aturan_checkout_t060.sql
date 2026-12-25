-- T-060 aturan checkout (keputusan.md §17, DIPUTUSKAN 24 Des 2026 sementara). Hanya data izin; tidak ada
-- kolom/tabel/trigger baru.
--   CD-01: izin `cod.ambang_ubah` (ubah nilai KPI COD) HANYA untuk peran `owner`, selaras `konfigurasi.ubah`.
--          Hak peran `admin` dicabut. Seed DB baru (`seed.ts`) menandai izin ini owner saja.
-- Aturan lain T-060 (kapasitas slot CD-06, pesanan COD terbuka CD-10, promo pesanan individu CD-07) ditegakkan
-- di transaksi repo di bawah kunci yang sudah ada (pembayaran.md §3.5) dan tidak memerlukan skema baru.
DELETE FROM "peran_izin" WHERE "izin_kode" = 'cod.ambang_ubah' AND "peran_kode" <> 'owner';
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, 'cod.ambang_ubah' FROM "peran" p
   WHERE p.kode = 'owner' AND EXISTS (SELECT 1 FROM "izin" WHERE kode = 'cod.ambang_ubah')
  ON CONFLICT DO NOTHING;
