-- T-064 (DP-01, keputusan-terbuka DIPUTUSKAN 2026-12-24 sementara): kolom `slug` unik di produk agar link
-- produk yang dibagikan terbaca manusia (`/p/minyak-goreng-2l`). API katalog menerima slug ATAU id (UUID);
-- link lama `/p/{uuid}` tetap berlaku dan web mengalihkan ke URL slug (kanonis).
--
-- NOMOR: task meminta 0028 (0026/0027 dipakai PR lain yang belum di-merge). Jurnal drizzle mewajibkan idx
-- berurutan (tes `migrasi-jurnal`), jadi di branch ini berkas = 0026; SAAT MERGE ganti nama ke nomor
-- berikutnya yang kosong (0028) + idx jurnal. `when` sengaja 1797800000000 (> nilai PR 0026/0027) agar urutan
-- tetap naik setelah diberi nomor baru.
--
-- EXPAND-ONLY: hanya menambah kolom, fungsi, trigger, indeks. Pengisian slug:
--   - Dasar = nama huruf kecil, selain a-z0-9 jadi "-", maks. 60 karakter (slug terpanjang 93, di bawah
--     batas panjang parameter rute Fastify 100); kosong → "produk".
--   - Sudah dipakai produk lain / berbentuk UUID → + "-" + 8 hex pertama id; masih bentrok → + id penuh.
--   - Diisi trigger BEFORE INSERT (dan UPDATE yang mengosongkan slug). Slug TIDAK ikut berubah saat nama
--     diubah (link yang sudah dibagikan tetap hidup). Kunci advisory per dasar slug menserialkan sisipan
--     bernama sama (impor CSV paralel).

CREATE FUNCTION slug_dasar_produk(nama text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(
    nullif(trim(BOTH '-' FROM left(trim(BOTH '-' FROM regexp_replace(lower(coalesce(nama, '')), '[^a-z0-9]+', '-', 'g')), 60)), ''),
    'produk'
  )
$$;
--> statement-breakpoint

CREATE FUNCTION produk_isi_slug() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  dasar text;
  calon text;
  hex text;
BEGIN
  IF NEW.slug IS NOT NULL THEN
    RETURN NEW;
  END IF;
  dasar := slug_dasar_produk(NEW.nama);
  PERFORM pg_advisory_xact_lock(hashtext('produk_slug:' || dasar));
  hex := replace(NEW.id::text, '-', '');
  calon := dasar;
  IF calon ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR EXISTS (SELECT 1 FROM produk WHERE slug = calon AND id <> NEW.id) THEN
    calon := dasar || '-' || left(hex, 8);
    IF EXISTS (SELECT 1 FROM produk WHERE slug = calon AND id <> NEW.id) THEN
      calon := dasar || '-' || hex;
    END IF;
  END IF;
  NEW.slug := calon;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

ALTER TABLE "produk" ADD COLUMN "slug" text;
--> statement-breakpoint

CREATE TRIGGER "produk_isi_slug" BEFORE INSERT OR UPDATE OF slug ON "produk"
  FOR EACH ROW EXECUTE FUNCTION produk_isi_slug();
--> statement-breakpoint

-- Isi baris lama (urut id agar hasil deterministik untuk nama kembar: id terkecil mendapat slug polos).
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT id FROM produk WHERE slug IS NULL ORDER BY id LOOP
    UPDATE produk SET slug = NULL WHERE id = r.id;
  END LOOP;
END;
$$;
--> statement-breakpoint

ALTER TABLE "produk" ALTER COLUMN "slug" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "produk" ADD CONSTRAINT "produk_slug_format" CHECK (
  char_length(slug) BETWEEN 1 AND 100
  AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  AND slug !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
);
--> statement-breakpoint
CREATE UNIQUE INDEX "produk_slug_unik" ON "produk" USING btree ("slug");
