-- T-051 pesanan individu "Beli sendiri" (F-27) + skema K-57 + penyelesaian COD (docs/flow/pembayaran.md §3.5,
-- §7, §10.2, §10.3, §12.4; keputusan F-27, K-31, K-55, K-57, K-59, K-60, P-18). EXPAND-ONLY: hanya menambah
-- kolom/tabel/trigger/indeks/izin dan MELONGGARKAN NOT NULL; tidak ada kolom/tabel yang dihapus, tidak ada
-- data lama yang diubah (semua invoice lama = GRUP + XENDIT lewat DEFAULT).
--   1. `invoice.jenis_pesanan` (GRUP | INDIVIDU) + `invoice.metode_bayar` (XENDIT | COD). `grup_id` boleh NULL
--      hanya untuk INDIVIDU; COD hanya INDIVIDU (K-31); gabungan hanya GRUP. COD tidak punya TTL: `ttl_menit`
--      & `kedaluwarsa_pada` NULL tepat bila COD (job TTL tidak pernah menyentuh COD, §7). Jenis, metode, dan grup
--      tidak bisa diubah setelah terbit (trigger). Indeks sapuan TTL baru tanpa COD (M-01); indeks
--      lama `invoice_kedaluwarsa_idx` dibiarkan (dihapus di migrasi kontrak berikutnya).
--   2. `baris_invoice.peserta_id` boleh NULL tepat untuk invoice INDIVIDU (tidak ada peserta grup).
--   3. `pembayaran` tidak pernah dibuat untuk invoice COD (COD dibayar tunai, §10.2.5).
--   4. `pesanan_individu`: satu baris per invoice INDIVIDU (tujuan, slot, gudang, kunci idempotensi klien,
--      hitungan gagal antar). COD hanya antar rumah (K-59). Identitas & tujuan tetap.
--   5. `kejadian_antar_cod` (append-only): gagal antar / ditolak saat diantar, dengan alasan & admin. Sumber
--      KPI "penolakan" (job T-042).
--   6. `konfirmasi_tunai_cod`: konfirmasi tunai (§10.3) dengan nomor bukti. K-60: four-eyes di atas ambang
--      `cod.ambang_four_eyes_rp`; ambang KOSONG (tidak diisi agen) = gagal tertutup → SETIAP konfirmasi butuh
--      admin kedua yang berbeda (CHECK DB). Satu konfirmasi hidup per invoice.
--      Ambang dibaca trigger INSERT di transaksi yang sama; invoice COD hanya LUNAS lewat konfirmasi DISETUJUI
--      (trigger `invoice_cod_lunas`). Semua fungsi baru: `SET search_path = pg_catalog, public, pg_temp`
--      (CWE-426).
--   7. Izin per tindakan: `cod.tunai_catat`, `cod.tunai_setujui`, `cod.antar_catat` (owner & admin).
--   8. `outbox.jenis` + 'COD_DITERBITKAN' (event `CodDiterbitkan`, kunci `cod-terbit:{invoice_id}`, §10.2.5):
--      handoff ke domain pesanan individu/picking (konsumen belum dibangun; baris menunggu).
-- Kunci konfigurasi baru yang TIDAK diisi (angka bisnis): `cod.ambang_four_eyes_rp` (K-60),
-- `cod.maks_jadwal_ulang` (§10.3; kosong = gagal antar tidak pernah membatalkan otomatis).
-- `when` 0022 = 1797200000000 (> 0021). Tanpa snapshot meta (sama dengan 0012–0021).

