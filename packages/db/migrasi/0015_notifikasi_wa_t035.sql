-- T-035 status pesanan + notifikasi WhatsApp, EXPAND-ONLY (docs/spec/T-035-status-pesanan.md §3; T-010 §3.5, W-02):
--   1. `akun_notifikasi`: opt-in WA (N-13) + tanda nomor bukan pengguna WA + toggle "pengingat ajak teman" (N-10).
--      Backfill dari peristiwa `log_audit` WA_OPTIN yang ditulis T-016 sejak 29 Nov.
--   2. `pesan_wa`: satu baris per kunci pesan (UK) — bukti kirim tanpa nomor/parameter. Baris ditulis SEBELUM
--      panggilan gateway sehingga dua pengirim tidak pernah mengirim kunci yang sama (SP-03).
--   3. `wa_jeda`: jeda kirim global (galat OTENTIKASI/KEBIJAKAN) atau per template (galat TEMPLATE). Dibuka
--      manual (hapus baris) setelah perbaikan (T-010 §3.3 langkah 4).
--   4. `outbox` + akun_id, kritis, alasan, lease_sampai, pemegang (T-010 §3.5). Trigger mengisi akun_id/kritis
--      baris WA dari payload, sehingga penulis lama (T-023/T-030/T-033a/T-033b) tidak perlu diubah.
--
-- URUTAN: setelah 0014 (T-033b, PR #55). `when` jurnal 0015 (1796500000000) > 0014 (1796400000000).
-- Tanpa snapshot meta 0015 (sama seperti 0012–0014): kolom baru juga ditulis di skema Drizzle.
CREATE TABLE "akun_notifikasi" (
	"akun_id" uuid PRIMARY KEY NOT NULL REFERENCES "akun"("id") ON DELETE restrict,
	"wa_optin_pada" timestamp with time zone,
	"wa_optin_sumber" text,
	"wa_optin_dicabut_pada" timestamp with time zone,
	"pengingat_ajak" boolean DEFAULT true NOT NULL,
	"wa_tidak_tersedia" boolean DEFAULT false NOT NULL,
	"dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
	"diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "akun_notifikasi_sumber" CHECK (wa_optin_sumber IS NULL OR wa_optin_sumber IN ('LOGIN_OTP', 'PENGATURAN')),
	CONSTRAINT "akun_notifikasi_optin_lengkap" CHECK ((wa_optin_pada IS NULL) = (wa_optin_sumber IS NULL))
);
--> statement-breakpoint
-- Backfill N-13: opt-in pertama per akun dari log_audit (data: { sumber, waktu }).
INSERT INTO "akun_notifikasi" ("akun_id", "wa_optin_pada", "wa_optin_sumber")
SELECT a.id, min(l.waktu), 'LOGIN_OTP'
  FROM "log_audit" l
  JOIN "akun" a ON a.id::text = l.ref_id
 WHERE l.jenis = 'WA_OPTIN' AND l.ref_jenis = 'akun'
 GROUP BY a.id
ON CONFLICT ("akun_id") DO NOTHING;
--> statement-breakpoint
CREATE TABLE "pesan_wa" (
	"id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
	"kunci" text NOT NULL,
	"outbox_id" uuid REFERENCES "outbox"("id") ON DELETE set null,
	"akun_id" uuid REFERENCES "akun"("id") ON DELETE restrict,
	"template" text NOT NULL,
	"kategori" text NOT NULL,
	"wamid" text,
	"status" text DEFAULT 'ANTRE' NOT NULL,
	"kode_galat" text,
	"waktu_kirim" timestamp with time zone,
	"waktu_gagal" timestamp with time zone,
	"dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
	"diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pesan_wa_kategori" CHECK (kategori IN ('AUTHENTICATION', 'UTILITY', 'MARKETING')),
	CONSTRAINT "pesan_wa_status" CHECK (status IN ('ANTRE', 'LOG', 'DIKIRIM_KE_PENYEDIA', 'SENT', 'DELIVERED', 'READ', 'GAGAL')),
	CONSTRAINT "pesan_wa_terkirim_butuh_wamid" CHECK (status IN ('ANTRE', 'GAGAL') OR wamid IS NOT NULL),
	CONSTRAINT "pesan_wa_kode_galat" CHECK (kode_galat IS NULL OR kode_galat ~ '^[A-Z0-9_]{1,40}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "pesan_wa_kunci_uk" ON "pesan_wa" USING btree ("kunci");
--> statement-breakpoint
CREATE UNIQUE INDEX "pesan_wa_wamid_uk" ON "pesan_wa" USING btree ("wamid") WHERE wamid IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "pesan_wa_akun_idx" ON "pesan_wa" USING btree ("akun_id", "dibuat_pada");
--> statement-breakpoint
CREATE TABLE "wa_jeda" (
	"cakupan" text PRIMARY KEY NOT NULL,
	"alasan" text NOT NULL,
	"sejak" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wa_jeda_cakupan" CHECK (cakupan = 'SEMUA' OR cakupan ~ '^template:[a-z0-9_]{1,512}$'),
	CONSTRAINT "wa_jeda_alasan" CHECK (alasan IN ('OTENTIKASI', 'KEBIJAKAN', 'TEMPLATE'))
);
--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "akun_id" uuid REFERENCES "akun"("id") ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "kritis" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "alasan" text;
--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "lease_sampai" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "pemegang" text;
--> statement-breakpoint
-- Hanya baris WA KEDALUWARSA wajib beralasan (baris PICKING/BATAL/CEK lama tidak tersentuh, T-010 §3.5).
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_alasan_wa" CHECK (
  jenis <> 'WA' OR status <> 'KEDALUWARSA' OR alasan IS NOT NULL
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_alasan_daftar" CHECK (
  alasan IS NULL OR alasan IN ('BASI', 'JAM_TENANG_BASI', 'BATAS_HARIAN', 'TANPA_OPTIN', 'OPT_OUT',
    'NOMOR_TIDAK_WA', 'PENERIMA_TIDAK_AKTIF', 'DIBLOKIR_SANDBOX', 'ANGGARAN')
) NOT VALID;
--> statement-breakpoint
-- Isi akun_id & kritis baris WA dari payload penulis (`akunId`, `kritis`) bila kolom belum diisi.
CREATE OR REPLACE FUNCTION outbox_wa_isi_kolom() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.jenis = 'WA' THEN
    IF NEW.akun_id IS NULL AND (NEW.payload->>'akunId') ~ '^[0-9a-fA-F-]{36}$' THEN
      NEW.akun_id := (NEW.payload->>'akunId')::uuid;
    END IF;
    IF NOT NEW.kritis AND jsonb_typeof(NEW.payload->'kritis') = 'boolean' THEN
      NEW.kritis := (NEW.payload->>'kritis')::boolean;
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "outbox_wa_isi_kolom" BEFORE INSERT ON "outbox"
  FOR EACH ROW EXECUTE FUNCTION outbox_wa_isi_kolom();
--> statement-breakpoint
-- Backfill baris WA lama yang belum terkirim (data pra-production; aman diulang).
UPDATE "outbox"
   SET akun_id = (payload->>'akunId')::uuid,
       kritis = COALESCE((payload->>'kritis')::boolean, false)
 WHERE jenis = 'WA' AND akun_id IS NULL AND (payload->>'akunId') ~ '^[0-9a-fA-F-]{36}$';
--> statement-breakpoint
CREATE INDEX "outbox_wa_antrean_idx" ON "outbox" USING btree ("kritis" DESC, "kirim_setelah")
  WHERE status = 'MENUNGGU' AND jenis = 'WA';
--> statement-breakpoint
-- Batas harian tidak kritis per akun (T-010 §2.2) dihitung dari baris WA terkirim per akun.
CREATE INDEX "outbox_wa_akun_terkirim_idx" ON "outbox" USING btree ("akun_id", "terkirim_pada")
  WHERE jenis = 'WA' AND status = 'TERKIRIM';
