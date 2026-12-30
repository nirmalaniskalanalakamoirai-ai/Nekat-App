# T-086 — Spesifikasi Tempo (bayar belakangan untuk B2B), tahap E0 & E1

| Atribut | Nilai |
|---|---|
| Task | T-086, branch `task/T-086-spec-tempo` |
| Penyusun | Payments & Billing Engineer (squad Build & QA, pemilik: Joseph), bersama Workflow Architect dan Finance Tracker (squad Produk & flow, pemilik: Randy) |
| Versi / status | v0.3, 30 Des 2026. **Draf**, perbaikan putaran 2 (terakhir) atas verdict Reality Checker (log di §17). Menunggu review ulang sebelum T-087 dimulai |
| Implementasi | **T-087** (E0: ledger piutang + perbaikan DB lintas modul, flag mati, tanpa efek ke pembeli) · **T-088a** (jalur uang E1, Temuan K-2…K-12, J-22, J-23) · **T-088b** (sisi admin: undangan, limit, hapus buku, tinjauan, panel, tab Gerbang) · **T-088c** (KYC, setelah pendapat hukum). Rincian §13 |
| Sumber wajib | `CLAUDE.md` aturan 4 & 6; `project-specs/keputusan.md` §2, §9, §17; `project-specs/fase-2.md` §2.2 butir 5, §4.C, §4.E, §5, §9, §10; `keputusan-terbuka.md` bagian "Dari PRD Fase 2 — 28 Des" (F2-18, F2-25 s.d. F2-30, F2-36) |
| Dibaca | `docs/flow/pembayaran.md` (§3, §4, §6, §8, §9, §12.1), `docs/spec/T-030-webhook-xendit.md`, `docs/spec/T-065-operasi-pembayaran.md`, `docs/spec/T-010-notifikasi-job.md` (tabel job); kode `packages/db/src/repo/{ledger-saldo,operasi-pembayaran,rekonsiliasi-pembayaran,pesanan-individu-siap,outbox-picking,pengiriman,laporan-harian,kpi-cod}.ts`, `packages/domain/src/pengiriman/individu.ts`, `packages/db/src/skema/{invoice,saldo,log}.ts`; migrasi `0002` (`tolak_ubah_append_only`), `0004` (`cek_status_akhir_invoice`), `0007`, `0013` (promo), `0022` (jenis/metode invoice), `0023` (`cek_paket_individu`), `0025` (`jalur_pemilik`), `0029` (`cek_status_akhir_pembayaran`), `0038` (`anonimkan_akun`) |
| Ketergantungan | T-081 (spec akun usaha B2B; **belum ada di `main`**), T-083 (jalur pesanan Mitra). Asumsi atas T-081 di §15 dan cara T-087 berjalan tanpa T-081 di §2.4 |
| Di luar cakupan | E2 (§11), selisih tunai COD AC-02, faktur pajak B2B (F2-24), biaya/denda/bunga apa pun, pelunasan sebagian atas pilihan pembeli (sampai TP-02 diputuskan) |

**Dokumen ini tidak berisi angka bisnis.** Limit per akun, plafon total, jangka waktu tempo, dan syarat riwayat adalah **kunci konfigurasi tanpa nilai bawaan** yang diisi pemilik (F2-29). Selama kosong atau tidak sah, nilainya dianggap 0 dan tempo **tidak tersedia** (gagal tertutup, fase-2.md baris 12). Agen tidak memutuskan limit, biaya, bunga, denda, atau model pendapatan (CLAUDE.md aturan 4).

**Tempo E1 tidak boleh dinyalakan oleh agen.** Flag `tempo.aktif` hanya bisa dinyalakan owner (TOTP ulang) lewat tab Gerbang setelah semua syarat §10.5 terpenuhi, termasuk manusia menambahkan tempo sebagai pengecualian "bayar di muka" di `keputusan.md` §2 (F2-36). Tidak ada migrasi, seed, atau kode non-tes yang boleh menyalakannya (pagar CI, §10.5). Dokumen ini tidak mengubah `project-specs/`.

---

## 0. Ringkasan desain

1. **Piutang adalah buku besar sendiri, bukan saldo negatif.** Ledger saldo (`ledger_saldo`, T-021) tidak berubah artinya: saldo tetap ≥ 0 dan hanya mencatat uang milik pembeli. Piutang dicatat di **jurnal berpasangan (double-entry) append-only** baru: `jurnal_piutang` + `entri_piutang`, dengan proyeksi per tagihan `piutang_tempo` (§2). Setiap jurnal seimbang (Σ debit = Σ kredit) dan punya ≥ 2 entri, dijaga fungsi posting dan dua trigger tertunda.
2. **Tagihan tempo = invoice biasa dengan `metode_bayar = 'TEMPO'` dan `status = 'TEMPO'`.** Harga, snapshot, pagar modal, stok, dan slot sama persis dengan pesanan B2B bayar di muka (E-3). Invoice tidak pernah naik (P-19). Invoice → `LUNAS` saat sisa piutang menjadi 0 lewat pelunasan atau pengurangan, dan tetap `TEMPO` bila dihapus buku.
3. **Pelunasan memakai jalur Xendit yang sudah ada.** Pembayaran QRIS/VA dibuat sebagai baris `pembayaran` dengan `tujuan = 'PIUTANG_TEMPO'` dan kunci idempotensi dari permintaan pembeli (`bayar-tempo:{permintaan_id}`, bukan nomor urut). Webhook T-030 (W1–W5b, GET Xendit, dedupe) tidak berubah. Hanya langkah W6 yang dialihkan ke penangan piutang. Pembayaran yang terkonfirmasi masuk status baru `DITERIMA_TEMPO` (di luar `pembayaran_satu_hidup_uk`) dengan nominal capture `jumlah_diterima_rp`.
4. **Kelebihan bayar ke saldo, pengurangan ke piutang dulu.** Pembayaran yang melebihi sisa piutang masuk saldo sebagai `KELEBIHAN_TEMPO`. Refund atau kredit atas tagihan tempo (stok habis K-29, slot batal F-21) **mengurangi piutang lebih dulu**, dan sisanya baru ke saldo, dibatasi oleh yang benar-benar sudah dibayar (F2-26). Akun pembayar yang beku atau dihapus: bagian yang mestinya ke saldo masuk akun buku `TAMPUNGAN_TINJAUAN` di jurnal yang sama, dengan tinjauan wajib (§2.2, B6).
5. **Satu pagar pengembalian per baris untuk kedua ledger.** Semua pagar "Σ pengembalian ≤ nilai baris/peserta/invoice" di `ledger-saldo.ts` dan di fungsi posting membaca view yang sama, yang menjumlahkan refund saldo **dan** jurnal `PENGURANGAN`. Baris tempo tidak bisa dikembalikan dua kali dengan alasan berbeda (§2.6).
6. **Status tempo per akun ada di tabel sendiri (`akun_tempo`), bukan di `akun.status`.** Pembekuan karena lewat jatuh tempo (`DIBEKUKAN_TEMPO`) tidak membekukan saldo atau login, dan tidak meng-UPDATE `akun`, sehingga urutan kunci T-021 tetap aman (§5).
7. **Empat mata di semua titik risiko:** persetujuan limit (pengaju ≠ penyetuju), hapus buku (owner ≠ owner), keputusan atas uang yang ditampung. Fungsi posting memeriksa sendiri bahwa keputusan itu DISETUJUI oleh admin yang tercatat di jurnal (§2.2.1).
8. **Gagal tertutup berlapis:** flag `tempo.aktif` (jsonb boolean ketat) dibaca di API, di layanan, **dan** di fungsi posting DB untuk jurnal `TERBIT`. Angka kosong = 0. Penulisan ke tabel piutang hanya lewat fungsi milik pemilik tabel (`jalur_pemilik`), bukan sekadar penanda GUC yang bisa diset peran aplikasi. Jika jalur pengalihan W6 hilang karena bug, trigger status pembayaran menolak `PIUTANG_TEMPO → LUNAS/LUNAS_TERLAMBAT`: transaksi rollback, webhook dibalas `5xx`, Xendit mengulang, alert berbunyi, dan uang tetap tercatat di Xendit sampai kode benar ter-deploy (§4.3). Tidak ada jalur yang diam-diam memindah pelunasan tempo ke saldo.

### 0.1 Jalur uang (ringkas)

```
Checkout B2B "Bayar tempo"  ──►  invoice TEMPO + jurnal TERBIT  (D PIUTANG / K PENJUALAN_TEMPO)
        │                                  barang diproses & dikirim seperti pesanan lunas
        ▼
Pelunasan QRIS/VA (Xendit) ──► webhook T-030 W1–W5b ──► W6 dialihkan ──► jurnal BAYAR_GATEWAY
        │                                (D KLIRING_GATEWAY = nominal capture / K PIUTANG ≤ sisa
        │                                 + K SALDO_PELANGGAN (akun AKTIF) atau K TAMPUNGAN_TINJAUAN (beku/dihapus))
Pelunasan dengan saldo ──► ledger_saldo PAKAI_TEMPO (−) + jurnal BAYAR_SALDO (D SALDO_PELANGGAN / K PIUTANG)
Refund baris / slot batal ──► jurnal PENGURANGAN (D PENGURANGAN_PENJUALAN / K PIUTANG ≤ sisa
                               + K SALDO_PELANGGAN ≤ dibayar, atau K TAMPUNGAN_TINJAUAN bila akun tidak AKTIF)
Lewat jatuh tempo ──► akun_tempo DIBEKUKAN_TEMPO + tinjauan TEMPO_LEWAT ──► penagihan manual / hapus buku empat mata
Setiap hari ──► rekonsiliasi piutang (J-23) ──► selisih = alert + tinjauan, tanpa koreksi otomatis
```

---

## 1. Aktor & izin

| Aktor | Peran di tempo |
|---|---|
| Mitra / Franchise (USR) | Menerima undangan, mengirim KYC, menyetujui perjanjian, belanja tempo, melunasi |
| Admin (ADM, TOTP) | Mengundang kandidat, mengajukan limit, mencatat penagihan, mengajukan keputusan tinjauan |
| Owner (OWN, TOTP) | Menyetujui limit, hapus buku (empat mata owner), menyalakan `tempo.aktif` setelah gerbang |
| PAY (T-029/T-030) | Membuat pembayaran pelunasan, webhook, GET Xendit |
| PIU (baru, T-087) | Modul piutang: satu-satunya jalan menulis `jurnal_piutang`/`entri_piutang`/`piutang_tempo` |
| SAL (T-021) | Ledger saldo; tetap satu-satunya jalan mengubah `akun_saldo`. Entri tempo lewat fungsi SAL khusus (§2.5) |
| JOB | J-22 jatuh tempo & pengingat, J-23 rekonsiliasi piutang (§7) |
| Finance Tracker | Pemilik proyeksi arus kas (§10.4), bukan aktor di aplikasi |

Izin baru (pola AG-01, ditambahkan migrasi T-088b; semua mutasi admin: sesi TOTP penuh, CSRF, Origin/Sec-Fetch-Site, alasan 3–500, `versiSebelum`, log_admin + log_audit di transaksi yang sama, seperti T-065 §4):

| Izin | Peran (rekomendasi agen) | Untuk |
|---|---|---|
| `tempo.undang` | owner, admin | Mengundang kandidat, membatalkan undangan |
| `tempo.limit_ajukan` | owner, admin | Mengajukan limit baru atau perubahan limit |
| `tempo.limit_setujui` | owner | Memutus pengajuan limit (≠ pengaju) |
| `tempo.cabut` | owner, admin | Mencabut tempo akun (mengurangi risiko, satu orang cukup) |
| `tempo.pulihkan` | owner | Membuka kembali tempo setelah lunas dari `DIBEKUKAN_TEMPO` (TP-06) |
| `tempo.penagihan` | owner, admin | Menulis catatan penagihan |
| `tempo.hapus_buku_ajukan` / `tempo.hapus_buku_setujui` | owner / owner (≠ pengaju) | Write-off (F2-27) |
| `tempo.tinjauan_putus` | owner | Memutus uang yang ditampung (§4.6) |
| `tempo.kyc_lihat` | owner | Membuka dokumen KYC lewat tombol tercatat (AG-06), TOTP ulang (T-088c) |
| `tempo.aktifkan` | owner | Menyalakan/mematikan `tempo.aktif` (mematikan juga boleh `admin`, karena tombol mati) |
| `laporan.keuangan` (sudah ada, LH-02) | owner | Panel piutang dengan nominal, TOTP ulang |

---

## 2. E0 — Ledger piutang (T-087)

E0 membangun struktur dan memperbaiki pagar DB lintas modul yang dibutuhkan tempo. **Tidak ada rute pembeli, tidak ada rute admin yang menulis, dan tidak ada perubahan perilaku yang terlihat** selama `tempo.aktif = false`. Setelah migrasi E0, semua tes lama tetap hijau tanpa diubah.

### 2.1 Bagan akun buku (akun_buku)

Akun buku adalah kategori pencatatan internal, **bukan** akun pengguna.

| Akun buku | Saldo normal | Arti |
|---|---|---|
| `PIUTANG_TEMPO` | Debit | Tagihan tempo yang belum dibayar, per invoice |
| `PENJUALAN_TEMPO` | Kredit | Lawan saat tagihan tempo terbit (nilai invoice) |
| `KLIRING_GATEWAY` | Debit | Uang yang diterima Xendit untuk pelunasan (nominal capture), menunggu settlement (dicocokkan J-12/J-23) |
| `SALDO_PELANGGAN` | Kredit | Cermin pergerakan `ledger_saldo` terkait tempo (pakai saldo untuk melunasi, kelebihan bayar, sisa refund) |
| `PENGURANGAN_PENJUALAN` | Debit | Refund/kredit atas tagihan tempo (seluruh nominal refund `R`) |
| `BEBAN_HAPUS_BUKU` | Debit | Piutang yang dihapus buku (write-off) |
| `PEMULIHAN_HAPUS_BUKU` | Kredit | Uang yang diterima setelah hapus buku dan diputus owner sebagai pemulihan |
| `TAMPUNGAN_TINJAUAN` | Kredit | Uang milik pembeli yang belum boleh dikreditkan ke saldo (akun beku/dihapus, pembayaran setelah hapus buku), menunggu keputusan empat mata |

Pemetaan ke bagan akun akuntansi perusahaan (CoA) adalah urusan Finance Tracker dan akuntan, bukan aplikasi.

### 2.2 Jenis jurnal, pasangan, dan kapan diaktifkan

Fungsi posting menolak pasangan di luar tabel ini (daftar putih). Semua nominal rupiah integer > 0 (H6). Kunci idempotensi diturunkan dari identitas sumber (pembayaran.md §8.2), tidak pernah dari nomor urut.

| Jenis | Debit | Kredit | Kunci idempotensi | Aktif sejak |
|---|---|---|---|---|
| `TERBIT` | `PIUTANG_TEMPO` = `total_rp` | `PENJUALAN_TEMPO` = `total_rp` | `piutang-terbit:{invoice_id}` | T-087 |
| `BAYAR_GATEWAY` | `KLIRING_GATEWAY` = `jumlah_diterima_rp` | `PIUTANG_TEMPO` (≤ sisa) + **satu** dari `SALDO_PELANGGAN` / `TAMPUNGAN_TINJAUAN` untuk kelebihan (boleh tidak ada bila kelebihan 0) | `piutang-bayar:{pembayaran_id}` | T-087 |
| `TAMPUNG` | `KLIRING_GATEWAY` = `jumlah_diterima_rp` | `TAMPUNGAN_TINJAUAN` = sama | `piutang-tampung:{pembayaran_id}` | T-087 |
| `PENGURANGAN` | `PENGURANGAN_PENJUALAN` = `R` | `PIUTANG_TEMPO` (≤ sisa) + **satu** dari `SALDO_PELANGGAN` / `TAMPUNGAN_TINJAUAN` (≤ dibayar − dikembalikan) | `piutang-kurang:{kunci refund asli}` (mis. `piutang-kurang:refund:{baris}:STOK_HABIS`) | T-087 |
| `BAYAR_SALDO` | `SALDO_PELANGGAN` | `PIUTANG_TEMPO` | `piutang-saldo:{permintaan_id}` | T-088a (tabel permintaan dibuat di sana) |
| `HAPUS_BUKU` | `BEBAN_HAPUS_BUKU` = sisa | `PIUTANG_TEMPO` = sisa | `piutang-hapus:{pengajuan_id}` | T-088b |
| `LEPAS_TAMPUNGAN` | `TAMPUNGAN_TINJAUAN` | `PIUTANG_TEMPO` dan/atau `SALDO_PELANGGAN` dan/atau `PEMULIHAN_HAPUS_BUKU` | `piutang-lepas:{pengajuan_id}` | T-088b |

Fungsi posting di T-087 **menolak** jenis yang belum aktif (`JENIS_BELUM_AKTIF`). T-088a/T-088b mengaktifkannya dengan `CREATE OR REPLACE FUNCTION` di migrasinya sendiri, bersama validasi sumber jenis itu.

Catatan:
- **Tidak ada jenis "koreksi bebas".** Kesalahan diperbaiki dengan jurnal baru berjenis yang sesuai lewat keputusan empat mata. Jurnal pembalik generik tidak dibangun di E1 (TP-15).
- Setiap entri `SALDO_PELANGGAN` **wajib** punya pasangan satu-satu di `ledger_saldo` (kolom `kunci_ledger_saldo`) di transaksi yang sama. K `SALDO_PELANGGAN` ↔ kredit saldo (+); D `SALDO_PELANGGAN` ↔ debit saldo (−).
- Setiap entri K `TAMPUNGAN_TINJAUAN` **wajib** punya baris `antrean_tinjauan` TERBUKA di transaksi yang sama (`entitas_jenis = 'invoice'`, `entitas_id = invoice_id`, `data.kunci_jurnal = jurnal.kunci_idempotensi`). Jenis tinjauan: `DANA_DITAHAN` (akun beku/dihapus, pola F-10/L-02), `TEMPO_PEMBAYARAN_DITAHAN` (pembayaran setelah hapus buku). `TEMPO_REFUND_DITAHAN` **bukan** tinjauan tampungan: ia tinjauan tanpa uang (refund atas piutang dihapus buku, atau sinyal data tidak konsisten, §6.2) dan tidak pernah punya entri `TAMPUNGAN_TINJAUAN`. Entri ini tidak punya pasangan `ledger_saldo`, sehingga trigger pasangan saldo tidak memeriksanya (B6).
- `KLIRING_GATEWAY` tidak pernah di-kredit oleh aplikasi di E1. Pencocokan dengan settlement Xendit dilakukan rekonsiliasi (§7).

