# T-077 — Spesifikasi multi-gudang (T-078a/b, T-079, T-080a/b/c)

| Atribut | Nilai |
|---|---|
| Task | T-077, branch `task/T-077-spec-multi-gudang` (dari `origin/task/T-073-prd-fase-2`, + merge `origin/main`) |
| Penyusun | Software Architect (squad Build & QA, pemilik: Joseph) |
| Status | Draf v0.2: putaran perbaikan 1 setelah Reality Checker "PERLU PERBAIKAN" (B1–B4, O1–O11) |
| Keputusan arsitektur | `docs/adr/0002-multi-gudang.md` (K1–K7, urutan kunci §5, migrasi §6) |
| Sumber wajib | `project-specs/fase-2.md` area B (B-1–B-6); `keputusan-terbuka.md` F2-06–F2-11, F2-30, Z-01–Z-03, IG-02, IG-03, F-20, O-02, O-11, O-12, CD-06, CK-04, IC-06, PK-05, AG-01, N-11; T-004 §3.3/§3.4/§3.6; T-009 §3/§4/§6/§9.1/tes 11; T-038; T-040; T-041; `docs/flow/ongkir-slot.md` §5; `docs/flow/pembayaran.md` §3 butir 5 |

**Task turunan (B4)**

| Task | Isi | Agen | Bergantung |
|---|---|---|---|
| **T-078a** | Config & sinkron N×N, kunci lokasi, trigger Z-02 & gudang tetap, katalog dari DB + stempel versi, `GUDANG_NONAKTIF`, pagar `MULTI_GUDANG_AKTIF`, pra-cek | Backend Architect | T-077 |
| **T-078b** | Peran `operasional_gudang`, `admin_gudang`, middleware cakupan (config rute), klasifikasi M10 | Backend Architect | T-078a |
| **T-079** | Stok per gudang: panel, CSV `kode_gudang`, sinkron Gudang per lokasi, pemetaan lokasi, trigger reservasi | Backend Architect + Frontend Developer | T-078b |
| **T-080a** | Data `paket`/`daftar_antar` bergudang, J-08 per gudang, picking, panel & unduhan per gudang, cakupan rute pengiriman | Automation Governance Architect + Backend Architect | T-079 |
| **T-080b** | `armada_gudang`, peringatan kapasitas (F2-10), laporan v3 per gudang, alert gudang nonaktif berjalan, pengetatan NOT NULL | Automation Governance Architect | T-080a |
| **T-080c** | E2E dua gudang (Playwright, mode `local` dan `gudang` mock) | Test Automation Engineer | T-080b |

**Aturan untuk semua task turunan.**
- Tidak ada angka bisnis di kode, seed, atau tes. Ini mencakup harga, margin, tarif, kapasitas armada, jumlah unit
  armada, dan target KPI. Angka di tes = angka uji fiktif. Nilai teknis (cache, `lock_timeout`, batas laju) boleh,
  disebut "nilai teknis".
- Harga dan modal tetap global (F2-06): tidak ada kolom, parameter, atau cabang harga per gudang.
- Semua migrasi expand-only (ADR-0002 §6).
- Teks UI dalam Bahasa Indonesia.

---

## 1. Ringkasan keputusan (rinci di ADR-0002)

| # | Keputusan | Akibat langsung |
|---|---|---|
| K1 | **Gudang penerima zona** (`zona.gudang_id`, bisa berubah) ≠ **gudang pemenuhan** (`grup`/`pesanan_individu`/`reservasi_stok`/`paket`/`daftar_antar` `.gudang_id`, tidak berubah) | Pekerjaan yang sudah menempel tidak pernah pindah gudang |
| K2 | `gudang.aktif` hanya menutup pesanan baru, dicek di bawah `gudang` FOR SHARE; `kode_konfig` = identitas tetap | Cut-off & picking grup di gudang nonaktif tetap memakai stok nyata; tanpa TOCTOU |
| K3 | Pemetaan zona → gudang dari DB; cache dibuang lewat stempel `lokasi.versi_sinkron` | Config berkas ≠ DB tidak membuat katalog & grup berbeda gudang; sinkron CLI terlihat oleh proses API |
| K4 | Cakupan `SEMUA`/`TERBATAS`; kelas rute di **config rute Fastify** `cakupanGudang` (`undefined` = GLOBAL) | Gagal tertutup saat runtime; `INVENTARIS_RUTE` hanya tes |
| K5 | Daftar antar per (slot × gudang); penulis mengisi gudang; versi tetap per slot | Tanpa DROP UK; satu kunci advisory per slot |
| K6 | Harga & modal global | Tidak ada perubahan engine harga |
| K7 | Env `MULTI_GUDANG_AKTIF` (bawaan `false`) | > 1 gudang aktif ditolak sinkron sampai dinyalakan (F2-30) |

---

## 2. Peta kemampuan kode saat ini

### 2.1 Sudah mampu multi-gudang

| Bagian | Bukti (berkas) | Catatan |
|---|---|---|
| Skema lokasi N gudang / N zona / N drop point | `packages/db/src/skema/lokasi.ts` | `gudang.kode_konfig` UK, `jenis` PUSAT/CABANG, `zona.gudang_id`, `drop_point.gudang_id` |
| Stok per lokasi | `skema/katalog.ts` `stok_lokasi` PK `(sku_id, gudang_id)` | |
| Reservasi per lokasi | `skema/invoice.ts` `reservasi_stok.gudang_id` + FK komposit ke `stok_lokasi` | Tidak bisa dipindah pada invoice final (0010/0030) |
| Grup & pesanan individu menyimpan gudang | `skema/grup.ts` `grup.gudang_id`; `skema/pesanan-individu.ts` `gudang_id` | Pesanan individu: tidak bisa diubah (0022/0030); **grup belum** (S-08) |
| Skema config | `packages/shared/src/konfig-lokasi.ts` | N gudang/zona/drop point, kode unik lintas jenis, tepat satu PUSAT, zona → gudang ada |
| Sinkron config → DB | `packages/db/src/sinkron-lokasi.ts` | N entitas; drop point diturunkan dari gudang zona (Z-02); Z-03 untuk zona pindah gudang & gudang dilepas; `--paksa` tercatat; pagar FK RESTRICT; hapus di savepoint (`cobaHapus`) |
| Cek stok checkout grup & pesanan individu | `repo/checkout.ts` (~754–780), `repo/pesanan-individu.ts` (~513) | Memakai gudang grup/pesanan |
| Cut-off J-05 | `repo/cutoff-grup.ts` (`lokasiId: g.gudang_id`, klaim lokal per gudang ~1238); `apps/worker/src/cutoff/job.ts` | Per grup, galat satu grup tidak menghentikan grup lain |
| Permintaan picking | `repo/cutoff-grup.ts` (~777), `repo/pesanan-individu-siap.ts` | `lokasiId` = gudang grup/pesanan → `kode_konfig` di adapter (IG-03) |
| Stok keluar picking mode lokal | `repo/stok-lokal-picking.ts`, `repo/pengiriman.ts` | Dari `reservasi_stok.gudang_id`, kunci urut `(gudang_id, sku_id)` |
| Sinkron stok per lokasi | `apps/worker/src/inventori/sinkron.ts`, `repo/snapshot-inventori.ts` `lokasiAktif` | Iterasi per gudang aktif; modal global (F2-06) |
| Panel stok per gudang | `apps/api/src/admin/rute.ts` (~765–797) `GET /stok?gudangId=` wajib | Tanpa cakupan (S-12) |
| Ongkir tagihan dari gudang grup | `repo/checkout.ts` (~1612) | Pratinjau sebelum grup memakai gudang zona (wajar) |
| `selesaikanTujuan` membaca drop point tanpa kunci | `repo/grup.ts` (~243) | Dipertahankan sebagai aturan tetap (ADR §5 butir 2) |
| Fixture E2E banyak CABANG | `apps/e2e/fixtures/lokasi.e2e.json` | Belum ada skenario dua gudang dalam satu zona/slot; wajib `MULTI_GUDANG_AKTIF=true` setelah T-078a |

### 2.2 Asumsi satu gudang (wajib ditangani)

