-- T-052c pesanan individu ("Beli sendiri", T-051) masuk pemenuhan pasca cut-off seperti pesanan grup (T-040).
-- EXPAND-ONLY: hanya menambah kolom/CHECK/indeks/trigger dan MELONGGARKAN NOT NULL; tidak ada kolom/tabel yang
-- dihapus, tidak ada data lama yang diubah (semua paket & outbox lama tetap sah: paket grup, outbox tanpa invoice).
--   1. `paket.invoice_id`: paket pesanan individu (satu per invoice INDIVIDU, nomor 1). Sumber paket tepat SATU:
--      grup+peserta (T-040) ATAU invoice individu (CHECK `paket_sumber`). `grup_id`/`peserta_id` boleh NULL tepat
--      untuk paket individu. Trigger INSERT: invoice wajib INDIVIDU yang masih siap diproses (COD DITERBITKAN/
--      LUNAS, Xendit LUNAS) dan slot/cara kirim/drop point sama dengan `pesanan_individu` (lapis kedua). `invoice_id` ikut identitas tetap (trigger status maju).
--   2. `outbox.invoice_id`: permintaan picking individu `picking:{invoice_id}:v1` menunjuk invoice-nya (grup_id
--      NULL). Satu baris tidak pernah menunjuk grup DAN invoice sekaligus.
--   3. Indeks sapuan "pesanan individu Xendit LUNAS yang belum masuk picking" (job pesanan-individu-siap).
-- Tanpa angka bisnis. Fungsi baru/diganti: `SET search_path = pg_catalog, public, pg_temp` (CWE-426).
-- `when` 0023 = 1797300000000 (> 0022). Tanpa snapshot meta (sama dengan 0012–0022).

-- 1. paket individu --------------------------------------------------------------------------------------
ALTER TABLE "paket" ADD COLUMN "invoice_id" uuid;
--> statement-breakpoint
ALTER TABLE "paket" ADD CONSTRAINT "paket_invoice_id_invoice_id_fk"
  FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "paket" ALTER COLUMN "grup_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "paket" ALTER COLUMN "peserta_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "paket" ADD CONSTRAINT "paket_sumber" CHECK (
  (grup_id IS NOT NULL AND peserta_id IS NOT NULL AND invoice_id IS NULL)
  OR (grup_id IS NULL AND peserta_id IS NULL AND invoice_id IS NOT NULL AND nomor = 1)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "paket" VALIDATE CONSTRAINT "paket_sumber";
--> statement-breakpoint
CREATE UNIQUE INDEX "paket_invoice_uk" ON "paket" USING btree ("invoice_id") WHERE invoice_id IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_paket_individu() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE pi record;
BEGIN
  IF NEW.invoice_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT p.slot_kirim_id, p.cara_kirim, p.drop_point_id, i.jenis_pesanan, i.metode_bayar, i.status INTO pi
    FROM public.pesanan_individu p JOIN public.invoice i ON i.id = p.invoice_id
   WHERE p.invoice_id = NEW.invoice_id;
  IF NOT FOUND OR pi.jenis_pesanan IS DISTINCT FROM 'INDIVIDU' THEN
    RAISE EXCEPTION 'paket_individu: invoice % bukan pesanan individu', NEW.invoice_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- Pesanan wajib masih siap diproses: COD DITERBITKAN/LUNAS atau Xendit LUNAS (bukan batal/kedaluwarsa).
  IF NOT ((pi.metode_bayar = 'COD' AND pi.status IN ('DITERBITKAN', 'LUNAS'))
          OR (pi.metode_bayar = 'XENDIT' AND pi.status = 'LUNAS')) THEN
    RAISE EXCEPTION 'paket_individu: pesanan % tidak siap diproses (status %)', NEW.invoice_id, pi.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.slot_kirim_id IS DISTINCT FROM pi.slot_kirim_id OR NEW.cara_kirim IS DISTINCT FROM pi.cara_kirim
     OR NEW.drop_point_id IS DISTINCT FROM pi.drop_point_id OR NEW.status <> 'DIKEMAS' OR NEW.antar_gagal THEN
    RAISE EXCEPTION 'paket_individu: slot/tujuan paket wajib sama dengan pesanan individu dan baru DIKEMAS'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "paket_individu" BEFORE INSERT ON "paket"
  FOR EACH ROW EXECUTE FUNCTION cek_paket_individu();
--> statement-breakpoint
-- Status paket hanya maju (0017) + `invoice_id` ikut identitas tetap. Isi lain fungsi sama dengan 0017.
CREATE OR REPLACE FUNCTION cek_paket_status_maju() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.grup_id IS DISTINCT FROM OLD.grup_id OR NEW.peserta_id IS DISTINCT FROM OLD.peserta_id
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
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

-- 2. outbox.invoice_id ----------------------------------------------------------------------------------
ALTER TABLE "outbox" ADD COLUMN "invoice_id" uuid;
--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_invoice_id_invoice_id_fk"
  FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_satu_induk" CHECK (grup_id IS NULL OR invoice_id IS NULL) NOT VALID;
--> statement-breakpoint
ALTER TABLE "outbox" VALIDATE CONSTRAINT "outbox_satu_induk";
--> statement-breakpoint
CREATE INDEX "outbox_invoice_idx" ON "outbox" USING btree ("invoice_id") WHERE invoice_id IS NOT NULL;
--> statement-breakpoint

-- 3. sapuan pesanan individu Xendit LUNAS ---------------------------------------------------------------
CREATE INDEX "invoice_individu_lunas_idx" ON "invoice" USING btree ("lunas_pada", "id")
  WHERE jenis_pesanan = 'INDIVIDU' AND metode_bayar = 'XENDIT' AND status = 'LUNAS';
