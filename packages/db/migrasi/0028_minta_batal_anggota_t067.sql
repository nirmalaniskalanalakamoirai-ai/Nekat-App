-- T-067 anggota grup "minta batal" setelah slot dibatalkan operasional (AG-09, F-21 langkah 4; keputusan.md §17,
-- keputusan-terbuka.md AG-09 DIPUTUSKAN 24 Des 2026 SEMENTARA: halaman pesanan pembeli + tombol dari WA-16, nominal =
-- dana peserta tersisa, dijaga pagar ledger per peserta). Spesifikasi: docs/flow/ongkir-slot.md §5.4,
-- docs/flow/pembayaran.md §8.2 (`refund:{peserta_id}:SLOT_BATAL:{slot_id}`). Tanpa angka bisnis.
-- EXPAND-ONLY: dua tabel append-only baru, satu trigger baru di peserta_grup. Tidak ada kolom/tabel yang dihapus;
-- data lama tidak diubah (hanya diisi-balik ke tabel baru dari log_audit).
--   1. `pindah_slot_grup`: catatan pindah slot F-21 per grup (sebelumnya hanya di log_audit SLOT_DIBATALKAN).
--      Ditulis `batalkanSlot` di transaksi yang sama dengan UPDATE grup.slot_kirim_id. Diisi balik dari log_audit.
--   2. `batal_peserta_slot`: satu baris per peserta yang minta batal (UNIK peserta) — nominal dana tersisa, slot
--      yang dibatalkan (identitas kunci ledger), entri ledger REFUND (NULL bila dana 0). Trigger INSERT memeriksa
--      ulang syarat di dalam transaksi (lapis kedua kode): peserta TERKUNCI milik akun & grup, grup HARGA_TERKUNCI
--      di slot tujuan pindah TERAKHIR, tagihan aktif LUNAS milik pembayar, entri ledger cocok dengan kunci.
--   3. peserta_grup TERKUNCI → DIREFUND hanya bila baris `batal_peserta_slot` peserta itu ada (jalan lain dari
--      TERKUNCI ke DIREFUND tidak ada; G4/G8 berangkat dari LUNAS).
--   4. ledger_saldo: REFUND SLOT_BATAL ber-referensi PESERTA_GRUP wajib dirujuk `batal_peserta_slot` saat commit
--      (constraint trigger DEFERRED). Nominal baris batal wajib = dana peserta tersisa (trigger INSERT).
-- Semua fungsi baru: `SET search_path = pg_catalog, public, pg_temp` (CWE-426); tabel baru menolak TRUNCATE (T-056).
-- NOMOR: 0028 di stack T-063/T-066 (0027 = T-063 → 0030 saat merge); saat merge berkas ini DIGANTI NAMA mengikuti
-- urutan main. `when` 1798200000000 > 0027 (1798100000000).

-- 1. pindah_slot_grup -----------------------------------------------------------------------------------------
CREATE TABLE "pindah_slot_grup" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "grup_id" uuid NOT NULL REFERENCES "grup"("id") ON DELETE RESTRICT,
  "slot_asal_id" uuid NOT NULL REFERENCES "slot_kirim"("id") ON DELETE RESTRICT,
  "slot_tujuan_id" uuid NOT NULL REFERENCES "slot_kirim"("id") ON DELETE RESTRICT,
  "dipindah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "pindah_slot_grup_slot_beda" CHECK (slot_asal_id <> slot_tujuan_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "pindah_slot_grup_asal_uk" ON "pindah_slot_grup" USING btree ("grup_id", "slot_asal_id");