#### 2.2.1 Validasi sumber oleh fungsi posting (SECURITY DEFINER)

Karena fungsi berjalan sebagai pemilik tabel, ia **tidak percaya** isi jurnal dari pemanggil. Untuk setiap jenis, fungsi membaca baris sumber (FOR SHARE bila belum dikunci pemanggil, sesuai urutan §5) dan menolak `SUMBER_TIDAK_SESUAI` bila:

| Jenis | Syarat sumber |
|---|---|
| `TERBIT` | `konfigurasi['tempo.aktif'] = 'true'::jsonb`; invoice ada, `metode_bayar = 'TEMPO'`, `status = 'TEMPO'`; nominal = `total_rp`; pembayar = `akun_id` jurnal; belum ada `piutang_tempo` |
| `BAYAR_GATEWAY`, `TAMPUNG` | `pembayaran` ada, `invoice_id` = invoice jurnal, `tujuan = 'PIUTANG_TEMPO'`, `status = 'DITERIMA_TEMPO'`, `jumlah_diterima_rp` NOT NULL dan = D `KLIRING_GATEWAY`. `TAMPUNG` hanya bila piutang `DIHAPUSBUKUKAN`. `BAYAR_GATEWAY` hanya bila piutang `TERBUKA`/`LUNAS`. Kredit `TAMPUNGAN_TINJAUAN` hanya bila akun pembayar tidak `AKTIF` (dibaca di bawah `akun` FOR SHARE); kredit `SALDO_PELANGGAN` hanya bila akun `AKTIF` |
| `PENGURANGAN` | `referensi_jenis = 'BARIS_INVOICE'`: baris ada dan `baris.invoice_id` = invoice jurnal; atau `referensi_jenis = 'INVOICE'` (ongkir/seluruh pesanan) = invoice jurnal. Pagar per baris & per invoice §2.6 (Σ termasuk jurnal ini ≤ nilai). `kunci_idempotensi` berbentuk `piutang-kurang:` + kunci refund yang sah menurut penurun kunci SAL untuk referensi itu. Piutang tidak `DIHAPUSBUKUKAN` (yang dihapus buku → tidak diposting, tinjauan §6.2). Aturan akun AKTIF sama dengan baris atas |
| `BAYAR_SALDO` (T-088a) | `permintaan_pelunasan_tempo` ada, `jenis = 'SALDO'`, `invoice_id` dan `akun_id` cocok, `jumlah_rp` = nominal jurnal; piutang `TERBUKA` |
| `HAPUS_BUKU` (T-088b) | `keputusan_hapus_buku` untuk `pengajuan_id` ada dengan `keputusan = 'DISETUJUI'`, `dibuat_oleh_admin_id` = pengaju, `disetujui_oleh_admin_id` = pemutus, keduanya owner AKTIF; piutang `TERBUKA`, lewat jatuh tempo; nominal = `sisa_rp` |
| `LEPAS_TAMPUNGAN` (T-088b) | `pengajuan_tinjauan` `status = 'DISETUJUI'` atas tinjauan yang `data.kunci_jurnal`-nya menunjuk jurnal penampung; tindakan cocok dengan akun buku kredit (`TERAPKAN_KE_PIUTANG` → piutang (+ saldo kelebihan), `PEMULIHAN` → pemulihan, `KEMBALIKAN_KE_SALDO` → saldo); admin pengaju/pemutus = kolom jurnal; nominal = sisa tampungan sumber itu (K − D per `data.kunci_jurnal`) |

#### 2.2.2 Idempotensi: cari kunci dulu, baru hitung (B2)

Pembagian ke piutang/saldo bergantung pada `sisa_rp` saat itu, yang bisa sudah berubah ketika job diulang. Karena itu, untuk **semua** jenis:

1. Layanan PIU dan fungsi posting **mencari `kunci_idempotensi` lebih dulu**, sebelum menghitung pembagian.
2. Jurnal sudah ada → bandingkan hanya **identitas sumber**: jenis, invoice, referensi, dan nominal total sisi sumber (`TERBIT`: total; `BAYAR_GATEWAY`/`TAMPUNG`: D `KLIRING_GATEWAY`; `PENGURANGAN`: D `PENGURANGAN_PENJUALAN` = `R`; `BAYAR_SALDO`/`HAPUS_BUKU`/`LEPAS_TAMPUNGAN`: nominal). Sama → kembalikan jurnal lama beserta pasangan `ledger_saldo`-nya (`duplikat = true`), **tanpa** menghitung ulang pembagian. Pembagian lama tidak dibandingkan.
3. Identitas beda → `KUNCI_BENTROK` (bug penghitung → rollback + alert), pola `wajibSama()` di `ledger-saldo.ts`.
4. Untuk `PENGURANGAN`, layanan juga mencari kunci refund asli di `ledger_saldo`. Bila kunci itu ada tetapi tidak berpasangan dengan entri `SALDO_PELANGGAN` mana pun (refund saldo yang ditulis di luar PIU), itu bug jalur refund → `KUNCI_BENTROK` + alert. Kasus ini seharusnya tidak mungkin, karena `kredit()` menolak invoice TEMPO (§2.5).
5. Pelepasan uang tertahan (`LEPAS_TAMPUNGAN`) memakai kunci per pengajuan. Entri `ledger_saldo` yang dihasilkannya memakai **kunci asli** sumber (`refund:{baris}:STOK_HABIS` untuk refund, `kelebihan-tempo:{pembayaran_id}` untuk kelebihan), pola AG-03. Sebelum menulis, layanan mencari kedua kunci; yang sudah ada dengan isi sama = sukses.

Hasil: job refund, cut-off, J-22, webhook, dan pelepasan tinjauan yang diulang tidak pernah macet di `KUNCI_BENTROK` hanya karena sisa piutang berubah di antara percobaan.

### 2.3 Tabel (rencana migrasi expand-only T-087)

Nomor migrasi ditetapkan saat merge (setelah migrasi terakhir di `main` saat itu). Semua perubahan **expand-only**: tabel baru, kolom baru ber-default/nullable, nilai CHECK diperluas, fungsi trigger diganti dengan versi yang menerima lebih banyak kasus. Tidak ada kolom yang dihapus atau diubah tipenya, dan tidak ada data lama yang ditulis ulang.

#### 2.3.1 `piutang_tempo` (proyeksi per tagihan tempo)

| Kolom | Tipe | Aturan |
|---|---|---|
| `invoice_id` | uuid PK, FK `invoice(id)` RESTRICT | Satu baris per invoice `metode_bayar = 'TEMPO'` |
| `akun_id` | uuid NOT NULL, FK `akun` | = `invoice.pembayar_akun_id` |
| `pokok_rp` | bigint NOT NULL > 0 | = `invoice.total_rp` saat terbit; tidak berubah |
| `sisa_rp` | bigint NOT NULL | CHECK `0 ≤ sisa_rp ≤ pokok_rp` = Σ D − Σ K `PIUTANG_TEMPO` |
| `dibayar_rp` | bigint NOT NULL default 0 | Σ K `PIUTANG_TEMPO` dari `BAYAR_GATEWAY`, `BAYAR_SALDO`, `LEPAS_TAMPUNGAN` |
| `dikembalikan_rp` | bigint NOT NULL default 0 | Σ K `SALDO_PELANGGAN` **+** Σ K `TAMPUNGAN_TINJAUAN` dari jurnal `PENGURANGAN` (uang yang kembali atau tertahan untuk pembeli). CHECK `dikembalikan_rp ≤ dibayar_rp` |
| `jangka_hari` | smallint NOT NULL > 0 | Snapshot `tempo.jangka_hari` saat terbit |
| `jatuh_tempo_pada` | timestamptz NOT NULL | §3.5. Tidak berubah setelah terbit |
| `status` | text NOT NULL | `TERBUKA` · `LUNAS` · `DIHAPUSBUKUKAN`. Hanya maju |
| `selesai_pada` | timestamptz | NOT NULL tepat bila status ≠ `TERBUKA` |
| `versi` | bigint NOT NULL default 1 | Kunci optimistik panel |
| `dibuat_pada` | timestamptz | — |

Indeks & constraint:
- `piutang_tempo_satu_terbuka_uk`: UNIQUE `(akun_id) WHERE status = 'TERBUKA'` (maks. 1 tagihan tempo terbuka per akun, pola CD-10).
- `piutang_tempo_jatuh_idx` `(jatuh_tempo_pada) WHERE status = 'TERBUKA'` untuk J-22.
- CHECK `status = 'LUNAS' → sisa_rp = 0`; `status = 'TERBUKA' → sisa_rp > 0`; `status = 'DIHAPUSBUKUKAN' → sisa_rp = 0`.

#### 2.3.2 `jurnal_piutang` (append-only)

| Kolom | Tipe | Aturan |
|---|---|---|
| `id` | bigserial PK | — |
| `invoice_id` | uuid NOT NULL FK `piutang_tempo(invoice_id)` | `TERBIT` membuat baris `piutang_tempo` di fungsi yang sama sebelum jurnal |
| `akun_id` | uuid NOT NULL | = pembayar invoice |
| `jenis` | text NOT NULL | CHECK daftar §2.2 |
| `kunci_idempotensi` | text NOT NULL | UNIQUE `jurnal_piutang_kunci_uk`. Tambahan: UNIQUE parsial `jurnal_piutang_satu_per_pembayaran_uk` `(referensi_id) WHERE jenis IN ('BAYAR_GATEWAY','TAMPUNG') AND referensi_jenis = 'PEMBAYARAN'`: satu pembayaran = paling banyak satu jurnal penerimaan, apa pun kuncinya |
| `referensi_jenis`, `referensi_id` | text, uuid | Lengkap bersama: `INVOICE`, `PEMBAYARAN`, `PERMINTAAN_PELUNASAN`, `BARIS_INVOICE`, `PENGAJUAN_TEMPO`, `PENGAJUAN_TINJAUAN` |
| `dibuat_oleh_admin_id`, `disetujui_oleh_admin_id` | uuid FK `admin` | Wajib untuk `HAPUS_BUKU`/`LEPAS_TAMPUNGAN`. CHECK `disetujui ≠ dibuat` |
| `alasan` | text | Wajib (3–500) untuk jenis admin |
| `waktu_ekonomi` | timestamptz NOT NULL | `paid_at` Xendit untuk `BAYAR_GATEWAY`/`TAMPUNG`, waktu transaksi untuk lainnya (basis aging) |
| `dibuat_pada` | timestamptz NOT NULL default now() | — |

#### 2.3.3 `entri_piutang` (append-only, baris jurnal)

| Kolom | Tipe | Aturan |
|---|---|---|
| `id` | bigserial PK | — |
| `jurnal_id` | bigint NOT NULL FK `jurnal_piutang` | — |
| `akun_buku` | text NOT NULL | CHECK daftar §2.1 |
| `arah` | char(1) NOT NULL | `D` / `K` |
| `jumlah_rp` | bigint NOT NULL | CHECK `> 0` |
| `invoice_id`, `akun_id` | uuid NOT NULL | = jurnal (trigger cek) |
| `kunci_ledger_saldo` | text | NOT NULL tepat bila `akun_buku = 'SALDO_PELANGGAN'`; UNIQUE |

#### 2.3.4 Penjaga tulis, fungsi posting, invarian

**Penjaga tulis (B3).** Pola `jaga_akun_saldo` (0025): penanda GUC saja tidak cukup, karena peran aplikasi bisa memanggil `set_config('nekat.posting_piutang','on',true)` sendiri.
- Trigger `BEFORE INSERT` pada `jurnal_piutang`, `entri_piutang`, `piutang_tempo`, dan `BEFORE UPDATE` pada `piutang_tempo`: lolos **hanya bila** `current_setting('nekat.posting_piutang', true) = 'on' AND jalur_pemilik(TG_RELID)`. Selain itu → `check_violation`.
- `BEFORE UPDATE OR DELETE` pada `jurnal_piutang`/`entri_piutang` → `tolak_ubah_append_only()`. `BEFORE DELETE` pada `piutang_tempo` → tolak.
- `BEFORE TRUNCATE` (FOR EACH STATEMENT) pada ketiga tabel → `tolak_truncate()` (pola T-056).
- Pada `piutang_tempo` UPDATE: hanya `sisa_rp`, `dibayar_rp`, `dikembalikan_rp`, `status`, `selesai_pada`, `versi` yang boleh berubah; status hanya maju (`TERBUKA → LUNAS | DIHAPUSBUKUKAN`).
- `REVOKE INSERT, UPDATE, DELETE, TRUNCATE` ketiga tabel dari peran aplikasi. Peran aplikasi hanya `SELECT` + `EXECUTE posting_jurnal_piutang`.

**`posting_jurnal_piutang(p jsonb) RETURNS jsonb`:** `SECURITY DEFINER`, milik pemilik tabel, `SET search_path = pg_catalog, public, pg_temp`.
1. Cari kunci (§2.2.2). Ada → kembalikan.
2. Validasi jenis aktif, pasangan akun buku, nominal > 0, Σ D = Σ K, ≥ 2 entri, dan sumber (§2.2.1).
3. `set_config('nekat.posting_piutang','on', true)`, sisipkan (untuk `TERBIT`: `piutang_tempo` dulu) jurnal + entri, perbarui proyeksi `piutang_tempo`, lalu `set_config(..., 'off', true)`. Status `TERBUKA → LUNAS` saat sisa 0 lewat jenis selain `HAPUS_BUKU`; `→ DIHAPUSBUKUKAN` hanya lewat `HAPUS_BUKU`.
4. Pelanggaran CHECK (`sisa_rp < 0`, `dikembalikan_rp > dibayar_rp`) → rollback seluruh transaksi pemanggil.

**Trigger tertunda (`CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`), diperiksa saat commit:**
- `entri_piutang_seimbang` (AFTER INSERT ON `entri_piutang`): setiap `jurnal_id` yang disentuh Σ D = Σ K.
- `jurnal_piutang_berentri` (AFTER INSERT ON `jurnal_piutang`, opsional 1): setiap jurnal baru punya ≥ 2 entri dan seimbang. Ini menolak jurnal tanpa entri, yang tidak terlihat oleh trigger pada `entri_piutang`.
- `entri_piutang_saldo_berpasangan`: setiap entri `SALDO_PELANGGAN` punya baris `ledger_saldo` dengan kunci = `kunci_ledger_saldo`, akun & invoice sama, tanda dan nominal cocok (K ↔ +, D ↔ −).
- `entri_piutang_tampungan_bertinjauan`: setiap entri K `TAMPUNGAN_TINJAUAN` punya `antrean_tinjauan` dengan `data.kunci_jurnal` = kunci jurnalnya.

**Fungsi posting tidak menulis `ledger_saldo` atau tinjauan.** Layanan PIU (TS) menulis ledger saldo lewat fungsi SAL khusus (§2.5) dan tinjauan lewat repo tinjauan di transaksi yang sama. Trigger tertunda memastikan keduanya ada.

### 2.4 Perluasan tabel & fungsi lama (semua di migrasi T-087)

