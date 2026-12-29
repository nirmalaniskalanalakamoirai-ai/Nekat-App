-- T-075a Lingkaran Belanja: skema & keanggotaan (docs/spec/T-074-lingkaran-belanja.md v0.3 §3, §6.4).
-- EXPAND-ONLY: 4 tabel baru, 1 view agregat, 2 fungsi baru, 1 trigger baru pada `akun`, dan `CREATE OR REPLACE`
-- `anonimkan_akun` (isi lama dipertahankan persis + dua langkah kunci di awal). Tidak ada ALTER pada tabel lama,
-- tidak ada backfill, tidak ada baris `konfigurasi` (kosong = gagal tertutup). Tanpa angka bisnis.
--
-- PENOMORAN: dicadangkan sebagai 0038 (0037 dipakai branch T-078a `0037_multi_gudang_sinkron_t078a`, when
-- 1799000000000). Pagar jurnal (`periksaJurnalMigrasi`) mewajibkan idx berurutan & tag = idx, jadi di branch ini
-- berkas bernomor 0037; saat merge setelah T-078a diganti nomornya menjadi 0038 (idx 38) TANPA mengubah isi.
-- `when` 1799100000000 > T-078a (1799000000000) sehingga urutan tetap benar setelah dinomori ulang.
--
--   1. `lingkaran`: wadah milik pemilik (host grup sumber). Satu grup hanya bisa disimpan sekali (UK).
--   2. `anggota_lingkaran`: HANYA akun yang menjawab sendiri (SETUJU/DITOLAK). Tidak ada status "diundang" atau
--      "keluar": keluar = baris dihapus. Bukti persetujuan (waktu, sumber, versi Kebijakan Privasi) ada di baris.
--   3. `grup_lingkaran`: tautan grup ↔ lingkaran (tanpa ALTER `grup`). SET NULL saat lingkaran dihapus (metrik).
--   4. `undangan_grup`: undangan per (grup, akun). Dibuat T-075b; T-075a hanya membatalkan (keluar) & menghapus
--      (hapus akun).
--   5. `v_lingkaran_ringkas`: agregat per zona per minggu TANPA id akun (satu-satunya objek untuk peran laporan).
--   6. Hapus akun (F2-05, K-35): `anonimkan_akun` (a0) kunci advisory global `anonimkan_akun` (serialkan semua hapus
--      akun, N1), (a) kunci lingkaran milik akun urut id FOR UPDATE, SEBELUM `UPDATE akun`. Trigger
--      `lingkaran_akun_dihapus` (AFTER UPDATE OF status → DIHAPUS, transaksi yang sama): hapus baris anggota &
--      undangan akun itu, lalu tiap lingkaran miliknya pindah ke pewaris AKTIF (disetujui_pada, akun_id) atau
--      dihapus. Urutan kunci di semua jalur: [advisory anonimkan_akun] → lingkaran → akun (§3.8).
--      Trigger gagal → hapus akun ikut gagal (atomik).
-- Semua fungsi baru: `SET search_path = pg_catalog, public, pg_temp` (CWE-426, T-056).