| ID | Asumsi | Lokasi | Dampak bila > 1 gudang | Ditangani |
|---|---|---|---|---|
| S-01 | Galat sinkron stok satu lokasi → `break stok` menghentikan **semua** lokasi berikutnya | `apps/worker/src/inventori/sinkron.ts` | Gudang B tidak disinkron karena gudang A gagal (melanggar B-2) | T-078a (dimajukan dari T-079) |
| S-02 | `lokasiKeSumber` memfilter `gudang.aktif = true` | `repo/snapshot-inventori.ts` (~73) | Gudang nonaktif paksa: `konfirmasiStok` → stok 0 → alokasi 0 → **refund massal**; picking `DITOLAK` | T-078a (dimajukan dari T-079) |
| S-03 | Katalog memetakan zona → gudang dari berkas config di memori | `apps/api/src/katalog/rute.ts` (~372–392) | Config diubah tetapi sinkron ditolak → katalog beda gudang dari `buatGrup` | T-078a |
| S-04 | `konteksDariGrup`: grup di gudang ≠ gudang zona → `grupBerlaku = false` | `apps/api/src/katalog/konteks-sesi.ts` (~35) | Setelah zona pindah: harga satuan di kartu, harga grup di checkout | T-078a |
| S-05 | Seri jarak → urutan config, bukan `kode_konfig` alfabet | `packages/domain/src/zona.ts` `tentukanZona` | Menyimpang dari F2-08 | T-078a |
| S-06 | Pemakaian Z-03 dibaca tanpa kunci; tidak menghitung pesanan individu & paket | `sinkron-lokasi.ts` `bacaStatusLokasiDb` | TOCTOU dengan `buatGrup`; zona/gudang dilepas padahal pesanan individu berjalan | T-078a |
| S-07 | `buatGrup` membaca `zona.gudang_id` tanpa kunci | `repo/grup.ts` (~505) | Grup baru tercatat di gudang lama sesudah zona dipindah | T-078a |
| S-08 | `grup.gudang_id` bisa di-UPDATE | `skema/grup.ts`, tanpa trigger | Pelanggaran K1 tidak tertangkap DB | T-078a |
| S-09 | Daftar antar per slot tanpa gudang; panel picking per slot | `skema/pengiriman.ts` `daftar_antar` UK `(slot, versi)`; `repo/pengiriman.ts` | Satu slot campur gudang → muatan & unduhan tercampur | T-080a |
| S-10 | `paket` tanpa `gudang_id` | `skema/pengiriman.ts` | Cakupan & filter perlu join di setiap query | T-080a |
| S-11 | Armada global; FFD memakai semua armada aktif | `skema/ongkir-promo-cod.ts` `armada`; domain `susunDaftarAntar` | Armada gudang A menyusun muatan gudang B; F2-10 tidak bisa dihitung | T-080b |
| S-12 | RBAC admin tanpa cakupan; `/stok` menerima `gudangId` apa pun; rute kontak hanya butuh `pii.lihat` | `packages/domain/src/admin/akses.ts`, `apps/api/src/admin/rute.ts` (hook preValidation ~406–430) | `operasional_gudang` (F2-09) tidak bisa dibatasi | T-078b (+ rute di T-079/T-080a) |
| S-13 | Laporan harian hanya total | `repo/laporan-harian.ts` | B-6 tidak terpenuhi | T-080b |
| S-14 | Katalog tanpa zona & pratinjau promo memakai gudang PUSAT | `katalog/rute.ts` (~372), `apps/api/src/server.ts` (~535) | Harga global → aman; label stok tanpa zona = stok PUSAT | Tetap (MG-06) |
| S-15 | Tidak ada constraint DB `drop_point.gudang_id = zona.gudang_id` | hanya kode sinkron | Z-02 hanya dijaga satu lapis | T-078a |
| S-16 | Tidak ada impor stok CSV (IC-06) | `docs/spec/T-038-import-csv.md` | B-2 butuh CSV stok → impor **terpisah** | T-079 |
| S-17 | `aturStok` tanpa peringatan di bawah stok terikat | `repo/admin-katalog.ts` | Koreksi/pindah fisik diam-diam memicu alokasi parsial | T-079 |
| S-18 | Tidak ada konsistensi DB `reservasi_stok.gudang_id` = gudang grup/pesanan | trigger 0010/0030 hanya baris final | Bug kode bisa mereservasi stok gudang lain | T-078a (dimajukan dari T-079) |
| S-19 | Alert `PICKING_BELUM_TERKIRIM` & `DAFTAR_ANTAR_SIAP` per slot | `apps/worker/src/pengiriman/jobs.ts` | Dua gudang di satu slot → satu alert campur | T-080a |
| S-20 | `INVENTORY_SOURCE` satu nilai untuk semua gudang | `packages/adapters/src/inventori/pabrik.ts` | Tanpa mode campuran | Tetap (MG-07) |

---

## 3. Model & invarian bersama

### 3.1 Invarian

| ID | Invarian | Lapis | Task |
|---|---|---|---|
| MG-I1 | `grup.gudang_id`, `pesanan_individu.gudang_id`, `paket.gudang_id`, `daftar_antar.gudang_id` tidak berubah setelah INSERT (`NEW.gudang_id IS DISTINCT FROM OLD.gudang_id` → `check_violation`) | trigger DB + domain | T-078a (grup), T-080a (paket, daftar antar) |
| MG-I2 | `reservasi_stok.gudang_id` = gudang pemenuhan pemilik baris invoice | trigger DB | T-078a (dimajukan dari T-079) |
| MG-I3 | `paket.gudang_id` = gudang pemenuhan grup/pesanan; setiap `daftar_antar_stop` → `paket.gudang_id = daftar_antar.gudang_id` | trigger DB | T-080a |
| MG-I4 | `drop_point.gudang_id` = `zona.gudang_id` zonanya (Z-02) | constraint trigger DEFERRABLE | T-078a |
| MG-I5 | Zona aktif menunjuk tepat satu gudang aktif dan punya ≥ 1 drop point aktif | skema config + sinkron + CHECK yang ada | T-078a |
| MG-I6 | Stok checkout, reservasi, cut-off, picking, dan stok keluar hanya dari gudang pemenuhan | domain + MG-I2 | T-079, T-080a |
| MG-I7 | Admin TERBATAS hanya membaca/mengubah data dengan `gudang_id` ∈ cakupannya; selain itu 403 (GLOBAL) atau 404 identik (GUDANG) | hook API + repo | T-078b, T-079, T-080a |
| MG-I8 | Perubahan config lokasi tidak pernah menulis ledger, invoice, reservasi, atau status grup/peserta | desain sinkron | T-078a |
| MG-I9 | Harga & modal tidak bergantung gudang | engine tanpa parameter gudang | semua (TC-MG-091) |

### 3.2 Cakupan admin (sumber runtime, B3)

```
CakupanGudang = { jenis: "SEMUA" } | { jenis: "TERBATAS"; gudangIds: ReadonlySet<string> }

peran operasional_gudang ∈ admin.peran  →  TERBATAS (gudangIds = admin_gudang; kosong → semua rute GUDANG 403)
selain itu                              →  SEMUA
```

**Sumber kebenaran saat runtime** = field config rute Fastify, di samping `izinAdmin` (deklarasi `FastifyContextConfig`
di `apps/api/src/admin/rute.ts`):

```ts
cakupanGudang?: "GLOBAL" | "GUDANG" | "DIRI"   // undefined diperlakukan sebagai "GLOBAL"
```

| Kelas | Arti | Admin TERBATAS |
|---|---|---|
| `DIRI` | Data sesi sendiri (`POST /keluar`, `GET /saya`) | Lolos |
| `GLOBAL` / `undefined` | Bawaan semua rute admin yang tidak tercantum sebagai GUDANG/DIRI di tabel API task (§5A.2, §6.3, §7.3, §7A.2) | 403 `TANPA_IZIN` di hook preValidation, sesudah sesi & CSRF dan **sebelum** cek izin rute, validasi body, dan handler; body identik dengan 403 tanpa izin |
| `GUDANG` | Gudang diturunkan dari sumber daya tidak berubah / parameter | Lolos bila izin ada; gudang di luar cakupan → 404 identik dengan id tak ada; daftar disaring di repo dengan `gudangIds` dari sesi |

`INVENTARIS_RUTE` (M10, khusus tes) diberi field `cakupan` yang **dibandingkan** dengan `routeOptions.config.cakupanGudang`
setiap rute terdaftar. Selisih → tes gagal. Rute yang dipindah ke GUDANG tanpa tes lintas gudang → tes gagal.

---

## 4. Urutan kunci (ringkas, rinci ADR-0002 §5)

| Transaksi | Urutan |
|---|---|
| Sinkron lokasi (CLI) | advisory `7015002` → semua `zona` **FOR NO KEY UPDATE** (urut id) → `drop_point` FOR NO KEY UPDATE (urut id) → `gudang` FOR NO KEY UPDATE (urut id) → baca ulang pemakaian → UPDATE/INSERT → DELETE di savepoint dengan `lock_timeout` (gagal → nonaktifkan) → naikkan `lokasi.versi_sinkron` |
| `buatGrup` | `slot_kirim` FOR SHARE → `zona` FOR SHARE → `gudang` FOR SHARE (cek `aktif`; `zona.gudang_id` dibaca di bawah kunci zona, tanpa baca ulang) → `selesaikanTujuan` (alamat FOR SHARE; drop point **tanpa kunci**) → advisory `(akun, slot)` → insert grup/peserta → `akun` FOR SHARE |
| Pesanan individu | advisory `(akun, kunci)` → `slot_kirim` FOR SHARE → `zona` FOR SHARE → `gudang` FOR SHARE → stok → modal → [kapasitas] → invoice → … |
| Gabung / ubah keranjang / terbit (K-22, K-39) / pindah slot host | `grup` FOR UPDATE → `slot_kirim` FOR SHARE (kedua slot urut id untuk pindah) → `gudang` FOR SHARE (`grup.gudang_id`) → stok / advisory → … |
| Cut-off, picking diterima (INSERT paket), status paket, COD, daftar antar | **tanpa** kunci gudang/zona; FK INSERT = KEY SHARE (cocok dengan NO KEY UPDATE) |
| Impor stok / `aturStok` | `sku` FOR NO KEY UPDATE (urut `sku_id`) → `stok_lokasi` FOR UPDATE (urut `gudang_id, sku_id`) |
| Daftar antar J-08 | advisory `daftar-antar:{slot}` |
| Ganti peran / cakupan admin | advisory `admin-peran` (juga diambil trigger eksklusivitas) |

Developer **T-078a** menambah catatan "Posisi lokasi (T-078a)" ke `docs/flow/pembayaran.md` §3 butir 5 di PR yang sama.
Isinya: tabel di atas, FOR NO KEY UPDATE sinkron, dan aturan "tidak ada FOR SHARE/UPDATE pada `drop_point` di transaksi
grup".

---

## 5. T-078a — Config, sinkron, kunci, trigger, katalog dari DB

Branch `task/T-078a-config-sinkron-multi-gudang`.

### 5.1 Kriteria penerimaan

