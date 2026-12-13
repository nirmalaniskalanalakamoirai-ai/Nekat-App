-- T-039 admin grup & pesanan, EXPAND-ONLY (docs/spec/T-039-admin-grup-pesanan.md §6):
--   1. `slot_kirim.menit_siap_picking` (T-010 §4.1 "slot_kirim + menit_siap_picking NULL", dipakai J-10
--      batas tahan F-13). NULL = batas tahan = awal slot (DEFAULT T-010). Tanpa nilai bawaan (bukan angka bisnis).
--   2. `permintaan_lepas_tahan`: permintaan admin G7 ("Lanjutkan" grup DITAHAN). Evaluasi ulang butuh
--      InventorySource + engine harga DI LUAR transaksi, jadi diproses worker (job `grup-lepas-tahan`)
--      dengan jalur cut-off T-023 yang sama. Maks satu permintaan MENUNGGU per grup (indeks unik parsial).
--   3. Izin terpisah per tindakan: grup.lihat, grup.lepas_tahan, grup.batalkan, slot.batalkan,
--      pesanan.lihat, pesanan.ekspor (pemetaan peran hanya bila peran sudah ada; DB baru: seed).
--   4. Pagar DB (trigger baru, tabel lama tidak diubah):
--      a. `slot_status_akhir`: slot DIBATALKAN tidak bisa hidup lagi.
--      b. `grup_pindah_slot`: `grup.slot_kirim_id` hanya boleh berubah bila slot ASAL DIBATALKAN, slot TUJUAN
--         DIBUKA di zona yang sama, dan grup berstatus HARGA_TERKUNCI (F-21, ongkir-slot §5.4). Status slot
--         dibaca FOR SHARE (urutan kunci: penulis sudah memegang grup → kedua slot FOR UPDATE, urut id).
--      c. `permintaan_lepas_tahan_status_maju`: MENUNGGU → SELESAI | TIDAK_LOLOS | GAGAL, final tidak berubah.
--
-- URUTAN: main sampai 0013; #55 (T-033b) memakai 0014; T-035 (paralel) mungkin 0015. `when` jurnal 0016
-- (1796600000000) > 0014 (1796400000000), menyisakan 1796500000000 untuk 0015. MERGE SETELAH #56 (dan
-- setelah 0015 bila T-035 masuk duluan, karena migrator drizzle melewati migrasi ber-`when` lebih kecil dari
-- migrasi terakhir yang sudah diterapkan).
ALTER TABLE "slot_kirim" ADD COLUMN "menit_siap_picking" integer;
--> statement-breakpoint
ALTER TABLE "slot_kirim" ADD CONSTRAINT "slot_menit_siap_picking" CHECK (
  menit_siap_picking IS NULL OR (menit_siap_picking >= 0 AND menit_siap_picking <= 10080)
);
--> statement-breakpoint
CREATE TABLE "permintaan_lepas_tahan" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "grup_id" uuid NOT NULL REFERENCES "grup"("id") ON DELETE RESTRICT,
  "admin_id" uuid NOT NULL REFERENCES "admin"("id") ON DELETE RESTRICT,
  "alasan" text NOT NULL,
  "status" text DEFAULT 'MENUNGGU' NOT NULL,
  -- Jenis hasil evaluasi ulang (HARGA_TERKUNCI, alasan DITAHAN baru, KURANG_AKUN_LUNAS, …); tanpa PII.
  "hasil" text,
  "percobaan" smallint DEFAULT 0 NOT NULL,
  "proses_setelah" timestamp with time zone DEFAULT now() NOT NULL,
  "selesai_pada" timestamp with time zone,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "permintaan_lepas_tahan_status" CHECK (status IN ('MENUNGGU', 'SELESAI', 'TIDAK_LOLOS', 'GAGAL')),
  CONSTRAINT "permintaan_lepas_tahan_alasan" CHECK (char_length(btrim(alasan)) BETWEEN 3 AND 500),
  CONSTRAINT "permintaan_lepas_tahan_percobaan" CHECK (percobaan >= 0),
  CONSTRAINT "permintaan_lepas_tahan_final_lengkap" CHECK (
    (status = 'MENUNGGU' AND selesai_pada IS NULL) OR (status <> 'MENUNGGU' AND selesai_pada IS NOT NULL AND hasil IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX "permintaan_lepas_tahan_menunggu_uk" ON "permintaan_lepas_tahan" ("grup_id")
  WHERE status = 'MENUNGGU';
--> statement-breakpoint
CREATE INDEX "permintaan_lepas_tahan_antrean_idx" ON "permintaan_lepas_tahan" ("proses_setelah")
  WHERE status = 'MENUNGGU';
--> statement-breakpoint
CREATE TRIGGER "permintaan_lepas_tahan_diubah_pada" BEFORE UPDATE ON "permintaan_lepas_tahan"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_permintaan_lepas_tahan_maju() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'MENUNGGU' THEN
    RAISE EXCEPTION 'permintaan_lepas_tahan_final: % tidak bisa diubah', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.grup_id IS DISTINCT FROM OLD.grup_id OR NEW.admin_id IS DISTINCT FROM OLD.admin_id
     OR NEW.alasan IS DISTINCT FROM OLD.alasan THEN
    RAISE EXCEPTION 'permintaan_lepas_tahan_tetap: grup/admin/alasan tidak bisa diubah'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "permintaan_lepas_tahan_status_maju" BEFORE UPDATE ON "permintaan_lepas_tahan"
  FOR EACH ROW EXECUTE FUNCTION cek_permintaan_lepas_tahan_maju();
--> statement-breakpoint
CREATE TRIGGER "permintaan_lepas_tahan_tanpa_hapus" BEFORE DELETE ON "permintaan_lepas_tahan"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_slot_status_akhir() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'DIBATALKAN' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'slot_status_akhir: DIBATALKAN tidak bisa berubah ke %', NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "slot_status_akhir" BEFORE UPDATE OF status ON "slot_kirim"
  FOR EACH ROW EXECUTE FUNCTION cek_slot_status_akhir();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_grup_pindah_slot() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  asal record;
  tujuan record;
BEGIN
  IF NEW.slot_kirim_id IS NOT DISTINCT FROM OLD.slot_kirim_id THEN
    RETURN NEW;
  END IF;
  -- Urutan kunci: pemindah sudah memegang kedua slot FOR UPDATE (urut id); FOR SHARE di sini tidak menambah
  -- antrean baru bagi penulis yang benar, dan menahan penulis lain yang belum mengunci slot.
  SELECT status, zona_id INTO asal FROM slot_kirim WHERE id = OLD.slot_kirim_id FOR SHARE;
  SELECT status, zona_id INTO tujuan FROM slot_kirim WHERE id = NEW.slot_kirim_id FOR SHARE;
  IF asal.status IS DISTINCT FROM 'DIBATALKAN' THEN
    RAISE EXCEPTION 'grup_pindah_slot: slot asal belum DIBATALKAN' USING ERRCODE = 'check_violation';
  END IF;
  IF tujuan.status IS DISTINCT FROM 'DIBUKA' OR tujuan.zona_id IS DISTINCT FROM asal.zona_id
     OR NEW.zona_id IS DISTINCT FROM tujuan.zona_id THEN
    RAISE EXCEPTION 'grup_pindah_slot: slot tujuan wajib DIBUKA di zona yang sama'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'HARGA_TERKUNCI' OR NEW.status <> 'HARGA_TERKUNCI' THEN
    RAISE EXCEPTION 'grup_pindah_slot: hanya grup HARGA_TERKUNCI yang dipindah (F-21), status %', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "grup_pindah_slot" BEFORE UPDATE OF slot_kirim_id ON "grup"
  FOR EACH ROW EXECUTE FUNCTION cek_grup_pindah_slot();
--> statement-breakpoint
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('grup.lihat', 'Lihat grup, slot & antrean tinjauan grup (tersamar)'),
  ('grup.lepas_tahan', 'Minta evaluasi ulang grup DITAHAN (lepas tahanan, alasan wajib)'),
  ('grup.batalkan', 'Batalkan grup DITAHAN + refund ke saldo (alasan wajib)'),
  ('slot.batalkan', 'Batalkan slot kirim + pindahkan grup (F-21, alasan wajib)'),
  ('pesanan.lihat', 'Lihat daftar pesanan/tagihan (tanpa PII)'),
  ('pesanan.ekspor', 'Ekspor ringkas pesanan (tanpa PII, tercatat)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
    CROSS JOIN (VALUES ('grup.lihat'), ('grup.lepas_tahan'), ('grup.batalkan'), ('slot.batalkan'),
                       ('pesanan.lihat'), ('pesanan.ekspor')) AS i(kode)
   WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
