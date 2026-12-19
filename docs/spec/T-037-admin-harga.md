# T-037 — Panel admin "Harga & Margin"

| | |
|---|---|
| Status | Siap review (branch `task/T-037-admin-harga`, putaran 2: lapis DB 0018 + riwayat + P-22 ketat) |
| Dasar | CLAUDE.md (aturan harga), keputusan.md §6/§11–§15 (P-01, P-03, P-06, P-14, P-16, P-21, P-22, P-25, P-28, K-01, K-03, K-14, K-16, K-27, K-28, K-41, K-42, K-46, H6, H9), `docs/spec/engine-harga.md` §4, §8.1 |
| Bergantung | T-020 (engine harga), T-025 (katalog), T-032 (promo/β), T-036 (pola admin), T-039 (`verifikasiTotpTindakan`) |
| Migrasi | **0018** `0018_pagar_harga_t037.sql` (lihat §6) — merge **setelah T-040** (0017) |

## 1. Ruang lingkup

Panel untuk melihat dan mengubah, per produk (semua SKU & satuan jual):

- sel harga per level **Harga Satuan / Mitra Grosir (Belanja Bareng) / Franchise**: persen margin (maks 2 desimal) **atau** rupiah (P-01);
- MOQ Mitra Grosir (P-05), tier grup aktif per satuan (P-21), tanda **bebas PPN** produk (G-04);
- modal per satuan jual (mode `local`, K-01) atau **timpaan modal** (mode `gudang`, P-25/K-03: modal, catatan wajib, tanggal pengingat opsional, cabut).

**Agen tidak mengisi angka.** Semua isian kosong sampai admin mengisi. Kosong = `NULL`/baris `harga_level` dihapus, tidak pernah 0. Tidak ada salin otomatis antar level/satuan.

## 2. API (`/api/admin`, izin `harga.ubah`)

| Metode | Rute | Isi |
|---|---|---|
| GET | `/harga?cari&status=semua\|tidak_tayang\|kurang_lengkap\|tayang&halaman&perHalaman` | Daftar produk + status (dinilai engine), jumlah per status, kode alasan (tanpa nominal) |
| GET | `/harga/produk/:id` | Isian tersimpan + hasil engine per satuan/level + `versi` |
| POST | `/harga/produk/:id/pratinjau` | Hasil harga per level **sebelum simpan**, galat per isian, peringatan, perubahan tayang, dampak promo, `tandaKonfirmasi` |
| PUT | `/harga/produk/:id` | Simpan: `versiSebelum`, `alasan` (3–500), `kodeTotp`, `tandaKonfirmasi`, `bebasPpn?`, `satuan[]` |

Body `satuan[]`: `{ id, sel: { SATUAN, MITRA_GROSIR, FRANCHISE }, moqMitraGrosir, bolehGrup, modalRp?, timpaan? }`. Ketiga level **wajib dikirim** (null = kosong) agar "lupa kirim" tidak menjadi "kosong". Rupiah: integer > 0 (pecahan → 400, tidak dibulatkan). Persen: format diperiksa domain (`FORMAT_PERSEN` per isian).

Lapis keamanan (warisan T-036): sesi penuh ber-TOTP (H9), CSRF untuk POST/PUT, Origin/`Sec-Fetch-Site`, JSON saja, batas laju, RBAC per rute. Tambahan T-037:

- **TOTP ulang sekali pakai** per simpan (`verifikasiTotpTindakan`, sama persis dengan T-039: jatah percobaan & penguncian login, satu langkah hanya diterima sekali).
- Pra-cek (produk ada, versi sama, tanpa galat, ada perubahan, konfirmasi cocok) dilakukan **sebelum** TOTP dipakai, sehingga kode tidak terbuang karena isian salah.
- `/log`: entri `harga_produk` (memuat modal & margin) hanya terbaca pemegang `harga.ubah`.

`TIDAK_ADA_PERUBAHAN` diperiksa di pra-cek (sebelum kode TOTP dipakai) dan diulang di transaksi.

