# Peta Flow Pembayaran & COD — NEKAT Fase 1

| Atribut | Nilai |
|---|---|
| Task | T-005 |
| Versi | 0.2 — Draf (perbaikan review Code Reviewer: bayar terlambat `LUNAS_TERLAMBAT`, COD di luar job TTL, kunci refund deterministik, W5b, kontrak COD) |
| Tanggal | 26 Nov 2026 |
| Penyusun | Workflow Architect (squad Produk & flow, pemilik: Randy) bersama Payments & Billing Engineer |
| Status | Draf, menunggu review + Reality Checker setelah T-021/T-029/T-030/T-034 dibangun |
| Sumber wajib | `project-specs/keputusan.md` §2, §9, §11–§14, dan §15 (di branch `keputusan/2026-11-26-gabungan`: K-39, K-40, K-45, P-18) |
| Diselaraskan dengan | `docs/flow/group-order.md` v0.6 (B-05, B-06, B-10, B-11, B-15, §7, §8), `docs/spec/T-004-model-data.md` §3.9–§3.11, §3.14, `docs/adr/0001-tech-stack.md` §3.2, §4.2, skema `packages/db/src/skema/{invoice,saldo,ongkir-promo-cod,grup}.ts` |
| Dipakai oleh | T-010, T-011, T-021, T-029, T-030, T-033, T-034, T-042, T-043, T-044 |

Dokumen ini menetapkan **perilaku wajib**, bukan cara implementasi. Tidak ada angka harga, margin, tarif, biaya admin, atau fee gateway.
Angka yang muncul hanya angka keputusan (60 menit F-26, Rp500.000 COD §2, 3 minggu §2, 5 menit K-39) dan semuanya dibaca dari konfigurasi.
Hal yang belum diputuskan diberi **DEFAULT SEMENTARA** dan ID di §16.

---

## 1. Ringkasan & cakupan

Semua uang pembeli masuk lewat **Xendit** (bayar di muka, §2/§9) atau **saldo** (= loyalty point, 1 poin = Rp1, K-13/G-06).
Semua refund & selisih **selalu** masuk saldo akun pembayar (F-03); tidak ada refund ke metode asal (ADR §4.2).
**COD** hanya untuk pesanan individu ("Beli sendiri", F-27) oleh akun yang lolos KPI 3 minggu berturut-turut, maksimal Rp500.000 per pesanan (§2, K-31).

**Dalam cakupan**: status invoice & pembayaran; alur QRIS / VA / e-wallet; webhook; kedaluwarsa; refund & selisih → saldo; pemakaian saldo di checkout; COD (kelayakan, batas, cabut otomatis/manual).

**Di luar cakupan** (dirujuk saja): engine harga & rumus kredit (`engine-harga.md`), mesin status grup (`group-order.md` §3–§4), pencairan saldo (G-06/K-34, dikunci `pencairan.aktif=false` sampai H5), alur pesanan individu end-to-end selain pembayaran (**spec belum ada — lihat §15 T-5**), template WA (T-010).

### 1.1 Istilah

| Istilah | Arti |
|---|---|
| Invoice / tagihan | Baris `invoice`. Satu per akun (`SENDIRI`), satu gabungan (`HOST`, K-17/K-37), atau satu per pesanan individu. Ongkir masuk tagihan yang sama (K-25) |
| Pembayaran | Baris `pembayaran`: satu upaya bayar ke Xendit untuk `invoice.sisa_bayar_rp`. `pembayaran.id` = `external_id` Xendit |
| Pembayar | `invoice.pembayar_akun_id`: akun sendiri, atau host bila `HOST` (G-06b). Penerima semua kredit atas invoice itu |
| TTL | `invoice.kedaluwarsa_pada` = `diterbitkan_pada` + `invoice.ttl_menit` (60, F-26, K-07); gabungan = kedaluwarsa tertua (K-37) |
| `paid_at` | Waktu bayar dari Xendit (`pembayaran.paid_at_gateway`) = **basis keterlambatan** (F-11); `webhook_diterima_pada` tetap disimpan |
| Pesanan individu | Pesanan "Beli sendiri" di luar grup (F-27), harga satuan. Satu-satunya jenis yang boleh COD (K-31) |

---

## 2. Aktor

| Aktor | Peran |
|---|---|
| Pembeli / host (USR) | Memilih metode, memakai saldo, membayar. Host memilih `SENDIRI`/`HOST` (G-07) |
| FE (PWA) | Menampilkan tagihan, instruksi bayar, hitung mundur. Halaman "kembali dari pembayaran" **bukan** bukti bayar (ADR §4.2.6) |
| GE (domain grup/pesanan) | Menerbitkan invoice, menerima event lunas/kedaluwarsa, menjalankan transisi grup/peserta |
| PAY (T-029/T-030) | Port `PaymentGateway` (`XenditGateway` / `FakeGateway`), endpoint webhook, rekonsiliasi |
| SAL (T-021) | Ledger saldo: satu-satunya jalan mengubah `akun_saldo` |
| COD (T-034) | Status kelayakan, cek batas, cabut manual; job mingguan T-042 |
| JOB | Job TTL `ttl:{invoice_id}`, rekonsiliasi, evaluasi KPI COD (T-010/T-042) |
| ADM | Admin login TOTP (H9): tinjauan, cabut COD, konfirmasi tunai COD, lepas dana ditahan |
| Xendit | Gateway QRIS / VA / e-wallet (mode test di non-production, live di production) |

---

## 3. Invarian uang (wajib, berlaku di semua cabang)

1. **Nominal selalu dari server**: rupiah integer, tanpa pembulatan (H6); klien tidak pernah mengirim harga/nominal/saldo (group-order §8.1). `akun_id` & saldo yang didebit selalu dari sesi (host pada `HOST`).
2. **Saldo tidak pernah negatif**: `akun_saldo.saldo_rp >= 0` dan `ledger_saldo.saldo_sesudah_rp >= 0` (CHECK DB). Tidak ada mekanisme "utang" ke pembeli. **Pengecualian tercatat (T-086/T-087):** piutang tempo B2B dicatat di ledger piutang terpisah (`jurnal_piutang`/`entri_piutang`/`piutang_tempo`, double-entry); saldo tetap ≥ 0 dan tidak pernah menjadi utang. Tempo belum aktif (`tempo.aktif` mati) sampai gerbang T-086 §10.5 dan keputusan manusia di `keputusan.md` §2.
3. **Ledger ditulis di transaksi yang sama** dengan perubahan status penyebabnya; **tidak pernah lewat outbox**. Gagal tulis ledger = rollback seluruh transaksi.
4. **Idempoten**: setiap entri ledger punya `kunci_idempotensi` unik (§8.2); entri ganda ditolak constraint dan dianggap **sukses**.
5. **Urutan kunci** (ADR §3.2): grup → `slot_kirim` (FOR SHARE) → stok SKU → kunci advisory `(akun, slot)` → peserta → invoice → pembayaran → `akun` (FOR SHARE) → `akun_saldo` (terakhir). `slot_kirim` dan kunci advisory ditambahkan T-022a (cek slot DIBUKA/cut-off di dalam kunci; U-03 maks 1 grup per akun per slot, `pg_advisory_xact_lock` atas `grup-akun-slot:{akun}:{slot}`); transaksi yang tidak memerlukannya melewatinya tanpa mengubah urutan sisanya. Buat grup (belum ada baris grup) mulai dari `slot_kirim`. **Transaksi yang mengubah slot** (tutup/batal/pindah slot, F-21, job cut-off) wajib mengunci grup-grup di slot itu lebih dulu (urut `grup_id`) lalu `slot_kirim`, **atau** tidak memegang kunci slot saat mengunci grup. Pesanan individu: invoice → pembayaran → `akun` (FOR SHARE) → `akun_saldo`. **Posisi `status_cod` (T-034):** dikunci SETELAH `akun` (FOR SHARE) dan SEBELUM `akun_saldo` — FOR SHARE saat cek kelayakan COD di transaksi penerbitan (`cekKelayakanCodDalamTx`), FOR UPDATE saat cabut manual dan evaluasi mingguan T-042. **Posisi promo (T-032, keputusan lintas branch):** `aturan_diskon`/`aturan_gratis_ongkir` (FOR UPDATE) lalu `pemakaian_promo` dikunci SETELAH invoice/pembayaran dan SEBELUM `akun` (FOR SHARE) / `akun_saldo`; trigger status invoice (0013) mengikuti urutan yang sama (invoice → pemakaian → aturan). Konsekuensi: penerbitan tagihan (T-033) mereservasi promo SEBELUM debit saldo; job kedaluwarsa (J-01) meng-UPDATE status invoice sebelum `kunciLedgerBatch`. `akun` FOR SHARE (T-021) menahan pembekuan akun sampai transaksi ledger selesai; transaksi yang meng-UPDATE `akun` tidak boleh sudah memegang `akun_saldo`. Banyak invoice/akun dalam satu transaksi (grup batal, cut-off): kunci semuanya di awal, urut id (`kunciLedgerBatch`). **Posisi T-023 (job cut-off J-05)**: transaksi per grup = `grup` FOR UPDATE → `slot_kirim` FOR SHARE → `reservasi_stok` grup (posisi "stok SKU", urut id) → (bila membawa harga cut-off: `satuan_jual` lalu `modal_satuan_jual` lalu `modal_timpaan` aktif FOR SHARE, urut `satuan_jual_id` — T-054/T-055, posisi yang sama dengan checkout `cekModalTerkiniBaris`; modal efektif ≠ modal yang dipakai port harga → `BUTUH_EKSTERNAL`, diulang putaran berikutnya; berlaku juga untuk G7 lepas tahanan T-039) → `peserta_grup` FOR UPDATE (urut id) → `kunciLedgerBatch` (semua invoice grup → `akun` FOR SHARE → `akun_saldo`, urut id); `baris_invoice` ditulis setelah invoice terkunci. Penulis modal (admin harga T-037: `produk` → `satuan_jual` FOR UPDATE → modal/timpaan; impor T-038: `produk` → `satuan_jual` FOR UPDATE, urut id; sinkron Gudang T-059: `satuan_jual` FOR NO KEY UPDATE semua target dalam satu pernyataan, urut id global, lalu upsert `modal_satuan_jual`) tidak pernah mengunci grup/slot/reservasi/peserta/invoice/saldo, jadi tidak ada siklus kunci dengan transaksi grup. **Posisi modal (T-055):** setiap pembaca modal efektif di dalam kunci (checkout grup, pesanan individu, cut-off J-05, G7) mengunci `satuan_jual` FOR SHARE (urut id) SEBELUM `modal_satuan_jual`/`modal_timpaan` (`bacaModalEfektifTerkunci`), sesudah stok SKU dan sebelum peserta/invoice. Alasan: penulis mencabut timpaan lama lalu menyisipkan yang baru di bawah `satuan_jual` FOR UPDATE; tanpa kunci `satuan_jual`, pembaca READ COMMITTED yang menunggu baris timpaan lama tidak melihat baris baru dan jatuh ke modal satuan yang basi. Pembaca & penulis sama-sama mengunci `satuan_jual` urut id → tanpa siklus. Tutup slot = semua `grup` slot FOR UPDATE (urut id) → `slot_kirim` FOR UPDATE → `job_run` (`docs/spec/T-023-cutoff-grup.md` §4). **Posisi stok keluar picking (T-066, mode `INVENTORY_SOURCE=local`):** transaksi `tandaiTerkirim` picking grup = `grup` FOR UPDATE → outbox → `stok_lokasi` FOR UPDATE (urut `gudang_id, sku_id`; posisi "stok SKU") → peserta/paket; picking individu = `slot_kirim` pesanan FOR KEY SHARE (T-063, termasuk loop baca ulang) → `stok_lokasi` FOR UPDATE (urut) → `reservasi_stok` invoice FOR UPDATE → invoice FOR SHARE → outbox → paket. `tersedia` dikurangi unit yang dipicking hanya bila transisi (grup `HARGA_TERKUNCI → DIPROSES` / reservasi `AKTIF → TERPAKAI`) terjadi di transaksi itu → replay tidak mengurangi dua kali; kekurangan dijepit ke 0 + `log_audit` `STOK_NEGATIF`. Checkout & pesanan individu (mode lokal) mengurangkan juga unit teralokasi grup `HARGA_TERKUNCI` yang belum dipicking. Cut-off J-05 mode lokal membaca `tersedia` + klaim grup lain dalam satu pernyataan (tanpa kunci baru; konfirmasi = batas atas). Rincian: `docs/spec/T-009-kontrak-inventory-source.md` §9.1. Mode Gudang tidak berubah. **Posisi minta batal anggota (T-067, AG-09):** grup FOR UPDATE → slot grup FOR SHARE → `reservasi_stok` baris peserta FOR UPDATE (urut id; posisi "stok SKU") → `peserta_grup` FOR UPDATE → `kunciLedgerBatch` (invoice → akun FOR SHARE → `akun_saldo`) → `outbox` PICKING grup FOR UPDATE (penanda picking `tandaiTerkirim` mengunci grup lebih dulu; klaim/jadwal ulang tidak memegang kunci lain). **Posisi `alamat` (T-052a):** kunci daun — transaksi grup (buat/gabung/ubah tujuan) membaca alamat FOR SHARE di posisinya sekarang (`selesaikanTujuan`, setelah kunci grup/slot/peserta), dan transaksi hapus alamat HANYA mengunci `alamat` FOR UPDATE (peserta/grup dibaca tanpa kunci), sehingga tidak ada siklus. **Posisi lokasi (T-078a, ADR-0002 §5, spec T-077 §4):** sinkron lokasi (CLI) = advisory `7015002` → SEMUA `zona` FOR NO KEY UPDATE (urut id) → `drop_point` FOR NO KEY UPDATE (urut id) → `gudang` FOR NO KEY UPDATE (urut id) → baca ulang pemakaian Z-03 → UPDATE/INSERT → DELETE HANYA untuk baris yang tidak dipakai (bukan konflik pemakaian) DAN tidak dirujuk baris mana pun (cek tanpa kunci pada semua tabel perujuk dari katalog FK), di savepoint dengan `lock_timeout` teknis (waktu habis / FK 23503 → baris dinonaktifkan) → naikkan `konfigurasi['lokasi.versi_sinkron']`. Koreksi T-078a putaran 1: pemeriksaan FK `ON DELETE RESTRICT` pada DELETE mengambil FOR KEY SHARE pada baris perujuk (mis. `grup`), sehingga DELETE gudang/zona yang masih dirujuk bisa membentuk siklus dengan gabung/ubah keranjang/pindah slot yang memegang `grup` FOR UPDATE dan menunggu `gudang` FOR SHARE (40P01 direproduksi) — karena itu baris berperujuk tidak pernah dicoba dihapus, dan transaksi mutasi grup diulang pada 40P01/40001 (batas sama dengan penerbitan) sebagai jaring pengaman. Di luar DELETE, sinkron TIDAK PERNAH mengambil FOR UPDATE pada baris yang sudah ada (FOR KEY SHARE dari pemeriksaan FK INSERT grup/peserta/pesanan/paket cocok dengan FOR NO KEY UPDATE) dan tidak pernah mengunci slot, grup, reservasi, peserta, invoice, atau saldo. Admin ubah ongkir minimum zona memakai `zona` FOR NO KEY UPDATE. Pembaca gudang penerima zona: `buatGrup` = `slot_kirim` FOR SHARE → `zona` FOR SHARE → `gudang` FOR SHARE (cek `aktif`; `zona.gudang_id` dibaca di bawah kunci zona, tanpa baca ulang) → `selesaikanTujuan` (alamat FOR SHARE; drop point TANPA kunci) → advisory `(akun, slot)` → insert grup/peserta → `akun` FOR SHARE; pesanan individu = advisory `(akun, kunci)` → [alamat FOR SHARE, kunci daun] → `slot_kirim` FOR SHARE → `zona` FOR SHARE → `gudang` FOR SHARE → stok → modal → … Transaksi berbasis grup yang menerima pesanan baru (gabung, ubah keranjang, terbit tagihan manual K-22 / otomatis K-39, pindah slot host) = `grup` FOR UPDATE → `slot_kirim` FOR SHARE (kedua slot urut id untuk pindah) → `gudang` FOR SHARE (`grup.gudang_id`, tanpa zona) → stok / advisory → …; gudang nonaktif → 409 `GUDANG_NONAKTIF` (ubah keranjang: hanya penambahan). Cut-off J-05, picking diterima (INSERT paket), status paket, COD, dan daftar antar TIDAK mengunci zona/gudang (gudang nonaktif tetap menyelesaikan pekerjaan yang menempel). **Aturan tetap:** transaksi grup/pesanan tidak pernah mengambil FOR SHARE/UPDATE pada `drop_point` (dibaca tanpa kunci, hanya FOR KEY SHARE lewat FK) — gabung memegang `gudang` FOR SHARE tanpa zona, sehingga kunci baris `drop_point` di sana bisa saling menunggu dengan sinkron yang memegang `drop_point` FOR NO KEY UPDATE sambil menunggu `gudang`; dijaga tes `kunci-drop-point.test.ts`. **Posisi lingkaran (T-075a, spec T-074 §3.6/§3.8):** `lingkaran` SELALU kunci pertama di setiap transaksi yang menyentuhnya. Jawab tawaran / keluar / ganti nama (WF-2/WF-4) = `lingkaran` FOR UPDATE → kunci advisory `lingkaran-akun:{akun sesi}` ("Ya" & "Tidak"; menserialkan hitungan Σ lingkaran dimiliki + SETUJU agar `LINGKARAN_MAKS_PER_AKUN` tepat) → `akun` sesi FOR SHARE ("Ya" & "Tidak": FK hanya KEY SHARE, kompatibel dengan NO KEY UPDATE `anonimkan_akun`; tanpa kunci ini baris anggota bisa bertahan untuk akun DIHAPUS; akun DIHAPUS → 404) → baris `anggota_lingkaran` → `undangan_grup` (daun). Simpan (WF-1, belum ada lingkaran) = `grup` FOR UPDATE → advisory `lingkaran-akun` → `akun` FOR SHARE → insert `lingkaran` → `grup_lingkaran`. Pemilik keluar (WF-4) = `lingkaran` FOR UPDATE → `akun` kandidat pewaris FOR SHARE (satu per satu, urut `disetujui_pada`, `akun_id`) TANPA mengunci baris `anggota_lingkaran` lebih dulu; status & baris anggota dibaca ulang setelah kunci. **Hapus akun:** `anonimkan_akun()` = advisory global `anonimkan_akun` (menserialkan semua hapus akun; tidak diambil rute mana pun) → `lingkaran` milik akun FOR UPDATE (urut id) → `UPDATE akun` → trigger `lingkaran_akun_dihapus` (hapus anggota & undangan akun itu, lalu pewaris = prosedur WF-4 yang sama, atau DELETE lingkaran). **Kewajiban:** setiap jalur BARU yang menandai `akun.status = 'DIHAPUS'` WAJIB lewat `anonimkan_akun()` atau mengikuti urutan yang sama (advisory → lingkaran milik akun → akun); tanpa itu jalur lingkaran yang memegang `lingkaran` lalu meminta `akun` FOR SHARE bisa deadlock. 40P01 di rute lingkaran tetap dipetakan ke 503 `LINGKARAN_SIBUK` hanya sebagai jaring pengaman (LB-I-52, LB-I-53, LB-I-36/37). Belanja Bareng lagi (WF-3, T-075b): `lingkaran` FOR UPDATE → (idempotensi, syarat pemilik, zona, pilih slot: dibaca tanpa kunci; kapasitas CD-06 dihitung tanpa advisory `slot-kapasitas`) → inti buat grup T-022a `buatGrupDalamTx` di transaksi yang sama (`slot_kirim` FOR SHARE → `zona` FOR SHARE → `gudang` FOR SHARE (T-078a) → `alamat` FOR SHARE (daun) → advisory `grup-akun-slot` → insert grup & peserta host → `akun` host FOR SHARE) → `grup_lingkaran` → `akun` calon penerima FOR SHARE dalam SATU pernyataan urut id, lalu status & keanggotaan dibaca ulang → `undangan_grup` (daun, hanya baris grup baru). Hapus akun calon tidak menunggu apa pun yang dipegang WF-3 (calon bukan pemilik lingkaran), jadi tanpa siklus (LB-I-38, LB-I-54). **Undangan (WF-5, T-075b):** terima = gabung T-022a tanpa perubahan urutan (termasuk `gudang` FOR SHARE T-078a); `undangan_grup` → `DITERIMA` sebagai kunci DAUN paling akhir (sesudah peserta, akun, keranjang, cache grup); gabung tidak mengunci `lingkaran`. Tolak undangan HANYA mengunci baris `undangan_grup` milik sesi (grup/slot/peserta dibaca tanpa kunci). Keluar lingkaran (WF-2) memegang `lingkaran` lalu baris `undangan_grup`, tidak pernah `grup`; jadi tidak ada siklus dengan gabung. **Posisi tempo (T-087/T-088a, spec T-086 §5):** kunci tempo berada SETELAH `akun` (FOR SHARE) dan `status_cod`, SEBELUM `akun_saldo`: … invoice → pembayaran → [antrean_tinjauan → pengajuan_*] → admin (FOR SHARE) → `akun` (FOR SHARE) → [`status_cod`] → advisory `tempo-plafon` (HANYA checkout tempo & persetujuan limit) → `akun_tempo` (FOR SHARE: checkout B2B bayar di muka; FOR UPDATE: semua penulis tempo) → `piutang_tempo` (FOR UPDATE, di dalam fungsi `posting_jurnal_piutang`; `jurnal_piutang`/`entri_piutang` = daun, insert saja) → `akun_saldo` (terakhir). Fungsi posting sendiri mengambil invoice FOR UPDATE (no-op bila sudah dipegang), pembayaran FOR SHARE, `akun` FOR SHARE, lalu `piutang_tempo` FOR UPDATE. Aturan tetap: tidak ada transaksi tempo yang meng-UPDATE `akun`; `akun_tempo` tidak pernah dikunci oleh transaksi yang sudah memegang `akun_saldo`; trigger `akun_dihapus_tanpa_piutang` (BEFORE UPDATE `akun`, berjalan di bawah kunci baris akun) menolak hapus akun selama ada piutang TERBUKA dan posting TERBIT membaca `akun` FOR SHARE, sehingga hapus akun ∥ checkout tempo tidak pernah menghasilkan akun DIHAPUS berpiutang. Rincian per transaksi: T-086 §5.
6. **Status hanya maju** lewat update bersyarat (`WHERE status = <asal>`); event mundur diabaikan dan dicatat.
7. **Webhook bukan kebenaran**: status bayar dikonfirmasi lewat GET ke Xendit memakai ID yang tersimpan di DB (ADR §4.2.2, CWE-345).
8. **Rahasia** hanya dari environment variable: `XENDIT_SECRET_KEY`, `XENDIT_CALLBACK_TOKEN` (`.env.example`). Tidak pernah di kode, DB, log, atau dokumen. Pagar start-up: production menolak kunci test, non-production menolak kunci live; token callback test dan live terpisah (FP-02).
9. **Tidak ada tagihan tambahan** setelah tagihan terbit (P-19); semua penyesuaian ke arah pembeli berupa kredit saldo.
10. **Tidak bisa batal setelah bayar** (K-40/F-07). Dana kembali ke saldo hanya bila grup batal / stok habis (dan jalur turunan yang sudah diputuskan: F-13 DITAHAN dibatalkan, F-21 slot batal).

