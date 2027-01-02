# T-081 — Spesifikasi Akun Usaha: Mitra Grosir & Franchise (area C & D)

| Atribut | Nilai |
|---|---|
| Task | T-081, branch `task/T-081-spec-akun-usaha` (berbasis `main` 52a1ca0) |
| Penyusun | Workflow Architect (squad Produk & flow, pemilik: Randy) |
| Versi / status | v0.3, 30 Des 2026, **Draf**, perbaikan putaran 2 (terakhir): N1, §0 butir 3, silang-periksa T-086. Putaran 1: B1–B6, O1–O9, Q1/Q3. Menunggu review ulang Reality Checker. Spec ini tidak boleh berstatus Approved sebelum lulus (§18) |
| Implementasi | T-082a–d (pengajuan & verifikasi Mitra), T-083a–c (jalur pesanan Mitra), T-084a–c (Franchise: outlet, dry-run, flag), T-085a–b (jalur pesanan Franchise). Pembagian per PR ada di §16 |
| Sumber wajib | `CLAUDE.md` (aturan harga, aturan 4 & 6); `project-specs/fase-2.md` §4.C, §4.D, §5, §8 (R-06, R-07, R-08), §9; `keputusan-terbuka.md` F2-12 s.d. F2-24, F2-30, F2-32, F2-34, F2-35; `keputusan.md` #2, #3, #4 (drop point = tingkat Mitra), K-08, K-14, K-15, K-16, K-23, K-27, K-29, K-31, K-36, K-38, K-40, K-42, K-49, P-03, P-05, P-06, P-14, P-16, P-19, P-22, P-28, O-05, CD-06, CD-07, CK-14, H12 |
| Dibaca | `docs/spec/engine-harga.md` (§1–§5, §7, §8); `docs/spec/T-037-admin-harga.md`; `docs/spec/T-004-model-data.md` (§3.1–§3.3, §3.7, §3.9, §3.15, §6); `docs/spec/T-017-persetujuan-sk.md`; `docs/flow/pembayaran.md` (§3, §4.1, §7, §8, §9, §11); `docs/spec/T-074-lingkaran-belanja.md` (pola spec, `anonimkan_akun`) |
| Kode yang diperiksa | `packages/domain/src/harga/{baris,hitung,tipe}.ts`; `packages/domain/src/promo/evaluasi.ts`; `packages/domain/src/checkout/individu.ts`; `packages/domain/src/admin/akses.ts`; `packages/db/migrasi/0001`, `0003`, `0018`, `0022`, `0038`; `packages/db/src/repo/{pesanan-individu,checkout}.ts`; `packages/db/src/skema/{akun,log}.ts`; `apps/api/src/pesanan-individu/rute.ts`; `apps/api/src/admin/{rute,rute-promo,konfig}.ts`; `apps/api/src/katalog/konteks-sesi.ts`; `apps/api/src/pembeli/{autentikasi,asal-mutasi}.ts`; `packages/shared/src/legal.ts`; `apps/worker/src/main.ts` |
| Di luar cakupan | Tempo (area E, T-086), drop point dikelola Mitra, multi-staf per Mitra/outlet, Franchise menjual lewat NEKAT, biaya waralaba/royalti (F2-23), e-Faktur (F2-24), referral |

**Tidak ada angka bisnis di dokumen ini.** Harga, margin, minimum order, MOQ, dan biaya admin B2B adalah **isian pemilik**. Selama kosong, fitur yang bergantung padanya **gagal tertutup**. Batas teknis (ukuran foto, jeda ajukan ulang, umur URL bertanda tangan, batas laju) berupa variabel env **tanpa nilai bawaan di kode**: env kosong atau tidak sah membuat rute terkait menjawab 503 `KONFIGURASI_BELUM_SIAP`. Nilai env ditetapkan Joseph (§15).

---

## 0. Ringkasan desain

1. **Satu akun, status usaha terpisah.** Nomor HP tetap satu akun (F2-17). Status usaha disimpan di tabel jangkar baru `akun_usaha` (satu baris per akun). `akun.jenis_pelanggan` tetap menjadi kolom yang dibaca kode lama, dan diselaraskan oleh **constraint trigger** di transaksi yang sama. Tabel jangkar ini juga menjadi **titik kunci** untuk race "dicabut di tengah checkout" (§6.7).
2. **Jalur pesanan B2B = jalur pesanan individu + `jalur`.** Tidak ada `jenis_pesanan` baru. `invoice.jenis_pesanan` tetap `INDIVIDU`, sehingga picking, status, TTL, webhook, refund K-29/K-49, dan slot CD-06 dipakai tanpa perubahan. Tabel `pesanan_individu` mendapat kolom `jalur` (`KONSUMEN` | `MITRA` | `FRANCHISE`, bawaan `KONSUMEN`). Rute pembeli baru `/api/pesanan-usaha/*` memanggil layanan yang sama dengan parameter jalur dari **server** (dari `akun_usaha`, bukan dari klien).
3. **Harga hanya dari engine yang sama.** Fungsi domain baru `hargaBarisUsaha(t, levelJalur, qty)` berada di sebelah `jenisHargaBaris` dan memakai `TabelHarga` yang sama. Urutan fallback: FRANCHISE → MITRA_GROSIR → SATUAN (K-27, F2-20). Fallback selalu ke harga yang **lebih tinggi atau sama**, sehingga pagar PG-1/PG-2 tidak bisa dilanggar. **Bawaan bangun (gagal tertutup):** harga level B2B hanya dipakai bila gerbang grosir konsumen terbuka untuk baris itu, yaitu tier grup satuan itu aktif (`bolehGrup`, P-21) atau MOQ grosir terisi dan terpenuhi. Selain itu baris memakai harga satuan. Untuk jalur **MITRA** ini berarti baris tidak pernah lebih murah daripada yang bisa didapat konsumen untuk baris yang sama (K-14: harga Mitra = harga grup). Jalur FRANCHISE memakai gerbang yang sama, tetapi harganya memang boleh lebih murah dari konsumen (pagar P-22 Satuan ≥ Mitra ≥ Franchise). Aturan gerbang adalah aturan harga/MOQ, jadi keputusan finalnya milik Randy (AU-03, AU-23).
4. **Gagal tertutup di setiap pintu.** Pengajuan tidak tampil bila `mitra.pengajuan_aktif` mati. Jalur Mitra tidak tersedia bila `mitra.min_order_rp` kosong. Jalur Franchise tidak tersedia bila `franchise.aktif` mati **atau** `franchise.min_order_rp` kosong. COD ditolak di jalur B2B di tiga lapis: domain, API, dan trigger DB.
5. **Verifikasi Mitra cukup satu admin** (`mitra.verifikasi` + TOTP ulang + alasan), tanpa empat mata. Alasannya: selama K-14 berlaku, harga Mitra = harga grup, sehingga persetujuan tidak membuka harga yang lebih murah dari yang bisa didapat pembeli grup, dan tidak ada uang berpindah. Bila F2-15 memutuskan harga Mitra < harga grup, empat mata wajib ditinjau ulang (AU-01).
6. **Franchise dinyalakan dengan dry-run yang dihitung ulang saat aktivasi.** Lapis DB 0018 sudah menolak *penulisan* sel Franchise yang melanggar pagar. Namun modal yang bergerak (sinkron Gudang, sel campuran PERSEN/RUPIAH) masih bisa membuat sel lama melanggar. Begitu level FRANCHISE aktif, K-42 menahan **kedua** harga, sehingga harga grup konsumen atau bahkan status tayang bisa hilang. Karena itu aktivasi menjalankan ulang dry-run di dalam transaksinya dan menolak bila ada dampak ke konsumen (AU-10).
7. **Kartu = detail tidak berubah.** Akun B2B melihat kartu dan detail yang **sama persis** dengan pembeli lain (konteks katalog/grup yang sudah ada). Harga level B2B hanya tampil di keranjang dan checkout "Pesanan Mitra"/"Pesanan Franchise" (K-38, P-28). PG-6 tetap terpenuhi tanpa konteks tampil baru (AU-09).
8. **Expand-only.** Tabel baru, kolom baru ber-DEFAULT, CHECK diperluas (pola `DROP … ADD … NOT VALID` lalu `VALIDATE`, sama dengan `outbox_jenis` 0022), dan `CREATE OR REPLACE anonimkan_akun`. Tidak ada kolom yang dihapus atau diubah tipenya. Tidak ada backfill selain DEFAULT. Rollback = mematikan flag. Nomor migrasi diambil saat merge (berikutnya setelah migrasi terakhir di `main`).

---

## 1. Aktor

| Aktor | Peran |
|---|---|
| Pemohon (pembeli login OTP) | Mengisi pengajuan Mitra, mengunggah foto, menyetujui S&K Mitra + Kebijakan Privasi, memperbaiki, menarik pengajuan |
| Mitra Grosir (akun `MITRA_GROSIR`) | Berbelanja di jalur Mitra; tetap bisa ikut/membuat grup dan "Beli sendiri" sebagai konsumen |
| Akun Franchise (akun `FRANCHISE`) | Berbelanja di jalur Franchise; jalur konsumen tetap tersedia |
| Admin `mitra.verifikasi` (owner, admin) | Setujui / tolak / minta perbaikan / cabut Mitra |
| Admin `mitra.lihat` (owner, admin, operasional_senior, cs) | Melihat antrean dan data tersamar |
| Owner `franchise.kelola` | Mendaftarkan outlet, menautkan akun, mencabut, menjalankan dry-run, menyalakan/mematikan `franchise.aktif` |
| Owner `konfigurasi.ubah` | Mengisi `mitra.min_order_rp`, `franchise.min_order_rp`, `biaya_admin.pesanan_b2b`, `mitra.pengajuan_aktif` |
| API (`apps/api`) | Validasi, auth, CSRF, IDOR, upload foto, penerbitan tagihan |
| Engine harga (`packages/domain/harga`) | `hitungTabelHarga`, `hargaBarisUsaha` (baru), `validasiPagar` |
| PostgreSQL | Constraint trigger keselarasan status, CHECK COD, CHECK harga > modal yang sudah ada |
| Penyimpanan berkas (port baru `PenyimpananBerkas`) | Foto pengajuan; dev = disk lokal, production = object storage S3-compatible region Indonesia (H12, F2-35) |
| Worker (`apps/worker`) | Job batal tagihan B2B setelah cabut, sapu foto yatim, retensi foto, pantau pagar Franchise |
| Xendit | QRIS/VA untuk tagihan B2B (alur T-029/T-030 tanpa perubahan) |

---

## 2. Prasyarat

- Login OTP (T-016) dan gerbang S&K/Kebijakan Privasi F-23 (T-017) berjalan.
- Jalur pesanan individu T-051/T-052/T-060/T-071/T-078a ada di `main` (urutan kunci di `pesanan-individu.ts` baris 4–15).
- Panel harga T-037 sudah menampilkan dan memvalidasi kolom **Franchise**, dan lapis DB 0018 menegakkan P-22 untuk ketiga level saat tulis. Kolom CSV `harga_franchise` sudah ada (T-038). **T-084 tidak perlu "membuka kolom"; yang dibangun hanya tanda fallback dan filter (§9.3).**
- Konsultan hukum menyerahkan teks S&K Mitra dan Kebijakan Privasi versi Fase 2. Sampai teks itu ada, `mitra.pengajuan_aktif` tidak bisa dinyalakan (§4.4: gerbang `LEGAL_BELUM_SIAP`).
- Untuk production: penyedia object storage region Indonesia (Joseph). Untuk Codespaces: MinIO atau adapter disk lokal.

---

## 3. Model data — rencana expand-only (tanpa nomor migrasi)

Setiap PR mengambil nomor migrasi berikutnya saat merge (pagar jurnal T-039 `periksaJurnalMigrasi`: idx berurutan, `when` naik ketat). Semua uang `bigint` Rupiah (M1). Semua FK `ON DELETE RESTRICT`.

### 3.1 `akun_usaha` (T-082a) — jangkar status usaha, satu baris per akun

| Kolom | Tipe | Catatan |
|---|---|---|
| akun_id | uuid | PK, FK `akun` |
| jenis | text | NN, `CHECK IN ('MITRA_GROSIR','FRANCHISE')` |
| status | text | NN, `CHECK IN ('AKTIF','DICABUT')` |
| pengajuan_mitra_id | uuid | FK, wajib bila `jenis = 'MITRA_GROSIR'` |
| outlet_franchise_id | uuid | FK, wajib bila `jenis = 'FRANCHISE'`; `CHECK (num_nonnulls(pengajuan_mitra_id, outlet_franchise_id) = 1)` |
| aktif_sejak | timestamptz | NN |
| dicabut_pada, dicabut_oleh, alasan_cabut | timestamptz, uuid FK `admin`, text | `dicabut_pada` dan `alasan_cabut` wajib bila `DICABUT`. `dicabut_oleh` wajib bila `DICABUT`, **kecuali** `alasan_cabut = 'AKUN_DIHAPUS'` (pencabutan sistem oleh `anonimkan_akun`, tanpa admin): `CHECK (status <> 'DICABUT' OR (dicabut_pada IS NOT NULL AND alasan_cabut IS NOT NULL AND (dicabut_oleh IS NOT NULL OR alasan_cabut = 'AKUN_DIHAPUS')))`. Alasan admin 3–500 karakter |
| izinkan_ajukan_ulang | boolean | NN bawaan `false`; hanya bermakna setelah `DICABUT` (AU-05) |
| versi | bigint | NN bawaan 1, naik di setiap UPDATE (konkurensi optimistis panel) |

- Baris dibuat saat pertama kali disetujui atau ditautkan. Pencabutan lalu persetujuan ulang **meng-UPDATE** baris yang sama dengan rujukan baru, sehingga riwayatnya tersimpan di `pengajuan_mitra`, `outlet_franchise`, dan `log_admin`.
- **Tulis hanya lewat upsert bersyarat** (B4), di bawah kunci advisory `akun-usaha:{akun}` (§3.8): `INSERT … ON CONFLICT (akun_id) DO UPDATE SET jenis = EXCLUDED.jenis, status = 'AKTIF', pengajuan_mitra_id = EXCLUDED.pengajuan_mitra_id, outlet_franchise_id = EXCLUDED.outlet_franchise_id, aktif_sejak = EXCLUDED.aktif_sejak, dicabut_pada = NULL, dicabut_oleh = NULL, alasan_cabut = NULL, izinkan_ajukan_ulang = false, versi = akun_usaha.versi + 1 WHERE akun_usaha.status = 'DICABUT'`. `rowCount = 0` berarti akun sudah AKTIF sebagai akun usaha (Mitra atau Franchise) → rollback + 409 `SUDAH_AKUN_USAHA`. Dengan ini, setujui Mitra (A1) dan tautkan Franchise (F-2) yang berbalapan tidak bisa menghasilkan dua status.
- **Constraint trigger `akun_usaha_selaras`** (`DEFERRABLE INITIALLY DEFERRED`, pada `akun_usaha` AFTER INSERT/UPDATE, dan pada `akun` AFTER INSERT serta AFTER UPDATE OF `jenis_pelanggan`). Saat commit wajib berlaku `akun.jenis_pelanggan = CASE WHEN akun_usaha.status = 'AKTIF' THEN akun_usaha.jenis ELSE 'PERORANGAN' END`, dan akun tanpa baris `akun_usaha` (termasuk akun baru yang di-INSERT) wajib `PERORANGAN`. Pelanggaran → `23514` `akun_usaha_selaras`. Dengan ini, SQL manual yang hanya mengubah `jenis_pelanggan` tidak bisa memberi harga B2B. Fungsi trigger memakai **pembacaan biasa tanpa kunci** (tanpa `FOR SHARE`/`FOR UPDATE`, `SET search_path = pg_catalog, public, pg_temp` seperti 0018). Ketepatan terhadap tulisan bersamaan tidak bergantung pada trigger, tetapi pada serialisasi kunci advisory `akun-usaha:{akun}` di semua jalur tulis (§3.8). Trigger hanya jaring pengaman untuk jalur yang melewati domain.

### 3.2 `pengajuan_mitra` (T-082a) — satu baris per pengajuan (riwayat)