Kode respons simpan: 200 `{versi}` · 400 skema · 403 `TANPA_IZIN`/`CSRF_TIDAK_VALID`/`ORIGIN_DITOLAK`/`TOTP_TIDAK_VALID` · 404 · 409 `KONFLIK` · 422 `DITOLAK` (+`galat[]`) / `PERLU_KONFIRMASI` (+`peringatan`, `perubahanTayang`, `dampakPromo`, `tandaKonfirmasi`) / `TIDAK_ADA_PERUBAHAN` · 503 belum dikonfigurasi.

## 3. Validasi (engine T-020, domain `packages/domain/src/admin/harga.ts`)

Penilaian per SKU dengan `hitungHargaProduk` + `selDariBarisHarga` + `tampilanHargaKatalog` — fungsi yang **sama** dengan katalog, sehingga pratinjau = kartu = detail (PG-6). Status tayang juga memeriksa hal yang disaring katalog: produk nonaktif, SKU nonaktif, kategori nonaktif/terlarang/>2 tingkat.

| Menolak simpan (`KODE_TOLAK_SIMPAN`) | Tidak menolak (produk boleh disimpan tidak tayang) |
|---|---|
| `MARGIN_NEGATIF`, `MARGIN_NOL`, `HARGA_DI_BAWAH_MODAL` (≥ modal, P-16, K-41; berlaku untuk **semua** level termasuk Franchise) | `SEL_KOSONG`, `MODAL_KOSONG` (field kosong = belum diisi) |
| `PAGAR_LEVEL_DILANGGAR` (P-22, sama besar boleh K-14) dan `PAGAR_LEVEL_NONAKTIF` (P-22 ketat: level belum aktif pun ditolak, AH-02), `PAGAR_KEMASAN_DILANGGAR` (P-14) | `PPN_BELUM_DIKONFIGURASI` (K-46), `KATEGORI_DILARANG`, `PERLU_TINJAUAN_KATEGORI` |
| `HARGA_PECAHAN` (H6/K-28: saran "isi harga Rupiah"), `FORMAT_*`, `MODAL_*` tidak valid, `ANGKA_OVERFLOW` | `MODAL_KEDALUWARSA`, `KONFIGURASI_TIDAK_VALID` |

Tambahan: modal kosong + dua isian sejenis (RUPIAH vs RUPIAH, PERSEN vs PERSEN) yang melanggar urutan tetap ditolak di semua level (urutannya tidak bergantung modal), sama dengan lapis DB §4.1.

**Wajib konfirmasi** (tanda deterministik `tandaKonfirmasi`; klien mengirim balik tanda yang dilihatnya, beda → 422 `PERLU_KONFIRMASI`): peringatan engine yang BARU muncul (`MARKUP_DI_ATAS_BATAS`, `MOQ_TIDAK_VALID`, pagar kemasan level nonaktif), **perubahan status tayang** (mulai/berhenti tayang), dan **dampak promo baru** (aturan diskon aktif menjadi DIBATASI/TERBLOKIR oleh pagar β, PG-3). Promo tidak pernah menembus β karena dibatasi saat tagihan (T-032); panel hanya memperingatkan. Yang dikonfirmasi tercatat di `log_admin.sesudah.dikonfirmasi`. Info K-27 (Mitra Grosir kosong) hanya ditampilkan.

## 4. Penyimpanan (`packages/db/src/repo/admin-harga.ts`)

Satu transaksi: `produk` FOR UPDATE → cek `versi` → semua `satuan_jual` produk FOR UPDATE (urut id) → muat ulang data **di dalam transaksi** → validasi domain ulang (modal bisa berubah sejak pra-cek) → tulis `harga_level` (insert/update/delete), `modal_satuan_jual` (MANUAL, mode lokal), `modal_timpaan` (cabut lama + sisip baru), `satuan_jual` (MOQ, tier grup, `tayang`, `alasan_tidak_tayang`), `produk.bebas_ppn` → `log_admin` (`entitas_jenis = harga_produk`, sebelum/sesudah, alasan, ip_hmac) + `log_audit` (`HARGA_PRODUK_DIUBAH`, sebelum/sesudah). Simpan tanpa perubahan → `TIDAK_ADA_PERUBAHAN`.

