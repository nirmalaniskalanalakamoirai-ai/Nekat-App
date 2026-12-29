# ADR-0002: Multi-gudang — gudang sebagai dimensi kelas satu

## Status

**Diusulkan** — 28 Des 2026 oleh agen Software Architect (T-077, branch `task/T-077-spec-multi-gudang`).
Revisi **v0.2** (putaran perbaikan 1, Reality Checker "PERLU PERBAIKAN"):
- deadlock sinkron vs pembuat grup (B1): sinkron memakai FOR NO KEY UPDATE dengan urutan zona → drop point → gudang;
- isi ulang `daftar_antar` vs trigger append-only, plus jendela deploy (B2);
- sumber RBAC cakupan saat runtime = config rute Fastify (B3);
- task dipecah T-078a/b, T-080a/b/c (B4);
- TOCTOU `gudang.aktif` (O1), stempel versi sinkron lintas proses (O2), short-circuit galat tingkat sumber (O3),
  dan perbaikan kecil O4–O11.

Revisi **v0.4** (T-078a putaran 1 review kode): §5 butir 1 — klaim "tidak ada siklus" untuk DELETE sinkron dikoreksi
(pemeriksaan FK mengunci baris perujuk); DELETE hanya untuk baris tanpa perujuk + retry 40P01 transaksi grup.

Revisi **v0.3** (T-078a, catatan opsional reviewer): §5 butir 2 — pembaca tidak mengunci drop point dan tidak membaca
ulang `zona.gudang_id` (sudah di bawah kunci zona); §6 — level kunci `DISABLE/ENABLE TRIGGER` = SHARE ROW EXCLUSIVE.

Menunggu review Code Reviewer dan persetujuan pemilik squad Build & QA (Joseph). Butir yang butuh keputusan manusia
ada di `docs/spec/T-077-multi-gudang.md` §11 (MG-01–MG-13). ADR ini tidak memutuskan hal bisnis.

Dasar: `project-specs/fase-2.md` area B (B-1–B-6), `keputusan-terbuka.md` F2-06 – F2-11, F2-30, Z-01 – Z-03, IG-03, F-20,
O-02, CD-06, CK-04, IC-06, PK-05; ADR-0001 §3.2 dan §4.1; `docs/flow/pembayaran.md` §3 butir 5 (urutan kunci global).
Spesifikasi build: `docs/spec/T-077-multi-gudang.md` (T-078a, T-078b, T-079, T-080a, T-080b, T-080c).

ADR ini **tidak** memuat harga, margin, tarif, kapasitas armada, atau angka bisnis lain. Harga dan modal tetap global (F2-06).

---

## 1. Konteks

### 1.1 Yang sudah ada

Model data Fase 1 sejak T-004 sudah memakai `gudang` sebagai entitas:
- `zona.gudang_id` dan `drop_point.gudang_id`;
- `stok_lokasi (sku_id, gudang_id)` dan `reservasi_stok.gudang_id` (FK komposit ke `stok_lokasi`);
- `grup.gudang_id`;
- `pesanan_individu.gudang_id` (tidak bisa diubah, trigger 0022/0030).

Checkout, cut-off (J-05), dan picking membaca gudang dari grup/pesanan, dan `lokasiId` dipetakan ke `gudang.kode_konfig`
di tepi adapter (IG-03). Fixture E2E bahkan memakai banyak gudang CABANG untuk isolasi antar tes.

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
- **S-06/S-07/S-08:** zona yang pindah gudang punya celah TOCTOU. Sinkron membaca "pemakaian" tanpa kunci, `buatGrup`
  membaca `zona.gudang_id` tanpa kunci, dan `grup.gudang_id` masih bisa di-UPDATE.
- **S-09/S-10/S-12:** daftar antar, paket, dan RBAC admin tidak punya dimensi gudang, sehingga peran
  `operasional_gudang` (F2-09) belum bisa ditegakkan.

### 1.3 Kekuatan yang menentukan

