# ADR-0002: Multi-gudang — gudang sebagai dimensi kelas satu

## Status

**Diusulkan** — 28 Des 2026 oleh agen Software Architect (T-077, branch `task/T-077-spec-multi-gudang`).
Menunggu review Code Reviewer dan persetujuan pemilik squad Build & QA (Joseph). Butir yang butuh keputusan manusia
ada di `docs/spec/T-077-multi-gudang.md` §10 (MG-01–MG-13); ADR ini tidak memutuskan hal bisnis.

Dasar: `project-specs/fase-2.md` area B (B-1–B-6), `keputusan-terbuka.md` F2-06 – F2-11, Z-01 – Z-03, IG-03, F-20, O-02,
CD-06, CK-04, IC-06, PK-05; ADR-0001 §3.2 dan §4.1; `docs/flow/pembayaran.md` §3 butir 5 (urutan kunci global).
Spesifikasi build: `docs/spec/T-077-multi-gudang.md` (T-078, T-079, T-080).

ADR ini **tidak** memuat harga, margin, tarif, kapasitas armada, atau angka bisnis lain. Harga dan modal tetap global (F2-06).

---

## 1. Konteks

### 1.1 Yang sudah ada

Model data Fase 1 sejak T-004 sudah memakai `gudang` sebagai entitas: `zona.gudang_id`, `drop_point.gudang_id`,
`stok_lokasi (sku_id, gudang_id)`, `reservasi_stok.gudang_id` (FK komposit ke `stok_lokasi`), `grup.gudang_id`, dan
`pesanan_individu.gudang_id` (tidak bisa diubah, trigger 0022/0030). Checkout, cut-off (J-05), dan picking membaca
gudang dari grup/pesanan, dan `lokasiId` dipetakan ke `gudang.kode_konfig` di tepi adapter (IG-03). Fixture E2E
bahkan memakai banyak gudang CABANG untuk isolasi antar tes.

### 1.2 Masalah

Fase 1 hanya berjalan dan diuji dengan **satu** gudang. Pemetaan kode (`docs/spec/T-077-multi-gudang.md` §2) menemukan
20 asumsi satu gudang (S-01–S-20). Yang paling berisiko:

- **S-02:** `lokasiKeSumber` hanya memetakan gudang `aktif`. Bila gudang dinonaktifkan paksa (Z-03 `--paksa`) saat
  masih ada grup, `konfirmasiStok` di cut-off menganggap lokasi tidak dikenal. Akibatnya stok dibaca 0, alokasi menjadi 0,
  dan semua peserta di-refund. Picking juga ditolak.
- **S-01:** sinkron stok berhenti untuk **semua** cabang berikutnya bila satu cabang gagal (`break stok`). Ini melanggar
  B-2: kegagalan satu gudang tidak boleh berdampak ke gudang lain.
- **S-03/S-04:** katalog memetakan zona ke gudang dari berkas config di memori, bukan dari DB. Bila config sudah diubah
  tetapi sinkron ditolak (Z-03), katalog dan `buatGrup` membaca gudang yang berbeda.
- **S-06/S-07/S-08:** zona yang pindah gudang punya celah TOCTOU (Time-Of-Check to Time-Of-Use). Sinkron membaca
  "pemakaian" tanpa kunci, `buatGrup` membaca `zona.gudang_id` tanpa kunci, dan `grup.gudang_id` masih bisa di-UPDATE.
- **S-09/S-10/S-12:** daftar antar, paket, dan RBAC admin tidak punya dimensi gudang, sehingga peran
  `operasional_gudang` (F2-09) belum bisa ditegakkan.

### 1.3 Kekuatan yang menentukan

1. **Tidak ada oversell lintas gudang:** stok gudang lain tidak pernah dipakai (T-009 tes 11, F-20, F2-07).
2. **Uang tidak boleh bergerak karena perubahan konfigurasi** (pembayaran.md §3 butir 9–10): memindah zona atau
   menonaktifkan gudang tidak boleh memicu refund massal diam-diam.