| Objek | Perubahan | Catatan |
|---|---|---|
| `invoice` | CHECK `invoice_metode_bayar` `+ 'TEMPO'`; CHECK `invoice_status` `+ 'TEMPO'` | DROP + ADD `NOT VALID` lalu `VALIDATE` |
| `invoice` | CHECK `invoice_ttl_sesuai_metode` diganti: COD **atau TEMPO** → `ttl_menit`/`kedaluwarsa_pada` NULL | Temuan K-1 |
| `invoice` | CHECK `invoice_tempo_hanya_individu`: `metode_bayar <> 'TEMPO' OR (jenis_pesanan = 'INDIVIDU' AND grup_id IS NULL)` | Tempo tidak pernah untuk grup di E1 (§6.1) |
| `invoice` | Trigger `invoice_tempo_b2b` (BEFORE INSERT, `metode_bayar = 'TEMPO'`) | **Sebelum T-081 ada (opsional 6):** T-087 memeriksa `akun.jenis_pelanggan IN ('MITRA_GROSIR','FRANCHISE')` milik pembayar (kolom sudah ada). Pemeriksaan `jenis_pelanggan` ini **tetap permanen** (T-081 menjaga `jenis_pelanggan` selaras dengan `akun_usaha`); trigger BEFORE INSERT tidak bisa melihat `pesanan_individu.jalur` karena baris itu disisipkan sesudah invoice. Pemeriksaan jalur B2B untuk tempo ada di trigger tertunda `pesanan_usaha_sah` T-081 v0.3 (TEMPO ⇒ `jalur <> 'KONSUMEN'`). Fungsi posting `TERBIT` juga mensyaratkan invoice TEMPO punya baris `pesanan_individu` dalam transaksi yang sama, agar tidak ada invoice TEMPO tanpa jalur yang lolos pemeriksaan |
| `invoice` | CHECK `invoice_tempo_status`: `metode_bayar = 'TEMPO' → status IN ('TEMPO','LUNAS')`; `status = 'TEMPO' → metode_bayar = 'TEMPO'` | Job TTL J-01 tidak menyentuh tagihan tempo |
| `cek_status_akhir_invoice()` (0004:309) | Ganti: selain `DITERBITKAN → *`, izinkan **`TEMPO → LUNAS`** hanya bila `piutang_tempo.status = 'LUNAS'` untuk invoice itu. Transisi lain dari `TEMPO` ditolak | **Temuan K-10.** `lunas_pada` = `waktu_ekonomi` jurnal terakhir yang membuat sisa 0 |
| `sinkron_pemakaian_promo_invoice()` (0013) | Tidak berubah: `TEMPO → LUNAS` memicu `DIRESERVASI → TERPAKAI` lewat cabang `LUNAS` yang sudah ada | Hapus buku tidak melepas reservasi promo (kuota tetap terpakai) |
| `cek_pemakaian_promo()` INSERT (0013:289) | Ganti syarat `inv.status <> 'DITERBITKAN'` menjadi `NOT (inv.status = 'DITERBITKAN' OR (inv.status = 'TEMPO' AND inv.metode_bayar = 'TEMPO'))` | **Temuan K-5.** Tagihan tempo terbit langsung `TEMPO`, tidak pernah `DITERBITKAN` |
| Predikat siap diproses (B5, K-4) | Fungsi SQL baru `invoice_siap_diproses(p_metode text, p_status text) RETURNS boolean IMMUTABLE`: `(COD ∧ status ∈ {DITERBITKAN, LUNAS}) ∨ (XENDIT ∧ status = LUNAS) ∨ (TEMPO ∧ status ∈ {TEMPO, LUNAS})`. `cek_paket_individu()` (0023:50) diganti memakai fungsi ini | **Temuan K-4.** Satu predikat untuk DB dan repo (§2.5) |
| `cek_status_akhir_pembayaran()` (0029:129) | Ganti: tambahkan `OLD.status IN ('KEDALUWARSA','GAGAL') AND NEW.status = 'DITERIMA_TEMPO' AND NEW.tujuan = 'PIUTANG_TEMPO'`. Cabang `NOMINAL_TIDAK_COCOK → DITERIMA_TEMPO` dengan `pengajuan_tinjauan` DISETUJUI tindakan `TERAPKAN_KE_PIUTANG` ditambahkan T-088b | **Temuan K-11.** Dari `MENUNGGU` sudah boleh ke mana saja (trigger lain menjaga tujuan) |
| `pembayaran` | Kolom `tujuan text NOT NULL DEFAULT 'TAGIHAN'`, CHECK `IN ('TAGIHAN','PIUTANG_TEMPO')`; trigger: `PIUTANG_TEMPO` ⇔ invoice `metode_bayar = 'TEMPO'`; `tujuan` tidak bisa diubah | Default mengisi baris lama tanpa rewrite (PG ≥ 11) |
| `pembayaran` | Kolom `jumlah_diterima_rp bigint NULL` (nominal capture dari GET; opsional 4) | Wajib NOT NULL untuk `DITERIMA_TEMPO` (CHECK) |
| `pembayaran` | CHECK `pembayaran_status` `+ 'DITERIMA_TEMPO'`; `pembayaran_lunas_lengkap` diperluas: `DITERIMA_TEMPO` wajib `paid_at_gateway` | Di luar `pembayaran_satu_hidup_uk`; UK tetap menjamin maks. 1 `MENUNGGU` per tagihan |
| `pembayaran` | Trigger: `tujuan = 'PIUTANG_TEMPO'` tidak pernah → `LUNAS`/`LUNAS_TERLAMBAT`; `tujuan = 'TAGIHAN'` tidak pernah → `DITERIMA_TEMPO` | Ini yang membuat fallback W6 gagal keras (§4.3) |
| `ledger_saldo` | CHECK `ledger_jenis` `+ 'PAKAI_TEMPO'` (debit), `+ 'KELEBIHAN_TEMPO'` (kredit); `ledger_tanda_sesuai_jenis` diperluas | Refund sisa memakai jenis & kunci asli (`REFUND`) |
| View `pengembalian_per_baris` & `pengembalian_per_invoice` | §2.6 | Dipakai SAL dan fungsi posting |
| `antrean_tinjauan` | CHECK `tinjauan_jenis` `+ 'TEMPO_LEWAT'`, `'TEMPO_PEMBAYARAN_DITAHAN'`, `'TEMPO_REFUND_DITAHAN'`, `'REKON_PIUTANG'` | — |
| `konfigurasi` | Baris `tempo.aktif = 'false'::jsonb`. Trigger `konfigurasi_tempo_aktif_ketat` (BEFORE INSERT/UPDATE `WHERE kunci = 'tempo.aktif'`): `jsonb_typeof(nilai) = 'boolean'` (string `"true"`, angka, NULL ditolak). Kunci angka tempo tanpa baris bawaan | Opsional 5. Syarat atestasi untuk `true` ditambahkan T-088b (§10.5) |
| `akun` | Trigger `akun_dihapus_tanpa_piutang` (BEFORE UPDATE OF status, `NEW.status = 'DIHAPUS'`): tolak bila ada `piutang_tempo` `TERBUKA` untuk akun | Opsional 2. Dijalankan **di bawah kunci baris akun** yang sedang di-UPDATE, sehingga tidak ada celah antara cek dan UPDATE (§5 aturan 4) |

Catatan dokumen yang ditulis T-087:
- `docs/flow/pembayaran.md` §3 butir 2 (opsional 7): tambahkan pengecualian "Piutang tempo (T-086) dicatat di ledger piutang terpisah; saldo tetap ≥ 0 dan tidak pernah menjadi utang". Butir 5: paragraf "Posisi tempo" (§5). §8.2: baris `PAKAI_TEMPO`, `KELEBIHAN_TEMPO`, dan refund tagihan tempo.
- `docs/spec/T-010-notifikasi-job.md` (T-088a): baris J-22, J-23.

**Tidak dibuat di E0:** `akun_tempo`, `permintaan_pelunasan_tempo`, undangan, KYC, pengajuan limit/hapus buku. Tanpa `akun_tempo` dan tanpa rute, E0 tidak punya permukaan yang bisa dipakai pembeli.

### 2.5 Kode E0 (T-087)

- `packages/domain/src/piutang/`: tipe jenis/akun buku, matriks pasangan, penurun kunci, fungsi murni `rencanaPembayaran(sisa, jumlah, akunAktif) → {kePiutang, keSaldo, keTampungan}`, `rencanaPengurangan(O, P, D, R, akunAktif) → {kePiutang, keSaldo, keTampungan, ditahan}`, `hitungJatuhTempo`, label Bahasa Indonesia.
- `packages/domain/src/pengiriman/individu.ts`: `keputusanSiapIndividu` menerima `metodeBayar = 'TEMPO'` (`TEMPO`/`LUNAS` → `SIAP`, lainnya `LEWATI`). Konstanta tabel kebenaran `SIAP_DIPROSES` diekspor dan dipakai tes paritas dengan fungsi SQL `invoice_siap_diproses`.
- `packages/db/src/repo/ledger-piutang.ts`: `postingJurnal(tx, rencana)` (cari kunci → rencana → panggil fungsi DB), `bacaPiutang`, `cariSelisihPiutang` (kueri R1–R11 §7, hanya baca).
- `packages/db/src/repo/ledger-saldo.ts` (**opsional 8**): titik masuk SAL baru, terpisah dari `kredit()` (yang tetap menolak jenis di luar `JENIS_KREDIT_UMUM`, baris 844):
  - `kreditRefundTempo(tx, {invoiceId, sumber, jumlahRp})`: `REFUND` dengan kunci asli sumber, hanya untuk invoice `metode_bayar = 'TEMPO'`, dipanggil PIU **setelah** jurnal `PENGURANGAN` diposting di transaksi yang sama. Pagar: jurnal berpasangan sudah ada dengan nominal sama + `dikembalikan_rp ≤ dibayar_rp`. **Tidak** memanggil pagar §2.6 lagi (nominalnya sudah termasuk di `R`), lihat akhir §2.6.
  - `kreditKelebihanTempo(tx, {pembayaranId | pengajuanTinjauanId, jumlahRp})`: `KELEBIHAN_TEMPO`, kunci `kelebihan-tempo:{pembayaran_id}`, `dapat_dicairkan_sejak` K-34 (TP-08).
  - `debitPelunasanTempo` (T-088a): `PAKAI_TEMPO`, kunci `debit-tempo:{permintaan_id}`; saldo cukup di dalam kunci `akun_saldo`; akun AKTIF.
  - `kredit()` mengalihkan invoice `metode_bayar = 'TEMPO'` ke galat `TAGIHAN_TEMPO_LEWAT_PIU` (bukan `INVOICE_TIDAK_SESUAI` diam-diam), supaya jalur refund lama yang belum dialihkan langsung terlihat di tes (Temuan K-3; pengalihan jalur di T-088a).
- **Pagar pengembalian (§2.6, B1)** diterapkan di `wajibDalamNilaiBaris`, `wajibDalamNilaiBarangPeserta`, `wajibAlokasiPertama`, `wajibDalamDanaPeserta`, `danaKembaliInvoice` di T-087, karena jurnal `PENGURANGAN` sudah bisa diposting di E0.
- Repo yang memakai predikat siap diproses (`pesanan-individu-siap.ts` sapuan & `hentikanPickingBatal` baris 357, `outbox-picking.ts` klaim baris 75, `pengiriman.ts` `INVOICE_INDIVIDU_SIAP` baris 366) diganti memanggil `invoice_siap_diproses(i.metode_bayar, i.status)`. Perilaku XENDIT/COD tidak berubah (tes lama hijau); TEMPO tidak bisa muncul selama flag mati.
- Tidak ada rute API. Tidak ada job terjadwal. Tes E0 menyalakan `tempo.aktif` hanya lewat util tes (`*.test-util.ts`) di DB uji.

### 2.6 Pagar pengembalian bersama (B1)

Dua view (`SECURITY INVOKER`, dibaca di bawah kunci invoice):

```sql
-- Σ pengembalian per baris: refund saldo NON-tempo + seluruh nominal R jurnal PENGURANGAN tempo.
-- Refund saldo yang berpasangan dengan jurnal PENGURANGAN tidak dihitung lagi (sudah termasuk di R).
CREATE VIEW pengembalian_per_baris AS
  SELECT referensi_id AS baris_id, SUM(jumlah_rp) AS jumlah_rp FROM (
    SELECT l.referensi_id, l.jumlah_rp FROM ledger_saldo l
     WHERE l.jenis = 'REFUND' AND l.referensi_jenis = 'BARIS_INVOICE'
       AND NOT EXISTS (SELECT 1 FROM entri_piutang e WHERE e.kunci_ledger_saldo = l.kunci_idempotensi)
    UNION ALL
    SELECT j.referensi_id, e.jumlah_rp FROM jurnal_piutang j JOIN entri_piutang e ON e.jurnal_id = j.id
     WHERE j.jenis = 'PENGURANGAN' AND j.referensi_jenis = 'BARIS_INVOICE'
       AND e.akun_buku = 'PENGURANGAN_PENJUALAN' AND e.arah = 'D'
  ) s GROUP BY referensi_id;
-- Σ pengembalian per invoice: semua jenis yang dihitung danaKembaliInvoice (REFUND, REFUND_ONGKIR,
-- SELISIH_HARGA) yang TIDAK berpasangan, ditambah seluruh R jurnal PENGURANGAN (referensi apa pun).
CREATE VIEW pengembalian_per_invoice AS
  SELECT invoice_id, SUM(jumlah_rp) AS jumlah_rp FROM (
    SELECT l.invoice_id, l.jumlah_rp FROM ledger_saldo l
     WHERE l.jenis IN ('REFUND', 'REFUND_ONGKIR', 'SELISIH_HARGA') AND l.invoice_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM entri_piutang e WHERE e.kunci_ledger_saldo = l.kunci_idempotensi)
    UNION ALL
    SELECT j.invoice_id, e.jumlah_rp FROM jurnal_piutang j JOIN entri_piutang e ON e.jurnal_id = j.id
     WHERE j.jenis = 'PENGURANGAN' AND e.akun_buku = 'PENGURANGAN_PENJUALAN' AND e.arah = 'D'
  ) s GROUP BY invoice_id;
```

**Cara pakai di pagar SAL (substitusi sempit).** Setiap pagar mengganti **hanya** suku "Σ `ledger_saldo` REFUND ber-referensi `BARIS_INVOICE`" dengan view, dan **mempertahankan semua suku lainnya** persis seperti sekarang:

| Pagar (`ledger-saldo.ts`) | Suku yang diganti | Suku yang tetap |
|---|---|---|
| `wajibDalamNilaiBaris` | Σ REFUND baris → `pengembalian_per_baris` | nilai baris (`harga_dibayar × qty − potongan`) |
| `wajibDalamNilaiBarangPeserta` | Σ REFUND baris barang peserta → Σ `pengembalian_per_baris` atas baris itu | Σ `SELISIH_HARGA` ber-referensi `PESERTA_GRUP` + jumlah; himpunan baris BARANG peserta |
| `wajibDalamDanaPeserta` | suku REFUND baris peserta → view per baris | Σ `SELISIH_HARGA` (`PESERTA_GRUP`), `REFUND_ONGKIR` (peserta dari kunci), REFUND `SLOT_BATAL`/`BIAYA_ADMIN_A8` (referensi peserta) |
| `wajibAlokasiPertama` | cek keberadaan REFUND `…:ALOKASI:…` | ditambah cek jurnal berkunci `piutang-kurang:refund:{baris}:ALOKASI:%` |
| `danaKembaliInvoice` (`kembaliLunasRp`) | Σ REFUND/REFUND_ONGKIR/SELISIH_HARGA per invoice → `pengembalian_per_invoice` | `saldoBalikRp` tetap dihitung terpisah |

Untuk invoice XENDIT/COD tidak ada entri piutang, sehingga view menghasilkan angka yang sama persis dengan suku lama. Regresi dijaga TMP-I-17.

- Fungsi posting `PENGURANGAN` memakai view yang sama: Σ per baris (termasuk `R` baru) ≤ nilai baris, dan Σ per invoice (termasuk `R` baru) ≤ `total_rp`.
- Akibatnya baris tempo yang sudah dikembalikan penuh lewat `STOK_HABIS` ditolak `MELEBIHI_DIBAYAR` bila dicoba lagi lewat `ALOKASI`, keluhan, atau refund saldo langsung (TMP-I-16).

**Refund saldo yang berpasangan (round 2, butir 2).** `kreditRefundTempo` dan pelepasan `KEMBALIKAN_KE_SALDO` dari tampungan **tidak** memanggil pagar §2.6 lagi, karena nominalnya sudah termasuk di `R` jurnal `PENGURANGAN` yang dicek fungsi posting. Menambahkannya lagi akan menghitung dua kali dan menolak refund 100% yang sah. Pagar untuk entri berpasangan adalah:
1. jurnal `PENGURANGAN` (atau `LEPAS_TAMPUNGAN`) dengan entri K `SALDO_PELANGGAN` ber-`kunci_ledger_saldo` = kunci entri ini **sudah ada** di transaksi yang sama, dengan nominal sama; dan
2. `piutang_tempo.dikembalikan_rp ≤ dibayar_rp` (CHECK tabel).

Urutan wajib: layanan PIU **memposting jurnal lebih dulu**, lalu memanggil `kreditRefundTempo` di transaksi yang sama. Fungsi SAL membaca entri jurnal itu (syarat 1) dan menolak `PASANGAN_TIDAK_ADA` bila belum ada. Trigger tertunda `entri_piutang_saldo_berpasangan` tetap menjaga arah sebaliknya saat commit. Tes TMP-I-27.

---

## 3. E1 — Konfigurasi, kelayakan, undangan, limit (T-088b, KYC T-088c)

### 3.1 Konfigurasi (semua kosong kecuali flag)

| Kunci | Bawaan | Arti bila kosong / tidak sah | Diubah oleh |
|---|---|---|---|
| `tempo.aktif` | `false` (jsonb boolean) | Tempo tidak tersedia. Tagihan yang sudah ada tetap bisa dilunasi (E-5) | owner + TOTP ulang + atestasi gerbang (§10.5) |
| `tempo.limit_maks_per_akun_rp` | kosong | 0 → pengajuan limit ditolak `TEMPO_ANGKA_BELUM_DIATUR` | owner (angka pemilik, F2-29) |
| `tempo.plafon_total_rp` | kosong | 0 → tempo tidak tersedia untuk siapa pun | owner (F2-29) |
| `tempo.jangka_hari` | kosong | 0 → opsi "Bayar tempo" tidak tampil, API `TEMPO_ANGKA_BELUM_DIATUR` | owner (F2-29) |
| `tempo.syarat_min_pesanan_lunas` | kosong | Tidak ada akun yang layak diundang | owner (F2-29) |
| `tempo.syarat_min_umur_mitra_hari` | kosong | Tidak ada akun yang layak diundang | owner (F2-29) |
| env `TEMPO_TTL_INSTRUKSI_MENIT` | teknis | Masa berlaku QR/VA pelunasan (bukan angka bisnis) | Joseph (env) |
| env `TEMPO_PENGINGAT_HARI` | teknis | Hari pengingat in-app (E-5 "diatur env") | Joseph (env) |
| env `TEMPO_UNDANGAN_BERLAKU_JAM` | teknis | Undangan kedaluwarsa | Joseph (env) |

Pelunasan sebagian atas pilihan pembeli **tidak dibangun** di T-088 (§4.5). Kunci `tempo.bayar_sebagian` baru dibuat bila TP-02 memutuskan "ya", di task terpisah.

"Tidak sah" = bukan integer positif dalam batas `bigint`. Nilai rusak diperlakukan sama dengan kosong dan dicatat `log_audit KONFIG_TIDAK_SAH`. Perubahan angka dicatat `log_admin` dan **tidak berlaku surut**: tagihan memakai snapshot `jangka_hari`, dan limit disetujui tidak dipotong otomatis. Bila `limit_maks_per_akun_rp` turun di bawah limit akun, limit efektif = `min(limit disetujui, limit_maks)` dan panel menandai akun itu.

### 3.2 `akun_tempo` & mesin status akun

Tabel `akun_tempo` (T-088a, karena jalur uang membacanya; diisi oleh alur T-088b): `akun_id` PK FK `akun`, `status`, `limit_rp` (bigint NULL, hanya dari keputusan limit DISETUJUI), `pengajuan_limit_id`, `versi_perjanjian`, `diundang_oleh`, `diundang_pada`, `undangan_kedaluwarsa_pada`, `alasan_status`, `versi`. Riwayat: `riwayat_akun_tempo` append-only. Penjaga tulis sama dengan §2.3.4 (fungsi milik pemilik tabel); `limit_rp` hanya bisa diisi dari fungsi keputusan limit yang memeriksa empat mata.

