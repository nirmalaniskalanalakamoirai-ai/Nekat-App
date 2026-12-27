-- T-063 pengiriman pesanan individu: jadwal ulang, barang kembali, slot batal, selisih tunai COD
-- (keputusan.md §17, DIPUTUSKAN 24 Des 2026 SEMENTARA: IND-04, IND-05/PK-04, IND-08, AC-02; CD-09 tetap kosong).
-- EXPAND-ONLY: kolom/tabel/izin baru, CHECK dilonggarkan untuk status baru, fungsi trigger diganti (badan lama +
-- cabang baru). Tidak ada kolom/tabel yang dihapus dan tidak ada data lama yang diubah. Tanpa angka bisnis.
--   1. `pesanan_individu`: `jumlah_jadwal_ulang` (≤ jumlah gagal antar), `dibatalkan_pada` + `alasan_batal`
--      (IND-08: pesanan Xendit LUNAS yang slotnya batal tetap LUNAS (K-45) tetapi tidak boleh diproses lagi).
--      Slot pesanan boleh berubah HANYA lewat baris `jadwal_ulang_antar` yang cocok (lapis kedua kode).
--   2. `jadwal_ulang_antar` (IND-04, append-only): paket COD antar rumah yang gagal antar dijadwalkan ulang ke slot
--      lain; paket DIKIRIM → DIKEMAS dengan slot baru (satu-satunya jalan mundur status paket). CD-09:
--      `cod.maks_jadwal_ulang` tetap kosong → tidak ada jadwal ulang otomatis; admin yang memutuskan.
--   3. `paket.status` + 'KEMBALI', `paket.kembali_pada`, `paket.jadwal_ulang_ke`; `retur_paket` (IND-05/PK-04,
--      append-only): barang pesanan individu yang DIBATALKAN kembali ke gudang. `reservasi_stok.status` +
--      'DIKEMBALIKAN' (hanya dari TERPAKAI, hanya bila ada retur paket invoice itu). Stok TIDAK diubah otomatis di
--      mode mana pun (mode lokal belum mengurangi `stok_lokasi.tersedia` saat picking; menambah saat retur akan
--      menggandakan stok): tinjauan RETUR_STOK (`data.sumberStok`) → admin menghitung ulang lewat panel stok
--      (lokal) atau sistem Gudang. `stok_dikembalikan` selalu false sampai task pengurangan stok saat picking.
--   4. `selisih_tunai_cod` (AC-02): tunai diterima < sisa bayar → catatan piutang/kerugian yang wajib disetujui
--      OWNER lain (four-eyes); invoice COD baru LUNAS setelah DISETUJUI. Tidak ada tagihan tambahan ke pembeli
--      (P-19) dan tidak mengubah harga (bukan harga, jadi tidak menyentuh pagar modal).
--   5. Izin: `cod.jadwal_ulang`, `pengiriman.retur`, `cod.selisih_catat` (owner & admin), `cod.selisih_setujui`
--      (owner saja).
-- Semua fungsi baru/diganti: `SET search_path = pg_catalog, public, pg_temp` (CWE-426); tabel baru dengan
-- penjaga DELETE juga menolak TRUNCATE (T-056).
-- NOMOR: berkas ini 0027 di branch T-063 agar jurnal tetap berurutan; PR #89/#90/#91 memakai 0027–0029, jadi saat
-- merge berkas ini DIGANTI NAMA menjadi 0030 (idx 30). `when` 1798100000000 sudah lebih besar dari PR-PR itu.

-- 1. pesanan_individu ---------------------------------------------------------------------------------------
ALTER TABLE "pesanan_individu" ADD COLUMN "jumlah_jadwal_ulang" smallint DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD COLUMN "dibatalkan_pada" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD COLUMN "alasan_batal" text;
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_jadwal_ulang" CHECK (
  jumlah_jadwal_ulang >= 0 AND jumlah_jadwal_ulang <= jumlah_gagal_antar);
--> statement-breakpoint
ALTER TABLE "pesanan_individu" ADD CONSTRAINT "pesanan_individu_batal" CHECK (
  (dibatalkan_pada IS NULL AND alasan_batal IS NULL)
  OR (dibatalkan_pada IS NOT NULL AND alasan_batal IN ('SLOT_BATAL')));
--> statement-breakpoint