---

## 4. Mesin status

### 4.1 Invoice (`invoice.status`)

```mermaid
stateDiagram-v2
    [*] --> DITERBITKAN: tagihan terbit (grup K-22 / pesanan individu) + debit saldo bila dipakai
    [*] --> LUNAS: saldo menutup penuh (sisa_bayar_rp = 0)
    DITERBITKAN --> LUNAS: pembayaran LUNAS (paid_at ≤ kedaluwarsa_pada) / COD tunai dikonfirmasi admin
    DITERBITKAN --> KEDALUWARSA: TTL habis, GET Xendit = belum bayar
    DITERBITKAN --> DIBATALKAN: grup batal sebelum lunas / admin / COD ditolak-gagal antar
    DITERBITKAN --> DIGANTI: host memilih bayar semua (invoice gabungan, K-17)
    LUNAS --> LUNAS: grup batal / stok habis / selisih cut-off (status TETAP, dana lewat ledger REFUND/SELISIH_HARGA, K-45)
    KEDALUWARSA --> [*]
    DIBATALKAN --> [*]
    DIGANTI --> [*]
    LUNAS --> [*]
```

| # | Asal | Pemicu | Guard | Aksi (satu transaksi kecuali disebut) | Tujuan |
|---|---|---|---|---|---|
| I1 | — | Terbit, `sisa_bayar_rp > 0` | Guard penerbit (group-order G2 / checkout individu) | Snapshot baris (K-15); `saldo_dipakai_rp` → ledger `PAKAI_CHECKOUT` `debit:{invoice_id}`; job `ttl:{invoice_id}`. Setelah commit: PAY `buatPembayaran` | DITERBITKAN |
| I2 | — | Terbit, `sisa_bayar_rp = 0` | Saldo ≥ total di dalam kunci `akun_saldo` | Ledger `PAKAI_CHECKOUT`; `lunas_pada` = waktu debit; tanpa Xendit; event `TagihanLunas` | LUNAS |
| I3 | DITERBITKAN | `PembayaranLunas` (§6) | Pembayaran cocok (nominal, mata uang, `external_id`); `paid_at ≤ kedaluwarsa_pada`; grup/peserta masih menerima pembayaran (group-order A4) | `lunas_pada = paid_at`; peserta → LUNAS; evaluasi syarat grup | LUNAS |
| I4 | DITERBITKAN | Job TTL (§7) | Invoice **bukan COD**; GET Xendit = belum bayar; invoice belum LUNAS di dalam kunci | Ledger `SALDO_BALIK` `saldo-balik:{invoice_id}` (bila `saldo_dipakai_rp > 0`); lepas reservasi; peserta → DIKELUARKAN (K-12); setelah commit: PAY `kedaluwarsakan` | KEDALUWARSA |
| I5 | DITERBITKAN | Grup batal / admin batal / COD gagal | Alasan tercatat | Seperti I4 (`SALDO_BALIK`); setelah commit: outbox `BATAL_PEMBAYARAN_XENDIT` | DIBATALKAN |
| I6 | DITERBITKAN | Host "Saya bayar semua" | Lihat K-48 | Invoice lama → DIGANTI, `SALDO_BALIK` saldo anggota, invoice gabungan terbit (I1/I2) atas host dengan kedaluwarsa tertua (K-37); setelah commit: batalkan pembayaran lama | DIGANTI |
| I7 | LUNAS | Grup batal / stok habis baris (K-29) / selisih cut-off / slot batal (F-21) | — | **Status tidak berubah** (K-45). Ledger kredit ke pembayar (§8) | LUNAS |

### 4.2 Pembayaran (`pembayaran.status`)

```mermaid
stateDiagram-v2
    [*] --> MENUNGGU: baris dibuat sebelum panggilan Xendit (xendit_ref NULL sampai sukses)
    MENUNGGU --> LUNAS: GET Xendit PAID, cocok, invoice menerima pembayaran (I3)
    MENUNGGU --> LUNAS_TERLAMBAT: GET Xendit PAID, cocok, invoice TIDAK menerima pembayaran
    MENUNGGU --> NOMINAL_TIDAK_COCOK: GET Xendit PAID, nominal/mata uang beda
    MENUNGGU --> KEDALUWARSA: TTL habis / invoice dibatalkan / DIGANTI / ganti metode
    MENUNGGU --> GAGAL: Xendit menolak permanen (e-wallet ditolak, METODE_TIDAK_DIDUKUNG, NOMINAL_DI_BAWAH_MINIMUM)
    KEDALUWARSA --> LUNAS_TERLAMBAT: GET Xendit PAID setelah ditutup NEKAT
    GAGAL --> LUNAS_TERLAMBAT: GET Xendit PAID setelah dinyatakan gagal
    GAGAL --> [*]: pembeli boleh membuat pembayaran baru selama invoice DITERBITKAN
    LUNAS --> [*]
    LUNAS_TERLAMBAT --> [*]: ledger BAYAR_TERLAMBAT (§6.3)
    KEDALUWARSA --> [*]
    NOMINAL_TIDAK_COCOK --> LUNAS: tutup tagihan TERIMA_NOMINAL DISETUJUI admin kedua (T-065)
    NOMINAL_TIDAK_COCOK --> LUNAS_TERLAMBAT: tutup tagihan KEMBALIKAN_KE_SALDO DISETUJUI admin kedua (T-065)
    NOMINAL_TIDAK_COCOK --> [*]: antrean_tinjauan (K-58) sampai diputus
```

Aturan:
- Maksimal **satu** pembayaran `MENUNGGU`/`LUNAS` per invoice (`pembayaran_satu_hidup_uk`: `UK (invoice_id) WHERE status IN ('MENUNGGU','LUNAS')`).
- **`LUNAS_TERLAMBAT`** (status baru, **perlu migrasi**: tambah ke `STATUS_PEMBAYARAN`; sengaja **di luar** partial UK) = uang diterima Xendit tetapi tidak melunasi invoice. Dipakai untuk: invoice KEDALUWARSA/DIBATALKAN/DIGANTI, `paid_at > kedaluwarsa_pada`, grup tidak lagi menerima pembayaran, pembayaran lama (KEDALUWARSA/GAGAL) yang tetap terbayar, dan pembayaran lama yang terbayar padahal invoice **sudah LUNAS lewat pembayaran lain**. `paid_at_gateway` & `webhook_diterima_pada` tetap diisi. Tidak pernah ada transisi KEDALUWARSA/GAGAL → LUNAS (status mundur, melanggar UK → rollback → 5xx berulang).
- `kunci_idempotensi` = `bayar:{invoice_id}:{n}` (`n` = urutan upaya per invoice, dihitung di dalam kunci invoice). Dua `POST /bayar` bersamaan untuk invoice yang sama → yang kedua menerima **pembayaran hidup yang sudah ada** (MENUNGGU) beserta instruksinya, bukan baris baru (UK menolak insert kedua → baca ulang & kembalikan).
- **Bayar ulang ditolak (WH-05 + K-47, DIPUTUSKAN 2026-12-24 sementara; T-061):** di dalam kunci invoice, `POST /bayar` menolak — juga tidak mengembalikan instruksi pembayaran hidup — bila tagihan punya pembayaran `NOMINAL_TIDAK_COCOK` atau tinjauan `NOMINAL_TIDAK_COCOK` TERBUKA atas salah satu pembayarannya (409 `PEMBAYARAN_DITINJAU`), punya pembayaran `LUNAS_TERLAMBAT` (409 `PEMBAYARAN_TERLAMBAT_ADA`), atau peserta aktifnya tidak lagi MENUNGGU_BAYAR (409 `TAGIHAN_TIDAK_AKTIF`; pembayaran baru pasti berakhir LUNAS_TERLAMBAT). Peserta/tinjauan dibaca tanpa kunci (posisinya sebelum invoice di §3.5); penulisnya juga mengunci invoice sehingga hasilnya konsisten. Balapan "POST lebih dulu, PAID terlambat sesudahnya" bisa menyisakan satu pembayaran MENUNGGU; uang tetap tidak ganda (pembayaran lama hanya ke saldo, yang baru melunasi tagihan bila dibayar).
- **Bayar dengan saldo (T-065, konsekuensi T-061 — rekomendasi agen, sementara):** bila tagihan punya pembayaran `LUNAS_TERLAMBAT` (QR lama terbayar terlambat, nominalnya sudah masuk saldo) sementara tagihan masih DITERBITKAN, belum lewat `kedaluwarsa_pada`, grup TAGIHAN_TERBIT, dan peserta MENUNGGU_BAYAR, pembeli melunasi lewat `POST /api/tagihan/:id/bayar-saldo` `{ jumlahDisetujuiRp }` (= sisa bayar yang dilihat; beda → 409 `TOTAL_BERUBAH`). WH-05 jalur `SALDO` tidak diblokir `LUNAS_TERLAMBAT` (jalur gateway tetap 409 `PEMBAYARAN_TERLAMBAT_ADA`); tinjauan nominal & peserta tidak menunggu tetap menolak. Saldo wajib menutup penuh (tanpa pelunasan sebagian; kurang → 409 `SALDO_KURANG`), akun AKTIF (beku → 403). Satu transaksi (grup → peserta → invoice → pembayaran → akun → akun_saldo): ledger `PAKAI_CHECKOUT` kunci `debit-lunas:{invoice_id}`, `saldo_dipakai_rp = total`, `sisa_bayar_rp = 0`, invoice LUNAS (`lunas_pada` = waktu debit), peserta → LUNAS, QR/VA MENUNGGU lain → KEDALUWARSA + outbox `BATAL_PEMBAYARAN_XENDIT` (terbayar sesudahnya → §6.3). Permintaan diulang = hasil yang sama. Tagihan tanpa pembayaran terlambat → 409 `BAYAR_SALDO_TIDAK_TERSEDIA`.
- **Ganti metode** (mis. QRIS → VA): pembayaran lama dibatalkan di Xendit **lebih dulu**; hanya bila Xendit mengonfirmasi batal (atau GET = sudah kedaluwarsa) baris lama → KEDALUWARSA lalu pembayaran baru dibuat. Batal ke Xendit gagal/timeout → **tidak** membuat pembayaran baru; FE menampilkan instruksi lama + "coba ganti metode lagi". Bila GET saat batal = PAID → proses sebagai PAID. `kedaluwarsa_pada` invoice tidak berubah.
- Gagal permanen dari `buatPembayaran` (`METODE_TIDAK_DIDUKUNG`, `NOMINAL_DI_BAWAH_MINIMUM`) → MENUNGGU → GAGAL di transaksi berikutnya, sehingga UK lepas dan pembeli bisa memilih metode lain. Gagal sementara (timeout/5xx) → tetap MENUNGGU, ulang dengan `external_id` sama (FP-01).

