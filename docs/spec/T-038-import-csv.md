# T-038 — Impor CSV produk

| | |
|---|---|
| Status | Siap review putaran 2 (branch `task/T-038-import-csv`; main dengan #59/#60 sudah di-merge ke branch) |
| Dasar | CLAUDE.md (aturan harga), keputusan.md #1, #6, #7, P-01, P-03, P-11, P-14, P-16, P-22, P-24, P-25, K-01, K-03, K-28, H6; `docs/spec/engine-harga.md` §8.2–§8.3 (kolom, format, TC-HE-40..44); T-003 "netralisasi CSV" |
| Bergantung | T-036 (pola panel, `cekProduk`, `tentukanIsiSatuan`), T-037 (domain harga `terapkanUbahHarga`/`nilaiPanelHarga`/`galatSimpanHarga`, pagar DB 0018 §4.1), T-039 (`verifikasiTotpTindakan`), T-025 (cache katalog) |
| Migrasi | **0019** `0019_impor_produk_t038.sql` (`when` 1796900000000). **Merge setelah #59 (T-040, 0017) dan #60 (T-037, 0018)**; branch dibuat dari `task/T-037-admin-harga` (berisi #59) |

## 1. Ruang lingkup

Panel admin **Produk → Impor CSV** (`/admin/impor`): unduh template, unggah berkas, pratinjau per baris (baru / ubah / tetap / galat + alasan), lalu konfirmasi (centang, alasan, kode authenticator). Satu baris = satu satuan jual. Isi massal harga (AH-11) dilakukan lewat jalur ini, dengan aturan yang sama persis dengan panel T-036/T-037.

**Agen tidak mengisi angka.** Template berisi contoh FIKTIF tanpa modal/harga/MOQ (baris `CONTOH-*` selalu ditolak). Sel kosong = nilai tersimpan **tidak berubah** (P-11); untuk produk/satuan baru = kosong → **tidak tayang**. Token `HAPUS` = kosongkan. Tidak ada salin otomatis antar level/satuan dan tidak ada nilai bawaan untuk angka bisnis.

## 2. Format berkas

Kolom (engine-harga §8.2): `sku_sumber`, `kode_satuan` (wajib di judul) · `nama`, `kategori`, `subkategori`, `isi`, `berat_gram`, `modal`, `alasan_timpaan`, `kedaluwarsa_timpaan`, `harga_individu` (= Harga Satuan, K-14), `harga_mitra_grosir`, `moq_grosir`, `harga_franchise`, `bebas_ppn`, `aktif` (opsional; kolom yang tidak ada = kosong untuk semua baris). Judul dinormalisasi (huruf kecil, spasi/strip → `_`); kolom tak dikenal/ganda ditolak.

| Kolom | Format | Catatan |
|---|---|---|
| `sku_sumber` | `[A-Za-z0-9][A-Za-z0-9._-]*`, maks 64 | Mode lokal: `sku.kode_sku` (huruf besar, sama dengan panel). Mode Gudang: `pemetaan_sku_sumber.sku_sumber_id`; SKU baru ditolak (`SKU_DARI_GUDANG`) |
| `kode_satuan` | `PCS_1`/`PCS_3`/`LUSIN`/`DUS`/`KOLI` | Ganda (`sku_sumber`+`kode_satuan`) → semua salinan ditolak |
| `nama`, `kategori`+`subkategori` | teks; kategori = kode atau nama | Wajib untuk produk baru. `cekProduk` T-036: kategori terlarang (P-24, juga bila teksnya saja yang terlarang) ditolak; kata mencurigakan di nama → tinjauan (tidak tayang) |
| `isi` | bulat | `tentukanIsiSatuan` (P-03). Satuan lama: tidak bisa diubah lewat impor (`ISI_TIDAK_BISA_DIUBAH`) |
| `berat_gram` | bulat 1–1.000.000 | Wajib untuk satuan baru |
| `modal` | `15000` / `Rp15.000` | K-01; pecahan → `MODAL_PECAHAN` (ditolak, tanpa pembulatan). Mode Gudang = timpaan (P-25) + `alasan_timpaan` wajib, `kedaluwarsa_timpaan` opsional (TTTT-BB-HH) |
| `harga_*` | `12,5%` / `12.5%` (maks 2 desimal) atau `Rp1.500` | Angka polos → `FORMAT_HARGA`; minus → `MARGIN_NEGATIF`; koma pada rupiah ditolak (H6) |
| `moq_grosir` | bulat ≥ 1 | P-05 |
| `bebas_ppn`, `aktif` | `ya`/`tidak` | `aktif` = `produk.aktif` |

### 2.1 Pembacaan aman (CWE-1236, CWE-400)

- Batas: 2 MB, 5.000 baris data **berisi** (rekaman yang semua selnya kosong, mis. `,,,`, tidak dihitung sehingga baris data di ujung berkas tidak pernah terpotong diam-diam; lebih dari batas → `BARIS_TERLALU_BANYAK`), 1.000 karakter per sel (batas keamanan, bukan angka bisnis; pilot: 3 berkas × 1.000 produk, keputusan #1).
- UTF-8 wajib (decoder `fatal`), BOM boleh dan dibuang; byte NUL = biner → ditolak.
- Pemisah `,` atau `;` dideteksi dari baris judul (di luar kutip). Kutip RFC 4180 ketat: kutip di tengah sel / teks setelah kutip penutup / kutip tidak ditutup → **seluruh berkas ditolak** (tidak ditebak).
- **Injeksi formula DITOLAK saat membaca** (bukan dinetralisasi diam-diam, IC-02): sel yang setelah spasi awal (termasuk spasi lebar penuh/NBSP) diawali `= + - @` atau `＝ ＋ － ＠`, atau diawali tab/CR → galat `SEL_FORMULA`, nilainya tidak dipakai. Pengecualian sempit: angka negatif polos di kolom angka/harga dilaporkan sebagai galat angka (tetap ditolak). Karakter kontrol/baris baru di dalam sel, U+2028/U+2029, dan karakter arah teks (bidi U+061C, U+200E/F, U+202A–U+202E, U+2066–U+2069; pemalsuan tampilan nama) → `SEL_KARAKTER_KONTROL`.
- Laporan galat yang diunduh dari panel memakai `selCsv` yang SAMA dengan T-039 (dipindah ke `@nekat/shared`, diekspor ulang dari domain, karena web tidak boleh mengimpor domain), netralisasi keluaran (`'` di depan sel berformula, kutip untuk `, ; " tab CR LF '`).

## 3. Validasi per baris (domain, tanpa aturan baru)

`packages/domain/src/admin/impor-csv.ts` (baca + urai) dan `impor-rencana.ts` (`rencanakanImpor`, murni).

1. Galat baris sendiri: format kolom, `BARIS_CONTOH`, `BARIS_GANDA`, izin (`IZIN_HARGA_DIPERLUKAN` bila kolom modal/harga/MOQ/bebas PPN terisi tanpa `harga.ubah`; `IZIN_PRODUK_DIPERLUKAN` bila kolom nama/kategori/isi/berat/aktif terisi tanpa `produk.ubah`), timpaan vs mode (`TIMPAAN_HANYA_GUDANG`, `ALASAN_TIMPAAN_WAJIB`, `TIMPAAN_TANPA_MODAL`), `SKU_DARI_GUDANG`.
2. Baris sah dikelompokkan **per produk**: nilai produk (nama, kategori, bebas PPN, aktif) harus sama antar baris (`KONFLIK_ANTAR_BARIS`); `cekProduk` (T-036); satuan baru `tentukanIsiSatuan` + berat wajib.
3. Harga: isian dibentuk seperti panel T-037 (KOSONG = isian tersimpan, HAPUS = null, NILAI = isian) lalu `terapkanUbahHarga` → `nilaiPanelHarga` → `galatSimpanHarga` atas keadaan akhir **seluruh** produk: harga > modal di semua level, pagar KETAT Satuan ≥ Mitra Grosir ≥ Franchise termasuk level belum aktif (AH-02), pagar kemasan P-14, `HARGA_PECAHAN` (H6/K-28, AH-04). Diperiksa hanya bila harga produk berubah (baris yang hanya mengubah berat/nama tidak diblokir data lama).
4. **Satu galat di kelompok → semua baris produk itu tidak diterapkan** (`BARIS_LAIN_GALAT`, IC-03), termasuk galat baris sendiri dari langkah 1 (baris bergalat tetap dikelompokkan per produk); produk lain tetap. Pesan yang menyebut nomor baris (`BARIS_GANDA`, `BARIS_LAIN_GALAT`) dibatasi 10 nomor + "dan N lainnya" (CWE-770: 5.000 baris ganda → respons < 2 MB).
5. Peringatan (sama dengan panel): peringatan engine baru, mulai/berhenti tayang, dampak promo baru, tinjauan kategori. Dikonfirmasi lewat centang + `tandaPratinjau`.
6. Aksi baris: `BARU` (satuan baru), `UBAH` (+ `kolomBerubah` dan `perubahan` sebelum → sesudah; nilai kolom harga/modal hanya dikirim ke pemegang `harga.ubah`), `TETAP`, `GALAT`; status tayang hasil engine.

`tanda` = susunan deterministik (nomor, aksi, kode galat, kode peringatan, kolom berubah, tayang) tanpa id/nominal; `tandaPratinjau` = SHA-256(hash berkas + tanda).

## 4. API (`/api/admin`, izin `produk.impor`)

| Metode | Rute | Isi |
|---|---|---|
| GET | `/impor-produk/template?pemisah=koma\|titik-koma` | `text/csv` (BOM, CRLF), unduhan; `titik-koma` untuk Excel id-ID |
| POST | `/impor-produk/pratinjau` | `{berkasBase64, namaBerkas?}` → `{hashBerkas, pemisah, adaBom, ringkas, baris[], bisaDiterapkan, tandaPratinjau, kunci, pernahDiterapkan}`; 422 `BERKAS_DITOLAK` + `galatBerkas[]` |
| POST | `/impor-produk/terapkan` | `{berkasBase64, namaBerkas?, hashBerkas, tandaPratinjau, kunci (uuid), alasan (3–500), kodeTotp}` → `{id, diulang, ringkasan}` |

Berkas dikirim base64 di JSON (lapis T-036 hanya menerima JSON; byte mentah → SHA-256 & cek UTF-8 di server). `bodyLimit` rute = base64 2 MB + 64 KB.

Lapis keamanan: warisan T-036 (sesi penuh ber-TOTP H9, CSRF, Origin/`Sec-Fetch-Site`, JSON saja, batas laju umum, RBAC) + batas laju impor per admin (bawaan 20/menit, 429 + `Retry-After`) + **TOTP ulang sekali pakai** (`verifikasiTotpTindakan`). Pra-cek sebelum TOTP dipakai: berkas = hash, kunci, tanda = pratinjau, ada perubahan.

Kode: 200 · 400 skema/base64 · 403 `TANPA_IZIN`/`CSRF_TIDAK_VALID`/`ORIGIN_DITOLAK`/`TOTP_TIDAK_VALID` · 409 `PRATINJAU_BERUBAH` (berkas atau data berubah sejak pratinjau; tidak ada yang ditulis) / `KUNCI_DIPAKAI` · 413 · 415 · 422 `BERKAS_DITOLAK` / `TIDAK_ADA_PERUBAHAN` · 429 · 503.

## 5. Penerapan (`packages/db/src/repo/impor-produk.ts`)

Mode: **satu transaksi, SAVEPOINT per produk** (engine-harga §8.2 + TC-HE-44: baris valid diterapkan dalam satu transaksi, baris rusak dilaporkan; T-037 §4.1 untuk lapis DB).

1. `pg_advisory_xact_lock` impor → semua konfirmasi impor berurutan.
2. Idempotensi: `impor_produk.kunci` sudah ada → berkas & admin sama: hasil tersimpan dikembalikan (`diulang: true`, tanpa efek, tanpa TOTP); beda → 409 `KUNCI_DIPAKAI`.
3. Kunci produk yang disentuh `FOR UPDATE` (urut id) + satuan jualnya; muat ulang konteks **di dalam transaksi**; susun ulang rencana; tanda ≠ pratinjau → 409 `PRATINJAU_BERUBAH` (rollback penuh). Dua konfirmasi berkunci beda untuk berkas sama: yang kedua melihat data hasil yang pertama → tanda beda → 409. Efek tepat sekali.
4. `SET CONSTRAINTS harga_level_pagar IMMEDIATE`, lalu per produk `SAVEPOINT`: produk/SKU/satuan baru (id dari rencana), berat, modal (MANUAL) / timpaan (cabut + sisip), harga: bila berubah, `DELETE` semua level satuan lalu **satu `INSERT … VALUES (…),(…)`** semua level; `satuan_jual` MOQ/tier/`tayang`/alasan (sama dengan T-037), antrean tinjauan KATEGORI, `log_admin harga_produk` sebelum/sesudah. Pelanggaran pagar DB (23514) atau bentrok unik (23505) → `ROLLBACK TO SAVEPOINT`, baris produk itu `DITOLAK_DB`, produk lain tetap.
5. `impor_produk` (append-only: kunci, hash, nama berkas, admin, alasan, ringkasan tanpa nominal) + `log_admin impor_produk` + `log_audit IMPOR_PRODUK_DITERAPKAN`. `riwayat_harga_level` terisi trigger 0018 dengan `admin_id` (`set_config('nekat.admin_id')`).
6. Setelah commit: cache katalog dikosongkan (kartu = detail langsung baru, AH-09).

Tagihan yang sudah terbit tidak tersentuh (snapshot `baris_invoice`, sama dengan T-037).

## 6. Migrasi 0019

`impor_produk` + indeks unik `kunci` + indeks `hash_berkas` + trigger append-only; izin `produk.impor` (owner & admin; seed juga). Expand-only; rollback maju: biarkan tabel, cabut izin dari peran. Pagar jurnal T-039 (`periksaJurnalMigrasi`) mewajibkan 0017 & 0018 ada lebih dulu → **merge setelah #59 dan #60**. Bila nomor berubah: ganti nomor & `when` 0019 menjadi berikutnya setelah migrasi terakhir di main.

## 7. UI (`/admin/impor`, menu "Impor CSV", izin `produk.impor`)

Kartu 1: unduh template (koma / titik koma untuk Excel), pilih berkas (cek 2 MB di klien; cincin fokus keyboard pada tombol pemilih, WCAG 2.4.7). Kartu 2: ringkasan (baris/baru/ubah/tetap/galat), info pemisah & BOM, banner "pernah diterapkan", saringan per aksi, tabel per baris (desktop) / kartu bertumpuk (< 600 px) dengan galat per kolom, kolom berubah, peringatan, alasan belum tayang; tampil maks 500 baris, laporan lengkap bisa diunduh (CSV aman). Kartu 2 menampilkan nilai sebelum → sesudah dan alasan belum tayang berbahasa Indonesia. Kartu 3: centang "sudah memeriksa", alasan, kode authenticator, tombol "Terapkan N baris"; 409 `PRATINJAU_BERUBAH`/`KUNCI_DIPAKAI` → tombol "Ulangi pratinjau". Hasil: judul sesuai (0 produk → "Tidak ada produk yang diterapkan"), ringkasan, daftar + unduhan baris `DITOLAK_DB`.

## 8. Tes

- Unit domain `impor-csv.test.ts`: BOM/tanpa BOM, `;`/`,`, kutip RFC 4180, kutip rusak, bukan UTF-8/biner/kosong/terlalu besar, judul, jumlah kolom, batas baris (5.000 diterima, 5.001 ditolak), 12 payload formula (termasuk spasi/lebar penuh/tab), TC-HE-40, modal, template; **fuzz** berbenih: 3.000 berkas acak + 2.000 mutasi byte (tidak pernah melempar, tidak ada sel berformula lolos) + 500 tulis-ulang berkutip.
- Unit domain `impor-rencana.test.ts`: produk baru kosong → tidak tayang, wajib isi, kategori terlarang, tinjauan nama, Gudang, P-11, HAPUS, pagar (≤ modal, urutan, Franchise nonaktif, kemasan, pecahan), atomik per produk, isi tidak berubah, konflik antar baris, ganda, izin harga, timpaan, tanda deterministik; **properti** 2.000 kombinasi acak: rencana yang lolos tidak pernah punya harga ≤ modal atau urutan salah.
- Unit API `apps/api/src/admin/impor.test.ts`: 503/401/403, CSRF, 413, base64 ketat, berkas/tanda beda → 409 **tanpa membuang kode TOTP**, kunci ulang, pemetaan galat repo, batas laju 429.
- Integrasi PG16 `apps/api/src/admin/impor.int.test.ts`: template; produk baru tanpa harga (tidak tayang, tanpa harga/modal tercipta, log, append-only); ulang kunci; kunci + berkas lain → 409; harga & modal lewat impor → tayang, riwayat harga ber-admin, katalog kartu = detail setelah cache dikosongkan; P-11; **pagar tidak bisa dilewati** (domain menolak; rencana dimanipulasi → trigger 0018 IMMEDIATE menolak produk itu saja lewat SAVEPOINT, produk lain masuk, log ikut rollback); **paralel** (HTTP dan repo: kunci sama → satu efek + satu ulangan; kunci beda → satu efek + 409); data berubah → 409; izin/TOTP salah/ulang/CSRF; log tersaring; formula & berkas rusak; **berkas besar 5.000 baris** (pratinjau + konfirmasi, ±5 dtk lokal).
- Web `apps/web/src/admin/impor.test.ts`: base64, saringan, laporan CSV aman.
- Screenshot Playwright desktop + mobile (API + PG16 nyata, data FIKTIF); tidak di-commit.

## 9. Ditunda / keputusan terbuka

IC-01..IC-09 di `project-specs/keputusan-terbuka.md`: mode atomik per produk, tolak formula, hash berkas sama, satuan dasar `pcs`, SKU baru = produk baru (tanpa varian), kolom `boleh_grup`/varian/deskripsi/gambar/barcode belum ada, stok tidak lewat impor, antrean `MODAL_PECAHAN` (K-01) vs tolak, izin harga terpisah.
