# T-052c — Pesanan individu masuk picking & daftar antar

| Atribut | Nilai |
|---|---|
| Task | T-052c (bagian T-052), branch `task/T-052c-individu-ke-picking` dari `origin/main` 995059d (#67, #69 sudah di-merge) |
| Penyusun | Backend Architect (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Sumber wajib | `docs/flow/pembayaran.md` §3.5, §10.2.5, §10.3, §12.4; `docs/spec/T-040-picking-daftar-antar.md`; `docs/spec/T-041-laporan-harian.md`; `docs/spec/T-009-kontrak-inventory-source.md` §2, §5; T-051 (migrasi 0022) |
| Migrasi | `0023_individu_picking_t052c.sql` (expand-only; `when` 1797300000000) |

Tidak ada angka bisnis baru, tidak ada perubahan harga atau uang. Tidak ada kunci konfigurasi baru.

## 1. Alur

```
T-051 terbit COD ── outbox COD_DITERBITKAN  cod-terbit:{invoice}
T-030 webhook / I2 saldo ── invoice INDIVIDU XENDIT → LUNAS
        │
job pengiriman-individu-siap (tiap menit, antrean singleton)
   1. konsumen COD_DITERBITKAN  ┐
   2. sapuan Xendit LUNAS        ├─ siapkanPickingIndividuDalamTx: invoice FOR SHARE → outbox PICKING
                                 ┘   picking:{invoice}:v1 (invoice_id, kirim_setelah = max(cut-off slot, sekarang))
   3. picking individu MENUNGGU yang pesanannya batal → KEDALUWARSA (tidak dikirim)
        │
job inventori-kirim-picking (T-019, sama dengan grup) ── InventorySource.kirimPermintaanPicking
        │  DITERIMA / DUPLIKAT → satu transaksi: reservasi_stok invoice FOR UPDATE → invoice FOR SHARE
        │  → outbox TERKIRIM → paket DIKEMAS (invoice_id, nomor 1, slot & tujuan pesanan_individu)
        │  → reservasi AKTIF → TERPAKAI
job pengiriman-daftar-antar (J-08) ── paket grup + individu di slot yang sama, satu versi
Panel admin ── detail slot: picking & paket berjenis GRUP/INDIVIDU; unduh antar: kolom bayar_tunai_rp
```

Keputusan siap diproses (`keputusanSiapIndividu`): COD DITERBITKAN/LUNAS → siap; Xendit LUNAS → siap; Xendit DITERBITKAN → tunggu; selain itu dilewati.

## 2. Idempotensi & kunci

- Kunci outbox deterministik `picking:{invoice_id}:v1` (UK outbox). Event `cod-terbit:` ditandai TERKIRIM / KEDALUWARSA dengan update bersyarat `status = 'MENUNGGU'`. Konsumen paralel (dites ×4) → satu picking.
- Paket: `paket_invoice_uk` + `ON CONFLICT DO NOTHING`; penandaan TERKIRIM hanya oleh pemegang klaim (`milikKlaim` T-019).
- Urutan kunci mengikuti pembayaran.md §3.5 (pesanan individu: invoice → …) dan sama dengan pembatalan COD (`reservasi_stok` → invoice), jadi pembatalan dan penandaan picking tidak saling mengunci mati.

## 2a. Putaran perbaikan 1 (Code Review / Security Audit)

- **TOCTOU (CWE-367):** `klaim` outbox picking hanya mengambil picking individu yang invoicenya masih siap (COD DITERBITKAN/LUNAS, Xendit LUNAS). `hentikanPickingBatal` menghentikan SEMUA picking individu MENUNGGU yang pesanannya batal, termasuk yang sedang menunggu retry.
- **Trigger `paket_individu`:** juga mewajibkan pesanan masih siap (status di atas).
- **Pil racun:** dilewati karena status (`STATUS_*`) → event KEDALUWARSA (wajar). Dilewati karena data rusak (pesanan/slot hilang, tanpa barang) atau slot lewat → event GAGAL + tinjauan `PICKING_GAGAL` (entitas invoice) + alert `PESANAN_INDIVIDU_PERLU_TINJAUAN`. Galat tak terduga berulang: setelah `MAKS_GALAT_SIAP_INDIVIDU` (10, teknis) → GAGAL + tinjauan + alert. Sapuan melewati invoice yang punya tinjauan `PICKING_GAGAL`.
- **Sapuan dibatasi:** `lunas_pada` dalam `JENDELA_SAPUAN_LUNAS_HARI` (30 hari, teknis; indeks parsial).
- **Backfill:** slot antar sudah berakhir dan belum ada picking → tidak dipicking; masuk tinjauan (`SLOT_SUDAH_LEWAT`).
- **Web:** lembar cetak daftar antar, tabel paket, dan tabel stop menampilkan "Bayar tunai Rp…" (`teksBayarTunai` disalin di `apps/web/src/admin/pengiriman.ts`, ADR-0001, dites sama). Baris picking individu berlabel "Pesanan individu NKT-… · status tagihan". Tipe web memuat `jenis`, `invoiceId`, `grupId` nullable, `bayarTunaiRp`.

## 3. Kontrak Gudang (T-009)

Kontrak `PermintaanPicking` hanya mengenal `grupId` dan `anggotaId`. Pesanan individu dikirim sebagai grup beranggota satu: `grupId` = `anggotaId` = `invoice_id` (UUID, tanpa PII, tanpa field `pesananId`). Nama field ini untuk Gudang = keputusan terbuka IND-01.

## 4. Migrasi 0023 (expand-only)

- `paket.invoice_id` (FK invoice). `grup_id`/`peserta_id` boleh NULL tepat untuk paket individu: CHECK `paket_sumber` (tepat satu sumber; individu → nomor 1). UK parsial `paket_invoice_uk`. Trigger INSERT `paket_individu`: invoice wajib INDIVIDU dan slot/cara kirim/drop point sama dengan `pesanan_individu`, status awal DIKEMAS. Fungsi `cek_paket_status_maju` diganti: `invoice_id` ikut identitas tetap.
- `outbox.invoice_id` (FK invoice) + CHECK `outbox_satu_induk` (tidak menunjuk grup dan invoice sekaligus) + indeks parsial.
- Indeks parsial `invoice_individu_lunas_idx` untuk sapuan.

## 5. Daftar antar & panel

- Kode paket individu = nomor tagihan (`NKT-…`). Paket individu DIKEMAS yang pesanannya batal tidak masuk versi baru; yang sudah berangkat tetap tercatat.
- `bayarTunaiRp` (detail paket, stop, unduhan dengan/tanpa kontak; kolom CSV `bayar_tunai_rp`): hanya COD DITERBITKAN dengan sisa > 0, hanya jumlah (tanpa saldo/total). Teks lembar kurir: `teksBayarTunai` → "Bayar tunai Rp125.000".
- Kontak paket individu antar rumah dibaca dari `pesanan_individu.alamat_snapshot` + akun, dengan aturan sama dengan paket grup (izin `pii.lihat` + TOTP; drop point = nama samaran).
- Status kirim paket individu: transisi & TOTP sama dengan paket grup; urutan kunci invoice FOR SHARE → paket; tanpa peserta/G13, tanpa WA, tanpa uang. Paket COD tidak memakai "antar gagal → drop point" (O-11): gagal antar COD dicatat lewat menu COD (§10.3).
- Alert `PICKING_BELUM_TERKIRIM` juga untuk picking individu (`refJenis = invoice`).

## 6. Perbaikan terkait

- CO-06 (`klaimStokGrupLain`, cut-off grup): reservasi AKTIF pesanan individu sebelumnya terlewat (JOIN grup) sehingga cut-off grup bisa mengalokasikan stok yang sudah dipesan pembeli individu. Kini ikut diklaim sampai picking individunya diterima.

## 7. Laporan harian (T-041)

Tanpa menaikkan `versi` (field baru opsional; laporan lama tidak diubah; trigger snapshot tetap): `hitungan.pesanan.individu = {lunas, codTerbit, selesai}` dan `hitungan.operasional.codLewatSlot` (invoice COD masih DITERBITKAN yang slotnya berakhir sebelum akhir D, pembayaran.md §10.3). `pesananLunas`, `pembeliUnik`, `pesananSelesai` dan WA-30 tetap definisi grup §3.2 agar sebanding antar tanggal (`tagihanLunas` sudah mencakup invoice individu sejak T-051). `biayaKirimPerOrder` tetap BELUM_TERSEDIA (PK-14).

## 8. Tes

| Tes | Berkas |
|---|---|
| Unit domain (6) | `packages/domain/src/pengiriman/individu.test.ts` |
| Unit laporan (field individu opsional) | `packages/domain/src/laporan/laporan-harian.test.ts` |
| Unit job (alert invoice, putaran siap) | `apps/worker/src/pengiriman/jobs.test.ts` |
| Integrasi PG16 (8) | `apps/worker/src/pengiriman/individu.int.test.ts`: COD + Xendit → picking (×4 paralel), tunggu cut-off, LocalInventory → paket + reservasi TERPAKAI, Xendit lunas belakangan; daftar antar campur grup + individu, bayar tunai, kontak dari salinan alamat; status kirim (IDOR, hanya maju, COD tanpa antar gagal, tanpa WA/uang); batal → dilewati / KEDALUWARSA; alert & payload rusak → GAGAL + tinjauan; guard DB; laporan; CO-06 |

## 9. Keputusan terbuka (usulan default, belum ditulis ke `keputusan-terbuka.md`)

| Kode | Pertanyaan | Default yang dibangun |
|---|---|---|
| IND-01 | Penamaan pesanan individu di kontrak Gudang (T-009 v0.5: field `jenis`/`pesananId`?) | grup beranggota satu, `grupId` = `anggotaId` = invoice |
| IND-02 | Picking individu dikirim segera atau ikut gelombang cut-off slot? | ikut cut-off slot (lunas setelah cut-off → segera) |
| IND-03 | Siapa boleh melihat jumlah tunai COD di daftar antar? | semua yang punya `pengiriman.lihat`, hanya jumlah |
| IND-04 | Jadwal ulang COD gagal antar vs status paket (tidak ada DIKIRIM → DIKEMAS) | paket tetap DIKIRIM; antar gagal → drop point ditolak untuk COD |
| IND-05 | Barang kembali setelah COD ditolak / batal setelah dipicking (status paket "kembali", stok) | tidak dimodelkan; reservasi tetap TERPAKAI, audit saja |
| IND-06 | WA status kirim (WA-12/13/14) untuk pesanan individu | tidak dikirim (bagian WA pesanan individu T-052) |
| IND-07 | WA-30 "{{3}} pesanan" mencakup pesanan individu? | belum; angka individu hanya di panel |
| IND-08 | Slot dibatalkan (F-21) dengan pesanan individu di dalamnya | belum ditangani |
