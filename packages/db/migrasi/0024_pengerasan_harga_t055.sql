-- T-055 pengerasan harga lanjutan (tindak lanjut audit T-054), EXPAND-ONLY: hanya menambah CHECK dan indeks;
-- tidak ada kolom/tabel yang dihapus, tidak ada data yang diubah.
--   1. Lantai DB harga FINAL cut-off TANPA PPN (PG-1 di cut-off, engine-harga §3.5; domain `evaluasiCutoff`):
--      bila snapshot φ baris terisi (T-033b, 0014), `harga_final_rp × φpen > modal_cutoff_rp × φpemb`.
--      CHECK lama `baris_harga_final` (harga TERMASUK PPN > modal) TETAP ada. Pola sama dengan
--      `baris_harga_tanpa_ppn_di_atas_modal` (0014): logika tiga nilai ditutup COALESCE(…, false) sehingga
--      ekspresi tidak pernah NULL saat φ & harga final terisi; `baris_harga_final` sudah menjamin
--      modal_cutoff_rp NOT NULL bila harga_final_rp terisi.
--      Pasangannya untuk nilai bersih final (PG-8, L = S_a + ⌈Mc × a × φpemb / φpen⌉):
--      `(nilai_bersih_final_rp − S_a) × φpen ≥ modal_cutoff_rp × qty_teralokasi × φpemb`, S_a = subsidi baris
--      bila a > 0 (sama dengan `baris_bersih_final_tidak_di_bawah_modal`).
--      Catatan: domain memakai φ konfigurasi SAAT cut-off; CHECK memakai φ SNAPSHOT tagihan (yang tercetak di
--      invoice). Bila keduanya berbeda dan domain lolos tetapi CHECK menolak, transaksi cut-off gagal →
--      dicoba ulang lalu DITAHAN (gagal tertutup, tidak pernah mengunci di bawah modal).
--      Baris lama: ditambahkan NOT VALID lalu VALIDATE (R-5). Sebelum deploy, jalankan di production:
--        SELECT count(*) FROM baris_invoice
--         WHERE ppn_faktor_penyebut IS NOT NULL AND harga_final_rp IS NOT NULL
--           AND NOT (harga_final_rp::numeric * ppn_faktor_penyebut
--                    > modal_cutoff_rp::numeric * ppn_faktor_pembilang);
--      (wajib 0; hasil > 0 = baris terkunci di bawah modal tanpa PPN → tinjauan manual, VALIDATE akan gagal).
--   2. Indeks parsial kandidat KPI COD mingguan (J-11, sumber individu T-053a): invoice INDIVIDU COD LUNAS
--      menurut `lunas_pada` (indeks yang ada, `invoice_individu_lunas_idx`, hanya untuk XENDIT).
-- Aritmetika numeric agar perkalian bigint tidak overflow. Tanpa angka bisnis.
-- `when` 0024 = 1797400000000 (> 0023). Tanpa snapshot meta (sama dengan 0012–0023).

-- 1. lantai harga final tanpa PPN ------------------------------------------------------------------------
ALTER TABLE "baris_invoice" ADD CONSTRAINT "baris_final_tanpa_ppn_di_atas_modal" CHECK (
  (ppn_faktor_pembilang IS NULL AND ppn_faktor_penyebut IS NULL)
  OR harga_final_rp IS NULL
  OR COALESCE(
    harga_final_rp::numeric * ppn_faktor_penyebut > modal_cutoff_rp::numeric * ppn_faktor_pembilang,
    false)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "baris_invoice" VALIDATE CONSTRAINT "baris_final_tanpa_ppn_di_atas_modal";
--> statement-breakpoint
ALTER TABLE "baris_invoice" ADD CONSTRAINT "baris_bersih_final_tanpa_ppn_tidak_di_bawah_modal" CHECK (
  (ppn_faktor_pembilang IS NULL AND ppn_faktor_penyebut IS NULL)
  OR nilai_bersih_final_rp IS NULL
  OR COALESCE(
    (nilai_bersih_final_rp::numeric
       - CASE WHEN qty_teralokasi > 0 THEN subsidi_ongkir_baris_rp ELSE 0 END) * ppn_faktor_penyebut
      >= modal_cutoff_rp::numeric * qty_teralokasi * ppn_faktor_pembilang,
    false)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "baris_invoice" VALIDATE CONSTRAINT "baris_bersih_final_tanpa_ppn_tidak_di_bawah_modal";
--> statement-breakpoint

-- 2. kandidat KPI COD mingguan ---------------------------------------------------------------------------
CREATE INDEX "invoice_individu_cod_lunas_idx" ON "invoice" USING btree ("lunas_pada")
  WHERE jenis_pesanan = 'INDIVIDU' AND metode_bayar = 'COD' AND status = 'LUNAS';