1. **Tidak ada oversell lintas gudang:** stok gudang lain tidak pernah dipakai (T-009 tes 11, F-20, F2-07).
2. **Uang tidak boleh bergerak karena perubahan konfigurasi** (pembayaran.md §3 butir 9–10): memindah zona atau
   menonaktifkan gudang tidak boleh memicu refund massal diam-diam.
3. **Expand-only:** instalasi satu gudang tetap berperilaku sama persis setelah migrasi (regresi = 0), termasuk selama
   jendela deploy saat kode lama masih berjalan di atas skema baru.
4. **Tim kecil:** satu database, satu worker, dan satu deploy, tanpa layanan baru.
5. **Reversibel:** multi-gudang bisa dimatikan lagi tanpa migrasi mundur (F2-30: di balik pagar mati bawaan).

---

## 2. Keputusan

### K1. Dua konsep gudang yang dipisah tegas

| Konsep | Kolom | Sifat | Dipakai untuk |
|---|---|---|---|
| **Gudang penerima zona** | `zona.gudang_id` (dan `drop_point.gudang_id`, selalu sama, Z-02) | Bisa berubah lewat sinkron config (Z-01/Z-03) | Pesanan **baru**: katalog, buat grup, pesanan individu, pratinjau ongkir, pembuatan slot, kapasitas **rencana** armada |
| **Gudang pemenuhan** | `grup.gudang_id`, `pesanan_individu.gudang_id`, `reservasi_stok.gudang_id`, `paket.gudang_id` (baru), `daftar_antar.gudang_id` (baru) | **Tidak berubah** setelah baris dibuat (trigger DB, `IS DISTINCT FROM`) | Semua pekerjaan yang sudah menempel: stok checkout, reservasi, cut-off, picking, stok keluar, daftar antar, ongkir tagihan, muatan **aktual** armada, cakupan admin, laporan |

Aturannya: **pekerjaan yang sudah menempel tidak pernah berpindah gudang**. Zona yang pindah gudang hanya mengubah
pesanan berikutnya. Grup lama diselesaikan oleh gudang pemenuhannya. Untuk grup yang belum terbit tagihan, lihat MG-01:
bila pemilik memilih "ikut gudang baru", pemindahan dilakukan lewat satu fungsi SECURITY DEFINER bergerbang GUC
transaksi-lokal (pola `nekat.anonimisasi`, 0002), bukan dengan melonggarkan trigger.

### K2. `aktif` mengatur penerimaan pesanan baru, bukan identitas

`gudang.kode_konfig` adalah identitas tetap. Pemetaan lokasi ke sumber (`lokasiKeSumber`) berlaku untuk **setiap**
gudang yang ada, aktif atau tidak, sehingga cut-off dan picking grup yang sudah menempel tetap memakai stok nyata.

`aktif = false` hanya menutup pesanan baru:
- zona tidak boleh menunjuk gudang nonaktif (validasi config);
- buat grup, gabung grup, terbit tagihan, dan pesanan individu ditolak dengan `GUDANG_NONAKTIF` (MG-02).

Cek `aktif` dilakukan **di dalam kunci**, yaitu `gudang` FOR SHARE (§5). Sinkron yang menonaktifkan gudang memegang
FOR NO KEY UPDATE, sehingga tidak ada celah TOCTOU (O1). Gudang nonaktif yang masih punya pekerjaan berjalan tetap ikut
disinkron sampai pekerjaannya selesai.

### K3. Katalog dan transaksi membaca pemetaan zona → gudang dari DB

- Berkas config tetap satu-satunya sumber koordinat dan radius (M7).
- Pemetaan zona → gudang memakai `zona.gudang_id` di DB, yaitu hasil sinkron terakhir yang diterima.
- Cache di proses API dibuang lewat **stempel versi** `konfigurasi['lokasi.versi_sinkron']`. Sinkron menaikkan stempel
  itu di transaksinya sendiri, dan sinkron berjalan sebagai proses CLI yang terpisah. API membaca stempel paling lama
  setiap 5 detik (nilai teknis) dan memuat ulang pemetaan bila stempel berubah (O2).