1. **Config N × N (B-1).**
   - `config/lokasi.json` versi 1 tetap sah.
   - Contoh **2 gudang** ada di berkas terpisah `config/lokasi.multi-gudang.example.json` (bukan di
     `config/lokasi.example.json`, yang dipakai uji asap deploy & codespace dengan `MULTI_GUDANG_AKTIF=false`):
     PUSAT + CABANG, masing-masing ≥ 1 zona dengan ≥ 1 drop
     point, dan koordinat fiktif (`uji: true`). Koordinat asli diisi Joseph (M7).
2. **Validasi sinkron (B-1, Z-01).** Konflik keras berikut tidak bisa `--paksa`:
   - zona yang menunjuk gudang yang tidak ada (sudah ada di skema);
   - kode ganda (sudah ada);
   - drop point pindah zona (sudah ada);
   - **lebih dari satu gudang aktif saat `MULTI_GUDANG_AKTIF ≠ true`** (K7), dengan pesan yang menyebut nama env itu.
3. **Tumpang tindih zona (F2-08).**
   - `tentukanZona` memilih drop point terdekat. Bila jaraknya seri (selisih ≤ 1 meter, toleransi floating point, nilai
     teknis), pemenangnya `zona.kode_konfig` alfabet, lalu `drop_point.kode_konfig` alfabet.
   - Sinkron, termasuk mode kering, memberi **peringatan** untuk setiap pasangan drop point dari zona berbeda dengan
     `jarak < radius₁ + radius₂`. Peringatan menyebut kode dan gudang, tanpa koordinat.
4. **Pemakaian Z-03 diperluas.** Pemakaian kini juga mencakup:
   - pesanan individu yang invoicenya belum final atau paketnya belum berstatus akhir;
   - paket belum akhir per drop point dan per gudang pemenuhan.

   Zona pindah gudang, pelepasan entri, dan penonaktifan gudang yang masih punya pemakaian menghasilkan
   `konflikPemakaian` (bisa `--paksa`). `log_audit SINKRON_LOKASI` mencatat `dipaksa[]` dan hitungan per jenis, tanpa PII.
5. **Kunci sinkron tanpa deadlock (B1).**
   - Urutan §4: semua kunci baris yang sudah ada memakai **FOR NO KEY UPDATE**. Pemakaian dibaca **sesudah** kunci.
   - DELETE hanya untuk entri yang tidak dipakai dan tidak dirujuk baris mana pun (cek tanpa kunci; pemeriksaan FK
     pada DELETE mengunci baris perujuk FOR KEY SHARE → siklus dengan pemegang `grup` FOR UPDATE, ADR §5 v0.4), di
     savepoint dengan `SET LOCAL lock_timeout` (nilai teknis). Bila waktu habis atau terkena FK 23503, baris
     dinonaktifkan dan dicatat. Transaksi mutasi grup diulang pada 40P01/40001 (jaring pengaman).
   - Sinkron tidak pernah mengunci slot, grup, reservasi, peserta, invoice, atau saldo.
6. **Kunci pembaca (S-06, S-07, O1).**
   - `buatGrup` dan pesanan individu mengunci `zona` FOR SHARE, lalu `gudang` FOR SHARE, seperti di §4.
     `zona.gudang_id` dibaca di bawah kunci zona (tidak bisa berubah sampai commit). Pesanan individu yang gudang
     rencananya berbeda dari gudang terkunci → ulangi (`RencanaBasi`).
   - Gabung, ubah keranjang, terbit tagihan (manual K-22 dan otomatis K-39), dan pindah slot host mengunci `gudang`
     FOR SHARE dari `grup.gudang_id` sesudah slot.
   - Transaksi grup tidak mengambil FOR SHARE/UPDATE pada `drop_point`.
7. **Gudang pemenuhan tetap (MG-I1, O4).** Trigger `grup_gudang_tetap` BEFORE UPDATE ON `grup`: bila
   `NEW.gudang_id IS DISTINCT FROM OLD.gudang_id` → `check_violation`.
   - Catatan MG-01: bila pemilik memilih "grup belum terbit tagihan ikut gudang baru", pemindahan hanya lewat fungsi
     SECURITY DEFINER milik migrator yang memasang GUC transaksi-lokal `nekat.pindah_gudang_grup` (pola
     `nekat.anonimisasi`, 0002).
   - Trigger mengizinkan perubahan hanya bila GUC itu `on` **dan** grup belum terbit tagihan.
   - Tidak dibangun selama MG-01 masih bawaan.
8. **Z-02 di DB (MG-I4).**
   - Constraint trigger `drop_point_ikut_gudang_zona` (DEFERRABLE INITIALLY DEFERRED) pada `zona` (AFTER UPDATE OF
     `gudang_id`) dan `drop_point` (AFTER INSERT/UPDATE). Saat commit, nilai keduanya wajib sama.
   - Migrasi gagal keras bila data lama melanggar.
9. **Katalog dari DB (K3, O2).**
   - `ambilSnapshot` menurunkan gudang dari `zona.gudang_id` di DB, bukan dari berkas config.
   - Cache pemetaan di proses API divalidasi dengan stempel `konfigurasi['lokasi.versi_sinkron']`, dibaca paling lama
     setiap 5 detik (nilai teknis). Stempel berubah → muat ulang. Sinkron menaikkan stempel di transaksi yang sama
     dengan perubahan. Proses CLI dan API berbeda, jadi cache tidak boleh dibuang dengan cara dalam-proses.
   - Bila sesi pembeli punya **tepat satu** grup berjalan di zona yang diminta, katalog memakai `grup.gudang_id` dan
     `konteksDariGrup` membandingkan dengan gudang itu (S-04). Harga kartu, detail, dan checkout tetap sama.
   - Zona di berkas config yang belum ada di DB → 503 `BELUM_SIAP`.
10. **Drift config ↔ DB.** Job harian menjalankan rencana sinkron **kering**. Selisih ≠ 0 → alert
    `LOKASI_BELUM_DISINKRON` (hitungan langkah per jenis, tanpa koordinat), sekali per hari.
11. **Gudang nonaktif menutup pesanan baru (K2, MG-02).**
    - Transaksi di butir 6 menolak dengan 409 `GUDANG_NONAKTIF` bila gudang yang dikunci nonaktif. Ubah keranjang
      hanya menolak **penambahan** qty; mengurangi/menghapus barang tetap boleh.
    - Sinkron `--kering`/`--paksa` mencetak jumlah grup belum terbit tagihan di gudang yang dilepas (akan dibatalkan
      J-04 dengan alasan `GUDANG_NONAKTIF`).
    - Teks UI: "Gudang untuk pesanan ini sedang tidak menerima pesanan baru."
    - Grup yang sudah terbit tagihan tidak terdampak.
12. **Pra-cek baca-saja (O6).** Perintah `node dist/cli.js periksa-multi-gudang` (paket `@nekat/db`) melaporkan hitungan
    dan id (tanpa PII). Exit code ≠ 0 bila ada temuan. Dijalankan operator sebelum deploy T-078a, T-079, T-080a, dan
    T-080b. Yang diperiksa:
    - Z-02: drop point yang gudangnya ≠ gudang zona;
    - MG-I2: reservasi yang gudangnya ≠ gudang pemenuhan;
    - grup/pesanan yang gudangnya ≠ gudang reservasinya;
    - daftar antar yang stopnya campur gudang;
    - admin `operasional_gudang` tanpa cakupan (setelah T-078b).

    Pemeriksaan yang tabel/kolomnya belum ada dilewati dengan catatan.
13. **Satu gudang = perilaku lama.** Semua tes yang ada lulus tanpa perubahan ekspektasi, kecuali tes urutan seri
    `tentukanZona` bila ada.

### 5.2 Data, API, tes

**5.2.1 Data (migrasi T-078a)**

| Objek | Perubahan |
|---|---|
| trigger `grup_gudang_tetap` | §5.1 butir 7 |
| constraint trigger `drop_point_ikut_gudang_zona` | §5.1 butir 8 |
| `konfigurasi['lokasi.versi_sinkron']` | baris awal `{ "versi": 1 }`; ditulis hanya oleh sinkron |
| `log_audit.jenis` (bila dibatasi) | `LOKASI_BELUM_DISINKRON` |
| `config/lokasi.example.json` | contoh 2 gudang |
| `.env.example` | `MULTI_GUDANG_AKTIF=false` (komentar F2-30, MG-09); E2E & tes integrasi menyetel `true` |

**5.2.2 API**

| Rute / perintah | Perubahan |
|---|---|
| `GET /api/katalog/produk[/:id]` | bentuk sama; sumber gudang = DB / grup sesi |
| `POST /api/grup`, gabung, terbit, pindah slot host, `POST /api/pesanan-individu` | + 409 `GUDANG_NONAKTIF` |
| CLI sinkron lokasi | keluaran kering per gudang, peringatan tumpang tindih, pemakaian diperluas, galat pagar K7 |
| CLI `periksa-multi-gudang` | baru (butir 12) |

**5.2.3 Kelas rute:** tidak ada rute admin baru di T-078a.

**5.2.4 Tes**