-- 2. jadwal_ulang_antar ---------------------------------------------------------------------------------------
CREATE TABLE "jadwal_ulang_antar" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "invoice_id" uuid NOT NULL REFERENCES "invoice"("id") ON DELETE RESTRICT,
  "paket_id" uuid NOT NULL REFERENCES "paket"("id") ON DELETE RESTRICT,
  "ke" smallint NOT NULL,
  "slot_asal_id" uuid NOT NULL REFERENCES "slot_kirim"("id") ON DELETE RESTRICT,
  "slot_tujuan_id" uuid NOT NULL REFERENCES "slot_kirim"("id") ON DELETE RESTRICT,
  -- Waktu berangkat paket sebelum dijadwalkan ulang (NULL bila belum berangkat); KPI K-52 tetap melihatnya.
  "dikirim_pada_lama" timestamp with time zone,
  "admin_id" uuid NOT NULL REFERENCES "admin"("id") ON DELETE RESTRICT,
  "alasan" text NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "jadwal_ulang_antar_ke" CHECK (ke >= 1),
  CONSTRAINT "jadwal_ulang_antar_slot_beda" CHECK (slot_asal_id <> slot_tujuan_id),
  CONSTRAINT "jadwal_ulang_antar_alasan" CHECK (char_length(btrim(alasan)) BETWEEN 3 AND 500)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "jadwal_ulang_antar_ke_uk" ON "jadwal_ulang_antar" USING btree ("invoice_id", "ke");
--> statement-breakpoint
CREATE INDEX "jadwal_ulang_antar_paket_idx" ON "jadwal_ulang_antar" USING btree ("paket_id");
--> statement-breakpoint
CREATE TRIGGER "jadwal_ulang_antar_append_only" BEFORE UPDATE OR DELETE ON "jadwal_ulang_antar"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "jadwal_ulang_antar_tolak_truncate" BEFORE TRUNCATE ON "jadwal_ulang_antar"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint
-- Baris baru hanya untuk pesanan COD DITERBITKAN yang punya gagal antar yang belum dijadwalkan ulang, paket
-- antar rumah yang masih DIKEMAS/DIKIRIM di slot asal, dan slot tujuan zona sama yang belum batal & mulai sesudah
-- slot asal. Kode (repo) memeriksa hal yang sama di dalam kunci; ini lapis kedua.
CREATE OR REPLACE FUNCTION cek_jadwal_ulang_antar() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  p record;
  sa record;
  st record;
BEGIN
  SELECT pi.slot_kirim_id, pi.zona_id, pi.jumlah_gagal_antar, pi.jumlah_jadwal_ulang, pi.dibatalkan_pada,
         i.jenis_pesanan, i.metode_bayar, i.status,
         pk.id AS paket_id, pk.status AS paket_status, pk.cara_kirim, pk.antar_gagal,
         pk.slot_kirim_id AS paket_slot, pk.dikirim_pada
    INTO p
    FROM public.pesanan_individu pi
    JOIN public.invoice i ON i.id = pi.invoice_id
    LEFT JOIN public.paket pk ON pk.invoice_id = pi.invoice_id
   WHERE pi.invoice_id = NEW.invoice_id;
  IF NOT FOUND OR p.jenis_pesanan IS DISTINCT FROM 'INDIVIDU' OR p.metode_bayar IS DISTINCT FROM 'COD'
     OR p.status IS DISTINCT FROM 'DITERBITKAN' OR p.dibatalkan_pada IS NOT NULL THEN
    RAISE EXCEPTION 'jadwal_ulang_antar: hanya pesanan COD yang masih menunggu tunai'
      USING ERRCODE = 'check_violation';
  END IF;
  IF p.paket_id IS DISTINCT FROM NEW.paket_id OR p.cara_kirim IS DISTINCT FROM 'ANTAR_RUMAH' OR p.antar_gagal
     OR p.paket_status NOT IN ('DIKEMAS', 'DIKIRIM') OR p.paket_slot IS DISTINCT FROM NEW.slot_asal_id
     OR p.slot_kirim_id IS DISTINCT FROM NEW.slot_asal_id
     OR p.dikirim_pada IS DISTINCT FROM NEW.dikirim_pada_lama THEN
    RAISE EXCEPTION 'jadwal_ulang_antar: paket/slot asal tidak cocok dengan pesanan'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.ke <> p.jumlah_jadwal_ulang + 1 OR NEW.ke > p.jumlah_gagal_antar THEN
    RAISE EXCEPTION 'jadwal_ulang_antar: jadwal ulang hanya setelah gagal antar yang belum dijadwalkan ulang'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.zona_id, (s.tanggal + s.mulai) AS mulai INTO sa FROM public.slot_kirim s WHERE s.id = NEW.slot_asal_id;
  SELECT s.zona_id, s.status, (s.tanggal + s.mulai) AS mulai INTO st
    FROM public.slot_kirim s WHERE s.id = NEW.slot_tujuan_id;
  IF st.zona_id IS DISTINCT FROM p.zona_id OR st.status NOT IN ('DIBUKA', 'DITUTUP') OR NOT (st.mulai > sa.mulai) THEN
    RAISE EXCEPTION 'jadwal_ulang_antar: slot tujuan wajib zona sama, belum batal, dan sesudah slot asal'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "jadwal_ulang_antar_jaga" BEFORE INSERT ON "jadwal_ulang_antar"
  FOR EACH ROW EXECUTE FUNCTION cek_jadwal_ulang_antar();
