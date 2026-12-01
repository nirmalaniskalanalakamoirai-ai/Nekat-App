-- T-030 webhook Xendit + job cek + rekonsiliasi harian, expand-only (docs/flow/pembayaran.md §6, §7;
-- docs/spec/T-010-notifikasi-job.md J-12/J-13):
--   1. outbox.jenis + CEK_PEMBAYARAN: permintaan durable job `cek:{pembayaran_id}` yang ditulis API di
--      transaksinya sendiri SEBELUM respons dikirim (W5b, T-029 SEDANG_DIPERIKSA). Worker menyapu baris ini
--      ke antrean pg-boss `pembayaran-cek-status` (stately + singletonKey). Kunci: `cek:{pembayaran_id}`.
--      Baris lama (WA/PICKING/BATAL_PEMBAYARAN_XENDIT) tidak tersentuh.
--   2. rekonsiliasi_harian: hasil agregat J-12 per tanggal WIB (tanpa PII).
-- Tidak mengubah tabel uang (invoice/pembayaran/ledger). Bergantung pada 0008 (T-029).
CREATE TABLE "rekonsiliasi_harian" (
	"tanggal" date PRIMARY KEY NOT NULL,
	"jumlah_dicek" integer DEFAULT 0 NOT NULL,
	"jumlah_beda" integer DEFAULT 0 NOT NULL,
	"jumlah_galat" integer DEFAULT 0 NOT NULL,
	"jumlah_batal_yatim" integer DEFAULT 0 NOT NULL,
	"ringkasan" jsonb,
	"selesai_pada" timestamp with time zone,
	"dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
	"diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rekonsiliasi_jumlah_nonneg" CHECK (jumlah_dicek >= 0 AND jumlah_beda >= 0 AND jumlah_galat >= 0 AND jumlah_batal_yatim >= 0)
);
--> statement-breakpoint
ALTER TABLE "outbox" DROP CONSTRAINT "outbox_jenis";--> statement-breakpoint
-- NOT VALID lalu VALIDATE: ADD tidak memindai tabel di bawah kunci ACCESS EXCLUSIVE; VALIDATE memindai
-- dengan kunci SHARE UPDATE EXCLUSIVE (tulis outbox tetap jalan).
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_jenis" CHECK (jenis IN ('WA', 'PICKING', 'BATAL_PEMBAYARAN_XENDIT', 'CEK_PEMBAYARAN')) NOT VALID;--> statement-breakpoint
ALTER TABLE "outbox" VALIDATE CONSTRAINT "outbox_jenis";--> statement-breakpoint
CREATE TRIGGER "rekonsiliasi_harian_diubah_pada" BEFORE UPDATE ON "rekonsiliasi_harian"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