| ID | Jenis | Isi |
|---|---|---|
| TC-MG-001 | unit domain | `tentukanZona` seri → zona alfabet, lalu drop point alfabet; urutan berkas dibalik → hasil sama |
| TC-MG-002 | unit | peringatan tumpang tindih per pasangan; tanpa koordinat di teks |
| TC-MG-003 | unit | pagar K7: `false` + 2 gudang aktif → konflik keras walau `--paksa`; `true` → lolos |
| TC-MG-004 | unit | pemakaian Z-03 menghitung pesanan individu & paket belum akhir |
| TC-MG-005 | int PG16 | sinkron 2×2: buat, idempoten (0 langkah, 0 log), drop point mewarisi gudang zona, stempel naik hanya bila ada perubahan |
| TC-MG-006 | int | zona pindah gudang dengan slot DIBUKA → ditolak; `--paksa` → sukses + log `dipaksa`; grup lama tetap gudang lama |
| TC-MG-007 | int | gudang dilepas dengan grup belum final → ditolak; `--paksa` → `aktif=false`, baris tetap |
| TC-MG-008 | int | `grup_gudang_tetap`: UPDATE nilai berbeda ditolak; UPDATE kolom lain lolos |
| TC-MG-009 | int | Z-02: UPDATE `drop_point.gudang_id` ≠ zona → gagal saat commit; sinkron pindah zona (zona + drop point, satu transaksi) → lolos |
| TC-MG-010 | int | migrasi gagal keras pada fixture yang melanggar Z-02 |
| TC-MG-011 | int | `buatGrup` sesudah sinkron memindah zona → gudang baru |
| TC-MG-012 | int paralel | sinkron memindah zona vs `buatGrup` ×8 bersamaan: setiap grup yang commit sebelum sinkron membuat sinkron menolak (pemakaian terlihat); sesudahnya → gudang baru; tanpa deadlock (`lock_timeout` tes) |
| TC-MG-013 | int paralel | sinkron menghapus drop point vs `buatGrup` yang memilih drop point itu: tanpa deadlock; hapus jatuh ke nonaktif bila dirujuk |
| TC-MG-014 | int API | berkas config diubah tanpa sinkron → katalog tetap gudang DB |
| TC-MG-015 | int API | sesi dengan satu grup di gudang lama (zona sudah pindah) → kartu & detail memakai gudang grup; harga kartu = detail = checkout |
| TC-MG-016 | int API | gudang nonaktif: buat/gabung/terbit/pesanan individu → 409; grup sudah terbit tagihan tidak terdampak |
| TC-MG-021 | int | drift → alert sekali per hari |
| TC-MG-023 | int paralel (B1, O1) | sinkron menonaktifkan gudang vs gabung & terbit tagihan ×8: tanpa deadlock; tidak ada gabung/terbit yang commit **sesudah** sinkron commit dengan gudang nonaktif |
| TC-MG-024 | int paralel (B1) | sinkron (pindah zona + nonaktifkan gudang) vs penerbitan pesanan individu ×8 (INSERT `pesanan_individu`, FK gudang): tanpa deadlock, hasil konsisten |
| TC-MG-025 | int paralel (B1) | sinkron vs cut-off J-05 + picking diterima (INSERT paket: KEY SHARE gudang & drop point): tanpa deadlock; cut-off & picking tidak menunggu sinkron lebih dari satu transaksi |
| TC-MG-026 | int (O10) | `MULTI_GUDANG_AKTIF=false`: config 2 gudang → sinkron ditolak, DB tidak berubah, stempel tidak naik; config 1 gudang → semua jalur lama berjalan |
| TC-MG-027 | int (O2) | dua proses: sinkron di proses CLI terpisah → API melayani pemetaan baru paling lama 5 detik + 1 permintaan kemudian |
| TC-MG-028 | int (O6) | `periksa-multi-gudang`: data bersih → exit 0; fixture melanggar tiap aturan → exit ≠ 0 dengan hitungan benar; tidak menulis apa pun |
| TC-MG-022 | regresi | suite satu gudang lulus tanpa perubahan ekspektasi |

---

## 5A. T-078b — Peran `operasional_gudang`, cakupan, klasifikasi M10

Branch `task/T-078b-peran-gudang`.

### 5A.1 Kriteria penerimaan

1. **Peran (F2-09, B-4).**
   - `operasional_gudang` ditambahkan ke `PERAN_ADMIN`, seed, dan migrasi.
   - Izin bawaannya: `stok.ubah`, `pengiriman.lihat`, `pengiriman.ubah_status`, `pengiriman.serah_kode`,
     `pengiriman.unduh_kontak`, dan `pii.lihat` (MG-03). `stok.impor` menyusul di T-079.
   - **Tanpa** izin harga, promo, saldo, pencairan, tagihan, dana, konfigurasi, COD (termasuk `pengiriman.retur`, yang
     dirutekan di bawah `/cod`), grup, pesanan, laporan, produk, dan admin.
2. **`admin_gudang` & eksklusivitas (MG-04, O5).**
   - `operasional_gudang` tidak bisa digabung dengan peran lain.
   - Trigger `admin_peran_operasional_eksklusif` pada INSERT **dan** UPDATE `admin_peran` mengambil
     `pg_advisory_xact_lock(hashtext('admin-peran'))`, lalu menolak gabungan (`check_violation`). Dua transaksi yang
     menambah peran berbeda secara bersamaan tidak bisa lolos keduanya.
   - Trigger `admin_gudang_butuh_peran` pada INSERT `admin_gudang`: admin wajib berperan `operasional_gudang`.
   - Melepas peran menghapus baris `admin_gudang` dalam transaksi yang sama.
3. **CLI.** `cli-admin.js peran --hp … --peran operasional_gudang --gudang kode1[,kode2] --oleh …`.
   - Cakupan diganti seluruhnya, dan gudang harus ada.
   - `--gudang` wajib untuk `operasional_gudang` dan ditolak untuk peran lain.
   - Tercatat `log_audit ADMIN_CAKUPAN_GUDANG` (sebelum → sesudah, kode gudang saja), di bawah advisory `admin-peran`.
4. **Sesi.** `admin-auth.ts` memuat `cakupan` di setiap permintaan, bersama izin. TERBATAS dengan nol gudang →
   semua rute GUDANG 403 `TANPA_IZIN` + alert `ADMIN_TANPA_CAKUPAN` (sekali per hari per admin).
5. **Hook runtime (B3).**
   - `FastifyContextConfig` ditambah `cakupanGudang?: "GLOBAL" | "GUDANG" | "DIRI"`.
   - Hook preValidation admin, sesudah sesi & CSRF dan sebelum cek `izinAdmin`, menjalankan aturan ini:
     `cakupan.jenis = TERBATAS ∧ (config.cakupanGudang ?? "GLOBAL") === "GLOBAL"` → 403 `TANPA_IZIN`.
   - Rute `DIRI`: `POST /keluar`, `GET /saya`. Rute `GUDANG` di T-078b: `GET /api/admin/gudang`.
   - Semua rute lain tetap `undefined` (GLOBAL) sampai dipindah di T-079/T-080a.
6. **`GET /api/admin/gudang`** (kelas GUDANG): TERBATAS → hanya gudang cakupan. `GET /api/admin/saya` + `cakupan`.
7. **Klasifikasi M10.**
   - `INVENTARIS_RUTE` diberi field `cakupan`.
   - Tes inventaris membandingkannya dengan `routeOptions.config.cakupanGudang` setiap rute terdaftar (lewat hook
     `onRoute`).
   - `akses-lintas-akun.int.test.ts` menambah admin TERBATAS: GLOBAL → 403 walau semua izin dipegang; GUDANG → skenario
     lintas gudang wajib ada per rute.
8. **Satu gudang:** admin lama = SEMUA, sehingga tidak ada perubahan perilaku.

### 5A.2 Data, API, tes

**Data (migrasi T-078b):**
- `admin_gudang`: `admin_id` FK RESTRICT, `gudang_id` FK **RESTRICT** (pagar `periksaFkLokasi`), `dibuat_pada`,
  `dibuat_oleh` text; PK `(admin_id, gudang_id)`; indeks `(gudang_id)`.
- Peran & `peran_izin` sesuai butir 1 (pola 0033).
- Trigger butir 2.
- `log_audit.jenis`: `ADMIN_CAKUPAN_GUDANG`, `ADMIN_TANPA_CAKUPAN`.

Tidak ada isi ulang data.

**API (kelas rute):**

| Rute | Kelas | Perubahan |
|---|---|---|
| `POST /api/admin/keluar`, `GET /api/admin/saya` | DIRI | `/saya` + `cakupan: {jenis:"SEMUA"} \| {jenis:"TERBATAS", gudang:[{id,kode,nama}]}` |
| `GET /api/admin/gudang` | GUDANG | TERBATAS → gudang cakupan; + `aktif`, `jumlahZonaAktif` |
| Semua rute admin lain | GLOBAL (`undefined`) | TERBATAS → 403 |

**Tes:**

| ID | Jenis | Isi |
|---|---|---|
| TC-MG-017 | int | eksklusivitas: gabungan peran ditolak (INSERT & UPDATE); dua transaksi paralel (tambah `admin` vs tambah `operasional_gudang`) → tepat satu lolos; `admin_gudang` tanpa peran ditolak; CLI tanpa `--gudang` ditolak; ganti cakupan tercatat |
| TC-MG-018 | int API (M10) | setiap rute GLOBAL: TERBATAS yang memegang SEMUA izin → 403 identik dengan tanpa izin; admin SEMUA tidak terdampak |
| TC-MG-019 | int API | `GET /gudang` TERBATAS → gudang cakupan saja; nol cakupan → 403 + alert |
| TC-MG-020 | unit | inventaris ≠ config runtime → gagal; rute admin tanpa entri inventaris → gagal |
| TC-MG-029 | unit API runtime (B3) | app tes mendaftarkan rute admin **tanpa** `cakupanGudang` (dan dengan `izinAdmin` yang dipegang) → TERBATAS 403 `TANPA_IZIN`, handler tidak dipanggil; SEMUA → 200 |

---

## 6. T-079 — Stok per gudang

Branch `task/T-079-stok-per-gudang`.

### 6.1 Kriteria penerimaan