--> statement-breakpoint
CREATE INDEX "pindah_slot_grup_terakhir_idx" ON "pindah_slot_grup" USING btree ("grup_id", "dipindah_pada", "id");
--> statement-breakpoint
-- Isi balik dari log_audit SLOT_DIBATALKAN (data.dipindah = id grup, data.slotTujuanId). Dijalankan SEBELUM
-- trigger penjaga dibuat: grup yang sudah dipindah lagi tetap tercatat dengan urutan waktu aslinya.
INSERT INTO "pindah_slot_grup" ("grup_id", "slot_asal_id", "slot_tujuan_id", "dipindah_pada")
SELECT DISTINCT ON (d.grup_id, la.ref_id) d.grup_id::uuid, la.ref_id::uuid, (la.data->>'slotTujuanId')::uuid,
       la.waktu
  FROM "log_audit" la
  CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(la.data->'dipindah') = 'array' THEN la.data->'dipindah' ELSE '[]'::jsonb END) AS d(grup_id)
 WHERE la.jenis = 'SLOT_DIBATALKAN' AND la.ref_jenis = 'slot_kirim'
   AND la.ref_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   AND d.grup_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   AND (la.data->>'slotTujuanId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   AND la.ref_id <> la.data->>'slotTujuanId'
   AND EXISTS (SELECT 1 FROM "grup" g WHERE g.id = d.grup_id::uuid)
   AND EXISTS (SELECT 1 FROM "slot_kirim" s WHERE s.id = la.ref_id::uuid AND s.status = 'DIBATALKAN')
   AND EXISTS (SELECT 1 FROM "slot_kirim" s WHERE s.id = (la.data->>'slotTujuanId')::uuid)
 ORDER BY d.grup_id, la.ref_id, la.waktu, la.id
ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TRIGGER "pindah_slot_grup_append_only" BEFORE UPDATE OR DELETE ON "pindah_slot_grup"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "pindah_slot_grup_tolak_truncate" BEFORE TRUNCATE ON "pindah_slot_grup"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint
-- Baris baru hanya bila slot asal DIBATALKAN dan grup SUDAH berada di slot tujuan (ditulis sesudah UPDATE grup di
-- transaksi batal slot; trigger 0016 `grup_pindah_slot` sudah memeriksa status & zona saat UPDATE).
CREATE OR REPLACE FUNCTION cek_pindah_slot_grup() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.slot_kirim s WHERE s.id = NEW.slot_asal_id AND s.status = 'DIBATALKAN')
     OR NOT EXISTS (SELECT 1 FROM public.grup g WHERE g.id = NEW.grup_id AND g.slot_kirim_id = NEW.slot_tujuan_id) THEN
    RAISE EXCEPTION 'pindah_slot_grup: slot asal wajib DIBATALKAN dan grup sudah di slot tujuan'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "pindah_slot_grup_jaga" BEFORE INSERT ON "pindah_slot_grup"
  FOR EACH ROW EXECUTE FUNCTION cek_pindah_slot_grup();
--> statement-breakpoint

