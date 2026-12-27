# T-023 — Cut-off grup (job J-05)

| Atribut | Nilai |
|---|---|
| Task | T-023, branch `task/T-023-cutoff-grup` |
| Penyusun | Backend Architect (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Sumber wajib | `project-specs/keputusan.md` (K-09, K-11, K-12, K-14, K-15, K-22, K-23, K-24, K-25, K-26, K-29, K-45, P-09, P-16, P-19, P-23, P-26, F-02, F-09, F-10, G-01, G-06), `docs/flow/group-order.md` §3, §4, §5 B-07/B-09/B-10, §6, `docs/flow/pembayaran.md` §3, §8, `docs/spec/engine-harga.md` §4, §5.4–§5.5, `docs/spec/T-010-notifikasi-job.md` §2.1, §4 J-05, `docs/spec/T-022a-engine-grup.md` §1 (total dihitung ulang BigInt), `docs/spec/T-009-kontrak-inventory-source.md` §3–§5 |
| Keputusan baru | CO-01–CO-09 di `project-specs/keputusan-terbuka.md` |

Tidak ada angka harga, margin, modal, atau MOQ di kode maupun dokumen ini. Semua nilai berasal dari snapshot tagihan (K-15), engine harga (modal terkini), dan konfigurasi.

## 1. Lingkup

**Dibangun**

| Bagian | Berkas |
|---|---|
| Domain murni: evaluasi status grup saat cut-off, alokasi FIFO, harga final, kredit (BigInt), kunci idempotensi, port | `packages/domain/src/grup/cutoff.ts`, `port-cutoff.ts` |
| Repo: lease `job_run`, baca data di dalam kunci, satu transaksi per grup, tutup slot, klaim stok grup lain | `packages/db/src/repo/cutoff-grup.ts` |
| Worker: antrean `slot-cutoff` (cron tiap menit, `singleton`), orkestrator, port stok (InventorySource + retry), port harga (engine harga atas snapshot katalog) | `apps/worker/src/cutoff/*`, `worker.ts`, `main.ts` |
| Migrasi expand-only 0010: trigger menolak isi keranjang & anggota baru bila grup tidak lagi DIBUKA/AKTIF | `packages/db/migrasi/0010_cutoff_grup_t023.sql` |

**Ditunda (port/TODO, bergantung task lain — tidak mengarang aturan)**

| Hal | Bergantung | Perilaku sekarang |
|---|---|---|
| Penerbitan tagihan, reservasi stok, pilihan cara bayar, baris diskon/subsidi | T-033 | Cut-off membaca apa pun yang ditulis T-033; data tidak konsisten → DITAHAN |
| Job TTL J-01 (kedaluwarsakan tagihan, keluarkan peserta) | T-030 lanjutan | Grup dengan tagihan DITERBITKAN / peserta MENUNGGU_BAYAR → `MENUNGGU_TAGIHAN`; slot tidak ditutup; diulang tiap menit. Alert `CUTOFF_TERTAHAN` belum dikirim (hanya log) |
| Pilihan K-11 "lanjut harga satuan" | J-04 / T-033 (sebelum batas terbit) | Grup tanpa tagihan saat cut-off → BATAL (CO-01) |
| Penyelesaian DITAHAN oleh admin (G7/G8) dan batas tahan F-13 (J-10) | T-039, T-023b | Grup tetap DITAHAN + tinjauan `GRUP_DITAHAN` |
| Ongkir pasca cut-off, daftar antar, `SlotDitutup` → J-08 | T-031/T-040 | Tidak ada; picking tetap masuk outbox |
| Pengiriman WA dari outbox | T-035/T-016 (`wa-kirim`) | Baris outbox WA ditulis; pengirim belum ada |
| Kolom `job_run.heartbeat_pada/cursor/hasil` (T-010) | migrasi T-010 | Heartbeat = perpanjang `lease_sampai` |

## 2. Alur job J-05

Antrean `slot-cutoff`, cron `* * * * *`, policy `singleton`.

1. `slotJatuhTempo`: slot `DIBUKA`/`DITUTUP` dengan `cut_off_pada ≤ sekarang` dan `job_run(cutoff:{slot_id})` belum `SELESAI`.
2. `ambilLease(cutoff:{slot_id})` (lease 5 menit). Lease dipegang worker lain dan belum habis → slot dilewati. Run > 2 menit setelah cut-off → log `CUTOFF_TERLAMBAT`.
3. Untuk setiap grup berstatus `DIBUKA`/`AKTIF`/`TAGIHAN_TERBIT` (urut id, mulai setelah kursor `job_run.cursor`, maks 500 per putaran; migrasi 0011). Kursor disimpan bila batas tercapai dan kembali ke awal setelah ekor tercapai, sehingga grup yang macet di depan tidak membuat grup siap kelaparan:
   1. `evaluasi` (snapshot baca tanpa kunci). Bila hasilnya `BUTUH_EKSTERNAL`, ambil **di luar transaksi**: konfirmasi stok (InventorySource) dikurangi klaim grup lain (CO-06), lalu harga cut-off dari engine harga (cache per gudang maks. 30 dtk yang hanya dipakai ulang bila sidik versi harga/modal SKU yang diminta — dibaca segar tiap panggilan — tidak berubah, T-054). Galat sementara atau hasil yang lebih tua dari `INVENTORY_MAKS_UMUR_DATA_MENIT` (P-10) → `SEMENTARA`: tanpa transaksi, dicatat, dicoba putaran berikutnya (cron tiap menit ≈ backoff 60 dtk). Percobaan ke-5 → DITAHAN `STOK_TIDAK_TERKONFIRMASI` (T-009 §4). Galat permanen (mis. KONFLIK_IDEMPOTENSI) → DITAHAN langsung. **Harga cut-off SEMENTARA (T-055):** galat DB/jaringan sementara di port harga (SQLSTATE 40001, 40P01, 55P03, 57014, 57P01–03, 08000/08001/08003/08004/08006, kode jaringan Node) → tanpa transaksi, peristiwa `CUTOFF_HARGA_SEMENTARA` (kode galat) tiap kejadian, hitungan terpisah `HARGA_SEMENTARA`; putaran ke-30 sejak kemajuan terakhir (`BATAS_PERCOBAAN_HARGA_SEMENTARA`, konstanta teknis ≈ 30 menit) → DITAHAN `HARGA_TIDAK_TERSEDIA` + tinjauan `penyebab: HARGA_SEMENTARA_BERULANG` + alert `CUTOFF_HARGA_SEMENTARA_DITAHAN`. Harga yang memang tidak ada / galat permanen → DITAHAN `HARGA_TIDAK_TERSEDIA` langsung (gagal tertutup).
   2. `terapkan`: **satu transaksi** — kunci (§4), baca ulang semua baris, evaluasi ulang dengan data luar, lalu terapkan. Bila data luar tidak lagi mencakup kebutuhan → `BUTUH_EKSTERNAL`, tanpa efek; diulang putaran berikutnya.
   3. Galat transaksi:
      - Galat nominal (angka di luar batas aman, mis. `total_rp` invoice > 2^53 yang ditolak `keRupiah`) → transaksi terpisah: DITAHAN `DATA_TIDAK_KONSISTEN` + tinjauan + `log_audit CUTOFF_DITAHAN_GALAT`.
      - Galat lain (kecuali SQLSTATE balapan/beban 40001/40P01/55P03/57014/57P0x/08xxx dan galat jaringan tanpa SQLSTATE: ECONNRESET/ETIMEDOUT/…, "Connection terminated") dicatat sebagai `log_audit CUTOFF_PERCOBAAN_GAGAL`. Hitungan **berturut-turut**: direset (`CUTOFF_PERCOBAAN_RESET`, hanya bila ada percobaan gagal tertunda) setiap kali grup menunjukkan kemajuan (`MENUNGGU_TAGIHAN`). Percobaan ke-5 → DITAHAN `DATA_TIDAK_KONSISTEN` + tinjauan. `BUTUH_EKSTERNAL` yang berulang setelah data luar diambil ikut dihitung. Untuk grup DIBUKA/AKTIF (tidak bisa DITAHAN) catatan dibatasi 5 baris berturut-turut, jadi log tidak tumbuh tanpa batas.
   4. Perpanjang lease. Lease hilang → berhenti; worker lain melanjutkan.
4. Semua grup sudah final → `tutupSlot`: slot `DITUTUP` + `job_run SELESAI` dalam satu transaksi, setelah diperiksa ulang di bawah kunci.

Galat satu grup tidak menghentikan grup lain. Transaksi grup itu rollback dan dicoba lagi di putaran berikutnya. Log hanya memuat kode, ID, dan nama kelas galat.

## 3. Keputusan per grup (domain `evaluasiCutoff`)

Semua keputusan dihitung dari **baris yang dibaca di dalam kunci**, tidak pernah dari cache `grup.total_belanja_rp` (T-022a §1). Penjumlahan uang memakai BigInt. Nilai di luar batas bilangan bulat aman (termasuk bigint PG > 2^53, yang dibaca sebagai teks) → DITAHAN `DATA_TIDAK_KONSISTEN`.

| Kondisi | Hasil | Status grup / `alasan_status` | Uang | Outbox |
|---|---|---|---|---|
| `DIBUKA`/`AKTIF`, tagihan belum terbit (G9) | `BATAL_TANPA_TAGIHAN` | `BATAL` / `TAGIHAN_TIDAK_TERBIT`; peserta `AKTIF → BATAL` | — | WA-08b `grup_batal` ke akun berbarang |
| `TAGIHAN_TERBIT`, ada tagihan DITERBITKAN atau peserta MENUNGGU_BAYAR | `MENUNGGU_TAGIHAN` | tetap | — | — |
| Akun lunas AKTIF < `grup.min_akun` (G4, K-12) | `BATAL_KURANG_AKUN_LUNAS` | `BATAL` / `KURANG_AKUN_LUNAS`; peserta `LUNAS → DIREFUND` (pembayar beku → `DANA_DITAHAN` + `kredit_tertahan_rp` + tinjauan `DANA_DITAHAN`); `AKTIF → BATAL`; reservasi `DILEPAS` | `REFUND` `refund:{peserta}:GRUP_BATAL:{grup}` = Σ nilai baris aktif peserta (barang, diskon, biaya admin K-26, ongkir K-25, subsidi). Σ per invoice **wajib** = `total − sudah kembali`; selain itu DITAHAN (CO-10) | WA-08 `grup_batal_dana` (nominal) ke pembayar; WA-08b ke akun berbarang lain yang aktif |
| ≥ min akun, tetapi peserta lunas/pembayar tidak AKTIF (DIBEKUKAN/DIHAPUS) | **T-070 (CO-05, L-02, DIPUTUSKAN 2026-12-24 sementara): tidak menahan grup** → ikut `KUNCI_HARGA` | grup `HARGA_TERKUNCI`; peserta itu `TERKUNCI` + `dana_ditahan` (A8 → `DANA_DITAHAN`) bila ada kredit | Semua kredit cut-off peserta itu (selisih, refund alokasi, refund ongkir & biaya admin A8) **tidak** ditulis ke ledger: rinciannya `kredit_tertahan` (sumber + nominal) + `kredit_tertahan_rp` + tinjauan `DANA_DITAHAN` (`alasan: CUTOFF`). Ledger yang menolak akun pembayar di dalam transaksi (L-02) diperlakukan sama — tidak pernah melempar. Dilepas four-eyes (T-065) setelah akun peserta **dan** pembayar AKTIF, dengan kunci ledger asli | Barang tetap dipicking (F-10); akun tidak aktif tanpa WA; kredit tertahan tidak disebut di WA pembayar |
| Stok gagal dikonfirmasi | `DITAHAN` `STOK_TIDAK_TERKONFIRMASI` | idem | — | idem |
| Ada baris teralokasi tetapi modal/harga cut-off tidak tersedia | `DITAHAN` `HARGA_TIDAK_TERSEDIA` | idem | — | idem |
| Produk kena PPN, φ belum dikonfigurasi / rusak | `DITAHAN` `PPN_BELUM_DIKONFIGURASI` | idem | — | idem |
| PG-1 / PG-4 gagal (P-09, P-26, P-16) | `DITAHAN` `DI_BAWAH_MODAL` | idem | — | idem |
| Selain itu (G5) | `KUNCI_HARGA` | `HARGA_TERKUNCI`; peserta `TERKUNCI` (A7) atau `DIREFUND` (A8); reservasi teralokasi `TERPAKAI`, lainnya `DILEPAS` | §3.1. T-070 (PK-14, O-13): `penanggungan_ongkir` dicatat (tidak menahan grup): `GRATIS_ONGKIR` (subsidi peserta yang dikirim), `ALOKASI_PARSIAL` (ongkir bruto A8), `PESERTA_DIKELUARKAN` (ongkir bruto peserta yang tagihannya tidak lunas); kunci `tanggung:{grup}:{alasan}:{peserta}` | `picking:{grup}:v1` (bila Σ alokasi > 0) + tepat satu WA per akun (11/07b/07) |

### 3.1 Harga final & kredit (engine-harga §5.4–§5.5)

Per baris BARANG milik peserta lunas: `D` = harga dibayar, `q` = qty, `P` = potongan baris, `S` = subsidi ongkir baris, `Mc` = modal terkini, `H_c` = harga sel cut-off untuk level yang sama, `φ` = faktor PPN (1 bila bebas PPN). `X ≥ₚ Y` berarti `X × φ_penyebut ≥ Y × φ_pembilang`.

```
a    = alokasi FIFO lunas_pada (F-09), unit utuh: min(q, ⌊sisa/isi⌋)
F    = a = 0 ? null : min(D, H_c)          // H_c tidak valid → F = D (peringatan di log_audit)
syarat: F >ₚ Mc  dan  (D·a − P_a − S_a) ≥ₚ Mc·a   // gagal → DITAHAN DI_BAWAH_MODAL
P_a  = ⌊P·a/q⌋ ; S_a = a > 0 ? S : 0
T    = F·a − P_a
L    = S_a + ⌈Mc·a·φ_pemb / φ_pen⌉           // lantai nilai bersih (P-23, CHECK DB)
T'   = max(T, L)                              // nilai_bersih_final_rp
selisih  = (D·a − P_a) − T'                   // → selisih:{grup}:{peserta} (Σ per peserta)
refund   = (D·q − P) − (D·a − P_a)            // → refund:{baris}:ALOKASI:cutoff:{slot}
ditahan  = T' − T                             // "biaya admin (penyesuaian pagar modal)", dicatat log_audit
```

Invarian yang dites (unit properti & PG): `refund + selisih + T' = D·q − P`; `Mc < F ≤ D` (P-19, PG-7); `T' ≥ Mc·a + S_a` saat `a > 0`; kredit ≥ 0. Σ kredit per invoice + yang sudah kembali ≤ `total_rp`; domain memeriksa ini lebih dulu, lalu ledger T-021 menegakkannya lagi.

**A8** (semua baris barang peserta `a = 0`): selain refund alokasi, ongkir bersih peserta (`ONGKIR + SUBSIDI_ONGKIR`) dikembalikan lewat `refund_ongkir:{invoice}:{peserta}`. Biaya admin (`BIAYA_ADMIN` + `BIAYA_ADMIN_PAGAR`) **ikut kembali** (CO-04, DIPUTUSKAN 24 Des 2026 sementara; T-068) lewat `refund:{peserta}:BIAYA_ADMIN_A8:{grup}`, termasuk dalam pagar Σ kredit per invoice; rinciannya tetap dicatat di `log_audit.data.biayaAdminA8`.

**WA tepat satu per akun** (kunci bersama `wa:grup_dikunci:grup:{g}:{akun}`): pembayar dengan unit tak teralokasi → WA-11 `alokasi_parsial`; pembayar dengan kredit > 0 → WA-07b `grup_dikunci_poin`; selain itu (termasuk anggota non-pembayar mode HOST) → WA-07 `grup_dikunci`. Kredit selalu masuk ke **akun pembayar invoice** (G-06b).

## 4. Urutan kunci (dicatat di `pembayaran.md` §3.5)

Transaksi grup: `grup` FOR UPDATE → `slot_kirim` FOR SHARE (cut-off wajib sudah lewat, bila belum → `DILEWATI`) → `reservasi_stok` grup (posisi "stok SKU", urut id) → `peserta_grup` FOR UPDATE (urut id) → `kunciLedgerBatch` (invoice → akun FOR SHARE → akun_saldo, urut id) → baca data → tulis `baris_invoice`, ledger, peserta, reservasi, grup, outbox, tinjauan, `log_audit`.

Tutup slot: semua `grup` slot FOR UPDATE (urut id) → `slot_kirim` FOR UPDATE → hitung ulang grup yang belum final → `job_run`. Urutan ini tidak bisa deadlock dengan transaksi grup maupun dengan "buat grup" T-022a (yang mulai dari `slot_kirim` FOR SHARE tanpa memegang kunci grup).

## 5. Idempotensi & konkurensi

- Status grup adalah checkpoint: setiap transisi berupa update bersyarat `WHERE status IN (asal)` di bawah kunci grup. Kolom cut-off `baris_invoice` hanya ditulis bila masih kosong.
- Kunci unik: ledger (`selisih:`, `refund:…:GRUP_BATAL:…`, `refund:…:ALOKASI:cutoff:{slot}`, `refund_ongkir:`), outbox (`wa:…`, `picking:{grup}:v1`), tinjauan (unik terbuka). `jobCutoffId` = `cutoff:{slot_id}` (identitas stabil, bukan id percobaan).
- Konfirmasi stok: `konfirmasi:{grup}:v{putaran×1000 + n}`. n = urutan SKU terurut di kebutuhan grup; putaran = menit sejak cut-off. Dua worker di menit yang sama memakai satu konfirmasi. Putaran berikutnya selalu mengonfirmasi ulang, sehingga hasil lama tidak dipakai lagi setelah stok atau klaim grup lain berubah (skenario A/B audit). `dataPada` yang lebih tua dari batas umur ditolak (CO-07).
- Kunci refund ALOKASI tetap `refund:{baris}:ALOKASI:cutoff:{slot}`, sesuai T-021 dan T-010. Pagar di ledger T-021 (putaran 1–2):
  - ALOKASI **maksimal satu entri per baris**, apa pun slotnya (cek kode + indeks unik parsial `ledger_refund_alokasi_satu_per_baris_uk`).
  - Σ REFUND per baris (STOK_HABIS + ALOKASI) ≤ `D·q − P`.
  - Per peserta per invoice: Σ REFUND baris barangnya + Σ SELISIH_HARGA peserta + kredit baru ≤ Σ `(D·q − P)` baris BARANG aktif peserta. SELISIH dicatat per peserta, jadi pagarnya per peserta, bukan per baris. Peserta tanpa baris BARANG (fixture lama T-021) hanya dijaga pagar per invoice.
  - Probe G6 (pindah slot → refund kedua) dan kombinasi ALOKASI slot lain + STOK_HABIS dites ditolak.
- **Untuk T-034/K-29:** refund STOK_HABIS **setelah cut-off** harus memakai nilai yang menjadi kewajiban, yaitu `T'` (`nilai_bersih_final_rp`), bukan `D·a − P_a` dan bukan nilai bruto `D·q`. Sisanya sudah kembali lewat ALOKASI/SELISIH. Sebelum cut-off nominalnya `D·q − P`. Pagar per peserta menolak nominal yang lebih besar (dites).
- Lease hanya mencegah putaran ganda yang boros. Dua worker dengan lease kedaluwarsa tetap menghasilkan efek sekali (dites).

## 6. Tolak perubahan keranjang setelah cut-off

Lapisan aplikasi (T-022a, sudah ada): `cekBolehUbahKeranjang` menolak ubah barang, gabung, dan keluar bila `sekarang ≥ cut_off` atau slot bukan DIBUKA, walaupun job terlambat (M-01). Lapisan DB (baru, migrasi 0010): trigger `item_keranjang` dan `peserta_grup` juga menolak (`grup_tutup`, SQLSTATE 23514) bila status grup bukan `DIBUKA`/`AKTIF`, misalnya grup BATAL karena cut-off. Fungsi trigger diganti dengan `CREATE OR REPLACE`, tanpa perubahan tabel. Jurnal 0010 berada setelah 0009 (#42, sudah di main).

### 6.1 Pagar status & snapshot (migrasi 0010, putaran 1 audit)

| Trigger | Menolak |
|---|---|
| `grup_status_maju` | Perubahan dari BATAL/GAGAL/SELESAI; status pasca cut-off (CUT_OFF, DITAHAN, HARGA_TERKUNCI, LANJUT_SATUAN, DIPROSES) kembali ke DIBUKA/AKTIF/TAGIHAN_TERBIT; HARGA_TERKUNCI/DIPROSES → CUT_OFF/DITAHAN/LANJUT_SATUAN |
| `peserta_grup_tidak_mundur_setelah_kunci` | TERKUNCI (dan sesudahnya) → LUNAS; DANA_DITAHAN → LUNAS (hanya ke DIREFUND lewat admin, F-10) |
| `baris_invoice_snapshot_tetap` (INSERT/UPDATE/DELETE) | Kolom cut-off (`harga_final_rp`, `modal_cutoff_rp`, `nilai_bersih_final_rp`, `qty_teralokasi`) berubah setelah terisi. Pada invoice final (LUNAS, KEDALUWARSA, DIBATALKAN, DIGANTI): INSERT/DELETE baris; perubahan `harga_dibayar`, `modal_snapshot`, `qty`, `potongan`, `subsidi`, `nilai`, `invoice_id`, `peserta_id`, `level_harga`, `satuan_jual_id`, `bebas_ppn`, `jenis`, `versi_harga`, `ppn/dpp_baris`. Pada invoice LUNAS: perubahan `dibatalkan`/`dibatalkan_alasan` — jalur K-29 (batal per baris setelah lunas) **belum ada** dan wajib melonggarkan trigger ini secara eksplisit saat dibangun (T-033/T-034) |
| `reservasi_stok_invoice_final` (INSERT/UPDATE/DELETE) | INSERT/DELETE reservasi atau perubahan baris/SKU/gudang/qty pada invoice final; status mundur (dari DILEPAS, atau ke AKTIF). Cut-off & pelepasan (AKTIF → TERPAKAI/DILEPAS, TERPAKAI → DILEPAS) tetap boleh |
| `keranjang_tolak_grup_tutup` | INSERT keranjang atau `UPDATE grup_id` ke grup yang bukan DIBUKA/AKTIF atau tagihannya sudah terbit |

Indeks unik parsial `ledger_refund_alokasi_satu_per_baris_uk` (0010, tidak dimodelkan di skema Drizzle). Migrasi 0011 (expand): `job_run.cursor`. Kursor yang bukan UUID diabaikan (mulai dari awal). `dataPada` konfirmasi stok yang lebih dari 60 dtk di masa depan → SEMENTARA.

## 7. Tes

| Tes | Berkas | Isi |
|---|---|---|
| Unit domain (29) | `packages/domain/src/grup/cutoff.test.ts` | semua cabang §3, P-23, subsidi, PPN ≥ₚ, FIFO + isi > 1, A8, HOST, overflow BigInt, pagar dana, properti uang 400 kasus acak, kunci |
| Unit worker (14) | `apps/worker/src/cutoff/job.test.ts`, `harga.test.ts` | lease dilewati/hilang, data luar di luar transaksi, stok SEMENTARA → DITAHAN ke-5, galat berulang → DITAHAN (SQLSTATE balapan tidak dihitung), kursor (batasGrup=2), kunci per putaran, replay basi ditolak, port harga gagal tertutup |
| Integrasi PG16 (19) | `apps/worker/src/cutoff/cutoff.int.test.ts` | BATAL tanpa tagihan + trigger 0010; BATAL kurang lunas (refund penuh, `cariSelisihSaldo` kosong); pembayar beku → DANA_DITAHAN; harga turun (selisih tepat, picking valid skema, rerun tanpa efek); stok kurang FIFO + A8; DI_BAWAH_MODAL; Inventory gagal; menunggu J-01; lease; **paralel: 8 transaksi + 4 worker serentak → efek tepat sekali**; klaim stok grup lain; pagar terlalu awal; **putaran 1:** probe G6 (reset ditolak trigger, pindah slot + kunci ALOKASI baru → MELEBIHI_DIBAYAR, saldo tetap); `total_rp` > 2^53 → DITAHAN + tinjauan; kursor; stok basi A/B; G4 + DANA_DITAHAN; stok sementara 5×; galat berulang 5× |

## 8. Catatan untuk task lain

- **T-033**: tulis `peserta.cara_kirim` sebelum tagihan terbit (tanpa itu → DITAHAN). Jaga Σ nilai baris aktif per invoice = `total − sudah kembali` (K-29 per baris) agar refund grup batal tidak DITAHAN. Isi `reservasi_stok` per baris BARANG.
- **T-030/J-01**: tanpa J-01, grup dengan tagihan tak terbayar menunggu selamanya. Tambahkan alert `CUTOFF_TERTAHAN` pada `cut_off + tenggang + 5 menit`.
- **T-039**: aksi admin untuk DITAHAN wajib menjalankan ulang `evaluasiCutoff` dengan data terkoreksi (tanpa override di bawah modal).
- **T-033 — penulisan tagihan (putaran 3 audit R1):** `baris_invoice`, `reservasi_stok`, dan `invoice_peserta` hanya boleh ditulis selagi invoice **DITERBITKAN**. Penulis **mengunci invoice lebih dulu** (`SELECT … FOR UPDATE`, urutan §4). Trigger membaca status invoice lama & baru dengan `FOR SHARE`, sehingga transisi ke LUNAS dan penulisan baris saling menunggu; yang datang belakangan melihat status terbaru dan ditolak bila sudah final (dites dengan dua koneksi). Setelah LUNAS, isi invoice (pembayar, nominal & komponen, `lunas_pada`) dan `invoice_peserta` (insert/hapus/`aktif`) tetap (trigger `invoice_lunas_tetap`, `invoice_peserta_tetap`). Pergantian ke invoice gabungan (K-17) harus selesai sebelum invoice mana pun LUNAS.
- **T-033/T-034 — jalur K-29 vs trigger `baris_snapshot_lunas`:** setelah LUNAS hanya satu perubahan baris yang diizinkan, yaitu bentuk K-29: baris BARANG `dibatalkan` false → true dengan `dibatalkan_alasan = STOK_HABIS`, tanpa kolom lain berubah, tidak bisa dibuka lagi. Jalur K-29 penuh (notifikasi, reservasi, kebutuhan stok) dibangun di T-033/T-034 di atas pengecualian ini. Urutan sah: tandai batal → refund `refund:{baris}:STOK_HABIS` di transaksi yang sama (baris yang dirujuk tetap dihitung di pagar per peserta walau sudah dibatalkan).
- **Nominal refund STOK_HABIS:** sebelum cut-off = `D·q − P` (nilai bersih yang dibayar untuk baris itu, bukan bruto `D·q`). Setelah cut-off = `T'` (`nilai_bersih_final_rp`), karena sisanya sudah kembali lewat ALOKASI/SELISIH. Pagar ledger per baris & per peserta menolak nominal yang lebih besar.
- **Ledger T-021 (R2):** SELISIH_HARGA wajib punya tautan `invoice_peserta` AKTIF dan minimal satu baris BARANG peserta di invoice itu. Semua sumber yang diikat ke peserta (GRUP_BATAL, SLOT_BATAL, SELISIH, REFUND_ONGKIR) kini mewajibkan tautan aktif.

## 9. Utang teknis

- Pemuatan snapshot katalog di port harga worker menduplikasi `LayananKatalog#susun` (apps/api). Satukan ke modul bersama (CO-08).
- Validasi ulang modal di bawah kunci (temuan INFO 5) belum dilakukan: modal cut-off diambil dari snapshot di luar transaksi (≤ umur data P-10). Kolom cut-off sekali tulis + pagar ledger membatasi dampaknya.
- **T-023b — kesegaran modal di cut-off (TEMUAN T-044 #1, diperbaiki):** sebelumnya batas "≤ umur data P-10" di atas tidak benar-benar ditegakkan. Port harga worker hanya memeriksa umur modal lewat `KonfigurasiHarga.batasUsiaModalMenit`, padahal worker memberi `KONFIGURASI_HARGA_BAWAAN` (null), dan `maksUmurDataMenit` hanya dipakai untuk status stok. Akibatnya modal Gudang yang berjam-jam tidak disinkron tetap dikunci sebagai `modal_cutoff_rp`. Kini batas usia modal diturunkan oleh `batasUsiaModalP10(sumber, maksUmurDataMenit)` (`@nekat/domain`), fungsi yang juga dipakai checkout API (`server.ts` → `LayananCheckout.batasUsiaModalMenit`), jadi sumbernya sama: `INVENTORY_MAKS_UMUR_DATA_MENIT`, dan mode `local` → tanpa batas. Port memeriksa `cekKesegaranModal` per satuan. Modal yang lebih tua dari P-10, waktu data kosong, atau waktu data di masa depan → `modalRp` null → grup DITAHAN `HARGA_TIDAK_TERSEDIA` tanpa ledger (G7 lepas tahanan dan J-05 memakai port yang sama). Bila `konfigurasiHarga.batasUsiaModalMenit` juga terisi, dipakai yang lebih ketat. Nilai P-10 tidak sah di mode non-local → setiap panggilan port mengembalikan `harga: null` (gagal tertutup); checkout dalam kasus yang sama → layanan null → 503. Tes: `apps/worker/src/cutoff/harga.test.ts` (unit), `temuan-modal-basi.int.test.ts` (PG nyata).

## 10. Catatan untuk Reality Checker & task lain (putaran 1)

- **Refund ongkir A8 mode HOST:** refund memakai baris ONGKIR/SUBSIDI_ONGKIR **milik peserta itu**. T-033 wajib menaruh ongkir per peserta pada invoice gabungan (K-25: host bayar → satu ongkir). Kalau ongkir hanya ada di baris host, peserta non-host A8 tidak mendapat refund ongkir.
- **Status `CUT_OFF`** ada di skema dan dihormati trigger, tetapi belum ditulis kode mana pun (CO-02).
- **Hapus akun (UU PDP, K-35):** trigger 0010 hanya memeriksa INSERT/UPDATE dan DELETE item keranjang grup. Jalur DELETE/anonimisasi akun (`anonimkan_akun`) tidak menghapus keranjang/peserta, jadi tidak terhalang. Bila T-0xx kelak menghapus item keranjang grup tutup, jalur itu perlu pengecualian eksplisit.
- **Syarat rilis:** J-01 (TTL tagihan) dan alert `CUTOFF_TERTAHAN` wajib ada sebelum produksi. Tanpa keduanya, grup dengan tagihan tak terbayar menunggu selamanya tanpa alarm.