1. **Panel stok (B-2).**
   - `GET/PUT /api/admin/stok` berkelas `GUDANG`, dan `gudangId` di luar cakupan → 404 identik.
   - Pemilih gudang wajib bila gudang > 1. Satu gudang tetap terpilih otomatis.
   - Baris stok menampilkan `tersedia`, `terikat`, dan `bebas = tersedia − terikat`. `terikat` = Σ reservasi AKTIF
     ditambah unit teralokasi grup HARGA_TERKUNCI yang belum dipicking (T-009 §9).
   - Gudang nonaktif berlabel "Nonaktif". Ubah stok tetap boleh, dan tercatat.
2. **Di bawah terikat (MG-10).**
   - `tersedia < terikat` wajib menyertakan `konfirmasiDiBawahTerikat: true`. Tanpa itu → 409 `STOK_DI_BAWAH_TERIKAT`
     beserta angka `terikat`.
   - Dengan konfirmasi → tersimpan + `log_audit STOK_DI_BAWAH_TERIKAT`.
   - Tidak ada uang yang bergerak saat itu. Alokasi parsial terjadi lewat jalur cut-off (F-09).
3. **Impor CSV stok (S-16).** Impor **terpisah** dari impor produk, sehingga IC-06 tetap berlaku.
   - Mode `local` saja. Mode `gudang` → 409 `STOK_HANYA_BACA`.
   - Izin baru `stok.impor`, kelas GUDANG, + TOTP ulang + alasan 3–500.
   - Kolom: `sku_sumber`, `kode_gudang`, `tersedia` (bulat ≥ 0, satuan dasar), dan opsional `tersedia_sebelum`.
   - Pembacaan aman, batas berkas, dan `selCsv` memakai fungsi T-038 §2.1 yang sama (dipakai ulang, tidak disalin).
   - **`kode_gudang` kosong:** gudang (aktif + nonaktif-berjalan) = 1 → gudang itu; lebih dari 1 →
     `KODE_GUDANG_WAJIB`.
   - Tak dikenal atau di luar cakupan → galat **sama**, `GUDANG_TIDAK_DIKENAL`.
   - Pasangan `(sku_sumber, kode_gudang)` ganda → `BARIS_GANDA`.
   - Penerapan **satu transaksi untuk seluruh berkas**. Urutan kunci §4. Satu baris galat → tidak ada yang diterapkan.
   - Idempoten per `kunci` + hash berkas (pola `impor_produk`). Pratinjau BARU/UBAH/TETAP/GALAT + peringatan
     `DI_BAWAH_TERIKAT` yang wajib dicentang.
4. **Sinkron Gudang per lokasi (S-01, O3).** *(Sudah dibangun di T-078a.)*
   - Galat **tingkat permintaan** (`DITOLAK`, `DATA_TIDAK_VALID`, `KONFLIK_IDEMPOTENSI`, dengan `lingkup = "PERMINTAAN"`)
     → hentikan batch lokasi itu saja, lalu lanjut ke lokasi berikutnya.
   - Galat **tingkat sumber** (`lingkup = "SUMBER"`) → hentikan fase stok seluruhnya, seperti sekarang, karena semua
     lokasi memakai host yang sama (MG-07).
     - Bawaannya: `SUMBER_TIDAK_TERJANGKAU` dan `DIBATASI`.
     - HTTP 401/403 tanpa konteks lokasi dan konfigurasi adapter yang tidak sah juga dipetakan adapter ke `DITOLAK`
       dengan `lingkup = "SUMBER"`.
   - `InventoryError` ditambah field opsional `lingkup: "SUMBER" | "PERMINTAAN"`. Ini perubahan aditif pada kontrak
     T-009 §4, dan bawaannya diturunkan dari kode.
   - `HasilSinkron.gagal[]` memuat `lokasi` (kode_konfig). Alert `SINKRON_STOK_LOKASI_GAGAL` per lokasi, maksimal sekali
     per jam.
   - Modal tetap global, satu kali per putaran.
5. **Pemetaan lokasi (K2, S-02).** *(Sudah dibangun di T-078a.)*
   - `lokasiKeSumber(id)` memetakan **setiap** gudang yang ada, aktif atau tidak. `null` hanya bila id tidak ada.
   - `lokasiAktif()` mengembalikan gudang aktif, ditambah gudang nonaktif yang masih punya pekerjaan berjalan, urut id.
6. **Adapter.**
   - Satu instans `GudangApiInventory` (IG-03), dengan `lokasi` = `kode_konfig`.
   - Respons yang memuat `lokasi` ≠ yang diminta dibuang. Ini sudah berlaku di `getStok`; terapkan juga di konfirmasi
     dan picking.
7. **Reservasi = gudang pemenuhan (MG-I2, S-18).** *(Sudah dibangun di T-078a.)* Trigger `reservasi_gudang_pemenuhan` (INSERT/UPDATE): `gudang_id`
   wajib = `grup.gudang_id` (lewat baris invoice → invoice) atau `pesanan_individu.gudang_id`. Migrasi gagal keras pada
   data lama yang melanggar (pra-cek §5.1 butir 12).
8. **Katalog & checkout (F-20).** T-009 tes 11 diperluas ke dua gudang.
9. **Mode lokal stok keluar (T-066).** Hanya dari `reservasi_stok.gudang_id`.

### 6.2 Data (migrasi T-079)

| Objek | Perubahan |
|---|---|
| `izin` / `peran_izin` | `stok.impor` → owner, admin, operasional_senior, operasional_gudang |
| `impor_stok` | baru (pola `impor_produk`): `id`, `admin_id`, `kunci` UK, `hash_berkas`, `nama_berkas`, `ringkasan` jsonb (hitungan per aksi & gudang, tanpa isi baris), `alasan`, `dibuat_pada`; append-only |
| trigger `reservasi_gudang_pemenuhan` | butir 7 |
| `log_audit.jenis` | `STOK_DI_BAWAH_TERIKAT`, `SINKRON_STOK_LOKASI_GAGAL`, `IMPOR_STOK` |

### 6.3 API (kelas GUDANG kecuali disebut)

| Rute | Izin | Isi |
|---|---|---|
| `GET /api/admin/stok?gudangId=` | `stok.ubah` | + `terikat`, `bebas`, `gudang {kode, nama, aktif}` |
| `PUT /api/admin/stok` | `stok.ubah` | + `konfirmasiDiBawahTerikat?`; + 409 `STOK_DI_BAWAH_TERIKAT` |
| `GET /api/admin/impor-stok/template?pemisah=` | `stok.impor` | CSV contoh fiktif (`CONTOH-*` selalu ditolak) |
| `POST /api/admin/impor-stok/pratinjau` | `stok.impor` | `{berkasBase64, namaBerkas?}` → `{hashBerkas, ringkas, baris[], bisaDiterapkan, tandaPratinjau, kunci, pernahDiterapkan}` |
| `POST /api/admin/impor-stok/terapkan` | `stok.impor` + TOTP | `{berkasBase64, hashBerkas, tandaPratinjau, kunci, alasan, kodeTotp, konfirmasiDiBawahTerikat?}` → `{id, diulang, ringkasan}` |

### 6.4 Tes

| ID | Jenis | Isi |
|---|---|---|
| TC-MG-030 | unit domain | CSV: kode kosong + 1 gudang / + 2 gudang; tak dikenal = di luar cakupan (identik); ganda; formula; angka tidak sah |
| TC-MG-031 | int | impor atomik; pindah A→B dua baris; ulang `kunci` → `diulang` |
| TC-MG-032 | int paralel | dua impor + `aturStok` bersilangan ×8 → tanpa deadlock |
| TC-MG-033 | int | di bawah terikat: tanpa konfirmasi 409, dengan konfirmasi tersimpan + log; tanpa baris ledger/invoice |
| TC-MG-034 | kontrak T-009 | tes 11 dua gudang, `local` & `gudang` mock; respons lokasi lain dibuang |
| TC-MG-035 | int worker | lokasi A `DITOLAK` (`PERMINTAAN`) → B tersimpan segar; `gagal[]` memuat kode A; alert per jam |
| TC-MG-036 | int | mode lokal: picking A mengurangi stok A saja |
| TC-MG-037 | int | `lokasiKeSumber` gudang nonaktif → tetap kode; `lokasiAktif` memuat nonaktif berjalan saja |
| TC-MG-038 | int (regresi S-02) | gudang nonaktif paksa dengan grup TAGIHAN_TERBIT → cut-off memakai stok nyata → alokasi penuh, **tanpa refund** |
| TC-MG-039 | int | trigger reservasi gudang lain → ditolak |
| TC-MG-040 | int API (M10) | TERBATAS A → `gudangId`/`kode_gudang` B → 404 / `GUDANG_TIDAK_DIKENAL` identik dengan acak; B tidak berubah |
| TC-MG-041 | unit web | pemilih gudang, kolom terikat/bebas, label Nonaktif, dialog konfirmasi |
| TC-MG-042 | int API | katalog zona A vs zona B → stok masing-masing; harga identik |
| TC-MG-043 | int worker (O3) | `SUMBER_TIDAK_TERJANGKAU` di lokasi pertama → fase stok berhenti (tanpa panggilan lokasi lain); 401 dari host → `lingkup SUMBER` → berhenti; `DITOLAK` per lokasi → lanjut |

---

## 7. T-080a — Paket & daftar antar bergudang, picking, panel, cakupan

Branch `task/T-080a-picking-antar-per-gudang`.

### 7.1 Kriteria penerimaan

1. **`paket.gudang_id` (MG-I1, MG-I3, B2).**
   - **Penulis baru mengisi eksplisit** dari grup/pesanan.
   - Trigger BEFORE INSERT mengisi bila NULL (jendela deploy kode lama) dan menolak bila diisi berbeda dari gudang
     pemenuhan.
   - Tidak bisa berubah: `cek_paket_status_maju` diperluas lewat `CREATE OR REPLACE` dari versi terakhir di repo,
     **sesudah** isi ulang.