```mermaid
stateDiagram-v2
    [*] --> DIUNDANG: admin mengundang kandidat layak (§3.3)
    DIUNDANG --> MENUNGGU_LIMIT: pembeli mengirim KYC + menyetujui perjanjian versi berlaku
    DIUNDANG --> UNDANGAN_BERAKHIR: kedaluwarsa / ditolak pembeli / dibatalkan admin
    MENUNGGU_LIMIT --> AKTIF: keputusan limit DISETUJUI (empat mata)
    AKTIF --> AKTIF: perubahan limit DISETUJUI
    AKTIF --> DIBEKUKAN_TEMPO: J-22, tagihan tempo lewat jatuh tempo
    DIBEKUKAN_TEMPO --> DITINJAU_PULIH: piutang lunas (otomatis)
    DITINJAU_PULIH --> AKTIF: owner memulihkan (TP-06)
    AKTIF --> DICABUT: admin/owner mencabut, atau Mitra/Franchise dicabut (C-2/D-1)
    MENUNGGU_LIMIT --> DICABUT: admin/owner
    DIBEKUKAN_TEMPO --> DICABUT: hapus buku DISETUJUI (otomatis) / admin
    DITINJAU_PULIH --> DICABUT: owner
    UNDANGAN_BERAKHIR --> DIUNDANG: undangan baru (baris riwayat baru)
    DICABUT --> DIUNDANG: undangan baru, hanya bila tidak ada piutang TERBUKA
```

| Status | Boleh checkout tempo? | Boleh pesanan B2B bayar di muka? | Boleh melunasi? |
|---|---|---|---|
| `DIUNDANG`, `MENUNGGU_LIMIT`, `UNDANGAN_BERAKHIR` | tidak | ya | — |
| `AKTIF` | ya, bila syarat E-3 terpenuhi | ya | ya |
| `DIBEKUKAN_TEMPO` | tidak | **tidak** (F2-27), kecuali pelunasan | ya |
| `DITINJAU_PULIH` | tidak | ya (sudah lunas) | — |
| `DICABUT` | tidak | ya, bila tidak ada piutang lewat jatuh tempo | ya |

Sebelum T-088c ter-merge, transisi `DIUNDANG → MENUNGGU_LIMIT` tidak tersedia (tombol "Terima" tidak tampil, API `KYC_BELUM_TERSEDIA`), sehingga tidak ada akun yang bisa mencapai `AKTIF` tanpa KYC.

Pencabutan status Mitra/Franchise (C-2, D-1) → `akun_tempo → DICABUT` di transaksi yang sama. Piutang terbuka tetap harus dilunasi.

Akun `DIBEKUKAN` (F-10, `akun.status`) tetap mengikuti aturan lama: tidak bisa checkout atau memakai saldo. Pelunasan tempo lewat **gateway** oleh akun beku tetap diterima: bagian piutang diterapkan, kelebihan ke `TAMPUNGAN_TINJAUAN` + `DANA_DITAHAN` (§4.3). Akun `DIHAPUS` tidak bisa terjadi selama ada piutang TERBUKA (trigger §2.4; TP-12).

### 3.3 Kelayakan & undangan (E-1, T-088b)

Kandidat (`GET /api/admin/tempo/kandidat`, dihitung server):
1. `akun.status = 'AKTIF'`, `jenis_pelanggan IN ('MITRA_GROSIR','FRANCHISE')` dan terverifikasi (T-082/T-084).
2. Jumlah pesanan B2B LUNAS yang selesai terkirim ≥ `tempo.syarat_min_pesanan_lunas` (definisi TP-13).
3. Umur status Mitra/Franchise ≥ `tempo.syarat_min_umur_mitra_hari`.
4. Tidak punya `akun_tempo` berstatus `DIUNDANG`/`MENUNGGU_LIMIT`/`AKTIF`/`DIBEKUKAN_TEMPO`/`DITINJAU_PULIH`.
5. Salah satu syarat kosong → daftar kosong + banner "Syarat riwayat belum diisi pemilik".

Undangan (`POST /api/admin/tempo/undangan`): izin `tempo.undang`, syarat dicek ulang di bawah kunci `akun_tempo` (insert `ON CONFLICT` pada PK). Notifikasi in-app. WA hanya setelah template utility disetujui Meta.

Menerima undangan (`POST /api/tempo/undangan/terima`, **T-088c**):
- **KYC (F2-28): NIK, foto KTP pemilik usaha, NIB.** Terenkripsi aplikasi (AES-GCM, kunci env `TEMPO_KYC_KUNCI`, `kunci_versi` untuk rotasi), foto di object storage region Indonesia (H12) dengan URL bertanda tangan berumur pendek, [RAHASIA]/[PII]. Tidak pernah di log, payload error, atau WA. Akses lewat tombol tercatat (`tempo.kyc_lihat`, TOTP ulang, alasan; AG-06).
- **Dibangun hanya setelah pendapat hukum** (§10.3).
- Persetujuan perjanjian tempo **berversi** (teks konsultan, mekanisme T-017). Tanpa versi berlaku → `PERJANJIAN_BELUM_ADA`.
- Hasil: `akun_tempo → MENUNGGU_LIMIT`.

### 3.4 Limit empat mata (E-2, T-088b)

`pengajuan_limit_tempo` (append-only): `id`, `akun_id`, `limit_rp` > 0, `alasan`, `diajukan_oleh`, `dibuat_pada`. `keputusan_limit_tempo` (append-only, UNIQUE per pengajuan): `keputusan` (`DISETUJUI`/`DITOLAK`), `diputus_oleh`, CHECK/trigger `diputus_oleh ≠ diajukan_oleh` (pola 0004), `alasan`.

1. Ajukan: `tempo.limit_ajukan`, `limit_rp ≤ tempo.limit_maks_per_akun_rp` (kosong/0 → 422 `TEMPO_ANGKA_BELUM_DIATUR`). Maks. 1 pengajuan menunggu per akun.
2. Putus: `tempo.limit_setujui`, pemutus ≠ pengaju, kedua admin AKTIF. Batas dicek **ulang** saat disetujui.
3. Plafon: saat disetujui, panel menampilkan Σ limit disetujui vs `tempo.plafon_total_rp` sebagai **peringatan**. Pagar keras plafon ada di checkout atas Σ **sisa piutang** (TP-05).
4. DISETUJUI → `akun_tempo.limit_rp = limit`, `MENUNGGU_LIMIT → AKTIF`. Menurunkan limit di bawah sisa yang terbuka tidak memengaruhi tagihan berjalan.
5. Semua aksi: log_admin + log_audit (tanpa nominal di WA, N-11).

### 3.5 Jatuh tempo

- `jatuh_tempo_pada` = awal hari berikutnya (00:00 WIB, eksklusif) dari tanggal kalender WIB `tanggal(diterbitkan_pada, Asia/Jakarta) + jangka_hari`. Dihitung `hitungJatuhTempo`, snapshot di `piutang_tempo`. Basis "terbit" mengikuti fase-2 E-3; alternatif di TP-03.
- "Lewat jatuh tempo" = `now() ≥ jatuh_tempo_pada` dan `status = 'TERBUKA'`.
- Hari libur tidak menggeser jatuh tempo di E1 (TP-03).
- Aging panel (E.3): hari lewat = `floor((now − jatuh_tempo_pada) / 1 hari) + 1`, kelompok 1–7, 8–30, > 30 hari (batas dari PRD).

---

## 4. E1 — Alur uang (T-088a)

### 4.1 Checkout tempo (E-3)

Checkout B2B yang ada (T-083/T-085) menerima `caraBayar: "TEMPO"`. Opsi hanya muncul di ringkasan dari server bila semua syarat terpenuhi. Klien tidak pernah mengirim nominal.

Di dalam transaksi penerbitan (urutan kunci §5):

| # | Syarat | Gagal → |
|---|---|---|
| 1 | `tempo.aktif = true` (dibaca di dalam transaksi; juga dicek fungsi posting) | 404 `FITUR_NONAKTIF` |
| 2 | `tempo.jangka_hari` dan `tempo.plafon_total_rp` sah dan > 0 | 409 `TEMPO_ANGKA_BELUM_DIATUR` |
| 3 | `akun_tempo.status = 'AKTIF'`, `akun.status = 'AKTIF'`, Mitra/Franchise masih terverifikasi | 403 `TEMPO_TIDAK_AKTIF` / `AKUN_DIBEKUKAN` |
| 4 | Tidak ada `piutang_tempo` TERBUKA (juga dijaga UK) | 409 `TEMPO_TAGIHAN_TERBUKA_ADA` |
| 5 | `total_rp ≤ min(akun_tempo.limit_rp, tempo.limit_maks_per_akun_rp)` | 409 `TEMPO_LIMIT_KURANG` |
| 6 | Σ `sisa_rp` semua piutang TERBUKA + `total_rp` ≤ `tempo.plafon_total_rp` (di bawah advisory `tempo-plafon`) | 409 `TEMPO_PLAFON_PENUH` ("Tempo sedang tidak tersedia, silakan bayar di muka") |
| 7 | `pakai_saldo = false` (TP-04) | 422 `SALDO_TIDAK_UNTUK_TEMPO` |
| 8 | Bukan COD (struktural) | — |
| 9 | Harga, pagar modal, minimum order B2B, stok, slot: **sama persis** dengan checkout B2B bayar di muka | kode error yang sudah ada |
| 10 | `jumlahDisetujuiRp` = total yang dilihat pembeli | 409 `TOTAL_BERUBAH` |

Efek (satu transaksi): insert invoice (`metode_bayar = 'TEMPO'`, `status = 'TEMPO'`, TTL NULL, `saldo_dipakai_rp = 0`, `sisa_bayar_rp = total_rp`; kolom `sisa_bayar_rp` **tidak** dipakai sebagai sisa piutang), baris & snapshot (K-15), reservasi stok, promo (trigger K-5 yang diperluas), jurnal `TERBIT`. Setelah commit, sapuan picking memilih tagihan karena `invoice_siap_diproses('TEMPO','TEMPO') = true`. Ketuk ganda → hasil sama (advisory `(akun, kunci)` jalur individu); invoice tempo kedua tidak mungkin terbit (UK).

### 4.2 Permintaan pelunasan & instruksi QRIS/VA

Tabel `permintaan_pelunasan_tempo` (T-088a, append-only): `id` uuid PK = header `Idempotency-Key` dari klien (UUID per tindakan konfirmasi), `invoice_id`, `akun_id`, `jenis` (`GATEWAY`/`SALDO`), `jumlah_rp`, `metode?`, `kanal?`, `dibuat_pada`. Kunci yang sama dengan isi berbeda → 409 `KUNCI_BENTROK`.

`POST /api/tempo/tagihan/:invoiceId/bayar { metode: "QRIS"|"VA", kanal? }` + `Idempotency-Key`:
- Pemilik = pembayar sesi (lintas akun → 404). Piutang `TERBUKA`. Tinjauan `TEMPO_PEMBAYARAN_DITAHAN`/`NOMINAL_TIDAK_COCOK` terbuka atas tagihan → 409 `PEMBAYARAN_DITINJAU` (pola WH-05).
- Nominal = `piutang_tempo.sisa_rp` dibaca di bawah kunci. **Field `jumlahRp` tidak dibangun:** skema rute tidak mendefinisikannya, field tak dikenal diabaikan, dan tes memastikan nominal tetap = sisa (TMP-I-36).
- Insert permintaan (`GATEWAY`) lalu `pembayaran` (`tujuan = 'PIUTANG_TEMPO'`, `MENUNGGU`, **`kunci_idempotensi = bayar-tempo:{permintaan_id}`**, bukan nomor urut (opsional 9), `kedaluwarsa_pada = now + TEMPO_TTL_INSTRUKSI_MENIT`). UK `pembayaran_satu_hidup_uk` menjamin maks. 1 `MENUNGGU`: permintaan baru saat masih ada `MENUNGGU` → kembalikan instruksi yang ada. Commit, lalu `buatPembayaran` Xendit di luar transaksi dengan `external_id = pembayaran.id` (FP-01). VA closed amount, nama VA = merchant NEKAT.
- Sisa berubah setelah instruksi dibuat (refund baris) → instruksi lama tidak dibatalkan otomatis; bila dibayar, kelebihan ke saldo (§4.3). FE menampilkan "Nominal tagihan berubah, buat instruksi baru" (alur ganti metode §4.2 pembayaran.md, dengan `Idempotency-Key` baru).

### 4.3 Webhook & penerapan ke piutang (W6 tempo)

W1–W5b tidak berubah. Di W6, **sebelum** tabel keputusan §6.2 pembayaran.md:

```
jika pembayaran.tujuan = 'PIUTANG_TEMPO'  → penanganPiutang(pembayaran, hasilGet)
selain itu                                → alur lama (§6.2) tanpa perubahan
```

`penanganPiutang` (satu transaksi, urutan §5). Nominal capture `c` = nominal dari GET (objek payment bila L3-a T-030 sudah diverifikasi). `c` disimpan ke `pembayaran.jumlah_diterima_rp`.

| Status GET | Kondisi di dalam kunci | Hasil | `webhook_proses.hasil` |
|---|---|---|---|
| PAID, `c = jumlah_rp` | pembayaran ∈ {MENUNGGU, KEDALUWARSA, GAGAL}; piutang TERBUKA; akun pembayar AKTIF | pembayaran → `DITERIMA_TEMPO`. Jurnal `BAYAR_GATEWAY`: D kliring `c`, K piutang `min(c, sisa)`, K `SALDO_PELANGGAN` kelebihan + `kreditKelebihanTempo` (`kelebihan-tempo:{pembayaran_id}`). Sisa 0 → piutang & invoice LUNAS, `akun_tempo DIBEKUKAN_TEMPO → DITINJAU_PULIH` | DIPROSES |
| PAID, `c = jumlah_rp` | sama, tetapi akun pembayar DIBEKUKAN (F-10) atau DIHAPUS | Jurnal `BAYAR_GATEWAY` yang sama, tetapi kelebihan → K `TAMPUNGAN_TINJAUAN` + tinjauan `DANA_DITAHAN` (`data.kunci_jurnal`). Bagian piutang tetap diterapkan | DIPROSES |
| PAID, `c = jumlah_rp` | piutang **LUNAS** | Seperti dua baris atas dengan bagian piutang 0 (seluruh `c` ke saldo atau tampungan) | DIPROSES |
| PAID, `c = jumlah_rp` | piutang **DIHAPUSBUKUKAN** | pembayaran → `DITERIMA_TEMPO`. Jurnal `TAMPUNG` (seluruh `c`) + tinjauan `TEMPO_PEMBAYARAN_DITAHAN` + alert. Tidak otomatis ke saldo | DIPROSES |
| PAID | pembayaran sudah `DITERIMA_TEMPO` | no-op (kunci jurnal dicari dulu, §2.2.2) | DUPLIKAT |
| PAID, `c ≠ jumlah_rp` (W5) | — | pembayaran → `NOMINAL_TIDAK_COCOK` (alur lama) + tinjauan dengan `c` di data tinjauan. Tanpa jurnal sampai diputus (§4.6) | NOMINAL_TIDAK_COCOK |
| EXPIRED / FAILED | pembayaran MENUNGGU | → KEDALUWARSA / GAGAL; piutang tidak berubah | DIPROSES |

Aturan penting:
- **Tidak ada "terlambat" untuk pelunasan tempo.** PAID setelah `pembayaran.kedaluwarsa_pada` atau setelah jatuh tempo tetap mengurangi piutang. `LUNAS_TERLAMBAT` tidak pernah dipakai untuk `tujuan = 'PIUTANG_TEMPO'` (trigger §2.4).
- Basis waktu ekonomi = `paid_at` dari GET (F-11). J-22 memeriksa pembayaran `MENUNGGU` lewat GET sebelum membekukan (§7.1).
- Urutan acak: EXPIRED sebelum PAID → GET PAID → diproses sebagai PAID.
- Dua pelunasan bersamaan (QR lama + bayar saldo): serial di bawah kunci invoice; yang kedua menemukan sisa lebih kecil atau 0, kelebihan ke saldo. Uang tidak hilang atau terhitung ganda.
- **Fallback bila dispatch hilang (menyelesaikan kontradiksi v0.1, opsional 3):** alur lama akan mencoba `LUNAS_TERLAMBAT` + `BAYAR_TERLAMBAT`. Trigger §2.4 menolak transisi itu, transaksi rollback, respons `5xx`, Xendit mengulang, dan alert webhook berbunyi. Tidak ada kredit saldo. Uang tetap tercatat di Xendit dan di-rekonsiliasi J-12 sampai kode yang benar ter-deploy. §0 butir 8 menyatakan hal yang sama.

### 4.4 Pelunasan dengan saldo

`POST /api/tempo/tagihan/:invoiceId/bayar-saldo { jumlahDisetujuiRp }` + `Idempotency-Key` (permintaan `jenis = 'SALDO'`):
- Akun `AKTIF` (beku → 403, C16-01). Piutang TERBUKA.
- `jumlahDisetujuiRp` wajib = sisa (beda → 409 `TOTAL_BERUBAH`), saldo wajib ≥ sisa (kurang → 409 `SALDO_KURANG`). Kombinasi "sebagian saldo + sebagian VA" tidak tersedia (pola `bayar-saldo` T-065 §3; TP-02).
- Satu transaksi: `debitPelunasanTempo` (`PAKAI_TEMPO`, `debit-tempo:{permintaan_id}`) + jurnal `BAYAR_SALDO` (`piutang-saldo:{permintaan_id}`, `kunci_ledger_saldo` = kunci debit). Sisa 0 → piutang & invoice LUNAS, pembayaran `MENUNGGU` lain → KEDALUWARSA + outbox `BATAL_PEMBAYARAN_XENDIT`; QR yang tetap terbayar sesudahnya → §4.3 "piutang LUNAS".
- Diulang dengan `Idempotency-Key` sama → hasil sama.

### 4.5 Pelunasan sebagian

Fase-2 E-4: "Pelunasan sebagian tidak tersedia di E1". Brief T-086 meminta dicakup. Keputusan spec:
- **Struktur mendukung** sisa yang turun bertahap. Ini wajib karena refund baris (K-29) dan kelebihan instruksi lama sudah menghasilkan pengurangan sebagian, dan `DITERIMA_TEMPO` berulang bisa terjadi (QR lama + instruksi baru).
- **Pilihan pembeli untuk membayar kurang dari sisa tidak dibangun** sampai TP-02 diputuskan. Tidak ada flag, tidak ada field `jumlahRp`. Bila TP-02 = ya, itu task terpisah (rute, UI, batas minimum kanal K-50, tes).
- Selama sisa > 0, akun tetap `DIBEKUKAN_TEMPO`.