| Kolom | Tipe | Catatan |
|---|---|---|
| id | uuid | PK |
| akun_id | uuid | FK `akun` NN |
| status | text | NN, `CHECK IN ('AJUAN','PERLU_PERBAIKAN','DIVERIFIKASI','DITOLAK','DICABUT','DITARIK')` (§4.1) |
| nama_usaha | text | NN 1–80 karakter (batas teknis, pola `nama_panggilan`) |
| jenis_usaha | text | NN, kode dari daftar `JENIS_USAHA` di `packages/shared` (daftar diputuskan AU-08; `LAINNYA` + `jenis_usaha_lain` 1–40) |
| alamat_usaha_teks, patokan | text | **[PII]** (warung sering di rumah pemilik). NN / opsional |
| lat, lng | numeric(9,6) | **[PII]**. Nullable hanya setelah anonimisasi: `CHECK (dianonimkan_pada IS NOT NULL OR (lat IS NOT NULL AND lng IS NOT NULL AND alamat_usaha_teks IS NOT NULL))` |
| zona_id | uuid | FK `zona` NN. Hasil `tentukanZona` server saat kirim. Klien tidak mengirim zona |
| nib | text | opsional, `CHECK (nib IS NULL OR nib ~ '^[0-9]{13}$')` |
| npwp_enc, npwp_kunci_versi | bytea, smallint | **[PII]** opsional, AES-256-GCM aplikasi dengan **AAD = `pengajuan_mitra.id`** (pola `totp_rahasia_enc`). Kunci dari env `MITRA_KUNCI_ENKRIPSI`. Panel menampilkan 4 digit terakhir. Lihat AU-02: NPWP orang pribadi = NIK |
| sk_mitra_dokumen_id, kp_dokumen_id | uuid | FK `dokumen_legal` NN: versi yang disetujui saat kirim (bukti, selain `persetujuan_legal`) |
| catatan_admin | text | pesan "Minta perbaikan" / alasan tolak / alasan cabut yang **dikirim ke pemohon** (3–500) |
| alasan_kode | text | `CHECK IN (...)` daftar alasan tolak/cabut terstruktur (mis. `DATA_TIDAK_LENGKAP`, `FOTO_TIDAK_JELAS`, `LUAR_ZONA`, `BUKAN_USAHA`, `DUPLIKAT`, `LAINNYA`) untuk laporan tanpa teks bebas |
| diajukan_pada | timestamptz | NN |
| diputus_oleh, diputus_pada | uuid FK `admin`, timestamptz | terisi saat DIVERIFIKASI / DITOLAK / PERLU_PERBAIKAN |
| boleh_ajukan_ulang_sejak | timestamptz | terisi saat DITOLAK = `diputus_pada` + `MITRA_JEDA_AJUKAN_ULANG_JAM` (env) |
| dianonimkan_pada | timestamptz | diisi `anonimkan_akun` atau job retensi (§3.9) |
| versi | bigint | NN |

- `UK (akun_id) WHERE status IN ('AJUAN','PERLU_PERBAIKAN','DIVERIFIKASI')`: maksimal satu pengajuan hidup per akun (gagal ganda → 409 `PENGAJUAN_SUDAH_ADA`).
- Indeks `(status, diajukan_pada)` untuk antrean. Indeks `(nib) WHERE nib IS NOT NULL AND status IN (hidup)` untuk sinyal duplikat di panel (bukan UK: NIB yang sama dari dua akun ditandai, tidak ditolak otomatis).
- Transisi status hanya lewat `UPDATE … WHERE status = <asal> AND versi = <versi>` (pembayaran.md §3 butir 6).

### 3.3 `foto_pengajuan_mitra` (T-082a)

| Kolom | Tipe | Catatan |
|---|---|---|
| id | uuid | PK |
| akun_id | uuid | FK NN (pemilik unggahan; dasar IDOR) |
| pengajuan_id | uuid | FK **nullable**: NULL = unggahan sementara yang belum dilampirkan |
| urutan | smallint | `CHECK (urutan BETWEEN 1 AND 3)` (F2-12: 1–3 foto) bila `pengajuan_id` terisi |
| kunci_objek | text | NN UK, acak (≥ 128 bit) dari server, tanpa nama asli atau id akun |
| sha256 | bytea | NN, atas berkas **setelah** dibersihkan |
| mime | text | `CHECK IN ('image/jpeg','image/webp')` (hasil encode ulang) |
| ukuran_byte, lebar, tinggi | integer | NN, `CHECK (> 0)` |
| kedaluwarsa_pada | timestamptz | NN untuk unggahan sementara (`MITRA_FOTO_SEMENTARA_MENIT` env) |
| dihapus_pada | timestamptz | objek sudah dihapus dari penyimpanan |

`UK (pengajuan_id, urutan) WHERE pengajuan_id IS NOT NULL AND dihapus_pada IS NULL`. Isi berkas **tidak pernah** di DB.

### 3.4 `outlet_franchise` (T-084a)

| Kolom | Tipe | Catatan |
|---|---|---|
| id | uuid | PK |
| nama_outlet | text | NN 1–80 |
| alamat_usaha_teks | text | NN (alamat usaha outlet, bukan alamat pribadi; tetap tidak dikirim ke log) |
| lat, lng | numeric(9,6) | NN |
| zona_id | uuid | FK NN, hasil `tentukanZona` server |
| nomor_rujukan_perjanjian | text | NN 1–64, `^[A-Za-z0-9/._-]+$`. Hanya rujukan; berkas perjanjian **tidak** disimpan di aplikasi |
| status | text | `CHECK IN ('DRAF','AKTIF','DICABUT')`. DRAF = belum tertaut akun |
| akun_id | uuid | FK nullable. `UK (akun_id) WHERE status = 'AKTIF'` (1 akun per outlet dan 1 outlet aktif per akun, F2-19) |
| dibuat_oleh, ditautkan_oleh, dicabut_oleh | uuid FK `admin` | `dicabut_oleh` wajib bila DICABUT, kecuali `alasan_cabut = 'AKUN_DIHAPUS'` (pola CHECK §3.1) |
| dicabut_pada, alasan_cabut | timestamptz, text | wajib bila DICABUT |
| versi | bigint | NN |

### 3.5 `dry_run_pagar_franchise` (T-084b, append-only)

| Kolom | Tipe | Catatan |
|---|---|---|
| id | uuid | PK |
| dijalankan_oleh | uuid FK `admin` | NN |
| dijalankan_pada | timestamptz | NN |
| sidik_harga | bytea | NN. HMAC atas (`max(riwayat_harga_level.id)`, jumlah baris `harga_level` FRANCHISE, versi konfigurasi harga, versi `modal_timpaan` aktif). Bukan atas modal Gudang yang bergerak tiap putaran sinkron; modal ditangani dengan menghitung ulang saat aktivasi (§7.3) |
| ringkasan | jsonb | **hitungan saja, tanpa nominal**: `selFranchiseTerisi`, `selFranchiseTidakValid` per kode, `satuanHilangHargaGrup`, `satuanBerhentiTayang`, `satuanFallbackMitra`, `satuanFallbackSatuan` |
| rincian | jsonb | daftar `satuanJualId` + kode masalah (tanpa harga/modal), dipotong ke batas teknis; daftar lengkap diunduh lewat panel ber-TOTP |
| lolos | boolean | NN = (`satuanHilangHargaGrup = 0 ∧ satuanBerhentiTayang = 0`) (AU-10) |

Trigger append-only `tolak_ubah_append_only` (pola 0018).

### 3.6 Perluasan tabel lama

| Tabel | Perubahan | PR |
|---|---|---|
| `pesanan_individu` | `ADD COLUMN jalur text NOT NULL DEFAULT 'KONSUMEN'` + `CHECK IN ('KONSUMEN','MITRA','FRANCHISE')`. `ADD COLUMN min_order_snapshot_rp bigint` (`CHECK (jalur = 'KONSUMEN') = (min_order_snapshot_rp IS NULL)`). Trigger `pesanan_individu_jalur_tetap`: jalur tidak bisa diubah setelah INSERT | T-083b |
| `pesanan_individu` | Constraint trigger `pesanan_usaha_sah` (INITIALLY DEFERRED, AFTER INSERT, berjalan untuk **setiap** INSERT `pesanan_individu`): (c) **tanpa syarat jalur:** tolak bila `invoice.metode_bayar = 'TEMPO' AND jalur = 'KONSUMEN'` (lihat catatan c). Lalu bila `jalur <> 'KONSUMEN'`, maka (a) `invoice.metode_bayar <> 'COD'` (F2-18; `XENDIT`, atau `TEMPO` setelah T-088 aktif), (b) ada `akun_usaha` milik `akun_id` dengan `status = 'AKTIF'` dan jenis yang cocok (`MITRA`↔`MITRA_GROSIR`, `FRANCHISE`↔`FRANCHISE`), catatan (c): butir (c) di atas sengaja diperiksa di luar penjaga `jalur <> 'KONSUMEN'` (T-086 tempo hanya untuk B2B; trigger BEFORE INSERT invoice milik T-086 tidak bisa melihat `jalur`, karena `pesanan_individu` di-INSERT setelah invoice, jadi pemeriksaan ini wajib di constraint trigger tertunda ini. Selama `TEMPO` belum ada di CHECK `invoice_metode_bayar`, butir ini pasif), (d) setiap `baris_invoice` BARANG punya `level_harga` ≤ level jalur menurut urutan SATUAN ≥ MITRA_GROSIR ≥ FRANCHISE (mis. jalur MITRA tidak boleh berisi baris FRANCHISE) | T-083b |
| `baris_invoice` | `UK (invoice_id) WHERE jenis = 'BIAYA_ADMIN' AND peserta_id IS NULL AND NOT dibatalkan` (biaya admin B2B satu kali per tagihan; UK lama berbasis `peserta_id` tidak berlaku untuk invoice individu) | T-083b |
| `dokumen_legal.jenis` | CHECK diperluas + `'SK_MITRA'`; `JENIS_LEGAL` di `packages/shared/src/legal.ts` + slug `syarat-mitra`; `docs/legal/versi.json` + berkas `docs/legal/syarat-mitra.md` (isi dari konsultan, sampai itu `draf: true`) | T-082a |
| `antrean_tinjauan.jenis` | + `'PENGAJUAN_MITRA'`, `'PAGAR_FRANCHISE'` (`JENIS_TINJAUAN` di `skema/log.ts`) | T-082a / T-084b |
| `izin`, `peran_izin` | + `mitra.lihat` (owner, admin, operasional_senior, cs), `mitra.verifikasi` (owner, admin), `franchise.kelola` (owner). Konstanta di `IZIN` `akses.ts` | T-082a / T-084a |
| `outbox.jenis` | + `'HAPUS_BERKAS'` (hapus objek foto setelah anonimisasi/retensi, idempoten per `kunci_objek`) | T-082a |
| `konfigurasi` | Kunci baru **tanpa baris seed** (tidak ada baris = kosong): `mitra.pengajuan_aktif` (boolean), `mitra.min_order_rp` (Rupiah), `franchise.aktif` (boolean), `franchise.min_order_rp` (Rupiah), `biaya_admin.pesanan_b2b` (Rupiah). Nilai tidak sah (bukan integer, ≤ 0, bukan boolean) = kosong + `log_audit KONFIGURASI_TIDAK_SAH` | T-082a / T-083a / T-084b |
| `anonimkan_akun(uuid)` | `CREATE OR REPLACE`, dibangun di atas versi 0038 (T-075a). Urutan kunci: advisory `anonimkan_akun` → lingkaran (T-075a) → **advisory `akun-usaha:{akun}`** → `akun_usaha` FOR UPDATE → `pengajuan_mitra`/`outlet_franchise` FOR UPDATE → `akun` UPDATE. Isi: pengajuan hidup → `DITARIK`; PII pengajuan di-NULL-kan (`alamat_usaha_teks`, `patokan`, `lat`, `lng`, `npwp_enc`) dan `nama_usaha` → `'[dihapus]'`, `dianonimkan_pada = now()`; foto → `dihapus_pada` + outbox `HAPUS_BERKAS`; `akun_usaha` AKTIF → `DICABUT` dengan `alasan_cabut = 'AKUN_DIHAPUS'`, `dicabut_oleh = NULL`; outlet AKTIF milik akun → `DICABUT` (alasan sama, `dicabut_oleh = NULL`); **`akun.jenis_pelanggan = 'PERORANGAN'`** di UPDATE akun yang sama dengan `status = 'DIHAPUS'` (tanpa ini `akun_usaha_selaras` menggagalkan commit hapus akun Mitra/Franchise). Tetap `REVOKE EXECUTE … FROM nekat_app` (`FUNGSI_KHUSUS_PEMILIK`) **Koordinasi T-086/T-088a:** fungsi ini juga di-`CREATE OR REPLACE` oleh T-088a (tempo). PR yang merge **belakangan** wajib membangun di atas versi PR yang merge lebih dulu (dan di atas 0038), bukan di atas versi lama; tes AU-I-08 dan tes anonimisasi tempo keduanya wajib lulus di PR kedua | T-082a1 (+T-084a untuk outlet) |

### 3.7 Hak DB & view

- Role `nekat_app` mendapat DML biasa atas tabel baru (bawaan `ALTER DEFAULT PRIVILEGES`). `dry_run_pagar_franchise` append-only lewat trigger.
- View laporan (`laporan_ro`, H4) hanya memuat hitungan per status pengajuan dan per jalur pesanan, **tanpa** kolom [PII].

### 3.8 Urutan kunci (tambahan ke `pembayaran.md` §3 butir 5, ditulis T-083b)

**Kunci per akun untuk status usaha (B4).** Setiap jalur yang **membuat, mencabut, atau menautkan** status usaha mengambil `pg_advisory_xact_lock(hashtext('akun-usaha:' || akun_id))` sebagai **kunci pertama** di transaksinya:

| Jalur | Urutan |
|---|---|
| P1/P2/P3 pengajuan (pemohon) | advisory `akun-usaha:{akun}` → `akun_usaha` FOR SHARE (bila ada) → `pengajuan_mitra` (UPDATE bersyarat/INSERT) → foto → `antrean_tinjauan` |
| A1 setujui | advisory `akun-usaha:{akun}` → `pengajuan_mitra` FOR UPDATE → upsert bersyarat `akun_usaha` (§3.1) → `UPDATE akun SET jenis_pelanggan = 'MITRA_GROSIR' WHERE id = … AND status = 'AKTIF'` (`rowCount = 0` → 409 `AKUN_TIDAK_AKTIF`) |
| A4 cabut / F-3 cabut outlet | advisory `akun-usaha:{akun}` → `akun_usaha` FOR UPDATE → `pengajuan_mitra`/`outlet_franchise` FOR UPDATE → `akun` UPDATE |
| F-2 tautkan | advisory `akun-usaha:{akun}` → cek pengajuan hidup (`pengajuan_mitra` FOR SHARE) → `outlet_franchise` FOR UPDATE → upsert bersyarat `akun_usaha` → `akun` UPDATE bersyarat AKTIF |
| A2/A3/A5 (tanpa ubah status usaha) | advisory `akun-usaha:{akun}` → `pengajuan_mitra`/`akun_usaha` FOR UPDATE (cukup untuk konsistensi dengan P3) |
| `anonimkan_akun` | advisory global `anonimkan_akun` → lingkaran → advisory `akun-usaha:{akun}` → `akun_usaha` → pengajuan/outlet → `akun` |

Jalur pesanan usaha (terbit dan pratinjau tulis): kunci advisory `pesanan-individu:{akun}:{kunci}` → **`akun_usaha` FOR SHARE (baru)** → `konfigurasi` baris `mitra.min_order_rp`/`franchise.*`/`biaya_admin.pesanan_b2b` FOR SHARE → **`alamat` FOR SHARE (antar rumah, sudah ada di kode `pesanan-individu.ts` baris 476–485 tetapi belum tertulis di komentar urutan kunci baris 4–15; T-083b memperbaiki komentar itu)** → `slot_kirim` FOR SHARE → (sisa urutan T-051/T-060/T-078a tanpa perubahan). Jalur pesanan **tidak** mengambil advisory `akun-usaha:{akun}`, sehingga pesanan tidak saling menunggu.

Bebas siklus: jalur tulis status selalu mulai dari advisory `akun-usaha` lalu `akun_usaha`. Checkout memegang `akun_usaha` SHARE sebelum kunci lain dan tidak pernah meminta advisory `akun-usaha`. Cabut menunggu checkout di `akun_usaha` FOR UPDATE, tidak sebaliknya. `anonimkan_akun` mengambil lingkaran sebelum advisory `akun-usaha`, dan tidak ada jalur status usaha yang mengunci lingkaran. Cabut **tidak** menyentuh invoice di transaksinya; pembatalan tagihan dilakukan job (§6.2) dengan urutan kunci job TTL yang sudah ada.

Bukti: AU-I-31 (cabut ∥ terbit, 50 iterasi berbenih), AU-I-42 (setujui ∥ tautkan), AU-I-43 (setujui ∥ hapus akun).

### 3.9 Retensi (F2-35, menunggu hukum: AU-16)

| Data | Aturan |
|---|---|
| Foto unggahan sementara yang tidak dilampirkan | dihapus job `sapu-foto-mitra` setelah `kedaluwarsa_pada` |
| Foto + PII pengajuan `DITOLAK` / `DITARIK` | dihapus/dianonimkan setelah `MITRA_RETENSI_DITOLAK_HARI` (env, ditetapkan bersama hukum). Env kosong di runtime = tidak dihapus otomatis dan panel menampilkan peringatan "masa simpan belum ditetapkan". **Kosong adalah penghalang rilis production**: skrip cek konfigurasi RT-09 memasukkan kunci ini ke daftar wajib (bukan daftar "boleh kosong"), sehingga `mitra.pengajuan_aktif` tidak boleh dinyalakan di production sebelum diisi |
| Pengajuan `DIVERIFIKASI` / `DICABUT` | selama akun aktif; setelah hapus akun → `anonimkan_akun` |
| `log_admin` keputusan | tanpa PII (redaksi), mengikuti retensi log |

---

## 4. Pengajuan Mitra (C-1, C-2)

### 4.1 Mesin status `pengajuan_mitra.status`

```
           kirim (P1)
 (tidak ada) ───────────► AJUAN ──setujui (A1)──► DIVERIFIKASI ──cabut (A4)──► DICABUT
                           │  ▲                                                  │
           minta perbaikan │  │ kirim perbaikan (P2)                             │ izinkan ajukan ulang (A5)
                     (A3)  ▼  │                                                  ▼
                     PERLU_PERBAIKAN                                    (pengajuan baru boleh, P1)
                           │
      AJUAN/PERLU_PERBAIKAN ──tolak (A2)──► DITOLAK ──(lewat boleh_ajukan_ulang_sejak)──► pengajuan baru (P1)
      AJUAN/PERLU_PERBAIKAN ──tarik (P3) / hapus akun──► DITARIK
```