3. **Expand-only:** instalasi satu gudang tetap berperilaku sama persis setelah migrasi (regresi = 0).
4. **Tim kecil:** satu database, satu worker, dan satu deploy, tanpa layanan baru.
5. **Reversibel:** multi-gudang bisa dimatikan lagi tanpa migrasi mundur (F2-30: di balik pagar mati bawaan).

---

## 2. Keputusan

### K1. Dua konsep gudang yang dipisah tegas

| Konsep | Kolom | Sifat | Dipakai untuk |
|---|---|---|---|
| **Gudang penerima zona** | `zona.gudang_id` (dan `drop_point.gudang_id`, selalu sama, Z-02) | Bisa berubah lewat sinkron config (Z-01/Z-03) | Pesanan **baru**: katalog, buat grup, pesanan individu, pratinjau ongkir, pembuatan slot, perencanaan kapasitas armada |
| **Gudang pemenuhan** | `grup.gudang_id`, `pesanan_individu.gudang_id`, `reservasi_stok.gudang_id`, `paket.gudang_id` (baru), `daftar_antar.gudang_id` (baru) | **Tidak berubah** setelah baris dibuat (trigger DB) | Semua pekerjaan yang sudah menempel: stok checkout, reservasi, cut-off, picking, stok keluar, daftar antar, ongkir tagihan, cakupan admin, laporan |

Aturannya: **pekerjaan yang sudah menempel tidak pernah berpindah gudang**. Zona yang pindah gudang hanya mengubah
pesanan berikutnya. Grup lama diselesaikan oleh gudang pemenuhannya (MG-01 untuk grup yang belum terbit tagihan).

### K2. `aktif` mengatur penerimaan pesanan baru, bukan identitas

`gudang.kode_konfig` adalah identitas tetap. Pemetaan lokasi ke sumber (`lokasiKeSumber`) berlaku untuk **setiap**
gudang yang ada, aktif atau tidak, sehingga cut-off dan picking grup yang sudah menempel tetap memakai stok nyata.
`aktif = false` hanya menutup pesanan baru: zona tidak boleh menunjuk gudang nonaktif (validasi config), dan buat grup,
gabung grup, serta terbit tagihan baru ditolak dengan `GUDANG_NONAKTIF` (MG-02). Gudang nonaktif yang masih punya
pekerjaan berjalan tetap ikut disinkron sampai pekerjaannya selesai.

### K3. Katalog dan transaksi membaca pemetaan zona → gudang dari DB

Berkas config tetap satu-satunya sumber koordinat dan radius (M7). Pemetaan zona → gudang untuk stok katalog memakai
`zona.gudang_id` di DB, yaitu hasil sinkron terakhir yang diterima. Bila sesi punya tepat satu grup berjalan di zona itu,
katalog memakai `grup.gudang_id`, agar stok dan harga di kartu sama dengan checkout.

### K4. Cakupan admin per gudang sebagai lapis akses kedua, ditolak bawaan

- Tabel baru `admin_gudang (admin_id, gudang_id)`. Admin berperan `operasional_gudang` = cakupan **TERBATAS** pada
  baris-baris itu. Peran ini eksklusif (MG-04), dan nol baris berarti tidak ada akses. Admin lain = cakupan **SEMUA**.
- Setiap rute admin di inventaris M10 diberi kelas `cakupan: GLOBAL | GUDANG | DIRI`. Admin TERBATAS yang membuka rute
  GLOBAL mendapat 403 `TANPA_IZIN`, apa pun izinnya. Ini lapis kedua bila seed izin keliru.
- Rute GUDANG menurunkan gudang dari sumber daya yang **tidak berubah** (`paket.gudang_id`, `grup.gudang_id`,
  `pesanan_individu.gudang_id`, `stok_lokasi.gudang_id`). Gudang di luar cakupan → 404 yang **identik** dengan id yang
  tidak ada (pola IDOR M10).