--> statement-breakpoint

-- pesanan_individu: badan 0022 + jadwal ulang (slot berubah hanya dengan baris jadwal_ulang_antar yang cocok)
-- + penanda batal sekali isi.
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
    IF NEW.jumlah_gagal_antar <> 0 OR NEW.versi <> 1 OR NEW.jumlah_jadwal_ulang <> 0
       OR NEW.dibatalkan_pada IS NOT NULL THEN
      RAISE EXCEPTION 'pesanan_individu: baris baru wajib netral' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.akun_id IS DISTINCT FROM OLD.akun_id
     OR NEW.kunci_idempotensi IS DISTINCT FROM OLD.kunci_idempotensi
     OR NEW.zona_id IS DISTINCT FROM OLD.zona_id OR NEW.gudang_id IS DISTINCT FROM OLD.gudang_id
     OR NEW.cara_kirim IS DISTINCT FROM OLD.cara_kirim
     OR NEW.alamat_id IS DISTINCT FROM OLD.alamat_id OR NEW.drop_point_id IS DISTINCT FROM OLD.drop_point_id
     OR NEW.alamat_snapshot IS DISTINCT FROM OLD.alamat_snapshot
     OR NEW.dibuat_pada IS DISTINCT FROM OLD.dibuat_pada THEN
    RAISE EXCEPTION 'pesanan_individu: identitas & tujuan pesanan tidak bisa diubah (F-25)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.slot_kirim_id IS DISTINCT FROM OLD.slot_kirim_id
     OR NEW.jumlah_jadwal_ulang IS DISTINCT FROM OLD.jumlah_jadwal_ulang THEN
    -- IND-04: slot hanya pindah lewat jadwal ulang yang tercatat (ke = hitungan baru, asal/tujuan cocok).
    IF NEW.jumlah_jadwal_ulang <> OLD.jumlah_jadwal_ulang + 1 OR NOT EXISTS (
         SELECT 1 FROM public.jadwal_ulang_antar j
          WHERE j.invoice_id = OLD.invoice_id AND j.ke = NEW.jumlah_jadwal_ulang
            AND j.slot_asal_id = OLD.slot_kirim_id AND j.slot_tujuan_id = NEW.slot_kirim_id) THEN
      RAISE EXCEPTION 'pesanan_individu: slot hanya berubah lewat jadwal ulang yang tercatat (IND-04)'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.dibatalkan_pada IS NOT NULL AND (NEW.dibatalkan_pada IS DISTINCT FROM OLD.dibatalkan_pada
                                          OR NEW.alasan_batal IS DISTINCT FROM OLD.alasan_batal) THEN
    RAISE EXCEPTION 'pesanan_individu: penanda batal tidak bisa diubah' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.jumlah_gagal_antar NOT IN (OLD.jumlah_gagal_antar, OLD.jumlah_gagal_antar + 1)
     OR NEW.versi <> OLD.versi + 1 THEN
    RAISE EXCEPTION 'pesanan_individu: hitungan gagal antar hanya +1 dan versi wajib +1'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- 3. paket KEMBALI + jadwal ulang, retur_paket, reservasi DIKEMBALIKAN ---------------------------------------