2. **`daftar_antar.gudang_id` (K5, B2).**
   - **J-08 wajib mengisi** gudang di header. Header ditulis sebelum stop, dan satu slot bisa memuat dua gudang, sehingga
     tidak ada "isi otomatis dari stop".
   - Trigger BEFORE INSERT pada `daftar_antar`, **hanya bila NULL**, mengisi dari gudang zona slot. Ini khusus jendela
     deploy kode lama, yang benar selama `MULTI_GUDANG_AKTIF=false` (K7). Trigger ini diganti "tolak bila NULL" di
     T-080b.
   - Trigger BEFORE INSERT pada `daftar_antar_stop`: `paket.gudang_id` wajib = `daftar_antar.gudang_id`.
   - Kolom tidak bisa berubah. `daftar_antar_append_only` sudah menolak semua UPDATE.
3. **Isi ulang di bawah append-only (B2).** Dalam transaksi migrasi, berurutan:
   1. `ALTER TABLE daftar_antar DISABLE TRIGGER daftar_antar_append_only`;
   2. `UPDATE` dari gudang paket stop (wajib tepat satu per daftar; lebih dari satu → `RAISE` → migrasi gagal); daftar
      tanpa stop diisi dari gudang zona slot;
   3. `ENABLE TRIGGER`.

   `paket` diisi ulang tanpa bypass (status tidak berubah, kolom baru belum diperiksa). Pintu GUC permanen **tidak**
   dipakai (ADR alternatif I).
4. **Panel picking & antar per gudang (B-3, F2-11).**
   - `GET /api/admin/pengiriman/slot` (GUDANG) mengembalikan `perGudang[]` per slot.
     - TERBATAS → hanya slot dengan pekerjaan gudang cakupan.
     - Filter `gudangId` di luar cakupan → 404 identik.
   - `GET …/slot/:id?gudangId=` mengembalikan bagian per gudang.
     - TERBATAS disaring ke cakupan. Slot tanpa pekerjaan gudang cakupan → 404 identik.
   - Daftar picking per SKU dihitung per gudang, tidak pernah dijumlah lintas gudang.
5. **Unduhan (O-12).**
   - `picking/unduh` dan `antar/unduh` + `gudangId`. Slot lebih dari 1 gudang tanpa `gudangId` → 422 `GUDANG_WAJIB`.
   - Di luar cakupan → 404.
   - Unduhan berkontak tetap butuh `pii.lihat` + `pengiriman.unduh_kontak` + TOTP. Log memuat `gudang_id`, dan nama
     berkas memuat kode gudang.
6. **Aksi paket.** `…/paket/:paketId/{status,verifikasi-titik,kontak,serah-kode}` berkelas GUDANG. Paket di luar
   slot URL **atau** di luar cakupan → 404 identik. Cek dari `paket.gudang_id` dilakukan sebelum kunci.
7. **J-08 per gudang.**
   - Calon disusun per `(slot, gudang)` di bawah advisory `daftar-antar:{slot}`. Versi naik per slot.
   - Himpunan paket `(slot, gudang)` sama → tidak ada versi baru.
   - Picking MENUNGGU di A tidak menunda B.
   - FFD sementara memakai armada global (perilaku lama). Armada per gudang menyusul di T-080b.
   - Alert `DAFTAR_ANTAR_SIAP` dan `PICKING_BELUM_TERKIRIM` dikirim per `(slot, gudang)`.
8. **Picking.**
   - `lokasiId` = gudang pemenuhan, termasuk gudang nonaktif berjalan. Pesanan individu & COD mengikuti
     `pesanan_individu.gudang_id`.
   - Antar gagal → drop point pusat zona (O-11). Paket tetap milik gudang pemenuhannya (MG-13).
9. **Cut-off per gudang.** J-05 per grup dengan `lokasiId = grup.gudang_id`. Galat/timeout lokasi A tidak
   menghentikan grup B di slot yang sama. Jadwal tetap per slot.
10. **Rute kontak peserta grup** (`/grup/:id/peserta/:pid/kontak`) tetap GLOBAL → TERBATAS 403 walau memegang
    `pii.lihat`.

### 7.2 Data (migrasi T-080a)

| Objek | Perubahan |
|---|---|
| `paket.gudang_id` | uuid **NULL** FK `gudang` RESTRICT; isi ulang; trigger isi-bila-NULL + konsistensi; `cek_paket_status_maju` mengunci kolom; indeks `(gudang_id, slot_kirim_id, status)` |
| `daftar_antar.gudang_id` | uuid **NULL** FK RESTRICT; isi ulang di bawah `DISABLE/ENABLE TRIGGER`; trigger isi-bila-NULL (gudang zona slot); UK lama dipertahankan; indeks `(slot_kirim_id, gudang_id, versi DESC)` |
| trigger `daftar_antar_stop_gudang` | MG-I3 |

### 7.3 API

| Rute | Izin | Kelas | Perubahan |
|---|---|---|---|
| `GET /api/admin/pengiriman/slot` | `pengiriman.lihat` | GUDANG | + `?gudangId`; + `perGudang[]` |
| `GET /api/admin/pengiriman/slot/:id` | `pengiriman.lihat` | GUDANG | + `?gudangId`; bagian per gudang |
| `POST …/slot/:id/picking/unduh`, `…/antar/unduh` | seperti T-040 | GUDANG | + `gudangId` (422 `GUDANG_WAJIB`) |
| `POST …/slot/:slotId/paket/:paketId/*` (4 rute) | seperti T-040/T-062/T-071 | GUDANG | 404 identik di luar cakupan |
| `GET /api/admin/slot` | `grup.lihat` | GLOBAL | + `gudang` (penerima zona) per slot |

### 7.4 Tes

| ID | Jenis | Isi |
|---|---|---|
| TC-MG-062 | int | isi ulang `paket`/`daftar_antar` data satu gudang; fixture campur gudang → migrasi gagal |
| TC-MG-063 | int | trigger: paket isi-bila-NULL, ditolak bila berbeda, tidak bisa diubah; stop gudang lain ditolak |
| TC-MG-064 | int worker | slot berisi grup A & B (zona pindah paksa di tengah slot) → dua daftar antar, versi 1 & 2; ulang → tanpa versi baru |
| TC-MG-065 | int worker | picking MENUNGGU di A tidak menunda B |
| TC-MG-066 | int worker | cut-off: timeout lokasi A → grup A diulang, grup B HARGA_TERKUNCI di putaran yang sama |
| TC-MG-067 | int worker | payload picking memuat `lokasi` gudang pemenuhan; pesanan individu & COD memakai gudang pesanan |
| TC-MG-068 | int API (M10) | setiap rute pengiriman: TERBATAS A → B 404 identik, tanpa efek & tanpa `log_admin`; kontrol positif A |
| TC-MG-069 | int API | unduh: slot 2 gudang tanpa `gudangId` → 422; berkontak A + TOTP → 200 + log bergudang; B → 404 |
| TC-MG-070 | int API | TERBATAS → kontak peserta grup 403 walau `pii.lihat` |
| TC-MG-071 | int | antar gagal paket gudang lama → drop point pusat zona; `paket.gudang_id` tetap; muncul di daftar antar gudang lama |
| TC-MG-076 | int (B2, jendela deploy) | INSERT `daftar_antar` & `paket` gaya kode lama (tanpa `gudang_id`) setelah migrasi → terisi benar; INSERT `daftar_antar` gudang eksplisit → dipakai apa adanya |
| TC-MG-077 | int (B2) | setelah migrasi `daftar_antar_append_only` aktif kembali: UPDATE/DELETE ditolak |
| TC-MG-075 | regresi | satu gudang: daftar antar & unduhan identik dengan sebelum migrasi |

---

## 7A. T-080b — Armada per gudang, kapasitas, laporan v3, pengetatan

Branch `task/T-080b-armada-laporan-gudang`.

### 7A.1 Kriteria penerimaan

1. **Armada gudang (B-5, S-11, MG-08).**
   - Kandidat FFD per gudang = `armada_gudang.aktif` ∧ `armada.aktif` ∧ kapasitas terisi.
   - Tanpa kandidat → semua paket "belum mendapat armada" + alert `ARMADA_GUDANG_KOSONG`.
   - Rute panel `armada_gudang` berizin `ongkir.ubah`, kelas GLOBAL, dengan kunci optimistik, alasan wajib, dan
     `log_admin`.
2. **Peringatan kapasitas (F2-10, CD-06, O9).** Kapasitas tetap ditegakkan per slot per zona. Panel slot dan pengiriman
   menampilkan **peringatan** (tidak pernah blokir) per gudang `g` dan slot `s`, untuk semua slot di tanggal yang sama
   dengan jendela beririsan `s`. Dua angka dibandingkan dengan Σ (`armada.kapasitas_gram` × `armada_gudang.jumlah_unit`)
   armada aktif `g`:
   - **Rencana:** Σ `kapasitas_gram` slot (DIBUKA/DITUTUP) zona dengan `zona.gudang_id = g` → peringatan
     `KAPASITAS_RENCANA_MELEBIHI_ARMADA`.
   - **Muatan aktual:** muatan CD-06 (berat baris BARANG tagihan hidup) yang diatribusikan ke **gudang pemenuhan**
     (`grup.gudang_id` / `pesanan_individu.gudang_id`), bukan ke gudang zona saat ini → peringatan
     `MUATAN_MELEBIHI_ARMADA`. Setelah zona pindah, muatan grup lama tetap dihitung untuk gudang lama.

   Angka yang belum terisi → "kapasitas armada gudang belum diisi", tanpa perhitungan.
