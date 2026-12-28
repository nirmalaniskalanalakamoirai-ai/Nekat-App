# T-077 — Spesifikasi multi-gudang (T-078, T-079, T-080)

| Atribut | Nilai |
|---|---|
| Task | T-077, branch `task/T-077-spec-multi-gudang` (dari `origin/task/T-073-prd-fase-2`) |
| Penyusun | Software Architect (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Keputusan arsitektur | `docs/adr/0002-multi-gudang.md` (K1–K7, urutan kunci §5, migrasi §6) |
| Sumber wajib | `project-specs/fase-2.md` area B (B-1–B-6); `keputusan-terbuka.md` F2-06–F2-11, F2-30, Z-01–Z-03, IG-02, IG-03, F-20, O-02, O-11, O-12, CD-06, CK-04, IC-06, PK-05, AG-01, N-11; T-004 §3.3/§3.4/§3.6; T-009 §3/§6/§9.1/tes 11; T-038; T-040; T-041; `docs/flow/ongkir-slot.md` §5; `docs/flow/pembayaran.md` §3 butir 5 |
| Task turunan | **T-078** config + sinkron + peran `operasional_gudang`; **T-079** stok per gudang; **T-080** picking, daftar antar, laporan, cut-off per gudang + E2E dua gudang |

**Aturan untuk semua task turunan.**
- Tidak ada angka bisnis di kode, seed, atau tes. Ini mencakup harga, margin, tarif, kapasitas armada, jumlah unit
  armada, dan target KPI. Angka di tes = angka uji fiktif.
- Harga dan modal tetap global (F2-06): tidak ada kolom, parameter, atau cabang harga per gudang. Engine harga tidak
  menerima gudang.
- Semua migrasi expand-only (ADR-0002 §6).
- Teks UI dalam Bahasa Indonesia.

---

## 1. Ringkasan keputusan (rinci di ADR-0002)

| # | Keputusan | Akibat langsung |
|---|---|---|
| K1 | **Gudang penerima zona** (`zona.gudang_id`, bisa berubah) ≠ **gudang pemenuhan** (`grup`/`pesanan_individu`/`reservasi_stok`/`paket`/`daftar_antar` `.gudang_id`, tidak berubah) | Pekerjaan yang sudah menempel tidak pernah pindah gudang |
| K2 | `gudang.aktif` hanya menutup pesanan baru; `kode_konfig` = identitas tetap | Cut-off & picking grup di gudang nonaktif tetap memakai stok nyata |
| K3 | Pemetaan zona → gudang untuk katalog/transaksi dari DB, bukan berkas config | Config yang belum/ditolak disinkron tidak membuat katalog & grup berbeda gudang |
| K4 | Cakupan admin `SEMUA`/`TERBATAS` + kelas rute `GLOBAL`/`GUDANG`/`DIRI`, ditolak bawaan | `operasional_gudang` hanya melihat gudangnya; di luar cakupan → 404 identik |
| K5 | Daftar antar per (slot × gudang), versi tetap per slot | Tanpa DROP UK; satu kunci advisory per slot |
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
| Grup & pesanan individu menyimpan gudang | `skema/grup.ts` `grup.gudang_id`; `skema/pesanan-individu.ts` `gudang_id` | Pesanan individu: tidak bisa diubah (trigger 0022/0030); **grup belum** (S-08) |
| Skema config | `packages/shared/src/konfig-lokasi.ts` | N gudang/zona/drop point, kode unik lintas jenis, tepat satu PUSAT, zona → gudang ada |
| Sinkron config → DB | `packages/db/src/sinkron-lokasi.ts` | N entitas; drop point diturunkan dari gudang zona (Z-02); Z-03 untuk zona pindah gudang & gudang dilepas; `--paksa` tercatat; pagar FK RESTRICT |
| Cek stok checkout grup & pesanan individu | `repo/checkout.ts` (~754–780), `repo/pesanan-individu.ts` (~513) | Memakai gudang grup/pesanan |
| Cut-off J-05 | `repo/cutoff-grup.ts` (`lokasiId: g.gudang_id`, klaim lokal per gudang ~1238); `apps/worker/src/cutoff/job.ts` | Per grup, galat satu grup tidak menghentikan grup lain |
| Permintaan picking | `repo/cutoff-grup.ts` (~777), `repo/pesanan-individu-siap.ts` | `lokasiId` = gudang grup/pesanan, dipetakan ke `kode_konfig` di adapter (IG-03) |
| Stok keluar picking mode lokal | `repo/stok-lokal-picking.ts`, `repo/pengiriman.ts` | Dari `reservasi_stok.gudang_id`, kunci urut `(gudang_id, sku_id)` |
| Sinkron stok per lokasi | `apps/worker/src/inventori/sinkron.ts`, `repo/snapshot-inventori.ts` `lokasiAktif` | Iterasi per gudang aktif; modal global (F2-06) |
| Panel stok per gudang | `apps/api/src/admin/rute.ts` (~765–797) `GET /stok?gudangId=` wajib | Tetapi tanpa cakupan (S-12) |
| Ongkir tagihan dari gudang grup | `repo/checkout.ts` (~1612) | Pratinjau sebelum grup memakai gudang zona (wajar) |
| Fixture E2E banyak CABANG | `apps/e2e/fixtures/lokasi.e2e.json` | Sudah banyak gudang (isolasi tes), tetapi belum ada skenario dua gudang dalam satu zona/slot |

### 2.2 Asumsi satu gudang (wajib ditangani)

| ID | Asumsi | Lokasi | Dampak bila > 1 gudang | Ditangani |
|---|---|---|---|---|
| S-01 | Galat sinkron stok satu lokasi → `break stok` menghentikan **semua** lokasi berikutnya | `apps/worker/src/inventori/sinkron.ts` (loop `stok:`) | Gudang B tidak disinkron karena gudang A gagal → zona B "Stok sedang dicek" (melanggar B-2) | T-079 |
| S-02 | `lokasiKeSumber` memfilter `gudang.aktif = true` | `repo/snapshot-inventori.ts` (~73) | Gudang nonaktif paksa: `konfirmasiStok` → lokasi tak dikenal → **stok 0 → alokasi 0 → refund massal**; picking `DITOLAK` | T-079 |
| S-03 | Katalog memetakan zona → gudang dari berkas config di memori | `apps/api/src/katalog/rute.ts` (~372–392) | Config sudah diubah tetapi sinkron ditolak (Z-03) → katalog membaca stok gudang lain dari `buatGrup` | T-078 |
| S-04 | `konteksDariGrup`: grup di gudang ≠ gudang zona saat ini → `grupBerlaku = false` | `apps/api/src/katalog/konteks-sesi.ts` (~35) | Setelah zona pindah, anggota grup lama melihat harga satuan di kartu tetapi harga grup di checkout | T-078 |
| S-05 | Seri jarak → urutan config, bukan `kode_konfig` alfabet | `packages/domain/src/zona.ts` `tentukanZona` | Menyimpang dari F2-08; bergantung urutan berkas | T-078 |
| S-06 | Pemakaian Z-03 dibaca tanpa kunci; tidak menghitung pesanan individu & paket berjalan | `sinkron-lokasi.ts` `bacaStatusLokasiDb` | TOCTOU dengan `buatGrup`; zona/gudang dilepas padahal pesanan individu masih berjalan | T-078 |
| S-07 | `buatGrup` membaca `zona.gudang_id` tanpa kunci | `repo/grup.ts` (~505) | Grup baru bisa tercatat di gudang lama sesudah sinkron memindah zona | T-078 |
| S-08 | `grup.gudang_id` bisa di-UPDATE | `skema/grup.ts`, tidak ada trigger | Pelanggaran K1 tidak tertangkap DB | T-078 |
| S-09 | Daftar antar per slot tanpa gudang; panel picking per slot | `skema/pengiriman.ts` `daftar_antar` UK `(slot, versi)`; `repo/pengiriman.ts` | Satu slot campur gudang → muatan armada & unduhan tercampur | T-080 |
| S-10 | `paket` tanpa `gudang_id` | `skema/pengiriman.ts` | Cakupan & filter perlu join grup/pesanan di setiap query | T-080 |
| S-11 | Armada global; FFD memakai semua armada aktif | `skema/ongkir-promo-cod.ts` `armada`; domain `susunDaftarAntar` | Armada gudang A dipakai menyusun muatan gudang B; F2-10 tidak bisa dihitung | T-080 |
| S-12 | RBAC admin tanpa cakupan; `GET/PUT /stok` menerima `gudangId` apa pun; rute kontak hanya butuh `pii.lihat` | `packages/domain/src/admin/akses.ts`, `apps/api/src/admin/rute.ts`, `akses/inventaris-rute.test-util.ts` | `operasional_gudang` (F2-09) tidak bisa dibatasi; IDOR lintas gudang | T-078 (+ rute di T-079/T-080) |
| S-13 | Laporan harian hanya total | `repo/laporan-harian.ts`, `laporan_harian.hitungan` | B-6 tidak terpenuhi | T-080 |
| S-14 | Katalog tanpa zona & pratinjau promo memakai gudang PUSAT | `katalog/rute.ts` (~372), `apps/api/src/server.ts` (~535) | Harga global → aman; label stok tanpa zona = stok PUSAT (MG-06) | Tetap (MG-06) |
| S-15 | Tidak ada constraint DB `drop_point.gudang_id = zona.gudang_id` | hanya kode sinkron | Z-02 hanya dijaga satu lapis | T-078 |
| S-16 | Tidak ada impor stok CSV (IC-06 mengeluarkan stok dari impor produk) | `docs/spec/T-038-import-csv.md` | B-2 butuh CSV stok `kode_gudang` → **impor terpisah** (IC-06 tetap berlaku untuk impor produk) | T-079 |
| S-17 | `aturStok` menerima gudang nonaktif & tidak memperingatkan bila di bawah stok terikat | `repo/admin-katalog.ts` `aturStok` | Koreksi/pindah fisik diam-diam memicu alokasi parsial | T-079 |
| S-18 | Tidak ada konsistensi DB `reservasi_stok.gudang_id` = gudang grup/pesanan | trigger reservasi 0010/0030 hanya mengunci baris final | Bug kode bisa mereservasi stok gudang lain (melanggar T-009 tes 11) tanpa tertangkap | T-079 |
| S-19 | Alert `PICKING_BELUM_TERKIRIM` & `DAFTAR_ANTAR_SIAP` per slot | `apps/worker/src/pengiriman/jobs.ts` | Dua gudang di satu slot → satu alert campur | T-080 |
| S-20 | `INVENTORY_SOURCE` satu nilai untuk semua gudang | `packages/adapters/src/inventori/pabrik.ts` | Tidak ada mode campuran (MG-07) | Tetap (MG-07) |

---

## 3. Model & invarian bersama

### 3.1 Invarian (diuji di task yang disebut)

| ID | Invarian | Lapis | Task |
|---|---|---|---|
| MG-I1 | `grup.gudang_id`, `pesanan_individu.gudang_id`, `paket.gudang_id`, `daftar_antar.gudang_id` tidak berubah setelah INSERT | trigger DB + domain | T-078 (grup), T-080 (paket, daftar antar) |
| MG-I2 | `reservasi_stok.gudang_id` = gudang pemenuhan pemilik baris invoice (grup atau pesanan individu) | trigger DB | T-079 |
| MG-I3 | `paket.gudang_id` = gudang pemenuhan grup/pesanan; semua paket di satu `daftar_antar` punya `gudang_id` daftar itu | trigger DB | T-080 |
| MG-I4 | `drop_point.gudang_id` = `zona.gudang_id` zonanya (Z-02) | constraint trigger DEFERRABLE | T-078 |
| MG-I5 | Zona aktif menunjuk tepat satu gudang aktif dan punya ≥ 1 drop point aktif | skema config + sinkron + CHECK yang ada | T-078 |
| MG-I6 | Stok checkout, reservasi, cut-off, picking, dan stok keluar hanya dari gudang pemenuhan; tidak pernah dari gudang lain | domain + MG-I2 | T-079, T-080 |
| MG-I7 | Admin TERBATAS hanya membaca/mengubah data dengan `gudang_id` ∈ cakupannya; selain itu 403 (rute GLOBAL) atau 404 identik (rute GUDANG) | middleware API + repo | T-078, T-079, T-080 |
| MG-I8 | Perubahan config lokasi tidak pernah menulis ledger, invoice, reservasi, atau status grup/peserta | desain sinkron | T-078 |
| MG-I9 | Harga & modal tidak bergantung gudang | engine (tanpa parameter gudang) | semua (tes regresi TC-MG-091) |

### 3.2 Cakupan admin

```
CakupanGudang = { jenis: "SEMUA" } | { jenis: "TERBATAS"; gudangIds: ReadonlySet<string> }

peran operasional_gudang ∈ admin.peran  →  TERBATAS (gudangIds = admin_gudang.gudang_id; kosong → tanpa akses GUDANG)
selain itu                              →  SEMUA
```

Kelas rute di `INVENTARIS_RUTE` (M10) ditambah field `cakupan`:

| Kelas | Arti | Admin TERBATAS |
|---|---|---|
| `DIRI` | Data sesi sendiri (`/saya`, `/keluar`) | Lolos |
| `GLOBAL` | Bawaan untuk SEMUA rute admin yang tidak disebut di §5.4 | 403 `TANPA_IZIN` di preValidation, sebelum handler & sebelum validasi body |
| `GUDANG` | Gudang diturunkan dari sumber daya / parameter | Lolos bila izin ada; gudang di luar cakupan → 404 identik dengan id tak ada; daftar disaring |

Rute baru tanpa field `cakupan` → tes inventaris gagal (pola M10).

---

## 4. Urutan kunci (ringkas, rinci ADR-0002 §5)

- `buatGrup`: `slot_kirim` FOR SHARE → **`zona` FOR SHARE** → `selesaikanTujuan` (alamat/drop point) → advisory `(akun, slot)` → insert grup/peserta → `akun` FOR SHARE.
- Pesanan individu: advisory `(akun, kunci)` → `slot_kirim` FOR SHARE → **`zona` FOR SHARE** → stok → modal → [kapasitas] → invoice → …
- Sinkron lokasi: advisory `7015002` → `gudang` FOR UPDATE (urut id) → `zona` FOR UPDATE (urut id) → `drop_point` (urut id) → **baca ulang pemakaian Z-03** → tulis.
- Impor stok / `aturStok`: `sku` FOR NO KEY UPDATE (urut `sku_id`) → `stok_lokasi` FOR UPDATE (urut `gudang_id, sku_id`).
- Daftar antar: advisory `daftar-antar:{slot}` (semua gudang slot itu).
- `pembayaran.md` §3 butir 5 ditambah catatan "Posisi `zona` (T-078)" saat T-078 di-merge (oleh developer T-078; spec ini tidak mengubah dokumen flow).

---

## 5. T-078 — Config, sinkron, peran `operasional_gudang`

Branch `task/T-078-config-multi-gudang`. Agen: Backend Architect. Bergantung: T-077.

### 5.1 Kriteria penerimaan

1. **Config N × N (B-1).** `config/lokasi.json` versi 1 tetap sah. `config/lokasi.example.json` ditambah contoh **2 gudang** (PUSAT + CABANG), masing-masing ≥ 1 zona dengan ≥ 1 drop point, koordinat fiktif (`uji: true`). Koordinat asli diisi Joseph (M7).
2. **Validasi sinkron (B-1, Z-01).** Rencana sinkron menolak (konflik keras, tidak bisa `--paksa`):
   - zona aktif yang menunjuk gudang yang tidak ada di config (sudah di skema);
   - kode ganda (sudah);
   - lebih dari satu gudang aktif saat `MULTI_GUDANG_AKTIF ≠ true` (K7), dengan pesan yang menyebut env itu;
   - drop point pindah zona (sudah).
3. **Tumpang tindih zona (F2-08).**
   - `tentukanZona` memilih drop point terdekat. Bila jaraknya seri (selisih ≤ 1 meter setelah haversine, sebagai
     toleransi pembulatan floating point), pemenangnya **`zona.kode_konfig` alfabet**, lalu `drop_point.kode_konfig`
     alfabet, tidak lagi urutan berkas.
   - Sinkron (termasuk mode kering) memberi **peringatan**, bukan penolakan, untuk setiap pasangan drop point dari zona
     berbeda dengan `jarak < radius₁ + radius₂`. Peringatan menyebut kedua kode dan kedua gudang, tanpa koordinat.
4. **Pemakaian Z-03 diperluas.** Selain slot DIBUKA dan grup belum final, pemakaian kini juga mencakup:
   - pesanan individu yang invoicenya belum final atau paketnya belum berstatus akhir;
   - paket belum akhir per drop point dan per gudang pemenuhan.
   Zona yang pindah gudang, zona/drop point/gudang yang dilepas, dan gudang yang dinonaktifkan dengan pemakaian itu
   menghasilkan `konflikPemakaian` (bisa `--paksa`, tercatat `log_audit SINKRON_LOKASI` dengan `dipaksa[]` dan hitungan
   per jenis, tanpa PII).
5. **TOCTOU ditutup.** Sinkron mengunci `gudang` → `zona` → `drop_point` (FOR UPDATE, urut id) **sebelum** membaca pemakaian. `buatGrup` dan pesanan individu mengunci `zona` FOR SHARE tepat setelah `slot_kirim`. Tes paralel TC-MG-012.
6. **Gudang pemenuhan tetap (MG-I1).** Trigger `grup_gudang_tetap`: UPDATE `grup.gudang_id` → `check_violation`.
7. **Z-02 di DB (MG-I4).** Constraint trigger `drop_point_ikut_gudang_zona` (DEFERRABLE INITIALLY DEFERRED, di `zona` AFTER UPDATE OF `gudang_id` dan `drop_point` AFTER INSERT/UPDATE): saat commit `drop_point.gudang_id` wajib = `zona.gudang_id`. Migrasi gagal keras bila data lama melanggar (tidak diperbaiki diam-diam).
8. **Katalog dari DB (K3).**
   - `ambilSnapshot` menurunkan gudang dari `zona.gudang_id` di DB. Hasilnya di-cache maksimal 60 detik (nilai teknis)
     dan dibuang saat sinkron berhasil di proses yang sama.
   - Bila sesi pembeli punya **tepat satu** grup berjalan di zona yang diminta, katalog memakai `grup.gudang_id` dan
     `konteksDariGrup` membandingkan dengan gudang itu. Ini memperbaiki S-04, sehingga harga di kartu, detail, dan
     checkout tetap sama.
   - Zona di berkas config yang belum ada di DB menghasilkan 503 `BELUM_SIAP`, sama dengan perilaku sekarang untuk
     gudang tak dikenal.
9. **Drift config ↔ DB.** Job harian yang sudah ada (atau health admin) menjalankan rencana sinkron **kering**. Selisih ≠ 0 → alert `LOKASI_BELUM_DISINKRON` (hitungan langkah per jenis, tanpa koordinat).
10. **Gudang nonaktif menutup pesanan baru (K2, MG-02).**
    - `buatGrup`, gabung grup, terbit tagihan (manual K-22 maupun otomatis K-39), dan pesanan individu menolak dengan 409
      `GUDANG_NONAKTIF` bila gudang pemenuhan, atau gudang penerima zona untuk pesanan baru, nonaktif.
    - Pesan UI: "Gudang untuk pesanan ini sedang tidak menerima pesanan baru."
    - Grup yang sudah terbit tagihan tidak terdampak.
11. **Peran `operasional_gudang` (F2-09, B-4).**
    - Ditambahkan ke `PERAN_ADMIN`, seed, dan migrasi.
    - Izin bawaannya: `stok.ubah`, `pengiriman.lihat`, `pengiriman.ubah_status`, `pengiriman.serah_kode`,
      `pengiriman.unduh_kontak`, dan `pii.lihat` (MG-03). `stok.impor` menyusul di T-079.
    - **Tanpa** izin harga, promo, saldo, pencairan, tagihan, dana, konfigurasi, COD (termasuk `pengiriman.retur`, yang
      dirutekan di bawah `/cod`), grup, pesanan, laporan, produk, dan admin.
12. **Cakupan (K4, §3.2).**
    - Tabel `admin_gudang` dibuat.
    - Sesi admin memuat `cakupan` di setiap permintaan, bersama izin.
    - `operasional_gudang` **eksklusif**: digabung dengan peran lain → ditolak CLI dan trigger (MG-04). Admin ini wajib
      punya ≥ 1 gudang. Nol baris berarti semua rute GUDANG menjawab 403 `TANPA_IZIN` (gagal tertutup) dan alert
      `ADMIN_TANPA_CAKUPAN`.
    - CLI `cli-admin.js peran --hp … --peran operasional_gudang --gudang kode1[,kode2] --oleh …` mengganti cakupan
      seluruhnya. Gudang harus ada. Aksi tercatat `log_audit ADMIN_CAKUPAN_GUDANG` (sebelum → sesudah, kode gudang
      saja) dan berjalan di bawah advisory `admin-peran`.
    - Melepas peran `operasional_gudang` menghapus baris `admin_gudang` dalam transaksi yang sama.
13. **Kelas rute.** `INVENTARIS_RUTE` diberi `cakupan` untuk setiap rute admin. Middleware preValidation menolak admin TERBATAS di rute `GLOBAL` (403 `TANPA_IZIN`, body identik dengan tanpa izin). Rute `GUDANG` di T-078: `GET /api/admin/gudang` (TERBATAS → hanya gudang cakupan; `cakupan` ikut di `GET /api/admin/saya`). Rute GUDANG lain didaftarkan di T-079/T-080; sampai rute itu dipindah ke `GUDANG`, rute itu `GLOBAL` (gagal tertutup).
14. **Satu gudang = perilaku lama.** Semua tes yang ada lulus tanpa perubahan ekspektasi, kecuali tes urutan seri `tentukanZona` bila ada.

### 5.2 Perubahan data (migrasi T-078)

| Objek | Perubahan |
|---|---|
| `admin_gudang` | baru: `admin_id` FK `admin` RESTRICT, `gudang_id` FK `gudang` **RESTRICT** (pagar `periksaFkLokasi`), `dibuat_pada`, `dibuat_oleh` text (operator CLI); PK `(admin_id, gudang_id)`; indeks `(gudang_id)` |
| `peran` / `peran_izin` | baris `operasional_gudang` + izin di §5.1 butir 11 (seed & migrasi sama, pola 0033) |
| trigger `admin_peran_operasional_eksklusif` | INSERT `admin_peran`: `operasional_gudang` bersama peran lain → `check_violation` (dua arah) |
| trigger `grup_gudang_tetap` | BEFORE UPDATE OF `gudang_id` ON `grup` |
| constraint trigger `drop_point_ikut_gudang_zona` | §5.1 butir 7 |
| `log_audit.jenis` (bila dibatasi CHECK/daftar) | `ADMIN_CAKUPAN_GUDANG`, `LOKASI_BELUM_DISINKRON`, `ADMIN_TANPA_CAKUPAN` |
| `config/lokasi.example.json` | contoh 2 gudang |
| `.env.example` | `MULTI_GUDANG_AKTIF=false` (komentar: F2-30, MG-09) |

Tidak ada isi ulang data (admin lama = SEMUA).

### 5.3 Perubahan API

| Rute | Perubahan |
|---|---|
| `GET /api/admin/saya` | + `cakupan: { jenis: "SEMUA" } \| { jenis: "TERBATAS", gudang: [{ id, kode, nama }] }` |
| `GET /api/admin/gudang` | kelas `GUDANG`; TERBATAS → hanya gudang cakupan; + `aktif`, `jumlahZonaAktif` |
| Semua rute admin lain | kelas `GLOBAL` (bawaan) sampai dipindah di T-079/T-080; admin TERBATAS → 403 |
| `GET /api/katalog/produk[/:id]` | tanpa perubahan bentuk; sumber gudang = DB / grup sesi (§5.1 butir 8) |
| `POST /api/grup`, gabung, terbit, `POST /api/pesanan-individu` | + 409 `GUDANG_NONAKTIF` |
| CLI `cli-admin.js peran` | + `--gudang` (wajib bila `operasional_gudang`, ditolak bila bukan) |
| CLI sinkron lokasi | keluaran kering menampilkan langkah per gudang, peringatan tumpang tindih, `konflikPemakaian` diperluas |

### 5.4 Tes (T-078)

| ID | Jenis | Isi |
|---|---|---|
| TC-MG-001 | unit domain | `tentukanZona` seri jarak → zona alfabet, lalu drop point alfabet; urutan berkas dibalik → hasil sama |
| TC-MG-002 | unit | peringatan tumpang tindih: dua zona beda gudang berpotongan → 1 peringatan per pasangan; tidak berpotongan → 0; tanpa koordinat di teks |
| TC-MG-003 | unit | `MULTI_GUDANG_AKTIF=false` + 2 gudang aktif → konflik keras, `--paksa` tidak menolong; `true` → lolos |
| TC-MG-004 | unit | pemakaian Z-03 menghitung pesanan individu belum final & paket belum akhir (zona, drop point, gudang) |
| TC-MG-005 | int PG16 | sinkron N=2×2: buat, idempoten (jalan ulang = 0 langkah, 0 log), drop point mewarisi gudang zona |
| TC-MG-006 | int | zona pindah gudang dengan slot DIBUKA → ditolak; `--paksa` → sukses + `log_audit` `dipaksa`; grup lama tetap `gudang_id` lama |
| TC-MG-007 | int | gudang dilepas dengan grup belum final → ditolak; `--paksa` → `aktif=false`, baris tidak dihapus |
| TC-MG-008 | int | trigger `grup_gudang_tetap` menolak UPDATE |
| TC-MG-009 | int | constraint trigger Z-02: UPDATE `drop_point.gudang_id` ≠ zona → gagal saat commit; sinkron pindah zona (zona + drop point satu transaksi) → lolos |
| TC-MG-010 | int | migrasi gagal keras pada data lama yang melanggar Z-02 (fixture rusak) |
| TC-MG-011 | int | `buatGrup` sesudah sinkron memindah zona → grup memakai gudang baru |
| TC-MG-012 | int paralel | sinkron (`--paksa` tidak dipakai) vs `buatGrup` ×8 bersamaan: tidak ada grup baru di gudang lama yang lolos tanpa konflik tercatat; tanpa deadlock (`lock_timeout` tes) |
| TC-MG-013 | int | sinkron hapus drop point vs `buatGrup` yang memilih drop point itu: tanpa deadlock, satu menang dengan galat jelas |
| TC-MG-014 | int API | katalog membaca gudang dari DB: config berkas diubah tanpa sinkron → stok tetap dari gudang DB |
| TC-MG-015 | int API | sesi dengan satu grup berjalan di gudang lama (zona sudah pindah) → kartu & detail memakai gudang grup; harga kartu = detail = checkout |
| TC-MG-016 | int API | gudang nonaktif: buat grup / gabung / terbit / pesanan individu → 409 `GUDANG_NONAKTIF`; grup sudah terbit tagihan tidak terdampak |
| TC-MG-017 | int | `admin_peran` `operasional_gudang` + `admin` → ditolak trigger; CLI menolak tanpa `--gudang`; ganti cakupan tercatat |
| TC-MG-018 | int API (M10) | **setiap** rute GLOBAL: admin TERBATAS yang memegang SEMUA izin → 403 identik dengan tanpa izin; admin SEMUA tidak terdampak |
| TC-MG-019 | int API | `GET /api/admin/gudang` TERBATAS → hanya gudang cakupan; nol cakupan → 403 + alert |
| TC-MG-020 | unit | inventaris rute: rute admin tanpa `cakupan` → tes gagal |
| TC-MG-021 | int | drift config ↔ DB → alert `LOKASI_BELUM_DISINKRON` sekali per hari |
| TC-MG-022 | regresi | seluruh suite satu gudang lulus tanpa perubahan ekspektasi |

---

## 6. T-079 — Stok per gudang

Branch `task/T-079-stok-per-gudang`. Agen: Backend Architect + Frontend Developer. Bergantung: T-078.

### 6.1 Kriteria penerimaan

1. **Panel stok (B-2).**
   - `GET/PUT /api/admin/stok` berkelas `GUDANG`, dan `gudangId` di luar cakupan → 404 identik.
   - Pemilih gudang **wajib** bila gudang > 1. UI tidak memilih otomatis; satu gudang tetap terpilih otomatis seperti
     sekarang.
   - Baris stok menampilkan `tersedia`, **`terikat`**, dan `bebas = tersedia − terikat`.
     - `terikat` = Σ reservasi AKTIF ditambah unit teralokasi grup HARGA_TERKUNCI yang belum dipicking. Rumus
       stok bebas ini sama dengan T-009 §9 mode lokal.
     - Ketiga angka itu tanpa PII.
   - Gudang nonaktif tampil berlabel "Nonaktif". Mengubah stok gudang nonaktif tetap boleh, agar koreksi pekerjaan yang
     berjalan tetap bisa dilakukan, dan tercatat.
2. **Di bawah terikat (MG-10).**
   - `PUT /stok` atau baris CSV yang membuat `tersedia < terikat` wajib menyertakan `konfirmasiDiBawahTerikat: true`.
     Tanpa itu → 409 `STOK_DI_BAWAH_TERIKAT` dengan angka `terikat`.
   - Dengan konfirmasi → tersimpan + `log_audit STOK_DI_BAWAH_TERIKAT` (sku, gudang, sebelum, sesudah, terikat).
   - Tidak ada uang yang bergerak saat itu. Alokasi parsial terjadi lewat jalur cut-off yang sudah ada (F-09).
3. **Impor CSV stok (B-2, S-16).** Impor **terpisah** dari impor produk, sehingga IC-06 tetap berlaku.
   - Mode `local` saja. Mode `gudang` → 409 `STOK_HANYA_BACA`, sama seperti panel.
   - Izin baru `stok.impor` (+ TOTP ulang + alasan 3–500), kelas `GUDANG`.
   - Kolom: `sku_sumber` (sama dengan T-038), `kode_gudang`, `tersedia` (bulat ≥ 0, satuan dasar), dan opsional
     `tersedia_sebelum` (kunci optimistik per baris; kosong = tidak dicek).
   - Pembacaan aman, batas berkas, deteksi pemisah, penolakan formula, dan `selCsv` laporan galat **sama persis** dengan
     T-038 §2.1 (fungsi yang sama dipakai ulang, tidak disalin).
   - **`kode_gudang` kosong:**
     - gudang aktif + nonaktif-berjalan = 1 → gudang itu;
     - gudang > 1 → baris `KODE_GUDANG_WAJIB` (tidak ada tebakan).
   - **`kode_gudang` tak dikenal atau di luar cakupan** → galat yang **sama**, `GUDANG_TIDAK_DIKENAL`, agar keberadaan
     gudang lain tidak bocor.
   - Pasangan `(sku_sumber, kode_gudang)` ganda → semua salinannya `BARIS_GANDA`.
   - Penerapan **satu transaksi untuk seluruh berkas** (atomik: memindah stok A → B lewat dua baris aman, MG-11). Urutan
     kunci ADR-0002 §5 butir 3. Satu baris galat → tidak ada yang diterapkan (berbeda dari IC-03 per produk, karena stok
     antar baris saling terkait). Idempoten per `kunci` (uuid) dan hash berkas, pola `impor_produk`.
   - Pratinjau per baris: `BARU` / `UBAH` (sebelum → sesudah) / `TETAP` / `GALAT`, plus peringatan `DI_BAWAH_TERIKAT`
     yang wajib dicentang.
4. **Sinkron Gudang per lokasi (B-2, S-01).**
   - Galat stok satu lokasi menghentikan batch **lokasi itu saja**. Sinkron lanjut ke lokasi berikutnya (`continue`,
     bukan `break` seluruh loop).
   - `HasilSinkron.gagal[]` memuat `lokasi` (kode_konfig) per galat.
   - Zona gudang lain tetap segar. Hanya zona gudang yang gagal yang menjadi `TIDAK_DIKETAHUI` / "Stok sedang dicek"
     (IG-02).
   - Modal tetap global, satu kali per putaran (F2-06).
   - Alert `SINKRON_STOK_LOKASI_GAGAL` per lokasi, maksimal sekali per jam per lokasi.
5. **Pemetaan lokasi (K2, S-02).**
   - `lokasiKeSumber(id)` memetakan **setiap** gudang yang ada, aktif atau tidak, ke `kode_konfig`. `null` hanya bila id
     tidak ada.
   - `lokasiAktif()` mengembalikan gudang `aktif`, ditambah gudang nonaktif yang masih punya pekerjaan berjalan (grup
     belum final, pesanan individu belum final, atau paket belum akhir), urut id.
   - Gudang nonaktif tanpa pekerjaan tidak disinkron.
6. **Adapter per gudang.**
   - `GudangApiInventory` memakai satu instans (satu base URL, IG-03). `lokasi` = `kode_konfig` di setiap permintaan
     `getStok`, `konfirmasiStok`, dan `kirimPermintaanPicking`.
   - Respons yang memuat `lokasi` ≠ yang diminta dibuang. Perilaku ini sudah ada di `getStok`; terapkan juga di
     konfirmasi dan picking.
   - Instans terpisah per cabang dan mode campuran: MG-07, tidak dibangun.
7. **Reservasi = gudang pemenuhan (MG-I2, S-18).** Trigger `reservasi_gudang_pemenuhan`: INSERT/UPDATE `reservasi_stok` → `gudang_id` wajib = `grup.gudang_id` (lewat baris invoice → invoice → grup) atau `pesanan_individu.gudang_id`. Migrasi gagal keras pada data lama yang melanggar.
8. **Katalog & checkout (B-2, F-20).** Katalog membaca snapshot gudang menurut T-078 §5.1 butir 8. Checkout grup & pesanan individu tetap dari gudang pemenuhan. Tes kontrak T-009 tes 11 diperluas ke dua gudang (TC-MG-034).
9. **Mode lokal stok keluar (B-2, T-066).** Dikurangkan dari `reservasi_stok.gudang_id`. Stok gudang lain tidak berubah (TC-MG-036).

### 6.2 Perubahan data (migrasi T-079)

| Objek | Perubahan |
|---|---|
| `izin` / `peran_izin` | `stok.impor` → owner, admin, operasional_senior, operasional_gudang |
| `impor_stok` | baru (pola `impor_produk`): `id`, `admin_id`, `kunci` UK, `hash_berkas`, `nama_berkas`, `ringkasan` jsonb (hitungan per aksi, per gudang; tanpa isi baris), `alasan`, `dibuat_pada`; append-only |
| trigger `reservasi_gudang_pemenuhan` | §6.1 butir 7 |
| `log_audit.jenis` | `STOK_DI_BAWAH_TERIKAT`, `SINKRON_STOK_LOKASI_GAGAL`, `IMPOR_STOK` |

### 6.3 Perubahan API

| Rute | Izin | Kelas | Isi |
|---|---|---|---|
| `GET /api/admin/stok?gudangId=` | `stok.ubah` | GUDANG | + `terikat`, `bebas` per baris, `gudang: { kode, nama, aktif }` |
| `PUT /api/admin/stok` | `stok.ubah` | GUDANG | + body `konfirmasiDiBawahTerikat?: boolean`; + 409 `STOK_DI_BAWAH_TERIKAT` |
| `GET /api/admin/impor-stok/template?pemisah=` | `stok.impor` | GUDANG | CSV (BOM, CRLF); baris contoh `CONTOH-*` selalu ditolak; kolom `kode_gudang` berisi contoh fiktif, bukan kode nyata |
| `POST /api/admin/impor-stok/pratinjau` | `stok.impor` | GUDANG | `{berkasBase64, namaBerkas?}` → `{hashBerkas, ringkas, baris[], bisaDiterapkan, tandaPratinjau, kunci, pernahDiterapkan}` |
| `POST /api/admin/impor-stok/terapkan` | `stok.impor` + TOTP | GUDANG | `{berkasBase64, hashBerkas, tandaPratinjau, kunci, alasan, kodeTotp, konfirmasiDiBawahTerikat?}` → `{id, diulang, ringkasan}` |

Batas laju sama dengan impor produk (opsi `batasImporPerMenit`).

### 6.4 Tes (T-079)

| ID | Jenis | Isi |
|---|---|---|
| TC-MG-030 | unit domain | CSV stok: kode kosong + 1 gudang → gudang itu; + 2 gudang → `KODE_GUDANG_WAJIB`; tak dikenal = di luar cakupan (galat & pesan identik); ganda; formula; `tersedia` negatif/pecahan |
| TC-MG-031 | int | impor atomik: satu baris galat → tidak ada perubahan; pindah A→B (dua baris) → keduanya berubah dalam satu transaksi; ulang `kunci` → `diulang` |
| TC-MG-032 | int paralel | dua impor + `aturStok` bersilangan (A,B vs B,A) ×8 → tanpa deadlock (urutan kunci §4) |
| TC-MG-033 | int | di bawah terikat tanpa konfirmasi → 409; dengan → tersimpan + log; tidak ada baris ledger/invoice baru |
| TC-MG-034 | kontrak T-009 | tes 11 dua gudang, kedua implementasi (`local`, `gudang` mock): `getStok`/`konfirmasiStok`/picking hanya lokasi yang diminta; respons lokasi lain dibuang |
| TC-MG-035 | int worker | sinkron: mock Gudang 503 untuk lokasi A saja → B tersimpan segar, A menua; `gagal[]` memuat kode A; alert sekali per jam |
| TC-MG-036 | int | mode lokal: picking grup gudang A mengurangi `stok_lokasi` A saja; B tetap |
| TC-MG-037 | int | `lokasiKeSumber` gudang nonaktif → tetap `kode_konfig`; `lokasiAktif` memuat gudang nonaktif berjalan, tidak memuat nonaktif tanpa pekerjaan |
| TC-MG-038 | int (regresi S-02) | gudang dinonaktifkan paksa dengan grup TAGIHAN_TERBIT → cut-off `konfirmasiStok` memakai stok nyata (mock `gudang`) → alokasi penuh, **tanpa refund** |
| TC-MG-039 | int | trigger `reservasi_gudang_pemenuhan`: insert reservasi gudang lain → ditolak |
| TC-MG-040 | int API (M10) | stok & impor: TERBATAS gudang A memakai `gudangId`/`kode_gudang` B → 404/`GUDANG_TIDAK_DIKENAL` identik dengan id acak; data B tidak berubah; kontrol positif A |
| TC-MG-041 | unit web | pemilih gudang wajib bila > 1; kolom terikat/bebas; label Nonaktif; dialog konfirmasi di bawah terikat |
| TC-MG-042 | int API | katalog zona gudang A dan zona gudang B → stok masing-masing; harga identik (F2-06) |

---

## 7. T-080 — Picking, daftar antar, laporan, cut-off per gudang + E2E dua gudang

Branch `task/T-080-picking-antar-per-gudang`. Agen: Automation Governance Architect + Test Automation Engineer. Bergantung: T-079.

### 7.1 Kriteria penerimaan

1. **Paket bergudang (MG-I1, MG-I3).**
   - `paket.gudang_id` diisi trigger BEFORE INSERT dari grup atau pesanan individu; isian klien diabaikan.
   - Kolom ini tidak bisa berubah.
2. **Panel picking & antar per gudang (B-3, F2-11).**
   - `GET /api/admin/pengiriman/slot` (kelas `GUDANG`) mengembalikan per slot `perGudang[]`: gudang, hitungan grup,
     picking, paket, dan versi terakhir.
     - TERBATAS → hanya slot yang punya pekerjaan gudang cakupan, dan `perGudang` hanya gudang cakupan.
     - Filter `gudangId` di luar cakupan → 404 identik.
   - `GET …/slot/:id?gudangId=`:
     - Bila slot memuat lebih dari satu gudang dan `gudangId` kosong, admin SEMUA mendapat semua bagian, terpisah per
       gudang.
     - Admin TERBATAS selalu disaring ke cakupan. Slot tanpa pekerjaan gudang cakupan → 404 identik.
   - Daftar picking per SKU dihitung **per gudang**, tidak pernah dijumlah lintas gudang.
3. **Unduhan (O-12, B-3).**
   - `picking/unduh` dan `antar/unduh` menerima `gudangId`. Bila slot memuat lebih dari satu gudang dan `gudangId`
     kosong → 422 `GUDANG_WAJIB`, karena satu berkas hanya untuk satu gudang.
   - Admin TERBATAS memakai gudang di luar cakupan → 404 identik.
   - Unduhan berkontak tetap butuh `pii.lihat` + `pengiriman.unduh_kontak` + TOTP ulang. `log_admin` dan
     `log_audit DAFTAR_ANTAR_DIUNDUH` memuat `gudang_id`.
   - Nama berkas memuat kode gudang.
4. **Aksi paket.** Rute `…/paket/:paketId/{status,verifikasi-titik,kontak,serah-kode}` berkelas `GUDANG`. Paket yang bukan milik slot di URL (perilaku lama), **atau** `paket.gudang_id` di luar cakupan, mendapat 404 identik. Cek dilakukan sebelum kunci apa pun (kolom tidak berubah).
5. **Daftar antar per gudang × slot × armada (K5, PK-05, F2-11).**
   - J-08 menyusun calon per `(slot, gudang)`, di bawah kunci advisory `daftar-antar:{slot}`.
   - Versi naik per slot. Himpunan paket sama untuk `(slot, gudang)` → tidak ada versi baru.
   - Picking MENUNGGU di gudang A tidak menunda daftar antar gudang B di slot yang sama.
   - FFD memakai armada **gudang itu**: `armada_gudang.aktif` ∧ `armada.aktif` ∧ kapasitas terisi. Gudang tanpa armada
     yang memenuhi syarat → semua paket "belum mendapat armada" + alert `ARMADA_GUDANG_KOSONG` (MG-08).
   - Alert `DAFTAR_ANTAR_SIAP` dan `PICKING_BELUM_TERKIRIM` dikirim per `(slot, gudang)`.
6. **Permintaan picking (B-3).**
   - `lokasiId` = gudang pemenuhan grup/pesanan, dipetakan ke `kode_konfig` (IG-03). Ini termasuk gudang nonaktif yang
     masih berjalan (T-079 butir 5).
   - Pesanan individu dan COD mengikuti `pesanan_individu.gudang_id`.
   - Antar gagal → drop point pusat zona (O-11). Paket tetap milik gudang pemenuhannya, walau drop point kini milik
     gudang lain setelah zona pindah (MG-13).
7. **Cut-off per gudang.**
   - J-05 tetap per slot dan per grup, dengan `lokasiId = grup.gudang_id`.
   - Galat atau timeout Gudang untuk lokasi A tidak menghentikan grup lokasi B di slot yang sama.
   - Klaim stok lokal grup lain dihitung per gudang (sudah ada). Tes dua gudang ditambahkan.
   - Jadwal cut-off tidak berubah: tetap per slot.
8. **Kapasitas armada (B-5, F2-10, CD-06).**
   - Kapasitas tetap ditegakkan per slot per zona (tidak berubah).
   - Panel slot dan pengiriman menampilkan **peringatan** `KAPASITAS_SLOT_MELEBIHI_ARMADA` bila kedua syarat ini
     terpenuhi untuk gudang `g` (zona-zona dengan `zona.gudang_id = g`) dan slot `s` pada tanggal yang sama:
     - Σ `kapasitas_gram` slot DIBUKA/DITUTUP yang jendelanya beririsan dengan `s` (termasuk `s`) melebihi
       Σ (`armada.kapasitas_gram` × `armada_gudang.jumlah_unit`) armada aktif gudang `g`;
     - semua angka yang dibutuhkan sudah terisi.
   - Angka yang belum diisi (kapasitas slot NULL, atau `jumlah_unit` NULL) → peringatan "kapasitas armada gudang belum
     diisi", tanpa perhitungan.
   - Peringatan tidak pernah memblokir.
   - Angka diisi admin lewat rute `armada_gudang` (`ongkir.ubah`, GLOBAL).
9. **Ongkir (B-5, O-02).** Asal jarak tagihan = gudang pemenuhan grup (sudah). Pratinjau sebelum ada grup = gudang penerima zona. Tarif dari adapter / fallback admin (tidak diisi agen).
10. **Laporan harian (B-6, N-11).** Snapshot versi 3 menambah `hitungan.perGudang` dan `nominal.perGudang`.
    - Kunci dimensinya `kode_konfig` gudang pemenuhan.
    - Isi `hitungan.perGudang`: grup ditutup/tercapai/batal, pesanan lunas/selesai, paket per status akhir, outbox PICKING
      gagal, tinjauan `PICKING_GAGAL` terbuka, `STOK_NEGATIF`, dan gudang nonaktif berjalan.
    - Isi `nominal.perGudang`: Rupiah yang sama dengan §3.3 T-041 per gudang, **hanya** di panel ber-TOTP dengan
      `laporan.keuangan`.
    - Repeat rate tetap global.
    - Snapshot v1/v2 tidak diubah.
    - WA-30 tetap berisi total sampai template per gudang disetujui (MG-05).
    - `laporan.lihat` tetap tidak diberikan ke `operasional_gudang` (MG-03).
    - Dengan satu gudang, `perGudang` berisi tepat satu entri yang sama dengan total (TC-MG-075).
11. **Pemantauan gudang nonaktif berjalan.** Job harian (bisa digabung J-16) → alert `GUDANG_NONAKTIF_BERJALAN` per gudang (hitungan grup/pesanan/paket) sampai nol.
12. **E2E dua gudang (fase-2.md §2.2 butir 2).** Playwright, dua mode (`local` dan `gudang` mock), `MULTI_GUDANG_AKTIF=true`, fixture lokasi baru `lokasi.multi-gudang.e2e.json` (2 gudang × 2 zona, koordinat fiktif). Skenario E2E-MG-01–E2E-MG-05 (§7.4).

### 7.2 Perubahan data (migrasi T-080)

| Objek | Perubahan |
|---|---|
| `paket.gudang_id` | uuid NULL FK `gudang` RESTRICT → isi ulang dari grup/pesanan → `CHECK (gudang_id IS NOT NULL) NOT VALID` → `VALIDATE`; trigger BEFORE INSERT isi otomatis + konsistensi (MG-I3); trigger tidak berubah (perluas `paket_status_maju` yang sudah mengunci identitas); indeks `(gudang_id, slot_kirim_id, status)` |
| `daftar_antar.gudang_id` | sama; isi ulang dari gudang paket di `daftar_antar_stop` (wajib tepat satu, selain itu migrasi gagal), tanpa stop → gudang zona slot; UK lama `(slot_kirim_id, versi)` **dipertahankan**; indeks `(slot_kirim_id, gudang_id, versi DESC)`; trigger: semua stop = gudang daftar (MG-I3) |
| `armada_gudang` | baru: `gudang_id` FK RESTRICT, `armada_kode` FK, `aktif` boolean NN bawaan false, `jumlah_unit` integer NULL `CHECK (> 0)`, kolom audit; PK `(gudang_id, armada_kode)`; isi ulang: setiap gudang × setiap armada, `aktif = armada.aktif`, `jumlah_unit` NULL |
| `laporan_harian` | tanpa perubahan kolom; `versi` 3 = bentuk JSON baru (domain `susunLaporanHarian`) |
| `log_audit.jenis` | `ARMADA_GUDANG_KOSONG`, `GUDANG_NONAKTIF_BERJALAN`, `ARMADA_GUDANG_UBAH` |

### 7.3 Perubahan API

| Rute | Izin | Kelas | Perubahan |
|---|---|---|---|
| `GET /api/admin/pengiriman/slot` | `pengiriman.lihat` | GUDANG | + `?gudangId`; respons + `perGudang[]`, `peringatanArmada` |
| `GET /api/admin/pengiriman/slot/:id` | `pengiriman.lihat` | GUDANG | + `?gudangId`; respons bagian per gudang |
| `POST …/slot/:id/picking/unduh`, `…/antar/unduh` | seperti T-040 | GUDANG | + body `gudangId` (wajib bila slot > 1 gudang, 422 `GUDANG_WAJIB`) |
| `POST …/slot/:slotId/paket/:paketId/*` (4 rute) | seperti T-040/T-062/T-071 | GUDANG | 404 identik bila di luar cakupan |
| `GET /api/admin/slot` | `grup.lihat` | GLOBAL | + `gudang` per slot (gudang penerima zona) + `peringatanArmada` |
| `GET /api/admin/ongkir/gudang/:kode/armada` | `ongkir.ubah` | GLOBAL | baru: daftar armada gudang |
| `PUT /api/admin/ongkir/gudang/:kode/armada/:armada` | `ongkir.ubah` | GLOBAL | baru: `{aktif, jumlahUnit \| null, alasan, versiSebelum}` (kunci optimistik, `log_admin`) |
| `GET /api/admin/laporan/:tanggal`, `POST …/nominal`, `POST /laporan/unduh` | seperti T-041 | GLOBAL | + `perGudang` (versi 3); CSV + kolom `gudang` |

### 7.4 Tes (T-080)

| ID | Jenis | Isi |
|---|---|---|
| TC-MG-060 | unit domain | FFD per gudang memakai armada gudang saja; gudang tanpa armada → semua "belum mendapat armada" |
| TC-MG-061 | unit domain | peringatan kapasitas: irisan jendela, angka kosong → "belum diisi", tidak pernah blokir |
| TC-MG-062 | int | migrasi: isi ulang `paket`/`daftar_antar`/`armada_gudang` pada data satu gudang; daftar antar campur gudang di fixture rusak → migrasi gagal |
| TC-MG-063 | int | trigger: `paket.gudang_id` diisi otomatis, tidak bisa diubah; stop gudang lain di daftar antar → ditolak |
| TC-MG-064 | int worker | slot berisi grup gudang A & B (zona pindah paksa di tengah slot) → dua daftar antar terpisah, versi 1 & 2 di slot yang sama; ulang → tanpa versi baru |
| TC-MG-065 | int worker | picking MENUNGGU di A tidak menunda daftar antar B |
| TC-MG-066 | int worker | cut-off: mock Gudang timeout untuk lokasi A → grup A BUTUH_EKSTERNAL/diulang, grup B HARGA_TERKUNCI di putaran yang sama |
| TC-MG-067 | int worker | permintaan picking grup A memuat `lokasi` = kode A; pesanan individu & COD memakai gudang pesanan |
| TC-MG-068 | int API (M10) | setiap rute pengiriman: TERBATAS A → slot/paket/gudang B 404 identik, tanpa efek, tanpa `log_admin`; kontrol positif A |
| TC-MG-069 | int API | unduh: slot 2 gudang tanpa `gudangId` → 422; berkontak TERBATAS A untuk A + TOTP → 200 + log bergudang; untuk B → 404 |
| TC-MG-070 | int API | TERBATAS: rute kontak peserta grup (`/grup/:id/peserta/:pid/kontak`, GLOBAL) → 403 walau memegang `pii.lihat` |
| TC-MG-071 | int | antar gagal paket gudang lama → drop point pusat zona; `paket.gudang_id` tetap lama; daftar antar gudang lama memuat stop itu |
| TC-MG-072 | int | `armada_gudang` PUT: kunci optimistik 409, alasan wajib, log; TERBATAS → 403 |
| TC-MG-073 | int worker | laporan v3: `perGudang` hitungan per gudang pemenuhan; nominal hanya lewat rute ber-TOTP; v1/v2 tidak berubah |
| TC-MG-074 | int worker | alert `GUDANG_NONAKTIF_BERJALAN` sampai pekerjaan nol, lalu berhenti |
| TC-MG-075 | regresi | satu gudang: daftar antar, unduhan CSV (selain kolom gudang di laporan), dan laporan total identik dengan sebelum migrasi |
| TC-MG-090 | regresi | seluruh suite Fase 1 lulus dengan satu gudang (gabungan T-078–T-080) |
| TC-MG-091 | unit engine | harga tidak bergantung gudang: snapshot katalog gudang A dan B untuk produk sama → harga identik (F2-06) |

**E2E (Playwright, `apps/e2e/tests/multi-gudang.spec.ts`, mode `local` dan `gudang` mock):**

| ID | Skenario |
|---|---|
| E2E-MG-01 | Dua pembeli di zona gudang A dan zona gudang B masing-masing membuat grup di slot hari yang sama → katalog menampilkan stok gudangnya; harga identik; checkout → reservasi di gudang masing-masing; cut-off → picking `lokasi` benar; daftar antar terpisah per gudang |
| E2E-MG-02 | Admin `operasional_gudang` A login (kata sandi + TOTP) → hanya melihat gudang A di stok & pengiriman; membuka URL slot/paket B (id disalin) → halaman "tidak ditemukan"; unduh daftar antar berkontak A dengan TOTP berhasil |
| E2E-MG-03 | Stok A habis, stok B ada → pembeli zona A melihat "Stok habis" (K-20), pembeli zona B bisa checkout; stok B tidak berkurang oleh pesanan A |
| E2E-MG-04 | Impor CSV stok dua gudang (admin SEMUA) → pratinjau per baris → terapkan dengan TOTP → panel menampilkan angka baru per gudang |
| E2E-MG-05 | Mode `gudang` mock: lokasi A 503 → katalog zona A "Stok sedang dicek", zona B normal (IG-02, B-2) |

---

## 8. Cabang wajib (lintas task)

| # | Cabang | Perilaku yang ditetapkan | Task | Tes |
|---|---|---|---|---|
| CB-1 | **Zona dipindah ke gudang lain di tengah slot** (Z-03 `--paksa`) | Sinkron ditolak tanpa `--paksa` (pemakaian diperluas). Dengan `--paksa`: `zona.gudang_id` dan semua `drop_point.gudang_id` zona pindah dalam satu transaksi (MG-I4). Grup, pesanan, reservasi, dan paket yang sudah ada **tetap** di gudang lama (K1, MG-I1), termasuk grup yang belum terbit tagihan (MG-01). Grup/pesanan baru di slot yang sama → gudang baru. Kapasitas slot tetap satu (CD-06). Daftar antar, picking, cut-off, ongkir tagihan, dan cakupan admin mengikuti gudang pemenuhan. Katalog anggota grup lama memakai gudang grupnya (S-04). `log_audit` mencatat hitungan pekerjaan yang tertinggal di gudang lama | T-078, T-080 | TC-MG-006, 011, 012, 015, 064, 071 |
| CB-2 | **Gudang dinonaktifkan dengan grup terbuka** | Tanpa `--paksa`: ditolak (Z-03). Config wajib sekaligus memindah atau menonaktifkan zonanya (MG-I5). Dengan `--paksa`: `gudang.aktif = false`, baris tetap ada. Pekerjaan yang sudah menempel diselesaikan dengan stok nyata: `lokasiKeSumber` tetap memetakan, sinkron tetap berjalan untuk gudang ini, cut-off, picking, daftar antar, dan admin cakupan tetap bekerja. Pesanan baru, gabung, dan terbit tagihan → 409 `GUDANG_NONAKTIF` (MG-02). Alert harian sampai pekerjaan nol. **Tidak ada refund otomatis karena penonaktifan** (MG-I8) | T-078, T-079, T-080 | TC-MG-007, 016, 037, 038, 074 |
| CB-3 | **Stok dipindah (fisik) antar gudang** | Transfer & pemenuhan lintas gudang di luar Fase 2 (F2-07). Mode lokal: admin mencatat dua koreksi. Cara yang dianjurkan: satu CSV dua baris (atomik). Bila A turun di bawah terikat → konfirmasi + log (MG-10). Kekurangan pada cut-off → alokasi parsial + refund lewat jalur F-09 yang ada, bukan karena koreksi itu sendiri. Reservasi tidak pernah pindah gudang (MG-I2). Mode gudang: angka per lokasi berubah di sinkron berikutnya; NEKAT tidak menulis stok | T-079 | TC-MG-031, 032, 033, 039 |
| CB-4 | **Drop point mengikuti gudang zona (Z-02)** | Config tidak punya gudang per drop point. Sinkron menurunkan gudang drop point dari zona, dan DB menegakkan dengan constraint trigger. Pesanan **baru** ke drop point → gudang penerima zona. Paket yang **sudah menempel** tetap dikirim gudang pemenuhannya ke drop point itu, walau drop point kini milik gudang lain setelah CB-1 (pengecualian sementara untuk pekerjaan berjalan, bukan pelayanan lintas gudang; MG-13) | T-078, T-080 | TC-MG-009, 010, 071 |
| CB-5 | Gudang API gagal untuk satu lokasi | Sinkron, cut-off, dan picking terisolasi per lokasi/grup; zona gudang lain normal | T-079, T-080 | TC-MG-035, 066, E2E-MG-05 |
| CB-6 | Admin TERBATAS memakai id gudang lain | 404 identik (GUDANG) / 403 (GLOBAL), tanpa efek & tanpa log aksi | T-078–T-080 | TC-MG-018, 040, 068, 070 |
| CB-7 | Config berkas ≠ DB (sinkron ditolak/terlupa) | Semua jalur membaca DB; alert drift | T-078 | TC-MG-014, 021 |
| CB-8 | Zona tumpang tindih | Drop point terdekat; seri → `kode_konfig` alfabet; peringatan sinkron | T-078 | TC-MG-001, 002 |

---

## 9. Di luar cakupan T-078–T-080

Harga, modal, atau promo per gudang (F2-06). Pemenuhan lintas gudang dan transfer stok (F2-07). Instans Gudang API per cabang dan mode campuran (MG-07). Rute pengiriman nyata. Laporan untuk `operasional_gudang` (MG-03). RLS PostgreSQL (ADR-0002 alternatif E). Mengubah `project-specs/*` (dilakukan pemilik/PM setelah review).

---

## 10. Butuh keputusan

Semua punya bawaan yang sudah dibangun di spec ini (gagal tertutup atau perilaku lama). Mengubah bawaan = perubahan kecil di task terkait.

| ID | Pertanyaan | Pemilik | Bawaan di spec |
|---|---|---|---|
| MG-01 | Grup **belum terbit tagihan** di zona yang dipindah gudang (CB-1): tetap di gudang lama atau ikut gudang baru? | Randy (+ Operations) | Tetap gudang lama (K1; tanpa reservasi/uang, jadi bisa diubah ke "ikut baru" tanpa migrasi data) |
| MG-02 | Grup belum terbit tagihan pada gudang yang dinonaktifkan paksa (CB-2): boleh terbit tagihan atau tidak? | Randy | Tidak boleh: 409 `GUDANG_NONAKTIF` (gagal tertutup; grup lalu mengikuti jalur gagal yang ada) |
| MG-03 | Izin `operasional_gudang`: `pii.lihat` + `pengiriman.unduh_kontak` (daftar antar berkontak gudangnya)? `pengiriman.retur`? `laporan.lihat` per gudang? | Joseph (+ hukum untuk PII) | Ya untuk `pii.lihat` + `unduh_kontak` (dibatasi cakupan); tidak untuk retur & laporan |
| MG-04 | Satu admin `operasional_gudang` boleh memegang > 1 gudang? Boleh digabung peran lain? | Joseph | ≥ 1 gudang boleh; eksklusif (tidak digabung) |
| MG-05 | WA-30 dengan rincian per gudang butuh template baru (persetujuan Meta) | Randy (+ Efan) | WA tetap total; rincian per gudang di panel |
| MG-06 | Katalog tanpa zona: label stok dari gudang PUSAT (S-14) atau tanpa label stok? | Randy | Gudang PUSAT (perilaku sekarang, T-025) |
| MG-07 | Satu sistem Gudang dengan banyak lokasi (IG-03) atau instans Gudang API per cabang; mode campuran local/gudang per gudang? | Joseph (+ tim Gudang) | Satu instans, banyak lokasi; tanpa mode campuran |
| MG-08 | Armada per gudang: siapa mengisi `jumlah_unit`; gudang baru tanpa armada gudang → semua paket manual, atau pakai armada global? | Efan (Operations) | Diisi admin; tanpa armada gudang → "belum mendapat armada" + alert (gagal tertutup) |
| MG-09 | Kapan & oleh siapa `MULTI_GUDANG_AKTIF=true` di production | Joseph | Setelah T-078–T-080 lulus Reality Checker, pilot T-046 lulus, dan persetujuan pemilik squad (F2-30) |
| MG-10 | Koreksi stok di bawah "terikat": peringatan atau blokir? | Efan (Operations) | Peringatan + konfirmasi wajib + log (bukan blokir) |
| MG-11 | Perlu aksi "pindah stok A → B" tersendiri di panel? | Joseph (+ Operations) | Tidak; CSV dua baris atomik (F2-07) |
| MG-12 | `GET /api/admin/log` untuk `operasional_gudang` | Joseph | Tidak ada akses (GLOBAL → 403) |
| MG-13 | Paket gudang lama ke drop point yang zonanya sudah pindah gudang (CB-4): diantar gudang lama, atau ditahan sampai diputuskan admin? | Efan (Operations) | Diantar gudang lama (paket tetap milik gudang pemenuhan) |

---

## Riwayat versi

| Versi | Tanggal | Perubahan |
|---|---|---|
| 0.1 | 28 Des 2026 | Draf awal (T-077) |