| Status | Pemohon melihat | Operator melihat | DB | Log |
|---|---|---|---|---|
| AJUAN | "Pengajuan sedang ditinjau." Tombol "Tarik pengajuan" | Baris di antrean `PENGAJUAN_MITRA` (TERBUKA), umur antrean | `pengajuan_mitra.status='AJUAN'`, `antrean_tinjauan` TERBUKA, `akun.jenis_pelanggan='PERORANGAN'` | `log_audit MITRA_DIAJUKAN` (ref id, tanpa PII) |
| PERLU_PERBAIKAN | Pesan admin + formulir terisi untuk diperbaiki | Antrean status "Menunggu pemohon" (antrean tetap TERBUKA, sub-status) | status + `catatan_admin` | `log_admin mitra.verifikasi MINTA_PERBAIKAN` |
| DIVERIFIKASI | "Akun Mitra Grosir aktif." Bila `mitra.min_order_rp` kosong: "Pesanan Mitra segera tersedia" (tanpa menyebut angka) | Mitra aktif; antrean SELESAI | `akun_usaha` AKTIF, `akun.jenis_pelanggan='MITRA_GROSIR'` | `log_admin … SETUJUI`, `log_audit MITRA_DIVERIFIKASI` |
| DITOLAK | Alasan + "Bisa mengajukan lagi mulai {tanggal}" | Riwayat | `boleh_ajukan_ulang_sejak` | `log_admin … TOLAK` |
| DICABUT | Alasan; "Hubungi CS" bila `izinkan_ajukan_ulang = false` | Riwayat + tombol "Izinkan ajukan ulang" | `akun_usaha` DICABUT, `jenis_pelanggan='PERORANGAN'` | `log_admin … CABUT` |
| DITARIK | "Pengajuan ditarik." Bisa mengajukan lagi kapan saja (tetap kena batas laju) | Riwayat; antrean DIABAIKAN | — | `log_audit MITRA_DITARIK` |

### 4.2 Data yang diminta (F2-12, tanpa KTP/NIK)

| Field | Wajib | Validasi server | Kenapa |
|---|---|---|---|
| Nama usaha | ya | 1–80, NFKC, tanpa karakter kontrol | identifikasi di panel |
| Jenis usaha | ya | kode `JENIS_USAHA` | segmentasi (AU-08) |
| Alamat usaha + patokan | ya / opsional | 3–300 / 0–120 | verifikasi lokasi, pengiriman |
| Titik lokasi | ya | lat/lng sah, **`tentukanZona` server** → di luar zona = 422 `LUAR_ZONA` | F2-12 "dalam zona" |
| Foto tempat usaha | 1–3 | §4.3 | bukti usaha |
| NIB | opsional | 13 digit | bukti legal usaha |
| NPWP | opsional (lihat AU-02) | 15/16 digit, disimpan terenkripsi | F2-12; risiko NIK |
| Persetujuan S&K Mitra + Kebijakan Privasi | ya | versi **berlaku** (`cekVersiDisetujui`, T-017) | UU PDP dasar persetujuan |

Klien tidak mengirim `akun_id`, `zona_id`, status, atau id dokumen legal. Semua diisi server dari sesi dan versi berlaku.

### 4.3 Unggah foto (T-082a)

1. `POST /api/mitra/foto` (multipart, satu berkas). Batas byte dan piksel dari env (`MITRA_FOTO_MAKS_BYTE`, `MITRA_FOTO_MAKS_PIKSEL`). Batas laju per akun per hari dari env.
2. Server **mengendus tipe dari isi** (magic bytes), bukan dari `Content-Type`/nama berkas. Bawaan: hanya JPEG, PNG, dan WebP yang diterima. Selain itu, termasuk **HEIC/HEIF**, → 415 `FORMAT_FOTO` dengan pesan "Pilih foto JPG/PNG". Alasan: build prebuilt sharp/libvips tidak menyertakan dekoder HEVC (paten), jadi HEIC tidak bisa didekode tanpa build khusus. Web memakai `accept="image/jpeg,image/png,image/webp"` agar iOS mengonversi foto kamera ke JPEG sebelum unggah. ADR kecil A8 memutuskan pustaka dekode dan apakah HEIC didukung (§17).
3. Server **mendekode lalu meng-encode ulang** ke JPEG/WebP (membuang EXIF termasuk **GPS**, profil, dan payload tersisip). Dimensi dibatasi. Dekoder berjalan dengan batas memori/waktu (pertahanan dari decompression bomb).
4. Objek ditulis ke `PenyimpananBerkas.simpan(kunciObjek, isi, mime)` dengan kunci acak. Baris `foto_pengajuan_mitra` berstatus sementara (`pengajuan_id NULL`, `kedaluwarsa_pada`).
5. Respons `{ fotoId, lebar, tinggi }`. Tidak ada URL publik.

Cabang gagal: penyimpanan tidak bisa dihubungi → 503 `PENYIMPANAN_TIDAK_TERSEDIA`, tanpa baris DB. Objek tertulis tetapi INSERT gagal → objek yatim, disapu job `sapu-foto-mitra` (daftar objek berawalan `mitra/` tanpa baris DB lebih tua dari jendela env). Timeout tulis objek: batas waktu env, dianggap gagal (tanpa retry di permintaan; pemohon mengulang).

### 4.4 Kirim pengajuan (P1) dan perbaikan (P2)

`POST /api/mitra/pengajuan` `{ namaUsaha, jenisUsaha, jenisUsahaLain?, alamatUsaha, patokan?, lat, lng, nib?, npwp?, fotoIds[1..3], setujuSkMitraVersi, setujuKpVersi, kunciIdempotensi }`

Urutan pemeriksaan (gagal pertama yang menang):

| # | Pemeriksaan | Gagal |
|---|---|---|
| 1 | Sesi pembeli sah, CSRF, Origin/Sec-Fetch-Site (asal-mutasi) | 401 / 403 `CSRF_TIDAK_VALID` / `ORIGIN_DITOLAK` |
| 2 | Akun `AKTIF` (bukan DIBEKUKAN/DIHAPUS) | 403 `AKUN_DIBEKUKAN` |
| 3 | `mitra.pengajuan_aktif = true` | 403 `FITUR_NONAKTIF` |
| 4 | Dokumen SK_MITRA dan KEBIJAKAN_PRIVASI berlaku ada dan bukan draf | 503 `LEGAL_BELUM_SIAP` |
| 5 | Akun belum `akun_usaha` AKTIF | 409 `SUDAH_AKUN_USAHA` |
| 6 | Tidak ada pengajuan hidup | 409 `PENGAJUAN_SUDAH_ADA` |
| 7 | Pengajuan DITOLAK terakhir: `sekarang ≥ boleh_ajukan_ulang_sejak` | 429 `BELUM_BOLEH_AJUKAN_ULANG` + `bolehSejak` |
| 8 | Pengajuan DICABUT terakhir: `izinkan_ajukan_ulang = true` | 403 `AJUKAN_ULANG_DIKUNCI` |
| 9 | Skema field (§4.2) | 400 + `galat[]` per field |
| 10 | Versi legal yang dikirim = versi berlaku | 409 `LEGAL_BERUBAH` (muat ulang teks) |
| 11 | `tentukanZona(lat,lng)` (`packages/domain/src/zona.ts`) | 422 `LUAR_ZONA` |
| 12 | Setiap `fotoId`: milik akun sesi, sementara, belum kedaluwarsa, belum dipakai | **404 `FOTO_TIDAK_DITEMUKAN`** (sama untuk "milik orang lain" agar tidak bisa dienumerasi) |

Satu transaksi: kunci advisory `akun-usaha:{akun}` (§3.8) → `akun_usaha` FOR SHARE (bila ada) → INSERT `persetujuan_legal` (idempoten, `UK (akun_id, dokumen_legal_id)`) → INSERT `pengajuan_mitra` (UK parsial menolak ganda) → UPDATE foto (lampirkan + urutan) → INSERT `antrean_tinjauan` (`PENGAJUAN_MITRA`, entitas = pengajuan) → `log_audit`. Ulang dengan `kunciIdempotensi` sama → 200 dengan pengajuan yang sama.

`PUT /api/mitra/pengajuan` (P2): hanya dari `PERLU_PERBAIKAN`, membawa `versiSebelum`. Pemeriksaan sama seperti P1 #1–4, 9–12. Foto boleh diganti (foto lama → dihapus + outbox). Status kembali `AJUAN`. Versi beda → 409 `KONFLIK`.

`POST /api/mitra/pengajuan/tarik` (P3): dari `AJUAN`/`PERLU_PERBAIKAN` → `DITARIK`. Antrean → DIABAIKAN. Foto & PII mengikuti retensi §3.9.

### 4.5 Persetujuan & teks hukum (UU PDP, UU 27/2022)

Agen **tidak menulis teks hukum**. Yang dibangun: mekanisme berversi T-017 dengan jenis baru `SK_MITRA`, ditambah pemberitahuan singkat di formulir yang isinya juga dari konsultan (`TEKS_PEMBERITAHUAN_MITRA` di `packages/shared`, dijaga tes agar identik dengan bagian berkas legal).

Daftar periksa untuk konsultan (yang wajib tercakup, bukan teks):

1. Identitas pengendali data dan kontak pelindungan data.
2. Tujuan: verifikasi bahwa pemohon menjalankan usaha di zona layanan, dan pemberian harga Mitra. **Tidak** untuk penilaian kredit (tempo = dokumen terpisah, area E).
3. Data yang dikumpulkan (tabel §4.2). Titik lokasi dan alamat usaha bisa berupa rumah pribadi. Foto tempat usaha **sebaiknya tanpa orang**, dan aplikasi menghapus metadata lokasi foto.
4. Dasar pemrosesan: persetujuan dan pelaksanaan perjanjian (S&K Mitra).
5. Siapa yang mengakses: admin NEKAT berizin, lewat tautan berumur pendek yang tercatat. Tidak dibagikan ke pihak ketiga selain penyedia penyimpanan di Indonesia (H12).
6. Masa simpan per status (§3.9, angka dari hukum).
7. Hak subjek: akses (lihat pengajuan sendiri), perbaikan (P2 atau pengajuan baru), penarikan persetujuan (P3: tarik → status Mitra tidak bisa diberikan; bila sudah DIVERIFIKASI, penarikan = minta cabut lewat CS), penghapusan (hapus akun K-35).
8. Konsekuensi pencabutan status Mitra terhadap tagihan yang belum dibayar (AU-04) dan yang sudah lunas (tetap diproses, C-2).
9. Kebijakan Privasi versi Fase 2 menyebut kategori data Mitra. Bila versi baru `wajib_setuju_ulang`, gerbang F-23 berlaku sebelum aksi pembeli berikutnya, termasuk jalur pesanan usaha.

### 4.6 Verifikasi admin (A1–A5)

Semua aksi: `POST /api/admin/mitra/pengajuan/:id/{setujui|tolak|minta-perbaikan|cabut|izinkan-ajukan-ulang}` dengan body `{ versiSebelum, alasan (3–500), alasanKode?, kodeTotp }`. Izin `mitra.verifikasi` + **TOTP ulang sekali pakai** (`verifikasiTotpTindakan`). Pra-cek (ada, versi cocok, status asal sah) dilakukan **sebelum** TOTP dipakai (pola T-037).

| Aksi | Asal sah | Efek (satu transaksi) | Cabang gagal |
|---|---|---|---|
| A1 Setujui | AJUAN | Cek ulang `tentukanZona` titik (zona bisa nonaktif sejak diajukan) → advisory `akun-usaha:{akun}` (pertama, §3.8) → upsert bersyarat `akun_usaha` (`rowCount = 0` → 409 `SUDAH_AKUN_USAHA`) → `UPDATE akun SET jenis_pelanggan = 'MITRA_GROSIR' WHERE status = 'AKTIF'` (`rowCount = 0` → 409 `AKUN_TIDAK_AKTIF`) → pengajuan DIVERIFIKASI → antrean SELESAI → `log_admin` + `log_audit` → outbox WA `mitra_disetujui` (hanya log sampai template disetujui Meta; in-app wajib) | Akun DIBEKUKAN/DIHAPUS → 409 `AKUN_TIDAK_AKTIF`; luar zona → 422 `LUAR_ZONA` (admin menolak dengan alasan `LUAR_ZONA`); akun sudah FRANCHISE → 409 `SUDAH_AKUN_USAHA`; **admin = pemohon** (HMAC nomor HP admin = `akun.hp_hmac`) → 403 `VERIFIKASI_DIRI_SENDIRI` (AU-14) |
| A2 Tolak | AJUAN, PERLU_PERBAIKAN | DITOLAK + `boleh_ajukan_ulang_sejak`; antrean SELESAI; notifikasi in-app | Env jeda kosong → 503 `KONFIGURASI_BELUM_SIAP` (tolak tidak boleh berjalan tanpa jeda sah) |
| A3 Minta perbaikan | AJUAN | PERLU_PERBAIKAN + `catatan_admin` | — |
| A4 Cabut | DIVERIFIKASI | `akun_usaha` DICABUT → `jenis_pelanggan='PERORANGAN'` → pengajuan DICABUT → log. **Sejak T-083b**: + enqueue job `b2b-batal-tagihan:{akun}` (§6.2). Sebelum T-083b tidak ada enqueue, karena pesanan B2B belum bisa ada (kolom `jalur` belum ada) (B6) | Pratinjau wajib: panel memanggil `GET …/dampak-cabut` (jumlah tagihan B2B DITERBITKAN belum lunas, jumlah LUNAS yang tetap diproses; **mengembalikan 0/0 sampai T-083b**) dan admin mengonfirmasi `tandaKonfirmasi` (pola T-037) |
| A5 Izinkan ajukan ulang | DICABUT | `akun_usaha.izinkan_ajukan_ulang = true` | — |

Dua admin memutus bersamaan → satu 200, satu 409 `KONFLIK` (UPDATE bersyarat `versi`). Dibuktikan AU-I-12.

**Empat mata: tidak** di Fase 2 (AU-01). Kompensasi: TOTP ulang, alasan wajib, `log_admin`, sinyal duplikat NIB, dan laporan "Mitra disetujui per admin per minggu" (view hitungan) untuk audit owner.

### 4.7 Melihat foto dan alamat lengkap di panel

`POST /api/admin/mitra/pengajuan/:id/foto/:fotoId/tautan` (POST agar ber-CSRF dan tercatat). Izin **`mitra.verifikasi` dan `pii.lihat`** (O3). `cs` memegang `pii.lihat` (AG-06) tetapi tidak `mitra.verifikasi`, jadi `cs` **tidak** bisa membuka foto atau alamat/titik lengkap pengajuan; `cs` hanya melihat data tersamar. Aturan yang sama berlaku untuk tombol "Lihat alamat" di detail pengajuan. Respons: URL bertanda tangan dengan umur `MITRA_URL_FOTO_DETIK` (env), `Content-Disposition: inline`, `Cache-Control: no-store`. Setiap tautan menulis `log_admin` (`entitas_jenis = foto_pengajuan_mitra`, tanpa URL). `fotoId` bukan milik pengajuan `:id` → 404.

**Adapter penyimpanan.** `PENYIMPANAN_JENIS` = `lokal` | `s3` (env, tanpa bawaan). Adapter disk lokal melayani berkas lewat rute API bertanda tangan HMAC dengan umur yang sama, **hanya untuk dev/Codespaces**. Pagar start-up (O8, pola pagar kunci Xendit FP-02): `NODE_ENV=production` dengan `PENYIMPANAN_JENIS=lokal`, atau env adapter yang tidak lengkap, membuat proses API/worker **menolak start** dengan pesan yang hanya menyebut nama variabel. Rute pelayan berkas lokal tidak didaftarkan sama sekali di production (tercakup tes inventaris rute `RUTE_OPSIONAL`).

---

## 5. Jalur pesanan Mitra (C-3) — T-083

### 5.1 Ketersediaan jalur (fungsi domain `statusJalurUsaha`)

```
jalurMitra tersedia ⇔ akun_usaha.status = AKTIF ∧ jenis = MITRA_GROSIR
                     ∧ akun.status = AKTIF ∧ legal F-23 lolos
                     ∧ mitra.min_order_rp terisi & sah
                     ∧ biaya_admin.pesanan_b2b sah atau kosong-terkonfirmasi (RT-09)
```

| Kondisi gagal | Kode | Yang dilihat Mitra |
|---|---|---|
| Bukan akun Mitra aktif | 403 `BUKAN_AKUN_USAHA` | Menu "Pesanan Mitra" tidak tampil |
| `mitra.min_order_rp` kosong/tidak sah | 422 `MINIMUM_ORDER_BELUM_DIATUR` | "Pesanan Mitra belum tersedia." Tanpa angka |
| `biaya_admin.pesanan_b2b` tidak sah (bukan kosong) | 503 `KONFIGURASI_BELUM_SIAP` | "Belum bisa dipakai. Coba lagi nanti." |

### 5.2 Harga per baris (`hargaBarisUsaha`, `packages/domain/src/harga/baris.ts`)