3. **Laporan harian v3 (B-6, N-11).**
   - Isi `hitungan.perGudang`, dengan dimensi `kode_konfig` gudang pemenuhan: grup ditutup/tercapai/batal, pesanan
     lunas/selesai, paket per status akhir, outbox PICKING gagal, tinjauan `PICKING_GAGAL`, `STOK_NEGATIF`, dan gudang
     nonaktif berjalan.
   - `nominal.perGudang` hanya di panel ber-TOTP dengan `laporan.keuangan`.
   - Repeat rate tetap global. v1/v2 tidak diubah.
   - Satu gudang → `perGudang` berisi satu entri yang sama dengan total.
   - **B-6 baru terpenuhi sebagian (O8):** rincian di WA-30 menunggu template baru disetujui Meta (MG-05). Sampai itu,
     WA tetap total dan rincian per gudang hanya di panel.
4. **Alert `GUDANG_NONAKTIF_BERJALAN`** harian per gudang sampai pekerjaannya nol.
5. **Pengetatan (B2).**
   - Isi sisa NULL di `paket` dan `daftar_antar` dengan aturan T-080a, lalu `CHECK (gudang_id IS NOT NULL) NOT VALID`,
     lalu `VALIDATE`.
   - Trigger isi-bila-NULL `daftar_antar` diganti "tolak bila NULL".
   - Isi ulang `daftar_antar` kembali memakai `DISABLE/ENABLE TRIGGER` di transaksi migrasi.
   - Deploy T-080b **sesudah** kode T-080a berjalan (pra-cek §5.1 butir 12).
   - Catatan dari review T-080a: selama kolom masih NULL-able, paket/daftar antar ber-`gudang_id` NULL tidak
     terlihat oleh admin TERBATAS (dianggap di luar cakupan) dan tidak masuk J-08 per gudang. Sesudah `VALIDATE`,
     hapus cabang NULL di `paketDalamCakupan`/`bacaPerGudang` dan jadikan pra-cek `PAKET_DAFTAR_ANTAR_GUDANG_NULL`
     pagar keras migrasi. Sinkronkan juga FFD (armada per gudang) dengan `bangunDaftarAntar(slot, gudang)`.

### 7A.2 Data, API, tes

**Data (migrasi T-080b):**
- `armada_gudang`: `gudang_id` FK RESTRICT, `armada_kode` FK, `aktif` NN bawaan false, `jumlah_unit` integer NULL
  `CHECK (> 0)`, kolom audit; PK `(gudang_id, armada_kode)`. Isi ulang: gudang × armada, dengan `aktif = armada.aktif`
  dan `jumlah_unit` NULL.
- Pengetatan butir 5.
- `log_audit.jenis`: `ARMADA_GUDANG_KOSONG`, `GUDANG_NONAKTIF_BERJALAN`, `ARMADA_GUDANG_UBAH`.
- `laporan_harian` tanpa perubahan kolom (`versi` 3).

**API:**

| Rute | Izin | Kelas | Perubahan |
|---|---|---|---|
| `GET /api/admin/ongkir/gudang/:kode/armada` | `ongkir.ubah` | GLOBAL | baru |
| `PUT /api/admin/ongkir/gudang/:kode/armada/:armada` | `ongkir.ubah` | GLOBAL | baru: `{aktif, jumlahUnit \| null, alasan, versiSebelum}` |
| `GET /api/admin/slot`, `GET /api/admin/pengiriman/slot` | seperti sebelumnya | seperti sebelumnya | + `peringatanArmada[]` |
| `GET /api/admin/laporan/:tanggal`, `POST …/nominal`, `POST /laporan/unduh` | seperti T-041 | GLOBAL | + `perGudang` (v3); CSV + kolom `gudang` |

**Tes:**

| ID | Jenis | Isi |
|---|---|---|
| TC-MG-060 | unit domain | FFD per gudang memakai armada gudang saja; tanpa armada → semua "belum mendapat armada" |
| TC-MG-061 | unit domain | peringatan rencana: irisan jendela, angka kosong → "belum diisi", tidak pernah blokir |
| TC-MG-078 | int (O9) | zona pindah A→B: muatan grup lama tetap dihitung untuk A, slot rencana dihitung untuk B |
| TC-MG-072 | int API | `armada_gudang` PUT: 409 optimistik, alasan wajib, log; TERBATAS → 403 |
| TC-MG-073 | int worker | laporan v3 per gudang pemenuhan; nominal hanya lewat rute ber-TOTP; v1/v2 tidak berubah |
| TC-MG-074 | int worker | alert nonaktif berjalan berhenti saat pekerjaan nol |
| TC-MG-079 | int (B2) | pengetatan: data bersih → `VALIDATE` lolos; INSERT tanpa gudang sesudahnya ditolak; append-only tetap aktif |

---

## 7B. T-080c — E2E dua gudang

Branch `task/T-080c-e2e-dua-gudang`.

- Berkas `apps/e2e/tests/multi-gudang.spec.ts`.
- Fixture `lokasi.multi-gudang.e2e.json`: 2 gudang × 2 zona, koordinat fiktif.
- `MULTI_GUDANG_AKTIF=true`, dijalankan di mode `local` dan `gudang` mock (fase-2.md §2.2 butir 2).

| ID | Skenario |
|---|---|
| E2E-MG-01 | Pembeli zona A dan zona B membuat grup di slot hari yang sama → stok gudang masing-masing, harga identik → reservasi per gudang → cut-off → picking `lokasi` benar → daftar antar terpisah |
| E2E-MG-02 | `operasional_gudang` A (kata sandi + TOTP) → hanya gudang A di stok & pengiriman; URL slot/paket B → "tidak ditemukan"; unduh daftar antar berkontak A dengan TOTP berhasil |
| E2E-MG-03 | Stok A habis, B ada → zona A "Stok habis" (K-20), zona B bisa checkout; stok B tidak berkurang oleh pesanan A |
| E2E-MG-04 | Impor CSV stok dua gudang (admin SEMUA) → pratinjau → terapkan dengan TOTP → angka baru per gudang |
| E2E-MG-05 | Mode `gudang` mock: lokasi A `DITOLAK` → zona A "Stok sedang dicek", zona B normal (IG-02) |

Regresi gabungan T-078a–T-080c:
- TC-MG-090: suite Fase 1 lulus dengan satu gudang.
- TC-MG-091: snapshot katalog gudang A dan B untuk produk sama → harga identik (F2-06).

---

## 8. Cabang wajib (lintas task)

| # | Cabang | Perilaku yang ditetapkan | Task | Tes |
|---|---|---|---|---|
| CB-1 | **Zona dipindah ke gudang lain di tengah slot** (Z-03 `--paksa`) | Tanpa `--paksa` ditolak (pemakaian diperluas, dibaca di bawah kunci). Dengan `--paksa`: zona & semua drop point zona pindah dalam satu transaksi (MG-I4). Grup, pesanan, reservasi, dan paket lama **tetap** di gudang lama (K1), termasuk grup belum terbit tagihan (MG-01). Grup/pesanan baru di slot yang sama → gudang baru. Kapasitas slot tetap satu (CD-06). Muatan aktual diatribusikan ke gudang pemenuhan. Daftar antar, picking, cut-off, ongkir tagihan, dan cakupan admin mengikuti gudang pemenuhan. Katalog anggota grup lama memakai gudang grupnya | T-078a, T-080a, T-080b | TC-MG-006, 011, 012, 015, 064, 071, 078 |
| CB-2 | **Gudang dinonaktifkan dengan grup terbuka** | Tanpa `--paksa` ditolak. Config wajib sekaligus memindah atau menonaktifkan zonanya (MG-I5). Dengan `--paksa`: `aktif=false`, baris tetap. Pekerjaan yang menempel diselesaikan dengan stok nyata (pemetaan tetap, sinkron tetap jalan, cut-off/picking/daftar antar/admin cakupan tetap). Pesanan baru, gabung, dan terbit → 409 `GUDANG_NONAKTIF`, dicek di bawah `gudang` FOR SHARE tanpa TOCTOU (MG-02). Alert harian. **Tanpa refund otomatis** (MG-I8) | T-078a, T-079, T-080b | TC-MG-007, 016, 023, 037, 038, 074 |
| CB-3 | **Stok dipindah (fisik) antar gudang** | Transfer & pemenuhan lintas gudang di luar Fase 2 (F2-07). Mode lokal: satu CSV dua baris (atomik) atau dua koreksi panel. Di bawah terikat → konfirmasi + log (MG-10). Kekurangan pada cut-off → jalur F-09. Reservasi tidak pernah pindah (MG-I2). Mode gudang: angka per lokasi berubah di sinkron berikutnya | T-079 | TC-MG-031, 032, 033, 039 |
| CB-4 | **Drop point mengikuti gudang zona (Z-02)** | Gudang drop point diturunkan dari zona dan ditegakkan constraint trigger. Pesanan baru ke drop point → gudang penerima zona. Paket yang sudah menempel tetap dikirim gudang pemenuhannya ke drop point itu walau kini milik gudang lain setelah CB-1 (pekerjaan berjalan, bukan pelayanan lintas gudang; MG-13) | T-078a, T-080a | TC-MG-009, 010, 071 |
| CB-5 | Gudang API gagal | Galat per lokasi → terisolasi; galat tingkat sumber → fase stok berhenti (semua lokasi satu host) | T-079, T-080a | TC-MG-035, 043, 066, E2E-MG-05 |
| CB-6 | Admin TERBATAS memakai id gudang lain / rute tanpa kelas | 404 identik (GUDANG) / 403 (GLOBAL atau `undefined`), tanpa efek & tanpa log aksi | T-078b, T-079, T-080a | TC-MG-018, 029, 040, 068, 070 |
| CB-7 | Config berkas ≠ DB | Semua jalur membaca DB; alert drift; stempel versi lintas proses | T-078a | TC-MG-014, 021, 027 |
| CB-8 | Zona tumpang tindih | Drop point terdekat; seri → `kode_konfig` alfabet; peringatan sinkron | T-078a | TC-MG-001, 002 |
| CB-9 | Sinkron bersamaan dengan transaksi pesanan/cut-off/picking | Tanpa deadlock: sinkron hanya NO KEY UPDATE, urutan zona → drop point → gudang | T-078a | TC-MG-012, 013, 023, 024, 025 |