- Bila sesi punya tepat satu grup berjalan di zona itu, katalog memakai `grup.gudang_id`, agar stok dan harga di kartu
  sama dengan checkout.

### K4. Cakupan admin per gudang: lapis akses kedua, gagal tertutup, sumbernya config rute saat runtime

- Tabel baru `admin_gudang (admin_id, gudang_id)`. Admin berperan `operasional_gudang` = cakupan **TERBATAS** pada
  baris-baris itu. Peran ini eksklusif (MG-04), dan nol baris berarti tidak ada akses. Admin lain = cakupan **SEMUA**.
- **Sumber runtime:** field config rute Fastify `cakupanGudang?: "GLOBAL" | "GUDANG" | "DIRI"`, di samping
  `izinAdmin` yang sudah ada.
  - Hook preValidation admin memperlakukan **`undefined` sebagai `GLOBAL`**. Admin TERBATAS yang membuka rute GLOBAL
    mendapat 403 `TANPA_IZIN`, apa pun izinnya, sebelum handler dan validasi body.
  - `INVENTARIS_RUTE` (M10) hanya **tes**: tes itu memastikan config runtime sama dengan kelas yang diharapkan, bukan
    sumber kebenaran.
- Rute GUDANG menurunkan gudang dari sumber daya yang **tidak berubah** (`paket.gudang_id`, `grup.gudang_id`,
  `pesanan_individu.gudang_id`, `stok_lokasi.gudang_id`). Gudang di luar cakupan → 404 yang **identik** dengan id yang
  tidak ada (pola IDOR M10).
- Cakupan dibaca ulang setiap permintaan, sama seperti izin (`admin-auth.ts`), sehingga pencabutan langsung berlaku.

### K5. Daftar antar per (slot × gudang), versi tetap per slot, penulis mengisi gudang

- `daftar_antar.gudang_id` ditambahkan. **Penulis (J-08) wajib mengisinya.** Header ditulis sebelum stop, dan satu slot
  bisa memuat dua gudang, jadi gudang tidak bisa ditebak dari stop saat INSERT header.
- Trigger pada `daftar_antar_stop` INSERT memastikan `paket.gudang_id` = `daftar_antar.gudang_id`.
- **Versi tetap berurutan per slot.** UK lama `(slot_kirim_id, versi)` dipertahankan, tanpa DROP. Versi terbaru per
  gudang = versi tertinggi untuk `(slot, gudang)`.
- Kunci advisory `daftar-antar:{slot}` tetap satu per slot.
- Penyusunan muatan (FFD, PK-05) berjalan per gudang dengan armada gudang itu (`armada_gudang`, B-5).

### K6. Harga & modal tetap global

Tidak ada kolom harga, modal, margin, atau promo per gudang (F2-06). `getHargaModal` tetap tanpa lokasi. Pagar harga
(CLAUDE.md) tidak berubah. Engine harga tidak menerima `gudang_id`.

### K7. Pagar aktivasi (F2-30)

Env `MULTI_GUDANG_AKTIF`, bawaan `false`. Selama bernilai false, sinkron lokasi menolak config yang menghasilkan lebih
dari satu gudang aktif. Ini konflik keras: tidak bisa dipaksa dengan `--paksa`. Tes dan E2E menyalakannya (fixture E2E
lama sudah berisi banyak CABANG). Kode yang berlingkup gudang selalu aktif, dan dengan satu gudang perilakunya sama
dengan Fase 1. Menyalakan di production: MG-09.

---

## 3. Alternatif yang dipertimbangkan