### 4.6 Uang yang tidak boleh diterapkan otomatis (putusan T-088b)

Tinjauan dengan uang di `TAMPUNGAN_TINJAUAN` (`DANA_DITAHAN` tempo, `TEMPO_PEMBAYARAN_DITAHAN`), tinjauan tanpa uang `TEMPO_REFUND_DITAHAN`, dan `NOMINAL_TIDAK_COCOK` atas pembayaran tempo diputus dengan pola T-065: admin A mengajukan, owner B (≠ A) memutus, TOTP ulang, `versiSebelum`. `pengajuan_tinjauan.tindakan` diperluas:

| Tindakan | Untuk | Efek saat DISETUJUI |
|---|---|---|
| `TERAPKAN_KE_PIUTANG` | `NOMINAL_TIDAK_COCOK` atas pembayaran tempo, piutang TERBUKA | pembayaran → `DITERIMA_TEMPO` (cabang trigger K-11 T-088b), `jumlah_diterima_rp = c` dari data tinjauan (hasil GET, bukan isian admin; isian admin hanya konfirmasi yang wajib sama, pola T-065). Jurnal `BAYAR_GATEWAY` dengan D kliring = `c` (opsional 4) |
| `TERAPKAN_KE_PIUTANG` | Tampungan saat piutang masih TERBUKA (mis. akun beku kini AKTIF) | Jurnal `LEPAS_TAMPUNGAN`: ke piutang ≤ sisa, lebihnya ke saldo |
| `PEMULIHAN` | Tampungan atas piutang DIHAPUSBUKUKAN | `LEPAS_TAMPUNGAN` → `PEMULIHAN_HAPUS_BUKU` |
| `KEMBALIKAN_KE_SALDO` | Semua tampungan, akun AKTIF | `LEPAS_TAMPUNGAN` diposting dulu → `SALDO_PELANGGAN`, lalu `ledger_saldo` dengan **kunci asli** sumber (`kelebihan-tempo:{pembayaran_id}` / `refund:{baris}:…`). Pagar sama dengan refund berpasangan (§2.6 akhir): jurnal pasangan ada + `dikembalikan_rp ≤ dibayar_rp`, tanpa menjumlah ulang §2.6 |
| `TUTUP_TANPA_UANG` | `TEMPO_REFUND_DITAHAN` (selalu tanpa uang ditampung): refund atas piutang DIHAPUSBUKUKAN, atau sinyal data tidak konsisten setelah diperbaiki lewat task | Tidak ada jurnal. Tinjauan SELESAI dengan alasan. Bila owner menilai pembeli berhak atas uang (mis. sudah membayar sebagian sebelum hapus buku), jalurnya koreksi saldo empat mata yang sudah ada (`KOREKSI_ADMIN`), bukan ledger piutang |

T-065 `TERIMA_NOMINAL`/`KEMBALIKAN_KE_SALDO` lama **menolak** pembayaran `tujuan = 'PIUTANG_TEMPO'` (409 `BUKAN_TAGIHAN_BIASA`, Temuan K-6).

### 4.7 Jatuh tempo, pengingat, pembekuan (E-5)

Lihat J-22 di §7.1. Ringkas:
- Pengingat in-app pada hari `TEMPO_PENGINGAT_HARI` dan hari H, kunci outbox `tempo-ingat:{invoice_id}:{hari}`. WA setelah template utility Meta disetujui. WA ke owner tanpa nominal (N-11).
- Lewat jatuh tempo: `akun_tempo AKTIF → DIBEKUKAN_TEMPO`, tinjauan `TEMPO_LEWAT` (UNIQUE per invoice), notifikasi "Tagihan tempo lewat jatuh tempo. Pesanan usaha baru ditahan sampai lunas."
- Blokir: checkout B2B (tempo maupun bayar di muka) membaca `akun_tempo` FOR SHARE dan menolak 403 `TEMPO_DIBEKUKAN`. Rute pelunasan tetap terbuka.
- Tombol mati: `tempo.aktif = false` menghentikan penerbitan baru seketika. Pelunasan, pengingat, pembekuan, rekonsiliasi, panel **tetap jalan**.

### 4.8 Penagihan & hapus buku (proses admin, T-088b)

- **Penagihan manual oleh owner/admin di luar aplikasi** (F2-27). Aplikasi mencatat `catatan_penagihan` append-only (`invoice_id`, `admin_id`, `waktu`, `kanal` ∈ {TELEPON, KUNJUNGAN, WA_MANUAL, LAINNYA}, `hasil` ∈ {JANJI_BAYAR, TIDAK_TERHUBUNG, MENOLAK, LAINNYA}, `tanggal_janji?`, `catatan` 3–500 tanpa PII pihak ketiga). Tidak ada pesan penagihan otomatis.
- **Hapus buku:** `pengajuan_hapus_buku` (owner A, alasan, `versiSebelum` piutang) → `keputusan_hapus_buku` (owner B ≠ A, TOTP ulang). DISETUJUI → jurnal `HAPUS_BUKU` seluruh sisa (fungsi posting memeriksa keputusan, §2.2.1), piutang `DIHAPUSBUKUKAN`, invoice tetap `TEMPO`, `akun_tempo → DICABUT`. **Tidak menyentuh saldo.** Saldo positif tidak dipotong otomatis (§10.2.3).
- Syarat ajukan: piutang TERBUKA dan lewat jatuh tempo. Satu owner saja → TP-09.
- Setelah hapus buku, pembayaran yang masuk → §4.6.

---

## 5. Urutan kunci (tambahan untuk `pembayaran.md` §3 butir 5)

T-087 menambahkan paragraf **"Posisi tempo (T-087/T-088a)"**. Kunci tempo berada **setelah `akun` (FOR SHARE) dan `status_cod`, sebelum `akun_saldo`**.

```
… invoice → pembayaran → [antrean_tinjauan → pengajuan_*] → admin (FOR SHARE) → akun (FOR SHARE)
  → [status_cod] → advisory `tempo-plafon` (HANYA checkout tempo & persetujuan limit)
  → akun_tempo (FOR SHARE: checkout B2B bayar di muka; FOR UPDATE: semua penulis tempo)
  → piutang_tempo (FOR UPDATE, di dalam fungsi posting; jurnal/entri = daun, insert saja)
  → akun_saldo (terakhir)
```

| Transaksi | Urutan |
|---|---|
| Checkout tempo (E-3) | urutan pesanan individu yang ada (advisory `(akun, kunci)` → alamat → slot → zona → gudang → stok → modal) → insert invoice → [promo] → `akun` FOR SHARE → advisory `tempo-plafon` → `akun_tempo` FOR UPDATE → baca Σ sisa piutang TERBUKA (serial karena advisory) → posting `TERBIT` |
| Checkout B2B bayar di muka | … → `akun` FOR SHARE → `akun_tempo` FOR SHARE → `akun_saldo` |
| W6 tempo / job cek | invoice FOR UPDATE → pembayaran FOR UPDATE → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` → [tinjauan insert, daun] → [`akun_saldo` bila kelebihan ke saldo] |
| Bayar saldo tempo | invoice FOR UPDATE → insert permintaan (daun) → pembayaran MENUNGGU (urut id) → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` → `akun_saldo` |
| Refund atas tagihan tempo (K-29, F-21) | urutan jalur refund sampai invoice → … → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` → [tinjauan insert] → `akun_saldo`. **`kunciLedgerBatch` diperluas** (Temuan K-2) |
| J-22 pembekuan | invoice FOR UPDATE (urut id) → pembayaran MENUNGGU (baca) → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` FOR SHARE → tinjauan insert (daun) |
| Persetujuan limit | `pengajuan_limit_tempo` FOR UPDATE → admin (FOR SHARE, urut id) → `akun` FOR SHARE → advisory `tempo-plafon` → `akun_tempo` FOR UPDATE |
| Hapus buku disetujui | invoice FOR UPDATE → `pengajuan_hapus_buku` FOR UPDATE → admin (FOR SHARE) → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` |
| Putus tinjauan tempo (§4.6) | invoice → pembayaran → `antrean_tinjauan` → `pengajuan_tinjauan` → admin → `akun` → `akun_tempo` → `piutang_tempo` → `akun_saldo` |
| Cabut Mitra/Franchise | jalur cabut yang ada → `akun` FOR SHARE → `akun_tempo` FOR UPDATE |
| Hapus akun (`anonimkan_akun`) | advisory `anonimkan_akun` → lingkaran → `UPDATE akun` → trigger `akun_dihapus_tanpa_piutang` membaca `piutang_tempo` tanpa kunci baris → (T-088a) `akun_tempo` FOR UPDATE: status selain `DICABUT`/`UNDANGAN_BERAKHIR` → `DICABUT` (alasan `AKUN_DIHAPUS`, riwayat). Urutan `akun` → `akun_tempo` sama dengan jalur lain, jadi tanpa siklus |

Aturan tetap:
1. **Tidak ada transaksi tempo yang meng-UPDATE `akun`.**
2. `akun_tempo` tidak pernah dikunci oleh transaksi yang sudah memegang `akun_saldo`.
3. Advisory `tempo-plafon` hanya diambil dua jalur di atas, selalu setelah `akun` FOR SHARE dan sebelum `akun_tempo`. Penerbitan tempo menjadi serial; dapat diterima untuk volume E1 (batas skala E2).
4. **Celah hapus akun tertutup (opsional 2).** Cek piutang terbuka dijalankan di trigger `BEFORE UPDATE` pada baris `akun`, saat UPDATE sudah memegang kunci baris (NO KEY UPDATE). Checkout tempo mengambil `akun` FOR SHARE sebelum menyisipkan `piutang_tempo`. FOR SHARE dan NO KEY UPDATE saling menunggu: (a) bila checkout lebih dulu, UPDATE menunggu sampai checkout commit, lalu trigger melihat piutang baru dan menolak; (b) bila UPDATE lebih dulu, checkout menunggu, lalu membaca ulang `akun.status = 'DIHAPUS'` dan menolak `AKUN_TIDAK_AKTIF`. Cek di `anonimkan_akun()` sebelum UPDATE (tanpa kunci baris) tidak dipakai sebagai pagar.
5. 40P01/40001 di rute tempo → ulang dengan batas yang sama dengan penerbitan, lalu 503 `TEMPO_SIBUK`. Tes kunci TMP-I-40…43.

---

## 6. Interaksi dengan alur lain

### 6.1 Cut-off grup, kunci harga, selisih

- **E1: tempo hanya untuk jalur pesanan B2B perorangan.** Tagihan grup tidak pernah tempo (CHECK `invoice_tempo_hanya_individu`). Mitra di grup konsumen (C-4) membayar di muka.
- Harga tagihan tempo **terkunci saat terbit** (K-15, P-19). Tidak ada cut-off untuk pesanan B2B perorangan, jadi tidak ada `SELISIH_HARGA` atas tagihan tempo di E1.
- **Aturan bila kelak (E2) tempo diizinkan untuk grup:** kredit cut-off (`SELISIH_HARGA`, alokasi F-09, A8) atas tagihan tempo **mengurangi piutang lebih dulu** lewat `PENGURANGAN` dengan kunci `piutang-kurang:{kunci kredit asli}`; sisanya ke saldo dibatasi `dibayar_rp − dikembalikan_rp` (F2-26). Selisih tidak masuk saldo selama piutang terbuka. Pagar modal P-23 tetap berlaku.

### 6.2 Refund atas pesanan tempo

Sumber: stok habis per baris (K-29/K-49), slot dibatalkan (F-21), keluhan disetujui (F-24, bila spec keluhan ada), ongkir dibatalkan. Nominal `R` dari engine-harga §5 seperti biasa.

Langkah (layanan PIU, di bawah kunci §5):

```
1. kunci := 'piutang-kurang:' || kunciRefundAsli
   jurnal lama ada?  → bandingkan identitas (invoice, referensi, R); sama → SELESAI (duplikat, tanpa hitung ulang)
                                                                     beda → KUNCI_BENTROK
2. piutang DIHAPUSBUKUKAN? → tidak ada jurnal; tinjauan TEMPO_REFUND_DITAHAN (data: kunci, R) ditulis DI TRANSAKSI YANG SAMA
   (tidak ada uang yang berpindah, transaksi pemanggil tetap commit) → SELESAI
3. O = sisa_rp ; P = dibayar_rp ; D = dikembalikan_rp ; aktif = akun pembayar AKTIF (di bawah akun FOR SHARE)
   kePiutang  = min(R, O)
   kembali    = min(R − kePiutang, P − D)
   ditahan    = R − kePiutang − kembali          // > 0 hanya bila data tidak konsisten
4. ditahan > 0 → transaksi pemanggil ROLLBACK (galat PENGEMBALIAN_TIDAK_KONSISTEN); lalu pemanggil menulis tinjauan
   TEMPO_REFUND_DITAHAN di TRANSAKSI TERPISAH (idempoten: ON CONFLICT per data.kunci) + alert. Job pemanggil menandai
   sumber itu 'ditinjau' agar tidak diulang terus (pola GALAT_BERULANG pesanan-individu-siap)
5. posting PENGURANGAN: D PENGURANGAN_PENJUALAN R ; K PIUTANG kePiutang ;
   kembali > 0 dan aktif      → K SALDO_PELANGGAN kembali; SETELAH posting: kreditRefundTempo (jenis & kunci asli)
   kembali > 0 dan tidak aktif → K TAMPUNGAN_TINJAUAN kembali + tinjauan DANA_DITAHAN (data.kunci_jurnal)
