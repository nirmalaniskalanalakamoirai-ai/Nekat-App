# T-033b — Checkout grup (backend): penerbitan tagihan

| Atribut | Nilai |
|---|---|
| Task | T-033b (sub-task T-033), branch `task/T-033b-checkout-tagihan` |
| Basis | `origin/main` + merge `origin/task/T-032-diskon-gratis-ongkir` (PR #52) + `origin/task/T-033a-ttl-tagihan` (PR #53). **Merge setelah #52 dan #53** |
| Penyusun | Payments & Billing Engineer (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Sumber wajib | `CLAUDE.md` (aturan harga), `keputusan.md` K-12, K-15, K-17, K-22, K-23/K-24, K-25, K-29, K-37, K-44 (terbuka), P-08/P-19, P-13/P-15/P-20, F-05, G-04, G-07; `keputusan-terbuka.md` GR-02, LG-01, ONG-04, DS-11; `docs/flow/group-order.md` B-05/G2/§8.1; `docs/flow/pembayaran.md` §3.5, §4.1 I1/I2, §5.6, §9; `docs/flow/ongkir-slot.md` §6.2; spes T-023 §8, T-031 §6a, T-032 §5a, T-033a §7, T-022a §1 |
| Migrasi | **0014** `0014_checkout_tagihan_t033b.sql` (expand-only) |
| Keputusan baru | CK-01–CK-10 di `project-specs/keputusan-terbuka.md` |
| UI | T-033c (terpisah). Task ini hanya backend |

Tidak ada angka bisnis di kode, seed, maupun dokumen ini. Harga & modal dari engine harga (snapshot katalog yang sama dengan kartu, PG-6); biaya admin, minimum belanja, TTL, β dari tabel `konfigurasi`; tarif ongkir dari panel admin T-031. Semua kosong bawaan → tidak ditagih (biaya admin) atau gagal tertutup (TTL, β, tarif).

## 1. Lingkup

| Bagian | Berkas |
|---|---|
| Domain murni: `susunTagihanGrup`, `cekBolehTerbit`, `sidikCheckout`, `rangkumMuatanGrup`, kunci WA/idempotensi, `GalatCheckout` | `packages/domain/src/checkout/` |
| Versi harga dari TabelHarga (`kunciVersiHargaTabel`) | `packages/domain/src/harga/hitung.ts` |
| Repo: baca (tanpa kunci), data ongkir grup, promo aktif, saldo, ubah tujuan, Siap, **terbitkan** (satu transaksi) | `packages/db/src/repo/checkout.ts` |
| LG-01: `selesaikanTujuan` (id atau kode drop point), Siap dicabut saat isi keranjang berubah | `packages/db/src/repo/grup.ts`, `packages/domain/src/grup/port.ts`, `apps/api/src/grup/rute.ts` |
| Layanan + rute API | `apps/api/src/checkout/{layanan,rute}.ts`, `server.ts`, `app.ts` |
| Migrasi 0014 | `packages/db/migrasi/0014_checkout_tagihan_t033b.sql` |

## 2. API (sesi pembeli `autentikasiPembeli` + CSRF pada mutasi)

| Metode & path | Body | Sukses | Galat utama |
|---|---|---|---|
| `GET /api/grup/:kode/checkout[?mode=HOST]` | — | 200 pratinjau | 404 (kode tidak ada / bukan peserta) |
| `PUT /api/grup/:kode/tujuan` | `{ tujuan }`: `{jenis:"ALAMAT",alamatId}` \| `{jenis:"DROP_POINT",dropPointId}` \| `{jenis:"DROP_POINT",dropPointKode}` | 204 | 403 `ZONA_BERBEDA`/`LUAR_ZONA`, 422 `TUJUAN_TIDAK_VALID`, 409 `GRUP_TUTUP`/`SLOT_DITUTUP` |
| `PUT /api/grup/:kode/siap` | `{ siap, pakaiSaldo?, totalDilihatRp }` (`totalDilihatRp` wajib saat `siap = true`) | 204 | 409 `CHECKOUT_BERUBAH` (+`totalTerbaruRp`), idem |
| `POST /api/grup/:kode/tagihan` | `{ caraBayar: SENDIRI\|HOST, pakaiSaldo, kunciIdempotensi?, totalDisetujuiRp? }` (`totalDisetujuiRp` wajib bila HOST atau pakai saldo) | 201 baru / 200 ulang | 403 `BUKAN_HOST`, 409 `KURANG_AKUN`/`ANGGOTA_BELUM_SIAP`/`TUJUAN_BELUM_DIPILIH`/`MELEWATI_BATAS_TERBIT`/`TAGIHAN_SUDAH_TERBIT`/`CHECKOUT_BERUBAH`, 422 `PRODUK_TIDAK_TAYANG`/`STOK_KURANG` (+`satuanJualIds`)/`NOMINAL_TIDAK_VALID`/`DI_BAWAH_MODAL`, 503 `STOK_SEDANG_DICEK`/`ONGKIR_TIDAK_TERSEDIA` (+`kodeOngkir`)/`KONFIGURASI_BELUM_SIAP`/`GRUP_SIBUK` |

- **Body ketat**: harga, berat, ongkir, nominal, `akunId` dari klien → 400 (dites). `akunId` hanya dari sesi.
- **Pratinjau**: tagihan akun sesi (baris: nama, qty, harga, jenis harga, subtotal; total potongan, biaya admin, ongkir dengan `ongkirPerkiraan: true` (ONG-04), subsidi, status PPN, gratis ongkir P-27 dengan alasan & jalan keluar, perkiraan saldo), jumlah anggota belum Siap (tanpa nama), total yang disetujui akun sesi saat Siap (CK-11), dan — hanya bila host meminta eksplisit `?mode=HOST` (R-1) — ringkasan **bayar semua** dengan nama samaran & total per anggota (K-32). Rincian masalah untuk anggota non-host hanya memuat id satuan jual miliknya sendiri. Tanpa modal, versi harga, potongan per baris (DS-11b), alamat, koordinat, HP.
- `Cache-Control: no-store`; batas laju per akun (60/menit umum, 10/menit POST tagihan; teknis).
- Env baru `VERSI_HARGA_KUNCI` (≥ 32 karakter, rahasia): HMAC `baris_invoice.versi_harga`. Kosong → rute 503.

## 3. Domain `susunTagihanGrup`

Masukan dibaca server: peserta hidup ber-akun AKTIF (keranjang, cara kirim, level akun DS-03, Siap, pakai saldo), snapshot katalog gudang grup, konfigurasi, aturan promo aktif + pemakaian per akun, ongkir grup.

1. Baris tidak tayang → `PRODUK_TIDAK_TAYANG` dengan daftar lengkap.
2. Syarat dihitung ulang dari baris (BigInt, T-022a §1; GR-02: hanya akun aktif). Akun berbarang < `min_akun` → `KURANG_AKUN`. Peserta berbarang tanpa cara kirim → `TUJUAN_BELUM_DIPILIH`.
3. **Snapshot harga (K-15/P-08/P-19)**: `jenisHargaBaris(tabel, qty, syarat.terpenuhi)` — GRUP (K-09/K-14), GROSIR_MOQ (P-05), SATUAN (K-18/K-27/P-21). `level_harga` = MITRA_GROSIR/SATUAN (dipakai cut-off). PG-1 tanpa PPN: `D × φpen > M × φpemb` (K-28). P-10: modal lebih tua dari `INVENTORY_MAKS_UMUR_DATA_MENIT` (mode gudang) → `STOK_SEDANG_DICEK`.
4. **Ongkir K-25** (§5).
5. **Promo T-032 per akun** (engine-harga §6.1.5): `evaluasiDiskon` lalu `evaluasiGratisOngkir` dengan bagian ongkir peserta. Aturan yang reservasinya gagal pada percobaan sebelumnya dikecualikan per akun (§5a.2). `RupiahTidakValidError` → `NOMINAL_TIDAK_VALID` (§5a.4).
6. **Lantai keras** per baris (pertahanan berlapis): `(D·q − P − S)·φpen ≥ M·q·φpemb`; bila `P + S > 0`, PG-3 dengan β wajib lolos. Gagal → `DI_BAWAH_MODAL`.
7. Biaya admin per akun berbarang (K-06/K-26; kosong = 0). Total per peserta = `Σ D·q − P + biaya admin + ongkir − S` (sama dengan CHECK `invoice_total_konsisten`). **PPN tidak ditambahkan**: harga sudah termasuk PPN (G-04, engine-harga §3.5).
8. Gabungan (HOST) = Σ semua peserta.

Uang BigInt; hasil di luar bilangan bulat aman → `NOMINAL_TIDAK_VALID` (tidak dipotong).

**PPN (CK-06)**: φ dari konfigurasi engine harga (sama dengan katalog). Baris bebas PPN: `ppn_baris_rp = 0`; tagihan seluruhnya bebas PPN: `ppn_rp = 0`. Baris kena PPN: rincian `ppn_baris_rp`/`ppn_rp` NULL, status `MENUNGGU_KONSULTAN` (cara hitung sub-rupiah ikut konsultan pajak, K-28). φ per baris disnapshot (0014).

## 3a. Persetujuan "Siap" (K-22) vs nominal — CK-11 (putaran 1, probe P11)

- **Cabut Siap semua anggota** (beserta pilihan pakai saldo & total disetujui) setiap ada perubahan yang bisa mengubah tagihan orang lain: isi keranjang siapa pun (`ubahItem` dengan qty berbeda), anggota gabung, anggota keluar, dan ganti tujuan (antar ↔ drop point / alamat). Dilakukan di dalam kunci grup (`cabutSiapSemua`).
- **Putaran 2 (probe R4):** saat menekan Siap, klien WAJIB mengirim `totalDilihatRp` = total tagihan yang ia lihat di pratinjau. Server menghitung ulang total akun itu; beda (atau tidak terhitung) → 409 `CHECKOUT_BERUBAH` + `totalTerbaruRp`, Siap tidak tersimpan. Sama → disimpan di `keranjang.siap_total_rp` (0014). Isi grup wajib masih sama di dalam kunci (`sidikIsiCheckout`); berubah → hitung ulang, tetap berubah → 409.
- **Putaran 2 (probe R4), host:** `POST tagihan` dengan bayar semua atau pakai saldo WAJIB membawa `totalDisetujuiRp` = total yang dibayar host (SENDIRI: tagihannya sendiri; HOST: tagihan gabungan dari `?mode=HOST`). Di dalam kunci, setelah sidik dicek, beda dengan rencana → 409 `CHECKOUT_BERUBAH` + `totalTerbaruRp`, tanpa efek.
- **Nilai total dari klien HANYA batas atas persetujuan.** Tidak pernah dipakai sebagai dasar nominal tagihan, harga, ongkir, atau jumlah debit saldo; semua nominal tetap dihitung server (§3.1 `pembayaran.md`).
- Saat terbit (mode SENDIRI, di dalam kunci): saldo anggota hanya didebit bila ia memilih pakai saldo **dan** total tagihannya ≤ total yang disetujui (`bolehDebitSaldoAnggota`). Selain itu tagihan tetap terbit **tanpa saldo** (anggota membayar sendiri lewat QRIS/VA atau membiarkan kedaluwarsa); dicatat di `log_audit.data.saldoTidakDipakai`. Tidak ada uang anggota yang berpindah melebihi persetujuannya. Dites: konfigurasi minimum dinaikkan setelah Siap → GRUP → SATUAN → saldo tidak terdebit.
- `PUT tujuan` dengan nilai yang sama tidak mengubah apa pun (tidak mencabut Siap).
- **Syarat untuk J-04/K-39 (CK-12):** pengeluaran otomatis anggota yang belum Siap 60 menit sebelum tutup tidak boleh mengenai anggota yang Siap-nya dicabut oleh perubahan ORANG LAIN dalam N menit terakhir; tanpa itu satu anggota bisa mengeluarkan anggota lain dengan mengubah keranjang berulang kali (DoS lewat pencabutan massal).

## 4. Transaksi penerbitan (urutan kunci global, `pembayaran.md` §3.5)

Di luar transaksi: baca data grup, snapshot katalog **segar tanpa cache** (`LayananKatalog.snapshotSegar`; pratinjau & Siap boleh memakai cache; catatan performa: snapshot segar menyusun SELURUH katalog gudang per penerbitan — rencana: batasi ke satuan jual grup atau gabungkan permintaan serentak per gudang, CK-13), ongkir grup (jarak & tarif), aturan promo, susun rencana.

Satu transaksi (`SET LOCAL lock_timeout`, bawaan 5 dtk):

1. `grup` FOR UPDATE → `slot_kirim` FOR SHARE. Grup sudah bertagihan → jalur **ulang** (§6).
2. Baca ulang peserta; `cekBolehTerbit` (host saja; DIBUKA/AKTIF; slot DIBUKA; TTL wajib; A-04 `sekarang + TTL ≤ cut-off`; semua anggota berbarang selain host sudah Siap, K-22). Sidik data ≠ sidik rencana → `RencanaBasi` (diulang dari awal).
3. **Stok SKU** (T-019, A-07): `stok_lokasi` gudang grup FOR UPDATE urut `sku_id`, `tersedia − Σ reservasi AKTIF ≥ Σ qty × isi`. Kurang → `STOK_KURANG`; data basi (mode gudang) → `STOK_SEDANG_DICEK` (CK-04).
3b. **Modal terkini** (putaran 1): `modal_satuan_jual` dan timpaan aktif (P-25) FOR SHARE urut satuan jual; modal efektif ≠ modal snapshot rencana → `RencanaBasi` (ulang; tetap berbeda → 409 `CHECKOUT_BERUBAH`). Tagihan tidak pernah memakai modal basi (dites: cache katalog terisi, modal naik → snapshot segar dipakai; snapshot penerbitan sengaja basi → 409 tanpa efek).
4. `peserta_grup` FOR UPDATE urut id.
5. Insert invoice → `invoice_peserta` → `baris_invoice` (BARANG + DISKON/BIAYA_ADMIN/ONGKIR/SUBSIDI_ONGKIR per peserta, Σ nilai = total; T-023 §8 CO-10) → `reservasi_stok` per baris BARANG. Semua ditulis selagi invoice DITERBITKAN dan sudah terkunci oleh transaksi ini (T-023 §8 R1).
6. **Reservasi kuota promo** (T-032 §5a): DISKON lalu GRATIS_ONGKIR, urut `aturanId`, lalu tagihan. Gagal → `UlangiTanpaPromo` → rollback, hitung ulang tanpa pasangan (akun, aturan) itu (maks 4 percobaan). Tidak pernah ada potongan tanpa reservasi.
7. HOST (§7).
8. Peserta berbarang AKTIF → MENUNGGU_BAYAR; `alamat_snapshot` diisi untuk antar rumah (F-25). Grup → TAGIHAN_TERBIT + `tagihan_diterbitkan_pada`, `cara_bayar`, `harga_grup_berlaku`, cache (trigger 0004/0010 mengunci keranjang & anggota).
9. **Saldo SETELAH promo**: `kunciLedgerBatch` (invoice → akun FOR SHARE → akun_saldo) → `debitCheckout` per tagihan yang memilih pakai saldo (host lewat tombol Terbitkan, anggota lewat Siap, CK-03). Sisa 0 → **I2**: invoice LUNAS (`lunas_pada` = waktu debit), peserta → LUNAS, `akun_lunas` dihitung ulang. Trigger 0013 LUNAS → TERPAKAI hanya mengubah baris `pemakaian_promo` milik transaksi ini (tidak mengunci aturan), jadi aman setelah `akun_saldo`.
10. Outbox WA-04 `tagihan_terbit` per tagihan DITERBITKAN (pembayar); mode HOST: WA-04b `tagihan_dibayar_host` ke anggota non-host, **juga bila tagihan gabungan langsung LUNAS lewat saldo** (T-010 §2.1 "non-host bila HOST"; R-2). Kunci T-010 §2.1.
11. `log_audit CHECKOUT_TAGIHAN_TERBIT` (kunci idempotensi, cara bayar, id tagihan, rincian ongkir tanpa koordinat: armada, unit, sisa pecahan O-01, peringatan promo tanpa angka modal).

Deadlock 40P01/40001 → ulang; 55P03/57014 → 503 `GRUP_SIBUK`.

## 5. Ongkir (K-25, T-031 §6a)

- Ongkir **per grup** (O-03 rekomendasi): satu kiriman untuk semua peserta ANTAR_RUMAH berbarang, berat = Σ berat satuan tayang × qty, jarak = **jarak terjauh** gudang penerima grup → alamat (CK-02), lalu `hitungOngkir` (armada terkecil yang cukup, tarif ADMIN).
- Alamat wajib milik akun, zona alamat == zona grup (cek ulang saat ongkir dan saat pilih tujuan); tanpa titik → `ONGKIR_TIDAK_TERSEDIA/ALAMAT_BUTUH_TITIK`; berat 0 → `BERAT_BELUM_DIISI`; tarif/armada kosong → kode T-031 (gagal tertutup, tidak dialihkan otomatis ke drop point — O-08 hanya untuk terbit otomatis K-39).
- Pembagian `bagiOngkir` ke peserta antar rumah, sisa ke host (K-44 DEFAULT) atau peserta antar paling awal bila host ambil di drop point (O-04 DEFAULT). Σ bagian = ongkir grup (dites properti). Drop point = 0.
- **SENDIRI**: bagian peserta masuk tagihannya. **HOST**: satu ongkir di tagihan gabungan, baris `ONGKIR` tetap per peserta antar (ongkir-slot §6.2, T-023 §10) agar refund A8 per peserta bisa dihitung.
- Pratinjau = perkiraan (ONG-04). Angka final dihitung ulang saat terbit dari data di dalam kunci (sidik).

## 6. Idempotensi & race

- Satu penerbitan per grup: grup dikunci; penerbitan kedua melihat `tagihan_diterbitkan_pada` → jalur ulang (200, hasil yang sama).
- Kunci klien `kunciIdempotensi` (8–100 karakter `[A-Za-z0-9_:-]`) atau bawaan `terbit:{grup_id}` disimpan di `log_audit`. Ulang tanpa kunci atau dengan kunci sama + cara bayar sama → 200; kunci lain / cara bayar lain → 409 `TAGIHAN_SUDAH_TERBIT`.
- Dites PG16: 10 POST paralel → 1 × 201, 9 × 200, 3 tagihan, 1 audit; stok terbatas dua grup paralel → 201 + 422; kuota promo 1 dua grup paralel → tepat satu reservasi & satu tagihan berpotongan, sisanya dihitung ulang tanpa diskon.

## 7. Host bayar semua (K-17/K-37) — dibangun saat terbit

Sesuai kontrak T-032 §5a.1/3f (UK satu promo per tagihan):

1. Satu tagihan **perantara** per akun berbarang (pembayar = host, tanpa baris) + `invoice_peserta`; reservasi promo per akun di tagihan perantara.
2. `invoice_peserta` perantara dinonaktifkan selagi DITERBITKAN, lalu perantara → DIGANTI.
3. Tagihan **gabungan** (`gabungan = true`, `menggantikan_invoice_ids`, kedaluwarsa = tertua = sama, K-37) atas host; `invoice_peserta` semua peserta; baris semua peserta disalin ke gabungan + reservasi stok.
4. Reservasi ulang di gabungan → idempoten lewat `rantai_invoice` (kuota tidak dihitung dua kali). Kedaluwarsa gabungan melepas seluruh rantai; LUNAS → TERPAKAI (trigger 0013, dites).
5. Saldo hanya saldo host (§9.5); semua kredit ke host (G-06b).

**Ditunda (CK-08)**: pindah ke "bayar semua" SETELAH tagihan SENDIRI terbit (I6: SALDO_BALIK anggota, batal pembayaran Xendit lama). Saat ini cara bayar dipilih sekali saat terbit.

## 8. Migrasi 0014 (expand-only)

- `keranjang.pakai_saldo boolean NOT NULL DEFAULT false` (CK-03) dan `keranjang.siap_total_rp bigint` (CK-11; CHECK ≥ 0 dan hanya bila `siap_pada` terisi).
- `baris_invoice.ppn_faktor_pembilang`, `ppn_faktor_penyebut`, `promo_batas_bawah_bp` (nullable, sekali tulis — trigger `baris_invoice_snapshot_pagar_tetap`).
- **Putaran 1 (logika tiga nilai)**: setiap CHECK dibungkus `COALESCE(…, false)` sehingga tidak pernah NULL saat φ terisi; `num_nonnulls(φpemb, φpen) IN (0, 2)` (φ sebagian ditolak); `bebas_ppn ⇒ φ = 1`, kena PPN ⇒ `φpemb > φpen`; β wajib bersama φ. Semua ditambahkan `NOT VALID` lalu `VALIDATE` (R-5).
- **Rekomendasi auditor (lantai harga DB dengan φ dan β)**: CHECK baru `baris_phi_konsisten`, `baris_batas_bawah_valid`, `baris_harga_tanpa_ppn_di_atas_modal`, `baris_bersih_tanpa_ppn_tidak_di_bawah_modal`, `baris_promo_di_atas_batas_bawah` (aritmetika numeric). Berlaku bila φ terisi; penerbit T-033b selalu mengisinya. CHECK lama `baris_bersih_tidak_di_bawah_modal` tetap. Baris lama/fixture tanpa φ hanya dijaga CHECK lama; menjadikan φ NOT NULL untuk BARANG = migrasi kontrak berikutnya (CK-07). Dites: 1.105 dengan φ 111/100 dan modal 1.000 ditolak (lolos CHECK lama); potongan tanpa β / melewati β ditolak.

## 9. Kontrak yang dipenuhi

| Sumber | Pemenuhan |
|---|---|
| T-023 §8 | `peserta.cara_kirim` wajib sebelum terbit; Σ nilai baris per tagihan = total; reservasi per baris BARANG; tulis baris/reservasi/`invoice_peserta` selagi DITERBITKAN dan invoice terkunci; ongkir per peserta di gabungan |
| T-031 §6a | zona tujuan == zona grup dicek di server; berat dari satuan tayang; label perkiraan |
| T-032 §5a | urutan K-37 (DIGANTI dulu, gabungan, baru reservasi); reservasi setelah baris & sebelum saldo; urut DISKON → GRATIS_ONGKIR → aturanId; gagal → hitung ulang; retry 40P01; `RupiahTidakValidError` |
| T-033a §7 | `invoice_peserta` semua peserta gabungan; J-01 menangani tagihan terbitan T-033b (dites: KEDALUWARSA + SALDO_BALIK + reservasi DILEPAS + grup BATAL) |
| K-29 | Jalur batal per baris setelah terbit tidak diubah (T-034); nominal refund STOK_HABIS sebelum cut-off = `D·q − P` (dicatat T-023 §8) |

## 10. Tes

| Lapis | Berkas | Isi |
|---|---|---|
| Unit + properti domain (30) | `packages/domain/src/checkout/susun.test.ts` | snapshot GRUP/SATUAN/MOQ/K-27, KURANG_AKUN, tidak tayang (daftar lengkap), tujuan belum dipilih, PPN φ, P-10, overflow; ongkir dibagi + sisa host / O-04; biaya admin; diskon dibatasi β, β kosong, pengecualian per akun, level tak dikenal, gratis ongkir BERLAKU/P-27; `cekBolehTerbit`; sidik; muatan grup. **Properti 1.500 kasus**: total = Σ baris − diskon + admin + ongkir − subsidi; tidak ada baris di bawah modal (tanpa PPN) dan di bawah β bila berpromo; Σ ongkir = ongkir grup; gabungan = Σ |
| Rute (palsu, 7) | `apps/api/src/checkout/rute.test.ts` | 401/403/503, body ketat (harga, berat, ongkir, total, akunId, kunci rusak), 201 + no-store + akun dari sesi, LG-01 kode, pemetaan galat, 429 |
| Rute grup LG-01 | `apps/api/src/grup/rute.test.ts` | `dropPointKode` diteruskan; kode tidak sah / campuran → 400 |
| Integrasi PG16 (22) | `apps/api/src/checkout/checkout.int.test.ts` | putaran 2: R4 Siap (lihat 3.300, server 2.200 → 409; harga naik setelah dilihat → 409), host total berubah → 409 / total wajib → 400, tujuan sama tidak mencabut Siap. Putaran 1: modal basi (snapshot segar; snapshot basi → 409), CK-11/P11 (saldo tidak terdebit melebihi persetujuan; total sama → terdebit), cabut Siap saat gabung/ganti tujuan, CHECK φ sebagian / kena PPN φ 1/1 / β tanpa φ, R-1 `?mode=HOST`, R-2 WA-04b + I2, R-3 HOST → webhook → cut-off (kredit ke host) dan HOST → J-01 (SALDO_BALIK ke host, rantai promo dilepas). Putaran awal: LG-01 buat/gabung via kode (zona lain 403, tak dikenal 422); pilih tujuan; pratinjau tanpa PII/modal; terbit SENDIRI + invarian DB + ulang/409 + keranjang terkunci; Siap dicabut; **race 10×**; **stok** paralel; **kuota promo** paralel; CHECK 0014; **HOST** gabungan + promo rantai + I2 saldo; **alur penuh** terbit → bayar QRIS (mock Xendit) → webhook PAID → cut-off (harga turun) → selisih ke saldo; **alur TTL** terbit → tidak bayar → J-01 → SALDO_BALIK. Semua diakhiri `cariSelisihSaldo` kosong |

## 11. Ditunda

| Hal | Bergantung | Perilaku sekarang |
|---|---|---|
| I6 pindah ke bayar semua setelah terbit | CK-08 | cara bayar dipilih sekali saat terbit |
| Job `tagihan-ttl` dengan `startAfter` saat terbit | API tanpa pg-boss (CK-05) | sapuan J-01 tiap menit (±1 menit + tenggang) |
| `kuotasi_ongkir`/`kuotasi_invoice`/`penanggungan_ongkir` | T-040, ONG-06 (CK-09) | rincian ongkir di `log_audit` |
| Terbit otomatis K-39 + O-08 | J-04 | Dibangun T-069 (T-010 §4.3 J-04 "Catatan implementasi T-069") |
| Pencatatan `pemakaian_promo TIDAK_MEMENUHI` (P-27) dan antrean `PROMO_DIBATASI` | T-041 | peringatan di `log_audit` |
| Rincian PPN kena PPN | konsultan pajak (CK-06) | NULL + status `MENUNGGU_KONSULTAN` |
| Web: tombol "Ikut grup" & UI checkout | T-033c | API sudah menerima `dropPointKode` (LG-01) |