```
masukan: t: TabelHarga, levelJalur ∈ {MITRA_GROSIR, FRANCHISE}, q, k (levelAktif)
prasyarat sama dengan jenisHargaBaris: tayang, SATUAN valid, modal ada, q integer ≥ 1, harga SATUAN > modal

gerbangKonsumen(t, q) = t.bolehGrup ∨ (t.moqGrosir ≠ null ∧ q ≥ t.moqGrosir)     // BAWAAN AU-03 + AU-23

kandidat(levelJalur):
  FRANCHISE    → [FRANCHISE, MITRA_GROSIR, SATUAN]
  MITRA_GROSIR → [MITRA_GROSIR, SATUAN]

pagarUlang(t):                                   // N1: jaring pengaman cache basi (CWE-602), BUKAN pagar kedua
  untuk setiap pasangan (atas, bawah) dari SATUAN ≥ MITRA_GROSIR ≥ FRANCHISE
    dengan kedua level aktif menurut k.levelAktif
    ∧ atas.hargaTerhitung ≠ null ∧ bawah.hargaTerhitung ≠ null
    ∧ atas.hargaTerhitung < bawah.hargaTerhitung                          // pelanggaran aktif-aktif
    ∧ (atas.valid ∨ bawah.valid)                                          // sel yang MENGAKU valid ikut melanggar
    → ok:false PAGAR_LEVEL_DILANGGAR
  pasangan yang kedua selnya sudah valid=false = penahanan K-42 normal oleh engine → bukan galat;
  sel itu dilewati di loop kandidat dan baris jatuh ke level berikutnya (akhirnya Hs)

untuk L di kandidat:
  sel = t.sel[L]
  pakai bila sel.valid ∧ sel.aktif ∧ sel.harga ≠ null
            ∧ (L = SATUAN ∨ gerbangKonsumen(t, q))
            ∧ sel.harga > modal                                   // PG-1 ulang
            ∧ (L ≠ FRANCHISE ∨ ¬(sel MITRA_GROSIR terisi ∧ ¬valid))  // lihat catatan di bawah
  bila tidak dipakai dan L ≠ SATUAN → info:
     FRANCHISE    → FRANCHISE_TIDAK_TERSEDIA (F2-20) | FRANCHISE_DITAHAN_MITRA_TIDAK_VALID
     MITRA_GROSIR → GROSIR_TIDAK_TERSEDIA (K-27) | GRUP_TIDAK_DIAKTIFKAN (P-21) | DI_BAWAH_MOQ_MITRA

hasil: { level: L terpakai, jenis: 'GROSIR_USAHA' | 'SATUAN', harga, info[] }
```

- **Bawaan gerbang konsumen (B2).** Harga level B2B (MITRA_GROSIR atau FRANCHISE) hanya dipakai bila gerbang grosir konsumen terbuka untuk baris itu: tier grup satuan itu aktif (`bolehGrup`, P-21) **atau** `moq_grosir` terisi dan `q ≥ moq_grosir` (P-05). Bila tidak, baris memakai harga satuan (gagal tertutup ke harga yang lebih tinggi) dan diberi info. Untuk jalur MITRA ini menjamin baris tidak lebih murah dari yang bisa didapat konsumen; untuk FRANCHISE hanya gerbangnya yang sama. Ini **bukan** keputusan final: AU-03 (MOQ per baris di jalur Mitra) dan AU-23 (apakah `bolehGrup = false` menutup harga B2B) diputuskan Randy. Bila Randy memutuskan lain, yang berubah hanya fungsi `gerbangKonsumen`.
- **Pagar ulang (N1).** `pagarUlang` hanya menolak bila sebuah sel yang ditandai `valid = true` ikut dalam pelanggaran pagar antara dua level **aktif**. Itu hanya mungkin bila `TabelHarga` berasal dari cache/objek basi atau dimanipulasi (CWE-602), karena engine (`terapkanPagarLevel`) selalu menandai kedua sel pelanggaran aktif-aktif sebagai tidak valid. Akibatnya: pesanan ditolak 422 `DI_BAWAH_MODAL` + `antrean_tinjauan` (pola cut-off DITAHAN). Pasangan yang **sudah** `valid = false` di kedua sisi adalah penahanan K-42 biasa: tidak ada galat, sel dilewati, dan baris memakai level berikutnya yang valid (untuk Hg > Hs, SATUAN ikut tidak valid → satuan tidak tayang → `PRODUK_TIDAK_TAYANG`; untuk Hf > Hg, baris jatuh ke Hs). Pelanggaran yang melibatkan level nonaktif tidak pernah menolak (sama dengan engine). Harga ≤ modal pada sel yang mengaku valid → `ok: false` `HARGA_DI_BAWAH_MODAL`.
- **Franchise valid tetapi Mitra tidak valid** (O1):
  - Sel Mitra **kosong** → Franchise boleh dipakai (pagar hanya terhadap SATUAN, yang diperiksa `pagarUlang`).
  - Sel Mitra **terisi tetapi tidak valid** karena pagar dengan Franchise (Hf > Hg, level aktif) → engine (K-42) sudah membuat kedua sel tidak valid, jadi baris jatuh ke SATUAN.
  - Sel Mitra **terisi tetapi tidak valid** karena hal lain (pecahan K-28, PPN, pagar kemasan P-14, ≤ modal) → Franchise **tidak** dipakai walau valid, baris jatuh ke SATUAN dengan info `FRANCHISE_DITAHAN_MITRA_TIDAK_VALID`. Alasannya: harga Mitra yang bermasalah untuk satuan itu membuat Franchise (yang lebih murah atau sama) ikut patut dicurigai. Gagal tertutup.
  - Sel Mitra tidak valid karena Hg > Hs → SATUAN juga tidak valid → satuan tidak tayang → `PRODUK_TIDAK_TAYANG`.
- `jenis` baris = `GROSIR_USAHA` bila level ≠ SATUAN. Ini nilai **baru di domain saja** (tipe `JenisHargaBaris`). Di DB yang disimpan `baris_invoice.level_harga` (sudah ada, CHECK sudah memuat ketiga level). Fallback **tidak perlu kolom baru**: fallback = `baris.level_harga ≠ level jalur`.
- `levelAktif` FRANCHISE dibaca dari `franchise.aktif` (§7.4). Jalur MITRA tidak pernah memakai sel FRANCHISE.
- Tidak ada parameter override harga, tidak ada harga dari klien. Kartu/detail memanggil `tampilanHarga` yang tidak berubah.

### 5.3 Minimum order (F2-16, pola K-23)

```
dasarMinimum = Σ (harga baris terpakai × q)      // termasuk PPN, sebelum diskon, tanpa biaya admin & ongkir
terpenuhi    = dasarMinimum ≥ mitra.min_order_rp
```

- Baris fallback dihitung dengan **harga yang benar-benar ditagih** (harga satuan bila fallback ke SATUAN). Tidak ada harga bayangan (C-3).
- Diperiksa di pratinjau (untuk tampilan "kurang Rp X") **dan** di dalam transaksi terbit setelah snapshot ulang (harga dan konfigurasi bisa berubah). Nilai minimum yang dipakai disimpan di `pesanan_individu.min_order_snapshot_rp`.
- Tidak terpenuhi → 422 `MINIMUM_ORDER_BELUM_TERPENUHI` `{ kurangRp }`. Tidak ada "otomatis turun ke jalur konsumen". Pengguna memilih sendiri "Beli sendiri" (harga konsumen) bila mau.

### 5.4 Biaya admin B2B (F2-32)

- `biaya_admin.pesanan_b2b` kosong **dan** tercantum di daftar RT-09 "boleh kosong bila dikonfirmasi" → tidak ditagih. Kosong tetapi belum dikonfirmasi → skrip cek konfigurasi rilis (RT-09) gagal. Runtime tetap jalan tanpa biaya, karena kosong = tidak ditagih (F2-32).
- Terisi → satu baris `baris_invoice` `BIAYA_ADMIN` per tagihan (UK baru §3.6). Tidak dipakai untuk meloloskan pagar modal (engine §6.2).
- Biaya admin ikut kembali ke saldo bila tagihan dibatalkan setelah lunas karena slot batal (F-21). Stok habis per baris (K-29/K-49) **tidak** mengembalikan biaya admin kecuali semua baris barang batal (mengikuti perilaku individu yang sudah ada, pembayaran.md §8).

### 5.5 Pembayaran: di muka saja (F2-18, K-36)

- `metode` hanya `XENDIT` (QRIS/VA). E-wallet tidak ditawarkan di jalur B2B (AU-13). Saldo boleh dipakai (`pakaiSaldo`, pembayaran.md §9). Saldo menutup penuh → I2 langsung LUNAS.
- `metode = 'COD'` → 422 `COD_TIDAK_UNTUK_B2B` (domain + skema API). Trigger `pesanan_usaha_sah` menolak di DB walau domain terlewati.
- TTL tagihan = `invoice.ttl_menit` yang sama (TT-02 kosong → `KONFIGURASI_BELUM_SIAP`).

### 5.6 Sisa alur = pesanan individu

Snapshot harga & modal saat terbit (K-15), tagihan tidak pernah naik (P-19), stok habis setelah terbit → baris ke saldo (K-29/K-49), slot & kapasitas CD-06, gudang zona tujuan (T-078a), promo CD-07 dengan `levelAkun = levelJalur` (AU-07), `totalDilihatRp` wajib sama (CK-14). Picking dan daftar antar tidak berubah. Paket diberi penanda "Mitra"/"Franchise" di panel pesanan (bukan di daftar antar kurir: tidak perlu).

### 5.7 Workflow tree WF-M: terbit pesanan Mitra

**STEP M1 — Pratinjau** (`POST /api/pesanan-usaha/pratinjau`)
- Aktor: API → layanan pesanan individu (`jalur` dari server).
- Timeout: batas permintaan API yang sudah ada. Snapshot katalog dibaca segar (tanpa cache, AH-09).
- Input: `{ baris[{satuanJualId, qty}], tujuan, slotId?, pakaiSaldo }`.
- SUCCESS: rincian per baris (`hargaRp`, `level`, `fallback: bool`, `info[]`), `dasarMinimumRp`, `minimum: { terpenuhi, kurangRp }`, ongkir, biaya admin, potongan, total, slot, metode `{xendit}`. Tidak memuat modal.
- FAILURE: `BUKAN_AKUN_USAHA` 403 · `MINIMUM_ORDER_BELUM_DIATUR` 422 · `PRODUK_TIDAK_TAYANG` 422 · `LUAR_ZONA`/`ONGKIR_TIDAK_TERSEDIA` 422 · `GUDANG_NONAKTIF` 409 · `STOK_KURANG` 409. Minimum belum terpenuhi **bukan** galat di pratinjau: dikembalikan sebagai `minimum.terpenuhi = false`.
- Teramati: Mitra melihat ringkasan + "Kurang Rp X lagi untuk Pesanan Mitra". DB: tidak ada tulis. Log: tidak ada (pratinjau tidak dicatat).

**STEP M2 — Terbit** (`POST /api/pesanan-usaha`)
- Input: M1 + `metode`, `kunciIdempotensi`, `totalDilihatRp`.
- Transaksi (urutan §3.8): advisory → `akun_usaha` FOR SHARE (status AKTIF & jenis cocok, atau 403 `BUKAN_AKUN_USAHA`) → konfigurasi FOR SHARE → slot → zona/gudang → stok → modal → snapshot ulang `hargaBarisUsaha` → minimum (§5.3) → kapasitas → `totalDilihatRp` (beda → 409 `CHECKOUT_BERUBAH {totalTerbaruRp}`) → INSERT invoice (INDIVIDU, XENDIT) → promo → `pesanan_individu` (`jalur`, `min_order_snapshot_rp`) → baris → reservasi stok → ledger saldo → commit (trigger `pesanan_usaha_sah` + `akun_usaha_selaras` diperiksa).
- Setelah commit: buat pembayaran Xendit di luar transaksi (alur T-033b/T-051 yang sudah ada).
- FAILURE tambahan: `MINIMUM_ORDER_BELUM_TERPENUHI` 422 · `COD_TIDAK_UNTUK_B2B` 422 · `KUNCI_DIPAKAI` 409 (idempotensi beda isi) · `RencanaBasi` → ulang internal satu kali lalu 409 `CHECKOUT_BERUBAH`.
- Teramati: Mitra melihat halaman bayar QRIS/VA. Operator melihat pesanan berlabel "Mitra" berstatus "Menunggu bayar". DB: `invoice.status='DITERBITKAN'`, `pesanan_individu.jalur='MITRA'`. Log: `log_audit PESANAN_USAHA_TERBIT` (jalur, jumlah baris fallback, tanpa nominal di log non-panel).

**STEP M3 — Bayar / kedaluwarsa / stok habis**: identik pembayaran.md §5–§8.

---

## 6. Pohon cabang wajib

### 6.1 Peralihan akun individu ↔ Mitra

| # | Kondisi | Perilaku | Alasan |
|---|---|---|---|
| S-1 | Disetujui atau dicabut saat akun punya grup DIBUKA (anggota/host) | Grup tidak terpengaruh. Akun tetap anggota konsumen dengan harga grup biasa. **Efek samping (Q3):** `sidikCheckout` (`checkout/susun.ts:398`) memuat `levelAkun` peserta. Selama DS-03 berlaku, persetujuan/pencabutan mengubah `levelAkun`, sehingga "Terbitkan tagihan" host yang sedang berjalan mendapat `RencanaBasi` → 409 `CHECKOUT_BERUBAH` sekali, lalu host mengulang dan promo dihitung ulang dengan level baru. Tidak ada uang yang salah. Total yang sudah disetujui anggota (CK-11) bisa berubah karena promo level ikut berubah, jadi anggota itu harus menekan Siap lagi. Diuji AU-I-17 | F2-17, C-4 |
| S-2 | Disetujui saat akun punya tagihan grup/individu DITERBITKAN belum lunas | Tagihan tidak berubah (snapshot K-15). Tidak dipindah ke jalur Mitra | P-19 |
| S-3 | Disetujui saat pembeli sedang di layar pratinjau "Beli sendiri" | Pesanan konsumen tetap terbit sebagai `KONSUMEN`. Menu "Pesanan Mitra" muncul di muat ulang berikutnya | jalur dari permintaan rute, bukan dari jenis akun |
| S-4 | Mitra memakai "Beli sendiri" | Tetap boleh; harga SATUAN/GROSIR_MOQ konsumen; COD mengikuti kelayakan COD akun (K-31) | Mitra tetap pembeli |
| S-5 | Promo pada jalur konsumen untuk akun Mitra | **Konflik keputusan, bukan bug (B1).** Kode sekarang menjalankan **DS-03** yang sudah DIPUTUSKAN (sementara, 24 Des): level aturan promo = `akun.jenis_pelanggan` (`checkout.ts:507`, `pesanan-individu.ts:806`). Akibatnya, setelah disetujui, Mitra di grup konsumen dan di "Beli sendiri" **berhenti** mendapat aturan ber-level `SATUAN` dan **mulai** mendapat aturan ber-level `MITRA_GROSIR`. Ini bertabrakan dengan F2-17/C-4 ("anggota biasa"). Dieskalasi ke Randy sebagai **AU-06**. Kode **tidak** diubah sampai DS-03 diamandemen. **Gerbang:** AU-06 wajib diputuskan **sebelum Mitra pertama disetujui** di production (butir wajib di skrip RT-09 dan gerbang T-089). Bila Randy mengamandemen DS-03, perubahan `levelAkun` ke level konteks dikerjakan di T-082b, atau di PR susulan bila T-082b sudah merge, sebelum flag dinyalakan | DS-03 vs F2-17 |
| S-6 | Mitra → Franchise | Tautkan outlet ke akun yang masih `MITRA_GROSIR` ditolak 409 `SUDAH_AKUN_USAHA`. Owner mencabut Mitra dulu, lalu menautkan (AU-11) | satu status usaha per akun |
| S-7 | Mitra minta kembali jadi individu | Lewat CS → admin A4 Cabut dengan `alasanKode = PERMINTAAN_PEMOHON`; `izinkan_ajukan_ulang = true` otomatis untuk kode ini | hak tarik persetujuan |
| S-8 | Mitra dibekukan (`akun.status = DIBEKUKAN`, F-10) | Status usaha tetap; semua mutasi ditolak 403 `AKUN_DIBEKUKAN` (autentikasi yang ada) | — |
| S-9 | Mitra hapus akun | K-35 (saldo dicairkan dulu) → `anonimkan_akun` (§3.6) | UU PDP |

### 6.2 Mitra dicabut dengan pesanan terbuka

**Urutan bangun (B6).** Pesanan B2B baru bisa ada setelah T-083b (kolom `jalur`). Karena itu A4 (T-082b) dan F-3 (T-084a) **tidak** meng-enqueue job apa pun, dan `dampak-cabut` mengembalikan `0/0`, sampai T-083b. T-083b menambah job dan menyambungkannya ke A4 dan F-3. Refactor yang dibutuhkan dikerjakan di chunk tersendiri **T-083b0** (§16), sebelum T-083b. **T-088a** (tempo E1) memperluas `dampak-cabut` agar juga menghitung tagihan tempo yang masih terbuka (ditampilkan terpisah, tidak dibatalkan job ini).

**Refactor T-083b0.** `kedaluwarsakanIndividu` (`packages/db/src/repo/ttl-tagihan.ts:407`) dipecah menjadi inti berparameter `akhiriTagihanIndividu(tx, { invoiceId, sekarang, tenggangDetik, diperiksa, mode })`:

| | `mode = 'TTL'` (perilaku sekarang, tidak berubah) | `mode = 'AKUN_USAHA_DICABUT'` (baru) |
|---|---|---|
| Gerbang waktu (`kedaluwarsa_pada + tenggang`) | dipakai (`BELUM_WAKTUNYA`) | **dilewati** |
| Pra-cek Xendit (pembayaran MENUNGGU yang belum diperiksa → `PERLU_ULANG`, job GET status ke Xendit dulu) | dipakai | **dipakai** (sama) |
| `NOMINAL_TIDAK_COCOK` → `TINJAUAN_NOMINAL` | ya | ya |
| `metode_bayar = 'COD'` atau `'TEMPO'` (T-086) | `DILEWATI` | `DILEWATI` (tagihan tempo diselesaikan alur piutang T-088, bukan dibatalkan) |
| Status akhir invoice | `KEDALUWARSA` | `DIBATALKAN` (nilai sudah ada di CHECK `invoice_status`, 0003) |
| Pembayaran MENUNGGU | → `KEDALUWARSA` | → `KEDALUWARSA` |
| Reservasi stok, kuota promo, saldo balik (`kembalikanSaldoInvoice`), outbox `BATAL_PEMBAYARAN_XENDIT` | sama | sama |
| Alasan tercatat | `log_audit` TTL yang ada | `log_audit INVOICE_DIBATALKAN` `{ alasan: 'AKUN_USAHA_DICABUT', akunUsahaVersi }` |

Tes regresi T-083b0: semua tes TTL yang ada lulus tanpa perubahan (AU-I-33).

| Keadaan pesanan B2B saat A4/F-3 | Perilaku | Uang |
|---|---|---|
| DITERBITKAN, belum lunas | Job `b2b-batal-tagihan:{akun}` memanggil `akhiriTagihanIndividu` mode `AKUN_USAHA_DICABUT` per invoice (`jalur <> 'KONSUMEN'`, `status = 'DITERBITKAN'`) (AU-04) | Saldo yang dipakai kembali; tidak ada uang lain |
| Dibayar **setelah** batal (webhook terlambat) | pembayaran.md §6.3: bayar terlambat → saldo penuh. A10: jalur ini wajib menerima invoice `DIBATALKAN` sama seperti `KEDALUWARSA`; diverifikasi di T-083b0 | Saldo |
| Dibayar sebelum job berjalan (balapan) | Tetap LUNAS dan diproses (C-2). Inti mengembalikan `DILEWATI` | — |
| Pembayaran MENUNGGU belum diperiksa | `PERLU_ULANG` → job memeriksa status ke Xendit lalu mengulang (sama dengan TTL) | — |
| LUNAS / DIPROSES / DIKIRIM | Diproses sampai selesai (C-2). Refund K-29/F-21 tetap ke saldo | Saldo |
| Grup konsumen yang diikuti akun | Tidak tersentuh | — |

Job idempoten (kunci per akun + daftar invoice). Gagal → retry pg-boss dengan backoff yang ada. Gagal permanen → `antrean_tinjauan` `KONFLIK_IDEMPOTENSI`. Admin melihat "N tagihan dibatalkan" di detail pengajuan. Tagihan yang tersisa DITERBITKAN tetap disapu TTL, jadi tidak ada orphan.

### 6.3 Harga berubah antara keranjang/pratinjau dan tagihan

| # | Perubahan | Perilaku |
|---|---|---|
| H-1 | Harga naik/turun, total berubah | Terbit 409 `CHECKOUT_BERUBAH {totalTerbaruRp}`. UI menampilkan total baru dan meminta konfirmasi ulang (CK-14) |
| H-2 | Sel MITRA dikosongkan admin → baris fallback ke SATUAN | Total berubah → H-1. Bila total sama (kebetulan) tetapi level berubah: pratinjau baru wajib karena `totalDilihatRp` cocok tetapi **`tandaRincian`** (hash level per baris yang dilihat, field baru opsional di body) beda → 409 `CHECKOUT_BERUBAH` |
| H-3 | Karena fallback, dasar minimum turun/naik melewati ambang | Diperiksa di dalam transaksi (§5.3) |
| H-4 | `mitra.min_order_rp` diubah owner | Nilai dibaca di transaksi (FOR SHARE); pratinjau lama tidak mengikat; snapshot disimpan |
| H-5 | Modal naik sehingga harga Mitra ≤ modal | Engine menandai sel tidak valid → fallback SATUAN (bila SATUAN > modal) atau `PRODUK_TIDAK_TAYANG`. Tidak pernah di bawah modal |
| H-6 | Setelah tagihan terbit | Tidak ada perubahan (K-15, P-19). Modal naik setelah terbit ditanggung NEKAT selama harga dibayar > modal snapshot (CHECK DB) |
| H-7 | `franchise.aktif` dimatikan di tengah | Jalur FRANCHISE: terbit 403 `JALUR_TIDAK_TERSEDIA`. Tagihan Franchise yang sudah terbit tetap bisa dibayar (AU-19) |

### 6.4 Mitra di grup konsumen (C-4, F2-17)

- Boleh ikut dan membuat grup sebagai anggota biasa. Harga grup biasa (`H(s, MITRA_GROSIR)` lewat syarat grup, sama dengan anggota lain, K-14).
- Level B2B tidak pernah dipakai di grup. Pesanan Mitra **tidak** dihitung ke syarat grup mana pun (akun berbarang & total grup).
- Promo: mengikuti DS-03 (level = jenis akun) sampai AU-06 diputuskan (S-5).
- Saran yang **tidak** dibangun: memakai grup konsumen untuk "menutup" minimum order Mitra. Ditolak karena mencampur dua jalur harga.

### 6.5 Interaksi drop point (keputusan #4, O-05, P-28)

| # | Situasi | Perilaku |
|---|---|---|
| D-1 | Konsumen ambil di drop point | **Tidak berubah**: harga Mitra di drop point hanya lewat syarat grup atau MOQ (O-05 tafsiran a, flag `ongkir.harga_mitra_drop_point` tetap mati). Status akun usaha tidak dipengaruhi cara kirim |
| D-2 | Mitra memilih drop point di jalur Mitra | Boleh. Ongkir 0 (ongkir-slot.md). Harga tetap level jalur (sama dengan antar rumah). Minimum order tidak dikurangi |
| D-3 | Mitra memilih antar rumah | Ke `alamat` milik akun yang berada dalam zona (AU-12: tidak wajib sama dengan alamat usaha). Ongkir dari adapter (ONG-01 kosong → antar rumah tidak tersedia) |
| D-4 | Zona drop point dipindah gudang (T-078a) | Ikut aturan MG-01/MG-13 yang sudah ada |
| D-5 | Warung Mitra menjadi drop point | Di luar Fase 2 (fase-2.md §5). Tidak ada kolom/izin yang dibangun |
| D-6 | Bila kelak flag `harga_mitra_drop_point` dinyalakan | Berlaku untuk konsumen saja. Jalur Mitra sudah memakai level Mitra. Tidak ada interaksi baru |

### 6.6 Zona & alamat