-- 2. batal_peserta_slot ---------------------------------------------------------------------------------------
CREATE TABLE "batal_peserta_slot" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "peserta_id" uuid NOT NULL REFERENCES "peserta_grup"("id") ON DELETE RESTRICT,
  "grup_id" uuid NOT NULL REFERENCES "grup"("id") ON DELETE RESTRICT,
  -- Pemohon = akun peserta itu sendiri (sesi pembeli).
  "akun_id" uuid NOT NULL REFERENCES "akun"("id") ON DELETE RESTRICT,
  -- Slot yang dibatalkan F-21 (slot asal pindah terakhir) = identitas kunci ledger SLOT_BATAL.
  "slot_batal_id" uuid NOT NULL REFERENCES "slot_kirim"("id") ON DELETE RESTRICT,
  "slot_tujuan_id" uuid NOT NULL REFERENCES "slot_kirim"("id") ON DELETE RESTRICT,
  "invoice_id" uuid NOT NULL REFERENCES "invoice"("id") ON DELETE RESTRICT,
  -- Penerima dana (pembayar tagihan; mode HOST = host, G-06b).
  "pembayar_akun_id" uuid NOT NULL REFERENCES "akun"("id") ON DELETE RESTRICT,
  "jumlah_rp" bigint NOT NULL,
  -- Tanpa FK ke ledger_saldo (append-only, tidak pernah dihapus): FK membuat `TRUNCATE ledger_saldo` gagal lebih dulu
  -- di pemeriksaan FK, bukan di trigger tolak_truncate (pagar T-056 menguji pesan trigger). Kecocokan entri
  -- (jenis, kunci, nominal, akun, invoice) diperiksa trigger INSERT di bawah.
  "ledger_id" bigint,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "batal_peserta_slot_jumlah" CHECK (jumlah_rp >= 0),
  CONSTRAINT "batal_peserta_slot_ledger" CHECK ((jumlah_rp = 0) = (ledger_id IS NULL)),
  CONSTRAINT "batal_peserta_slot_slot_beda" CHECK (slot_batal_id <> slot_tujuan_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "batal_peserta_slot_peserta_uk" ON "batal_peserta_slot" USING btree ("peserta_id");
--> statement-breakpoint
CREATE INDEX "batal_peserta_slot_grup_idx" ON "batal_peserta_slot" USING btree ("grup_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "batal_peserta_slot_ledger_uk" ON "batal_peserta_slot" USING btree ("ledger_id")
  WHERE ledger_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER "batal_peserta_slot_append_only" BEFORE UPDATE OR DELETE ON "batal_peserta_slot"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
--> statement-breakpoint
CREATE TRIGGER "batal_peserta_slot_tolak_truncate" BEFORE TRUNCATE ON "batal_peserta_slot"
  FOR EACH STATEMENT EXECUTE FUNCTION tolak_truncate();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cek_batal_peserta_slot() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  p record;
  pd record;
  l record;
  dana numeric;
  kunci text := 'refund:' || NEW.peserta_id::text || ':SLOT_BATAL:' || NEW.slot_batal_id::text;
BEGIN
  SELECT ps.status, ps.akun_id, ps.grup_id, g.status AS grup_status, g.slot_kirim_id
    INTO p
    FROM public.peserta_grup ps JOIN public.grup g ON g.id = ps.grup_id
   WHERE ps.id = NEW.peserta_id;
  IF NOT FOUND OR p.status IS DISTINCT FROM 'TERKUNCI' OR p.akun_id IS DISTINCT FROM NEW.akun_id
     OR p.grup_id IS DISTINCT FROM NEW.grup_id OR p.grup_status IS DISTINCT FROM 'HARGA_TERKUNCI'
     OR p.slot_kirim_id IS DISTINCT FROM NEW.slot_tujuan_id THEN
    RAISE EXCEPTION 'batal_peserta_slot: peserta wajib TERKUNCI milik akun, grup HARGA_TERKUNCI di slot tujuan'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT x.slot_asal_id, x.slot_tujuan_id INTO pd
    FROM public.pindah_slot_grup x WHERE x.grup_id = NEW.grup_id
   ORDER BY x.dipindah_pada DESC, x.id DESC LIMIT 1;
  IF NOT FOUND OR pd.slot_asal_id IS DISTINCT FROM NEW.slot_batal_id
     OR pd.slot_tujuan_id IS DISTINCT FROM NEW.slot_tujuan_id THEN
    RAISE EXCEPTION 'batal_peserta_slot: grup tidak dipindah dari slot itu (pindah slot terakhir)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.invoice_peserta ip JOIN public.invoice i ON i.id = ip.invoice_id
                  WHERE ip.invoice_id = NEW.invoice_id AND ip.peserta_id = NEW.peserta_id AND ip.aktif
                    AND i.status = 'LUNAS' AND i.pembayar_akun_id = NEW.pembayar_akun_id) THEN
    RAISE EXCEPTION 'batal_peserta_slot: tagihan aktif peserta wajib LUNAS milik pembayar'
      USING ERRCODE = 'check_violation';
  END IF;
  -- Nominal WAJIB = dana peserta tersisa: Σ nilai SEMUA baris peserta di tagihan itu − Σ kredit REFUND /
  -- REFUND_ONGKIR / SELISIH_HARGA yang beratribusi ke peserta (referensi barisnya atau peserta_grup = dia), tidak
  -- termasuk entri SLOT_BATAL milik baris ini sendiri.
  SELECT COALESCE((SELECT SUM(b.nilai_rp) FROM public.baris_invoice b
                    WHERE b.invoice_id = NEW.invoice_id AND b.peserta_id = NEW.peserta_id), 0)::numeric
         - COALESCE((SELECT SUM(x.jumlah_rp) FROM public.ledger_saldo x
                      WHERE x.invoice_id = NEW.invoice_id
                        AND x.jenis IN ('REFUND', 'REFUND_ONGKIR', 'SELISIH_HARGA')
                        AND x.id IS DISTINCT FROM NEW.ledger_id
                        AND ((x.referensi_jenis = 'BARIS_INVOICE' AND x.referensi_id IN (
                               SELECT b.id FROM public.baris_invoice b
                                WHERE b.invoice_id = NEW.invoice_id AND b.peserta_id = NEW.peserta_id))
                             OR (x.referensi_jenis = 'PESERTA_GRUP' AND x.referensi_id = NEW.peserta_id))), 0)::numeric
    INTO dana;
  IF dana IS DISTINCT FROM NEW.jumlah_rp::numeric THEN
    RAISE EXCEPTION 'batal_peserta_slot: nominal wajib sama dengan dana peserta tersisa'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.ledger_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.ledger_saldo x WHERE x.kunci_idempotensi = kunci) THEN
      RAISE EXCEPTION 'batal_peserta_slot: entri ledger SLOT_BATAL ada tetapi tidak dirujuk'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT x.jenis, x.kunci_idempotensi, x.jumlah_rp, x.akun_id, x.invoice_id INTO l
      FROM public.ledger_saldo x WHERE x.id = NEW.ledger_id;
    IF NOT FOUND OR l.jenis IS DISTINCT FROM 'REFUND' OR l.kunci_idempotensi IS DISTINCT FROM kunci
       OR l.jumlah_rp IS DISTINCT FROM NEW.jumlah_rp OR l.akun_id IS DISTINCT FROM NEW.pembayar_akun_id
       OR l.invoice_id IS DISTINCT FROM NEW.invoice_id THEN
      RAISE EXCEPTION 'batal_peserta_slot: entri ledger tidak cocok dengan permintaan batal'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "batal_peserta_slot_jaga" BEFORE INSERT ON "batal_peserta_slot"
  FOR EACH ROW EXECUTE FUNCTION cek_batal_peserta_slot();
