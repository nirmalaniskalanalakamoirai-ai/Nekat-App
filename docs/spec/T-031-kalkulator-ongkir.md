# T-031 — Kalkulator ongkir & pemilihan armada

| Atribut | Nilai |
|---|---|
| Task | T-031 (kode) — Backend Architect |
| Branch | `task/T-031-kalkulator-ongkir` (belum PR) |
| Sumber wajib | `project-specs/keputusan.md` §4, §6, #4, H6, K-05, K-25, K-28, P-12, F-20, K-38; `docs/flow/ongkir-slot.md` (T-006) §2–§4, §6, §9, §10.1, §11 |
| Dipakai oleh | T-033 (checkout), T-040 (daftar antar), T-032 (gratis ongkir) |
| Migrasi | **0012** `0012_tarif_append_only_t031.sql` (putaran 1): trigger `tarif_armada_append_only` (UPDATE/DELETE ditolak, fungsi `tolak_ubah_append_only()` dari 0002). Tabel lain sudah ada (0003/0006). **Urutan merge: SETELAH T-023** (`task/T-023-cutoff-grup`, 0010 & 0011). `when` jurnal 0012 (1796200000000) > 0011 T-023 (1796148371509); konflik `_journal.json` saat merge: pertahankan entri 10, 11, 12 berurutan. Tanpa snapshot meta (hanya trigger) |

**Tidak ada angka tarif, kapasitas, atau harga di kode, seed, maupun dokumen ini.** Angka di tes adalah fiktif untuk uji. Semua field kosong bawaan; kosong = belum diatur = antar rumah tidak tersedia (gagal tertutup).

---

## 1. Ringkasan

| Butir | Lokasi |
|---|---|
| Domain murni: `hitungOngkir`, `hitungOngkirUnit`, `siapkanKandidat`, `armadaTerkecilCukup`, `bagiOngkir`, `tentukanPenerimaSisa`, aturan panel `cekKeadaanArmadaAdmin`, batas teknis | `packages/domain/src/ongkir/` |
| Port: `SumberKonfigArmada`, `SumberJarak` (+ implementasi garis lurus) | `packages/domain/src/ongkir/port.ts` |
| Repo DB: `buatRepoAdminOngkir`, `buatRepoPratinjauOngkir` | `packages/db/src/repo/ongkir.ts` |
| API admin: `GET /api/admin/ongkir`, `PATCH /api/admin/ongkir/armada/:kode`, `POST /api/admin/ongkir/armada/:kode/tarif` | `apps/api/src/admin/rute-ongkir.ts` (di dalam plugin `ruteAdmin`) |
| API pembeli: `POST /api/ongkir/pratinjau` | `apps/api/src/ongkir/{layanan,rute}.ts` |
| Panel web: menu "Ongkir & Armada" | `apps/web/src/admin/Ongkir.tsx`, `ongkir.ts` |

## 2. Domain `hitungOngkir`

Rumus (keputusan §4, K-05; flow §3.2): per unit armada `u`

```
pembilang_u = 1000 × T0_u + B_u(gram) × Tkg_u + J(meter) × Tkm_u      (BigInt)
ongkir_u    = ⌊pembilang_u / 1000⌋ ;  sisa_u = pembilang_u mod 1000
ongkir      = Σ ongkir_u
```

- **Uang:** BigInt di dalam (B × Tkg bisa > 2^53); hasil wajib bilangan bulat aman, selain itu `ONGKIR_TERLALU_BESAR`. Tarif & kapasitas tersimpan wajib integer aman ≥ 0 (kapasitas > 0), selain itu `TARIF_TIDAK_VALID`.
- **Pembulatan (H6/K-28):** tidak ada pembulatan ke ratusan/ribuan. Pecahan < Rp1 per unit dibuang (O-01 DEFAULT SEMENTARA, pembeli diuntungkan) dan dikembalikan sebagai `sisaPecahanPer1000` (bigint) agar T-033 bisa mencatatnya di `kuotasi_ongkir.rincian`.
- **Armada (flow §4):** kandidat = armada aktif. Urut kapasitas naik; seri → ongkir lebih kecil untuk muatan itu; seri → kode alfabet (deterministik, urutan masukan tidak berpengaruh — diuji properti).
  - `B ≤ Kmax` → satu unit armada terkecil yang cukup.
  - `B > Kmax` → `⌊B/Kmax⌋` unit armada terbesar + satu unit armada terkecil yang cukup untuk sisa. Hasil **dikelompokkan** (`muatan[]` maks. 2 entri dengan `jumlahUnit`) sehingga berat raksasa tidak membuat larik raksasa (anti DoS).
  - Satu unit satuan jual > Kmax → `ARMADA_TIDAK_CUKUP` (CG-04).