ALTER TABLE "paket" ADD COLUMN "kembali_pada" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "paket" ADD COLUMN "jadwal_ulang_ke" smallint DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "paket" ADD CONSTRAINT "paket_jadwal_ulang_ke" CHECK (
  jadwal_ulang_ke >= 0 AND (jadwal_ulang_ke = 0 OR invoice_id IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "paket" DROP CONSTRAINT "paket_status";
--> statement-breakpoint
ALTER TABLE "paket" ADD CONSTRAINT "paket_status" CHECK (
  status IN ('DIKEMAS', 'DIKIRIM', 'SIAP_DIAMBIL', 'DITERIMA', 'TIDAK_DIAMBIL', 'KEMBALI')
  AND (status <> 'KEMBALI' OR invoice_id IS NOT NULL)) NOT VALID;
--> statement-breakpoint
ALTER TABLE "paket" VALIDATE CONSTRAINT "paket_status";
--> statement-breakpoint
ALTER TABLE "paket" DROP CONSTRAINT "paket_waktu_lengkap";
--> statement-breakpoint
ALTER TABLE "paket" ADD CONSTRAINT "paket_waktu_lengkap" CHECK (
  (status <> 'DIKIRIM' OR dikirim_pada IS NOT NULL)
  AND (status <> 'SIAP_DIAMBIL' OR siap_diambil_pada IS NOT NULL)
  AND (status <> 'DITERIMA' OR diterima_pada IS NOT NULL)
  AND (status <> 'TIDAK_DIAMBIL' OR (siap_diambil_pada IS NOT NULL AND tidak_diambil_pada IS NOT NULL))
  AND ((status = 'KEMBALI') = (kembali_pada IS NOT NULL))
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "paket" VALIDATE CONSTRAINT "paket_waktu_lengkap";
--> statement-breakpoint

CREATE TABLE "retur_paket" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "paket_id" uuid NOT NULL REFERENCES "paket"("id") ON DELETE RESTRICT,
  "invoice_id" uuid NOT NULL REFERENCES "invoice"("id") ON DELETE RESTRICT,
  -- Sumber stok saat retur (LOKAL / GUDANG). Keduanya: stok NEKAT TIDAK diubah, tinjauan RETUR_STOK (gagal
  -- tertutup; InventorySource belum punya kontrak retur, mode lokal belum mengurangi stok saat picking).
  "sumber_stok" text NOT NULL,
  "stok_dikembalikan" boolean NOT NULL,
  "admin_id" uuid NOT NULL REFERENCES "admin"("id") ON DELETE RESTRICT,
  "alasan" text NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "retur_paket_sumber" CHECK (sumber_stok IN ('LOKAL', 'GUDANG')),
  -- Dilonggarkan oleh task yang mengurangi stok lokal saat picking; sampai itu stok tidak pernah dikembalikan otomatis.
  CONSTRAINT "retur_paket_stok" CHECK (NOT stok_dikembalikan),
  CONSTRAINT "retur_paket_alasan" CHECK (char_length(btrim(alasan)) BETWEEN 3 AND 500)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "retur_paket_paket_uk" ON "retur_paket" USING btree ("paket_id");
--> statement-breakpoint
CREATE INDEX "retur_paket_invoice_idx" ON "retur_paket" USING btree ("invoice_id");
--> statement-breakpoint
CREATE TRIGGER "retur_paket_append_only" BEFORE UPDATE OR DELETE ON "retur_paket"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "retur_paket_tolak_truncate" BEFORE TRUNCATE ON "retur_paket"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint
-- Retur hanya untuk paket pesanan individu yang belum sampai (DIKEMAS/DIKIRIM) dan pesanannya sudah DIBATALKAN.
CREATE OR REPLACE FUNCTION cek_retur_paket() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE p record;
BEGIN
  SELECT pk.invoice_id, pk.status, i.status AS status_invoice, i.jenis_pesanan INTO p
    FROM public.paket pk JOIN public.invoice i ON i.id = pk.invoice_id
   WHERE pk.id = NEW.paket_id;
  IF NOT FOUND OR p.invoice_id IS DISTINCT FROM NEW.invoice_id OR p.jenis_pesanan IS DISTINCT FROM 'INDIVIDU'
     OR p.status NOT IN ('DIKEMAS', 'DIKIRIM') OR p.status_invoice IS DISTINCT FROM 'DIBATALKAN' THEN
    RAISE EXCEPTION 'retur_paket: hanya paket pesanan individu yang dibatalkan dan belum diterima'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "retur_paket_jaga" BEFORE INSERT ON "retur_paket"
  FOR EACH ROW EXECUTE FUNCTION cek_retur_paket();
--> statement-breakpoint

-- Status paket: badan 0023 + (a) jadwal ulang paket individu antar rumah DIKEMAS/DIKIRIM → DIKEMAS di slot baru
-- (baris jadwal_ulang_antar wajib ada; waktu berangkat dikosongkan, riwayatnya di jadwal_ulang_antar), (b)
-- DIKEMAS/DIKIRIM → KEMBALI (baris retur_paket wajib ada). KEMBALI = status akhir.
CREATE OR REPLACE FUNCTION cek_paket_status_maju() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.grup_id IS DISTINCT FROM OLD.grup_id OR NEW.peserta_id IS DISTINCT FROM OLD.peserta_id
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
     OR NEW.nomor IS DISTINCT FROM OLD.nomor
     OR NEW.cara_kirim IS DISTINCT FROM OLD.cara_kirim OR NEW.berat_gram IS DISTINCT FROM OLD.berat_gram
     OR NEW.jumlah_unit IS DISTINCT FROM OLD.jumlah_unit
     OR NEW.berat_tidak_lengkap IS DISTINCT FROM OLD.berat_tidak_lengkap THEN
    RAISE EXCEPTION 'paket_tetap: identitas/isi paket tidak bisa diubah' USING ERRCODE = 'check_violation';
  END IF;
  -- (a) jadwal ulang (IND-04).
  IF NEW.slot_kirim_id IS DISTINCT FROM OLD.slot_kirim_id OR NEW.jadwal_ulang_ke IS DISTINCT FROM OLD.jadwal_ulang_ke THEN
    IF OLD.invoice_id IS NULL OR OLD.cara_kirim <> 'ANTAR_RUMAH' OR OLD.antar_gagal OR NEW.antar_gagal
       OR OLD.status NOT IN ('DIKEMAS', 'DIKIRIM') OR NEW.status <> 'DIKEMAS'
       OR NEW.jadwal_ulang_ke <> OLD.jadwal_ulang_ke + 1
       OR NEW.dikirim_pada IS NOT NULL OR NEW.siap_diambil_pada IS NOT NULL OR NEW.diterima_pada IS NOT NULL
       OR NEW.tidak_diambil_pada IS NOT NULL OR NEW.kembali_pada IS NOT NULL OR NEW.drop_point_id IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM public.jadwal_ulang_antar j
                       WHERE j.paket_id = OLD.id AND j.ke = NEW.jadwal_ulang_ke
                         AND j.slot_asal_id = OLD.slot_kirim_id AND j.slot_tujuan_id = NEW.slot_kirim_id) THEN
      RAISE EXCEPTION 'paket_jadwal_ulang: slot paket hanya berubah lewat jadwal ulang yang tercatat (IND-04)'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.kembali_pada IS DISTINCT FROM OLD.kembali_pada AND NOT (NEW.status = 'KEMBALI' AND OLD.status <> 'KEMBALI') THEN
    RAISE EXCEPTION 'paket_tetap: waktu kembali hanya diisi saat status KEMBALI' USING ERRCODE = 'check_violation';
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
  -- (b) barang kembali (IND-05).
  IF NEW.status = 'KEMBALI' THEN
    IF OLD.invoice_id IS NULL OR OLD.status NOT IN ('DIKEMAS', 'DIKIRIM') OR NEW.kembali_pada IS NULL
       OR NEW.antar_gagal IS DISTINCT FROM OLD.antar_gagal OR NEW.drop_point_id IS DISTINCT FROM OLD.drop_point_id
       OR NEW.dikirim_pada IS DISTINCT FROM OLD.dikirim_pada
       OR NEW.siap_diambil_pada IS DISTINCT FROM OLD.siap_diambil_pada
       OR NEW.diterima_pada IS DISTINCT FROM OLD.diterima_pada
       OR NEW.tidak_diambil_pada IS DISTINCT FROM OLD.tidak_diambil_pada
       OR NOT EXISTS (SELECT 1 FROM public.retur_paket r WHERE r.paket_id = OLD.id) THEN
      RAISE EXCEPTION 'paket_kembali: % → KEMBALI hanya untuk paket individu dengan retur tercatat', OLD.status
        USING ERRCODE = 'check_violation';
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
-- Paket individu baru: badan 0023 + pesanan yang sudah ditandai batal (IND-08) tidak boleh dipaketkan.
CREATE OR REPLACE FUNCTION cek_paket_individu() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE pi record;
BEGIN
  IF NEW.invoice_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT p.slot_kirim_id, p.cara_kirim, p.drop_point_id, p.dibatalkan_pada, i.jenis_pesanan, i.metode_bayar,
         i.status INTO pi
    FROM public.pesanan_individu p JOIN public.invoice i ON i.id = p.invoice_id
   WHERE p.invoice_id = NEW.invoice_id;
  IF NOT FOUND OR pi.jenis_pesanan IS DISTINCT FROM 'INDIVIDU' THEN
    RAISE EXCEPTION 'paket_individu: invoice % bukan pesanan individu', NEW.invoice_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT ((pi.metode_bayar = 'COD' AND pi.status IN ('DITERBITKAN', 'LUNAS'))
          OR (pi.metode_bayar = 'XENDIT' AND pi.status = 'LUNAS'))
     OR pi.dibatalkan_pada IS NOT NULL THEN
    RAISE EXCEPTION 'paket_individu: pesanan % tidak siap diproses (status %)', NEW.invoice_id, pi.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.slot_kirim_id IS DISTINCT FROM pi.slot_kirim_id OR NEW.cara_kirim IS DISTINCT FROM pi.cara_kirim
     OR NEW.drop_point_id IS DISTINCT FROM pi.drop_point_id OR NEW.status <> 'DIKEMAS' OR NEW.antar_gagal
     OR NEW.jadwal_ulang_ke <> 0 OR NEW.kembali_pada IS NOT NULL THEN
    RAISE EXCEPTION 'paket_individu: slot/tujuan paket wajib sama dengan pesanan individu dan baru DIKEMAS'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

ALTER TABLE "reservasi_stok" DROP CONSTRAINT "reservasi_status";
--> statement-breakpoint
ALTER TABLE "reservasi_stok" ADD CONSTRAINT "reservasi_status"
  CHECK (status IN ('AKTIF', 'TERPAKAI', 'DILEPAS', 'DIKEMBALIKAN')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "reservasi_stok" VALIDATE CONSTRAINT "reservasi_status";
--> statement-breakpoint
-- Badan 0010 + DIKEMBALIKAN: hanya TERPAKAI → DIKEMBALIKAN, hanya bila paket invoice baris ini punya retur
-- (IND-05); DIKEMBALIKAN = status akhir.
CREATE OR REPLACE FUNCTION cek_reservasi_invoice_final() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  st_lama text;
  st_baru text;
  final text[] := ARRAY['LUNAS', 'KEDALUWARSA', 'DIBATALKAN', 'DIGANTI'];
BEGIN
  IF TG_OP <> 'INSERT' THEN
    st_lama := status_invoice_baris_terkunci(OLD.baris_invoice_id);
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.baris_invoice_id IS DISTINCT FROM OLD.baris_invoice_id) THEN
    st_baru := status_invoice_baris_terkunci(NEW.baris_invoice_id);
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF st_baru = ANY (final) THEN
      RAISE EXCEPTION 'reservasi_invoice_final: INSERT reservasi tidak diizinkan pada invoice %', st_baru
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'DIKEMBALIKAN' THEN
      RAISE EXCEPTION 'reservasi_dikembalikan: reservasi baru tidak boleh DIKEMBALIKAN'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF st_lama = ANY (final) THEN
      RAISE EXCEPTION 'reservasi_invoice_final: DELETE reservasi tidak diizinkan pada invoice %', st_lama
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (st_lama = ANY (final) OR st_baru = ANY (final)) AND (
       NEW.baris_invoice_id IS DISTINCT FROM OLD.baris_invoice_id
       OR NEW.sku_id IS DISTINCT FROM OLD.sku_id
       OR NEW.gudang_id IS DISTINCT FROM OLD.gudang_id
       OR NEW.qty_satuan_dasar IS DISTINCT FROM OLD.qty_satuan_dasar) THEN
    RAISE EXCEPTION 'reservasi_invoice_final: reservasi % tidak bisa diubah/dipindah pada invoice final', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND (OLD.status IN ('DILEPAS', 'DIKEMBALIKAN') OR NEW.status = 'AKTIF') THEN
    RAISE EXCEPTION 'reservasi_status_mundur: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'DIKEMBALIKAN' AND OLD.status <> 'DIKEMBALIKAN' AND (
       OLD.status <> 'TERPAKAI' OR NOT EXISTS (
         SELECT 1 FROM public.retur_paket r JOIN public.baris_invoice b ON b.invoice_id = r.invoice_id
          WHERE b.id = OLD.baris_invoice_id)) THEN
    RAISE EXCEPTION 'reservasi_dikembalikan: hanya reservasi TERPAKAI dari paket yang diretur (IND-05)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- Tinjauan RETUR_STOK: barang kembali ke gudang; admin menghitung ulang stok (panel stok lokal / sistem Gudang).
ALTER TABLE "antrean_tinjauan" DROP CONSTRAINT "tinjauan_jenis";
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" ADD CONSTRAINT "tinjauan_jenis" CHECK (jenis IN ('MODAL_PECAHAN', 'HARGA_PECAHAN',
  'INVOICE_FINAL_BELUM_LUNAS', 'KATEGORI', 'SKU_BELUM_DIPETAKAN', 'TIMPAAN_KEDALUWARSA', 'GRUP_DITAHAN',
  'DANA_DITAHAN', 'PEMBAYARAN_YATIM', 'NOMINAL_TIDAK_COCOK', 'PICKING_GAGAL', 'KONFLIK_IDEMPOTENSI',
  'KODE_AMBIL_TERKUNCI', 'RETUR_STOK')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "antrean_tinjauan" VALIDATE CONSTRAINT "tinjauan_jenis";