`versi` = md5 atas `produk.diubah_pada` + (id, `diubah_pada`) semua satuan jual & baris harga + id timpaan aktif. Hapus-lalu-isi ulang sel menghasilkan id baris baru (tahan ABA). Snapshot modal Gudang sengaja **tidak** masuk versi (job sinkron menyentuhnya tiap putaran) — modal selalu dibaca ulang di transaksi.

**Tagihan yang sudah terbit tidak berubah**: `baris_invoice` menyimpan snapshot `harga_dibayar_rp`/`modal_snapshot_rp`/`versi_harga` (P-08/K-15, P-19); repo ini tidak menulis tabel invoice. Dibuktikan `packages/db/src/admin-harga.int.test.ts`.

Setelah simpan, API mengosongkan cache snapshot katalog (`LayananKatalog.kosongkanCache`) agar kartu & detail langsung memakai harga baru. Kartu dan detail membaca snapshot yang sama, jadi keduanya selalu sama (PG-6). Instance API lain basi paling lama umur cache (bawaan 10 dtk); penerbitan tagihan selalu membaca tanpa cache (T-033b), sehingga tagihan tidak pernah memakai harga basi (AH-09).

### 4.1 Lapis DB (migrasi 0018)

- **Constraint trigger `harga_level_pagar`** (`AFTER INSERT OR UPDATE ON harga_level`, `DEFERRABLE INITIALLY DEFERRED`): saat commit, untuk satuan jual yang disentuh, memeriksa keadaan akhir:
  - harga RUPIAH **>** modal efektif (timpaan aktif, lalu `modal_satuan_jual.modal_rp`) → `23514` constraint `harga_level_di_atas_modal`;
  - urutan Satuan ≥ Mitra Grosir ≥ Franchise untuk **semua** level (dua PERSEN dibandingkan persennya, dua RUPIAH rupiahnya, campuran dengan modal efektif tanpa pembulatan) → `23514` constraint `harga_level_pagar_urutan`.
  Karena diperiksa saat commit, satu transaksi boleh menulis level dalam urutan apa pun. PPN, pecahan, dan pagar kemasan tetap di domain. Perubahan modal (sinkron Gudang, timpaan) tidak diblokir: engine menutup produk (gagal tertutup), bukan job yang gagal (AH-01).
- Transaksi panel menjalankan `SET CONSTRAINTS harga_level_pagar IMMEDIATE` sebelum menulis log, sehingga pelanggaran (bila domain terlewati) menjadi 422 `DITOLAK` dengan `galat[]` per satuan jual (`satuanJualId`, `level`, kode `HARGA_DI_BAWAH_MODAL`/`PAGAR_LEVEL_DILANGGAR`), bukan galat commit 500.
- **Wajib untuk penulis lain (import CSV T-038):** pemeriksaan berjalan saat COMMIT, jadi pelanggaran satu baris menggagalkan seluruh transaksi di akhir. Import yang memakai SAVEPOINT per baris (agar baris salah dilaporkan dan baris lain tetap masuk) WAJIB menjalankan `SET CONSTRAINTS harga_level_pagar IMMEDIATE` (sekali di awal transaksi, atau sebelum `RELEASE SAVEPOINT` tiap baris) supaya pelanggaran muncul di baris itu dan bisa di-`ROLLBACK TO SAVEPOINT`. Dengan IMMEDIATE, urutan tulis level dalam satu baris harus sudah sah di setiap pernyataan (tulis semua level satu satuan jual dalam satu `INSERT … VALUES (…), (…)` atau hapus dulu lalu sisipkan).
- **CWE-426:** ketiga fungsi 0018 memakai `SET search_path = pg_catalog, public, pg_temp` (pg_temp eksplisit di akhir), sehingga TEMP TABLE penyamar (`modal_timpaan`, `riwayat_harga_level`) tidak dipakai; diuji di tes integrasi. Fungsi lama: usulan T-045 (AH-12).
- **`riwayat_harga_level`**: trigger `harga_level_riwayat` mencatat setiap INSERT/UPDATE (yang mengubah nilai)/DELETE `harga_level` dari jalur mana pun (lama/baru, `txid`, `admin_id` dari `set_config('nekat.admin_id', …, true)` yang dipasang transaksi panel; kosong bila di luar panel). Tabel append-only (`tolak_ubah_append_only`, seperti `tarif_armada` T-031).