- Alamat usaha di luar zona saat diajukan → ditolak (§4.4 #11). Zona dinonaktifkan setelah disetujui → status Mitra tetap; pesanan gagal lewat `tentukanZona`/`GUDANG_NONAKTIF` yang sudah ada. Panel menandai "Mitra di zona nonaktif" (hitungan).
- Mitra pindah lokasi usaha → pengajuan baru tidak diperlukan; admin bisa meminta perbaikan data lewat cabut + izinkan ajukan ulang (Fase 2 tidak menyediakan edit data Mitra aktif, AU-17).

### 6.7 Konkurensi

| # | Balapan | Penjaga | Tes |
|---|---|---|---|
| R-1 | Cabut ∥ terbit pesanan Mitra | `akun_usaha` SHARE vs UPDATE (§3.8). Terbit duluan → tagihan sah, lalu job membatalkan bila belum lunas. Cabut duluan → terbit 403 | AU-I-31 |
| R-2 | Dua kirim pengajuan bersamaan | Advisory + UK parsial → satu 201, satu 409/200 idempoten | AU-I-03 |
| R-3 | Dua admin memutus pengajuan yang sama | UPDATE bersyarat `versi` | AU-I-12 |
| R-4 | Setujui ∥ pemohon menarik | Keduanya mengambil advisory `akun-usaha:{akun}` lebih dulu; yang kedua melihat status baru → 409 `KONFLIK` | AU-I-13 |
| R-5 | Setujui Mitra (A1) ∥ tautkan Franchise (F-2) untuk akun yang sama | Advisory `akun-usaha:{akun}` menserialkan. Yang kedua: upsert bersyarat `rowCount = 0` → 409 `SUDAH_AKUN_USAHA`; F-2 juga menolak bila masih ada pengajuan hidup (409 `PENGAJUAN_MITRA_HIDUP`) | AU-I-41, AU-I-42 |
| R-8 | Setujui/tautkan ∥ hapus akun | `anonimkan_akun` mengambil advisory `akun-usaha:{akun}`; A1/F-2 memakai `UPDATE akun … WHERE status = 'AKTIF'` → 409 `AKUN_TIDAK_AKTIF` bila hapus akun menang | AU-I-43 |
| R-6 | Aktivasi `franchise.aktif` ∥ simpan harga | Aktivasi mengunci baris konfigurasi `franchise.aktif` FOR UPDATE lalu menghitung ulang dry-run di transaksinya. Simpan harga yang commit sesudahnya sudah melewati validasi panel dengan level aktif (panel membaca flag di transaksinya) | AU-I-52 |
| R-7 | Dua instance API beda pendapat soal `franchise.aktif` (cache) | Flag dibaca per penerbitan tagihan tanpa cache. Katalog boleh basi ≤ umur cache (AH-09); kartu/detail tidak memakai level FRANCHISE sama sekali (§0 butir 7), jadi PG-6 tidak terganggu | AU-I-53 |

---

## 7. Franchise (D-1, D-2, D-3)

### 7.1 Pendaftaran outlet (F-1, T-084a)

| Langkah | Rute | Efek | Gagal |
|---|---|---|---|
| F-1 Buat outlet | `POST /api/admin/franchise/outlet` | `outlet_franchise` DRAF; `tentukanZona` titik | 422 `LUAR_ZONA` · 400 skema |
| F-2 Tautkan akun | `POST /api/admin/franchise/outlet/:id/tautkan` `{ nomorHp, versiSebelum, alasan, kodeTotp }` | Cari akun lewat `hp_hmac(nomorHp)` (bukan daftar akun). Akun AKTIF, sudah OTP, S&K berlaku → advisory `akun-usaha:{akun}` (pertama) → outlet AKTIF → upsert bersyarat `akun_usaha` AKTIF FRANCHISE (`rowCount = 0` → 409 `SUDAH_AKUN_USAHA`) → `jenis_pelanggan='FRANCHISE'` (UPDATE bersyarat AKTIF) | Akun tidak ada → 404 `AKUN_TIDAK_DITEMUKAN` (nomor tidak dibocorkan ulang di respons); akun MITRA → 409 `SUDAH_AKUN_USAHA` (AU-11); pengajuan Mitra hidup → 409 `PENGAJUAN_MITRA_HIDUP`; akun punya outlet lain → 409 |
| F-3 Cabut outlet | `POST …/:id/cabut` | outlet DICABUT, `akun_usaha` DICABUT, `jenis_pelanggan='PERORANGAN'`, job batal tagihan B2B **sejak T-083b** (sebelumnya tanpa enqueue, §6.2) | Pratinjau dampak wajib (sama A4) |

Izin `franchise.kelola` (owner saja) + TOTP ulang + alasan pada F-2/F-3. F-1 tanpa TOTP (belum memberi harga apa pun). Semua tercatat `log_admin`. Nomor HP yang diketik owner **tidak** masuk `log_admin` (diganti `[REDAKSI]`); yang tercatat `akun_id`.

### 7.2 Dry-run pagar (D-2, F2-21) — `POST /api/admin/franchise/dry-run`

Untuk setiap satuan jual: `hitungTabelHarga` dua kali dengan modal efektif terkini, yaitu `levelAktif = [SATUAN, MITRA_GROSIR]` (sekarang) dan `[SATUAN, MITRA_GROSIR, FRANCHISE]` (sesudah). Bandingkan:

| Ukuran | Definisi | Memblokir aktivasi? |
|---|---|---|
| `satuanBerhentiTayang` | tayang sekarang, tidak tayang sesudah | **Ya** (AU-10) |
| `satuanHilangHargaGrup` | sel MITRA_GROSIR valid sekarang, tidak valid sesudah (K-42 menahan kedua harga) | **Ya** (AU-10) |
| `selFranchiseTidakValid` per kode | sel FRANCHISE terisi tetapi gagal PG-1/PG-2/P-14/pecahan/PPN | Tidak. Baris itu fallback (F2-20). Tampil sebagai daftar untuk dibereskan |
| `satuanFallbackMitra` / `satuanFallbackSatuan` | sel FRANCHISE kosong/tidak valid → Mitra / Satuan | Tidak (info) |

Fungsi murni `dryRunFranchise(input[], k)` di `packages/domain/src/admin/` (diuji unit). Repo menulis satu baris `dry_run_pagar_franchise`. Respons hanya hitungan + id satuan jual + kode. Unduhan rincian lengkap memerlukan TOTP ulang (berisi nama produk, tetap tanpa modal).

Waktu: memindai semua satuan jual di luar transaksi tulis (read-only, snapshot). Batas waktu env `FRANCHISE_DRY_RUN_DETIK`; lewat → 504 `DRY_RUN_TIMEOUT` tanpa baris tersimpan.

### 7.3 Aktivasi flag `franchise.aktif` (owner + TOTP)

`PUT /api/admin/franchise/aktif` `{ aktif: true, dryRunId, versiSebelum, alasan, kodeTotp }`

1. Pra-cek (sebelum TOTP): `dryRunId` = dry-run **terbaru**, `lolos = true`, `sidik_harga` = sidik sekarang, umur ≤ `FRANCHISE_DRY_RUN_MAKS_MENIT` (env). Gagal → 409 `DRY_RUN_BASI` / 422 `DRY_RUN_TIDAK_LOLOS`.
2. TOTP ulang.
3. Transaksi: `konfigurasi` baris `franchise.aktif` FOR UPDATE → **hitung ulang** dry-run di dalam transaksi (modal terkini) → masih lolos? → tulis `true` → `log_admin` (`entitas_jenis = konfigurasi`, sebelum/sesudah, `dryRunId`) → `log_audit FRANCHISE_DIAKTIFKAN`. Tidak lolos → rollback, 422 `DRY_RUN_TIDAK_LOLOS` + ringkasan baru.
4. Setelah commit: kosongkan cache katalog lokal. Instance lain mengikuti umur cache.

`aktif: false` (tombol mati): tanpa dry-run, owner + TOTP + alasan. Efek seketika untuk penerbitan baru (H-7). Tidak ada perubahan harga konsumen kecuali **memulihkan** sel yang tadinya ditahan K-42.

### 7.4 `levelAktif` dinamis (temuan RC-8)

Hari ini `KonfigurasiHarga` adalah konstanta `KONFIGURASI_HARGA_BAWAAN` yang disuntikkan saat start di API (`admin/rute.ts`, katalog) dan worker (`main.ts`). T-084b mengganti sumbernya dengan pembaca `bacaKonfigurasiHarga(db)` yang mengembalikan `levelAktif` dari `franchise.aktif`:

- Penerbitan tagihan, cut-off, dan panel harga membaca tanpa cache di dalam transaksinya.
- Katalog boleh memakai cache (umur yang ada), karena `levelAktif` sudah masuk kunci `idVersiHarga` (hitung.ts baris 719/755). Perubahan flag mengganti versi, jadi cache lama tidak tertukar dengan yang baru.
- Cut-off grup memakai `levelAktif` saat cut-off. Bila K-42 menahan sel Mitra karena Franchise, `H_c` tidak valid → `F = D` + peringatan admin (engine §5.4). Tidak ada kerugian di bawah modal.

### 7.5 Pemantauan setelah aktif

Modal bisa bergerak setelah aktivasi. Job harian `pantau-pagar-franchise` (dan setiap `hitungTabelHarga` di katalog yang menemukan `PAGAR_LEVEL_DILANGGAR` yang melibatkan FRANCHISE) membuat `antrean_tinjauan` `PAGAR_FRANCHISE` per satuan jual (UK terbuka mencegah dobel) + WA/in-app ke owner (hitungan saja, N-11). Panel menawarkan dua jalan keluar: perbaiki sel Franchise, atau matikan flag.

### 7.6 Jalur pesanan Franchise (D-3, T-085)

Sama dengan §5 dengan `levelJalur = FRANCHISE`, minimum `franchise.min_order_rp`, dan syarat tambahan `franchise.aktif = true` ∧ outlet AKTIF. Fallback F2-20 per baris ditandai di rincian pembeli ("harga Mitra"/"harga satuan") dan di panel pesanan. Pesanan Franchise di grup konsumen = §6.4.

Kode gagal tambahan: flag mati → 403 `JALUR_TIDAK_TERSEDIA`; `franchise.min_order_rp` kosong → 422 `MINIMUM_ORDER_BELUM_DIATUR`.

---

## 8. API

### 8.1 Rute pembeli

| Metode | Rute | Auth | Isi | PR |
|---|---|---|---|---|
| GET | `/api/akun-usaha` | sesi | `{ jenis: null|'MITRA_GROSIR'|'FRANCHISE', status, jalur: { mitra: {tersedia, alasan}, franchise: {...} }, pengajuan: {status, catatanAdmin, bolehAjukanUlangSejak}|null, pengajuanAktif: bool }`. Tanpa angka minimum (hanya `tersedia` + kode) | T-082a, diperluas T-083b/T-085a |
| POST | `/api/mitra/foto` | sesi + CSRF | multipart satu berkas | T-082a |
| POST | `/api/mitra/pengajuan` | sesi + CSRF | §4.4 | T-082a |
| PUT | `/api/mitra/pengajuan` | sesi + CSRF | perbaikan | T-082a |
| POST | `/api/mitra/pengajuan/tarik` | sesi + CSRF | tarik | T-082a |
| GET | `/api/mitra/pengajuan` | sesi | pengajuan milik sesi (data sendiri lengkap kecuali NPWP: 4 digit terakhir) | T-082a |
| POST | `/api/pesanan-usaha/pratinjau` | sesi + CSRF | §5.7 M1 | T-083b |
| POST | `/api/pesanan-usaha` | sesi + CSRF | §5.7 M2 | T-083b |
| GET | `/api/pesanan-individu`, `/:id` | sesi | yang sudah ada + field `jalur` | T-083b |

### 8.2 Rute admin (`/api/admin`, sesi ber-TOTP H9)

| Metode | Rute | Izin | TOTP ulang | PR |
|---|---|---|---|---|
| GET | `/mitra/pengajuan?status&cari&halaman` | `mitra.lihat` | — | T-082b |
| GET | `/mitra/pengajuan/:id` | `mitra.lihat` (alamat & titik lengkap hanya dengan `mitra.verifikasi` + `pii.lihat`, tercatat; O3) | — | T-082b |
| GET | `/mitra/pengajuan/:id/dampak-cabut` | `mitra.verifikasi` | — | T-082b |
| POST | `/mitra/pengajuan/:id/foto/:fotoId/tautan` | `mitra.verifikasi` + `pii.lihat` | — | T-082b |
| POST | `/mitra/pengajuan/:id/{setujui,tolak,minta-perbaikan,cabut,izinkan-ajukan-ulang}` | `mitra.verifikasi` | ya | T-082b |
| GET/PUT | `/akun-usaha/konfigurasi` (`mitra.pengajuan_aktif`, `mitra.min_order_rp`, `franchise.min_order_rp`, `biaya_admin.pesanan_b2b`) | `konfigurasi.ubah` | ya (PUT) | T-082b (flag), T-083a (angka) |
| GET/POST | `/franchise/outlet`, `/franchise/outlet/:id/{tautkan,cabut}` | `franchise.kelola` | ya (tautkan, cabut) | T-084a |
| POST/GET | `/franchise/dry-run`, `/franchise/dry-run/terakhir`, `/franchise/dry-run/:id/unduh` | `franchise.kelola` | unduh: ya | T-084b |
| PUT | `/franchise/aktif` | `franchise.kelola` | ya | T-084b |
| GET | `/harga?status=franchise_kosong` (filter baru di T-037) | `harga.ubah` | — | T-084b |

PUT konfigurasi memakai pola `/promo/konfigurasi`: `versiSebelum`, `alasan`, `kodeTotp`, `TIDAK_ADA_PERUBAHAN` diperiksa sebelum TOTP. Nilai `null` = kosong (bukan 0). Rupiah 0 atau negatif → 400 (kosong ≠ 0).

### 8.3 Aturan auth, CSRF, IDOR

1. **Pembeli**: `akun_id` **selalu dari sesi**. Tidak ada rute pembeli yang menerima `akunId`, `pengajuanId` orang lain, `jalur`, `level`, harga, modal, minimum, atau biaya. `jalur` ditentukan rute (`/pesanan-usaha`) + `akun_usaha` di server. Klien yang mengirim field tak dikenal → 400 (`strictObject`).
2. **CSRF pembeli**: semua mutasi lewat `AutentikasiPembeli` (token CSRF) + `asal-mutasi` (Origin, `Sec-Fetch-Site`). **Unggah multipart wajib membawa token CSRF di header**, bukan di field form. Multipart adalah "simple request" CORS, jadi tanpa header ini unggahan lintas situs bisa lolos.
3. **IDOR pembeli**: `fotoId` milik akun lain / sudah dipakai / kedaluwarsa → 404 yang sama. GET pesanan memakai filter `akun_id` yang sudah ada (ADR §7). Tes lintas akun ditambahkan ke inventaris `apps/api/src/akses/inventaris-rute.test.ts` (setiap rute baru wajib terdaftar, dan tes inventaris gagal bila ada rute tanpa kelas akses).
4. **Admin**: RBAC per rute (`config.izinAdmin`), CSRF T-036, Origin, JSON, batas laju. Id di path diverifikasi relasinya (foto milik pengajuan, outlet ada). Respons daftar tanpa PII penuh (nama usaha boleh; alamat tersamar; HP tersamar hanya dengan `pii.lihat`).
5. **Rahasia**: `MITRA_KUNCI_ENKRIPSI`, kunci tanda tangan URL, kredensial object storage hanya dari env (CLAUDE.md #6). Pesan galat konfigurasi hanya menyebut **nama** variabel.
6. **Log**: pino `redact` untuk `alamatUsaha`, `lat`, `lng`, `npwp`, `nomorHp`, URL bertanda tangan.

---

## 9. UI (untuk T-082c / T-083c / T-084c / T-085b; detail visual oleh UX Architect & UI Designer)

### 9.1 Pembeli

| Layar | State wajib |
|---|---|
| Akun → "Daftar Mitra Grosir" | tersembunyi (flag mati / sudah akun usaha) · belum login → ke masuk · formulir kosong · validasi per field (aria-invalid) · titik di luar zona · unggah foto: memuat / gagal format / terlalu besar / penyimpanan tidak tersedia / berhasil (pratinjau kecil, tombol hapus) · teks pemberitahuan + centang S&K Mitra & Kebijakan Privasi (tautan ke teks) · mengirim · terkirim |
| Status pengajuan | AJUAN · PERLU_PERBAIKAN (catatan admin + formulir terisi) · DITOLAK (alasan + tanggal boleh ajukan) · DIVERIFIKASI (minimum belum diatur → "Pesanan Mitra segera tersedia") · DICABUT · DITARIK · galat muat |
| Keranjang "Pesanan Mitra"/"Pesanan Franchise" | jalur tidak tersedia (alasan tanpa angka) · minimum belum terpenuhi ("Kurang Rp X", X dari server) · baris fallback berlabel · stok kurang · luar zona · ringkasan biaya (biaya admin tampil sebagai baris tersendiri hanya bila ada) · total berubah (`CHECKOUT_BERUBAH`, konfirmasi ulang) · tanpa opsi COD · bayar QRIS/VA |
| Kartu & detail | **tidak berubah** untuk akun B2B (§0 butir 7). Kata "Mitra" hanya muncul di keranjang/checkout B2B (K-38) |

### 9.2 Admin: antrean Mitra

| State | Tampilan |
|---|---|
| Flag `mitra.pengajuan_aktif` mati | Banner "Pengajuan Mitra nonaktif" + tautan ke konfigurasi (owner) |
| `mitra.min_order_rp` kosong | Banner "Mitra terverifikasi belum bisa memesan: minimum order belum diisi pemilik" |
| Legal SK_MITRA draf/tidak ada | Banner merah; tombol nyalakan flag dinonaktifkan |
| Daftar | tab per status dengan jumlah · urut umur · kosong · memuat · galat · halaman |
| Detail | data tersamar · tombol "Lihat alamat" (`pii.lihat`, tercatat) · foto dimuat per klik (tautan berumur pendek, kedaluwarsa → muat ulang) · peta titik + hasil `tentukanZona` terkini · sinyal duplikat NIB · riwayat pengajuan akun ini · aksi sesuai status (§4.6) |
| Aksi | form alasan + kode alasan + TOTP · pratinjau dampak cabut + centang konfirmasi · `KONFLIK` (muat ulang) · TOTP salah/terkunci · `VERIFIKASI_DIRI_SENDIRI` · sukses (toast + kembali ke antrean) |
| Konfigurasi akun usaha | field kosong ≠ 0 · status RT-09 "sengaja kosong" untuk biaya admin B2B · simpan dengan alasan + TOTP |

### 9.3 Admin: Franchise

| State | Tampilan |
|---|---|
| Daftar outlet | DRAF / AKTIF / DICABUT · kosong · galat |
| Tautkan akun | input nomor HP → konfirmasi (HP tersamar + nama panggilan tersamar) → TOTP · tidak ditemukan · sudah Mitra · pengajuan Mitra hidup |
| Dry-run | belum pernah · berjalan (indikator; timeout) · hasil: kartu hitungan (berhenti tayang, hilang harga grup, sel Franchise tidak valid per kode, fallback) · lolos/tidak lolos · unduh rincian (TOTP) |
| Aktivasi | tombol hanya aktif bila dry-run terbaru lolos & belum basi · konfirmasi dua langkah + TOTP · ditolak karena hitung ulang tidak lolos (ringkasan baru) · aktif (banner hijau + tombol "Matikan") |
| Panel harga T-037 | filter baru "Franchise kosong" · lencana "fallback ke Mitra/Satuan" per satuan · antrean `PAGAR_FRANCHISE` |

---

## 10. Handoff contracts

| Dari → Ke | Payload | Sukses | Gagal | Timeout | Pemulihan |
|---|---|---|---|---|---|
| API → `PenyimpananBerkas.simpan` | `{ kunciObjek, isi: Buffer, mime }` | `{ ok: true }` | `{ ok: false, kode: 'TIDAK_TERSEDIA'|'DITOLAK', bisaDiulang }` | env `PENYIMPANAN_TIMEOUT_MS`, dianggap gagal | 503 ke pemohon; objek setengah jadi disapu job |
| API → `PenyimpananBerkas.tautanBertanda` | `{ kunciObjek, umurDetik }` | `{ url, kedaluwarsaPada }` | `TIDAK_TERSEDIA` | sama | 503 ke admin, tanpa log akses |
| Worker → `PenyimpananBerkas.hapus` (outbox `HAPUS_BERKAS`) | `{ kunciObjek }` | ok / sudah tidak ada (idempoten) | `TIDAK_TERSEDIA` | sama | retry outbox dengan backoff; gagal permanen → `antrean_tinjauan` |
| Layanan pesanan → domain `hargaBarisUsaha` | `TabelHarga`, `levelJalur`, `q` | `{ level, jenis, harga, info[] }` | `{ ok:false, masalah[] }` | fungsi murni | tolak pesanan, tanpa fallback diam-diam |
| Cabut (A4/F-3) → job `b2b-batal-tagihan` | `{ akunId, dicabutPada }` (hanya id) | invoice DITERBITKAN jalur B2B dibatalkan | retry pg-boss | lease job yang ada | TTL tetap menyapu sisa |
| API → Xendit | tidak berubah (T-029) | — | — | — | — |

---

## 11. Cleanup inventory

| Sumber daya | Dibuat di | Dihancurkan oleh | Cara |
|---|---|---|---|
| Objek foto sementara | §4.3 langkah 4 | job `sapu-foto-mitra` | `PenyimpananBerkas.hapus` + `dihapus_pada` |
| Objek foto tanpa baris DB (INSERT gagal) | §4.3 | job `sapu-foto-mitra` (pindai prefix) | hapus objek |
| Foto lama saat perbaikan P2 | §4.4 | transaksi P2 + outbox `HAPUS_BERKAS` | — |
| Foto & PII pengajuan ditolak/ditarik | §4.4/§4.6 | job retensi (§3.9) | anonimkan + outbox |
| Foto & PII saat hapus akun | — | `anonimkan_akun` + outbox | — |
| `antrean_tinjauan PENGAJUAN_MITRA` | P1 | A1/A2 → SELESAI, P3 → DIABAIKAN | UPDATE |
| Tagihan B2B DITERBITKAN saat cabut | M2 | job `b2b-batal-tagihan` atau TTL | jalur batal TTL |
| Reservasi stok & kuota promo tagihan batal | M2 | jalur batal TTL yang ada | — |
| Baris `dry_run_pagar_franchise` | §7.2 | tidak dihapus (append-only, bukti) | — |
| Cache katalog setelah aktivasi | §7.3 | `kosongkanCache` lokal + umur cache | — |

---

## 12. Tes

Konvensi ID: `AU-U-xx` unit (Vitest), `AU-I-xx` integrasi (PG16 + HTTP), `AU-E-xx` E2E (Playwright, desktop + mobile, data **fiktif**). Semua angka harga di fixture diberi label "contoh fiktif" (T-011). Kolom PR = PR yang wajib membawa tes itu.

### 12.1 Unit

| ID | Kasus | PR |
|---|---|---|
| AU-U-01 | `hargaBarisUsaha` MITRA: sel Mitra valid dan `bolehGrup` → Hg, level MITRA_GROSIR | 083a |
| AU-U-02 | MITRA: sel Mitra kosong → Hs + `GROSIR_TIDAK_TERSEDIA` | 083a |
| AU-U-03 | Gerbang konsumen (bawaan AU-03/AU-23): `bolehGrup=false` ∧ MOQ kosong → Hs + `GRUP_TIDAK_DIAKTIFKAN`; `bolehGrup=false` ∧ q ≥ MOQ → Hg; `bolehGrup=false` ∧ q < MOQ → Hs + `DI_BAWAH_MOQ_MITRA`; `bolehGrup=true` → Hg berapa pun q. Hasil tidak pernah lebih murah dari `jenisHargaBaris` konsumen untuk baris yang sama dengan syarat grup terpenuhi | 083a |
| AU-U-04 | MITRA tidak pernah memakai sel FRANCHISE walau aktif & lebih murah | 083a |
| AU-U-05 | FRANCHISE: Hf valid → Hf; kosong → Hg; Hg kosong → Hs; tiap fallback membawa info | 085a |
| AU-U-06 | FRANCHISE: Hf tidak valid (pecahan/PPN/P-14) → fallback, bukan galat | 085a |
| AU-U-07 | Tabel dimanipulasi: sel `valid=true` tetapi harga ≤ modal → `ok:false HARGA_DI_BAWAH_MODAL` (CWE-602) | 083a |
| AU-U-08 | `pagarUlang` (N1): tabel basi dengan sel `valid=true` dalam pelanggaran aktif-aktif (Hf > Hg atau Hg > Hs) → `ok:false PAGAR_LEVEL_DILANGGAR`; pasangan yang engine sudah tandai `valid=false` → bukan galat, fallback; pelanggaran dengan FRANCHISE nonaktif tidak menolak jalur MITRA; Franchise valid + Mitra kosong → Hf; Franchise valid + Mitra terisi tidak valid (pecahan/P-14) → Hs + `FRANCHISE_DITAHAN_MITRA_TIDAK_VALID` | 083a/085a |
| AU-U-08b | Produk yang sel Mitra- dan Franchise-nya ditahan K-42 oleh engine (Hf > Hg, FRANCHISE aktif, keduanya `valid=false`) di pesanan Mitra dan pesanan Franchise → baris memakai Hs dengan info, `ok:true` | 083a/085a |
| AU-U-09 | **Properti** (PRNG berbenih, ≥ 2.000 kombinasi modal/isian/level/flag/q): harga hasil selalu > modal, selalu ≤ harga level di atasnya, dan Σ minimum memakai harga yang ditagih | 083a, diperluas 085a |
| AU-U-10 | `dasarMinimum`: termasuk PPN, sebelum diskon, tanpa biaya admin & ongkir (K-23 pola) | 083a |
| AU-U-11 | `statusJalurUsaha`: setiap baris tabel §5.1 menghasilkan kode yang benar; min kosong / tidak sah / 0 → tidak tersedia | 083a |
| AU-U-12 | Promo mengikuti DS-03 (level = jenis akun) di semua jalur sampai AU-06 diputuskan. Bila DS-03 diamandemen: tes diganti menjadi level konteks (konsumen = SATUAN, B2B = level jalur) | 083a (dan PR amandemen AU-06) |
| AU-U-13 | `dryRunFranchise`: berhenti tayang, hilang harga grup (K-42), fallback, sel tidak valid dihitung benar; `lolos` sesuai AU-10 | 084b |
| AU-U-14 | Validasi pengajuan: setiap field §4.2 (batas, NFKC, NIB, NPWP), versi legal | 082a |
| AU-U-15 | Mesin status pengajuan: semua transisi sah diterima, semua yang tidak sah ditolak | 082a |
| AU-U-16 | Endus tipe foto: polyglot / ekstensi palsu / SVG / HEIC (415, bawaan A8) / ukuran berlebih ditolak; EXIF GPS hilang setelah encode ulang | 082a2 |
| AU-U-17 | Teks pemberitahuan Mitra identik dengan bagian berkas legal (penjaga tes, pola T-017) | 082a |
| AU-U-18 | `bacaKonfigurasiHarga`: `franchise.aktif` true/false/rusak → `levelAktif` benar; rusak = mati | 084b |

### 12.2 Integrasi (PG16 + HTTP)

| ID | Kasus | PR |
|---|---|---|
| AU-I-01 | Pengajuan sukses: baris, persetujuan legal, foto terlampir, antrean TERBUKA, log tanpa PII | 082a |
| AU-I-02 | Flag mati → 403 `FITUR_NONAKTIF`; legal draf → 503 `LEGAL_BELUM_SIAP` | 082a |
| AU-I-03 | Dua kirim paralel → satu pengajuan; idempotensi kunci sama → 200 | 082a |
| AU-I-04 | `fotoId` akun lain / dipakai / kedaluwarsa → 404 sama | 082a |
| AU-I-05 | Luar zona → 422; ajukan ulang sebelum jeda → 429; setelah DICABUT tanpa izin → 403 | 082a |
| AU-I-06 | Unggah tanpa header CSRF / Origin lintas situs → 403 | 082a |
| AU-I-07 | Penyimpanan mati → 503 tanpa baris; objek yatim disapu job | 082a |
| AU-I-07b | Pagar start-up: `NODE_ENV=production` + `PENYIMPANAN_JENIS=lokal` → API dan worker menolak start; rute pelayan berkas lokal tidak terdaftar di production (O8) | 082a2 |
| AU-I-08 | `anonimkan_akun` untuk (a) akun dengan pengajuan AJUAN, (b) **Mitra AKTIF** (`akun_usaha` AKTIF MITRA_GROSIR), (c) **Franchise AKTIF** (outlet AKTIF): commit berhasil; `jenis_pelanggan = 'PERORANGAN'`; `akun_usaha` DICABUT `alasan_cabut = 'AKUN_DIHAPUS'`, `dicabut_oleh` NULL; outlet DICABUT; PII pengajuan NULL; foto ditandai + outbox; lingkaran tetap benar (regresi T-075a) | 082a1 / 084a |
| AU-I-09 | Trigger `akun_usaha_selaras`: UPDATE `jenis_pelanggan` saja (SQL manual) → gagal commit; UPSERT `akun_usaha` tanpa update akun → gagal commit | 082a |
| AU-I-10 | Admin A1–A5 alur HTTP penuh + TOTP ulang + `log_admin` | 082b |
| AU-I-11 | Izin: `cs` (`mitra.lihat` + `pii.lihat`) → 403 pada aksi, tautan foto, dan alamat lengkap (O3); admin tanpa `pii.lihat` → 403 tautan foto | 082b |
| AU-I-12 | Dua admin setujui/tolak bersamaan → 200 + 409 | 082b |
| AU-I-13 | Setujui ∥ tarik → satu menang | 082b |
| AU-I-14 | `VERIFIKASI_DIRI_SENDIRI` (HP admin = pemohon) | 082b |
| AU-I-15 | Tautan foto: umur sesuai env, `no-store`, tercatat; foto bukan milik pengajuan → 404 | 082b |
| AU-I-16 | Promo di jalur konsumen untuk akun Mitra mengikuti DS-03 (aturan level MITRA_GROSIR berlaku, aturan level SATUAN tidak). Tes ini mengunci perilaku sekarang dan diubah oleh PR amandemen bila AU-06 diputuskan lain | 082b |
| AU-I-17 | Setujui Mitra saat host grup sedang menerbitkan tagihan → `CHECKOUT_BERUBAH` sekali, ulang berhasil, total benar (Q3) | 082b |
| AU-I-20 | Pesanan Mitra sukses: `jalur=MITRA`, `level_harga` per baris, snapshot minimum, Xendit dipanggil | 083b |
| AU-I-21 | Minimum kosong → 422 `MINIMUM_ORDER_BELUM_DIATUR`; kurang → 422 + `kurangRp` | 083b |
| AU-I-22 | COD → 422; INSERT langsung `pesanan_individu jalur=MITRA` + invoice COD → trigger menolak | 083b |
| AU-I-23 | Bukan Mitra memanggil `/pesanan-usaha` → 403; jalur tidak bisa dipaksa lewat body | 083b |
| AU-I-24 | Harga berubah setelah pratinjau → 409 `CHECKOUT_BERUBAH`; sel Mitra dikosongkan → baris fallback, total baru | 083b |
| AU-I-25 | Biaya admin B2B kosong → tanpa baris; terisi → satu baris (UK); tagihan ganda biaya admin ditolak DB | 083b |
| AU-I-26 | Stok habis setelah terbit → baris ke saldo (K-29/K-49) sama dengan individu | 083b |
| AU-I-27 | Tagihan tidak berubah setelah harga/modal diubah (K-15) | 083b |
| AU-I-28 | Trigger `pesanan_usaha_sah`: baris FRANCHISE di jalur MITRA ditolak | 083b |
| AU-I-28c | Trigger `pesanan_usaha_sah`: invoice `TEMPO` di jalur KONSUMEN ditolak (tes memperlebar CHECK `invoice_metode_bayar` sementara dalam transaksi uji) | 083b |
| AU-I-28b | Pesanan Mitra berisi produk yang ditahan K-42 (fixture FRANCHISE aktif, Hf > Hg setelah modal bergerak) → baris tersimpan dengan `level_harga = 'SATUAN'` dan harga Hs, pesanan sukses 201, tidak ada `antrean_tinjauan` galat pagar (N1) | 083b |
| AU-I-30 | Cabut dengan tagihan DITERBITKAN → job membatalkan, saldo kembali, Xendit dibatalkan; LUNAS tetap diproses | 083b |
| AU-I-31 | Cabut ∥ terbit, 50 iterasi berbenih: tanpa deadlock, tanpa pesanan B2B terbit setelah cabut commit | 083b |
| AU-I-32 | Bayar terlambat setelah batal karena cabut → saldo penuh (pembayaran.md §6.3) | 083b |
| AU-I-33 | Refactor `akhiriTagihanIndividu`: semua tes TTL lama lulus; mode `AKUN_USAHA_DICABUT` melewati gerbang waktu, tetap `PERLU_ULANG` bila pembayaran MENUNGGU belum diperiksa, status `DIBATALKAN`, alasan tercatat; webhook terlambat atas `DIBATALKAN` → saldo (A10) | 083b0 |
| AU-I-40 | Outlet: buat, tautkan via HP, cabut; owner saja; TOTP; HP tidak tercatat di log | 084a |
| AU-I-41 | Tautkan akun Mitra / pengajuan hidup / outlet ganda → 409 | 084a |
| AU-I-42 | Setujui Mitra ∥ tautkan Franchise untuk akun yang sama (50 iterasi berbenih): tepat satu berhasil, yang lain 409; `akun_usaha` dan `jenis_pelanggan` selalu selaras | 084a |
| AU-I-43 | Setujui ∥ hapus akun: tanpa deadlock; bila hapus menang, setujui 409 `AKUN_TIDAK_AKTIF`; bila setujui menang, hapus akun mencabut status dan commit | 082b |
| AU-I-44 | `akun_usaha_selaras` saat INSERT akun baru dengan `jenis_pelanggan` ≠ PERORANGAN → gagal commit | 082a1 |
| AU-I-50 | Dry-run: tersimpan, append-only, hitungan benar pada fixture yang sengaja melanggar (modal campuran bergerak) | 084b |
| AU-I-51 | Aktivasi: dry-run basi / tidak lolos / sidik beda → ditolak; hitung ulang di transaksi menangkap modal yang berubah setelah dry-run | 084b |
| AU-I-52 | Aktivasi ∥ simpan harga → hasil konsisten (tidak ada sel yang lolos tanpa validasi level aktif) | 084b |
| AU-I-53 | Setelah aktif: katalog kartu = detail (PG-6) untuk akun konsumen dan akun B2B; cut-off grup dengan K-42 → `F = D` + peringatan | 084b |
| AU-I-54 | Matikan flag → penerbitan Franchise 403; tagihan Franchise terbit tetap bisa dibayar | 085a |
| AU-I-55 | `pantau-pagar-franchise` membuat `PAGAR_FRANCHISE` sekali per satuan jual | 084b |
| AU-I-60 | Pesanan Franchise: fallback per baris tersimpan sebagai `level_harga`, minimum `franchise.min_order_rp` | 085a |
| AU-I-61 | **Matriks pagar 3 level (perluasan T-044)**: untuk setiap kombinasi isi sel (kosong/valid/≤ modal/melanggar urutan) × jalur (KONSUMEN grup, KONSUMEN sendiri, MITRA, FRANCHISE) × flag → tidak ada baris tersimpan dengan harga ≤ modal atau level di luar urutan | 085a |
| AU-I-62 | Inventaris rute akses: semua rute baru terdaftar dengan kelas akses; tes lintas akun 404/403 | tiap PR |

### 12.3 E2E (Playwright)

| ID | Kasus | PR |
|---|---|---|
| AU-E-01 | Pemohon mengajukan (3 foto fiktif), admin minta perbaikan, pemohon memperbaiki, admin setujui → menu Pesanan Mitra muncul dengan "segera tersedia" (minimum kosong) | 082c |
| AU-E-02 | Admin tolak beralasan → pemohon melihat alasan dan tanggal boleh ajukan | 082c |
| AU-E-03 | Flag mati → menu tidak tampil | 082c |
| AU-E-10 | Owner mengisi minimum (nilai fiktif di lingkungan uji) → Mitra belanja di bawah minimum (pesan kurang) → tambah barang → bayar QRIS (mock) → pesanan berlabel Mitra di panel | 083c |
| AU-E-11 | Kartu dan detail produk yang sama menampilkan harga identik untuk tamu, konsumen, Mitra, dan **akun Franchise** (O9; baris Franchise ditambahkan di 085b setelah Franchise bisa ada) | 083c, diperluas 085b |
| AU-E-12 | Mitra ikut grup konsumen → harga grup biasa | 083c |
| AU-E-13 | Admin cabut Mitra dengan tagihan terbuka → Mitra melihat tagihan dibatalkan dan menu hilang | 083c |
| AU-E-20 | Owner: outlet → tautkan → dry-run (fixture melanggar) tidak lolos → perbaiki harga → dry-run lolos → aktifkan | 084c |
| AU-E-30 | Franchise belanja dengan baris fallback berlabel; **pagar 3 level** tampil benar di rincian | 085b |

Screenshot Evidence Collector desktop + mobile untuk setiap layar §9, dengan data fiktif, tanpa di-commit.

---

## 13. Butuh keputusan (AU-xx)

Butir di bawah **belum** dicatat di `keputusan-terbuka.md` (task ini tidak mengubah `project-specs/`). Orchestrator/PM menyalinnya ke bagian baru "Dari spec T-081 (akun usaha) — 29 Des". Butir **angka** ditandai *diisi pemilik* dan tetap kosong di kode. Butir non-angka punya rekomendasi; kode dibangun mengikuti rekomendasi sampai diputuskan lain.

| # | Pertanyaan | Pemilik | Rekomendasi agen (dasar bangun) | Jenis |
|---|---|---|---|---|
| AU-01 | Verifikasi Mitra perlu empat mata? | Randy | **Tidak** selama K-14 (harga Mitra = harga grup). Satu admin `mitra.verifikasi` + TOTP ulang + alasan + laporan per admin. **Wajib ditinjau ulang** bila F2-15 membuat harga Mitra < harga grup | non-angka |
| AU-02 | NPWP orang pribadi kini = NIK (PMK 112/2022), padahal area C tanpa NIK (F2-12) | Randy (+ hukum) | Usulan ubah F2-12: kumpulkan **NIB saja**, tanpa NPWP, sampai e-Faktur (F2-24) dibahas. Sampai diputuskan, kode mengikuti F2-12 tetapi NPWP **terenkripsi aplikasi** sebagai [PII] dan ditampilkan 4 digit terakhir | non-angka |
| AU-03 | MOQ grosir per produk (`moq_grosir`) di jalur Mitra/Franchise: apakah baris di bawah MOQ tetap mendapat harga level B2B? | Randy | **Aturan MOQ = keputusan Randy, agen tidak memutuskan (B2).** Bawaan bangun gagal tertutup: harga level B2B hanya bila konsumen pun bisa mendapatkannya untuk baris itu (`bolehGrup` atau `q ≥ moq_grosir`, §5.2). Angka MOQ = F2-22 | **aturan MOQ — TERBUKA** |
| AU-04 | Tagihan B2B belum lunas saat Mitra/outlet dicabut | Randy | **Dibatalkan** oleh job (saldo yang dipakai kembali). Yang lunas tetap diproses (C-2) | non-angka |
| AU-05 | Ajukan ulang setelah DICABUT | Randy | Diblokir sampai admin menekan "Izinkan ajukan ulang". Otomatis diizinkan bila alasan cabut = permintaan pemohon | non-angka |
| AU-06 | **Konflik DS-03 vs F2-17/C-4**: DS-03 (diputuskan 24 Des) menetapkan level promo = `jenis_pelanggan`, sehingga Mitra/Franchise di grup konsumen dan "Beli sendiri" mendapat promo level B2B, bukan promo konsumen. F2-17/C-4 menyebut mereka "anggota biasa". Amandemen DS-03 (level promo = level konteks jalur) atau pertahankan? | Randy | Agen tidak mengubah keputusan yang sudah ada. Kode tetap DS-03 sampai diamandemen. Usulan agen: amandemen ke level konteks (konsumen = `SATUAN`, B2B = level jalur) agar sejalan dengan C-4. **Wajib diputuskan sebelum Mitra pertama disetujui** di production (RT-09/T-089) | **konflik keputusan — TERBUKA** |
| AU-07 | Promo di jalur **B2B** | Randy | Mengikuti DS-03 dan CD-07: engine promo yang sama, `levelAkun` = jenis akun (= level jalur). Aturan tanpa level ikut berlaku. Pagar β tetap. Bila AU-06 mengamandemen DS-03 ke level konteks, hasil di jalur B2B tetap sama | non-angka (mengikuti DS-03) |
| AU-08 | Daftar pilihan "jenis usaha" | Randy | Warung kelontong, toko kelontong/minimarket independen, toko grosir/agen, usaha makanan & minuman, lainnya (isian bebas pendek) | non-angka |
| AU-09 | Kartu/detail untuk akun B2B menampilkan harga level B2B? | Randy | **Tidak**. Kartu = detail = harga konsumen yang sama untuk semua. Harga level hanya di keranjang/checkout B2B (K-38, P-28) | non-angka |
| AU-10 | Aktivasi FRANCHISE diblokir bila ada dampak ke konsumen? | Joseph | **Ya**: diblokir bila ada satuan jual yang berhenti tayang atau kehilangan harga grup karena K-42. Sel Franchise yang tidak valid saja tidak memblokir (fallback) | non-angka |
| AU-11 | Menautkan akun Mitra aktif ke outlet Franchise | Randy | Ditolak. Owner mencabut status Mitra dulu (alasan "beralih ke Franchise") | non-angka |
| AU-12 | Alamat antar pesanan B2B | Randy | Semua alamat milik akun yang ada di zona (bukan hanya alamat usaha). Drop point boleh | non-angka |
| AU-13 | E-wallet di jalur B2B | Randy | Tidak (bacaan harfiah F2-18: QRIS/VA). Saldo boleh | non-angka |
| AU-14 | Admin memverifikasi pengajuan dari akun dengan nomor HP yang sama dengan nomor HP admin itu | Joseph | Ditolak `VERIFIKASI_DIRI_SENDIRI` (HMAC nomor HP dibandingkan). Admin tanpa nomor HP tersimpan: pemeriksaan dilewati dan dicatat | non-angka |
| AU-15 | Angka: `mitra.min_order_rp` & MOQ per produk (F2-22), `franchise.min_order_rp` & harga/margin FRANCHISE (F2-34), `biaya_admin.pesanan_b2b` (F2-32) | Randy | — *diisi pemilik*. Kosong → jalur tidak tersedia / biaya tidak ditagih (RT-09) | **angka — diisi pemilik** |
| AU-16 | Masa simpan foto & data pengajuan DITOLAK/DITARIK/DICABUT (`MITRA_RETENSI_DITOLAK_HARI`) | Joseph (+ hukum) | — *diisi pemilik bersama hukum* (F2-35). Kosong → tidak dihapus otomatis + peringatan panel | **angka — diisi pemilik** |
| AU-17 | Mitra aktif boleh mengubah data usaha sendiri? | Randy | Tidak di Fase 2. Perubahan lewat CS: cabut (alasan permintaan pemohon) lalu ajukan ulang | non-angka |
| AU-18 | Batas teknis env: ukuran & piksel foto, umur foto sementara, jeda ajukan ulang, umur URL foto, batas laju pengajuan/unggah, timeout dry-run, umur maksimal dry-run, timeout penyimpanan | Joseph | — *diisi Joseph* (batas teknis, bukan angka bisnis). Kosong → rute terkait 503 | **angka teknis — diisi pemilik** |
| AU-19 | `franchise.aktif` dimatikan saat ada tagihan Franchise terbit belum lunas | Joseph | Tetap bisa dibayar (harga snapshot sudah lolos pagar). Tidak dibatalkan | non-angka |
| AU-20 | Kebijakan Privasi versi Fase 2 untuk data Mitra: perlu setuju ulang (`wajib_setuju_ulang`)? | Randy (+ hukum) | Ya bila kategori data baru ditambahkan ke kebijakan umum. Pemohon tetap menyetujui S&K Mitra terpisah | non-angka |
| AU-21 | Penyedia object storage region Indonesia | Joseph | Adapter S3-compatible. Codespaces: MinIO/disk lokal | tindakan manusia |
| AU-22 | Perlu level harga baru agar Mitra lebih murah dari grup (F2-15) | Randy | Agen tidak memutuskan. Desain `hargaBarisUsaha` memakai daftar kandidat level, jadi level baru cukup menambah kandidat + kolom; tidak mengubah jalur | **keputusan harga — TERBUKA** |
| AU-23 | Tier grup dimatikan admin untuk satu satuan (`bolehGrup = false`, P-21): apakah jalur Mitra/Franchise tetap mendapat harga level B2B untuk satuan itu? | Randy | **Keputusan harga, agen tidak memutuskan (B2).** Bawaan bangun gagal tertutup: tidak, kecuali MOQ grosir terpenuhi (sama dengan yang bisa didapat konsumen). v0.1 mengabaikan P-21; v0.2 memakai `bolehGrup` di gerbang konsumen | **keputusan harga — TERBUKA** |
| AU-24 | Dukungan foto HEIC dari iPhone (A8) | Joseph | Bawaan: tidak didukung (415); web meminta JPEG/PNG/WebP agar iOS mengonversi. Dukung HEIC hanya bila ADR memilih build libvips dengan dekoder HEVC berlisensi | non-angka (ADR) |

---

## 14. Nilai yang harus diisi (ringkas)

| Kunci | Jenis | Kosong berarti | Diisi |
|---|---|---|---|
| `mitra.pengajuan_aktif` | flag | pengajuan tidak tampil | owner |
| `mitra.min_order_rp` | angka bisnis | jalur Mitra tidak tersedia | owner (F2-22) |
| `franchise.aktif` | flag | level FRANCHISE nonaktif | owner + TOTP setelah dry-run |
| `franchise.min_order_rp` | angka bisnis | jalur Franchise tidak tersedia | owner (F2-34) |
| `biaya_admin.pesanan_b2b` | angka bisnis | tidak ditagih (konfirmasi RT-09) | owner (F2-32) |
| Sel harga FRANCHISE | angka bisnis | fallback Mitra → Satuan | owner (F2-34) |
| `MITRA_*`, `FRANCHISE_DRY_RUN_*`, `PENYIMPANAN_*` | env teknis | rute 503 | Joseph (AU-18) |
| `MITRA_KUNCI_ENKRIPSI`, kunci tanda tangan URL, kredensial penyimpanan | rahasia env | rute 503 | Joseph |
| `MITRA_RETENSI_DITOLAK_HARI` | env (hukum) | runtime: tidak dihapus otomatis; **production: rilis ditolak RT-09** (O4) | Joseph + hukum (AU-16) |
| Teks S&K Mitra, pemberitahuan, Kebijakan Privasi Fase 2 | hukum | flag pengajuan tidak bisa dinyalakan | konsultan |

---

## 15. Temuan terhadap kode (spec vs reality)

| # | Temuan | Severity | Bagian | Tindak lanjut |
|---|---|---|---|---|
| RC-1 | **Bukan bug kode.** `levelAkun` promo = `jenis_pelanggan` di jalur konsumen (`packages/db/src/repo/checkout.ts:507`, `pesanan-individu.ts:806`) menjalankan **DS-03** yang sudah diputuskan (`keputusan-terbuka.md` baris 433). Yang ada adalah **konflik keputusan** DS-03 vs F2-17/C-4: menyetujui Mitra mengubah promo konsumen akun itu | Tinggi (keputusan) | §6.1 S-5 | Eskalasi AU-06 ke Randy; kode tidak diubah sebelum amandemen; gerbang sebelum Mitra pertama disetujui |
| RC-2 | `promo()` di `pesanan-individu.ts:791` membaca `jenis_pelanggan` di luar transaksi terbit. Untuk jalur B2B, level wajib dibaca di bawah kunci `akun_usaha` | Sedang | §3.8 | T-083b |
| RC-3 | Lapis DB 0018 menolak *penulisan* sel Franchise yang melanggar pagar, tetapi perubahan modal tidak diblokir (sengaja, AH-01). Sel campuran PERSEN/RUPIAH bisa melanggar diam-diam, dan baru berdampak saat FRANCHISE aktif (K-42 menahan harga grup) | Tinggi | §7.2–§7.5 | T-084b |
| RC-4 | Belum ada penyimpanan berkas/object storage di kode | Sedang | §4.3 | T-082a (port + disk lokal), T-082d (S3) |
| RC-5 | `JENIS_LEGAL` dan CHECK `dokumen_legal_jenis` hanya S&K + Kebijakan Privasi | Rendah | §3.6 | T-082a |
| RC-6 | `invoice_jenis_pesanan` hanya GRUP/INDIVIDU. Spec sengaja memakai INDIVIDU + `jalur` agar picking/status/TTL tidak berubah | Info | §0 butir 2 | — |
| RC-7 | UK biaya admin berbasis `peserta_id`; invoice individu tidak punya peserta, sehingga biaya admin ganda tidak dicegah DB | Sedang | §3.6 | T-083b |
| RC-8 | `KonfigurasiHarga` statis (`KONFIGURASI_HARGA_BAWAAN`) dipakai di: `apps/api/src/server.ts` baris 288, 307, 344, 556 (`sumberDampakKatalog`), 592, 612; `apps/api/src/admin/rute.ts` baris 805, 820 (bawaan opsi); `apps/worker/src/main.ts` baris 194, 256, 260; `packages/domain/src/admin/katalog.ts:54` (hanya `kategoriTerlarang`, tidak terdampak `levelAktif` tetapi ikut dipindah agar satu sumber). `franchise.aktif` di DB butuh pembaca dinamis yang konsisten di semua titik itu | Tinggi | §7.4 | T-084b |
| RC-9 | `jenisHargaBaris` tidak menerima level; FRANCHISE tidak punya jalur pemakaian sama sekali | Info | §5.2 | T-083a |
| RC-10 | `anonimkan_akun` sudah di-replace T-075a (0038). T-082a wajib membangun di atas versi 0038 (bukan versi lama) dan mempertahankan urutan kunci lingkaran | Sedang | §3.6 | T-082a |
| RC-11 | `fase-2.md` D-2 meminta "panel & CSV membuka kolom Franchise", padahal T-037/T-038 sudah memilikinya | Info | §2 | catatan untuk PM |
| RC-12 | `pesanan-individu.ts` mengunci `alamat` FOR SHARE (baris 476–485) sebelum `slot_kirim`, tetapi komentar urutan kunci di baris 4–15 tidak menyebutnya | Rendah | §3.8 | T-083b memperbaiki komentar |
| RC-13 | `sidikCheckout` memuat `levelAkun`; di bawah DS-03 perubahan status usaha di tengah penerbitan grup memicu `CHECKOUT_BERUBAH` sekali | Rendah | §6.1 S-1 | AU-I-17 |

---

## 16. Pembagian task (satu PR = satu chunk)

Migrasi tiap PR mengambil nomor berikutnya di `main` saat merge. Semua di balik flag mati bawaan (F2-30).

| Chunk | Isi | Tergantung | Agen |
|---|---|---|---|
| **T-082a1** Skema & anonimisasi | `akun_usaha` + upsert bersyarat + trigger selaras (termasuk AFTER INSERT akun), `pengajuan_mitra`, `foto_pengajuan_mitra`, perluasan CHECK (legal SK_MITRA, antrean, outbox), izin `mitra.*`, kunci konfigurasi flag, `anonimkan_akun` di atas 0038 (reset `jenis_pelanggan`). Tes AU-U-15, AU-I-08 (a, b), AU-I-09, AU-I-44 | T-081 | Backend Architect |
| **T-082a2** Penyimpanan & foto | Port `PenyimpananBerkas`, adapter disk lokal (pagar production O8), unggah + endus + encode ulang (ADR A8), job sapu foto. Tes AU-U-16, AU-I-07, AU-I-07b. **Catatan dari review T-082a1 (O2/O3):** (1) foto yang diunggah bersamaan dengan hapus akun tidak boleh lolos dari `anonimkan_akun`: job sapu foto wajib juga menyapu foto milik akun `DIHAPUS` (berjalan sesudah `UPDATE akun` hapus akun commit), **atau** rute unggah mengambil advisory `akun-usaha:{akun}` lalu memeriksa `akun.status = 'AKTIF'` sebelum INSERT foto; (2) urutan kunci tetap **foto → outbox** (sama dengan `anonimkan_akun`: tandai `foto_pengajuan_mitra` lalu INSERT `outbox HAPUS_BERKAS`) di setiap jalur hapus foto (P2, sapu, retensi) | T-082a1 | Backend Architect |
| **T-082a3** Rute pemohon | Rute §8.1 pengajuan (P1–P3, GET), teks pemberitahuan, advisory `akun-usaha`. Tes AU-U-14, AU-U-17, AU-I-01..06 | T-082a2 | Backend Architect |
| **T-082b** Verifikasi admin | Rute admin §8.2 (mitra), tautan foto bertanda (`mitra.verifikasi` + `pii.lihat`), `dampak-cabut` (0/0 sampai T-083b), advisory `akun-usaha` + upsert bersyarat, `VERIFIKASI_DIRI_SENDIRI`, PUT konfigurasi flag. Promo tetap DS-03 (perubahan `levelAkun` hanya setelah AU-06 mengamandemen DS-03). Tes AU-I-10..17, AU-I-43 | T-082a3 | Backend Architect |
| **T-082c** UI pemohon & panel Mitra | Layar §9.1 (pengajuan/status) dan §9.2. E2E AU-E-01..03 | T-082b | Frontend Developer + Test Automation Engineer |
| **T-082d** Adapter object storage | Adapter S3-compatible (region Indonesia), tanda tangan URL, retensi §3.9; uji dengan MinIO di Codespaces | T-082a, AU-21 | DevOps Automator + Backend Architect |
| **T-083a** Domain harga jalur Mitra | `hargaBarisUsaha` (kandidat MITRA), `dasarMinimum`, `statusJalurUsaha`, kunci konfigurasi angka (`mitra.min_order_rp`, `biaya_admin.pesanan_b2b`) + PUT panel, daftar RT-09. Tes AU-U-01..04, 07..11 | T-082a | Backend Architect + API Tester |
| **T-083b0** Refactor akhiri tagihan individu | `akhiriTagihanIndividu` berparameter (§6.2), tanpa perubahan perilaku TTL; verifikasi A10. Tes AU-I-33 | T-082a1 | Payments & Billing Engineer |
| **T-083b** Repo & API pesanan Mitra | Kolom `jalur`/`min_order_snapshot_rp`, trigger `pesanan_usaha_sah`, UK biaya admin, rute `/api/pesanan-usaha/*`, urutan kunci §3.8 (+ tulis ke `pembayaran.md` §3, perbaiki komentar RC-12), job `b2b-batal-tagihan` + sambungan ke A4/F-3 + `dampak-cabut` nyata, tanpa COD. Tes AU-I-20..32 | T-083a, T-082b, T-083b0 | Backend Architect + Payments & Billing Engineer |
| **T-083c** UI checkout Pesanan Mitra | Keranjang/checkout §9.1 B2B. E2E AU-E-10..13 | T-083b | Frontend Developer + Test Automation Engineer |
| **T-084a** Outlet Franchise | `outlet_franchise`, izin `franchise.kelola`, rute buat/tautkan/cabut, `anonimkan_akun` + outlet. Tes AU-I-08 (bagian outlet), AU-I-40..41 | T-082a | Backend Architect |
| **T-084b** Dry-run, flag, levelAktif dinamis | `dryRunFranchise`, `dry_run_pagar_franchise`, aktivasi dengan hitung ulang, **RC-8** pembaca `bacaKonfigurasiHarga` di API & worker, job `pantau-pagar-franchise`, filter panel harga. Tes AU-U-13, 18, AU-I-50..55 | T-084a | Backend Architect + Pricing Analyst (review) |
| **T-084c** UI admin Franchise | Layar §9.3. E2E AU-E-20 | T-084b | Frontend Developer + Test Automation Engineer |
| **T-085a** Jalur pesanan Franchise | Kandidat FRANCHISE di `hargaBarisUsaha`, `franchise.min_order_rp`, syarat flag & outlet, label fallback; **matriks pagar 3 level** (perluasan T-044). Tes AU-U-05, 06, 08, 09 (perluasan), AU-I-54, 60..61 | T-083b, T-084b | Backend Architect + API Tester |
| **T-085b** UI Franchise + E2E pagar 3 level | Checkout Franchise. E2E AU-E-30 | T-085a, T-083c | Frontend Developer + Test Automation Engineer |

Referensi "T-082a" di bagian lain dokumen ini = gabungan T-082a1–a3 (kolom PR tes: `082a` dipetakan seperti di tabel di atas). Jalur kritis: T-082a1 → T-082a2 → T-082a3 → T-082b → T-083a → T-083b0 → T-083b → T-085a. T-084a/b bisa paralel setelah T-082a1. Tes inventaris akses (AU-I-62) ikut di setiap PR yang menambah rute.

---

## 17. Asumsi

| # | Asumsi | Diverifikasi di | Risiko bila salah |
|---|---|---|---|
| A1 | `admin.nomor_hp_e164` masih terisi untuk admin (faktor pertama saat ini kata sandi, A-01) | Belum (T-004 §3.3 menyebut kolom ada) | AU-14 tidak efektif; pemeriksaan dilewati dan dicatat |
| A2 | `tentukanZona(lokasi, daftarZona)` dapat dipanggil untuk titik usaha tanpa `alamat` tersimpan | Ya: fungsi murni di `zona.ts` baris 71 (repo perlu memuat daftar zona aktif) | — |
| A3 | Jalur batal TTL bisa dipanggil untuk satu invoice dengan alasan lain tanpa menyalin logika | Belum (`ttl-tagihan.ts`) | T-083b perlu refactor kecil |
| A4 | `levelAktif` sudah masuk `idVersiHarga` | Ya: `hitung.ts` baris 719, 755 | — |
| A5 | Lapis DB 0018 memeriksa urutan untuk FRANCHISE saat tulis | Ya: `0018_pagar_harga_t037.sql` §b | — |
| A6 | `baris_invoice.level_harga` menerima FRANCHISE | Ya: CHECK `baris_level_harga` (0003) | — |
| A7 | Promo `aturan.level` dibandingkan dengan `levelAkun` | Ya: `promo/evaluasi.ts` baris 75, 128 | — |
| A8 | Pustaka dekode gambar di server (mis. sharp/libvips) boleh ditambahkan sebagai dependensi, dan HEIC tidak didukung (build prebuilt tanpa dekoder HEVC) | Belum: ADR kecil di T-082a2 memutuskan pustaka + HEIC (AU-24) | Tanpa pustaka, encode ulang & pembuangan EXIF tidak bisa; tanpa keputusan HEIC, pengguna iPhone yang mengunggah lewat jalur non-browser gagal 415 |
| A9 | `pg-boss` yang ada dapat menjadwalkan job sapu/retensi/pantau | Ya: `apps/worker` | — |
| A10 | Jalur bayar terlambat (pembayaran.md §6.3, webhook & rekonsiliasi) memperlakukan invoice `DIBATALKAN` sama dengan `KEDALUWARSA` | Belum: diverifikasi di T-083b0 (AU-I-33) | Pembayaran setelah batal karena cabut bisa tidak masuk saldo; T-083b0 wajib memperluas jalur itu |

---

## 18. Log audit spec vs kode

| Tanggal | Temuan | Tindakan |
|---|---|---|
| 2026-12-29 | Spec awal; RC-1..RC-11 dari pembacaan kode `main` 52a1ca0 | v0.1 |
| 2026-12-29 | Reality Checker: PERLU PERBAIKAN (B1–B6 memblokir, O1–O9 opsional, Q1/Q3) | — |
| 2026-12-30 | v0.2: RC-1 ditulis ulang sebagai konflik DS-03 vs F2-17 (AU-06, gerbang sebelum Mitra pertama); `hargaBarisUsaha` dengan gerbang konsumen `bolehGrup`/MOQ gagal tertutup + AU-03/AU-23; `anonimkan_akun` mereset `jenis_pelanggan` dan `dicabut_oleh` boleh NULL untuk `AKUN_DIHAPUS`; advisory `akun-usaha:{akun}` + upsert bersyarat; status invoice `DITERBITKAN`; refactor `akhiriTagihanIndividu` di T-083b0, A4/F-3 tanpa enqueue sampai T-083b; O1–O9; RC-12/RC-13 | v0.2 |
| 2026-12-30 | Reality Checker menutup B1–B6; sisa N1 + silang-periksa T-086 | — |
| 2026-12-30 | v0.3: `pagarUlang` hanya menolak sel `valid=true` dalam pelanggaran aktif-aktif (K-42 = fallback Hs, AU-U-08b, AU-I-28b); §0 butir 3 "gerbang grosir konsumen terbuka", jaminan tidak lebih murah dari konsumen hanya untuk MITRA; `pesanan_usaha_sah` menegakkan TEMPO ⇒ jalur B2B; `akhiriTagihanIndividu` DILEWATI untuk TEMPO; catatan T-088a `dampak-cabut` & `anonimkan_akun` | v0.3 |
| 2027-01-02 | **Erratum (dari implementasi T-082a1):** §3.6 `anonimkan_akun` menulis "pengajuan hidup → `DITARIK`", bertentangan dengan mesin status §4.1 untuk `DIVERIFIKASI`. Yang berlaku: `AJUAN`/`PERLU_PERBAIKAN` → `DITARIK`; `DIVERIFIKASI` → `DICABUT` (status usaha ikut dicabut, `akun_usaha.alasan_cabut = 'AKUN_DIHAPUS'`). Diuji AU-I-08 (b) | Dicatat |
| — | Review ulang Reality Checker | Menunggu |