---

## 9. Di luar cakupan

- Harga, modal, atau promo per gudang (F2-06).
- Pemenuhan lintas gudang dan transfer stok (F2-07).
- Instans Gudang API per cabang dan mode campuran (MG-07).
- Rute pengiriman nyata.
- Laporan untuk `operasional_gudang` (MG-03).
- RLS PostgreSQL.
- Mengubah `project-specs/*`. Itu dilakukan pemilik/PM setelah review.

---

## 10. Pra-cek sebelum deploy

`node dist/cli.js periksa-multi-gudang` (dibangun di T-078a, diperluas di setiap task yang menambah aturan). Perintah ini
baca-saja, tanpa PII, dan exit ≠ 0 bila ada temuan. Operator menjalankannya di database target **sebelum** migrasi
T-078a, T-079, T-080a, dan T-080b. Bila ada temuan, data diperbaiki manusia (tercatat), bukan oleh migrasi.

| Aturan | Sejak |
|---|---|
| Z-02: `drop_point.gudang_id ≠ zona.gudang_id` | T-078a |
| MG-I2: reservasi yang gudangnya ≠ gudang pemenuhan | T-078a (dilaporkan), ditegakkan T-079 |
| Daftar antar yang stopnya campur gudang (lewat gudang grup/pesanan paket) | T-078a (dilaporkan), wajib bersih sebelum T-080a |
| `paket`/`daftar_antar` dengan `gudang_id` NULL | T-080a (wajib nol sebelum T-080b) |
| Admin `operasional_gudang` tanpa cakupan / bergabung peran lain | T-078b |
| Baris `admin_gudang` yatim (admin tanpa peran `operasional_gudang`) | T-079 |

---

## 11. Butuh keputusan

Setiap butir punya bawaan yang sudah dibangun di spec ini (gagal tertutup atau perilaku lama). Mengubah bawaan = perubahan
kecil di task terkait.

| ID | Pertanyaan | Pemilik | Bawaan di spec |
|---|---|---|---|
| MG-01 | Grup **belum terbit tagihan** di zona yang dipindah gudang: tetap di gudang lama atau ikut gudang baru? | Randy (+ Operations) | Tetap gudang lama. Bila diubah: fungsi SECURITY DEFINER + GUC (§5.1 butir 7), tanpa migrasi data |
| MG-02 | Grup belum terbit tagihan pada gudang yang dinonaktifkan paksa: boleh terbit tagihan? | Randy | Tidak: 409 `GUDANG_NONAKTIF` |
| MG-03 | Izin `operasional_gudang`: `pii.lihat` + `pengiriman.unduh_kontak`? `pengiriman.retur`? `laporan.lihat` per gudang? | Joseph (+ hukum untuk PII) | Ya untuk `pii.lihat` + `unduh_kontak` (dibatasi cakupan); tidak untuk retur & laporan |
| MG-04 | Satu `operasional_gudang` boleh > 1 gudang? Boleh digabung peran lain? | Joseph | ≥ 1 gudang boleh; eksklusif |
| MG-05 | WA-30 rincian per gudang butuh template baru (Meta) | Randy (+ Efan) | WA tetap total; rincian di panel (B-6 sebagian) |
| MG-06 | Katalog tanpa zona: label stok dari PUSAT atau tanpa label? | Randy | PUSAT (perilaku sekarang) |
| MG-07 | Satu sistem Gudang banyak lokasi atau instans per cabang; mode campuran? | Joseph (+ tim Gudang) | Satu instans, banyak lokasi; tanpa mode campuran |
| MG-08 | Siapa mengisi `jumlah_unit` armada gudang; gudang baru tanpa armada → manual semua atau armada global? | Efan (Operations) | Diisi admin; tanpa armada gudang → "belum mendapat armada" + alert |
| MG-09 | Kapan & oleh siapa `MULTI_GUDANG_AKTIF=true` di production | Joseph | Setelah T-080b ter-deploy (NOT NULL terpasang), T-080c & Reality Checker lulus, pilot T-046 lulus, dan persetujuan pemilik squad (F2-30) |
| MG-10 | Koreksi stok di bawah "terikat": peringatan atau blokir? | Efan (Operations) | Peringatan + konfirmasi + log |
| MG-11 | Perlu aksi "pindah stok A → B" tersendiri? | Joseph (+ Operations) | Tidak; CSV dua baris atomik |
| MG-12 | `GET /api/admin/log` untuk `operasional_gudang` | Joseph | Tidak (GLOBAL → 403) |
| MG-13 | Paket gudang lama ke drop point yang zonanya pindah gudang: antar oleh gudang lama atau tahan? | Efan (Operations) | Diantar gudang lama |

---

## Riwayat versi

| Versi | Tanggal | Perubahan |
|---|---|---|
| 0.1 | 28 Des 2026 | Draf awal (T-077) |
| 0.2 | 28 Des 2026 | Putaran perbaikan 1: B1 kunci sinkron FOR NO KEY UPDATE + urutan zona → drop point → gudang + tes paralel TC-MG-023/024/025; B2 isi ulang di bawah append-only (`DISABLE/ENABLE TRIGGER`), penulis mengisi gudang, jendela deploy (isi-bila-NULL, NOT NULL di T-080b); B3 `cakupanGudang` di config rute (`undefined` = GLOBAL) + TC-MG-029, rujukan §3.2 diperbaiki; B4 task dipecah T-078a/b, T-080a/b/c; O1 `gudang` FOR SHARE; O2 stempel `lokasi.versi_sinkron`; O3 `InventoryError.lingkup`; O4 `IS DISTINCT FROM` + catatan MG-01; O5 trigger eksklusif dengan advisory + UPDATE; O6 pra-cek; O8 B-6 sebagian; O9 atribusi muatan ke gudang pemenuhan; O10 TC-MG-026; O11 perapian |
| 0.3 | 28 Des 2026 | Penyesuaian dari T-078a: contoh 2 gudang di berkas terpisah; ubah keranjang hanya menolak penambahan; S-01, S-02, MG-I2 dimajukan ke T-078a; DELETE sinkron hanya untuk baris tanpa perujuk (40P01, ADR v0.4) |
| 0.4 | 29 Des 2026 | Penyesuaian dari T-078b: trigger eksklusivitas = AFTER INSERT OR UPDATE FOR EACH ROW (baris lain dari perintah yang sama terlihat) dengan advisory `admin-peran`; `admin_gudang_butuh_peran` juga pada UPDATE; pra-cek menambah aturan `ADMIN_OPERASIONAL_GUDANG_GABUNG_PERAN`; alert `ADMIN_TANPA_CAKUPAN` = `log_audit` `ALERT_ADMIN_TANPA_CAKUPAN` per (admin, tanggal WIB); opsi `ruteUji` (khusus tes) di plugin admin untuk TC-MG-029; IDOR lintas gudang stok/pesanan/picking/pengiriman/kontak diuji sebagai 403 GLOBAL (rute itu baru menjadi GUDANG di T-079/T-080a) |
| 0.5 | 30 Des 2026 | Penyesuaian dari T-079 (migrasi 0040): `terikat` mengikuti rumus stok bebas checkout per mode (lokal: AKTIF + grup HARGA_TERKUNCI belum dipicking; gudang: AKTIF saja); `GET /stok` dengan gudang tak ada → 404 (sebelumnya 200 kosong), body identik dengan gudang di luar cakupan; `tersedia_sebelum` CSV membandingkan baris stok yang belum ada sebagai 0; `pernahDiterapkan` pratinjau impor stok hanya milik admin itu; `admin_peran_lepas_cakupan` + advisory `admin-peran` & penjaga READ COMMITTED; pra-cek menambah `ADMIN_GUDANG_YATIM`; adapter Gudang membuang respons konfirmasi/picking yang memuat `lokasi` lain (`DATA_TIDAK_VALID`, lingkup PERMINTAAN, tidak disimpan ke idempotensi); panel web: menu `operasional_gudang` hanya Stok & Gudang |
| 0.6 | 2 Jan 2027 | Penyesuaian dari T-080a (migrasi 0041): `cek_paket_status_maju` mengunci `gudang_id` termasuk jalur jadwal ulang; isi ulang `paket` menaikkan `diubah_pada` sekali (panel terbuka saat migrasi → KONFLIK sekali); daftar antar tanpa stop ← gudang zona slot; `GET …/slot/:id` tanpa `gudangId` pada slot > 1 gudang mengembalikan picking/paket semua gudang terlihat (daftar picking per (gudang, SKU)) dengan `daftarAntar: null` + `gudang[]`/`gudangDipilih`; `gudangId` yang bukan gudang pemenuhan terlihat di slot → 404 identik dengan slot tak ada; alert `PICKING_BELUM_TERKIRIM` tetap per grup/pesanan (satu permintaan = satu gudang; data + slot & kode gudang), `DAFTAR_ANTAR_SIAP` per versi (versi unik per slot) + kode gudang; pra-cek: `SLOT_PAKET_CAMPUR_GUDANG` menjadi INFO (tidak menggagalkan) setelah kolom ada, + `PAKET_GUDANG_PEMENUHAN`, `DAFTAR_ANTAR_STOP_GUDANG`; `admin_gudang` menolak TRUNCATE; `kode_gudang` kosong hanya menghitung gudang dalam cakupan; `GET /api/admin/slot` + `gudang` penerima zona |