- Cakupan dibaca ulang setiap permintaan, sama seperti izin (`admin-auth.ts`), sehingga pencabutan langsung berlaku.

### K5. Daftar antar per (slot × gudang), versi tetap per slot

`daftar_antar.gudang_id` ditambahkan. **Versi tetap berurutan per slot** (UK lama `(slot_kirim_id, versi)`
dipertahankan, tanpa DROP). Versi terbaru per gudang = versi tertinggi untuk `(slot, gudang)`. Kunci advisory
`daftar-antar:{slot}` tetap satu per slot. Penyusunan muatan (FFD, PK-05) berjalan per gudang dengan armada gudang itu
(`armada_gudang`, B-5).

### K6. Harga & modal tetap global

Tidak ada kolom harga, modal, margin, atau promo per gudang (F2-06). `getHargaModal` tetap tanpa lokasi. Pagar harga
(CLAUDE.md) tidak berubah. Engine harga tidak menerima `gudang_id`.

### K7. Pagar aktivasi (F2-30)

Env `MULTI_GUDANG_AKTIF`, bawaan `false`. Selama bernilai false, sinkron lokasi menolak config yang menghasilkan lebih
dari satu gudang aktif. Ini konflik keras: tidak bisa dipaksa dengan `--paksa`. Tes dan E2E menyalakannya. Kode yang
berlingkup gudang selalu aktif, dan dengan satu gudang perilakunya sama dengan Fase 1. Menyalakan di production: MG-09.

---

## 3. Alternatif yang dipertimbangkan

| # | Opsi | Untung | Rugi | Putusan |
|---|---|---|---|---|
| A | **Gudang pemenuhan tidak berubah + gudang penerima zona dari config** (dipilih) | Uang & stok tidak pernah bergerak karena config; cukup kolom + trigger; satu gudang = perilaku lama | Satu slot bisa memuat grup dari dua gudang setelah zona pindah → daftar antar wajib dipartisi per gudang | **Dipilih** |
| B | Gudang selalu diturunkan dari `zona.gudang_id` saat ini (tanpa snapshot) | Paling sederhana di query | Zona pindah gudang memindah reservasi/picking/ongkir yang sudah terbayar ke gudang lain tanpa stok → oversell atau refund massal; melanggar F-20 | Ditolak |
| C | Zona pindah gudang memindah juga semua grup terbuka (re-point + pindah reservasi) | Satu slot = satu gudang | Pindah reservasi = transfer stok antar gudang (di luar Fase 2, F2-07); ongkir tagihan sudah dihitung dari gudang lama (P-19 tidak boleh naik) | Ditolak (bisa dipertimbangkan sebagian untuk grup belum terbit tagihan: MG-01) |
| D | Satu instalasi/DB per gudang (multi-tenant per gudang) | Isolasi kuat | Akun, saldo, katalog, harga global jadi terduplikasi; laporan lintas gudang sulit; tim kecil | Ditolak (astronautika) |
| E | Row-Level Security PostgreSQL untuk cakupan gudang | Lapis DB | Role DB tunggal `nekat_app` (T-056); RLS per sesi butuh `SET LOCAL` di setiap transaksi + tes berat; job worker lintas gudang | Ditolak untuk Fase 2; cakupan di lapis aplikasi + tes lintas gudang per rute (M10) |
| F | Versi daftar antar per (slot, gudang) dengan UK baru | Penomoran rapi per gudang | Wajib DROP UK lama (bukan expand-only) | Ditolak; versi tetap per slot (K5) |
| G | Tanpa pagar env; multi-gudang aktif begitu config berisi 2 gudang | Lebih sedikit konfigurasi | Melanggar F2-30 (merge di balik flag mati); salah tempel config di production langsung aktif | Ditolak |

---

