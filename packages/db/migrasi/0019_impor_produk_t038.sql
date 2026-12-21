-- T-038 import CSV produk, EXPAND-ONLY (docs/spec/T-038-import-csv.md §6):
--   1. `impor_produk`: jejak setiap konfirmasi impor yang DITERAPKAN (append-only). `kunci` = kunci idempotensi
--      dari klien (satu pratinjau → satu kunci): konfirmasi ulang/paralel dengan kunci sama mengembalikan hasil
--      tersimpan, bukan menerapkan dua kali. `hash_berkas` = SHA-256 byte mentah berkas (kunci terikat ke berkas;
--      kunci sama + berkas beda ditolak di aplikasi). `ringkasan` tanpa PII dan tanpa nominal harga/modal
--      (nominal ada di `log_admin` entitas `harga_produk`, hanya terbaca pemegang `harga.ubah`).
--   2. Izin baru `produk.impor` (owner & admin; DB baru: seed). Kolom modal/harga/MOQ/bebas PPN tetap butuh
--      `harga.ubah` (diperiksa per baris di domain).
--   Tidak mengubah tabel lama. Penulisan harga lewat impor tetap melewati constraint trigger
--   `harga_level_pagar` (0018); transaksi impor menjalankan `SET CONSTRAINTS harga_level_pagar IMMEDIATE` dan
--   SAVEPOINT per produk (T-037 §4.1).
--
-- URUTAN: 0017 = T-040 (#59), 0018 = T-037 (#60). `when` 0019 = 1796900000000. MERGE SETELAH #59 DAN #60.
-- Tanpa snapshot meta 0019 (sama dengan 0012–0018).
CREATE TABLE "impor_produk" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "kunci" uuid NOT NULL,
  "hash_berkas" text NOT NULL,
  "nama_berkas" text,
  "admin_id" uuid NOT NULL REFERENCES "admin"("id") ON DELETE RESTRICT,
  "alasan" text NOT NULL,
  "ringkasan" jsonb NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "impor_produk_hash_format" CHECK (hash_berkas ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "impor_produk_alasan_wajib" CHECK (char_length(btrim(alasan)) BETWEEN 3 AND 500),
  CONSTRAINT "impor_produk_nama_berkas" CHECK (nama_berkas IS NULL OR char_length(nama_berkas) <= 200)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "impor_produk_kunci_uk" ON "impor_produk" ("kunci");
--> statement-breakpoint
CREATE INDEX "impor_produk_hash_idx" ON "impor_produk" ("hash_berkas", "dibuat_pada" DESC);
--> statement-breakpoint
CREATE TRIGGER "impor_produk_append_only" BEFORE UPDATE OR DELETE ON "impor_produk"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('produk.impor', 'Impor produk/SKU/satuan jual dari CSV (TOTP + alasan; kolom harga butuh harga.ubah)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, 'produk.impor' FROM "peran" p WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