-- 1. invoice ------------------------------------------------------------------------------------------
ALTER TABLE "invoice" ADD COLUMN "jenis_pesanan" text DEFAULT 'GRUP' NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "metode_bayar" text DEFAULT 'XENDIT' NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice" ALTER COLUMN "grup_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice" ALTER COLUMN "ttl_menit" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice" ALTER COLUMN "kedaluwarsa_pada" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_jenis_pesanan" CHECK (jenis_pesanan IN ('GRUP', 'INDIVIDU'));
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_metode_bayar" CHECK (metode_bayar IN ('XENDIT', 'COD'));
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_grup_sesuai_jenis"
  CHECK ((jenis_pesanan = 'GRUP') = (grup_id IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_cod_hanya_individu"
  CHECK (metode_bayar <> 'COD' OR jenis_pesanan = 'INDIVIDU');
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_gabungan_hanya_grup"
  CHECK (NOT gabungan OR jenis_pesanan = 'GRUP');
--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_ttl_sesuai_metode"
  CHECK (CASE WHEN metode_bayar = 'COD' THEN ttl_menit IS NULL AND kedaluwarsa_pada IS NULL
              ELSE ttl_menit IS NOT NULL AND kedaluwarsa_pada IS NOT NULL END);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_invoice_jenis_tetap() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.jenis_pesanan IS DISTINCT FROM OLD.jenis_pesanan
     OR NEW.metode_bayar IS DISTINCT FROM OLD.metode_bayar
     OR NEW.grup_id IS DISTINCT FROM OLD.grup_id THEN
    RAISE EXCEPTION 'invoice_jenis_tetap: jenis/metode/grup invoice % tidak bisa diubah', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "invoice_jenis_tetap" BEFORE UPDATE ON "invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_invoice_jenis_tetap();
--> statement-breakpoint
CREATE INDEX "invoice_kedaluwarsa_non_cod_idx" ON "invoice" USING btree ("status", "kedaluwarsa_pada")
  WHERE status = 'DITERBITKAN' AND metode_bayar <> 'COD';
--> statement-breakpoint
CREATE INDEX "invoice_cod_terbuka_idx" ON "invoice" USING btree ("diterbitkan_pada")
  WHERE status = 'DITERBITKAN' AND metode_bayar = 'COD';
--> statement-breakpoint

-- 2. baris_invoice: peserta NULL tepat untuk invoice INDIVIDU -----------------------------------------
ALTER TABLE "baris_invoice" ALTER COLUMN "peserta_id" DROP NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_baris_invoice_jenis() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE j text;
BEGIN
  SELECT i.jenis_pesanan INTO j FROM public.invoice i WHERE i.id = NEW.invoice_id;
  IF (j = 'INDIVIDU') IS DISTINCT FROM (NEW.peserta_id IS NULL) THEN
    RAISE EXCEPTION 'baris_invoice_jenis: peserta wajib untuk invoice grup dan kosong untuk invoice individu'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "baris_invoice_jenis" BEFORE INSERT OR UPDATE OF invoice_id, peserta_id ON "baris_invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_baris_invoice_jenis();
--> statement-breakpoint

-- 3. pembayaran tidak pernah untuk invoice COD ------------------------------------------------------
CREATE OR REPLACE FUNCTION cek_pembayaran_bukan_cod() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.invoice i WHERE i.id = NEW.invoice_id AND i.metode_bayar = 'COD') THEN
    RAISE EXCEPTION 'pembayaran_bukan_cod: invoice COD dibayar tunai, bukan lewat gateway'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "pembayaran_bukan_cod" BEFORE INSERT ON "pembayaran"
  FOR EACH ROW EXECUTE FUNCTION cek_pembayaran_bukan_cod();
--> statement-breakpoint

-- 4. pesanan_individu ---------------------------------------------------------------------------------
CREATE TABLE "pesanan_individu" (
  "invoice_id" uuid PRIMARY KEY NOT NULL,
  "akun_id" uuid NOT NULL,
  "kunci_idempotensi" text NOT NULL,
  "zona_id" uuid NOT NULL,
  "gudang_id" uuid NOT NULL,
  "slot_kirim_id" uuid NOT NULL,
  "cara_kirim" text NOT NULL,
  "alamat_id" uuid,
  "drop_point_id" uuid,
  "alamat_snapshot" jsonb,
  "jumlah_gagal_antar" smallint DEFAULT 0 NOT NULL,
  "versi" bigint DEFAULT 1 NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "pesanan_individu_cara_kirim" CHECK (cara_kirim IN ('ANTAR_RUMAH', 'DROP_POINT')),
  CONSTRAINT "pesanan_individu_tujuan" CHECK (
    (cara_kirim = 'ANTAR_RUMAH' AND alamat_id IS NOT NULL AND drop_point_id IS NULL
       AND jsonb_typeof(alamat_snapshot) = 'object')
    OR (cara_kirim = 'DROP_POINT' AND drop_point_id IS NOT NULL AND alamat_id IS NULL
       AND alamat_snapshot IS NULL)),
  CONSTRAINT "pesanan_individu_kunci" CHECK (kunci_idempotensi ~ '^[A-Za-z0-9_:-]{8,100}$'),
  CONSTRAINT "pesanan_individu_gagal_nonneg" CHECK (jumlah_gagal_antar >= 0),
  CONSTRAINT "pesanan_individu_versi_positif" CHECK (versi >= 1)
);
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_invoice_id_invoice_id_fk"
  FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_akun_id_akun_id_fk"
  FOREIGN KEY ("akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_zona_id_zona_id_fk"
  FOREIGN KEY ("zona_id") REFERENCES "public"."zona"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_gudang_id_gudang_id_fk"
  FOREIGN KEY ("gudang_id") REFERENCES "public"."gudang"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_slot_kirim_id_slot_kirim_id_fk"
  FOREIGN KEY ("slot_kirim_id") REFERENCES "public"."slot_kirim"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_alamat_id_alamat_id_fk"
  FOREIGN KEY ("alamat_id") REFERENCES "public"."alamat"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_drop_point_id_drop_point_id_fk"
  FOREIGN KEY ("drop_point_id") REFERENCES "public"."drop_point"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "pesanan_individu_kunci_uk" ON "pesanan_individu" USING btree ("akun_id", "kunci_idempotensi");
--> statement-breakpoint
CREATE INDEX "pesanan_individu_slot_idx" ON "pesanan_individu" USING btree ("slot_kirim_id");
--> statement-breakpoint
CREATE INDEX "pesanan_individu_akun_idx" ON "pesanan_individu" USING btree ("akun_id", "dibuat_pada" DESC);
--> statement-breakpoint
-- Baris baru wajib menunjuk invoice INDIVIDU milik akun yang sama; COD hanya antar rumah (K-59).
-- Setelah dibuat: hanya hitungan gagal antar (naik 1), versi (naik 1), dan diubah_pada yang boleh berubah.
CREATE OR REPLACE FUNCTION cek_pesanan_individu() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE i record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pesanan_individu: DELETE tidak diizinkan' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT jenis_pesanan, metode_bayar, pembayar_akun_id INTO i FROM public.invoice WHERE id = NEW.invoice_id;
    IF i.jenis_pesanan IS DISTINCT FROM 'INDIVIDU' OR i.pembayar_akun_id IS DISTINCT FROM NEW.akun_id THEN
      RAISE EXCEPTION 'pesanan_individu: invoice bukan pesanan individu akun ini'
        USING ERRCODE = 'check_violation';
    END IF;
    IF i.metode_bayar = 'COD' AND NEW.cara_kirim <> 'ANTAR_RUMAH' THEN
      RAISE EXCEPTION 'pesanan_individu: COD hanya antar rumah (K-59)' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.jumlah_gagal_antar <> 0 OR NEW.versi <> 1 THEN
      RAISE EXCEPTION 'pesanan_individu: baris baru wajib netral' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.akun_id IS DISTINCT FROM OLD.akun_id
     OR NEW.kunci_idempotensi IS DISTINCT FROM OLD.kunci_idempotensi
     OR NEW.zona_id IS DISTINCT FROM OLD.zona_id OR NEW.gudang_id IS DISTINCT FROM OLD.gudang_id
     OR NEW.slot_kirim_id IS DISTINCT FROM OLD.slot_kirim_id OR NEW.cara_kirim IS DISTINCT FROM OLD.cara_kirim
     OR NEW.alamat_id IS DISTINCT FROM OLD.alamat_id OR NEW.drop_point_id IS DISTINCT FROM OLD.drop_point_id
     OR NEW.alamat_snapshot IS DISTINCT FROM OLD.alamat_snapshot
     OR NEW.dibuat_pada IS DISTINCT FROM OLD.dibuat_pada THEN
    RAISE EXCEPTION 'pesanan_individu: identitas & tujuan pesanan tidak bisa diubah (F-25)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.jumlah_gagal_antar NOT IN (OLD.jumlah_gagal_antar, OLD.jumlah_gagal_antar + 1)
     OR NEW.versi <> OLD.versi + 1 THEN
    RAISE EXCEPTION 'pesanan_individu: hitungan gagal antar hanya +1 dan versi wajib +1'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "pesanan_individu_jaga" BEFORE INSERT OR UPDATE OR DELETE ON "pesanan_individu"
  FOR EACH ROW EXECUTE FUNCTION cek_pesanan_individu();
--> statement-breakpoint

-- 5. kejadian_antar_cod (append-only) -----------------------------------------------------------------
CREATE TABLE "kejadian_antar_cod" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "invoice_id" uuid NOT NULL,
  "jenis" text NOT NULL,
  "alasan" text NOT NULL,
  "admin_id" uuid NOT NULL,
  "percobaan_ke" smallint NOT NULL,
  "membatalkan" boolean NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "kejadian_antar_cod_jenis" CHECK (jenis IN ('GAGAL_ANTAR', 'DITOLAK')),
  CONSTRAINT "kejadian_antar_cod_alasan" CHECK (char_length(btrim(alasan)) BETWEEN 3 AND 500),
  CONSTRAINT "kejadian_antar_cod_percobaan" CHECK (percobaan_ke >= 1),
  -- Penolakan selalu menutup pesanan (§10.3).
  CONSTRAINT "kejadian_antar_cod_tolak_batal" CHECK (jenis <> 'DITOLAK' OR membatalkan)
);
--> statement-breakpoint
ALTER TABLE "kejadian_antar_cod" ADD CONSTRAINT "kejadian_antar_cod_invoice_id_invoice_id_fk"
  FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "kejadian_antar_cod" ADD CONSTRAINT "kejadian_antar_cod_admin_id_admin_id_fk"
  FOREIGN KEY ("admin_id") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "kejadian_antar_cod_percobaan_uk" ON "kejadian_antar_cod" USING btree ("invoice_id", "percobaan_ke");
--> statement-breakpoint
CREATE INDEX "kejadian_antar_cod_waktu_idx" ON "kejadian_antar_cod" USING btree ("jenis", "dibuat_pada");
--> statement-breakpoint
CREATE TRIGGER "kejadian_antar_cod_append_only" BEFORE UPDATE OR DELETE ON "kejadian_antar_cod"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint

-- 6. konfirmasi_tunai_cod (K-60) -----------------------------------------------------------------------
CREATE TABLE "konfirmasi_tunai_cod" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "invoice_id" uuid NOT NULL,
  "jumlah_rp" bigint NOT NULL,
  "nomor_bukti" text NOT NULL,
  "perlu_persetujuan" boolean NOT NULL,
  "status" text NOT NULL,
  "dicatat_oleh" uuid NOT NULL,
  "dicatat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "alasan_catat" text NOT NULL,
  "diputus_oleh" uuid,
  "diputus_pada" timestamp with time zone,
  "alasan_putus" text,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "konfirmasi_tunai_status" CHECK (status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI', 'DITOLAK')),
  CONSTRAINT "konfirmasi_tunai_jumlah_positif" CHECK (jumlah_rp > 0),
  CONSTRAINT "konfirmasi_tunai_bukti" CHECK (nomor_bukti ~ '^[A-Za-z0-9/._-]{3,64}$'),
  CONSTRAINT "konfirmasi_tunai_alasan" CHECK (char_length(btrim(alasan_catat)) BETWEEN 3 AND 500),
  -- K-60 four-eyes: pemutus wajib admin LAIN; tanpa persetujuan hanya bila di bawah ambang (dicek repo).
  CONSTRAINT "konfirmasi_tunai_four_eyes" CHECK (diputus_oleh IS NULL OR diputus_oleh <> dicatat_oleh),
  CONSTRAINT "konfirmasi_tunai_diputus" CHECK (
    (status = 'MENUNGGU_PERSETUJUAN' AND diputus_oleh IS NULL AND diputus_pada IS NULL AND perlu_persetujuan)
    OR (status = 'DISETUJUI' AND diputus_pada IS NOT NULL
        AND (NOT perlu_persetujuan OR diputus_oleh IS NOT NULL))
    OR (status = 'DITOLAK' AND diputus_oleh IS NOT NULL AND diputus_pada IS NOT NULL
        AND char_length(btrim(COALESCE(alasan_putus, ''))) BETWEEN 3 AND 500))
);
--> statement-breakpoint
ALTER TABLE "konfirmasi_tunai_cod" ADD CONSTRAINT "konfirmasi_tunai_cod_invoice_id_invoice_id_fk"
  FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "konfirmasi_tunai_cod" ADD CONSTRAINT "konfirmasi_tunai_cod_dicatat_oleh_admin_id_fk"
  FOREIGN KEY ("dicatat_oleh") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "konfirmasi_tunai_cod" ADD CONSTRAINT "konfirmasi_tunai_cod_diputus_oleh_admin_id_fk"
  FOREIGN KEY ("diputus_oleh") REFERENCES "public"."admin"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "konfirmasi_tunai_satu_hidup_uk" ON "konfirmasi_tunai_cod" USING btree ("invoice_id")
  WHERE status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI');
--> statement-breakpoint
CREATE INDEX "konfirmasi_tunai_menunggu_idx" ON "konfirmasi_tunai_cod" USING btree ("dicatat_pada")
  WHERE status = 'MENUNGGU_PERSETUJUAN';
--> statement-breakpoint
-- Hanya invoice COD; status hanya maju dari MENUNGGU_PERSETUJUAN; isi catatan tetap.
CREATE OR REPLACE FUNCTION cek_konfirmasi_tunai_cod() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  inv record;
  ambang_mentah jsonb;
  ambang bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'konfirmasi_tunai_cod: DELETE tidak diizinkan' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT i.metode_bayar, i.status, i.sisa_bayar_rp INTO inv
      FROM public.invoice i WHERE i.id = NEW.invoice_id;
    IF inv.metode_bayar IS DISTINCT FROM 'COD' THEN
      RAISE EXCEPTION 'konfirmasi_tunai_cod: hanya untuk invoice COD' USING ERRCODE = 'check_violation';
    END IF;
    IF inv.status <> 'DITERBITKAN' OR NEW.jumlah_rp <> inv.sisa_bayar_rp THEN
      RAISE EXCEPTION 'konfirmasi_tunai_cod: invoice harus DITERBITKAN dan jumlah = sisa bayar'
        USING ERRCODE = 'check_violation';
    END IF;
    -- K-60 four-eyes di DB: ambang dibaca di transaksi ini. Kosong / rusak / negatif = gagal tertutup
    -- (SEMUA konfirmasi menunggu admin kedua). Di atas ambang → wajib MENUNGGU_PERSETUJUAN.
    SELECT k.nilai INTO ambang_mentah FROM public.konfigurasi k WHERE k.kunci = 'cod.ambang_four_eyes_rp';
    IF jsonb_typeof(ambang_mentah) = 'number' AND (ambang_mentah #>> '{}') ~ '^[0-9]{1,15}$' THEN
      ambang := (ambang_mentah #>> '{}')::bigint;
    END IF;
    IF NEW.status = 'DITOLAK' THEN
      RAISE EXCEPTION 'konfirmasi_tunai_cod: konfirmasi baru tidak boleh DITOLAK' USING ERRCODE = 'check_violation';
    END IF;
    IF (ambang IS NULL OR NEW.jumlah_rp > ambang)
       AND NOT (NEW.perlu_persetujuan AND NEW.status = 'MENUNGGU_PERSETUJUAN') THEN
      RAISE EXCEPTION 'konfirmasi_tunai_four_eyes: konfirmasi tunai ini wajib disetujui admin kedua (K-60)'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'MENUNGGU_PERSETUJUAN'
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.jumlah_rp IS DISTINCT FROM OLD.jumlah_rp
     OR NEW.nomor_bukti IS DISTINCT FROM OLD.nomor_bukti
     OR NEW.perlu_persetujuan IS DISTINCT FROM OLD.perlu_persetujuan
     OR NEW.dicatat_oleh IS DISTINCT FROM OLD.dicatat_oleh OR NEW.dicatat_pada IS DISTINCT FROM OLD.dicatat_pada
     OR NEW.alasan_catat IS DISTINCT FROM OLD.alasan_catat THEN
    RAISE EXCEPTION 'konfirmasi_tunai_cod: hanya konfirmasi yang menunggu yang bisa diputus, isinya tetap'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "konfirmasi_tunai_cod_jaga" BEFORE INSERT OR UPDATE OR DELETE ON "konfirmasi_tunai_cod"
  FOR EACH ROW EXECUTE FUNCTION cek_konfirmasi_tunai_cod();
--> statement-breakpoint

-- 6b. Invoice COD hanya LUNAS lewat konfirmasi tunai DISETUJUI dengan jumlah = sisa bayar (K-60, §10.3).
--     COD yang lunas penuh dengan saldo ditolak saat terbit (repo), jadi tidak ada pengecualian.
CREATE OR REPLACE FUNCTION cek_invoice_cod_lunas() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.metode_bayar = 'COD' AND OLD.status = 'DITERBITKAN' AND NEW.status = 'LUNAS'
     AND NOT EXISTS (SELECT 1 FROM public.konfirmasi_tunai_cod k
                      WHERE k.invoice_id = NEW.id AND k.status = 'DISETUJUI'
                        AND k.jumlah_rp = NEW.sisa_bayar_rp) THEN
    RAISE EXCEPTION 'invoice_cod_lunas: invoice COD % hanya LUNAS lewat konfirmasi tunai yang disetujui', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "invoice_cod_lunas" BEFORE UPDATE OF status ON "invoice"
  FOR EACH ROW EXECUTE FUNCTION cek_invoice_cod_lunas();
--> statement-breakpoint

-- 7. Izin per tindakan ----------------------------------------------------------------------------------
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('cod.tunai_catat', 'Catat tunai COD diterima (nomor bukti, alasan, TOTP, tercatat)'),
  ('cod.tunai_setujui', 'Setujui/tolak konfirmasi tunai COD admin lain (four-eyes K-60, TOTP)'),
  ('cod.antar_catat', 'Catat gagal antar / penolakan pesanan COD (alasan, TOTP, tercatat)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
   CROSS JOIN (VALUES ('cod.tunai_catat'), ('cod.tunai_setujui'), ('cod.antar_catat')) AS i(kode)
   WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 8. outbox: event CodDiterbitkan -------------------------------------------------------------------------
ALTER TABLE "outbox" DROP CONSTRAINT "outbox_jenis";
--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_jenis"
  CHECK (jenis IN ('WA', 'PICKING', 'BATAL_PEMBAYARAN_XENDIT', 'CEK_PEMBAYARAN', 'COD_DITERBITKAN')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "outbox" VALIDATE CONSTRAINT "outbox_jenis";