- **Gagal tertutup:** tidak ada armada aktif → `ARMADA_KOSONG`; ada armada **aktif** yang kapasitas/tarifnya kosong → `ONGKIR_TIDAK_TERSEDIA` (bukan dilewati, ONG-03); berat 0 → `BERAT_BELUM_DIISI`.
- **Drop point:** `{ caraKirim: "DROP_POINT" }` → ongkir 0, tarif tidak dibaca sama sekali (drop point tetap jalan walau tarif belum diatur, CG-02).
- `bagiOngkir` / `tentukanPenerimaSisa` (flow §6.2, K-25/K-44/O-04) disiapkan untuk T-033; invarian Σ bagian = ongkir diuji properti.

## 3. Sumber tarif & armada (port)

- `SumberKonfigArmada.bacaArmada()` → `KonfigArmada[]` (field `null` = kosong).
- Implementasi T-031 = **tarif panel admin**: versi terbaru `tarif_armada` dengan `sumber_adapter = 'ADMIN'` dan `berlaku_mulai ≤ clock_timestamp()` (DISTINCT ON per armada; seri → `dibuat_pada`, `id`). Ini sumber #3 di flow §3.3. Adapter aplikasi eksternal (#1) dan tarif eksternal tersimpan (#2) **belum** ada → ONG-01/ONG-04.
- Tidak ada angka bawaan di mana pun. Seed T-013 hanya membuat MOTOR/TOSSA/PICKUP nonaktif tanpa kapasitas & tarif (diuji).

## 4. Panel admin

Semua rute di dalam plugin `ruteAdmin` (T-036) → mewarisi: sesi penuh **setelah TOTP** (H9; sesi "pra" yang baru lolos kata sandi ditolak 401), CSRF pada mutasi, cek origin/`Sec-Fetch-Site`, JSON saja, batas laju, header keamanan, RBAC.

| Rute | Izin | Isi |
|---|---|---|
| `GET /api/admin/ongkir` | `ongkir.ubah` | armada + versi tarif ADMIN berlaku (`null` = belum diatur), `siapDipakai`, batas teknis |
| `PATCH /api/admin/ongkir/armada/:kode` | `ongkir.ubah` | `{ kapasitasGram?: int 1..1e8 \| null, aktif?: bool, versiSebelum: string (dari GET `versi`), alasan }` → 204 |
| `POST /api/admin/ongkir/armada/:kode/tarif` | `ongkir.ubah` | `{ tarifDasarRp, tarifPerKgRp, tarifPerKmRp: int 0..1e9 \| null (ketiganya WAJIB dikirim), tarifIdSebelum: uuid \| null, alasan }` → 201 `{id}` |

- **Alasan wajib** (3–500 karakter). Body ketat (field lain → 400). Kode armada `^[A-Z][A-Z0-9_]{0,31}$`.
- **Field kosong:** dikirim sebagai `null`, disimpan `NULL`. Web mengubah isian kosong menjadi `null`, tidak pernah 0.
- **Konsistensi (domain `cekKeadaanArmadaAdmin`):** armada aktif wajib kapasitas + tarif lengkap; mengaktifkan tanpa itu, atau mengosongkan field armada aktif → 422 `DITOLAK`. Simpan yang tidak mengubah apa pun → 422.
- **Kunci optimistik:** PATCH armada memakai `versiSebelum` = `versi` dari GET (`diubah_pada` dalam mikrodetik epoch, diisi `clock_timestamp()` setiap simpan) sehingga perubahan A→B→A admin lain tetap terdeteksi (ABA); tarif memakai `tarifIdSebelum`. Beda dengan DB → 409 `KONFLIK`. Baris `armada` dikunci `FOR UPDATE`; versi tarif memakai `clock_timestamp()` setelah kunci (urutan versi = urutan commit). Dua admin bersamaan dari versi sama → tepat satu berhasil (diuji di PG16).
- **Tarif append-only:** setiap simpan = baris `tarif_armada` baru (`sumber_adapter = 'ADMIN'`, berlaku segera). UPDATE/DELETE ditolak DB (trigger 0012, SQLSTATE 42501); tidak ada jalur aplikasi sah yang meng-UPDATE tarif, jadi tanpa pengecualian. Versi pertama yang ketiga tarifnya kosong (tidak mengubah apa pun) → 422.
- **Audit (satu transaksi dengan perubahan):** `log_admin` (izin, entitas `armada`/`tarif_armada`, `sebelum`/`sesudah` lewat `redaksiUntukLog`, alasan, `ip_hmac`) **dan** `log_audit` (`ONGKIR_ARMADA_DIUBAH` / `ONGKIR_TARIF_DIUBAH`, aktor `ADMIN`, data `{adminId, izin, sebelum, sesudah}`; alasan teks bebas hanya di `log_admin`). Penolakan tidak meninggalkan log. Log terbaca di `/api/admin/log?entitasJenis=armada|tarif_armada`.
- DB tetap menjadi lantai terakhir: CHECK `tarif_nonneg`, `armada_kapasitas_positif`, `armada_aktif_butuh_kapasitas`.