## 4. Konsekuensi

### 4.1 Lebih mudah

- Membuka cabang baru cukup dengan entri config, sinkron, isi armada gudang, dan menugaskan admin. Tidak perlu kode.
- Kegagalan Gudang API satu lokasi hanya membuat zona-zona gudang itu "Stok sedang dicek" (IG-02).
- Audit akses jelas: setiap rute punya kelas cakupan dan tes lintas gudang.

### 4.2 Lebih sulit / biaya

- Satu slot bisa memuat paket dari dua gudang setelah zona pindah paksa. Panel dan daftar antar wajib menampilkan
  bagian per gudang.
- Semua query admin berlingkup gudang wajib membawa filter cakupan, dan tes M10 bertambah per rute.
- `paket.gudang_id` dan `daftar_antar.gudang_id` menduplikasi data yang bisa diturunkan. Konsistensinya dijaga trigger,
  sebagai ganti join di setiap query panel.
- Gudang nonaktif yang masih berjalan menambah satu kondisi operasional yang wajib dipantau (alert harian).

### 4.3 Risiko & mitigasi

| Risiko | Mitigasi |
|---|---|
| Admin TERBATAS melihat PII gudang lain lewat rute yang hanya butuh `pii.lihat` | Kelas cakupan GLOBAL menolak di preValidation sebelum handler; tes per rute |
| Konfigurasi zona → gudang di berkas dan DB berbeda (sinkron ditolak Z-03) | K3: transaksi & katalog hanya membaca DB; job/health melaporkan `LOKASI_BELUM_DISINKRON` |
| Deadlock baru karena kunci `zona` | Posisi tetap (§5); sinkron tidak pernah mengunci slot/grup |
| Gudang dinonaktifkan paksa → refund massal (S-02) | K2 + tes TC-MG-037/038 |

---

## 5. Dampak urutan kunci (menambah `pembayaran.md` §3 butir 5)

Urutan global tidak berubah. Yang ditambahkan:

1. **`zona` FOR SHARE**: posisinya sesudah `slot_kirim` FOR SHARE dan **sebelum** semua kunci `alamat` / `drop_point` /
   stok / advisory `(akun, slot)`.
   - Dipakai oleh `buatGrup` dan penerbitan pesanan individu, saat membaca gudang penerima zona.
   - FOR KEY SHARE tidak cukup, karena UPDATE `zona.gudang_id` adalah UPDATE non-kunci.
   - Transaksi grup lain (gabung, terbit, cut-off) memakai `grup.gudang_id` dan **tidak** mengunci zona.
2. **Sinkron lokasi**: urutannya advisory `7015002`, lalu `gudang` FOR UPDATE (urut id), lalu `zona` FOR UPDATE (urut id),
   lalu `drop_point` (urut id).
   - Pemakaian Z-03 dibaca ulang **sesudah** kunci zona diambil. `buatGrup` yang memegang zona FOR SHARE sudah commit,
     sehingga terlihat oleh pernyataan baru (READ COMMITTED). Ini menutup TOCTOU S-06.
   - Sinkron tetap tidak mengunci slot, grup, reservasi, peserta, invoice, atau saldo, jadi tidak ada siklus.
   - Zona dikunci sebelum drop point, sama dengan `buatGrup` (zona sebelum `selesaikanTujuan`). Akibatnya hapus drop point
     oleh sinkron tidak bisa saling menunggu dengan pembuat grup.
3. **`stok_lokasi` lintas gudang**: urutannya `(gudang_id, sku_id)` global, sudah berlaku sejak T-066.
   - Impor CSV stok (T-079) dan `aturStok` mengunci `sku` FOR NO KEY UPDATE (urut `sku_id`), lalu `stok_lokasi` FOR UPDATE
     (urut `gudang_id, sku_id`).
   - Tidak ada transaksi lain yang mengunci `stok_lokasi` lalu `sku`, jadi tidak ada siklus.
   - Checkout dan picking tetap memegang stok satu gudang saja.