```

- Pagar per baris/invoice §2.6 diperiksa fungsi posting (termasuk `R` jurnal ini).
- Sisa menjadi 0 → piutang & invoice `LUNAS` (konsisten dengan K-45). Akun `DIBEKUKAN_TEMPO` → `DITINJAU_PULIH`.
- **Temuan K-3:** `kredit()` menolak invoice selain `LUNAS`, sehingga jalur refund yang belum dialihkan akan rollback dan macet. T-087 mengubah galatnya menjadi `TAGIHAN_TEMPO_LEWAT_PIU` (mudah dikenali); T-088a mengalihkan setiap jalur refund (pembatalan baris K-29, slot batal F-21, `REFUND_ONGKIR`, keluhan) ke PIU untuk invoice `metode_bayar = 'TEMPO'`.

### 6.3 Slot dibatalkan

- Pilihan "pindah slot": tagihan tempo ikut pindah tanpa perubahan nominal dan **tanpa perubahan jatuh tempo** (TP-03). Panel menandai "slot dipindah".
- Pilihan "batal": refund seluruh baris lewat §6.2. Belum ada pembayaran → piutang turun ke 0 → LUNAS, tanpa saldo.
- Slot batal setelah lewat jatuh tempo: pembekuan tetap sampai sisa 0.

### 6.4 COD

- Tempo dan COD saling eksklusif (`metode_bayar` tunggal); B2B tidak COD (F2-18).
- Ledger piutang tidak dipakai untuk selisih tunai COD (AC-02). Fungsi posting menolak invoice non-TEMPO.
- Pesanan tempo tidak dihitung di KPI COD mingguan (Temuan K-7, verifikasi di `kpi-cod.ts`).

### 6.5 Promo, biaya admin, ongkir, PPN, laporan

- Sama persis dengan pesanan B2B bayar di muka. Reservasi promo dibuat saat terbit (trigger K-5 diperluas) dan menjadi `TERPAKAI` saat `TEMPO → LUNAS`.
- PPN: nota seperti pesanan B2B biasa (F2-24). Kapan PPN terutang = pertanyaan konsultan pajak (§10.3).
- **Laporan harian (opsional 7, Temuan K-12, untuk Analytics Reporter):** `laporan-harian.ts` menghitung tagihan berdasarkan `LUNAS`. Tagihan tempo menjadi `LUNAS` pada tanggal pelunasan, bukan tanggal pesanan. Tanpa penyesuaian, pesanan tempo hilang dari laporan hari pesanannya dan muncul di hari pelunasan. T-088a menambahkan kolom terpisah "pesanan tempo terbit" (status `TEMPO` per `diterbitkan_pada`) dan "pelunasan tempo" (Σ jurnal per `waktu_ekonomi`), dan memastikan tagihan tempo tidak dihitung dua kali. Analytics Reporter menyesuaikan definisi KPI (mis. repeat rate) bila memakai `LUNAS`.

---

## 7. Job & rekonsiliasi (T-088a)

### 7.1 J-22 — Jatuh tempo & pengingat (`job_run` kunci `tempo-jatuh:{tanggal WIB}`)

Jadwal: harian setelah tengah malam WIB, ditambah sapuan berkala (env). `tz: Asia/Jakarta`, `missed: once` (T-010). Idempoten per invoice.

1. Kandidat: `piutang_tempo` TERBUKA dengan `jatuh_tempo_pada ≤ now()` dan `akun_tempo.status = 'AKTIF'`.
2. Ada pembayaran `MENUNGGU` atas tagihan → jalankan `cek:{pembayaran_id}` (GET) dulu. PAID → §4.3, lalu evaluasi ulang.
3. Masih TERBUKA → transaksi J-22 (§5): `AKTIF → DIBEKUKAN_TEMPO` (update bersyarat), riwayat, tinjauan `TEMPO_LEWAT` (`ON CONFLICT DO NOTHING`), notifikasi.
4. Pengingat: piutang TERBUKA dengan `tanggal(jatuh_tempo) − hari ∈ TEMPO_PENGINGAT_HARI` → outbox `tempo-ingat:{invoice_id}:{hari}`.
5. `DITINJAU_PULIH` lebih dari ambang teknis (env) → ingatkan owner (hitungan saja).

### 7.2 J-23 — Rekonsiliasi piutang harian (`job_run` kunci `rekon-piutang:{tanggal WIB}`)

Hanya membaca dan melapor; **tanpa koreksi otomatis** (pola `cariSelisihSaldo`). Hasil di `rekonsiliasi_harian` (jenis baru `PIUTANG`).

| # | Pemeriksaan | Ekspektasi |
|---|---|---|
| R1 | Setiap jurnal: Σ D = Σ K, ≥ 2 entri | 0 pelanggaran |
| R2 | `piutang_tempo.sisa_rp`, `dibayar_rp`, `dikembalikan_rp` = Σ entri sumbernya | 0 selisih |
| R3 | Status konsisten: `LUNAS ⇔ sisa 0 ∧ tanpa HAPUS_BUKU`; `TERBUKA ⇔ sisa > 0`; invoice TEMPO `LUNAS ⇔ piutang LUNAS` | 0 pelanggaran |
| R4 | Setiap invoice `metode_bayar = 'TEMPO'` punya tepat satu `TERBIT` = `total_rp`, dan sebaliknya | 0 |
| R5 | Silang ledger: setiap entri `SALDO_PELANGGAN` ↔ satu `ledger_saldo` (kunci, tanda, nominal); setiap `ledger_saldo` `PAKAI_TEMPO`/`KELEBIHAN_TEMPO`/`REFUND` atas invoice TEMPO ↔ satu entri | 0 yatim |
| R6 | Setiap pembayaran `DITERIMA_TEMPO` punya tepat satu jurnal `BAYAR_GATEWAY` **atau** `TAMPUNG`, dengan D `KLIRING_GATEWAY` = **`jumlah_diterima_rp`** (nominal capture, bukan `jumlah_rp`), dan sebaliknya. Pembagian kreditnya (piutang + saldo/tampungan) = D kliring | 0 |
| R7 | Σ D `KLIRING_GATEWAY` per hari WIB (`waktu_ekonomi`) = Σ capture pembayaran tempo SUCCEEDED menurut Xendit pada hari itu (J-12 diperluas, Temuan K-8). Pencocokan ke payout/settlement mengikuti mekanisme payout yang ada (bila belum ada, dicatat sebagai celah lintas task) | drift Rp0 |
| R8 | Σ `sisa_rp` TERBUKA ≤ `tempo.plafon_total_rp` | peringatan |
| R9 | Piutang lewat jatuh tempo tetapi `akun_tempo` masih `AKTIF` | 0 |
| R10 | Per `data.kunci_jurnal` penampung: sisa tampungan (Σ K − Σ D `TAMPUNGAN_TINJAUAN`, sumber `BAYAR_GATEWAY`, `TAMPUNG`, `PENGURANGAN`) > 0 ⇔ ada tinjauan TERBUKA; = 0 ⇔ tinjauan SELESAI; sisa < 0 tidak boleh | 0 |
| R11 | Per baris & per invoice: `pengembalian_per_baris` ≤ nilai baris; `pengembalian_per_invoice` ≤ `total_rp` | 0 |

Alert: R1–R7, R9–R11 → tinjauan `REKON_PIUTANG` (satu per tanggal, hitungan + ≤ 20 id contoh, tanpa PII) + alert kanal operasional. R8 → peringatan panel. WA ke owner hanya hitungan (N-11). Contoh baris panel: "Piutang 29 Des: terbuka 4 tagihan; Σ sisa = Σ buku besar, drift Rp0; kliring vs Xendit drift Rp0".

---

## 8. API

Semua rute tempo (kecuali pelunasan atas tagihan yang sudah ada) → 404 `FITUR_NONAKTIF` saat `tempo.aktif = false`. Rute pembeli: sesi OTP, `akun_id` dari sesi, CSRF, IDOR → 404, `bekuBolehBaca` untuk GET. Rute admin: §1.

### 8.1 Pembeli

| Metode & rute | Task | Isi | Hasil / galat |
|---|---|---|---|
| `GET /api/tempo/saya` | 088a | — | `{ status, limitRp?, limitTersediaRp?, tagihanTerbuka?: {invoiceId, sisaRp, jatuhTempoPada, lewat}, undangan? }` |
| `POST /api/tempo/undangan/terima` | 088c | multipart: NIK, foto KTP, NIB, `versiPerjanjianId` | 200 `MENUNGGU_LIMIT` · 409 `UNDANGAN_TIDAK_BERLAKU`/`PERJANJIAN_BERUBAH` · 422 · 404 |
| `POST /api/tempo/undangan/tolak` | 088b | — | 200 |
| Checkout B2B (rute T-083) | 088a | `caraBayar: "TEMPO"`, `jumlahDisetujuiRp` | 201 invoice TEMPO · §4.1 |
| `GET /api/tempo/tagihan/:invoiceId` | 088a | — | `{ pokokRp, sisaRp, dibayarRp, jatuhTempoPada, status, riwayat: [{waktu, jenisTampil, jumlahRp}], pembayaranHidup? }` |
| `POST /api/tempo/tagihan/:invoiceId/bayar` | 088a | `Idempotency-Key`; `{ metode, kanal? }` (tanpa `jumlahRp`) | 200 instruksi · 409 `PIUTANG_TIDAK_TERBUKA`/`PEMBAYARAN_DITINJAU`/`KUNCI_BENTROK` · 422 `NOMINAL_DI_BAWAH_MINIMUM` |
| `POST /api/tempo/tagihan/:invoiceId/bayar-saldo` | 088a | `Idempotency-Key`; `{ jumlahDisetujuiRp }` | 200 · 409 `TOTAL_BERUBAH`/`SALDO_KURANG`/`KUNCI_BENTROK` · 403 `AKUN_DIBEKUKAN` |

Pelunasan dan GET tagihan **tetap tersedia** saat `tempo.aktif = false` (E-5).

### 8.2 Admin (T-088b kecuali disebut)

| Metode & rute | Izin | Catatan |
|---|---|---|
| `GET /api/admin/tempo/ringkasan` | `laporan.keuangan` + TOTP ulang | Aging, Σ sisa vs plafon, limit disetujui vs plafon, status gerbang |
| `GET /api/admin/tempo/kandidat` | `tempo.undang` | §3.3 |
| `POST /api/admin/tempo/undangan` · `…/undangan/:akunId/batal` | `tempo.undang` | — |
| `POST /api/admin/tempo/akun/:akunId/limit` | `tempo.limit_ajukan` | `{ limitRp, alasan, versiSebelum }` |
| `POST /api/admin/tempo/limit/:pengajuanId/putuskan` | `tempo.limit_setujui` | pemutus ≠ pengaju → 409 `EMPAT_MATA` |
| `POST /api/admin/tempo/akun/:akunId/cabut` · `…/pulihkan` | `tempo.cabut` / `tempo.pulihkan` | alasan wajib |
| `GET /api/admin/tempo/piutang?status&aging&cursor` · `/:invoiceId` | `laporan.keuangan` + TOTP ulang | Daftar & detail jurnal |
| `POST /api/admin/tempo/piutang/:invoiceId/penagihan` | `tempo.penagihan` | §4.8 |
| `POST /api/admin/tempo/piutang/:invoiceId/hapus-buku` · `/hapus-buku/:id/putuskan` | `tempo.hapus_buku_ajukan` / `_setujui` | empat mata owner |
| `POST /api/admin/tinjauan/:id/tempo` · `/tempo/putuskan` | ajukan: owner/admin · putus: `tempo.tinjauan_putus` | §4.6 |
| `POST /api/admin/tempo/kyc/:akunId/lihat` (T-088c) | `tempo.kyc_lihat` + TOTP ulang | URL bertanda tangan pendek; log_admin + alasan |
| `GET /api/admin/tempo/ekspor?dari&sampai` | `laporan.keuangan` + TOTP ulang | CSV jurnal (tanpa PII KYC) |
| `POST /api/admin/konfigurasi/tempo-aktif` | `tempo.aktifkan` + TOTP ulang | §10.5. Mematikan: owner atau admin, tanpa atestasi |

---

## 9. UI (rinci visual oleh UX Architect / UI Designer)

### 9.1 Pembeli (T-088a, kecuali undangan T-088b/c)

| Keadaan | Tampilan |
|---|---|
| Flag mati / bukan Mitra | Tidak ada apa pun tentang tempo |
| `DIUNDANG` | Kartu "Kamu diundang memakai Bayar Tempo" → formulir KYC + perjanjian (sebelum T-088c: "Segera tersedia") |
| `MENUNGGU_LIMIT` | "Pengajuan sedang ditinjau" |
| `AKTIF`, tanpa tagihan | Di checkout B2B: "Bayar tempo · jatuh tempo {tanggal}" dengan limit tersedia; bila tidak memenuhi syarat, nonaktif dengan alasan singkat |
| `AKTIF`, tagihan terbuka | Opsi tempo nonaktif ("Lunasi tagihan tempo sebelumnya dulu"). Halaman "Tagihan tempo": sisa, jatuh tempo, hitung hari, "Bayar sekarang" (QRIS/VA/saldo, selalu sebesar sisa) |
| Mendekati jatuh tempo | Banner kuning |
| `DIBEKUKAN_TEMPO` | Banner merah "Tagihan tempo lewat jatuh tempo. Pesanan usaha ditahan sampai lunas." Checkout B2B nonaktif |
| `DITINJAU_PULIH` | "Tagihan lunas. Tempo akan dibuka kembali setelah ditinjau." |
| Instruksi lama, nominal berubah | "Nominal tagihan berubah. Buat instruksi baru." |
| Kelebihan bayar | Riwayat Poin NEKAT: "Kelebihan bayar tempo · +Rp{n}" |

Harga di kartu produk dan detail **tidak berubah** karena tempo (aturan harga CLAUDE.md).

### 9.2 Panel admin (T-088b)

| Tab | Isi & keadaan |
|---|---|
| Gerbang | Daftar syarat §10.5 + status angka F2-29 + status rekon terakhir. "Nyalakan tempo" **nonaktif** sampai semua syarat terpenuhi. "Matikan tempo" selalu aktif |
| Kandidat | Daftar layak + alasan tidak layak; kosong + banner bila syarat belum diisi |
| Akun tempo | Filter status, limit, limit efektif, riwayat |
| Pengajuan limit | Menunggu / diputus; tombol setujui disembunyikan untuk pengaju sendiri |
| Piutang | Aging 1–7 / 8–30 / > 30, Σ sisa vs plafon, detail jurnal, catatan penagihan, hapus buku (owner) |
| Tinjauan | `TEMPO_LEWAT`, `DANA_DITAHAN` (tempo), `TEMPO_PEMBAYARAN_DITAHAN`, `TEMPO_REFUND_DITAHAN`, `REKON_PIUTANG` |

Keadaan kosong wajib: "Angka tempo belum diisi pemilik, tempo tidak tersedia".

---

## 10. Daftar periksa hukum & arus kas sebelum E1 dinyalakan

Bagian ini berisi **pertanyaan**, bukan nasihat hukum, pajak, atau keuangan. Jawaban datang dari konsultan hukum, konsultan pajak, dan Finance Tracker, lalu diputuskan pemilik. Setiap butir diatestasi di tab Gerbang (§10.5) dengan rujukan dokumen jawaban.

### 10.1 Status hukum kredit & OJK

1. Apakah penjualan barang oleh NEKAT sendiri kepada pelaku usaha, dengan pembayaran tertunda, tanpa bunga, biaya, atau denda, tergolong **kredit dagang (trade credit)** biasa, atau termasuk kegiatan pembiayaan/"paylater" yang memerlukan izin atau pendaftaran di **OJK**?
2. Apakah jawabannya berubah bila pembeli adalah **perorangan pemilik warung tanpa badan usaha**, atau bila ada batas nilai, jangka waktu, atau frekuensi tertentu?
3. Apakah ada kewajiban pelaporan (mis. SLIK) atau larangan bagi pihak non-lembaga jasa keuangan yang memberi tempo berulang kepada banyak pembeli?
4. Apakah warung sebagai pembeli dilindungi **UU Perlindungan Konsumen**, dan apa konsekuensinya terhadap isi perjanjian dan cara penagihan?
5. Apa batas cara penagihan yang boleh dilakukan owner/admin (waktu, kanal, menghubungi pihak lain, kunjungan), dan apa yang wajib dicatat?
6. Bila kelak ada biaya keterlambatan atau bunga (E2), apa yang berubah secara hukum?

### 10.2 Perjanjian tempo (teks dari konsultan)

1. Siapa para pihak: akun pengguna, badan usaha, atau pemilik usaha secara pribadi? Perlukah jaminan pribadi?
2. Bagaimana limit, cara hitung jatuh tempo (§3.5), dan perubahan limit dinyatakan? Apakah perubahan angka oleh NEKAT butuh persetujuan ulang pembeli?
3. Apakah perjanjian memberi NEKAT hak **jumpa utang (set-off)**: refund atas tagihan tempo mengurangi piutang lebih dulu (F2-26), dan apakah saldo Poin NEKAT boleh dipotong untuk piutang lewat jatuh tempo tanpa tindakan pembeli? (Desain E1 **tidak** memotong saldo otomatis.)
4. Apa konsekuensi lewat jatuh tempo yang boleh dicantumkan: penahanan pesanan B2B (F2-27), pencabutan tempo, penagihan?
5. Bagaimana pembeli menyetujui versi baru perjanjian (T-017)? Cukupkah persetujuan elektronik di aplikasi, atau perlu tanda tangan elektronik tersertifikasi / e-meterai?
6. Hukum yang berlaku, penyelesaian sengketa, dan domisili?
7. Apa yang terjadi bila pembeli meminta hapus akun saat masih ada piutang (TP-12)?

### 10.3 KYC, data pribadi, pajak

1. Apa dasar pemrosesan yang sah menurut **UU PDP** untuk NIK, foto KTP, dan NIB, dan apakah data ini memang perlu (minimasi)?
2. Berapa lama data KYC boleh/wajib disimpan setelah tempo dicabut atau lunas, dan bagaimana menghapusnya (F2-35)?
3. Siapa yang boleh melihat data KYC, dan apakah tombol tercatat (AG-06) + TOTP cukup?
4. Cukupkah verifikasi NIB lewat OSS secara manual? Apakah verifikasi NIK ke Dukcapil diperlukan atau diperbolehkan?
5. Perlukah Penilaian Dampak Pelindungan Data Pribadi (DPIA) sebelum fitur dibuka?
6. (Konsultan pajak) Kapan **PPN** terutang atas penjualan tempo: saat penyerahan barang/terbit nota, atau saat pembayaran? Bila saat penyerahan, NEKAT membayar PPN sebelum menerima uang (masukan §10.4).
7. (Konsultan pajak) Syarat agar piutang yang dihapus buku bisa diakui sebagai biaya secara pajak, dan dokumen apa yang harus disimpan aplikasi?

### 10.4 Proyeksi arus kas (pemilik: Finance Tracker, disetujui owner)

1. Pada plafon penuh, berapa kas yang tertahan di piutang, dan apakah kas operasional + modal kerja masih cukup membayar pemasok (termasuk sistem Gudang) sesuai termin mereka?
2. Berapa jeda antara pengeluaran (modal barang, ongkir armada, PPN §10.3.6, fee Xendit) dan penerimaan pelunasan + settlement Xendit?
3. Skenario tekanan: berapa kerugian bila sebagian atau **seluruh** plafon gagal bayar? Pada titik berapa plafon diturunkan atau tempo dimatikan?
4. Apa dampaknya terhadap margin per pesanan, bila ada biaya modal karena tempo tidak dikenakan biaya (F2-25)?
5. Seberapa sering proyeksi ditinjau setelah E1 berjalan, dan metrik apa yang memicu peninjauan (aging > 30 hari, rasio hapus buku)?
6. Siapa yang berwenang mengubah plafon, dan perlukah empat mata? (TP-10)

### 10.5 Gerbang aktivasi

**Lapis DB & CI (T-087):**
- `tempo.aktif` wajib jsonb boolean (trigger §2.4).
- Pagar CI `cek-flag-tempo` (skrip di `scripts/`, dijalankan job CI yang ada): gagal bila ada file di `packages/db/migrasi/**`, berkas seed, `config/**`, atau kode non-tes yang menulis `tempo.aktif` bernilai `true` (pencarian pola `tempo.aktif` dekat `true`, dengan daftar pengecualian hanya `*.test-util.ts` / `*.test.ts`). Tes untuk skrip ini sendiri memakai fixture.

**Lapis aplikasi (T-088b):** tabel `atestasi_gerbang_tempo` (append-only: `id`, `owner_id`, `butir` (kode), `rujukan`, `dibuat_pada`). Trigger `konfigurasi_tempo_aktif_ketat` diperluas: nilai `true` hanya diterima dari fungsi aktivasi milik pemilik tabel (`jalur_pemilik`) dan bila ada atestasi terbaru untuk **setiap** butir di bawah, dibuat setelah perubahan angka F2-29 terakhir. Util tes membuat atestasi fixture.

`POST /api/admin/konfigurasi/tempo-aktif { aktif: true }` hanya diterima bila owner, TOTP ulang, alasan, dan semua butir berikut diatestasi dengan rujukan:
1. `keputusan.md` §2 memuat pengecualian tempo (F2-36).
2. Pendapat hukum §10.1–§10.3 ada.
3. Angka F2-29 terisi dan sah (dicek otomatis, bukan atestasi).
4. Proyeksi arus kas §10.4 disetujui owner.
5. Reality Checker LULUS E1 di lingkungan uji.
6. **Area C sudah berjalan di production dengan riwayat pesanan lunas** (fase-2 E.1, kolom "Kapan aktif").
7. **F2-30 terpenuhi:** rilis production Fase 2 sudah melewati pilot T-046, Reality Checker, dan persetujuan pemilik squad.
8. Versi perjanjian tempo berlaku ada di DB, T-088c ter-merge (dicek otomatis).
9. Rekonsiliasi J-23 terakhir bersih (dicek otomatis).

Aplikasi tidak bisa memverifikasi isi `keputusan.md` atau pendapat hukum. Atestasi adalah catatan tanggung jawab manusia, bukan bukti. Agen tidak pernah memanggil rute ini.

---

## 11. E2 — di luar cakupan

Tidak dibangun dan tidak disiapkan secara khusus (fase-2 §5): penilaian kredit otomatis, kenaikan limit otomatis, cicilan, denda/bunga/biaya tempo, biro kredit, lebih dari satu tagihan terbuka per akun, tempo untuk pesanan grup, hapus buku sebagian, jurnal pembalik generik, potong saldo otomatis untuk piutang, COD B2B. Desain E0 tidak menutup opsi ini: matriks jurnal bisa ditambah jenis baru, dan UK satu-terbuka bisa diganti batas hitungan.

---

## 12. Skenario uji

ID: `TMP-U-xx` (unit domain), `TMP-I-xx` (integrasi PG16 + HTTP), `TMP-E-xx` (E2E Playwright). Kolom "Task" = task yang wajib membuatnya hijau.

### 12.1 Unit (domain)

| ID | Task | Skenario | Ekspektasi |
|---|---|---|---|
| TMP-U-01 | 087 | Matriks pasangan: semua jenis §2.2 valid; pasangan lain | `PASANGAN_TIDAK_SAH` |
| TMP-U-02 | 087 | `rencanaPembayaran(sisa, c, aktif)`: c < sisa, = sisa, > sisa, sisa 0; aktif/tidak | Kelebihan ke saldo (aktif) atau tampungan (tidak); tidak ada negatif |
| TMP-U-03 | 087 | `rencanaPengurangan` properti acak 10.000 kasus | `kePiutang + kembali + ditahan = R`; `kembali ≤ P − D`; semua ≥ 0 |
| TMP-U-04 | 087 | `hitungJatuhTempo`: 23:59, 00:00 WIB, lintas bulan/tahun | Awal hari WIB ke-N+1, eksklusif |
| TMP-U-05 | 087 | Penurun kunci deterministik & kanonik; tidak ada nomor urut | Sumber sama → kunci sama |
| TMP-U-06 | 087 | `keputusanSiapIndividu` untuk semua kombinasi metode × status | Sesuai tabel `SIAP_DIPROSES` |
| TMP-U-07 | 088a | Pembacaan konfigurasi angka: kosong, "0", negatif, bukan angka, > bigint | Tidak tersedia + `KONFIG_TIDAK_SAH` bila rusak |
| TMP-U-08 | 088b | Kelayakan §3.3 per syarat | Tepat satu alasan per syarat gagal |
| TMP-U-09 | 088b | Aging: 0, 1, 7, 8, 30, 31 hari | Kelompok tepat |

### 12.2 Integrasi E0 (T-087)

| ID | Skenario | Ekspektasi |
|---|---|---|
| TMP-I-01 | Migrasi E0 di atas DB berisi fixture lama | Sukses; tes lama hijau tanpa diubah; `pembayaran.tujuan = 'TAGIHAN'` untuk baris lama |
| TMP-I-02 | INSERT/UPDATE/DELETE/TRUNCATE langsung ke `jurnal_piutang`/`entri_piutang`/`piutang_tempo` sebagai peran aplikasi | Ditolak (hak & trigger) |
| TMP-I-03 | **Peran aplikasi `set_config('nekat.posting_piutang','on',true)` lalu INSERT/UPDATE ketiga tabel** (dengan hak yang sengaja diberikan di tes agar yang diuji trigger) | Ditolak: `jalur_pemilik` false (B3) |
| TMP-I-04 | Jurnal tidak seimbang; jurnal tanpa entri (lewat peran pemilik, memotong fungsi) | Trigger tertunda menolak saat commit (termasuk `jurnal_piutang_berentri`) |
| TMP-I-05 | `TERBIT` dengan `tempo.aktif = false`; dengan `"true"` string | Ditolak; nilai string ditolak trigger konfigurasi |
| TMP-I-06 | **Sumber palsu (B4):** `TERBIT` untuk invoice XENDIT / nominal ≠ total; `BAYAR_GATEWAY` dengan pembayaran `tujuan = 'TAGIHAN'`, status `MENUNGGU`, invoice lain, atau D kliring ≠ `jumlah_diterima_rp`; `TAMPUNG` saat piutang TERBUKA; `PENGURANGAN` dengan baris dari invoice lain atau kunci bukan bentuk refund sah; K `SALDO_PELANGGAN` untuk akun beku / K `TAMPUNGAN` untuk akun AKTIF | Semua `SUMBER_TIDAK_SESUAI` |
| TMP-I-07 | `BAYAR_SALDO`, `HAPUS_BUKU`, `LEPAS_TAMPUNGAN` di E0 | `JENIS_BELUM_AKTIF` |
| TMP-I-08 | Kunci sama, isi sama ×2 paralel | Satu jurnal, kedua sukses |
| TMP-I-09 | Kunci sama, identitas beda (R beda) | `KUNCI_BENTROK`, rollback |
| TMP-I-10 | **Retry `PENGURANGAN` setelah sisa berubah (B2):** posting PENGURANGAN (sebagian ke piutang), lalu BAYAR_GATEWAY mengubah sisa, lalu PENGURANGAN yang sama diulang | Duplikat sukses, jurnal lama dikembalikan, tanpa `KUNCI_BENTROK`, tanpa entri baru |
| TMP-I-11 | Pengurangan yang membuat `sisa_rp < 0` atau `dikembalikan > dibayar` | CHECK gagal, rollback |
| TMP-I-12 | Dua invoice TEMPO TERBUKA akun sama (paralel) | Tepat satu sukses (UK) |
| TMP-I-13 | Entri `SALDO_PELANGGAN` tanpa pasangan `ledger_saldo`; entri `TAMPUNGAN` tanpa tinjauan | Trigger tertunda menolak |
| TMP-I-14 | **Akun beku (B6):** BAYAR_GATEWAY dengan kelebihan dan PENGURANGAN dengan bagian kembali, akun DIBEKUKAN | Jurnal sah dengan K `TAMPUNGAN_TINJAUAN` + tinjauan `DANA_DITAHAN`; tidak ada `ledger_saldo`; commit lolos semua trigger tertunda |
| TMP-I-15 | `pembayaran` `PIUTANG_TEMPO` → `LUNAS`/`LUNAS_TERLAMBAT`; `TAGIHAN` → `DITERIMA_TEMPO`; `KEDALUWARSA`/`GAGAL` → `DITERIMA_TEMPO` (tempo) | Ditolak; ditolak; diterima (K-11) |
| TMP-I-16 | **Refund ganda lintas alasan (B1):** baris tempo dikembalikan penuh lewat PENGURANGAN `STOK_HABIS`, lalu PENGURANGAN `ALOKASI`/keluhan, lalu `kredit()` REFUND langsung untuk baris yang sama | Kedua dan ketiga `MELEBIHI_DIBAYAR` (atau `TAGIHAN_TEMPO_LEWAT_PIU`) |
| TMP-I-17 | **Regresi pagar XENDIT & grup (round 2):** (a) refund ganda baris XENDIT individu; (b) grup: refund baris penuh + `SELISIH_HARGA` peserta melebihi nilai barang; (c) `SLOT_BATAL` + A8 + `REFUND_ONGKIR` peserta melebihi dana peserta; (d) Σ REFUND + REFUND_ONGKIR + SELISIH_HARGA per invoice > `total_rp`. Semua tes T-023/T-067/T-068/T-070 yang ada tetap hijau | (a)–(d) tetap `MELEBIHI_DIBAYAR`; suku `SELISIH_HARGA`/`REFUND_ONGKIR` tetap dihitung |
| TMP-I-18 | Webhook alur lama menerima PAID atas pembayaran `PIUTANG_TEMPO` (dispatch belum ada) | Rollback, 5xx, tanpa kredit saldo, alert |
| TMP-I-19 | `invoice.status TEMPO → LUNAS` saat piutang TERBUKA / LUNAS; `TEMPO → DIBATALKAN` | Ditolak / diterima / ditolak (K-10) |
| TMP-I-20 | Promo: reservasi pada invoice TEMPO; `TEMPO → LUNAS` | INSERT diterima (K-5); `TERPAKAI` setelah LUNAS |
| TMP-I-21 | **Paritas predikat:** setiap kombinasi metode × status: `invoice_siap_diproses` SQL = domain; `cek_paket_individu`, klaim outbox picking, `hentikanPickingBatal`, `INVOICE_INDIVIDU_SIAP` memberi hasil yang sama | Sama; XENDIT/COD tidak berubah |
| TMP-I-22 | Invoice TEMPO tidak tersentuh job TTL J-01 | Benar |
| TMP-I-23 | Trigger `invoice_tempo_b2b`: pembayar `jenis_pelanggan` konsumen | Ditolak |
| TMP-I-24 | `cariSelisihPiutang` di DB bersih vs proyeksi dimanipulasi (peran pemilik) | Bersih = []; terdeteksi R2 |
| TMP-I-25 | Pagar CI `cek-flag-tempo` dengan fixture migrasi yang menyalakan flag | Skrip keluar ≠ 0 |
| TMP-I-27 | **Refund 100% baris tempo sebagian ke saldo (round 2):** baris bernilai N, pembeli sudah membayar sebagian tagihan (P ≥ N − O); PENGURANGAN `STOK_HABIS` = N dengan kePiutang = O′ dan kembali = N − O′ | Diterima: jurnal diposting dulu, lalu `kreditRefundTempo` lolos tanpa menghitung ulang §2.6; `pengembalian_per_baris` = N; refund kedua apa pun atas baris itu `MELEBIHI_DIBAYAR`; memanggil `kreditRefundTempo` sebelum posting → `PASANGAN_TIDAK_ADA` |
| TMP-I-28 | Dua jurnal `BAYAR_GATEWAY`/`TAMPUNG` untuk pembayaran yang sama dengan kunci berbeda | Ditolak UK parsial `jurnal_piutang_satu_per_pembayaran_uk` |
| TMP-I-26 | **Race hapus akun:** `anonimkan_akun` ∥ checkout tempo (posting TERBIT di util tes) pada akun sama, 100 putaran | Tidak pernah ada akun DIHAPUS dengan piutang TERBUKA |

### 12.3 Integrasi E1 (T-088a jalur uang, T-088b admin, T-088c KYC)

| ID | Task | Skenario | Ekspektasi |
|---|---|---|---|
| TMP-I-30 | 088a | Semua rute tempo saat flag mati | 404, kecuali pelunasan tagihan yang ada |
| TMP-I-31 | 088a | Checkout tempo sukses | Invoice TEMPO, TERBIT = total, piutang TERBUKA, picking tersapu, harga = jalur bayar di muka |
| TMP-I-32 | 088a | Checkout kedua saat ada tagihan terbuka; dua paralel | 409; tepat satu sukses |
| TMP-I-33 | 088a | Melebihi limit; melebihi plafon; dua akun paralel di batas plafon | 409; tepat yang muat sukses |
| TMP-I-34 | 088a | `pakai_saldo = true` dengan tempo; angka F2-29 kosong | 422; 409 `TEMPO_ANGKA_BELUM_DIATUR` |
| TMP-I-35 | 088a | Pelunasan VA penuh lewat webhook; PAID ×5 paralel + replay | `DITERIMA_TEMPO`, satu jurnal, LUNAS |
| TMP-I-36 | 088a | **`jumlahRp` dikirim ke `/bayar`** (lebih kecil dari sisa) | Diabaikan; nominal pembayaran = sisa |
| TMP-I-37 | 088a | EXPIRED sebelum PAID; PAID setelah instruksi kedaluwarsa; PAID setelah jatuh tempo | Semua diterapkan ke piutang |
| TMP-I-38 | 088a | Refund baris setelah VA dibuat, lalu VA dibayar penuh | Piutang 0, kelebihan `KELEBIHAN_TEMPO`, R5/R6 bersih |
| TMP-I-39 | 088a | QR terbayar setelah lunas lewat saldo | Seluruh nominal ke saldo |
| TMP-I-40 | 088a | Kunci: checkout ∥ webhook ∥ J-22 ∥ refund K-29 akun sama (100 putaran) | Tanpa 40P01; R1–R11 bersih |
| TMP-I-41 | 088a | Kunci: persetujuan limit (fixture) ∥ checkout akun lain | Tanpa deadlock |
| TMP-I-42 | 088a | Kunci: pembekuan F-10 (UPDATE akun) ∥ transaksi tempo | Tanpa siklus |
| TMP-I-43 | 088a | `kunciLedgerBatch` campuran XENDIT & TEMPO | Urutan §5 dipatuhi |
| TMP-I-44 | 088a | Bayar saldo: sukses, `TOTAL_BERUBAH`, `SALDO_KURANG`, akun beku, replay, kunci sama isi beda | Sesuai §4.4 |
| TMP-I-45 | 088a | Webhook PAID dengan kelebihan pada akun DIBEKUKAN / DIHAPUS-tidak-mungkin | Piutang diterapkan, kelebihan tampungan + `DANA_DITAHAN` |
| TMP-I-46 | 088a | Refund K-29 pada piutang TERBUKA tanpa pembayaran; job refund diulang 3× | PENGURANGAN saja; job tidak rollback/macet (K-3) |
| TMP-I-47 | 088a | Refund pada piutang LUNAS (dibayar saldo + VA) | Ke saldo ≤ dibayar − dikembalikan |
| TMP-I-48 | 088a | Refund pada piutang DIHAPUSBUKUKAN (fixture) | Tanpa jurnal; `TEMPO_REFUND_DITAHAN` |
| TMP-I-49 | 088a | J-22: lewat jatuh tempo; MENUNGGU ternyata PAID; dijalankan ×2 | Beku hanya bila masih terbuka; satu tinjauan |
| TMP-I-50 | 088a | `DIBEKUKAN_TEMPO`: checkout B2B bayar di muka; grup konsumen | 403; grup sesuai TP-07 |
| TMP-I-51 | 088a | Tombol mati dengan tagihan terbuka | Penerbitan ditolak; pelunasan/J-22/J-23 jalan |
| TMP-I-52 | 088a | IDOR tagihan tempo akun lain | 404 |
| TMP-I-53 | 088a | J-12 mencakup `DITERIMA_TEMPO` (Xendit palsu: SUCCEEDED tanpa webhook) | Diterapkan lewat cek, satu jurnal |
| TMP-I-54 | 088a | J-23 pada data setelah TMP-I-31…53 | Semua R bersih, drift Rp0 |
| TMP-I-55 | 088a | Laporan harian dengan tagihan tempo terbit hari D, lunas hari D+5 | Terbit tercatat di D, pelunasan di D+5, tidak ganda (K-12) |
| TMP-I-56 | 088a | KPI COD dengan pesanan tempo | Tidak dihitung (K-7) |
| TMP-I-57 | 088a | T-065 `TERIMA_NOMINAL` atas pembayaran tempo | 409 `BUKAN_TAGIHAN_BIASA` |
| TMP-I-58 | 088a | **K-14:** pesanan usaha (`jalur <> 'KONSUMEN'`) dengan `metode_bayar` XENDIT, TEMPO, COD lewat trigger `pesanan_usaha_sah` T-081 | XENDIT & TEMPO diterima saat commit; COD ditolak |
| TMP-I-58b | 088a | Invoice TEMPO dengan `pesanan_individu.jalur = 'KONSUMEN'`, dan invoice TEMPO tanpa baris `pesanan_individu` | Keduanya ditolak (trigger tertunda T-081 / sumber `TERBIT` fungsi posting) |
| TMP-I-59 | 088a | Hapus akun tanpa piutang saat `akun_tempo` AKTIF / DITINJAU_PULIH | Akun DIHAPUS; `akun_tempo` → `DICABUT` (alasan `AKUN_DIHAPUS`) di transaksi yang sama |
| TMP-I-60 | 088b | Undang tidak layak / sudah diundang | 409 |
| TMP-I-61 | 088b | Limit: admin sama ajukan & setujui; > maks; batas turun sebelum persetujuan | 409 `EMPAT_MATA` (+ trigger DB); 422; ditolak |
| TMP-I-62 | 088b | Lunas setelah beku → `DITINJAU_PULIH`; pulihkan owner | Status sesuai |
| TMP-I-63 | 088b | Hapus buku: sebelum jatuh tempo; owner sama; sukses (jurnal memeriksa keputusan) | 409; 409; HAPUS_BUKU, DICABUT, saldo tetap |
| TMP-I-64 | 088b | Posting `HAPUS_BUKU`/`LEPAS_TAMPUNGAN` dengan keputusan palsu (tidak ada / DITOLAK / admin berbeda) | `SUMBER_TIDAK_SESUAI` |
| TMP-I-65 | 088b | Pembayaran setelah hapus buku → `PEMULIHAN` / `KEMBALIKAN_KE_SALDO` empat mata | Sesuai §4.6; R10 bersih |
| TMP-I-66 | 088b | NOMINAL_TIDAK_COCOK → `TERAPKAN_KE_PIUTANG` | D kliring = `c` dari tinjauan; `jumlah_diterima_rp = c`; R6 memakai `c` |
| TMP-I-67 | 088b | Cabut Mitra saat tempo AKTIF dengan piutang | `DICABUT`, piutang tetap ditagih |
| TMP-I-68 | 088b | Aktivasi flag: atestasi kurang satu butir / angka diubah setelah atestasi / rekon kotor / bukan owner / UPDATE langsung `konfigurasi` ke true | Semua ditolak; mematikan selalu bisa |
| TMP-I-69 | 088b | Panel: nominal hanya setelah TOTP ulang; WA tanpa nominal | Benar |
| TMP-I-70 | 088c | KYC terenkripsi (tidak ada plaintext NIK di DB), tidak di log/error; akses tanpa TOTP/izin | Benar; 403 |
| TMP-I-71 | 088c | Terima undangan tanpa versi perjanjian / versi berubah | 409 |

### 12.4 E2E (Playwright, `tempo.aktif` dinyalakan fixture + atestasi fixture)

| ID | Task | Alur |
|---|---|---|
| TMP-E-01 | 088a | (akun_tempo AKTIF lewat fixture) Mitra checkout tempo → paket masuk picking |
| TMP-E-02 | 088a | Mitra melunasi lewat VA (FakeGateway + webhook) → lunas → opsi tempo muncul lagi |
| TMP-E-03 | 088a | Jam dimajukan melewati jatuh tempo → banner merah, checkout B2B nonaktif → bayar → `DITINJAU_PULIH` |
| TMP-E-04 | 088a | Stok habis satu baris setelah terbit → sisa turun → bayar sisa |
| TMP-E-05 | 088a | Flag mati: tidak ada jejak tempo di UI pembeli; tagihan lama masih bisa dibayar |
| TMP-E-06 | 088b | Undang → (fixture KYC) → admin A ajukan limit → owner B setujui → AKTIF |
| TMP-E-07 | 088b | Tab Gerbang menolak menyalakan sebelum semua syarat terpenuhi |
| TMP-E-08 | 088c | Mitra mengirim KYC + menyetujui perjanjian → `MENUNGGU_LIMIT` |

---

## 13. Pembagian task (satu PR per task)

| Task | Isi | Tes | Ketergantungan / gerbang |
|---|---|---|---|
| **T-087** — E0 ledger piutang + perbaikan DB lintas modul (Payments & Billing Engineer) | Migrasi §2.3–§2.4 (tabel piutang, penjaga `jalur_pemilik` + INSERT + TRUNCATE, fungsi posting dengan validasi sumber untuk `TERBIT`/`BAYAR_GATEWAY`/`TAMPUNG`/`PENGURANGAN`, tiga+satu trigger tertunda, view §2.6, perluasan CHECK, **K-1, K-4 (fungsi `invoice_siap_diproses` + `cek_paket_individu`), K-5, K-10, K-11 (cabang KEDALUWARSA/GAGAL)**, `tempo.aktif` boolean ketat, `invoice_tempo_b2b` versi `jenis_pelanggan`, `akun_dihapus_tanpa_piutang`); domain `piutang/` + `keputusanSiapIndividu`; repo `ledger-piutang.ts`; SAL `kreditRefundTempo`/`kreditKelebihanTempo` + pagar §2.6 + galat `TAGIHAN_TEMPO_LEWAT_PIU`; repo picking/pengiriman memakai predikat bersama; pagar CI `cek-flag-tempo`; UK parsial satu jurnal per pembayaran; catatan `pembayaran.md` §3.2, §3.5, §8.2 | TMP-U-01…06, TMP-I-01…28 | Spec diterima. Code Reviewer + AI-Generated Code Auditor (SECURITY DEFINER, hak, penjaga). Tanpa keputusan pemilik |
| **T-088a** — E1 jalur uang (Payments & Billing Engineer + Backend Architect + Frontend Developer) | `akun_tempo` (+ riwayat, penjaga), `permintaan_pelunasan_tempo`, aktifkan `BAYAR_SALDO` (+ `debitPelunasanTempo`), checkout tempo §4.1, rute pelunasan §4.2/§4.4 (tanpa `jumlahRp`), W6 tempo §4.3 (K-9), pengalihan semua jalur refund ke PIU (K-3), `kunciLedgerBatch` (K-2), T-065 menolak tempo (K-6), KPI COD (K-7), J-12 (K-8), laporan harian (K-12), verifikasi `pesanan_usaha_sah` T-081 v0.3 (K-14; TMP-I-58/58b), `akun_tempo → DICABUT` di `anonimkan_akun`, J-22, J-23, baris T-010, UI pembeli §9.1 | TMP-U-07, TMP-I-30…59, TMP-E-01…05 | T-087, T-083 (T-085 untuk Franchise, boleh menyusul). Flag tetap mati. Evidence Collector, Code Reviewer, Auditor, API Tester |
| **T-088b** — E1 sisi admin (Backend Architect + Frontend Developer + Payments & Billing Engineer) | Izin §1, undangan & kandidat, limit empat mata, cabut/pulihkan, penagihan, hapus buku (aktifkan `HAPUS_BUKU`), putusan tinjauan §4.6 (aktifkan `LEPAS_TAMPUNGAN`, cabang K-11 `NOMINAL_TIDAK_COCOK → DITERIMA_TEMPO`, `TUTUP_TANPA_UANG`), panel §9.2, tab Gerbang + `atestasi_gerbang_tempo` + trigger aktivasi §10.5, ekspor | TMP-U-08…09, TMP-I-60…69, TMP-E-06…07 | T-088a. Evidence Collector, Code Reviewer, Auditor |
| **T-088c** — E1 KYC (Backend Architect + Frontend Developer) | Terima undangan, KYC terenkripsi, object storage, tombol tercatat, perjanjian berversi | TMP-I-70…71, TMP-E-08 | T-088b **dan pendapat hukum §10.3** (F2-28). Auditor wajib (PII) |

Aktivasi (bukan task kode): §10.5, setelah T-088c, Reality Checker E1, dan keputusan manusia.

---

## 14. Temuan terhadap kode

| ID | Lokasi | Temuan | Ditangani |
|---|---|---|---|
| K-1 | `0022` CHECK `invoice_ttl_sesuai_metode` | Non-COD wajib TTL NOT NULL → invoice TEMPO ditolak | T-087 |
| K-2 | `ledger-saldo.ts` `kunciLedgerBatch` | Mengunci invoice → akun → `akun_saldo`; untuk TEMPO, `akun_tempo`/`piutang_tempo` harus di antara `akun` dan `akun_saldo` | T-088a |
| K-3 | `ledger-saldo.ts` `kredit()` | Menolak invoice non-LUNAS → jalur refund atas TEMPO rollback & macet | T-087 (galat jelas) + T-088a (pengalihan) |
| K-4 | Predikat "siap diproses" tersebar: trigger `cek_paket_individu` (0023:50), `pesanan-individu-siap.ts` sapuan & `hentikanPickingBatal` (:357), `outbox-picking.ts` klaim (:75), `pengiriman.ts` `INVOICE_INDIVIDU_SIAP` (:366), domain `keputusanSiapIndividu` | Semua hanya mengenal COD & XENDIT → pesanan tempo tidak pernah dipicking, atau picking-nya dihentikan sebagai "batal" | T-087: satu fungsi SQL + satu tabel domain + tes paritas |
| K-5 | `0013:289` INSERT `pemakaian_promo` | Mensyaratkan invoice `DITERBITKAN` → promo pada tagihan tempo ditolak | T-087 |
| K-6 | `operasi-pembayaran.ts` tutup tagihan | `TERIMA_NOMINAL` mengandaikan tagihan biasa | T-088a |
| K-7 | `kpi-cod.ts` | Verifikasi pesanan TEMPO tidak ikut KPI COD | T-088a |
| K-8 | `rekonsiliasi-pembayaran.ts` J-12 | `DITERIMA_TEMPO` harus ikut dicocokkan | T-088a |
| K-9 | `konfirmasi-pembayaran.ts` W6 | Tidak ada percabangan per tujuan | T-088a |
| K-10 | `0004:309` `cek_status_akhir_invoice` | Hanya `DITERBITKAN` yang boleh berubah status → `TEMPO → LUNAS` ditolak | T-087 |
| K-11 | `0029:129` `cek_status_akhir_pembayaran` | `KEDALUWARSA`/`GAGAL`/`NOMINAL_TIDAK_COCOK` → `DITERIMA_TEMPO` ditolak | T-087 (KEDALUWARSA/GAGAL), T-088b (NOMINAL_TIDAK_COCOK) |
| K-12 | `laporan-harian.ts` | Hitungan berbasis `LUNAS` menggeser pesanan tempo ke tanggal pelunasan | T-088a + catatan untuk Analytics Reporter |
| K-13 | `ledger-saldo.ts` pagar per baris/peserta/invoice (:671 dst.) | Hanya menjumlah `ledger_saldo` REFUND → baris tempo bisa dikembalikan dua kali lewat alasan berbeda | T-087 (view §2.6, substitusi sempit) |
| K-14 | Trigger tertunda `pesanan_usaha_sah` dari T-081 (belum di `main`) | Mensyaratkan `metode_bayar = 'XENDIT'` untuk `jalur <> 'KONSUMEN'` → setiap pesanan usaha tempo ditolak saat commit. Sudah diselesaikan di sisi T-081 v0.3: `pesanan_usaha_sah` menolak COD, menerima XENDIT & TEMPO, dan menegakkan TEMPO ⇒ `jalur <> 'KONSUMEN'`. T-088a hanya memverifikasi + menambah tes (TMP-I-58, TMP-I-58b) | T-088a (`CREATE OR REPLACE` fungsi trigger, expand) |

---

## 15. Asumsi

1. T-081/T-083 menghasilkan jalur B2B sebagai invoice `jenis_pesanan = 'INDIVIDU'` dengan penanda B2B. Bila T-081 memilih jenis pesanan baru, CHECK `invoice_tempo_hanya_individu`, `invoice_tempo_b2b`, dan predikat siap diproses menyesuaikan tanpa mengubah desain piutang. Sampai T-081 ada, T-087 memakai `akun.jenis_pelanggan` (§2.4). Trigger tertunda `pesanan_usaha_sah` milik T-081 wajib menerima `TEMPO` (K-14). Pemeriksaan jalur B2B untuk invoice TEMPO tidak dipindah ke `invoice_tempo_b2b` (BEFORE INSERT tidak bisa melihat `jalur`); pemeriksaan itu milik `pesanan_usaha_sah` T-081 v0.3.
2. Mitra/Franchise "terverifikasi" punya penanda waktu persetujuan (T-082/T-084).
3. VA closed amount dan QRIS nominal tetap berlaku untuk pelunasan; nominal capture diambil dari GET (L3-a T-030). Kanal yang menerima nominal beda → NOMINAL_TIDAK_COCOK §4.6.
4. IDR saja.
5. Volume E1 kecil, sehingga advisory global `tempo-plafon` dapat diterima.

---

## 16. Butuh keputusan

Untuk ditambahkan ke `project-specs/keputusan-terbuka.md` oleh manusia/koordinator. **Semua angka diisi pemilik.**

| ID | Pertanyaan | Pemilik | Rekomendasi agen | Jenis |
|---|---|---|---|---|
| TP-01 | Angka tempo: `tempo.limit_maks_per_akun_rp`, `tempo.plafon_total_rp`, `tempo.jangka_hari`, `tempo.syarat_min_pesanan_lunas`, `tempo.syarat_min_umur_mitra_hari` (= F2-29) | Randy | — (kosong → 0 → tempo tidak tersedia) | **angka — diisi pemilik** |
| TP-02 | Pelunasan sebagian atas pilihan pembeli: fase-2 E-4 "tidak tersedia di E1" vs brief T-086 | Randy | Struktur mendukung (wajib untuk refund parsial); pilihan pembeli **tidak dibangun** sampai diputuskan. Bila ya: task terpisah, batas minimum ikut K-50 | non-angka |
| TP-03 | Basis jatuh tempo: terbit atau barang diterima? Libur/pindah slot menggeser? | Randy | Terbit, tanpa geser di E1; owner menunda penagihan manual bila slot dipindah | non-angka |
| TP-04 | Saldo sebagian saat checkout tempo? | Joseph | Tidak; saldo boleh untuk melunasi sesudahnya (F2-26) | non-angka |
| TP-05 | Plafon atas Σ sisa (terpakai) atau Σ limit disetujui? | Randy | Pagar keras atas Σ sisa (fase-2 E-2) + peringatan panel | non-angka |
| TP-06 | Setelah lunas dari `DIBEKUKAN_TEMPO`: tempo pulih otomatis? | Randy | B2B bayar di muka pulih otomatis; tempo dibuka kembali oleh owner | non-angka |
| TP-07 | `DIBEKUKAN_TEMPO` juga memblokir grup konsumen? | Randy | Tidak (F2-27 hanya B2B) | non-angka |
| TP-08 | Kelebihan bayar tempo ke saldo kena masa tahan K-34? | Efan + Joseph | Ya, sama dengan kredit dari pembayaran lain | non-angka |
| TP-09 | Hapus buku empat mata owner bila hanya satu owner aktif | Randy | Admin senior sebagai pengaju, owner penyetuju; atau tunda sampai ada owner kedua | non-angka |
| TP-10 | Perubahan plafon & limit maks: satu owner atau empat mata? | Randy | Kenaikan empat mata; penurunan satu owner | non-angka |
| TP-11 | Pembagian T-088 | Joseph | **Sudah diterapkan di v0.2:** T-088a/b/c; T-088c menunggu pendapat hukum. Konfirmasi saja | non-angka |
| TP-12 | Hapus akun (K-35) saat ada piutang TERBUKA | Randy (+ hukum) | Tolak sampai lunas atau dihapus buku (trigger §2.4); pertanyaan §10.2.7 | non-angka |
| TP-13 | Definisi "pesanan lunas" untuk syarat riwayat | Randy | B2B LUNAS + paket terkirim; tidak termasuk refund penuh | non-angka |
| TP-14 | Pembayaran setelah hapus buku: pemulihan atau ke saldo? | Randy | Selalu tinjauan empat mata, usulan bawaan `PEMULIHAN` | non-angka |
| TP-15 | Jurnal pembalik generik di E1? | Joseph | Tidak; task terpisah bila rekonsiliasi menemukan kasus yang tidak tertangani | non-angka |
| TP-16 | Template WA pengingat & lewat jatuh tempo (utility Meta) | Randy | Ajukan bersama template Fase 2 lain; sampai disetujui, in-app saja | non-angka |

**Tindakan manusia yang tetap dibutuhkan:** menambahkan tempo ke `keputusan.md` §2 (F2-36), pendapat hukum §10.1–§10.3, teks perjanjian tempo berversi, jawaban konsultan pajak §10.3.6–7, proyeksi arus kas §10.4 dan persetujuannya, pengisian TP-01, pemenuhan F2-30 dan area C di production.

---

## 17. Log perbaikan

### v0.3 (30 Des 2026) — putaran 2 (terakhir)

| Butir | Perbaikan | Bagian |
|---|---|---|
| R2-1 | SQL lengkap `pengembalian_per_invoice` (REFUND, REFUND_ONGKIR, SELISIH_HARGA, tanpa baris berpasangan, + R jurnal PENGURANGAN). Aturan substitusi sempit: tiap pagar hanya mengganti suku "REFUND ber-referensi BARIS_INVOICE"; suku SELISIH_HARGA (PESERTA_GRUP), REFUND_ONGKIR (peserta dari kunci), SLOT_BATAL/A8 tetap. Regresi XENDIT & grup TMP-I-17 | §2.6, §12.2 |
| R2-2 | Pagar refund saldo berpasangan (`kreditRefundTempo`, `KEMBALIKAN_KE_SALDO`): jurnal pasangan sudah ada + `dikembalikan_rp ≤ dibayar_rp`, tanpa menjumlah ulang §2.6; urutan posting dulu lalu SAL (`PASANGAN_TIDAK_ADA` bila terbalik). Tes refund 100% sebagian ke saldo TMP-I-27 | §2.5, §2.6, §4.6, §6.2 |
| R2-3 | K-14: `pesanan_usaha_sah` T-081 → `metode_bayar IN ('XENDIT','TEMPO')`, COD tetap ditolak; T-088a; TMP-I-58 | §13, §14 |
| Nit | `TEMPO_REFUND_DITAHAN` konsisten sebagai tinjauan tanpa uang (§2.2, §4.6, §6.2) | §2.2, §4.6 |
| Nit | §6.2 langkah 2: tinjauan di transaksi yang sama; langkah 4: rollback lalu tinjauan di transaksi terpisah, idempoten | §6.2 |
| Nit | `akun_tempo` → `DICABUT` di dalam `anonimkan_akun` untuk akun tanpa piutang (T-088a); TMP-I-59 | §5, §13 |
| Opsional | UK parsial `jurnal_piutang_satu_per_pembayaran_uk`; TMP-I-28 | §2.3.2 |

### v0.2 (30 Des 2026) — atas verdict Reality Checker "PERLU PERBAIKAN" putaran 1

| Butir | Perbaikan | Bagian |
|---|---|---|
| B1 | View `pengembalian_per_baris`/`_per_invoice` dipakai semua pagar SAL dan fungsi posting; jurnal `PENGURANGAN` ber-referensi `BARIS_INVOICE` ikut dihitung; tes TMP-I-16/17; temuan K-13 | §2.5, §2.6, §14 |
| B2 | Cari kunci dulu, bandingkan identitas sumber (bukan pembagian), kembalikan jurnal lama; juga untuk pelepasan tampungan; tes TMP-I-10 | §2.2.2, §6.2 |
| B3 | Penjaga `GUC ∧ jalur_pemilik(TG_RELID)` pada INSERT/UPDATE ketiga tabel, BEFORE TRUNCATE, REVOKE; tes TMP-I-03 | §2.3.4 |
| B4 | Validasi sumber per jenis di fungsi SECURITY DEFINER; E0 hanya `TERBIT`/`BAYAR_GATEWAY`/`TAMPUNG`/`PENGURANGAN`; `BAYAR_SALDO` T-088a, `HAPUS_BUKU`/`LEPAS_TAMPUNGAN` T-088b; tes TMP-I-06/07/64 | §2.2, §2.2.1 |
| B5 | K-10, K-11, K-4 (satu predikat SQL + domain, tes paritas), K-5; semua perbaikan DB di migrasi T-087 | §2.4, §2.5, §14 |
| B6 | `BAYAR_GATEWAY`/`PENGURANGAN` boleh kredit `TAMPUNGAN_TINJAUAN` dengan tinjauan wajib (trigger tertunda sendiri, tanpa pasangan saldo); `dikembalikan_rp` termasuk tampungan; R6/R10 diperbarui; tes TMP-I-14/45 | §2.2, §2.3, §4.3, §6.2, §7.2 |
| B7 | T-088 dipecah menjadi T-088a/b/c; T-087 tetap satu PR | §13 |
| Opsional 1 | Trigger tertunda `jurnal_piutang_berentri` | §2.3.4 |
| Opsional 2 | Cek piutang di trigger BEFORE UPDATE `akun`; analisis kunci; tes TMP-I-26 | §2.4, §5 |
| Opsional 3 | Kontradiksi fallback W6 diselesaikan: gagal keras, tanpa kredit saldo | §0 butir 8, §4.3 |
| Opsional 4 | `pembayaran.jumlah_diterima_rp`; `TERAPKAN_KE_PIUTANG` dan R6 memakai nominal capture | §2.4, §4.6, §7.2 |
| Opsional 5 | jsonb boolean ketat, pagar CI, trigger atestasi (T-088b), F2-30 & area C di gerbang | §2.4, §10.5 |
| Opsional 6 | `invoice_tempo_b2b` memakai `akun.jenis_pelanggan` sampai T-081 | §2.4, §15 |
| v0.4 | Silang T-081 v0.3: `invoice_tempo_b2b` tetap `jenis_pelanggan` (permanen); jalur B2B tempo ditegakkan `pesanan_usaha_sah` T-081; invoice TEMPO wajib punya `pesanan_individu`; TMP-I-58b | §2.4, §13, §14, §15 |
| Opsional 7 | Catatan pengecualian `pembayaran.md` §3.2; catatan laporan harian (K-12) | §2.4, §6.5 |
| Opsional 8 | Titik masuk SAL khusus tempo, `kredit()` tetap menolak | §2.5 |
| Opsional 9 | Kunci pembayaran `bayar-tempo:{permintaan_id}` | §4.2 |
| Tambahan | `jumlahRp` tidak dibangun sampai TP-02; tes TMP-I-36 | §4.2, §4.5 |