--> statement-breakpoint

-- 3. peserta_grup: TERKUNCI → DIREFUND hanya lewat minta batal (baris batal_peserta_slot sudah ada) -----------
CREATE OR REPLACE FUNCTION cek_peserta_batal_slot() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'TERKUNCI' AND NEW.status = 'DIREFUND'
     AND NOT EXISTS (SELECT 1 FROM public.batal_peserta_slot b WHERE b.peserta_id = NEW.id) THEN
    RAISE EXCEPTION 'peserta_batal_slot: TERKUNCI → DIREFUND hanya lewat minta batal anggota (AG-09)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "peserta_grup_batal_slot" BEFORE UPDATE OF status ON "peserta_grup"
  FOR EACH ROW EXECUTE FUNCTION cek_peserta_batal_slot();
--> statement-breakpoint

-- 4. ledger_saldo: entri REFUND SLOT_BATAL per PESERTA (jalur T-067, referensi PESERTA_GRUP) wajib dirujuk baris
--    `batal_peserta_slot` saat commit (constraint trigger DEFERRED: repo menulis ledger lebih dulu, lalu baris batal
--    di transaksi yang sama). Entri SLOT_BATAL pesanan individu T-063 (`refund:{invoice}:SLOT_BATAL:{slot}`,
--    referensi INVOICE) tidak tersentuh.
CREATE OR REPLACE FUNCTION cek_ledger_slot_batal_peserta() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.jenis = 'REFUND' AND NEW.referensi_jenis = 'PESERTA_GRUP'
     AND NEW.kunci_idempotensi LIKE 'refund:%:SLOT_BATAL:%'
     AND NOT EXISTS (SELECT 1 FROM public.batal_peserta_slot b
                      WHERE b.ledger_id = NEW.id AND b.peserta_id = NEW.referensi_id) THEN
    RAISE EXCEPTION 'ledger_slot_batal_peserta: REFUND SLOT_BATAL peserta wajib punya catatan batal_peserta_slot'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ledger_saldo_slot_batal_peserta" AFTER INSERT ON "ledger_saldo"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION cek_ledger_slot_batal_peserta();