| # | Opsi | Untung | Rugi | Putusan |
|---|---|---|---|---|
| A | **Gudang pemenuhan tidak berubah + gudang penerima zona dari config** (dipilih) | Uang & stok tidak pernah bergerak karena config; cukup kolom + trigger; satu gudang = perilaku lama | Satu slot bisa memuat grup dari dua gudang setelah zona pindah → daftar antar wajib dipartisi per gudang | **Dipilih** |
| B | Gudang selalu diturunkan dari `zona.gudang_id` saat ini (tanpa snapshot) | Paling sederhana di query | Zona pindah gudang memindah reservasi/picking/ongkir yang sudah terbayar ke gudang lain tanpa stok → oversell atau refund massal; melanggar F-20 | Ditolak |
| C | Zona pindah gudang memindah juga semua grup terbuka (re-point + pindah reservasi) | Satu slot = satu gudang | Pindah reservasi = transfer stok antar gudang (di luar Fase 2, F2-07); ongkir tagihan sudah dihitung dari gudang lama (P-19 tidak boleh naik) | Ditolak (sebagian untuk grup belum terbit tagihan: MG-01) |
| D | Satu instalasi/DB per gudang | Isolasi kuat | Akun, saldo, katalog, harga global jadi terduplikasi; tim kecil | Ditolak |
| E | Row-Level Security PostgreSQL untuk cakupan | Lapis DB | Role DB tunggal `nekat_app` (T-056); `SET LOCAL` per transaksi; worker lintas gudang | Ditolak untuk Fase 2 |
| F | Versi daftar antar per (slot, gudang) dengan UK baru | Penomoran rapi per gudang | Wajib DROP UK lama | Ditolak (K5) |
| G | Tanpa pagar env | Lebih sedikit konfigurasi | Melanggar F2-30 | Ditolak |
| H | Kelas cakupan hanya di `INVENTARIS_RUTE` | Satu tempat | Berkas itu khusus tes; rute baru tanpa entri tetap terbuka saat runtime | Ditolak (K4: config rute, `undefined` = GLOBAL) |
| I | Pintu GUC permanen di `tolak_ubah_append_only` untuk isi ulang | Tanpa DDL | `nekat_app` bisa `set_config` sendiri → pintu belakang permanen pada tabel append-only | Ditolak; pakai `DISABLE/ENABLE TRIGGER` di transaksi migrasi (§6) |

---

## 4. Konsekuensi

### 4.1 Lebih mudah

- Membuka cabang baru cukup dengan entri config, sinkron, isi armada gudang, dan menugaskan admin. Tidak perlu kode.
- Kegagalan Gudang API untuk satu lokasi hanya membuat zona-zona gudang itu "Stok sedang dicek" (IG-02).
- Audit akses jelas: setiap rute punya kelas cakupan saat runtime dan tes lintas gudang.

### 4.2 Lebih sulit / biaya

- Satu slot bisa memuat paket dari dua gudang setelah zona pindah paksa. Panel dan daftar antar wajib menampilkan
  bagian per gudang.
- Semua query admin berlingkup gudang wajib membawa filter cakupan, dan tes M10 bertambah per rute.
- `paket.gudang_id` dan `daftar_antar.gudang_id` menduplikasi data yang bisa diturunkan. Konsistensinya dijaga trigger,
  sebagai ganti join di setiap query panel.
- Dua langkah migrasi untuk kolom NOT NULL (§6), karena ada jendela deploy saat kode lama masih berjalan.
- Gudang nonaktif yang masih berjalan menambah satu kondisi operasional yang wajib dipantau (alert harian).

### 4.3 Risiko & mitigasi

| Risiko | Mitigasi |
|---|---|
| Admin TERBATAS melihat PII gudang lain lewat rute yang hanya butuh `pii.lihat` | K4: `undefined` = GLOBAL → 403 di preValidation; tes runtime dengan rute tanpa config |
| Config berkas ≠ DB (sinkron ditolak Z-03) | K3: transaksi & katalog hanya membaca DB; alert drift `LOKASI_BELUM_DISINKRON` |
| Deadlock karena kunci `zona`/`gudang` baru | §5: sinkron hanya FOR NO KEY UPDATE (cocok dengan FOR KEY SHARE dari FK), urutan zona → drop point → gudang = urutan pembaca; tes paralel |
| Gudang dinonaktifkan paksa → refund massal (S-02) | K2 + tes TC-MG-037/038 |
| Migrasi gagal di production karena data lama tidak konsisten | Perintah pra-cek baca-saja `cli.js periksa-multi-gudang` dijalankan sebelum deploy (spec §10); migrasi tetap gagal keras, tanpa perbaikan diam-diam |