## 5. API pratinjau ongkir (untuk T-033)

`POST /api/ongkir/pratinjau` — hook autentikasi pembeli T-016c (sesi + CSRF; dibekukan/dihapus 403; tanpa login terkonfigurasi 401). `akunId` hanya dari sesi.

```json
{ "tujuan": { "jenis": "ALAMAT", "alamatId": "<uuid>" }
         | { "jenis": "DROP_POINT", "dropPointId": "<uuid>" }
         | { "jenis": "DROP_POINT", "dropPointKode": "dp-…" },
  "zonaKode": "z-…",                         // WAJIB; alamat/drop point di zona lain → 403 ZONA_BERBEDA
  "keranjang": [{ "satuanJualId": "<uuid>", "qty": 1 }] }   // 1..200 baris, qty 1..1.000.000, unik
```

Alur: tujuan milik akun (alamat tidak dihapus) / drop point aktif → zona aktif → zona tujuan == `zonaKode` → berat dari `satuan_jual.berat_gram` **hanya satuan `tayang = true`** (lainnya = `SATUAN_TIDAK_DIKENAL`; klien tidak pernah mengirim berat/ongkir, TC-OS-31) → drop point: ongkir 0 + flag `hargaMitraDropPoint` → antar rumah: titik alamat wajib, asal = gudang penerima zona (F-20) dengan koordinat dari `config/lokasi.json` (M7), jarak lewat `SumberJarak`, lalu `hitungOngkir`.

| Hasil | HTTP |
|---|---|
| `{caraKirim:"ANTAR_RUMAH", ongkirRp, perkiraan:true, beratGram, armada:[{kode, jumlahUnit}]}` | 200 |
| `{caraKirim:"DROP_POINT", ongkirRp:0, dropPoint:{nama, jamAmbil}, hargaMitraDropPoint}` | 200 |
| `ARMADA_KOSONG`, `ONGKIR_TIDAK_TERSEDIA`, `TARIF_TIDAK_VALID`, `ZONA_BELUM_DIATUR`, `JARAK_TIDAK_TERSEDIA`; layanan belum siap `ONGKIR_BELUM_SIAP` | 503 |
| `TUJUAN_TIDAK_VALID`, `ALAMAT_BUTUH_TITIK`, `BERAT_BELUM_DIISI`, `SATUAN_TIDAK_DIKENAL`, `ARMADA_TIDAK_CUKUP`, `ONGKIR_TERLALU_BESAR` | 422 |
| `LUAR_ZONA`, `ZONA_BERBEDA` | 403 |
| Body tidak valid / field asing | 400 |
| Batas laju (60/akun/menit, 300/IP/menit) | 429 + `Retry-After` |

- **Privasi:** respons tanpa jarak, koordinat, tarif. Koordinat rumah tidak dicatat; peristiwa log hanya `{hasil, caraKirim, sumberJarak, jumlahUnitArmada}` dan hanya saat gagal. Galat `SumberJarak` tidak diteruskan (bisa memuat koordinat). `Cache-Control: no-store`.
- **Perkiraan:** pratinjau = satu akun, satu alamat, isi keranjangnya sendiri. Ongkir grup (O-03: per grup, satu rute) + pembagian (`bagiOngkir`) dihitung T-033 saat tagihan terbit → ONG-04. Label "perkiraan" wajib di UI (flow §6.1).
- K-38/P-28: kata "Mitra" & info drop point hanya di checkout; rute ini memang untuk checkout.

## 6. Tes