--> statement-breakpoint

-- 4. selisih_tunai_cod (AC-02) ----------------------------------------------------------------------------
CREATE TABLE "selisih_tunai_cod" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "invoice_id" uuid NOT NULL REFERENCES "invoice"("id") ON DELETE RESTRICT,
  -- Salinan sisa bayar saat dicatat (wajib = invoice.sisa_bayar_rp; trigger) dan tunai yang benar-benar diterima.
  "sisa_bayar_rp" bigint NOT NULL,
  "jumlah_diterima_rp" bigint NOT NULL,
  "selisih_rp" bigint GENERATED ALWAYS AS (sisa_bayar_rp - jumlah_diterima_rp) STORED,
  -- PIUTANG: ditagih internal (mis. ke petugas/kurir); KERUGIAN: ditanggung operasional. Bukan beban pembeli.
  "jenis" text NOT NULL,
  "nomor_bukti" text NOT NULL,
  "status" text DEFAULT 'MENUNGGU_PERSETUJUAN' NOT NULL,
  "dicatat_oleh" uuid NOT NULL REFERENCES "admin"("id") ON DELETE RESTRICT,
  "dicatat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "alasan_catat" text NOT NULL,
  "diputus_oleh" uuid REFERENCES "admin"("id") ON DELETE RESTRICT,
  "diputus_pada" timestamp with time zone,
  "alasan_putus" text,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "selisih_tunai_jumlah" CHECK (
    sisa_bayar_rp > 0 AND jumlah_diterima_rp >= 0 AND jumlah_diterima_rp < sisa_bayar_rp),
  CONSTRAINT "selisih_tunai_jenis" CHECK (jenis IN ('PIUTANG', 'KERUGIAN')),
  CONSTRAINT "selisih_tunai_bukti" CHECK (nomor_bukti ~ '^[A-Za-z0-9/._-]{3,64}$'),
  CONSTRAINT "selisih_tunai_status" CHECK (status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI', 'DITOLAK')),
  CONSTRAINT "selisih_tunai_alasan" CHECK (char_length(btrim(alasan_catat)) BETWEEN 3 AND 500),
  CONSTRAINT "selisih_tunai_four_eyes" CHECK (diputus_oleh IS NULL OR diputus_oleh <> dicatat_oleh),
  CONSTRAINT "selisih_tunai_diputus" CHECK (
    (status = 'MENUNGGU_PERSETUJUAN' AND diputus_oleh IS NULL AND diputus_pada IS NULL AND alasan_putus IS NULL)
    OR (status IN ('DISETUJUI', 'DITOLAK') AND diputus_oleh IS NOT NULL AND diputus_pada IS NOT NULL
        AND char_length(btrim(COALESCE(alasan_putus, ''))) BETWEEN 3 AND 500))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "selisih_tunai_satu_hidup_uk" ON "selisih_tunai_cod" USING btree ("invoice_id")
  WHERE status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI');
--> statement-breakpoint
CREATE INDEX "selisih_tunai_menunggu_idx" ON "selisih_tunai_cod" USING btree ("dicatat_pada")
  WHERE status = 'MENUNGGU_PERSETUJUAN';
--> statement-breakpoint
CREATE TRIGGER "selisih_tunai_cod_diubah_pada" BEFORE UPDATE ON "selisih_tunai_cod"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint
CREATE TRIGGER "selisih_tunai_cod_tolak_truncate" BEFORE TRUNCATE ON "selisih_tunai_cod"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint
-- INSERT: invoice COD DITERBITKAN, sisa = sisa bayar invoice, tanpa konfirmasi tunai yang hidup, status awal
-- MENUNGGU_PERSETUJUAN. UPDATE: hanya dari MENUNGGU_PERSETUJUAN, isi catatan tetap; pemutus wajib admin AKTIF
-- LAIN yang memegang izin `cod.selisih_setujui` (owner, AC-02). DELETE ditolak.
CREATE OR REPLACE FUNCTION cek_selisih_tunai_cod() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE inv record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'selisih_tunai_cod: DELETE tidak diizinkan' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Serialkan dengan konfirmasi tunai invoice yang sama walau penulis lain tidak mengunci invoice lebih dulu
    -- (repo sudah memegangnya FOR UPDATE → no-op; urutan kunci invoice tetap pertama).
    PERFORM 1 FROM public.invoice WHERE id = NEW.invoice_id FOR UPDATE;
    SELECT i.metode_bayar, i.status, i.sisa_bayar_rp INTO inv FROM public.invoice i WHERE i.id = NEW.invoice_id;
    IF inv.metode_bayar IS DISTINCT FROM 'COD' OR inv.status IS DISTINCT FROM 'DITERBITKAN'
       OR NEW.sisa_bayar_rp IS DISTINCT FROM inv.sisa_bayar_rp THEN
      RAISE EXCEPTION 'selisih_tunai_cod: hanya invoice COD DITERBITKAN, sisa = sisa bayar invoice'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> 'MENUNGGU_PERSETUJUAN' THEN
      RAISE EXCEPTION 'selisih_tunai_cod: catatan baru wajib menunggu persetujuan owner (AC-02)'
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.konfirmasi_tunai_cod k
                WHERE k.invoice_id = NEW.invoice_id AND k.status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI')) THEN
      RAISE EXCEPTION 'selisih_tunai_cod: sudah ada konfirmasi tunai untuk invoice ini'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'MENUNGGU_PERSETUJUAN'
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.sisa_bayar_rp IS DISTINCT FROM OLD.sisa_bayar_rp
     OR NEW.jumlah_diterima_rp IS DISTINCT FROM OLD.jumlah_diterima_rp OR NEW.jenis IS DISTINCT FROM OLD.jenis
     OR NEW.nomor_bukti IS DISTINCT FROM OLD.nomor_bukti
     OR NEW.dicatat_oleh IS DISTINCT FROM OLD.dicatat_oleh OR NEW.dicatat_pada IS DISTINCT FROM OLD.dicatat_pada
     OR NEW.alasan_catat IS DISTINCT FROM OLD.alasan_catat THEN
    RAISE EXCEPTION 'selisih_tunai_cod: hanya catatan yang menunggu yang bisa diputus, isinya tetap'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> 'MENUNGGU_PERSETUJUAN' AND NOT EXISTS (
       SELECT 1 FROM public.admin a
         JOIN public.admin_peran ap ON ap.admin_id = a.id
         JOIN public.peran_izin pz ON pz.peran_kode = ap.peran_kode
        WHERE a.id = NEW.diputus_oleh AND a.status = 'AKTIF' AND pz.izin_kode = 'cod.selisih_setujui') THEN
    RAISE EXCEPTION 'selisih_tunai_cod: pemutus wajib admin aktif berizin cod.selisih_setujui (AC-02)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "selisih_tunai_cod_jaga" BEFORE INSERT OR UPDATE OR DELETE ON "selisih_tunai_cod"
  FOR EACH ROW EXECUTE FUNCTION cek_selisih_tunai_cod();
--> statement-breakpoint
-- Konfirmasi tunai baru ditolak bila ada catatan selisih yang hidup (lapis kedua; kode mengunci invoice dulu).
CREATE OR REPLACE FUNCTION cek_konfirmasi_tanpa_selisih() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Serialkan dengan catatan selisih invoice yang sama (lihat cek_selisih_tunai_cod).
  PERFORM 1 FROM public.invoice WHERE id = NEW.invoice_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.selisih_tunai_cod s
              WHERE s.invoice_id = NEW.invoice_id AND s.status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI')) THEN
    RAISE EXCEPTION 'konfirmasi_tunai_cod: sudah ada catatan selisih tunai untuk invoice ini'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "konfirmasi_tunai_tanpa_selisih" BEFORE INSERT ON "konfirmasi_tunai_cod"
  FOR EACH ROW EXECUTE FUNCTION cek_konfirmasi_tanpa_selisih();
--> statement-breakpoint
-- Invoice COD LUNAS: konfirmasi tunai DISETUJUI (jumlah = sisa) ATAU selisih tunai DISETUJUI owner (sisa sama).
CREATE OR REPLACE FUNCTION cek_invoice_cod_lunas() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.metode_bayar = 'COD' AND OLD.status = 'DITERBITKAN' AND NEW.status = 'LUNAS'
     AND NOT EXISTS (SELECT 1 FROM public.konfirmasi_tunai_cod k
                      WHERE k.invoice_id = NEW.id AND k.status = 'DISETUJUI'
                        AND k.jumlah_rp = NEW.sisa_bayar_rp)
     AND NOT EXISTS (SELECT 1 FROM public.selisih_tunai_cod s
                      WHERE s.invoice_id = NEW.id AND s.status = 'DISETUJUI'
                        AND s.sisa_bayar_rp = NEW.sisa_bayar_rp) THEN
    RAISE EXCEPTION 'invoice_cod_lunas: invoice COD % hanya LUNAS lewat konfirmasi tunai yang disetujui', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- 5. Izin ---------------------------------------------------------------------------------------------------
INSERT INTO "izin" ("kode", "keterangan") VALUES
  ('cod.jadwal_ulang', 'Jadwalkan ulang antar pesanan COD yang gagal antar ke slot lain (alasan, TOTP, tercatat)'),
  ('pengiriman.retur', 'Catat barang pesanan individu yang batal kembali ke gudang + retur stok (alasan, TOTP)'),
  ('cod.selisih_catat', 'Catat selisih tunai COD sebagai piutang/kerugian (alasan, TOTP, menunggu owner)'),
  ('cod.selisih_setujui', 'Setujui/tolak catatan selisih tunai COD admin lain (owner, four-eyes, TOTP)')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, i.kode FROM "peran" p
   CROSS JOIN (VALUES ('cod.jadwal_ulang'), ('pengiriman.retur'), ('cod.selisih_catat')) AS i(kode)
   WHERE p.kode IN ('owner', 'admin')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "peran_izin" ("peran_kode", "izin_kode")
  SELECT p.kode, 'cod.selisih_setujui' FROM "peran" p WHERE p.kode = 'owner'
  ON CONFLICT DO NOTHING;