### 4.3 Status COD akun (`status_cod`)

```mermaid
stateDiagram-v2
    [*] --> TIDAK_LAYAK: akun baru (minggu_lolos_berturut = 0, aktif = false)
    TIDAK_LAYAK --> TIDAK_LAYAK: minggu lolos (hitungan +1, belum 3) / minggu gagal (hitungan = 0)
    TIDAK_LAYAK --> LAYAK: minggu lolos ke-3 berturut-turut (aktif = true)
    LAYAK --> LAYAK: minggu lolos (hitungan +1)
    LAYAK --> TIDAK_LAYAK: minggu gagal (cabut otomatis, hitungan = 0)
    LAYAK --> TIDAK_LAYAK: admin cabut manual (alasan wajib)
    TIDAK_LAYAK --> TIDAK_LAYAK: akun DIBEKUKAN (evaluasi tetap jalan, COD tidak bisa dipakai)
```
`LAYAK`/`TIDAK_LAYAK` adalah tampilan dari `status_cod.aktif`; tidak ada kolom status baru. CHECK DB: `NOT aktif OR minggu_lolos_berturut >= 3`.

---

## 5. Happy path per metode

Ketersediaan metode (server menentukan; FE hanya menampilkan daftar dari server):

| Jenis tagihan | QRIS | VA | E-wallet | Saldo | COD |
|---|---|---|---|---|---|
| Grup `SENDIRI` | ya | ya | **tidak** (K-36) | ya, saldo akun sendiri | **tidak** (K-31) |
| Grup `HOST` (gabungan) | ya | ya | tidak (K-36) | ya, **hanya saldo host** | tidak |
| Pesanan individu (F-27) | ya | ya | ya (§9; ADR §4.2) | ya | ya, bila layak & total ≤ batas (§10) |

### 5.1 Langkah bersama (semua metode Xendit)
1. Tagihan terbit (I1). Debit saldo (bila dipakai) di transaksi penerbitan. Invoice: `total_rp`, `saldo_dipakai_rp`, `sisa_bayar_rp`, `kedaluwarsa_pada`.
2. Pembeli memilih metode di FE → `POST invoice/{id}/bayar {metode, kanal?}`. Server cek: invoice milik akun sesi (pembayar), status DITERBITKAN, `sekarang < kedaluwarsa_pada`, metode diizinkan untuk jenis tagihan, nominal ≥ minimum kanal (K-50).
3. Di dalam kunci invoice: sudah ada pembayaran MENUNGGU dengan metode sama → kembalikan itu (POST ganda/bersamaan, §4.2). Selain itu insert `pembayaran` (MENUNGGU, `kunci_idempotensi = bayar:{invoice_id}:{n}`, `xendit_ref` NULL) → commit → PAY `buatPembayaran` (di luar transaksi) dengan `external_id = pembayaran.id`, nominal = `sisa_bayar_rp`, kedaluwarsa = **waktu absolut** `kedaluwarsa_pada` (bukan durasi baru). Sukses → simpan `xendit_ref`.
4. Timeout/5xx Xendit → `cekStatus(external_id)` dulu; tidak ada → buat ulang dengan `external_id` sama (M-06). Tidak pernah membuat `external_id` baru untuk upaya yang sama. Gagal permanen → pembayaran GAGAL (§4.2), pembeli memilih metode lain.
5. FE menampilkan instruksi + hitung mundur ke `kedaluwarsa_pada`; status diperbarui dari server (polling/push), bukan dari redirect.
6. Xendit mengirim webhook → §6 → I3. WA "Pembayaran diterima" lewat outbox.

### 5.2 QRIS
- QR dinamis dengan nominal tetap = `sisa_bayar_rp`, kedaluwarsa = `kedaluwarsa_pada`.
- `HOST`: QR dikirim ke host saja (K-17); anggota non-host melihat "Host yang membayar".
- QR ditampilkan di aplikasi dan dikirim via WA (gambar/tautan tanpa PII anggota lain, CWE-359).

### 5.3 Virtual Account
- VA **closed amount** (nominal harus tepat) dan **sekali pakai** per pembayaran, kedaluwarsa = `kedaluwarsa_pada`. Tujuannya: bayar kurang/lebih ditolak bank, bukan diterima lalu direkonsiliasi manual.
- Pembeli memilih bank (`pembayaran.kanal`). Ganti bank = §4.2 "ganti metode".
- Nama pemilik VA yang tampil di aplikasi bank = **nama merchant NEKAT** (badan usaha, H7), **bukan** nama pembeli/host; nama & HP pembeli tidak dikirim ke Xendit sebagai nama VA (minimasi PII).
- Bila kanal tetap menerima nominal berbeda (mis. konfigurasi Xendit salah) → NOMINAL_TIDAK_COCOK (§6.2).

### 5.4 E-wallet (pesanan individu saja)
- Charge e-wallet dengan `external_id` = `pembayaran.id`; alur redirect/deeplink atau push (tergantung kanal, dipilih T-029).
- Charge e-wallet bisa punya batas waktu sendiri yang lebih pendek dari TTL. Charge gagal/kedaluwarsa → pembayaran GAGAL/KEDALUWARSA; **invoice tetap DITERBITKAN** sampai `kedaluwarsa_pada`, pembeli boleh mencoba lagi (pembayaran baru).
- Redirect sukses dari e-wallet **tidak** menandai lunas; tunggu webhook + GET.

### 5.5 Saldo menutup penuh
- `sisa_bayar_rp = 0` → I2 langsung LUNAS di transaksi penerbitan, tanpa Xendit, tanpa job TTL. Untuk grup: peserta → LUNAS seketika.

### 5.6 Host bayar semua (K-17, K-37)
- Satu invoice gabungan atas host (`gabungan = true`), total semua anggota berbarang, satu ongkir (K-25), kedaluwarsa = tertua dari invoice yang digantikan.
- Lunas → semua peserta dalam invoice → LUNAS. Kedaluwarsa → semua peserta dalam invoice → DIKELUARKAN → grup batal bila akun lunas < 3 (group-order B-06).
- Semua kredit (selisih, refund) masuk saldo **host** (G-06b).

---

## 6. Webhook Xendit (T-030)

### 6.1 Langkah pemrosesan (urutan wajib)

| Langkah | Aksi | Gagal → respons |
|---|---|---|
| W1 | Endpoint `POST /webhook/xendit` (rate limit terpisah & longgar, ADR §4.2.5; **batas ukuran body** kecil, nilai teknis T-030 → `413`; error tracking **tidak** menangkap body/header di route ini). Baca header `x-callback-token`; hitung SHA-256 header dan SHA-256 `XENDIT_CALLBACK_TOKEN` (env), lalu bandingkan kedua hash dengan `timingSafeEqual` (panjang selalu sama, jadi tidak melempar error dan tidak membocorkan panjang token). Token test dan live adalah **nilai terpisah** per lingkungan | Tidak cocok/kosong → `401`, log keamanan tanpa isi payload, tanpa efek |
| W2 | Parse & normalisasi oleh adapter → `{event_id_gateway, external_id, status_normal (PAID / EXPIRED / FAILED / LAINNYA), jenis_produk (QR/VA/EWALLET)}` | Tidak bisa diparse → `400` (log, alert bila berulang) |
| W3 | Cari `pembayaran` dengan `id = external_id` | Tidak ada → insert `webhook_event` (pembayaran_id NULL) + `webhook_proses.hasil = YATIM` + `antrean_tinjauan PEMBAYARAN_YATIM` → `200` |
| W4 | **Di luar transaksi**: GET status ke Xendit memakai `pembayaran.xendit_ref` yang tersimpan (bukan ID dari payload). `xendit_ref` NULL (buat pembayaran sempat timeout, FP-01) → GET memakai `external_id` = `pembayaran.id` **dari DB**. Dilakukan untuk **semua** event (PAID, EXPIRED, FAILED), sehingga event tak berurutan diselesaikan oleh status terkini | Timeout/5xx → `503` agar Xendit mengulang; tanpa efek |
| W5 | Bandingkan hasil GET: nominal = `pembayaran.jumlah_rp`, mata uang IDR, `external_id` sama | Beda → transaksi: pembayaran NOMINAL_TIDAK_COCOK, `hasil = NOMINAL_TIDAK_COCOK`, `antrean_tinjauan` + alert; invoice tetap DITERBITKAN → `200` |
| W5b | Bandingkan status GET dengan status payload | **Beda** → **tidak** menyimpan `webhook_event` (agar PAID sah yang datang/diulang kemudian tidak dianggap DUPLIKAT). Payload PAID tetapi GET belum PAID → `503` (Xendit mengulang) + jadwalkan `cek:{pembayaran_id}`. Payload EXPIRED/FAILED tetapi GET = PAID → jadwalkan `cek:{pembayaran_id}` (jalur rekonsiliasi §7 langkah 3, idempoten lewat update bersyarat) dan balas `200` (event usang; diulang pun hasilnya sama, jadi `503` hanya membuat retry sia-sia). Payload LAINNYA/PENDING tetapi GET = PAID → sama (`200` + `cek`). Job `cek` wajib durable (outbox/`job_run`) dan di-commit **sebelum** respons dikirim |
| W6 | **Satu transaksi** (hanya bila status GET = status payload): insert `webhook_event` (dedup `UK(gateway, event_id_gateway)` & `UK(gateway, external_id, status)`) + `webhook_payload` (redaksi: nama, nomor HP, email pembayar, nomor VA/akun/e-wallet, QR string, alamat) + pemrosesan menurut §6.2 dengan urutan kunci §3.5 + `webhook_proses` + outbox WA | Duplikat → `200` tanpa efek. Error lain → **rollback + `5xx`** (tidak ada event "tercatat tapi tidak diproses") |
| W7 | Simpan `webhook_diterima_pada` = waktu server, `paid_at_gateway` = `paid_at` hasil GET (F-11) | — |

### 6.2 Tabel keputusan (status hasil GET × kondisi NEKAT)

| Status GET | Kondisi di dalam kunci | Hasil | `webhook_proses.hasil` |
|---|---|---|---|
| PAID | pembayaran MENUNGGU, invoice DITERBITKAN, `paid_at ≤ kedaluwarsa_pada`, grup/peserta menerima pembayaran | pembayaran LUNAS → I3 | DIPROSES |
| PAID | pembayaran sudah LUNAS atau LUNAS_TERLAMBAT | no-op (termasuk event `SETTLED` setelah `PAID`) | DUPLIKAT |
| PAID | pembayaran MENUNGGU, tetapi invoice KEDALUWARSA / DIBATALKAN / DIGANTI, **atau** `paid_at > kedaluwarsa_pada`, **atau** grup sudah BATAL / lewat masa terima pembayaran | pembayaran → **LUNAS_TERLAMBAT**, bayar terlambat §6.3 | TERLAMBAT |
| PAID | pembayaran **∉ {MENUNGGU, LUNAS, LUNAS_TERLAMBAT}** (KEDALUWARSA / GAGAL), termasuk pembayaran lama yang tetap terbayar padahal invoice **sudah LUNAS lewat pembayaran lain** | pembayaran → **LUNAS_TERLAMBAT** (tidak menyentuh partial UK), bayar terlambat §6.3; invoice & pembayaran lain tidak berubah | TERLAMBAT |
| PAID | invoice DITERBITKAN tetapi peserta sudah DIKELUARKAN oleh job TTL padahal `paid_at ≤ kedaluwarsa_pada` | **K-47 (DIPUTUSKAN 2026-12-24, sementara):** LUNAS_TERLAMBAT + bayar terlambat §6.3 (peserta tidak dihidupkan kembali; nominal penuh ke saldo; `log_audit.dalamTtl = true`) | TERLAMBAT |
| PAID | pembayaran NOMINAL_TIDAK_COCOK | no-op, tetap di tinjauan (K-58) | DUPLIKAT |
| PAID, nominal beda | pembayaran sudah diputus admin (tutup tagihan DISETUJUI, T-065) | tanpa tinjauan baru | NOMINAL_TIDAK_COCOK |
| EXPIRED | pembayaran MENUNGGU | pembayaran KEDALUWARSA; invoice **tidak** langsung KEDALUWARSA kecuali `sekarang ≥ kedaluwarsa_pada` (ditangani job TTL §7) | DIPROSES |
| EXPIRED | pembayaran LUNAS / LUNAS_TERLAMBAT / KEDALUWARSA | diabaikan (status hanya maju), log | DUPLIKAT |
| FAILED | pembayaran MENUNGGU | pembayaran GAGAL; invoice tetap DITERBITKAN; FE menawarkan coba lagi | DIPROSES |
| LAINNYA (PENDING dsb.) | — | catat saja | DIPROSES |

### 6.3 Bayar terlambat → saldo
Satu transaksi: pembayaran → **`LUNAS_TERLAMBAT`** (update bersyarat dari MENUNGGU/KEDALUWARSA/GAGAL; **tidak pernah** → LUNAS), isi `paid_at_gateway` & `webhook_diterima_pada`; ledger **`BAYAR_TERLAMBAT`** sebesar **seluruh** `jumlah_rp` pembayaran itu ke `pembayar_akun_id`, kunci `bayar_terlambat:{pembayaran_id}`.
Tidak mengubah status invoice/peserta/grup, tidak menghitung ulang syarat grup. Akun pembayar DIBEKUKAN → tanpa kredit, `antrean_tinjauan DANA_DITAHAN` (F-10).
Outbox WA: "Pembayaranmu masuk setelah batas waktu · Rp{n} masuk ke Poin NEKAT". Tidak dihitung dua kali: bila invoice KEDALUWARSA/DIBATALKAN/DIGANTI, saldo yang sempat dipakai sudah kembali lewat `SALDO_BALIK`; bila invoice **sudah LUNAS** lewat pembayaran lain, saldo yang dipakai tetap melekat pada invoice itu dan hanya nominal pembayaran ganda ini yang dikreditkan.

### 6.4 Urutan acak & duplikat (ringkas)
- Event apa pun hanya **pemicu** untuk GET; keputusan diambil dari status GET + kondisi DB di dalam kunci. EXPIRED yang datang sebelum PAID → GET mengembalikan PAID → diproses sebagai PAID.
- Event yang sama datang berulang/bersamaan → constraint unik `webhook_event` + update bersyarat menjamin satu efek.
- Webhook tidak datang → rekonsiliasi (§7 langkah 2, dan job rekonsiliasi harian: semua pembayaran MENUNGGU > `kedaluwarsa_pada`, semua KEDALUWARSA/GAGAL hari itu, dan semua LUNAS/LUNAS_TERLAMBAT hari itu dicocokkan dengan Xendit).
- Migrasi T-9 juga memperluas CHECK `pembayaran_lunas_lengkap`: `LUNAS_TERLAMBAT` wajib punya `paid_at_gateway`.
- Job `cek:{pembayaran_id}` (dari W5b) menjalankan GET + W5 + §6.2 di jalur yang sama dengan job TTL langkah 3, tanpa baris `webhook_event`.