4. **Daftar antar**: advisory `daftar-antar:{slot}` tetap satu per slot dan mencakup semua gudang di slot itu.
   Kunci ini tidak mengunci grup atau slot.
5. **Cakupan admin**: gudang sumber daya dibaca dari kolom yang tidak berubah, **sebelum** kunci apa pun. Karena nilainya
   tidak bisa berubah, tidak ada TOCTOU dan tidak ada kunci baru. Penulisan `admin_gudang` memakai advisory
   `admin-peran` yang sama dengan ganti peran (T-072).
6. **`armada_gudang`**: hanya ditulis panel ongkir (kunci daun), dan dibaca tanpa kunci oleh penyusun daftar antar.

---

## 6. Strategi migrasi (expand-only, isi ulang satu gudang lama)

Tiga migrasi berurutan, satu per task, dengan nomor berikutnya saat merge (pagar `periksaJurnalMigrasi`). Tidak ada
DROP, RENAME, atau perubahan tipe.

| Task | Expand | Isi ulang (backfill) | Pengetatan (dalam migrasi yang sama, setelah isi ulang) |
|---|---|---|---|
| T-078 | `admin_gudang`; peran `operasional_gudang` + `peran_izin`; trigger `grup_gudang_tetap`; constraint trigger DEFERRABLE `drop_point_ikut_gudang_zona` (zona & drop_point) | Tidak ada (admin lama = cakupan SEMUA; data lama sudah konsisten karena sinkron menurunkan gudang drop point dari zona) | Trigger aktif untuk baris baru/ubah; migrasi **gagal keras** bila ada `drop_point.gudang_id ≠ zona.gudang_id` (periksa dulu, tidak diperbaiki diam-diam) |
| T-079 | izin `stok.impor`; tabel `impor_stok` (jejak, pola `impor_produk`); trigger `reservasi_gudang_pemenuhan` (gudang reservasi = gudang grup/pesanan) | Tidak ada | Migrasi gagal keras bila ada reservasi yang gudangnya ≠ gudang pemenuhan |
| T-080 | `paket.gudang_id` NULL; `daftar_antar.gudang_id` NULL; `armada_gudang`; indeks `(gudang_id, slot_kirim_id, status)` | `paket.gudang_id` ← `grup.gudang_id` / `pesanan_individu.gudang_id`; `daftar_antar.gudang_id` ← gudang paket di `daftar_antar_stop` (harus tepat satu, selain itu migrasi gagal), tanpa stop ← gudang zona slot; `armada_gudang` ← setiap gudang × setiap armada (`aktif` = `armada.aktif`, `jumlah_unit` NULL = belum diisi) | `CHECK (gudang_id IS NOT NULL) NOT VALID` lalu `VALIDATE`; trigger isi otomatis + tidak berubah untuk `paket` & `daftar_antar` |

Sesudah migrasi, instalasi satu gudang menghasilkan keluaran panel, daftar antar, CSV, dan laporan yang sama. Laporan
naik ke versi 3 dengan tambahan kunci `perGudang`, dan snapshot lama tidak diubah. Tes regresi: TC-MG-090.

**Rencana mundur:** matikan `MULTI_GUDANG_AKTIF`, lalu kembalikan config ke satu gudang (Z-03 berlaku). Kolom baru tetap
ada dan konsisten, sehingga tidak perlu migrasi mundur.

---

## 7. Yang tidak diputuskan di sini

- Harga atau modal per gudang (F2-06: tidak di Fase 2).
- Pemenuhan lintas gudang dan transfer stok antar gudang (F2-07: di luar Fase 2).
- Rute pengiriman nyata (ditunda T-040).
- Mode campuran local/gudang per gudang (MG-07).
- Semua butir MG-01–MG-13 (`docs/spec/T-077-multi-gudang.md` §10).