---

## 5. Dampak urutan kunci (menambah `pembayaran.md` §3 butir 5)

Urutan global tidak berubah. Yang ditambahkan (catatan "Posisi lokasi (T-078a)" ditulis ke `pembayaran.md` oleh
developer T-078a dalam PR yang sama):

1. **Sinkron lokasi hanya memakai FOR NO KEY UPDATE**, tidak pernah FOR UPDATE, pada baris yang sudah ada.
   - Urutannya: advisory `7015002` → **semua** `zona` (urut id) → `drop_point` (urut id) → `gudang` (urut id).
   - Lalu **baca ulang pemakaian Z-03**, lalu tulis.
   - Alasan (B1): pembuat grup / pesanan individu / paket mengambil FOR KEY SHARE pada `gudang` dan `drop_point` lewat
     pemeriksaan FK saat INSERT. FOR KEY SHARE **tidak** bentrok dengan FOR NO KEY UPDATE, tetapi bentrok dengan
     FOR UPDATE. Versi v0.1 (gudang FOR UPDATE lalu zona) bisa deadlock dengan `buatGrup`, yang memegang zona FOR SHARE
     lalu INSERT grup (KEY SHARE gudang).
   - UPDATE kolom non-kunci (`aktif`, `gudang_id`, `nama`) juga hanya mengambil NO KEY UPDATE.
   - **DELETE** (lepas entri yang belum dipakai) pasti mengambil FOR UPDATE, dan pemeriksaan FK `ON DELETE RESTRICT`
     mengambil **FOR KEY SHARE pada setiap baris perujuk** (mis. `grup`). Koreksi v0.4 (reviewer T-078a, 40P01
     direproduksi di PG16): bila baris perujuk itu sedang dipegang FOR UPDATE oleh gabung/ubah keranjang/pindah slot
     yang menunggu `gudang` FOR SHARE (dipegang sinkron), terjadi siklus. Karena itu:
     - entri yang ada di konflik pemakaian (dipaksa) **tidak pernah** dicoba dihapus, langsung dinonaktifkan;
     - entri lain hanya dicoba dihapus bila cek tanpa kunci `NOT EXISTS` pada **semua** tabel perujuk (dari katalog
       FK) kosong — tanpa baris perujuk, pemeriksaan FK tidak mengunci baris apa pun;
     - DELETE tetap di savepoint dengan `SET LOCAL lock_timeout` (nilai teknis); waktu habis / FK 23503 (balapan
       perujuk baru) → baris dinonaktifkan;
     - jaring pengaman: transaksi mutasi grup (buat, gabung, ubah keranjang, keluar, pindah slot) diulang pada
       40P01/40001 dengan batas yang sama dengan penerbitan tagihan. Tes regresi deterministik:
       `packages/db/src/multi-gudang.int.test.ts` ("regresi 40P01").
