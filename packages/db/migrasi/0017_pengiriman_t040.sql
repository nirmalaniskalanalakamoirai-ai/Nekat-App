-- T-040 pasca cut-off: picking & daftar antar, EXPAND-ONLY (docs/spec/T-040-picking-daftar-antar.md §5).
--   1. `paket`: satu paket per peserta yang barangnya dipicking (G12: grup HARGA_TERKUNCI → DIPROSES saat
--      permintaan picking DITERIMA/DUPLIKAT oleh InventorySource). TANPA PII: hanya id, cara kirim, drop
--      point, berat, status. Nama/HP/alamat dirender saat unduh dari peserta_grup/akun (ongkir-slot §8).
--      Status hanya maju (trigger) sesuai cara kirim: ANTAR_RUMAH DIKEMAS→DIKIRIM→DITERIMA, DIKIRIM→
--      SIAP_DIAMBIL (antar gagal, O-11)→DITERIMA; DROP_POINT DIKEMAS→SIAP_DIAMBIL→DITERIMA (PK-02);
--      keduanya SIAP_DIAMBIL→TIDAK_DIAMBIL (F-28: dianggap diterima, tanpa uang; PK-13).
--   2. `daftar_antar` + `daftar_antar_stop`: versi daftar antar per slot (H13, T-010 J-08), append-only,
--      TANPA PII: hanya penugasan paket → unit armada + urutan. Versi baru = baris baru (UK slot+versi).
--   3. Izin `pengiriman.lihat` (daftar picking & antar tanpa PII) dan `pengiriman.ubah_status` (ubah status
--      kirim, alasan wajib). Unduh/cetak berisi kontak & alamat memakai izin `pii.lihat` yang sudah ada.
--
-- URUTAN: basis branch T-039 (0016, `when` 1796600000000). `when` 0017 = 1796700000000. T-037 (paralel)
-- memakai 0018 (> 1796700000000). MERGE SETELAH #58.
CREATE TABLE "paket" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "grup_id" uuid NOT NULL REFERENCES "grup"("id") ON DELETE RESTRICT,
  "peserta_id" uuid NOT NULL,
  "slot_kirim_id" uuid NOT NULL REFERENCES "slot_kirim"("id") ON DELETE RESTRICT,
  -- Nomor urut dalam grup (urut bergabung) → kode tampilan `{kode_grup}-{nomor}`; bukan data pribadi.
  "nomor" smallint NOT NULL,
  "cara_kirim" text NOT NULL,
  -- Drop point tujuan: wajib untuk DROP_POINT; untuk ANTAR_RUMAH hanya setelah antar gagal (O-11).
  "drop_point_id" uuid REFERENCES "drop_point"("id") ON DELETE RESTRICT,
  "status" text DEFAULT 'DIKEMAS' NOT NULL,
  "antar_gagal" boolean DEFAULT false NOT NULL,
  -- Σ qty teralokasi × berat satuan jual (gram). `berat_tidak_lengkap` = ada satuan berat 0 (CG-08).
  "berat_gram" bigint DEFAULT 0 NOT NULL,
  "berat_tidak_lengkap" boolean DEFAULT false NOT NULL,
  "jumlah_unit" integer DEFAULT 0 NOT NULL,
  "dikirim_pada" timestamp with time zone,
  "siap_diambil_pada" timestamp with time zone,
  "diterima_pada" timestamp with time zone,
  "tidak_diambil_pada" timestamp with time zone,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "paket_peserta_grup_fk" FOREIGN KEY ("peserta_id", "grup_id")
    REFERENCES "peserta_grup"("id", "grup_id") ON DELETE RESTRICT,
  CONSTRAINT "paket_status" CHECK (
    status IN ('DIKEMAS', 'DIKIRIM', 'SIAP_DIAMBIL', 'DITERIMA', 'TIDAK_DIAMBIL')
  ),
  CONSTRAINT "paket_cara_kirim" CHECK (cara_kirim IN ('ANTAR_RUMAH', 'DROP_POINT')),
  CONSTRAINT "paket_nomor" CHECK (nomor > 0),
  CONSTRAINT "paket_angka_nonneg" CHECK (berat_gram >= 0 AND jumlah_unit >= 0),
  CONSTRAINT "paket_tujuan_konsisten" CHECK (
    (cara_kirim = 'DROP_POINT' AND drop_point_id IS NOT NULL AND NOT antar_gagal)
    OR (cara_kirim = 'ANTAR_RUMAH' AND NOT antar_gagal AND drop_point_id IS NULL)
    OR (cara_kirim = 'ANTAR_RUMAH' AND antar_gagal AND drop_point_id IS NOT NULL
        AND status IN ('SIAP_DIAMBIL', 'DITERIMA', 'TIDAK_DIAMBIL'))
  ),
  CONSTRAINT "paket_waktu_lengkap" CHECK (
    (status <> 'DIKIRIM' OR dikirim_pada IS NOT NULL)
    AND (status <> 'SIAP_DIAMBIL' OR siap_diambil_pada IS NOT NULL)
    AND (status <> 'DITERIMA' OR diterima_pada IS NOT NULL)
    AND (status <> 'TIDAK_DIAMBIL' OR (siap_diambil_pada IS NOT NULL AND tidak_diambil_pada IS NOT NULL))
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX "paket_peserta_uk" ON "paket" ("peserta_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "paket_grup_nomor_uk" ON "paket" ("grup_id", "nomor");
--> statement-breakpoint
CREATE INDEX "paket_slot_status_idx" ON "paket" ("slot_kirim_id", "status");
--> statement-breakpoint
CREATE TRIGGER "paket_diubah_pada" BEFORE UPDATE ON "paket"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint
CREATE TRIGGER "paket_tanpa_hapus" BEFORE DELETE ON "paket"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
-- Status paket hanya maju (lapis kedua setelah domain `transisiPaket`); identitas paket tetap.
CREATE OR REPLACE FUNCTION cek_paket_status_maju() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.grup_id IS DISTINCT FROM OLD.grup_id OR NEW.peserta_id IS DISTINCT FROM OLD.peserta_id
     OR NEW.slot_kirim_id IS DISTINCT FROM OLD.slot_kirim_id OR NEW.nomor IS DISTINCT FROM OLD.nomor
     OR NEW.cara_kirim IS DISTINCT FROM OLD.cara_kirim OR NEW.berat_gram IS DISTINCT FROM OLD.berat_gram
     OR NEW.jumlah_unit IS DISTINCT FROM OLD.jumlah_unit
     OR NEW.berat_tidak_lengkap IS DISTINCT FROM OLD.berat_tidak_lengkap THEN
    RAISE EXCEPTION 'paket_tetap: identitas/isi paket tidak bisa diubah' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    IF NEW.antar_gagal IS DISTINCT FROM OLD.antar_gagal OR NEW.drop_point_id IS DISTINCT FROM OLD.drop_point_id
       OR NEW.dikirim_pada IS DISTINCT FROM OLD.dikirim_pada
       OR NEW.siap_diambil_pada IS DISTINCT FROM OLD.siap_diambil_pada
       OR NEW.diterima_pada IS DISTINCT FROM OLD.diterima_pada
       OR NEW.tidak_diambil_pada IS DISTINCT FROM OLD.tidak_diambil_pada THEN
      RAISE EXCEPTION 'paket_tetap: kolom status hanya berubah bersama status' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT (
       (OLD.cara_kirim = 'ANTAR_RUMAH' AND (
          (OLD.status = 'DIKEMAS' AND NEW.status = 'DIKIRIM')
          OR (OLD.status = 'DIKIRIM' AND NEW.status IN ('DITERIMA', 'SIAP_DIAMBIL'))
          OR (OLD.status = 'SIAP_DIAMBIL' AND NEW.status IN ('DITERIMA', 'TIDAK_DIAMBIL'))))
       OR (OLD.cara_kirim = 'DROP_POINT' AND (
          (OLD.status = 'DIKEMAS' AND NEW.status = 'SIAP_DIAMBIL')
          OR (OLD.status = 'SIAP_DIAMBIL' AND NEW.status IN ('DITERIMA', 'TIDAK_DIAMBIL'))))
     ) THEN
    RAISE EXCEPTION 'paket_status_maju: % → % tidak diizinkan untuk %', OLD.status, NEW.status, OLD.cara_kirim
      USING ERRCODE = 'check_violation';
  END IF;
  -- Waktu tahap yang sudah tercatat dan tanda antar gagal tidak bisa ditimpa/dihapus.
  IF (OLD.dikirim_pada IS NOT NULL AND NEW.dikirim_pada IS DISTINCT FROM OLD.dikirim_pada)
     OR (OLD.siap_diambil_pada IS NOT NULL AND NEW.siap_diambil_pada IS DISTINCT FROM OLD.siap_diambil_pada)
     OR (OLD.antar_gagal AND NOT NEW.antar_gagal)
     OR (OLD.drop_point_id IS NOT NULL AND NEW.drop_point_id IS DISTINCT FROM OLD.drop_point_id) THEN
    RAISE EXCEPTION 'paket_tetap: riwayat tahap tidak bisa ditimpa' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "paket_status_maju" BEFORE UPDATE ON "paket"
  FOR EACH ROW EXECUTE FUNCTION cek_paket_status_maju();
--> statement-breakpoint
CREATE TABLE "daftar_antar" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "slot_kirim_id" uuid NOT NULL REFERENCES "slot_kirim"("id") ON DELETE RESTRICT,
  "versi" integer NOT NULL,
  -- SISTEM = job J-08; ADMIN = penugasan ulang oleh admin (belum dibangun, PK-06).
  "sumber" text NOT NULL,
  "admin_id" uuid REFERENCES "admin"("id") ON DELETE RESTRICT,
  -- Ringkasan tanpa PII: total berat, jumlah stop, jumlah paket drop point, unit armada usulan.
  "ringkasan" jsonb NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "daftar_antar_versi" CHECK (versi > 0),
  CONSTRAINT "daftar_antar_sumber" CHECK (
    (sumber = 'SISTEM' AND admin_id IS NULL) OR (sumber = 'ADMIN' AND admin_id IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX "daftar_antar_slot_versi_uk" ON "daftar_antar" ("slot_kirim_id", "versi");
--> statement-breakpoint
CREATE TRIGGER "daftar_antar_append_only" BEFORE UPDATE OR DELETE ON "daftar_antar"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TABLE "daftar_antar_stop" (
  "daftar_antar_id" uuid NOT NULL REFERENCES "daftar_antar"("id") ON DELETE RESTRICT,
  "paket_id" uuid NOT NULL REFERENCES "paket"("id") ON DELETE RESTRICT,
  -- NULL = paket belum mendapat armada (ARMADA_KOSONG / ARMADA_TIDAK_CUKUP); admin menugaskan manual.
  "unit_ke" smallint,
  "armada_kode" text REFERENCES "armada"("kode") ON DELETE RESTRICT,
  "urutan" integer NOT NULL,
  "alasan_tanpa_armada" text,
  CONSTRAINT "daftar_antar_stop_pk" PRIMARY KEY ("daftar_antar_id", "paket_id"),
  CONSTRAINT "daftar_antar_stop_urutan" CHECK (urutan > 0 AND (unit_ke IS NULL OR unit_ke > 0)),
  CONSTRAINT "daftar_antar_stop_armada" CHECK (
    (unit_ke IS NOT NULL AND armada_kode IS NOT NULL AND alasan_tanpa_armada IS NULL)
    OR (unit_ke IS NULL AND armada_kode IS NULL
        AND alasan_tanpa_armada IN ('ARMADA_KOSONG', 'ARMADA_TIDAK_CUKUP'))
  )
);
--> statement-breakpoint
CREATE INDEX "daftar_antar_stop_paket_idx" ON "daftar_antar_stop" ("paket_id");
--> statement-breakpoint
CREATE TRIGGER "daftar_antar_stop_append_only" BEFORE UPDATE OR DELETE ON "daftar_antar_stop"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('pengiriman.lihat', 'Lihat & unduh daftar picking dan daftar antar per slot (tanpa kontak/alamat)'),
  ('pengiriman.ubah_status', 'Ubah status kirim paket (alasan wajib, tercatat; tidak diambil + TOTP)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
    CROSS JOIN (VALUES ('pengiriman.lihat'), ('pengiriman.ubah_status')) AS i(kode)
   WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