| Lapis | Berkas | Isi |
|---|---|---|
| Unit domain | `packages/domain/src/ongkir/hitung.test.ts` | TC-OS-01..07, 11, 13–15, 17, 39; BigInt > 2^53; field kosong per kolom; nonaktif diabaikan; nilai rusak; batas aman; **properti** (PRNG berbenih, 2.000 kasus): muatan menutup berat tepat, tiap unit ≤ kapasitas, total = Σ unit, `1000×ongkir + sisa = pembilang`, armada terkecil; determinisme urutan; `bagiOngkir` Σ & selisih < n |
| Rute admin (palsu) | `apps/api/src/admin/ongkir.test.ts` | 401 tanpa sesi & sesi pra (belum TOTP), 403 CSRF/origin/tanpa izin, 503, validasi (alasan, negatif, pecahan, string, > batas, key tarif hilang, field asing, kode armada), null diteruskan, konteks log, 409/422/404 |
| Rute pratinjau (palsu) | `apps/api/src/ongkir/rute.test.ts` | 401/403/503, rumus, drop point tanpa baca tarif, flag O-05, gagal tertutup, semua kode galat → status, pecah armada, body ketat, 429, tanpa koordinat di respons/log |
| Integrasi PG16 repo | `packages/db/src/ongkir.int.test.ts` | seed kosong, aturan aktif/kosong, versi append-only, KONFLIK/DITOLAK/TIDAK_ADA, **2 admin paralel → 1 menang**, log_admin + log_audit, CHECK DB, tarif masa depan & sumber non-ADMIN diabaikan, tujuan milik akun/dihapus/luar zona/drop point mati/kode, flag jsonb ketat |
| Integrasi PG16 API | `apps/api/src/ongkir/ongkir.int.test.ts` | admin CLI → kata sandi + TOTP → isi kapasitas & tarif lewat HTTP → pratinjau (503 sebelum diisi, rumus haversine sesudah, pecah unit), log terbaca di `/api/admin/log` |
| Web | `apps/web/src/admin/ongkir.test.ts` | isian kosong → null (bukan 0); titik hanya pemisah ribuan benar (`^\d{1,3}(\.\d{3})+$\|^\d+$`; "2.5", "1.50" ditolak); pratinjau "= x kg"; peringatan armada aktif terakhir |

## 6a. Kontrak untuk T-033 (checkout)

- **dropPoint.zona == grup.zona** (dan alamat.zona == grup.zona): T-033 WAJIB mengirim/memakai zona grup sebagai `zonaKode` (atau memanggil `LayananOngkir.pratinjau` dengan `zonaKode` = kode zona grup) dan menolak tujuan di zona lain (403 `ZONA_BERBEDA`), juga di transaksi penerbitan tagihan (cek ulang di server, bukan hanya UI).
- Berat dihitung hanya dari satuan tayang; satuan yang berhenti tayang setelah masuk keranjang membuat pratinjau 422 `SATUAN_TIDAK_DIKENAL` (keranjang perlu dimuat ulang).
- Tampilkan ongkir antar rumah sebagai "perkiraan" (ONG-04).

## 6b. Panel admin web (putaran 1)

- Isian angka: kosong = null; titik hanya sebagai pemisah ribuan yang benar.
- Kapasitas (gram) menampilkan pratinjau "= x kg" di samping isian.
- Galat ditampilkan per form (armada / tarif), bukan satu pesan bersama.
- Menonaktifkan armada aktif terakhir meminta konfirmasi (antar rumah jadi tidak tersedia).

## 7. Ditunda (bukan T-031)

- Adapter aplikasi eksternal tarif (#4, K-05; mode `TARIF` / `ONGKIR_JADI`), sumber #2 (tarif eksternal tersimpan + `ongkir.usia_maks_tarif_menit`), `ongkir.batas_wajar_rp` → ONG-01.
- Sumber jarak rute & multi-titik (O-02) → ONG-02.
- `kuotasi_ongkir` (penulisan, `berlaku_sampai`, `rincian` sisa pecahan), `kuotasi_invoice`, `penanggungan_ongkir`, `pola_slot`, `pemakaian_slot` (flow §2.1) → T-033/T-040 (butuh migrasi; nomor setelah T-023 0010/0011).
- Volume armada (O-06), gratis ongkir (T-032), UI checkout (T-033).
- Endpoint `GET grup/{kode}/opsi-kirim` (flow §10.2) → T-033, memakai `LayananOngkir` yang sama.

## 8. Keputusan baru

ONG-01..ONG-09 di `project-specs/keputusan-terbuka.md` (bagian "Dari T-031").