### 6.5 Retensi
`webhook_payload` (sudah diredaksi: nama, nomor HP, email pembayar, nomor VA/akun/e-wallet, QR string, alamat) dipangkas setelah rekonsiliasi — usulan teknis T-004 §6.3: 90 hari; `webhook_event` & `webhook_proses` disimpan selama masa simpan transaksi (kebijakan privasi, isian "[5] tahun" menunggu #5/hukum).

---

## 7. Kedaluwarsa (job `ttl:{invoice_id}`)

Pemicu: job dijadwalkan saat terbit pada `kedaluwarsa_pada` + tenggang dari kunci **`pembayaran.tenggang_detik` di tabel `konfigurasi`** (bukan kolom; K-47 DIPUTUSKAN 2026-12-24 sementara: masa tenggang teknis, bukan memperpanjang batas bayar; **nilai diisi pemilik** — kosong → gagal tertutup + alert `TTL_KONFIGURASI`, TT-01). Cron cadangan tiap menit memakai indeks `(status, kedaluwarsa_pada) WHERE status='DITERBITKAN' AND metode_bayar <> 'COD'` (M-01; kolom `invoice.metode_bayar` baru, K-57).

**Invoice COD tidak pernah disentuh job ini** (filter `metode_bayar <> 'COD'` di job, cron cadangan, dan indeks; job `ttl:{invoice_id}` tidak dijadwalkan untuk COD). Penutupan invoice COD hanya lewat §10.3.

| Langkah | Aksi | Gagal → |
|---|---|---|
| 1 | Lewati bila invoice bukan DITERBITKAN atau `metode_bayar = 'COD'` | — |
| 2 | Pembayaran MENUNGGU ada → GET status Xendit (M-07; `xendit_ref` NULL → pakai `external_id` = `pembayaran.id`, W4) | GET gagal → ulangi dengan backoff; **jangan** kedaluwarsakan tanpa jawaban Xendit; alert setelah batas ulang |
| 3 | GET = PAID → cek W5 secara eksplisit (nominal = `pembayaran.jumlah_rp`, mata uang IDR, `external_id` = `pembayaran.id`); cocok → proses seperti webhook PAID (§6.2) dengan `paid_at` dari GET; beda → NOMINAL_TIDAK_COCOK + tinjauan, invoice tetap DITERBITKAN sampai admin memutuskan | — |
| 4 | GET = belum bayar → PAY `kedaluwarsakan(external_id)` (QR/VA ditutup di Xendit) | Gagal → tetap lanjut langkah 5; PAID sesudahnya → §6.3 |
| 5 | Satu transaksi: invoice → KEDALUWARSA, pembayaran → KEDALUWARSA, `SALDO_BALIK`, lepas reservasi, peserta → DIKELUARKAN (K-12), evaluasi syarat grup (lunas < 3 → grup BATAL + refund anggota LUNAS, §8) | Rollback; ulang |
| 6 | Outbox WA "Waktu bayar habis" (dan WA grup bila grup batal) | Antre ulang (M-05) |

Peringatan sebelum TTL habis: WA pengingat (F-17, jadwal di T-010). **K-39** (peringatan 5 menit sebelum anggota yang belum "Siap" dikeluarkan) berlaku pada fase **sebelum** tagihan terbit — bukan job ini; dicatat agar T-010 tidak mencampurnya.

---

## 8. Refund & selisih → saldo

### 8.1 Aturan
1. Tujuan **selalu** saldo akun pembayar (F-03, K-13, G-06b). Tidak ada refund ke QRIS/VA/e-wallet asal.
2. Invoice LUNAS **tetap LUNAS** (bukti bayar, K-45); kembalinya dana hanya terlihat di ledger.
3. Nominal = nilai yang benar-benar dibayar untuk bagian yang batal, **termasuk bagian yang dibayar dengan saldo** (saldo yang dipakai invoice LUNAS ikut kembali sebagai bagian `REFUND`, bukan `SALDO_BALIK`).
4. Biaya admin akun ikut kembali bila grup batal (K-26). Ongkir yang sudah dibayar kembali bila pengiriman batal (`REFUND_ONGKIR`).
5. Kredit baru dari pembayaran (`REFUND`, `SELISIH_HARGA`, `BAYAR_TERLAMBAT`, `KOREKSI_ADMIN`) diberi `dapat_dicairkan_sejak` (masa tahan pencairan K-34, nilai konfigurasi kosong). Saldo tetap bisa langsung dipakai belanja.
6. Akun pembayar DIBEKUKAN → tidak ada kredit; peserta DANA_DITAHAN + tinjauan (F-10). Admin melepas → entri ditulis saat itu dengan kunci yang sama. **L-02 (DIPUTUSKAN 2026-12-24 sementara, T-070):** akun DIHAPUS diperlakukan sama — kredit ditolak (`AKUN_TIDAK_AKTIF`) dan masuk antrean tinjauan `DANA_DITAHAN`, tidak pernah menggagalkan transaksi pemanggil otomatis (cut-off, TTL, webhook, slot batal); koreksi saldo kredit ke akun DIHAPUS ditolak. **CO-05 (T-070):** saat cut-off, peserta yang akun peserta/pembayarnya tidak AKTIF tidak menahan grup; kreditnya ditahan per sumber di `kredit_tertahan`.

### 8.2 Tabel sumber kredit/debit

| Sumber | Jenis ledger | Kunci idempotensi | Akun | Ditulis oleh (transaksi) |
|---|---|---|---|---|
| Saldo dipakai saat tagihan terbit | `PAKAI_CHECKOUT` (−) | `debit:{invoice_id}` | pembayar | penerbitan invoice (I1/I2) |
| Tagihan aktif dilunasi dengan saldo setelah QR lama terbayar terlambat (T-065) | `PAKAI_CHECKOUT` (−) | `debit-lunas:{invoice_id}` | pembayar | `bayar-saldo` (§4.2) |
| Invoice KEDALUWARSA / DIBATALKAN / DIGANTI sebelum lunas | `SALDO_BALIK` (+) | `saldo-balik:{invoice_id}` | pembayar | I4 / I5 / I6 |
| Grup batal setelah lunas (lunas < 3, admin, DITAHAN dibatalkan F-13) | `REFUND` (+) | `refund:{peserta_id}:GRUP_BATAL:{grup_id}` | pembayar | transisi grup → BATAL |
| Slot dibatalkan operasional, anggota minta batal (F-21) | `REFUND` (+) | `refund:{peserta_id}:SLOT_BATAL:{slot_id}` | pembayar | pembatalan peserta atas slot |
| Stok habis setelah tagihan terbit, baris saja (K-29) | `REFUND` (+) | `refund:{baris_invoice_id}:STOK_HABIS` | pembayar | pembatalan baris (lihat K-49 untuk invoice belum lunas; COD: §10.3) |
| A8 saat cut-off: semua barang peserta tidak teralokasi → biaya admin ikut kembali (CO-04, DIPUTUSKAN 24 Des 2026 sementara; T-068) | `REFUND` (+) | `refund:{peserta_id}:BIAYA_ADMIN_A8:{grup_id}` | pembayar | job cut-off / lepas tahanan G7 |
| Alokasi parsial/0 saat cut-off (F-09) | `REFUND` (+) atau bagian kredit cut-off | `refund:{baris_invoice_id}:ALOKASI:{job_cutoff_id}` | pembayar | job cut-off |
| Keluhan barang disetujui (F-24, ikut rekomendasi) | `REFUND` (+) | `keluhan:{keluhan_id}` | pembayar | penyelesaian keluhan oleh admin (alur rinci di spec keluhan — **belum ada**, lihat §15 T-8) |
| Tier lebih murah tercapai saat cut-off | `SELISIH_HARGA` (+), dibatasi pagar modal (P-23) | `selisih:{grup_id}:{peserta_id}` | pembayar | job cut-off |
| Ongkir dibayar, pengiriman batal | `REFUND_ONGKIR` (+) | `refund_ongkir:{invoice_id}:{peserta_id}` | pembayar | pembatalan pengiriman |
| PAID terlambat | `BAYAR_TERLAMBAT` (+) | `bayar_terlambat:{pembayaran_id}` | pembayar | webhook / job TTL (§6.3) |
| Koreksi admin (four-eyes) | `KOREKSI_ADMIN` (±) | `koreksi:{pengajuan_id}` | akun target | keputusan koreksi DISETUJUI |
| Tutup tagihan NOMINAL_TIDAK_COCOK (T-065): kelebihan bayar (TERIMA_NOMINAL) / seluruh nominal (KEMBALIKAN_KE_SALDO) | `KOREKSI_ADMIN` (+), pengaju koreksi = admin A, penyetuju = admin B | `koreksi:{pengajuan_koreksi_id}` | pembayar | persetujuan `pengajuan_tinjauan` |
| Lepas DANA_DITAHAN (T-065, AG-03) | jenis & kunci ASLI (`refund:{peserta}:GRUP_BATAL:{grup}`, `bayar_terlambat:{pembayaran}`, `saldo-balik:{invoice}`) | sama | pembayar (AKTIF) | persetujuan `pengajuan_tinjauan` |
| Lepas DANA_DITAHAN cut-off (T-070, CO-05/L-02) | jenis & kunci ASLI tiap baris `kredit_tertahan` (`selisih:`, `refund_ongkir:`, `refund:{peserta}:BIAYA_ADMIN_A8:{grup}`, `refund:{baris}:ALOKASI:{job_cutoff_id}`) | sama | pembayar (AKTIF; akun peserta juga AKTIF) | persetujuan `pengajuan_tinjauan`; Σ baris belum dilepas wajib = `kredit_tertahan_rp`; peserta A8 `DANA_DITAHAN → DIREFUND`, lainnya tetap pada status kirimnya |
| Kelebihan bayar pelunasan tempo (T-086 §4.3; titik masuk SAL `kreditKelebihanTempo`, T-087) | `KELEBIHAN_TEMPO` (+) | `kelebihan-tempo:{pembayaran_id}` | pembayar (AKTIF; beku → tampungan tinjauan, tanpa entri saldo) | W6 tempo, setelah jurnal `BAYAR_GATEWAY` berpasangan (T-088a) |
| Pelunasan tagihan tempo dengan saldo (T-086 §4.4) | `PAKAI_TEMPO` (−) | `debit-tempo:{permintaan_id}` | pembayar (AKTIF) | `bayar-saldo` tempo + jurnal `BAYAR_SALDO` (T-088a) |
| Refund atas tagihan tempo (stok habis, slot batal, ongkir, keluhan; T-086 §6.2) | jurnal piutang `PENGURANGAN` dulu (`piutang-kurang:{kunci refund asli}`); sisa yang sudah dibayar → `REFUND` (+) dengan jenis & kunci ASLI lewat `kreditRefundTempo` | kunci asli (`refund:{baris}:STOK_HABIS`, …) | pembayar (AKTIF; beku → tampungan tinjauan) | modul piutang (T-088a). `kredit()` menolak invoice TEMPO dengan `TAGIHAN_TEMPO_LEWAT_PIU` (T-087) |
| Pencairan (dikunci H5) | `PENCAIRAN` (−) / `PENCAIRAN_BATAL` (+) | `cair:{pencairan_id}` / `cair-batal:{pencairan_id}` | pemilik | di luar dokumen ini |

Semua kunci **diturunkan dari identitas sumber** (deterministik): eksekusi ulang dari sumber yang sama selalu menghasilkan kunci yang sama → constraint unik menolak entri ganda. Tidak memakai nomor urut (`{seq}`), karena urutan bisa berbeda antar-percobaan dan membuat refund ganda lolos. `job_cutoff_id` = identitas **stabil** satu cut-off (mis. kunci `job_run` `cutoff:{slot_id}`), bukan id percobaan/lease. Rumus nominal kredit cut-off & refund baris: `engine-harga.md` §5.

---

## 9. Pemakaian saldo di checkout

1. FE mengirim `pakai_saldo: true|false` (bukan nominal). Server menghitung `saldo_dipakai_rp = min(saldo_rp, total_rp)` **di dalam kunci `akun_saldo`** di transaksi penerbitan (dikurangi bila perlu agar sisa ≥ minimum kanal — **menunggu K-50**).
2. Saldo menutup penuh → I2 (LUNAS seketika). Saldo menutup sebagian → `PAKAI_CHECKOUT`, `sisa_bayar_rp = total_rp − saldo_dipakai_rp` dibayar QRIS/VA/(e-wallet individu)/(COD individu).
3. Saldo tidak cukup karena dua checkout bersamaan → yang kedua membaca saldo terkini di dalam kunci; CHECK `saldo_rp ≥ 0` menjadi pagar terakhir (`SALDO_KURANG` → rollback, FE memuat ulang ringkasan).
4. Saldo yang dipakai **terkunci** pada invoice itu sampai invoice berstatus akhir: KEDALUWARSA/DIBATALKAN/DIGANTI → `SALDO_BALIK`; LUNAS → menjadi bagian dana yang bisa di-`REFUND` (§8.1.3).
5. `HOST`: hanya saldo host. `SENDIRI`: saldo akun sendiri. Saldo akun lain tidak pernah dipakai.
6. Akun DIBEKUKAN tidak bisa memakai saldo (cek di dalam kunci).
7. COD + saldo: saldo dipotong dulu, sisa dibayar tunai; **batas COD dibandingkan dengan total sebelum saldo** (P-18), lihat §10.2.
8. Tampilan: "Poin NEKAT dipakai Rp{a} · Sisa bayar Rp{b}". Ledger riwayat menampilkan jenis dalam bahasa pengguna.

---

## 10. COD (pesanan individu saja, K-31)

### 10.1 Kelayakan & evaluasi mingguan (job T-042, idempoten per `(akun, minggu)`)
1. Minggu = **menunggu K-52** (DEFAULT SEMENTARA: Senin 00:00 – Minggu 23:59 WIB; job berjalan Senin dini hari WIB, jadwal di T-010).
2. Untuk tiap akun AKTIF yang punya pesanan atau `status_cod` (akun tanpa pesanan di minggu itu tetap dievaluasi bila `minggu_lolos_berturut > 0`): hitung `kpi_cod_mingguan` memakai `ambang_kpi_cod` versi berlaku (nilai = usulan §2, final per §14 "2"; bisa diubah admin, **tidak di-hardcode**):
   - pesanan selesai ≥ minimal per minggu;
   - tingkat sukses ≥ ambang persen;
   - penolakan saat diantar ≤ maks (0);
   - batal setelah dikirim ≤ maks (0).
   Pesanan yang dihitung & penyebut tingkat sukses: **menunggu K-52** (DEFAULT SEMENTARA: semua pesanan grup + individu yang mencapai status akhir minggu itu; pembatalan karena NEKAT — grup batal, stok habis, slot dibatalkan — tidak dihitung).
3. Lolos → `minggu_lolos_berturut + 1`; mencapai 3 → `aktif = true` + WA "COD sekarang tersedia untukmu".
4. Gagal → `minggu_lolos_berturut = 0`; bila `aktif` → `aktif = false` (**cabut otomatis**) + WA berisi alasan KPI yang gagal (tanpa data orang lain).
5. Satu transaksi per akun: `kpi_cod_mingguan` (PK `(akun_id, minggu_mulai)`) + `status_cod`; rerun minggu yang sama = no-op. Minggu terlewat (job mati) dievaluasi berurutan dari yang tertua.
6. Akun DIBEKUKAN: evaluasi tetap dicatat, COD tidak bisa dipakai selama dibekukan.

### 10.2 Checkout COD
Guard server (di dalam transaksi penerbitan, bukan hanya di FE):
1. Pesanan individu (bukan grup) — grup → metode COD tidak ditawarkan, API menolak `422 COD_TIDAK_UNTUK_GRUP`.
2. `status_cod.aktif = true` dan akun AKTIF.
3. **`total_rp` (sebelum saldo) ≤ `cod.batas_per_pesanan_rp`** (konfigurasi = Rp500.000 sesuai §2; P-18). Dasar "total": **menunggu K-56** (DEFAULT SEMENTARA: `invoice.total_rp` = barang − diskon + biaya admin + ongkir − subsidi ongkir). Nilai batas adalah **keputusan bisnis**: hanya diubah setelah keputusan manusia di `keputusan.md` (bukan pengaturan panel biasa); perubahan tercatat di `log_admin`. Opsional pagar DB/validasi: `nilai ≤ 500000` sehingga batas tidak bisa dinaikkan tanpa migrasi.
4. Cara kirim: **menunggu K-59** (DEFAULT SEMENTARA: COD hanya antar rumah).
5. Lolos → invoice DITERBITKAN `metode_bayar = 'COD'`, saldo (bila dipakai) didebit `PAKAI_CHECKOUT`, reservasi stok, **tanpa** pembayaran Xendit, **tanpa** job TTL 60 menit dan tidak masuk cron cadangan (§7; model data: K-57). Outbox event **`CodDiterbitkan`** `{invoice_id, akun_id, slot_id, cara_kirim}` (kunci `cod-terbit:{invoice_id}`) → domain pesanan individu **boleh memasukkan pesanan ke picking** (bandingkan: pesanan Xendit baru boleh picking setelah LUNAS).
6. Gagal → metode COD disembunyikan; API: `403 COD_TIDAK_LAYAK` / `422 COD_MELEBIHI_BATAS` (+ batas) / `422 COD_TIDAK_UNTUK_GRUP`. Pesan UI: "Bayar di tempat belum tersedia untuk pesanan ini" + alasan singkat.

### 10.3 Penyelesaian pesanan COD
| Kejadian | Aksi | Invoice | Ledger | KPI |
|---|---|---|---|---|
| Diterima, tunai lunas | Admin konfirmasi "Tunai diterima Rp{sisa}" (`konfirmasiTunai`, aturan di bawah) | → LUNAS (`lunas_pada` = waktu konfirmasi) | — | pesanan selesai |
| Ditolak saat diantar | Admin catat penolakan + alasan | → DIBATALKAN | `SALDO_BALIK` bila saldo dipakai | penolakan +1 |
| Gagal antar (pembeli tidak ada) | Admin catat; jadwal ulang maksimal `cod.maks_jadwal_ulang` kali (kunci di tabel `konfigurasi`, nilai diisi Operations/Efan) | tetap DITERBITKAN selama jadwal ulang; batas terlampaui → DIBATALKAN (alasan `GAGAL_ANTAR`) | `SALDO_BALIK` bila batal | ikut K-52 |
| Stok habis **seluruh** baris sebelum kirim | Pesanan batal | → DIBATALKAN | `SALDO_BALIK` bila saldo dipakai | tidak dihitung (DEFAULT K-52) |
| Stok habis **sebagian** baris sebelum kirim | Baris batal; **kurangi sisa tunai dulu**, saldo kembali hanya bila nilai baris > sisa tunai (rincian di bawah) | tetap DITERBITKAN | `SALDO_BALIK` hanya untuk kelebihan, kunci `saldo-balik:{invoice_id}:{baris_invoice_id}` | tidak dihitung |
| Selisih tunai (petugas menerima kurang dari `sisa_bayar_rp`) | Admin **menutup** dengan salah satu: (a) LUNAS + catatan "selisih ditanggung operasional" (`antrean_tinjauan` selisih kas, bukan beban pembeli), atau (b) DIBATALKAN bila barang kembali | → LUNAS / DIBATALKAN | — / `SALDO_BALIK` (b) | (a) selesai, (b) ikut K-52 |

Tidak ada invoice COD yang dibiarkan DITERBITKAN tanpa batas: laporan harian admin memuat invoice COD DITERBITKAN yang sudah lewat slot antarnya (tanpa penutupan otomatis).

**Stok habis sebagian pada COD sebelum lunas** (berbeda dengan tagihan Xendit, di mana tagihan tetap sesuai K-49 karena QR/VA sudah terbit dan bisa terbayar kapan saja; COD tidak punya pembayaran berjalan sehingga tagihan aman diubah): satu transaksi (invoice → `akun_saldo`): baris → `dibatalkan = true` (snapshot harga/modal baris **tidak** diubah, K-15); subtotal, PPN, potongan, dan `total_rp` invoice dihitung ulang dari baris aktif. Misal `v` = nilai bersih baris yang batal. Bila `v ≤ sisa_bayar_rp`: `sisa_bayar_rp −= v`, `saldo_dipakai_rp` tetap. Bila `v > sisa_bayar_rp`: `sisa_bayar_rp = 0`, `saldo_dipakai_rp −= (v − sisa lama)`, dan kelebihan itu `SALDO_BALIK`. CHECK `sisa_bayar_rp = total_rp − saldo_dipakai_rp` tetap terpenuhi karena ketiganya diperbarui di update yang sama. `sisa_bayar_rp = 0` → invoice LUNAS (dibayar penuh dengan saldo), tidak perlu tunai. Pengubahan total hanya diizinkan untuk invoice DITERBITKAN dengan `metode_bayar = 'COD'` (guard domain, K-57).

**`konfirmasiTunai`**: hanya admin dengan peran yang berhak (mis. operasional/kasir; daftar peran ditetapkan T-036) dan login TOTP; wajib mencantumkan nomor nota/bukti serah terima; jumlah harus = `sisa_bayar_rp` (selain itu jalur "selisih tunai"); ditulis ke `log_admin` (admin, waktu, invoice, jumlah, bukti). Four-eyes (admin kedua) untuk konfirmasi tunai: **menunggu K-60**.

Biaya kirim pesanan COD yang ditolak: **menunggu K-55** (DEFAULT SEMENTARA: tidak ditagih ke pembeli; saldo tidak pernah dipotong menjadi negatif; dampaknya hanya KPI).

### 10.4 Cabut otomatis
- Hanya lewat evaluasi mingguan (§10.1.4), sesuai §2. Pencabutan instan saat penolakan terjadi **tidak** dibuat (bukan keputusan); admin bisa mencabut manual bila perlu.
- Pesanan COD yang sudah terbit saat dicabut: **menunggu K-54** (DEFAULT SEMENTARA: tetap COD — kelayakan dinilai saat checkout).

### 10.5 Cabut manual (admin)
1. Admin (TOTP, peran yang berhak) membuka akun → "Cabut COD" → alasan wajib (teks tidak kosong).
2. Satu transaksi: `aktif = false`, `dicabut_manual_pada`, `dicabut_oleh`, `alasan_cabut` (CHECK lengkap), `minggu_lolos_berturut = 0` (**menunggu K-53**), `log_admin`.
3. WA ke pengguna: "Bayar di tempat dinonaktifkan · hubungi CS" (alasan internal tidak dikirim bila berisi dugaan kecurangan).
4. Setelah cabut manual, apakah evaluasi otomatis boleh mengaktifkan lagi & apakah admin boleh memberi COD manual: **menunggu K-53** (DEFAULT SEMENTARA: boleh lolos lagi lewat 3 minggu baru; admin **tidak** bisa memberi COD manual).

---

## 11. Cabang gagal & pemulihan

| # | Cabang | Deteksi | Pemulihan | Pengguna melihat | Admin melihat |
|---|---|---|---|---|---|
| FP-01 | Xendit timeout saat buat pembayaran | Timeout/5xx | `cekStatus(external_id)`; tidak ada → buat ulang dengan `external_id` sama; tetap gagal sampai TTL → I4 | "Menyiapkan pembayaran…" lalu tombol coba lagi | Log PAY, alert bila berulang |
| FP-02 | Kunci Xendit/env tidak ada atau **salah mode** | Pagar start-up: production **menolak** kunci test (prefiks/mode kunci test), non-production **menolak** kunci live; `XENDIT_CALLBACK_TOKEN` test & live adalah nilai terpisah per lingkungan | Aplikasi tidak menerima checkout berbayar & webhook (fail closed); alert DevOps; nilai kunci tidak pernah dicetak di log | "Pembayaran sedang gangguan" | Alert |
| FP-03 | Token webhook salah | W1 | `401`, log keamanan | — | Alert bila berulang (indikasi serangan / rotasi token) |
| FP-04 | GET konfirmasi gagal | W4 | `503`, Xendit mengulang; rekonsiliasi harian | Status tetap "menunggu" | — |
| FP-05 | Nominal tidak cocok | W5 | NOMINAL_TIDAK_COCOK + tinjauan (**K-58**); admin menutup four-eyes (T-065, TT-04/AG-02): TERIMA_NOMINAL (≥ tagihan, dibayar ≤ batas, grup/peserta menunggu) → LUNAS + kelebihan ke saldo, atau KEMBALIKAN_KE_SALDO → LUNAS_TERLAMBAT + seluruh nominal ke saldo | "Pembayaran sedang diperiksa" (tanpa "Coba lagi") | `antrean_tinjauan NOMINAL_TIDAK_COCOK` |
| FP-06 | Pembayaran yatim | W3 | Tinjauan (**K-58**) | — | `PEMBAYARAN_YATIM` |
| FP-07 | Webhook duplikat / bersamaan | Constraint unik | `200` tanpa efek | — | `webhook_proses = DUPLIKAT` |
| FP-08 | Webhook tidak datang | Job TTL / rekonsiliasi | GET sebelum kedaluwarsa (§7.2) | — | Selisih rekonsiliasi |
| FP-09 | PAID setelah kedaluwarsa / grup batal / DIGANTI / pembayaran lama (KEDALUWARSA, GAGAL) atau invoice sudah LUNAS lewat pembayaran lain | §6.2 | Pembayaran → LUNAS_TERLAMBAT (bukan LUNAS), `BAYAR_TERLAMBAT` ke saldo pembayar | WA "masuk ke Poin NEKAT" | `TERLAMBAT` |
| FP-10 | PAID dengan `paid_at ≤ TTL` tiba setelah job TTL | §6.2 | **K-47** (DIPUTUSKAN 2026-12-24 sementara): LUNAS_TERLAMBAT, nominal penuh ke saldo, tidak dihidupkan kembali | Seperti FP-09 (individu: WA-15i) | `TERLAMBAT` + tanda "dalam TTL" |
| FP-11 | Saldo tidak cukup (balapan) | CHECK / guard dalam kunci | Rollback, ringkasan dimuat ulang | "Saldo berubah, cek lagi ringkasan" | — |
| FP-12 | Ledger gagal ditulis | Error DB | Rollback seluruh transaksi; webhook `5xx` | Status tidak berubah | Error tracking |
| FP-13 | Akun pembayar dibekukan saat kredit | Status akun di dalam kunci | DANA_DITAHAN + tinjauan (F-10); dilepas four-eyes setelah akun AKTIF (T-065, AG-03) dengan kunci ledger asli; individu → WA-15i saat dilepas | "Dana sedang ditinjau" | `DANA_DITAHAN` |
| FP-14 | Host ganti ke bayar semua saat anggota sedang bayar | Pembayaran lama LUNAS setelah DIGANTI | **K-48** (DEFAULT: bagian anggota ke saldo anggota) | WA bayar terlambat | `TERLAMBAT` |
| FP-15 | Stok habis baris sebelum lunas | INV | Tagihan Xendit: **K-49** (DEFAULT: tagihan tetap, nilai baris dikreditkan `REFUND` saat lunas). Tagihan COD: tagihan dikurangi, sisa tunai dulu, saldo hanya kelebihan (§10.3) | Xendit: "1 barang habis · nilainya masuk Poin NEKAT setelah bayar"; COD: "Tagihan tunai menjadi Rp{n}" | Notifikasi stok ulang (K-29) |
| FP-16 | Sisa bayar < minimum kanal | Cek §5.1.2 | **K-50** | Metode yang tidak bisa disembunyikan | — |
| FP-17 | E-wallet ditolak / dibatalkan pembeli | Webhook FAILED | Pembayaran GAGAL; invoice tetap; coba lagi | "Pembayaran gagal, coba lagi" | — |
| FP-18 | Job TTL / evaluasi COD tidak jalan | `job_run` / cron cadangan | Run berikutnya; evaluasi minggu terlewat berurutan | — | Alert DevOps |
| FP-19 | COD dicoba di luar kelayakan / di atas batas | Guard §10.2 | Tolak dengan kode | Metode COD tidak tampil | Log |
| FP-20 | COD ditolak saat antar | Admin catat | §10.3 | Pesanan "Dibatalkan" | KPI penolakan |
| FP-21 | Grup batal setelah sebagian lunas | Transisi grup | `REFUND` per peserta, invoice tetap LUNAS (K-45) | "Grup batal · Rp{n} masuk Poin NEKAT" | Riwayat grup "batal" |
| FP-22 | Status GET ≠ status payload | W5b | Tanpa `webhook_event`; payload PAID & GET belum PAID → `503` + `cek:{pembayaran_id}`; event usang → `200` + `cek` | Status tetap | Log `STATUS_BEDA` |
| FP-23 | Dua `POST /bayar` bersamaan | Partial UK | Kembalikan pembayaran hidup yang ada | Satu instruksi bayar | — |
| FP-24 | Ganti metode, batal ke Xendit gagal | Error/timeout `batalkan` | Tidak membuat pembayaran baru; instruksi lama tetap berlaku | "Gagal ganti metode, coba lagi" | Log PAY |
| FP-25 | Gagal permanen saat buat pembayaran | `METODE_TIDAK_DIDUKUNG` / `NOMINAL_DI_BAWAH_MINIMUM` | Pembayaran → GAGAL; UK lepas; pilih metode lain | "Metode ini tidak bisa dipakai, pilih yang lain" | — |
| FP-26 | Invoice COD tertangkap job TTL | Filter `metode_bayar <> 'COD'` | Tidak pernah dikedaluwarsakan otomatis; ditutup hanya via §10.3 | — | Laporan COD lewat slot |

---

## 12. Kontrak handoff

Semua event membawa `id_event`, `waktu` (ISO-8601 dengan offset), `versi_skema`, `kunci_idempotensi`. Nominal = rupiah integer.

### 12.1 T-021 — Ledger saldo (SAL, dipanggil **di dalam** transaksi pemanggil)
```
HANDOFF: GE/PAY/COD -> SAL.debitCheckout
  PAYLOAD: { akun_id: uuid (dari sesi/pembayar), invoice_id: uuid, maks_rp: bigint (= total_rp) }
  SUCCESS: { id_entri, dipakai_rp: bigint (= min(saldo, maks_rp)), saldo_sesudah_rp }
  FAILURE: { code: "AKUN_DIBEKUKAN" | "SALDO_KURANG", retryable: false } -> rollback
  KUNCI: debit:{invoice_id}; DUPLIKAT = sukses (kembalikan entri lama)
HANDOFF: GE/PAY/COD -> SAL.kredit
  PAYLOAD: { akun_id, jumlah_rp > 0, jenis: SALDO_BALIK|REFUND|REFUND_ONGKIR|SELISIH_HARGA|BAYAR_TERLAMBAT,
             referensi_jenis, referensi_id, kunci_idempotensi, dapat_dicairkan_sejak? }
  SUCCESS: { id_entri, saldo_sesudah_rp }
  FAILURE: { code: "AKUN_DIBEKUKAN" -> pemanggil menandai DANA_DITAHAN; lainnya -> rollback }
  DUPLIKAT kunci = sukses tanpa efek
HANDOFF: FE -> SAL.riwayat   GET saldo/riwayat?cursor  (akun sesi saja; lintas akun -> 404)
  SUCCESS: { saldo_rp, entri: [{ id, waktu, jenis_tampil, jumlah_rp, saldo_sesudah_rp, referensi_tampil }] }
INVARIAN: job harian saldo_rp = SUM(ledger); selisih -> alert, tanpa koreksi otomatis
```

Catatan implementasi T-021 (`packages/db/src/repo/ledger-saldo.ts`):
- **Ikat akun ke sumber**: `debitCheckout` hanya untuk invoice yang ada, pembayarnya = `akun_id`, DITERBITKAN, belum memakai saldo, dan belum punya pembayaran. SAL sendiri mengisi `invoice.saldo_dipakai_rp`/`sisa_bayar_rp` (alur: insert invoice dengan saldo 0 → `debitCheckout` → I2 bila sisa 0). `kredit` menurunkan invoice sumber dana (dari `invoice_id`/baris/pembayaran) dan menolak akun yang bukan pembayarnya, serta peserta/grup yang bukan bagian invoice itu. Karena itu sumber GRUP_BATAL/SLOT_BATAL/KELUHAN/SELISIH_HARGA membawa `invoice_id` (tidak masuk kunci).
- **Pagar dana per invoice** (di bawah kunci invoice; kolom baru `ledger_saldo.invoice_id`, migrasi 0007): REFUND/REFUND_ONGKIR/SELISIH_HARGA hanya untuk invoice LUNAS dan Σ-nya ≤ `total_rp`; SALDO_BALIK hanya untuk KEDALUWARSA/DIBATALKAN/DIGANTI; keduanya tidak pernah sama-sama ada untuk satu invoice. BAYAR_TERLAMBAT hanya untuk pembayaran `LUNAS_TERLAMBAT` dengan nominal = `jumlah_rp` (status itu baru ada di migrasi T-030; sampai itu ditolak).
- **`job_cutoff_id`** wajib `cutoff:{slot_id}` dan dikanonikkan ke huruf kecil.
- **SALDO_BALIK ke akun DIBEKUKAN tetap ditulis** (DEFAULT SEMENTARA, menunggu L-01): uang pembeli sendiri; pemakaiannya tetap terblokir karena debit menolak akun beku. Kredit lain ke akun beku → `AKUN_DIBEKUKAN` (DANA_DITAHAN).
- **Belum didukung: SALDO_BALIK parsial untuk COD** (§10.3, stok habis per baris pada invoice COD yang belum lunas). Usulan handoff T-034: kunci `saldo-balik:{invoice_id}:STOK_HABIS:{baris_invoice_id}` per baris, lalu SALDO_BALIK final = sisa `saldo_dipakai_rp` dikurangi yang sudah kembali per baris (pagar Σ per invoice tetap berlaku).
- **Koreksi admin**: pengaju & pemutus wajib admin AKTIF (kode + trigger 0007); batas |jumlah| satu koreksi dari konfigurasi `saldo.koreksi_maks_rp` (kosong = tidak dibatasi; nilai rusak = ditolak).

### 12.2 T-029 — Port `PaymentGateway` (PAY, dipanggil **di luar** transaksi)
```
HANDOFF: GE -> PAY.buatPembayaran
  PAYLOAD: { pembayaran_id (= external_id), invoice_id, jumlah_rp, metode: QRIS|VA|EWALLET, kanal?,
             kedaluwarsa_pada: timestamptz absolut, keterangan_tanpa_PII,
             nama_va: nama merchant NEKAT dari konfigurasi (BUKAN nama pembeli/host) }
  SUCCESS: { xendit_ref, instruksi: { qr_string? | nomor_va? + bank? | url_redirect? }, kedaluwarsa_pada }
  FAILURE: { code: "TIMEOUT"|"GATEWAY_5XX" retryable: true | "METODE_TIDAK_DIDUKUNG"|"NOMINAL_DI_BAWAH_MINIMUM" retryable: false }
  TIMEOUT: nilai teknis T-029 -> perlakukan FAILURE retryable; wajib cekStatus sebelum buat ulang
  ON FAILURE permanen: pemanggil menandai pembayaran GAGAL (UK lepas)
HANDOFF: PAY.cekStatus { pembayaran_id, xendit_ref? } -> { status_normal, jumlah_rp, mata_uang, external_id, paid_at?, xendit_ref }
  xendit_ref NULL -> cari berdasarkan external_id = pembayaran_id (dari DB, bukan payload)
HANDOFF: PAY.kedaluwarsakan / batalkan { pembayaran_id } -> { ok } | { code, retryable }
GUARD metode: grup -> QRIS|VA saja (K-36, CHECK DB); EWALLET hanya pesanan individu (perlu K-57)
HANDOFF: PAY.batalkan gagal/timeout -> pemanggil TIDAK membuat pembayaran baru (§4.2 ganti metode)
MODE: test di non-production, live hanya production; kunci dari env XENDIT_SECRET_KEY;
      pagar start-up: production tolak kunci test, non-production tolak kunci live (FP-02)
FakeGateway: bisa mensimulasikan PAID, EXPIRED, FAILED, duplikat, urutan acak, nominal beda, paid_at di tepi TTL
```

### 12.3 T-030 — Webhook (Xendit → PAY → GE)
```
HANDOFF: Xendit -> POST /webhook/xendit
  HEADER: x-callback-token -> timingSafeEqual(sha256(header), sha256(env XENDIT_CALLBACK_TOKEN))
          (hash dulu agar panjang sama; timingSafeEqual melempar error bila panjang beda)
  BODY: batas ukuran (nilai teknis T-030) -> 413; error tracking tidak menangkap body/header route ini
  RESPON: 200 (diproses/duplikat/yatim/nominal beda/terlambat/event usang) | 400 (tak terbaca) | 401 (token) | 413 (body besar)
          | 503 (GET gagal / payload PAID tapi GET belum PAID) | 5xx (error -> rollback, Xendit mengulang)
  REDAKSI webhook_payload: nama, HP, email pembayar, nomor VA/akun/e-wallet, QR string, alamat
HANDOFF: PAY -> GE (dalam transaksi W6)
  PembayaranLunas    { pembayaran_id, invoice_id, jumlah_rp, paid_at, webhook_diterima_pada }
  PembayaranGagal    { pembayaran_id, invoice_id, alasan }
  PembayaranKedaluwarsa { pembayaran_id, invoice_id }
  GE membalas hasil: DIPROSES | TERLAMBAT (pembayaran -> LUNAS_TERLAMBAT, GE menulis BAYAR_TERLAMBAT) ; error -> rollback
```

### 12.4 T-034 — COD (dan T-042 job mingguan)
```
HANDOFF: GE(checkout individu) -> COD.cekKelayakan
  PAYLOAD: { akun_id (sesi), jenis_pesanan: INDIVIDU|GRUP, total_rp_sebelum_saldo, cara_kirim }
  SUCCESS: { boleh: true }
  FAILURE: { boleh: false, code: "COD_TIDAK_LAYAK"|"COD_MELEBIHI_BATAS"|"COD_TIDAK_UNTUK_GRUP"|"AKUN_DIBEKUKAN", batas_rp? }
  Dipanggil ulang DI DALAM transaksi penerbitan (cek FE tidak cukup)
HANDOFF: ADM -> COD.cabutManual { akun_id, alasan: string non-kosong } (admin dari sesi TOTP)
  SUCCESS: { aktif: false, minggu_lolos_berturut } ; FAILURE: 422 ALASAN_WAJIB, 403 BUKAN_ADMIN
HANDOFF: ADM -> COD.konfirmasiTunai { invoice_id, jumlah_rp (= sisa_bayar_rp), nomor_bukti: string non-kosong }
  (admin dari sesi TOTP, peran berhak; log_admin) -> invoice LUNAS
  FAILURE: 409 bila bukan DITERBITKAN / bukan COD; 422 JUMLAH_BEDA (-> jalur tutupSelisih); 403 PERAN_TIDAK_BERHAK
HANDOFF: ADM -> COD.tutupSelisih { invoice_id, jumlah_diterima_rp, pilihan: LUNAS_SELISIH_OPERASIONAL|DIBATALKAN, catatan } -> §10.3
HANDOFF: ADM -> COD.catatGagalAntar { invoice_id, alasan } -> jadwal ulang (<= cod.maks_jadwal_ulang) atau DIBATALKAN + SALDO_BALIK
HANDOFF: ADM -> COD.catatPenolakan { invoice_id, alasan } -> invoice DIBATALKAN + SALDO_BALIK ; KPI dihitung T-042
HANDOFF: COD -> domain pesanan individu (outbox) CodDiterbitkan { invoice_id, akun_id, slot_id, cara_kirim }
  kunci cod-terbit:{invoice_id} -> pesanan boleh masuk picking
HANDOFF: JOB(T-042) -> COD.evaluasiMinggu { minggu_mulai (WIB) } -> { dievaluasi, lolos, dicabut, diaktifkan } ; idempoten per (akun, minggu)
HANDOFF: ADM -> COD.ubahAmbang { nilai KPI } -> versi baru ambang_kpi_cod (append-only, log_admin)
```

Catatan implementasi T-034 (migrasi 0021, `packages/db/src/repo/cod.ts`, `packages/domain/src/cod/aturan.ts`):
- `cekKelayakan` = `cekKelayakanCodDalamTx` (tambahan kode `COD_HANYA_ANTAR_RUMAH` untuk K-59 dan `COD_BELUM_DIKONFIGURASI` bila `cod.batas_per_pesanan_rp` kosong/rusak → gagal tertutup). Belum dipanggil penerbitan mana pun: alur pesanan individu & skema K-57 (`invoice.jenis_pesanan`, `metode_bayar`) belum ada; semua tagihan saat ini grup → `POST /api/tagihan/:id/bayar {metode: COD}` menjawab `422 COD_TIDAK_UNTUK_GRUP`.
- `cabutManual` = `POST /api/admin/cod/akun/:id/cabut` (izin `cod.cabut` + TOTP ulang + alasan + versi). Bisa mencabut COD aktif atau hitungan minggu yang sedang berjalan; hasil: nonaktif + hitungan 0 (K-53 DEFAULT). Tidak ada aksi "beri COD".
- `ubahAmbang` = `POST /api/admin/cod/ambang` (izin `cod.ambang_ubah` + TOTP ulang + alasan + id versi sebelumnya). Versi bawaan = usulan §2 (final §14 "2"), disisipkan migrasi.
- Setiap perubahan `status_cod` wajib memakai SATU baris `log_status_cod` yang ditulis LEBIH DULU di transaksi yang sama, dengan nilai sebelum/sesudah = OLD/NEW persis dan jenis sesuai (CABUT_MANUAL bila jejak cabut berubah, selain itu EVALUASI_MINGGUAN); baris `status_cod` baru hanya netral. Job T-042: sisipkan baris netral bila belum ada, lalu per minggu: log → UPDATE; evaluasi T-042 unik per `(akun, minggu_mulai)`. Port T-042: `evaluasiMingguCod` (domain), `ambangBerlakuPada` (repo).
- `konfirmasiTunai`, `tutupSelisih`, `catatGagalAntar`, `catatPenolakan`, `CodDiterbitkan` menunggu pesanan individu (K-57/T-5); WA "COD dicabut" menunggu templat WA-2x.

Catatan implementasi T-042 (job J-11; tanpa migrasi baru; `packages/db/src/repo/kpi-cod.ts`, `packages/domain/src/cod/kpi.ts`, `apps/worker/src/cod/jobs.ts`):
- Jadwal `cod-evaluasi-mingguan` `17 2 * * 1` `tz: Asia/Jakarta`, `missed: once`; minggu bawaan = minggu lalu (K-52 DEFAULT); run manual `{ minggu_mulai: "YYYY-MM-DD" }` (Senin, minggu sudah tutup). `job_run(kpi-cod:{YYYY-Www})` = lease 10 menit + heartbeat per akun + cursor; minggu terlewat berurutan dari yang tertua; minggu dengan akun galat → `job_run` GAGAL (cursor di-reset) + alert `KPI_COD_GAGAL`, minggu sesudahnya menunggu.
- Versi KPI per minggu = `waktuPemilihanAmbangKpiCod` (CD-02 DIPUTUSKAN 24 Des 2026 sementara: versi berlaku pada Senin 00.00 WIB minggu itu = versi baru berlaku mulai minggu evaluasi berikutnya). Tidak ada versi sah → minggu itu tidak menilai siapa pun (tidak ada yang naik/dicabut) + alert `KPI_COD_TANPA_AMBANG`, lalu SELESAI.
- Per akun satu transaksi: `akun` FOR SHARE → `status_cod` FOR UPDATE → (`kpi_cod_mingguan` sudah ada untuk minggu itu → no-op; minggu lebih baru sudah ada → dilewati) → hitung KPI → `kpi_cod_mingguan` → bila status berubah: baris netral (bila belum ada) → `log_status_cod` EVALUASI_MINGGUAN → UPDATE → outbox WA-20 `cod_aktif` / WA-21 `cod_dicabut_kpi` (kunci `wa:cod_status:akun:{akun}:{akun}:{YYYY-Www}`, basi + 7 hari, tidak kritis). Tanpa perubahan status (mis. 0 → 0) tidak menulis log. K-53 DEFAULT ("3 minggu baru"): minggu lolos yang berakhir ≤ `dicabut_manual_pada` tidak menaikkan hitungan. WA-20 tidak dikirim ke akun DIBEKUKAN; WA-21 ("… minggu lalu") hanya untuk minggu lalu — minggu susulan yang lebih lama dicabut tanpa WA.
- Galat per akun dicatat hanya kelas galat + SQLSTATE; minggu yang GAGAL lagi → alert `KPI_COD_GAGAL_BERULANG`. Minggu GAGAL / dipegang eksekusi lain / lease hilang → job melempar galat agar pg-boss mengulang; pemegang lease unik per eksekusi.
- Kandidat: akun dengan pesanan berstatus akhir minggu itu (semua sumber) ∪ akun `status_cod` aktif / hitungan > 0. DIBEKUKAN tetap dinilai; DIHAPUS dilewati. Tanpa pesanan yang dihitung → tingkat sukses tidak terdefinisi → syarat sukses tidak terpenuhi (kecuali ambang 0%).
- Sumber pesanan (port `SumberKpiCod`): **grup** = `paket` DITERIMA (`diterima_pada`) selesai, TIDAK_DIAMBIL (`tidak_diambil_pada`) gagal (K-52 b; uang tetap F-28). Penolakan & batal setelah kirim belum punya sumber (grup tidak punya status itu). **Individu/COD** belum ada: T-051 menambah `SumberKpiCod` kedua (LUNAS tunai = selesai, `catatPenolakan` = penolakan, batal setelah DIKIRIM = batal setelah kirim) ke `SUMBER_KPI_COD_BAWAAN`.
- WA-20/21 ditambahkan ke katalog (`cod_aktif_v1`, `cod_dicabut_kpi_v1`, CD-04); template masih perlu disetujui Meta (tindakan Joseph). Teks `{{1}}` WA-21 = daftar tetap T-010 (`TEKS_ALASAN_KPI_COD_WA`; lebih dari satu syarat gagal → + "dan syarat lain"; tanpa pesanan → alasan utama "pesanan selesai kurang dari syarat").

Catatan implementasi T-051 (migrasi 0022, `packages/db/src/repo/pesanan-individu.ts`, `packages/db/src/repo/cod-penyelesaian.ts`, `packages/domain/src/checkout/individu.ts`, `packages/domain/src/cod/penyelesaian.ts`):
- Skema K-57: `invoice.jenis_pesanan` (GRUP | INDIVIDU), `invoice.metode_bayar` (XENDIT | COD), `grup_id` NULL tepat untuk INDIVIDU, COD hanya INDIVIDU, `ttl_menit`/`kedaluwarsa_pada` NULL tepat untuk COD; `baris_invoice.peserta_id` NULL tepat untuk INDIVIDU; trigger `pembayaran_bukan_cod`. Tabel `pesanan_individu` (tujuan, slot, gudang, kunci idempotensi klien, hitungan gagal antar, versi), `kejadian_antar_cod` (append-only), `konfirmasi_tunai_cod` (four-eyes K-60). E-wallet (EWALLET) belum: menunggu adapter gateway e-wallet.
- `POST /api/pesanan-individu` (pratinjau di `/pratinjau`): harga dari engine yang sama dengan kartu (syarat grup tidak terpenuhi → SATUAN, atau GROSIR_MOQ bila qty ≥ MOQ Mitra); sel SATUAN kosong → tidak bisa dibeli sendiri. T-060 (CD-07): promo ikut aturan promo T-032 yang sama dengan grup (diskon & gratis ongkir tampil terpisah, pagar β/modal per baris, reservasi kuota setelah invoice, reservasi gagal → disusun ulang tanpa aturan itu); biaya admin tidak diterapkan. Urutan kunci: advisory `(akun, kunci)` → slot FOR SHARE → stok → modal → [CD-06: kapasitas slot] → invoice → [promo] → [COD: `cekKelayakanCodDalamTx`, `status_cod` FOR UPDATE] → akun_saldo. Bayar XENDIT lewat rute T-029 yang sama. COD: outbox `COD_DITERBITKAN` (kunci `cod-terbit:{invoice_id}`); konsumennya dibangun T-052c (lihat catatan T-052c di bawah).
- T-060 (keputusan.md §17, DIPUTUSKAN 24 Des 2026 sementara): **CD-10** maks. 1 pesanan COD terbuka (invoice COD `DITERBITKAN`) per akun — dicek di transaksi penerbitan setelah `status_cod` dikunci FOR UPDATE (penerbitan COD akun yang sama berurutan), invoice yang sedang diterbitkan tidak dihitung; ditolak 409 `COD_MASIH_ADA_TERBUKA`. **CD-06** kapasitas slot (lihat ongkir-slot.md §5.3). **CD-01** izin `cod.ambang_ubah` hanya owner (migrasi 0026).
- Webhook T-030 & job TTL J-01 menangani invoice INDIVIDU tanpa grup/peserta; COD disaring di sapuan, ringkasan, dan transaksi kedaluwarsa (indeks `invoice_kedaluwarsa_non_cod_idx`).
- Admin: `GET/POST /api/admin/cod/pesanan…` — `tunai` (cod.tunai_catat), `tunai/putuskan` (cod.tunai_setujui, admin LAIN), `antar` (cod.antar_catat; GAGAL_ANTAR / DITOLAK). Ambang `cod.ambang_four_eyes_rp` kosong → semua konfirmasi butuh admin kedua; `cod.maks_jadwal_ulang` kosong → gagal antar tidak membatalkan otomatis. Batal → DIBATALKAN + SALDO_BALIK + reservasi dilepas, tanpa tagihan ongkir (K-55). `tutupSelisih` dan stok habis sebagian pada COD belum dibangun.
- Putaran 1 T-051: K-60 juga dijaga DB (trigger INSERT `konfirmasi_tunai_cod` membaca ambang di transaksi; kosong / di atas ambang → wajib MENUNGGU_PERSETUJUAN; invoice COD hanya LUNAS bila ada konfirmasi DISETUJUI dengan jumlah = sisa bayar). COD yang tertutup penuh oleh saldo ditolak (`COD_LUNAS_DENGAN_SALDO`). Permintaan ulang dengan kunci yang sama dijawab dari pesanan yang ada sebelum harga disusun ulang. Pengingat bayar WA-05 hanya untuk tagihan grup.

Catatan implementasi T-052c (migrasi 0023, `packages/db/src/repo/pesanan-individu-siap.ts`, `packages/domain/src/pengiriman/individu.ts`; rincian `docs/spec/T-052c-individu-ke-picking.md`):
- Jalur tunggal "pesanan individu siap diproses": job `pengiriman-individu-siap` (tiap menit) mengonsumsi `COD_DITERBITKAN` dan menyapu invoice INDIVIDU XENDIT LUNAS (webhook atau saldo penuh) yang belum punya picking → outbox PICKING `picking:{invoice_id}:v1` (`outbox.invoice_id`), dikirim job picking T-019 yang sama dengan grup, tidak sebelum `cut_off_pada` slot pesanan. Urutan kunci: invoice FOR SHARE → outbox.
- Picking diterima → `reservasi_stok` invoice FOR UPDATE → invoice FOR SHARE → outbox TERKIRIM → paket individu DIKEMAS (`paket.invoice_id`, nomor 1) + reservasi AKTIF → TERPAKAI. Pesanan yang sudah batal: tanpa paket; picking MENUNGGU-nya → KEDALUWARSA.
- Daftar antar J-08 memuat paket individu di slotnya; COD yang belum dikonfirmasi tunai bertanda `bayarTunaiRp` (hanya jumlah). Tidak ada perubahan uang/harga: COD tetap LUNAS hanya lewat konfirmasi tunai (K-60).


Catatan implementasi T-053a (tanpa migrasi; `packages/db/src/repo/kpi-cod.ts`, `packages/domain/src/notifikasi/individu-wa.ts`):
- `SUMBER_KPI_COD_INDIVIDU` masuk `SUMBER_KPI_COD_BAWAAN` (K-52 DEFAULT). Selesai = COD LUNAS (`lunas_pada`, konfirmasi tunai) / XENDIT paket individu DITERIMA. Penolakan = `kejadian_antar_cod` DITOLAK. Batal setelah kirim = COD dibatalkan lewat gagal antar setelah paket DIKIRIM (`dikirim_pada` ≤ waktu kejadian). Gagal lain = XENDIT paket TIDAK_DIAMBIL, atau gagal antar final tanpa paket berangkat. Jadwal ulang, batal karena NEKAT, XENDIT tanpa paket akhir: tidak dihitung.
- WA pesanan individu (IND-06): `individu_pembayaran_diterima` (webhook LUNAS, kunci per pembayaran), `individu_tagihan_kedaluwarsa(_poin)` (J-01, kunci per tagihan), `individu_cod_diterbitkan` ("siapkan uang tunai Rp{sisa}", basi = akhir slot). Semua kritis, tanpa tombol, payload tanpa grup id; jadwal dari slot `pesanan_individu`. Menunggu persetujuan Meta.
Catatan implementasi T-063 (keputusan.md §17 sementara; migrasi 0027 di branch → **0030** saat merge; `packages/db/src/repo/pasca-kirim.ts`, `packages/domain/src/cod/pasca-kirim.ts`):
- **IND-04 jadwal ulang** `POST /api/admin/cod/pesanan/:id/jadwal-ulang` (izin `cod.jadwal_ulang` + TOTP + alasan + versi): hanya COD DITERBITKAN dengan paket antar rumah DIKIRIM/DIKEMAS dan gagal antar yang belum dijadwalkan ulang (`jumlah_jadwal_ulang < jumlah_gagal_antar`); slot tujuan zona sama, belum batal, belum dimulai, sesudah slot asal; kapasitas CD-06 (`kunciDanCekKapasitasSlot`). Paket → DIKEMAS di slot baru (`dikirim_pada` dikosongkan, riwayat di `jadwal_ulang_antar.dikirim_pada_lama`; KPI K-52 memakai keberangkatan pertama), pesanan pindah slot, WA-16i. **CD-09**: `cod.maks_jadwal_ulang` kosong → tidak ada jadwal ulang otomatis. Urutan kunci: slot asal & tujuan FOR SHARE (urut id) → `satuan_jual` FOR SHARE → [advisory kapasitas] → invoice → pesanan_individu → paket. Trigger: slot paket/pesanan hanya berubah bila baris `jadwal_ulang_antar` yang cocok ada.
- **IND-05 barang kembali** `POST …/retur` (izin `pengiriman.retur`): paket pesanan individu DIBATALKAN yang DIKEMAS/DIKIRIM → KEMBALI; reservasi TERPAKAI → DIKEMBALIKAN; stok **tidak** diubah otomatis di mode mana pun (T-066: mode lokal kini mengurangi `stok_lokasi.tersedia` saat picking, tetapi kondisi barang kembali belum diperiksa sehingga restok tetap tinjauan manual; port InventorySource belum punya kontrak retur) → tinjauan `RETUR_STOK` (`data.sumberStok` LOKAL/GUDANG + qty per SKU), admin menghitung ulang lewat panel stok (lokal, tercatat) atau sistem Gudang; `retur_paket.stok_dikembalikan` selalu false (CHECK) (restok tetap manual lewat tinjauan; komentar migrasi 0027 yang menyebut "belum mengurangi saat picking" sudah usang sejak T-066). Urutan kunci: reservasi → invoice → pesanan → paket. PK-04: tetap tanpa tombol DITOLAK di menu pengiriman. Daftar `GET /api/admin/cod/retur`.
- **IND-08 slot batal** (di dalam `batalkanSlot` F-21, setelah kunci slot): COD/Xendit DITERBITKAN → DIBATALKAN + `SALDO_BALIK` (pembayaran MENUNGGU → KEDALUWARSA + outbox `BATAL_PEMBAYARAN_XENDIT`; terbayar belakangan → LUNAS_TERLAMBAT); Xendit LUNAS tetap LUNAS (K-45), `REFUND` dana tersisa kunci `refund:{invoice_id}:SLOT_BATAL:{slot_id}` (referensi INVOICE), `pesanan_individu.dibatalkan_pada` → tidak dipicking/dipaketkan (juga bila picking sudah terkirim dan diterima Gudang setelah slot batal: `kunciInvoicePicking` membaca penanda → `PICKING_DITERIMA_TANPA_PERUBAHAN`). Reservasi dilepas, WA-16bi/16di. Pesanan individu yang sudah dipaketkan, catatan tunai menunggu, atau pembayaran ditinjau → seluruh batal slot ditolak.
- **AC-02 selisih tunai** `POST …/selisih` (izin `cod.selisih_catat`) dan `…/selisih/putuskan` (izin `cod.selisih_setujui`, seed owner saja; pemutus ≠ pencatat, dicek kode + trigger): tunai diterima < sisa bayar → `selisih_tunai_cod` (PIUTANG/KERUGIAN) MENUNGGU; disetujui → invoice LUNAS (trigger `invoice_cod_lunas` menerima konfirmasi tunai ATAU selisih DISETUJUI). Trigger INSERT selisih & konfirmasi mengunci invoice FOR UPDATE (serial walau penulis lain lupa mengunci). Tanpa entri ledger/tagihan ke pembeli. Selama menunggu, tunai biasa/antar/jadwal ulang ditolak.
- AG-09 (anggota grup "minta batal" setelah F-21): dibangun T-067 (catatan di bawah).

Catatan implementasi T-067 (AG-09, keputusan.md §17 sementara; migrasi 0031; `packages/domain/src/grup/minta-batal.ts`, `packages/db/src/repo/minta-batal-anggota.ts`):
- **Dasar:** batal slot F-21 kini mencatat `pindah_slot_grup` (grup, slot asal DIBATALKAN, slot tujuan; append-only, diisi balik dari `log_audit` SLOT_DIBATALKAN yang slot sumbernya memang DIBATALKAN). Minta batal hanya untuk grup yang pindah TERAKHIR-nya menuju slot grup sekarang; kunci ledger `refund:{peserta_id}:SLOT_BATAL:{slot_asal}` (§8.2).
- **Jalur pembeli:** tombol WA-16 → `/pesanan/{peserta_id}` (H-11) kartu "Jadwal kirim dipindah": "Tetap kirim" (tanpa panggilan server) / "Batalkan pesanan" (konfirmasi) → `POST /api/pesanan/:id/minta-batal` (sesi + CSRF, tanpa isi; nominal dihitung server). Idempoten: baris `batal_peserta_slot` UNIK per peserta → permintaan ulang 200 `sudahSebelumnya: true`. Akun lain / id acak → 404 yang sama.
- **Batas:** grup masih `HARGA_TERKUNCI` (picking belum diterima), slot pengganti `DIBUKA` dan sekarang < `cut_off_pada` slot pengganti; peserta `TERKUNCI`; tagihan aktif `LUNAS`. Selain itu 409 `BATAL_{kode}` dengan teks Indonesia.
- **Nominal = dana peserta tersisa:** Σ `nilai_rp` SEMUA baris peserta di tagihan aktif (barang + biaya admin + ongkir − subsidi − diskon; baris K-29 ikut karena total tidak berubah) − Σ REFUND/REFUND_ONGKIR/SELISIH_HARGA yang beratribusi ke peserta (referensi barisnya atau `peserta_grup`). Kredit tanpa pemilik, Σ baris ≠ total, atau dana negatif → `DATA_TIDAK_KONSISTEN` (tanpa uang bergerak). Dana 0 → batal tanpa entri ledger.
- **Pagar ledger per peserta** (`kredit()` SLOT_BATAL): maksimal satu SLOT_BATAL per peserta (slot mana pun) + Σ kredit peserta + jumlah ≤ Σ nilai barisnya; ditambah pagar invoice (Σ ≤ total) dan trigger 0031: `batal_peserta_slot` wajib cocok dengan peserta TERKUNCI, pindah terakhir, tagihan LUNAS milik pembayar, entri ledger, dan `jumlah_rp` = Σ nilai baris peserta − Σ kredit peserta (dana > 0 ⇒ entri ledger wajib); constraint trigger DEFERRED di `ledger_saldo`: REFUND `refund:%:SLOT_BATAL:%` ber-referensi `PESERTA_GRUP` wajib dirujuk baris batal saat commit (entri pesanan individu T-063, referensi INVOICE, tidak tersentuh); peserta `TERKUNCI → DIREFUND` hanya bila baris batal ada.
- **Penerima dana:** pembayar tagihan (mode HOST → saldo host, G-06b). Pembayar beku/dihapus → tanpa efek; pemohon = pembayar → 409 `PEMBAYAR_TIDAK_AKTIF`, anggota lain (mode HOST) → 409 umum `BATAL_PERLU_CS` (status akun host tidak dibuka). Nominal hanya ditampilkan ke pembayar (K-32).
- **Efek:** peserta `DIREFUND` (tidak dibuatkan paket/daftar antar), reservasi barisnya `DILEPAS` (mode lokal: tidak ikut dikurangi saat picking; klaim CO-06 berkurang), baris picking-nya tidak tampil di daftar picking admin, permintaan picking terakhir yang masih MENUNGGU dan belum pernah diklaim (`percobaan = 0`, dibaca di bawah `outbox` FOR UPDATE; klaim memakai SKIP LOCKED) dibuang baris pesertanya di transaksi yang sama (`pickingDisesuaikan`), `log_audit` `ANGGOTA_MINTA_BATAL` (aktor PENGGUNA, tanpa PII) + tabel "Anggota minta batal" di detail grup panel admin. Sisa grup tetap jalan walau < 3 (ongkir-slot §5.4 langkah 4); tanpa peserta TERKUNCI tersisa → grup `BATAL` (`SEMUA_ANGGOTA_MINTA_BATAL`) + picking `MENUNGGU` → `KEDALUWARSA`.
- **Urutan kunci:** grup FOR UPDATE → slot grup FOR SHARE → `reservasi_stok` baris peserta FOR UPDATE (urut id) → `peserta_grup` FOR UPDATE → `kunciLedgerBatch` (invoice → akun pembayar FOR SHARE → `akun_saldo`) → `outbox` PICKING terakhir grup FOR UPDATE; data uang dibaca setelah kunci invoice. Sama dengan transaksi grup lain → tanpa siklus dengan cut-off/tutup slot, batal slot F-21, picking diterima (dites paralel).
- **Belum:** permintaan picking yang SUDAH pernah dicoba kirim (percobaan > 0) atau GAGAL masih memuat baris peserta (picking v2 = AG-05/PK-12); `log_audit.data.pickingPerluPeriksa` + catatan di panel. WA konfirmasi batal ke anggota/host belum ada (butuh template baru & persetujuan Meta).

---

## 13. Status terlihat (ringkas)

| Keadaan | Pengguna | Admin | DB | Log |
|---|---|---|---|---|
| Menunggu bayar | Instruksi + hitung mundur | Invoice DITERBITKAN | invoice DITERBITKAN, pembayaran MENUNGGU | `pay.buat external_id=…` |
| Lunas | "Pembayaran diterima" | LUNAS + `paid_at` & waktu webhook | invoice/pembayaran LUNAS | `webhook DIPROSES` |
| Kedaluwarsa | "Waktu bayar habis · kamu dikeluarkan dari grup" | KEDALUWARSA | + `SALDO_BALIK` | `ttl kedaluwarsa invoice=…` |
| Bayar terlambat | "Masuk ke Poin NEKAT" | `TERLAMBAT` | pembayaran LUNAS_TERLAMBAT + `BAYAR_TERLAMBAT` | `webhook TERLAMBAT` |
| Diperiksa | "Pembayaran sedang diperiksa" | Antrean tinjauan | NOMINAL_TIDAK_COCOK / YATIM | alert |
| COD layak | Opsi "Bayar di tempat" tampil (bila batas terpenuhi) | `status_cod.aktif` + riwayat KPI | `status_cod` | `cod evaluasi akun=… lolos` |

Log tidak pernah memuat token, kunci, nomor VA lengkap, QR string, nama/HP pembayar (ADR §4.2.4, H8).

---

## 14. Kasus uji kunci

| ID | Skenario | Harapan |
|---|---|---|
| TC-PAY-01 | Grup `SENDIRI`, QRIS, PAID dalam TTL | Invoice & pembayaran LUNAS, `lunas_pada = paid_at`, peserta LUNAS |
| TC-PAY-02 | VA closed amount, PAID | Sama dengan 01; kanal tersimpan |
| TC-PAY-03 | E-wallet untuk tagihan grup | Ditolak (K-36), CHECK DB menolak insert |
| TC-PAY-04 | E-wallet pesanan individu gagal lalu coba QRIS; kemudian e-wallet lama ternyata PAID | Pembayaran 1 GAGAL, pembayaran 2 MENUNGGU→LUNAS, kedaluwarsa invoice tidak berubah; PAID pembayaran 1 → **LUNAS_TERLAMBAT** + `BAYAR_TERLAMBAT` sebesar nominal pembayaran 1; tidak ada pelanggaran UK, webhook `200` |
| TC-PAY-05 | Saldo ≥ total | LUNAS tanpa panggilan Xendit, satu `PAKAI_CHECKOUT` |
| TC-PAY-06 | Saldo < total, lalu kedaluwarsa | `PAKAI_CHECKOUT` lalu `SALDO_BALIK` sama nominal; saldo kembali ke awal |
| TC-PAY-07 | Dua checkout bersamaan memakai saldo yang sama | Total debit ≤ saldo awal; saldo tidak pernah negatif |
| TC-PAY-08 | Webhook token salah | `401`, tanpa baris `webhook_event` |
| TC-PAY-09 | Webhook PAID dua kali / bersamaan | Satu efek; kedua `200`; satu `DUPLIKAT` |
| TC-PAY-10 | EXPIRED datang sebelum PAID, GET = PAID | Diproses sebagai PAID |
| TC-PAY-11 | Payload PAID palsu (GET = belum bayar) | Tidak LUNAS |
| TC-PAY-12 | GET nominal beda | NOMINAL_TIDAK_COCOK, invoice DITERBITKAN, tinjauan |
| TC-PAY-13 | `external_id` tak dikenal | `YATIM`, `200`, tinjauan |
| TC-PAY-14 | GET Xendit timeout | `503`, tanpa efek; retry berikutnya diproses |
| TC-PAY-15 | PAID setelah invoice & pembayaran KEDALUWARSA | Pembayaran KEDALUWARSA → **LUNAS_TERLAMBAT** (tidak pernah → LUNAS); `BAYAR_TERLAMBAT` = seluruh nominal ke pembayar; peserta tetap DIKELUARKAN; webhook ulang → `DUPLIKAT` |
| TC-PAY-16b | QR lama LUNAS_TERLAMBAT, tagihan masih aktif | QRIS/VA baru 409 `PEMBAYARAN_TERLAMBAT_ADA`; `bayar-saldo` melunasi sekali (6× paralel → satu debit), QR hidup ditutup (T-065) |
| TC-PAY-16c | Tutup tagihan four-eyes | Pengaju ≠ pemutus (DB), versi, TOTP sekali pakai; 2 pemutus paralel → satu KOREKSI_ADMIN; NOMINAL_TIDAK_COCOK tidak bisa keluar tanpa pengajuan DISETUJUI (trigger) (T-065) |
| TC-PAY-16 | PAID `paid_at` 1 detik sebelum TTL, webhook tiba setelah job TTL | K-47: LUNAS_TERLAMBAT + `BAYAR_TERLAMBAT` = seluruh nominal, peserta tetap DIKELUARKAN, POST bayar berikutnya ditolak (T-061) |
| TC-PAY-17 | Job TTL: GET = PAID | Diproses PAID, tidak dikeluarkan |
| TC-PAY-18 | Grup batal (lunas < 3) setelah 2 akun lunas | 2 `REFUND` (termasuk porsi saldo & biaya admin), invoice tetap LUNAS |
| TC-PAY-19 | Mode `HOST`: selisih cut-off | `SELISIH_HARGA` ke host saja |
| TC-PAY-20 | Host ganti ke bayar semua; anggota membayar QR lama setelah DIGANTI | Pembayaran lama → LUNAS_TERLAMBAT, sesuai K-48 (DEFAULT: `BAYAR_TERLAMBAT` ke saldo anggota); invoice gabungan host tidak berubah; host tidak ditagih ganda untuk anggota yang sudah lunas |
| TC-PAY-21 | Stok habis 1 baris setelah lunas (K-29) | `REFUND` nilai baris, baris lain tetap |
| TC-PAY-22 | Ulang job cut-off | Tidak ada `SELISIH_HARGA` ganda (kunci unik) |
| TC-PAY-23 | Kredit ke akun DIBEKUKAN | Tanpa ledger, DANA_DITAHAN + tinjauan |
| TC-PAY-24 | Akses invoice/saldo akun lain | `404` (CWE-639) |
| TC-PAY-25 | Payload PAID, GET masih PENDING | Tanpa `webhook_event`, `503`; PAID ulang setelah GET = PAID → DIPROSES (bukan DUPLIKAT) |
| TC-PAY-26 | `buatPembayaran` timeout, `xendit_ref` NULL, lalu webhook PAID | GET memakai `external_id` dari DB; LUNAS |
| TC-PAY-27 | Dua `POST /bayar` bersamaan | Satu baris pembayaran; kedua respons memuat instruksi yang sama |
| TC-PAY-28 | Ganti metode, `batalkan` ke Xendit timeout | Tidak ada pembayaran baru; pembayaran lama tetap MENUNGGU |
| TC-PAY-29 | `buatPembayaran` → `NOMINAL_DI_BAWAH_MINIMUM` | Pembayaran GAGAL; `POST /bayar` metode lain berhasil |
| TC-PAY-30 | Refund grup batal dijalankan ulang (crash setelah commit / rerun) | Kunci `refund:{peserta_id}:GRUP_BATAL:{grup_id}` sama → tidak ada `REFUND` ganda |
| TC-PAY-31 | Rerun cut-off dengan percobaan baru | Kunci `refund:{baris_invoice_id}:ALOKASI:{job_cutoff_id}` stabil → tanpa ganda |
| TC-PAY-32 | Header token panjang berbeda / body melebihi batas | `401` tanpa exception / `413` |
| TC-PAY-33 | Production dijalankan dengan kunci test | Start-up gagal (fail closed) |
| TC-COD-01 | 3 minggu lolos berturut | Minggu ke-3: `aktif = true` |
| TC-COD-02 | Lolos, lolos, gagal, lolos | Hitungan 1,2,0,1; tidak aktif |
| TC-COD-03 | Aktif, lalu minggu gagal | Cabut otomatis, hitungan 0, WA |
| TC-COD-04 | Rerun evaluasi minggu yang sama | Tanpa perubahan |
| TC-COD-05 | Total tepat Rp500.000 / Rp500.001 (sebelum saldo) | Boleh / ditolak `COD_MELEBIHI_BATAS` |
| TC-COD-06 | Total Rp600.000, saldo Rp200.000 | Ditolak (P-18: dibanding total sebelum saldo) |
| TC-COD-07 | COD pada tagihan grup lewat API langsung | `422 COD_TIDAK_UNTUK_GRUP` |
| TC-COD-08 | Cabut manual tanpa alasan | Ditolak; dengan alasan → tercatat + log admin |
| TC-COD-09 | COD ditolak saat antar, saldo dipakai | Invoice DIBATALKAN, `SALDO_BALIK`, penolakan masuk KPI |
| TC-COD-10 | Ubah ambang KPI | Versi baru; evaluasi minggu berikutnya memakai versi baru |
| TC-COD-11 | Invoice COD DITERBITKAN melewati `diterbitkan_pada` + 60 menit; job TTL & cron cadangan berjalan | Invoice COD **tidak** berubah; tidak ada `SALDO_BALIK`; reservasi tetap |
| TC-COD-12 | COD terbit | Outbox `CodDiterbitkan` satu kali; pesanan masuk picking tanpa menunggu LUNAS |
| TC-COD-13 | Stok habis 1 baris, nilai < sisa tunai (saldo dipakai) | `sisa_bayar_rp` berkurang, `saldo_dipakai_rp` tetap, tanpa ledger; CHECK lolos |
| TC-COD-14 | Stok habis 1 baris, nilai > sisa tunai | `sisa_bayar_rp = 0`, `SALDO_BALIK` = kelebihan saja, invoice LUNAS |
| TC-COD-15 | Konfirmasi tunai tanpa nomor bukti / peran tidak berhak / jumlah beda | `422` / `403` / `422 JUMLAH_BEDA`; selisih ditutup lewat `tutupSelisih` + `log_admin` |
| TC-COD-16 | Gagal antar melebihi `cod.maks_jadwal_ulang` | Invoice DIBATALKAN `GAGAL_ANTAR`, `SALDO_BALIK` bila saldo dipakai |

---

## 15. Temuan ketidaksesuaian dokumen (untuk diselaraskan, mis. T-047)

| # | Temuan | Dampak | Usulan |
|---|---|---|---|
| T-1 | `group-order.md` B-08 & T-004 §3.9 masih memakai **invoice ongkir terpisah** (`jenis FINAL`, K-10); K-25 sudah mengganti: ongkir masuk satu tagihan. Skema `invoice.ts` sudah menghapus `jenis` | Implementor T-030/T-033 bisa membangun dua tagihan | Perbarui group-order B-08, T-004 §3.9 & `antrean_tinjauan INVOICE_FINAL_BELUM_LUNAS` |
| T-2 | Nama status grup/peserta beda: dokumen flow `MENUNGGU_PELUNASAN`/`TERKONFIRMASI`/`BERGABUNG`; skema `TAGIHAN_TERBIT`/`AKTIF`/`CUT_OFF`/`AKTIF` (peserta) | Kebingungan pemetaan | Satu tabel padanan di group-order §3 |
| T-3 | `group-order.md` A13 (batal mandiri setelah bayar, menunggu K-30) bertentangan dengan **K-40** (tidak bisa batal setelah bayar) | Tombol batal bisa terbangun | Hapus A13 dan jalur batal LUNAS; dokumen ini mengikuti K-40 |
| T-4 | `group-order.md` A5/B-05 "seluruh invoice dibatalkan bila stok habis"; **K-29** sudah memutuskan hanya baris | Refund salah lingkup | Ikuti K-29 (§8.2); sisa pertanyaan di K-49 |
| T-5 | Tidak ada spec alur **pesanan individu** (F-27 "Beli sendiri"), padahal COD & e-wallet hanya ada di sana; `invoice.grup_id` NN dan `pembayaran.metode` CHECK `QRIS|VA` | COD & e-wallet tidak bisa dibangun | Registry: workflow "Pesanan individu" = **Missing**; model data → K-57 |
| T-6 | T-004 §3.14 menyebut "#2 belum final"; keputusan §14 "2" sudah menetapkan nilai KPI = usulan | Teks usang | Perbarui T-004 |
| T-7 | `group-order.md` §5 B-11 hanya GET untuk PAID; dokumen ini mewajibkan GET untuk semua event (urutan acak) | Perilaku EXPIRED-sebelum-PAID | Selaraskan B-11 |
| T-8 | T-004 §3.11 memberi contoh kunci `refund:{peserta_id}:{alasan}:{seq}` (nomor urut) — tidak deterministik, rerun bisa menghasilkan `seq` baru → refund ganda; `group-order.md` memakai `refund:{anggota_id}` | Refund ganda saat retry | Ganti contoh T-004 dengan kunci dari identitas sumber (§8.2): `refund:{peserta_id}:GRUP_BATAL:{grup_id}`, `refund:{baris_invoice_id}:STOK_HABIS`, `refund:{baris_invoice_id}:ALOKASI:{job_cutoff_id}`, `refund:{peserta_id}:SLOT_BATAL:{slot_id}`, `keluhan:{keluhan_id}`. Spec alur keluhan barang (F-24) belum ada |
| T-9 | Skema perlu migrasi: `STATUS_PEMBAYARAN` tambah `LUNAS_TERLAMBAT` (di luar `pembayaran_satu_hidup_uk`); `invoice.metode_bayar` (untuk filter COD); indeks TTL `WHERE status='DITERBITKAN' AND metode_bayar <> 'COD'`; kunci konfigurasi `pembayaran.tenggang_detik`, `cod.batas_per_pesanan_rp`, `cod.maks_jadwal_ulang` | Tanpa migrasi, bayar terlambat melanggar UK (rollback → 5xx berulang) dan COD ikut kedaluwarsa | Masukkan ke task skema K-57 / T-030 |

---

## 16. Keputusan terbuka baru

ID sementara; dipindah ke `project-specs/keputusan-terbuka.md` oleh sesi berikutnya. Sampai diputuskan, berlaku **DEFAULT SEMENTARA** (= rekomendasi).

| ID | Pertanyaan | Pemilik | Rekomendasi / DEFAULT SEMENTARA |
|---|---|---|---|
| K-47 | Pembayaran dengan `paid_at` sebelum batas 60 menit tetapi konfirmasinya baru tiba setelah anggota dikeluarkan otomatis: anggota dihidupkan kembali (bila grup masih menunggu pelunasan) atau dana masuk saldo? | Randy | Job TTL selalu menanyakan status ke Xendit dulu dan menunggu masa tenggang teknis singkat (konfigurasi, diisi Joseph) sebelum mengeluarkan. Setelah dikeluarkan **tidak** dihidupkan kembali; seluruh nominal masuk saldo pembayar (`BAYAR_TERLAMBAT`) — **DIPUTUSKAN 2026-12-24 (sementara), dikerjakan T-061** |
| K-48 | Host memilih "Saya bayar semua" setelah sebagian anggota sudah membayar/sedang membayar tagihan sendiri: siapa yang masuk tagihan gabungan, dan bagaimana bila QR lama tetap dibayar? | Randy | Tagihan gabungan hanya mencakup anggota yang **belum lunas**; QR/VA lama dibatalkan dulu; bila QR lama tetap terbayar setelah diganti → nominal penuh ke saldo anggota itu (`BAYAR_TERLAMBAT`). Host tidak pernah membayar bagian anggota yang sudah lunas |
| K-49 | Stok satu baris habis (K-29) **sebelum** tagihan dilunasi: tagihan diterbitkan ulang dengan nominal baru, atau tagihan tetap dan nilai baris dikembalikan ke saldo setelah lunas? | Randy | Tagihan & QR/VA tetap (hindari balapan pembayaran); setelah lunas nilai baris yang batal langsung dikreditkan `REFUND`; pembeli diberi tahu sebelum membayar |
| K-50 | Sisa bayar setelah dipotong saldo bisa lebih kecil dari nominal minimum kanal Xendit (mis. VA). Apa yang dilakukan? | Joseph | Sistem otomatis mengurangi pemakaian saldo agar sisa = minimum kanal yang dipilih (tagihan tidak bertambah); kanal yang tetap tidak memenuhi disembunyikan. Angka minimum dari dokumentasi/kontrak Xendit di T-029 |
| K-51 | Biaya transaksi Xendit (fee per metode QRIS/VA/e-wallet/pencairan) ditanggung siapa dan apakah ditampilkan ke pembeli? | Efan | Fase 1 ditanggung NEKAT, tidak ditambahkan ke tagihan (sejalan P-19 & biaya admin flat K-26); dicatat sebagai biaya per order (Finance Tracker). Angka dari kontrak Xendit, tidak diisi agen |
| K-52 | KPI COD: (a) pesanan mana yang dihitung (grup + individu?), (b) penyebut "tingkat sukses" (pembatalan karena NEKAT ikut atau tidak), (c) definisi minggu & dasar tanggal pesanan | Randy | (a) semua pesanan grup + individu; (b) pembatalan karena NEKAT (grup batal, stok habis, slot dibatalkan) tidak dihitung; penolakan, tidak diambil, batal setelah kirim dihitung gagal; (c) Senin 00:00–Minggu 23:59 WIB, menurut waktu pesanan mencapai status akhir |
| K-53 | Setelah COD dicabut **manual**: hitungan minggu di-reset? Boleh lolos lagi otomatis? Boleh admin memberi COD manual tanpa 3 minggu? | Randy | Reset ke 0; boleh lolos lagi lewat 3 minggu baru kecuali admin menandai "blokir COD" (kolom baru); admin **tidak** bisa memberi COD manual (hanya lewat KPI, §2) |
| K-54 | Pesanan COD yang sudah dibuat ketika status COD dicabut (otomatis/manual): tetap diantar COD atau harus dibayar di muka? | Randy | Tetap COD (kelayakan dinilai saat checkout); admin boleh membatalkan manual dengan alasan |
| K-55 | Pesanan COD ditolak saat diantar / gagal antar: biaya kirim dibebankan ke pembeli? | Efan | Fase 1 tidak ditagih (saldo tidak boleh negatif, tidak ada mekanisme tagih); sanksi hanya lewat KPI → cabut otomatis; ditinjau ulang setelah data pilot |
| K-56 | "Total" untuk batas COD Rp500.000 (P-18, sebelum saldo) termasuk ongkir dan biaya admin? | Randy | Ya: total tagihan = barang − diskon + biaya admin + ongkir − subsidi ongkir, sebelum potongan saldo |
| K-57 | Model data pesanan individu & COD: `invoice.grup_id` wajib, `pembayaran.metode` hanya QRIS/VA, invoice wajib TTL. Bagaimana diperluas? | Joseph | Migrasi expand: `invoice.grup_id` nullable + `jenis_pesanan` (GRUP/INDIVIDU) dengan CHECK konsisten; kolom `invoice.metode_bayar` (`XENDIT`/`SALDO`/`COD`; `COD` hanya INDIVIDU, tanpa baris `pembayaran` Xendit); `pembayaran.metode` tambah `EWALLET` (hanya INDIVIDU); `STATUS_PEMBAYARAN` tambah `LUNAS_TERLAMBAT`; indeks TTL `WHERE status='DITERBITKAN' AND metode_bayar <> 'COD'`; invoice COD tanpa job TTL 60 menit, `kedaluwarsa_pada` = akhir slot kirim (hanya informasi, tidak dipakai job). Task skema baru sebelum T-030/T-034 |
| K-58 | Uang yang masuk tetapi tidak bisa dipasangkan (pembayaran yatim) atau nominalnya tidak cocok: diapakan? | Joseph | Tidak pernah otomatis LUNAS. Admin meninjau dengan bukti Xendit; bila pemilik jelas → kredit saldo lewat `KOREKSI_ADMIN` four-eyes; bila tidak jelas → refund via Xendit/CS di luar aplikasi, tercatat di log admin |
| K-59 | COD boleh untuk ambil di drop point, atau hanya antar rumah? | Efan | Fase 1 hanya antar rumah (drop point belum punya kasir/penerimaan tunai tercatat) |
| K-60 | Konfirmasi "tunai diterima" COD perlu persetujuan admin kedua (four-eyes)? | Joseph | Fase 1 tanpa four-eyes per transaksi (nilai per pesanan dibatasi Rp500.000), tetapi wajib nomor bukti, peran berhak, `log_admin`, dan rekonsiliasi kas harian oleh admin lain; four-eyes per transaksi diaktifkan bila nilai di atas ambang konfigurasi (kosong) |

---

## 17. Asumsi

| # | Asumsi | Diverifikasi | Risiko bila salah |
|---|---|---|---|
| A-1 | Xendit mendukung kedaluwarsa absolut untuk QR & VA dan dapat menutup QR/VA lebih awal | Belum (T-029) | Pembayaran diterima setelah TTL lebih sering → lebih banyak `BAYAR_TERLAMBAT` |
| A-2 | VA closed amount tersedia untuk bank yang dipakai | Belum (T-029) | Bayar kurang/lebih → lebih banyak NOMINAL_TIDAK_COCOK |
| A-3 | Status Xendit bisa ditanya dengan ID yang tersimpan untuk QR, VA, dan e-wallet | ADR §4.2 (rencana) | Konfirmasi GET tidak bisa → tidak boleh LUNAS |
| A-4 | `pakai_saldo` boolean (pakai maksimum) cukup; pembeli tidak memilih nominal saldo | Tafsiran G-03 | Bila perlu nominal parsial, kontrak §12.1 berubah |
| A-5 | Pesanan individu memakai TTL 60 menit yang sama (F-26 dibaca berlaku umum) | Tafsiran | Bila beda, konfigurasi `ttl_menit` per jenis pesanan |
| A-6 | Konfirmasi tunai COD dilakukan admin (tanpa akun kurir, H13) | H13 | Bila kurir pihak ketiga, perlu kontrak baru |
| A-7 | Nilai KPI COD = usulan §2 (keputusan §14 "2"), disimpan di `ambang_kpi_cod` | keputusan.md | — |