## 5. UI (`/admin/harga`, `/admin/harga/:id`)

Daftar: filter Tidak tayang (bawaan) / Kurang lengkap / Tayang / Semua dengan jumlah, cari, lencana alasan. Form: per SKU → kartu per satuan (modal atau modal Gudang + timpaan, MOQ, tier grup, tabel level: jenis Rp/% + nilai + hasil harga/margin/markup), harga kartu & detail + hemat Belanja Bareng, galat per isian (aria-invalid + pesan), banner PPN (K-46). Tombol Simpan aktif hanya setelah pratinjau terbaru tanpa galat dan konfirmasi dicentang bila ada peringatan/perubahan tayang. Validasi klien (rupiah bulat, persen maks 2 desimal) hanya kenyamanan; server tetap memeriksa ulang.

## 6. Migrasi & urutan merge

`0018_pagar_harga_t037.sql` (`when` 1796800000000), expand-only: dua fungsi + constraint trigger, tabel `riwayat_harga_level` + indeks + trigger append-only. Tanpa snapshot meta (sama dengan 0012–0017). Izin `harga.ubah` sudah ada di seed T-013 (owner & admin).

**Urutan**: 0017 dipakai T-040 (`task/T-040-picking-daftar-antar`). Pagar jurnal T-039 (`periksaJurnalMigrasi`: idx berurutan, `when` naik ketat) mewajibkan 0017 ada sebelum 0018, jadi branch ini **memuat merge T-040** dan PR T-037 **di-merge setelah PR T-040**. Bila T-040 batal/berubah nomor: ganti nomor & `when` 0018 menjadi berikutnya setelah migrasi terakhir di main.

Pengembalian (rollback) maju: `DROP TRIGGER harga_level_pagar ON harga_level` menonaktifkan lapis DB tanpa menyentuh data; riwayat dibiarkan.

#58 (T-039) dan T-040 sudah di-merge ke branch ini (konflik `rute.ts` impor & `keputusan-terbuka.md` diselesaikan dengan mempertahankan kedua sisi).

## 7. Tes

- Unit domain `packages/domain/src/admin/harga.test.ts`: kosong → tidak tayang, ≥ modal semua level, pagar level (termasuk level belum aktif) / kemasan, H6/K-28, PPN, mode modal/timpaan, pratinjau = `susunKatalog` (kartu = detail), konfirmasi, dampak promo; **tes properti** (PRNG berbenih, 2.000 kombinasi acak modal/isian): simpan yang lolos tidak pernah punya harga ≤ modal dan selalu urut, harga kartu > modal.
- Unit API `apps/api/src/admin/harga.test.ts`: 401/403 izin, CSRF, origin, TOTP salah/dipakai ulang, 409, 422 galat/konfirmasi, 503.
- Integrasi PG16 `packages/db/src/admin-harga.int.test.ts` (tagihan terbit tidak berubah, race → satu KONFLIK, CHECK DB, timpaan, log; **lapis DB 0018**: ≤ modal & urutan ditolak walau domain dilewati, diperiksa saat commit, perubahan modal tidak diblokir, repo memetakan pelanggaran DB ke galat per satuan jual, riwayat tercatat + append-only) dan `apps/api/src/admin/harga.int.test.ts` (alur HTTP penuh, katalog kartu = detail = pratinjau setelah simpan, race dua admin → 200/409, bypass izin/TOTP/CSRF, log tersaring).
- Screenshot Playwright desktop + mobile terhadap API + PG16 nyata dengan data FIKTIF (daftar per status, form kosong, pratinjau galat, Franchise > Mitra ditolak, konfirmasi tayang, tersimpan); tidak di-commit.
- Web `apps/web/src/admin/harga.test.ts`: parsing isian (kosong ≠ 0, tanpa pembulatan), badan per mode.

## 8. Ditunda

Lihat AH-01..AH-12 di `project-specs/keputusan-terbuka.md`: input PPN (K-46, AH-07), izin baca terpisah (AH-08), invalidasi cache lintas instance (AH-09), cache `harga_terhitung` & skala daftar (AH-10), salin/massal (AH-11).