2. **Pembaca gudang penerima zona** (`buatGrup`, pesanan individu): `slot_kirim` FOR SHARE → **`zona` FOR SHARE** →
   **`gudang` FOR SHARE** → `selesaikanTujuan` (alamat/drop point) → advisory `(akun, slot)` → stok → …
   - FOR SHARE bentrok dengan NO KEY UPDATE sinkron: pemindahan zona dan penonaktifan gudang menunggu pembaca, dan
     sebaliknya. Ini menutup TOCTOU S-06 dan O1.
   - Urutan zona → gudang sama dengan sinkron (zona → drop point → gudang). Pembaca **tidak** mengunci drop point
     (lihat aturan tetap di bawah); ia memegang zona FOR SHARE lebih dulu, sehingga sinkron yang memegang zona lain
     tetap berhenti di langkah zona milik pembaca dan tidak pernah memegang `gudang` yang ditunggu pembaca.
   - `zona.gudang_id` dibaca **di bawah** kunci zona FOR SHARE, lalu gudang itu dikunci FOR SHARE. Tidak perlu baca
     ulang: selama zona FOR SHARE dipegang, sinkron tidak bisa mengubah `zona.gudang_id`. Pesanan individu yang
     rencananya disusun sebelum transaksi tetap membandingkan gudang terkunci dengan gudang rencana; berbeda → ulang
     (`RencanaBasi`).
   - **Aturan tetap:** transaksi grup/pesanan tidak pernah mengambil FOR SHARE/UPDATE pada `drop_point`. Drop point
     dibaca tanpa kunci (seperti `selesaikanTujuan` sekarang), dan hanya terkena KEY SHARE lewat FK.
     - Alasan: gabung grup memegang `gudang` FOR SHARE tanpa memegang zona. Bila gabung lalu meminta drop point
       FOR SHARE, ia bisa saling menunggu dengan sinkron, yang memegang drop point NO KEY UPDATE sambil menunggu gudang.
     - Tes TC-MG-023 menjaga aturan ini.
3. **Transaksi berbasis grup yang menerima pesanan baru** (gabung, ubah keranjang, terbit tagihan manual K-22 /
   otomatis K-39, pindah slot host): `grup` FOR UPDATE → `slot_kirim` FOR SHARE → **`gudang` FOR SHARE**
   (`grup.gudang_id`) → stok → …
   - Tidak mengunci zona.
   - Cut-off J-05, picking, daftar antar, status paket, dan COD **tidak** mengunci gudang, karena gudang nonaktif tetap
     menyelesaikan pekerjaannya (K2).
4. **INSERT paket** (picking diterima, T-080a): KEY SHARE pada `gudang` dan `drop_point` lewat FK. Cocok dengan
   NO KEY UPDATE sinkron, sehingga tidak saling menunggu.
5. **`stok_lokasi` lintas gudang**: urutannya `(gudang_id, sku_id)` global, sudah berlaku sejak T-066.
   - Impor CSV stok dan `aturStok` mengunci `sku` FOR NO KEY UPDATE (urut `sku_id`), lalu `stok_lokasi` FOR UPDATE.
   - Tidak ada transaksi yang mengunci `stok_lokasi` lalu `sku`.
6. **Daftar antar**: advisory `daftar-antar:{slot}` tetap satu per slot dan mencakup semua gudang di slot itu.
7. **Cakupan admin**: gudang sumber daya dibaca dari kolom yang tidak berubah, sebelum kunci apa pun.
   - Penulisan `admin_peran` / `admin_gudang` memakai advisory `admin-peran`, yang juga diambil trigger eksklusivitas
     peran (O5).
8. **`armada_gudang`**: kunci daun (hanya panel ongkir).

---

## 6. Strategi migrasi (expand-only, isi ulang satu gudang lama)

Satu migrasi per task kode, dengan nomor berikutnya saat merge (pagar `periksaJurnalMigrasi`). Tidak ada DROP tabel/kolom,
RENAME, atau perubahan tipe. Sebelum setiap deploy jalankan pra-cek baca-saja `cli.js periksa-multi-gudang` (spec §10).
Pra-cek melaporkan:
- pelanggaran Z-02;
- reservasi yang gudangnya ≠ gudang pemenuhan;
- daftar antar yang stopnya campur gudang;
- admin `operasional_gudang` tanpa cakupan.