-- 1. lingkaran ---------------------------------------------------------------------------------------------
CREATE TABLE "lingkaran" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "pemilik_akun_id" uuid NOT NULL,
  "nama" text,
  "zona_id" uuid NOT NULL,
  "dibuat_dari_grup_id" uuid NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lingkaran_nama_panjang" CHECK (nama IS NULL OR char_length(nama) BETWEEN 1 AND 40)
);
--> statement-breakpoint
ALTER TABLE "lingkaran" ADD CONSTRAINT "lingkaran_pemilik_akun_id_akun_id_fk"
  FOREIGN KEY ("pemilik_akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lingkaran" ADD CONSTRAINT "lingkaran_zona_id_zona_id_fk"
  FOREIGN KEY ("zona_id") REFERENCES "public"."zona"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lingkaran" ADD CONSTRAINT "lingkaran_dibuat_dari_grup_id_grup_id_fk"
  FOREIGN KEY ("dibuat_dari_grup_id") REFERENCES "public"."grup"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "lingkaran_dibuat_dari_grup_uk" ON "lingkaran" USING btree ("dibuat_dari_grup_id");
--> statement-breakpoint
-- Dipakai `anonimkan_akun` & trigger untuk mengunci lingkaran milik akun urut id.
CREATE INDEX "lingkaran_pemilik_idx" ON "lingkaran" USING btree ("pemilik_akun_id", "id");
--> statement-breakpoint
CREATE TRIGGER "lingkaran_diubah_pada" BEFORE UPDATE ON "lingkaran"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint

-- 2. anggota_lingkaran -------------------------------------------------------------------------------------
CREATE TABLE "anggota_lingkaran" (
  "lingkaran_id" uuid NOT NULL,
  "akun_id" uuid NOT NULL,
  "status" text NOT NULL,
  "disetujui_pada" timestamp with time zone,
  "sumber" text,
  "dokumen_legal_id" uuid,
  "ditolak_pada" timestamp with time zone,
  CONSTRAINT "anggota_lingkaran_pk" PRIMARY KEY ("lingkaran_id", "akun_id"),
  CONSTRAINT "anggota_lingkaran_status" CHECK (status IN ('SETUJU', 'DITOLAK')),
  CONSTRAINT "anggota_lingkaran_sumber" CHECK (
    sumber IS NULL OR sumber IN ('HALAMAN_GRUP', 'STATUS_PESANAN', 'PENGATURAN')),
  CONSTRAINT "anggota_lingkaran_konsisten" CHECK (
    (status = 'SETUJU' AND disetujui_pada IS NOT NULL AND sumber IS NOT NULL AND dokumen_legal_id IS NOT NULL
       AND ditolak_pada IS NULL)
    OR (status = 'DITOLAK' AND ditolak_pada IS NOT NULL AND disetujui_pada IS NULL AND sumber IS NULL
       AND dokumen_legal_id IS NULL))
);
--> statement-breakpoint
ALTER TABLE "anggota_lingkaran" ADD CONSTRAINT "anggota_lingkaran_lingkaran_id_lingkaran_id_fk"
  FOREIGN KEY ("lingkaran_id") REFERENCES "public"."lingkaran"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "anggota_lingkaran" ADD CONSTRAINT "anggota_lingkaran_akun_id_akun_id_fk"
  FOREIGN KEY ("akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "anggota_lingkaran" ADD CONSTRAINT "anggota_lingkaran_dokumen_legal_id_dokumen_legal_id_fk"
  FOREIGN KEY ("dokumen_legal_id") REFERENCES "public"."dokumen_legal"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "anggota_lingkaran_akun_idx" ON "anggota_lingkaran" USING btree ("akun_id", "status");
--> statement-breakpoint
-- Urutan pewaris pemilik (§6.4).
CREATE INDEX "anggota_lingkaran_pewaris_idx" ON "anggota_lingkaran"
  USING btree ("lingkaran_id", "status", "disetujui_pada", "akun_id");
--> statement-breakpoint

-- 3. grup_lingkaran ----------------------------------------------------------------------------------------
CREATE TABLE "grup_lingkaran" (
  "grup_id" uuid PRIMARY KEY NOT NULL,
  "lingkaran_id" uuid,
  "asal" text NOT NULL,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "grup_lingkaran_asal" CHECK (asal IN ('SIMPAN', 'ULANG'))
);
--> statement-breakpoint
ALTER TABLE "grup_lingkaran" ADD CONSTRAINT "grup_lingkaran_grup_id_grup_id_fk"
  FOREIGN KEY ("grup_id") REFERENCES "public"."grup"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "grup_lingkaran" ADD CONSTRAINT "grup_lingkaran_lingkaran_id_lingkaran_id_fk"
  FOREIGN KEY ("lingkaran_id") REFERENCES "public"."lingkaran"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "grup_lingkaran_lingkaran_idx" ON "grup_lingkaran" USING btree ("lingkaran_id", "asal");
--> statement-breakpoint

-- 4. undangan_grup -----------------------------------------------------------------------------------------
CREATE TABLE "undangan_grup" (
  "id" uuid PRIMARY KEY DEFAULT uuid_v7() NOT NULL,
  "grup_id" uuid NOT NULL,
  "akun_id" uuid NOT NULL,
  "lingkaran_id" uuid,
  "status" text DEFAULT 'TERKIRIM' NOT NULL,
  "diputus_pada" timestamp with time zone,
  "dibuat_pada" timestamp with time zone DEFAULT now() NOT NULL,
  "diubah_pada" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "undangan_grup_status" CHECK (status IN ('TERKIRIM', 'DITERIMA', 'DITOLAK', 'DIBATALKAN')),
  CONSTRAINT "undangan_grup_diputus" CHECK (
    (status = 'TERKIRIM' AND diputus_pada IS NULL) OR (status <> 'TERKIRIM' AND diputus_pada IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "undangan_grup" ADD CONSTRAINT "undangan_grup_grup_id_grup_id_fk"
  FOREIGN KEY ("grup_id") REFERENCES "public"."grup"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "undangan_grup" ADD CONSTRAINT "undangan_grup_akun_id_akun_id_fk"
  FOREIGN KEY ("akun_id") REFERENCES "public"."akun"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "undangan_grup" ADD CONSTRAINT "undangan_grup_lingkaran_id_lingkaran_id_fk"
  FOREIGN KEY ("lingkaran_id") REFERENCES "public"."lingkaran"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "undangan_grup_grup_akun_uk" ON "undangan_grup" USING btree ("grup_id", "akun_id");
--> statement-breakpoint
CREATE INDEX "undangan_grup_akun_idx" ON "undangan_grup" USING btree ("akun_id", "status", "dibuat_pada" DESC);
--> statement-breakpoint
CREATE INDEX "undangan_grup_terkirim_idx" ON "undangan_grup" USING btree ("lingkaran_id", "akun_id")
  WHERE status = 'TERKIRIM';
--> statement-breakpoint
CREATE TRIGGER "undangan_grup_diubah_pada" BEFORE UPDATE ON "undangan_grup"
  FOR EACH ROW EXECUTE FUNCTION set_diubah_pada();
--> statement-breakpoint

-- 5. View agregat untuk peran laporan (LB-12): tanpa id akun. Pemilik view = pemilik tabel, jadi peran laporan
--    cukup diberi SELECT pada view (bukan tabel dasar; panduan peran-database.md).
CREATE VIEW "v_lingkaran_ringkas" AS
WITH l AS (
  SELECT zona_id, date_trunc('week', dibuat_pada AT TIME ZONE 'Asia/Jakarta')::date AS minggu,
         count(*)::bigint AS lingkaran_baru
    FROM public.lingkaran GROUP BY 1, 2
), a AS (
  SELECT l.zona_id, date_trunc('week', a.disetujui_pada AT TIME ZONE 'Asia/Jakarta')::date AS minggu,
         count(*)::bigint AS anggota_setuju_baru
    FROM public.anggota_lingkaran a JOIN public.lingkaran l ON l.id = a.lingkaran_id
   WHERE a.status = 'SETUJU' GROUP BY 1, 2
), u AS (
  SELECT g.zona_id, date_trunc('week', gl.dibuat_pada AT TIME ZONE 'Asia/Jakarta')::date AS minggu,
         count(*)::bigint AS grup_ulang
    FROM public.grup_lingkaran gl JOIN public.grup g ON g.id = gl.grup_id
   WHERE gl.asal = 'ULANG' GROUP BY 1, 2
)
SELECT zona_id, minggu,
       COALESCE(l.lingkaran_baru, 0) AS lingkaran_baru,
       COALESCE(a.anggota_setuju_baru, 0) AS anggota_setuju_baru,
       COALESCE(u.grup_ulang, 0) AS grup_ulang
  FROM l FULL JOIN a USING (zona_id, minggu) FULL JOIN u USING (zona_id, minggu);
--> statement-breakpoint
REVOKE ALL ON "lingkaran", "anggota_lingkaran", "grup_lingkaran", "undangan_grup", "v_lingkaran_ringkas"
  FROM PUBLIC;
--> statement-breakpoint

-- 6a. Pewaris pemilik (jalur SISTEM: trigger hapus akun). Jalur aplikasi (pemilik keluar, WF-4) menjalankan
--     prosedur yang SAMA di repo TypeScript (`repo/lingkaran.ts`). Pemanggil SUDAH memegang lingkaran FOR UPDATE.
--     Tidak ada kunci baris `anggota_lingkaran` sebelum `akun` kandidat FOR SHARE (§6.4, LB-I-36): kandidat dibaca
--     tanpa kunci, akun kandidat dikunci FOR SHARE (boleh menunggu hapus akun kandidat), lalu status & baris
--     anggota dibaca ULANG dengan pernyataan baru (READ COMMITTED melihat commit terbaru).
CREATE OR REPLACE FUNCTION lingkaran_pindah_pemilik(p_lingkaran uuid) RETURNS uuid
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  k record;
  st text;
  sah boolean;
BEGIN
  FOR k IN
    SELECT a.akun_id FROM public.anggota_lingkaran a JOIN public.akun ak ON ak.id = a.akun_id
     WHERE a.lingkaran_id = p_lingkaran AND a.status = 'SETUJU' AND ak.status = 'AKTIF'
     ORDER BY a.disetujui_pada, a.akun_id
  LOOP
    SELECT ak.status INTO st FROM public.akun ak WHERE ak.id = k.akun_id FOR SHARE;
    SELECT (ak.status = 'AKTIF') AND EXISTS (
             SELECT 1 FROM public.anggota_lingkaran a
              WHERE a.lingkaran_id = p_lingkaran AND a.akun_id = k.akun_id AND a.status = 'SETUJU')
      INTO sah FROM public.akun ak WHERE ak.id = k.akun_id;
    IF sah THEN
      UPDATE public.lingkaran SET pemilik_akun_id = k.akun_id WHERE id = p_lingkaran;
      DELETE FROM public.anggota_lingkaran WHERE lingkaran_id = p_lingkaran AND akun_id = k.akun_id;
      RETURN k.akun_id;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Tidak dipanggil kode aplikasi (WF-4 aplikasi = repo TS). EXECUTE hanya untuk pemilik: `siapkan-peran` mencabutnya
-- lagi dari role app (FUNGSI_KHUSUS_PEMILIK, O4), sehingga UPDATE akun → DIHAPUS di luar `anonimkan_akun` oleh role
-- app gagal di trigger (gagal tertutup; satu-satunya jalur DIHAPUS tetap `anonimkan_akun`, §3.6 A1).
REVOKE EXECUTE ON FUNCTION lingkaran_pindah_pemilik(uuid) FROM PUBLIC;
--> statement-breakpoint

-- 6b. Trigger hapus akun (pola `akun_dihapus_cabut_sesi`, 0029). `log_audit`: SATU baris hitungan per hapus akun,
--     TANPA ref lingkaran dan tanpa id akun (putaran 1, O1): baris ber-ref lingkaran yang ditulis di transaksi yang
--     sama dengan `ANONIMISASI_AKUN` (ref akun) akan menautkan akun yang dihapus ke lingkarannya (LB-03).
--     Nama lingkaran yang berpindah karena hapus akun dikosongkan (O2): nama bebas buatan pemilik lama bisa memuat
--     identitasnya; nama bawaan dihitung ulang dari samaran pemilik baru.
CREATE OR REPLACE FUNCTION lingkaran_akun_dihapus() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  l record;
  pewaris uuid;
  n_pindah int := 0;
  n_hapus int := 0;
BEGIN
  -- 1–2. Keanggotaan (SETUJU & DITOLAK) dan undangan akun itu. FK anak tidak mengunci induk saat DELETE.
  DELETE FROM public.anggota_lingkaran WHERE akun_id = NEW.id;
  DELETE FROM public.undangan_grup WHERE akun_id = NEW.id;
  -- 3–4. Lingkaran milik akun (sudah dikunci langkah (a) anonimkan_akun, kecuali yang baru berpindah ke akun ini
  --      setelah langkah (a): saat itu WF-4 lain sudah commit, karena ia memegang akun ini FOR SHARE).
  FOR l IN
    SELECT id FROM public.lingkaran WHERE pemilik_akun_id = NEW.id ORDER BY id FOR UPDATE
  LOOP
    pewaris := public.lingkaran_pindah_pemilik(l.id);
    IF pewaris IS NULL THEN
      DELETE FROM public.lingkaran WHERE id = l.id;
      n_hapus := n_hapus + 1;
    ELSE
      UPDATE public.lingkaran SET nama = NULL WHERE id = l.id;
      n_pindah := n_pindah + 1;
    END IF;
  END LOOP;
  IF n_pindah + n_hapus > 0 THEN
    INSERT INTO public.log_audit (jenis, aktor, ref_jenis, ref_id, data)
      VALUES ('LINGKARAN_AKUN_DIHAPUS', 'SISTEM', NULL, NULL,
              jsonb_build_object('pemilikPindah', n_pindah, 'lingkaranDihapus', n_hapus));
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION lingkaran_akun_dihapus() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "lingkaran_akun_dihapus" AFTER UPDATE OF status ON "akun"
  FOR EACH ROW WHEN (NEW.status = 'DIHAPUS' AND OLD.status IS DISTINCT FROM 'DIHAPUS')
  EXECUTE FUNCTION lingkaran_akun_dihapus();
--> statement-breakpoint

-- 6c. anonimkan_akun: isi lama (0002) dipertahankan persis; (a0) dan (a) ditambahkan DI AWAL. CREATE OR REPLACE
--     mengganti atribut fungsi, jadi SECURITY DEFINER (0025) dan search_path (0025) ditulis ulang eksplisit.
--     Kunci advisory `anonimkan_akun` hanya diambil di sini (tidak oleh rute mana pun) → tidak menambah siklus.
CREATE OR REPLACE FUNCTION anonimkan_akun(p_akun_id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- (a0) Serialkan semua hapus akun (N1, LB-I-53).
  PERFORM pg_advisory_xact_lock(hashtext('anonimkan_akun'));
  -- (a)  Kunci lingkaran milik akun SEBELUM baris akun (urutan lingkaran → akun, §3.8).
  PERFORM 1 FROM lingkaran WHERE pemilik_akun_id = p_akun_id ORDER BY id FOR UPDATE;
  PERFORM set_config('nekat.anonimisasi', 'on', true);
  UPDATE persetujuan_legal SET ip_hmac = NULL, user_agent_ringkas = NULL WHERE akun_id = p_akun_id;
  UPDATE alamat SET alamat_teks = NULL, patokan = NULL, catatan_kurir = NULL, lat = NULL, lng = NULL,
                    dihapus_pada = COALESCE(dihapus_pada, now())
   WHERE akun_id = p_akun_id;
  UPDATE akun SET nomor_hp_e164 = NULL, nama_panggilan = NULL, status = 'DIHAPUS',
                  dianonimkan_pada = now(), diubah_pada = now()
   WHERE id = p_akun_id;
  PERFORM set_config('nekat.anonimisasi', 'off', true);
  INSERT INTO log_audit (jenis, aktor, ref_jenis, ref_id) VALUES ('ANONIMISASI_AKUN', 'SISTEM', 'akun', p_akun_id::text);
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION anonimkan_akun(uuid) FROM PUBLIC;