| Task | Expand | Isi ulang | Pengetatan |
|---|---|---|---|
| T-078a | trigger `grup_gudang_tetap` (`IS DISTINCT FROM`); constraint trigger DEFERRABLE `drop_point_ikut_gudang_zona`; kunci `konfigurasi['lokasi.versi_sinkron']` | Stempel versi awal | Migrasi **gagal keras** bila data lama melanggar Z-02 |
| T-078b | `admin_gudang`; peran `operasional_gudang` + izin; trigger eksklusivitas (INSERT/UPDATE `admin_peran`, advisory `admin-peran`) | Tidak ada (admin lama = SEMUA) | — |
| T-079 | izin `stok.impor`; `impor_stok`; trigger `reservasi_gudang_pemenuhan` | Tidak ada | Gagal keras bila reservasi lama melanggar |
| T-080a | `paket.gudang_id` NULL; `daftar_antar.gudang_id` NULL; indeks; trigger konsistensi stop; trigger **isi-bila-NULL** (lihat di bawah) | `paket` ← gudang grup/pesanan; `daftar_antar` ← gudang paket stop (wajib tepat satu, selain itu gagal), tanpa stop ← gudang zona slot | **Belum** NOT NULL (jendela deploy) |
| T-080b | `armada_gudang` | setiap gudang × setiap armada (`aktif = armada.aktif`, `jumlah_unit` NULL); stop & paket yang masih NULL diisi sama seperti T-080a | `CHECK (gudang_id IS NOT NULL) NOT VALID` → `VALIDATE` untuk `paket` & `daftar_antar`; trigger isi-bila-NULL `daftar_antar` diganti "tolak bila NULL" |

**Isi ulang di bawah trigger append-only (B2).**
- `daftar_antar` dan `daftar_antar_stop` dilindungi `tolak_ubah_append_only` (0017). Migrasi T-080a menjalankannya
  dalam **satu transaksi migrasi**: `ALTER TABLE daftar_antar DISABLE TRIGGER daftar_antar_append_only` → `UPDATE … SET
  gudang_id` → `ENABLE TRIGGER`.
- Hanya pemilik tabel (`nekat_migrator`) yang bisa melakukannya. `ALTER TABLE … DISABLE/ENABLE TRIGGER` mengambil
  kunci **SHARE ROW EXCLUSIVE** pada tabel (memblokir penulis lain, pembaca tetap jalan) selama transaksi migrasi, dan
  tabelnya kecil.
- Tes migrasi memastikan trigger aktif kembali (UPDATE sesudah migrasi tetap ditolak).
- `paket` tidak perlu bypass: `cek_paket_status_maju` (versi terakhir) tidak memeriksa kolom baru dan status tidak
  berubah. Fungsi itu diperluas untuk mengunci `gudang_id` **sesudah** isi ulang, dengan `CREATE OR REPLACE` dari versi
  terakhir di repo.

**Jendela deploy (kode lama di atas skema T-080a).**
- `paket`: trigger BEFORE INSERT mengisi `gudang_id` dari grup/pesanan bila NULL, dan menolak bila diisi berbeda. Hasil
  ini selalu benar.
- `daftar_antar`: trigger BEFORE INSERT mengisi gudang dari **gudang zona slot** hanya bila NULL. Ini benar selama
  `MULTI_GUDANG_AKTIF=false`, yaitu satu gudang aktif (K7). Kode lama hanya mungkin berjalan di jendela itu, karena
  pagar dinyalakan setelah T-080a/b ter-deploy (MG-09).
- Kode baru selalu mengisi gudang secara eksplisit.
- NOT NULL baru dipasang di T-080b, sesudah kode T-080a berjalan.

Sesudah migrasi, instalasi satu gudang menghasilkan keluaran panel, daftar antar, CSV, dan laporan yang sama. Laporan
naik ke versi 3 dengan tambahan kunci `perGudang`, dan snapshot lama tidak diubah.

**Rencana mundur:** matikan `MULTI_GUDANG_AKTIF`, lalu kembalikan config ke satu gudang (Z-03 berlaku). Kolom baru tetap
ada dan konsisten, sehingga tidak perlu migrasi mundur.

---

## 7. Yang tidak diputuskan di sini

- Harga atau modal per gudang (F2-06: tidak di Fase 2).
- Pemenuhan lintas gudang dan transfer stok antar gudang (F2-07: di luar Fase 2).
- Rute pengiriman nyata (ditunda T-040).
- Mode campuran local/gudang per gudang (MG-07).
- Semua butir MG-01–MG-13 (`docs/spec/T-077-multi-gudang.md` §11).
