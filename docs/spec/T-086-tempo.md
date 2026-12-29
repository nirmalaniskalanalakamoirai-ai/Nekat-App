# T-086 — Spesifikasi Tempo (bayar belakangan untuk B2B), tahap E0 & E1

| Atribut | Nilai |
|---|---|
| Task | T-086, branch `task/T-086-spec-tempo` |
| Penyusun | Payments & Billing Engineer (squad Build & QA, pemilik: Joseph), bersama Workflow Architect dan Finance Tracker (squad Produk & flow, pemilik: Randy) |
| Versi / status | v0.1, 29 Des 2026. **Draf**, menunggu Code Reviewer dan Reality Checker sebelum T-087 dimulai |
| Implementasi | **T-087** (E0: skema piutang, flag mati, tanpa efek ke pembeli) dan **T-088** (E1: undangan, KYC, limit empat mata, checkout tempo, pelunasan, jatuh tempo, panel; flag tetap mati) |
| Sumber wajib | `CLAUDE.md` aturan 4 & 6; `project-specs/keputusan.md` §2, §9, §17; `project-specs/fase-2.md` §2.2 butir 5, §4.E, §5, §9, §10; `keputusan-terbuka.md` bagian "Dari PRD Fase 2 — 28 Des" (F2-18, F2-25 s.d. F2-29, F2-36) |
| Dibaca | `docs/flow/pembayaran.md` (§3, §4, §6, §8, §9, §12.1), `docs/spec/T-030-webhook-xendit.md`, `docs/spec/T-065-operasi-pembayaran.md`; kode `packages/db/src/repo/{ledger-saldo,operasi-pembayaran,rekonsiliasi-pembayaran,pesanan-individu-siap}.ts`, `packages/db/src/skema/{invoice,saldo,log}.ts`, migrasi `0002` (`tolak_ubah_append_only`), `0007` (ledger saldo), `0022` (jenis/metode invoice) |
| Ketergantungan | T-081 (spec akun usaha B2B; **belum ada di `main`** saat dokumen ini ditulis), T-083 (jalur pesanan Mitra). Asumsi atas T-081 ada di §15 |
| Di luar cakupan | E2 (§11), selisih tunai COD AC-02, faktur pajak B2B (F2-24), biaya/denda/bunga apa pun |

**Dokumen ini tidak berisi angka bisnis.** Limit per akun, plafon total, jangka waktu tempo, dan syarat riwayat adalah **kunci konfigurasi tanpa nilai bawaan** yang diisi pemilik (F2-29). Selama kosong atau tidak sah, nilainya dianggap 0 dan tempo **tidak tersedia** (gagal tertutup, fase-2.md baris 12). Agen tidak memutuskan limit, biaya, bunga, denda, atau model pendapatan (CLAUDE.md aturan 4).

**Tempo E1 tidak boleh dinyalakan oleh agen.** Flag `tempo.aktif` hanya bisa dinyalakan owner (TOTP ulang) setelah kelima syarat fase-2.md §4.E.4 terpenuhi, termasuk manusia menambahkan tempo sebagai pengecualian "bayar di muka" di `keputusan.md` §2 (F2-36). Dokumen ini tidak mengubah `project-specs/`.

---

## 0. Ringkasan desain

1. **Piutang adalah buku besar sendiri, bukan saldo negatif.** Ledger saldo (`ledger_saldo`, T-021) tidak berubah artinya: saldo tetap ≥ 0 dan hanya mencatat uang milik pembeli. Piutang dicatat di **jurnal berpasangan (double-entry) append-only** baru: `jurnal_piutang` + `entri_piutang`, dengan proyeksi per tagihan `piutang_tempo` (§2). Setiap jurnal seimbang (Σ debit = Σ kredit), dijaga fungsi posting dan trigger tertunda.
2. **Tagihan tempo = invoice biasa dengan `metode_bayar = 'TEMPO'` dan `status = 'TEMPO'`.** Harga, snapshot, pagar modal, stok, dan slot sama persis dengan pesanan B2B bayar di muka (E-3). Invoice tidak pernah naik (P-19). Invoice → `LUNAS` saat sisa piutang menjadi 0 lewat pelunasan atau pengurangan, dan tetap `TEMPO` bila dihapus buku.
3. **Pelunasan memakai jalur Xendit yang sudah ada.** Pembayaran QRIS/VA dibuat sebagai baris `pembayaran` dengan `tujuan = 'PIUTANG_TEMPO'`. Webhook T-030 (W1–W5b, GET Xendit, dedupe) tidak berubah. Hanya langkah W6 yang dialihkan ke penangan piutang. Pembayaran yang terkonfirmasi masuk status baru `DITERIMA_TEMPO` (di luar `pembayaran_satu_hidup_uk`), sehingga satu tagihan bisa menerima beberapa pelunasan.
4. **Kelebihan bayar selalu ke saldo, pengurangan selalu ke piutang dulu.** Pembayaran yang melebihi sisa piutang (misalnya VA dibuat sebelum ada refund baris) masuk saldo sebagai `KELEBIHAN_TEMPO`. Refund atau kredit atas tagihan tempo (stok habis K-29, slot batal F-21) **mengurangi piutang lebih dulu**, dan sisanya baru ke saldo, dibatasi oleh yang benar-benar sudah dibayar (F2-26).
5. **Status tempo per akun ada di tabel sendiri (`akun_tempo`), bukan di `akun.status`.** Pembekuan karena lewat jatuh tempo (`DIBEKUKAN_TEMPO`) tidak membekukan saldo atau login, dan tidak meng-UPDATE `akun`, sehingga urutan kunci T-021 tetap aman (§5).
6. **Empat mata di semua titik risiko:** persetujuan limit (pengaju ≠ penyetuju), hapus buku (owner ≠ owner), keputusan atas pembayaran yang tidak bisa diterapkan otomatis. Pola sama dengan `pengajuan_koreksi_saldo` (0004/0007) dan `pengajuan_tinjauan` (T-065).
7. **Gagal tertutup berlapis:** flag `tempo.aktif` dibaca di API, di layanan, **dan** di fungsi posting DB untuk jurnal `TERBIT`. Angka kosong = 0. Jika jalur pengalihan W6 hilang karena bug, pembayaran tempo jatuh ke perilaku lama (`LUNAS_TERLAMBAT` + `BAYAR_TERLAMBAT` ke saldo). Uang tidak hilang dan rekonsiliasi (§7) membunyikan alarm.

### 0.1 Jalur uang (ringkas)

```
Checkout B2B "Bayar tempo"  ──►  invoice TEMPO + jurnal TERBIT  (D PIUTANG / K PENJUALAN_TEMPO)
        │                                  barang diproses & dikirim seperti pesanan lunas
        ▼
Pelunasan QRIS/VA (Xendit) ──► webhook T-030 W1–W5b ──► W6 dialihkan ──► jurnal BAYAR_GATEWAY
        │                                                     (D KLIRING_GATEWAY / K PIUTANG)
        │                                                     lebih → K SALDO_PELANGGAN + ledger_saldo KELEBIHAN_TEMPO
Pelunasan dengan saldo ──► ledger_saldo PAKAI_TEMPO (−) + jurnal BAYAR_SALDO (D SALDO_PELANGGAN / K PIUTANG)
Refund baris / slot batal ──► jurnal PENGURANGAN (D PENGURANGAN_PENJUALAN / K PIUTANG) lalu sisa ke saldo REFUND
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
| PIU (baru, T-087) | Modul piutang: satu-satunya jalan menulis `jurnal_piutang`/`entri_piutang` |
| SAL (T-021) | Ledger saldo; tetap satu-satunya jalan mengubah `akun_saldo` |
| JOB | J-22 jatuh tempo & pengingat, J-23 rekonsiliasi piutang (§7) |
| Finance Tracker | Pemilik proyeksi arus kas (§10.4), bukan aktor di aplikasi |

Izin baru (pola AG-01, ditambahkan migrasi T-088; semua mutasi admin: sesi TOTP penuh, CSRF, Origin/Sec-Fetch-Site, alasan 3–500, `versiSebelum`, log_admin + log_audit di transaksi yang sama, seperti T-065 §4):

| Izin | Peran (rekomendasi agen) | Untuk |
|---|---|---|
| `tempo.undang` | owner, admin | Mengundang kandidat, membatalkan undangan |
| `tempo.limit_ajukan` | owner, admin | Mengajukan limit baru atau perubahan limit |
| `tempo.limit_setujui` | owner | Memutus pengajuan limit (≠ pengaju) |
| `tempo.cabut` | owner, admin | Mencabut tempo akun (mengurangi risiko, satu orang cukup) |
| `tempo.pulihkan` | owner | Membuka kembali tempo setelah lunas dari `DIBEKUKAN_TEMPO` (TP-06) |
| `tempo.penagihan` | owner, admin | Menulis catatan penagihan |
| `tempo.hapus_buku_ajukan` / `tempo.hapus_buku_setujui` | owner / owner (≠ pengaju) | Write-off (F2-27) |
| `tempo.tinjauan_putus` | owner | Memutus pembayaran tempo yang tidak bisa diterapkan otomatis (§4.6) |
| `tempo.kyc_lihat` | owner | Membuka dokumen KYC lewat tombol tercatat (AG-06), TOTP ulang |
| `tempo.aktifkan` | owner | Menyalakan/mematikan `tempo.aktif` (mematikan juga boleh `admin`, karena tombol mati) |
| `laporan.keuangan` (sudah ada, LH-02) | owner | Panel piutang dengan nominal, TOTP ulang |

---

## 2. E0 — Ledger piutang (T-087)

E0 hanya membangun struktur. **Tidak ada rute pembeli, tidak ada rute admin yang menulis, dan tidak ada perubahan perilaku yang terlihat.** Setelah migrasi E0, semua tes lama tetap hijau tanpa diubah.

### 2.1 Bagan akun buku (akun_buku)

Akun buku adalah kategori pencatatan internal, **bukan** akun pengguna. Nama dipilih agar finance bisa membaca jurnal tanpa kode.

| Akun buku | Saldo normal | Arti |
|---|---|---|
| `PIUTANG_TEMPO` | Debit | Tagihan tempo yang belum dibayar, per invoice |
| `PENJUALAN_TEMPO` | Kredit | Lawan saat tagihan tempo terbit (nilai invoice) |
| `KLIRING_GATEWAY` | Debit | Uang yang diterima Xendit untuk pelunasan, menunggu settlement (dicocokkan J-12/J-23) |
| `SALDO_PELANGGAN` | Kredit | Cermin pergerakan `ledger_saldo` yang terkait tempo (pemakaian saldo untuk melunasi, kelebihan bayar, sisa refund) |
| `PENGURANGAN_PENJUALAN` | Debit | Refund/kredit atas tagihan tempo yang mengurangi piutang |
| `BEBAN_HAPUS_BUKU` | Debit | Piutang yang dihapus buku (write-off) |
| `PEMULIHAN_HAPUS_BUKU` | Kredit | Uang yang diterima setelah hapus buku dan diputus owner sebagai pemulihan |
| `TAMPUNGAN_TINJAUAN` | Kredit | Uang yang diterima tetapi belum boleh diterapkan otomatis (setelah hapus buku, nominal beda), menunggu keputusan |

Pemetaan ke bagan akun akuntansi perusahaan (CoA) adalah urusan Finance Tracker dan akuntan, bukan aplikasi. Laporan ekspor (T-088) memakai nama di atas.

### 2.2 Jenis jurnal dan pasangan yang diizinkan

Fungsi posting menolak jurnal yang memakai pasangan di luar tabel ini (daftar putih). Semua nominal rupiah integer > 0 (H6). Kunci idempotensi diturunkan dari identitas sumber (pembayaran.md §8.2), tidak pernah dari nomor urut.

| Jenis | Debit | Kredit | Nominal | Kunci idempotensi | Ditulis oleh |
|---|---|---|---|---|---|
| `TERBIT` | `PIUTANG_TEMPO` | `PENJUALAN_TEMPO` | `invoice.total_rp` | `piutang-terbit:{invoice_id}` | Checkout tempo (E-3), transaksi yang sama dengan insert invoice |
| `BAYAR_GATEWAY` | `KLIRING_GATEWAY` | `PIUTANG_TEMPO` (≤ sisa) + `SALDO_PELANGGAN` (kelebihan, boleh 0) | `pembayaran.jumlah_rp` terkonfirmasi GET | `piutang-bayar:{pembayaran_id}` | W6 tempo (§4.3) |
| `BAYAR_SALDO` | `SALDO_PELANGGAN` | `PIUTANG_TEMPO` | jumlah disetujui pembeli | `piutang-saldo:{permintaan_id}` | `bayar-saldo` tempo (§4.4) |
| `PENGURANGAN` | `PENGURANGAN_PENJUALAN` | `PIUTANG_TEMPO` (≤ sisa) + `SALDO_PELANGGAN` (sisa refund ke saldo, ≤ yang sudah dibayar) | nominal refund dari engine-harga §5 | `piutang-kurang:{kunci refund asli}` (mis. `piutang-kurang:refund:{baris}:STOK_HABIS`) | Jalur refund yang ada (§6) |
| `HAPUS_BUKU` | `BEBAN_HAPUS_BUKU` | `PIUTANG_TEMPO` | seluruh sisa piutang | `piutang-hapus:{pengajuan_id}` | Keputusan hapus buku DISETUJUI (§4.8) |
| `TAMPUNG` | `KLIRING_GATEWAY` | `TAMPUNGAN_TINJAUAN` | seluruh `pembayaran.jumlah_rp` | `piutang-tampung:{pembayaran_id}` | W6 tempo bila tidak boleh diterapkan otomatis (§4.6) |
| `LEPAS_TAMPUNGAN` | `TAMPUNGAN_TINJAUAN` | `PIUTANG_TEMPO` dan/atau `SALDO_PELANGGAN` dan/atau `PEMULIHAN_HAPUS_BUKU` | = nominal `TAMPUNG` | `piutang-lepas:{pengajuan_id}` | Keputusan tinjauan DISETUJUI (§4.6) |

Catatan:
- **Tidak ada jenis "koreksi bebas".** Kesalahan diperbaiki dengan jurnal baru berjenis yang sesuai lewat keputusan empat mata. Jurnal pembalik generik tidak dibangun di E1 (bila ternyata dibutuhkan → TP-15).
- Setiap entri `SALDO_PELANGGAN` **wajib** punya pasangan satu-satu di `ledger_saldo` (kunci saling merujuk, §2.4) di transaksi yang sama. Arah: K `SALDO_PELANGGAN` ↔ kredit saldo (+); D `SALDO_PELANGGAN` ↔ debit saldo (−).
- `KLIRING_GATEWAY` tidak pernah di-kredit oleh aplikasi di E1. Pencocokan dengan settlement Xendit dilakukan rekonsiliasi (§7), bukan jurnal.

### 2.3 Tabel (rencana migrasi expand-only T-087)

Nomor migrasi ditetapkan saat merge (setelah `0039` dari PR #106). Semua perubahan **expand-only**: tabel baru, kolom baru ber-default, nilai CHECK diperluas. Tidak ada kolom yang dihapus atau diubah tipenya, dan tidak ada data lama yang ditulis ulang.

#### 2.3.1 `piutang_tempo` (proyeksi per tagihan tempo)

| Kolom | Tipe | Aturan |
|---|---|---|
| `invoice_id` | uuid PK, FK `invoice(id)` RESTRICT | Satu baris per invoice `metode_bayar = 'TEMPO'` |
| `akun_id` | uuid NOT NULL, FK `akun` | = `invoice.pembayar_akun_id` (trigger cek) |
| `pokok_rp` | bigint NOT NULL > 0 | = `invoice.total_rp` saat terbit; tidak berubah |
| `sisa_rp` | bigint NOT NULL | CHECK `0 ≤ sisa_rp ≤ pokok_rp`. **Hanya** diubah trigger posting (Σ D − Σ K akun `PIUTANG_TEMPO` invoice itu) |
| `dibayar_rp` | bigint NOT NULL default 0 | Σ K `PIUTANG_TEMPO` dari `BAYAR_GATEWAY` + `BAYAR_SALDO` + `LEPAS_TAMPUNGAN` ke piutang. Dipakai pagar refund ke saldo |
| `kembali_saldo_rp` | bigint NOT NULL default 0 | Σ K `SALDO_PELANGGAN` dari `PENGURANGAN`. CHECK `kembali_saldo_rp ≤ dibayar_rp` |
| `jangka_hari` | smallint NOT NULL > 0 | Snapshot `tempo.jangka_hari` saat terbit (pola `ttl_menit`) |
| `jatuh_tempo_pada` | timestamptz NOT NULL | §3.4. Tidak berubah setelah terbit |
| `status` | text NOT NULL | `TERBUKA` · `LUNAS` · `DIHAPUSBUKUKAN`. Hanya maju (trigger) |
| `selesai_pada` | timestamptz | NOT NULL tepat bila status ≠ `TERBUKA` |
| `versi` | bigint NOT NULL default 1 | Kunci optimistik panel |
| `dibuat_pada` | timestamptz | — |

Indeks & constraint:
- `piutang_tempo_satu_terbuka_uk`: UNIQUE `(akun_id) WHERE status = 'TERBUKA'`. Ini pagar DB untuk "maks. 1 tagihan tempo terbuka per akun" (pola CD-10).
- `piutang_tempo_jatuh_idx` `(jatuh_tempo_pada) WHERE status = 'TERBUKA'` untuk J-22.
- CHECK `status = 'LUNAS' → sisa_rp = 0`; `status = 'TERBUKA' → sisa_rp > 0`. Status `DIHAPUSBUKUKAN` → `sisa_rp = 0` karena jurnal `HAPUS_BUKU` mengkredit seluruh sisa.
- Trigger `BEFORE UPDATE`: hanya `sisa_rp`, `dibayar_rp`, `kembali_saldo_rp`, `status`, `selesai_pada`, `versi` yang boleh berubah, dan hanya dari dalam fungsi posting (cek `current_setting('nekat.posting_piutang', true) = 'on'`, diset lokal oleh fungsi). DELETE ditolak (`tolak_ubah_append_only`).

#### 2.3.2 `jurnal_piutang` (append-only)

| Kolom | Tipe | Aturan |
|---|---|---|
| `id` | bigserial PK | — |
| `invoice_id` | uuid NOT NULL FK `piutang_tempo(invoice_id)` | Kecuali `TERBIT`, yang membuat baris `piutang_tempo` di fungsi yang sama sebelum jurnal |
| `jenis` | text NOT NULL | CHECK daftar §2.2 |
| `kunci_idempotensi` | text NOT NULL | UNIQUE `jurnal_piutang_kunci_uk` |
| `referensi_jenis`, `referensi_id` | text, uuid | Lengkap bersama (pola `ledger_referensi_lengkap`): `PEMBAYARAN`, `PERMINTAAN_PELUNASAN`, `BARIS_INVOICE`, `PESERTA`/`SLOT`, `PENGAJUAN_TEMPO` |
| `dibuat_oleh_admin_id`, `disetujui_oleh_admin_id` | uuid FK `admin` | Wajib untuk `HAPUS_BUKU`/`LEPAS_TAMPUNGAN`. CHECK `disetujui ≠ dibuat` (pola `ledger_four_eyes`) |
| `alasan` | text | Wajib (3–500) untuk jenis admin |
| `waktu_ekonomi` | timestamptz NOT NULL | `paid_at` Xendit untuk `BAYAR_GATEWAY`, waktu transaksi untuk lainnya (basis aging) |
| `dibuat_pada` | timestamptz NOT NULL default now() | — |

Trigger `BEFORE UPDATE OR DELETE` → `tolak_ubah_append_only()` (0002). `REVOKE UPDATE, DELETE, TRUNCATE` dari peran aplikasi.

#### 2.3.3 `entri_piutang` (append-only, baris jurnal)

| Kolom | Tipe | Aturan |
|---|---|---|
| `id` | bigserial PK | — |
| `jurnal_id` | bigint NOT NULL FK `jurnal_piutang` | — |
| `akun_buku` | text NOT NULL | CHECK daftar §2.1 |
| `arah` | char(1) NOT NULL | `D` / `K` |
| `jumlah_rp` | bigint NOT NULL | CHECK `> 0` |
| `invoice_id`, `akun_id` | uuid NOT NULL | = jurnal / pembayar (redundan untuk kueri rekonsiliasi; trigger cek sama) |
| `kunci_ledger_saldo` | text | NOT NULL tepat bila `akun_buku = 'SALDO_PELANGGAN'`. UNIQUE. Merujuk `ledger_saldo.kunci_idempotensi` |

Trigger `BEFORE UPDATE OR DELETE` → `tolak_ubah_append_only()`.

#### 2.3.4 Fungsi posting & invarian double-entry

- `posting_jurnal_piutang(p jsonb)`: `SECURITY DEFINER`, `search_path` terkunci (pola 0025). Peran aplikasi **tidak punya** hak INSERT langsung ke `jurnal_piutang`/`entri_piutang`/`piutang_tempo`, hanya EXECUTE fungsi ini.
  1. Validasi jenis, pasangan akun buku (§2.2), nominal > 0, Σ D = Σ K.
  2. `TERBIT`: tolak bila `konfigurasi['tempo.aktif'] ≠ 'true'` (gagal tertutup di lapis DB), bila invoice bukan `metode_bayar = 'TEMPO'`/`status = 'TEMPO'`, atau nominal ≠ `total_rp`. Sisipkan `piutang_tempo`.
  3. Kunci idempotensi sudah ada: isi identik → kembalikan jurnal lama (`duplikat = true`); isi beda → `KUNCI_BENTROK` (rollback + alert). Pola sama dengan `sisipkan()` di `ledger-saldo.ts`.
  4. Sisipkan jurnal + entri, lalu perbarui `piutang_tempo` (sisa, dibayar, kembali_saldo, status). Status `TERBUKA → LUNAS` saat sisa menjadi 0 lewat jenis selain `HAPUS_BUKU`. Status `TERBUKA → DIHAPUSBUKUKAN` hanya lewat `HAPUS_BUKU`.
  5. `sisa_rp < 0` atau `kembali_saldo_rp > dibayar_rp` → CHECK gagal → rollback seluruh transaksi pemanggil.
- **Trigger constraint tertunda** `entri_piutang_seimbang` (`CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`, AFTER INSERT): saat commit, setiap `jurnal_id` yang disentuh wajib Σ D = Σ K dan punya ≥ 2 entri. Ini lapis kedua bila fungsi diubah keliru.
- **Fungsi posting tidak menulis `ledger_saldo`.** Pemanggil (layanan PIU di TS) menulis ledger saldo lewat SAL dan jurnal piutang di transaksi yang sama, dengan kunci saling merujuk. Trigger tertunda kedua `entri_piutang_saldo_berpasangan` memeriksa saat commit bahwa setiap `kunci_ledger_saldo` ada di `ledger_saldo` dengan tanda dan nominal yang cocok.

### 2.4 Perluasan tabel lama (expand-only)

| Tabel | Perubahan | Catatan |
|---|---|---|
| `invoice` | CHECK `invoice_metode_bayar` diperluas: `+ 'TEMPO'`. CHECK `invoice_status` diperluas: `+ 'TEMPO'` | DROP + ADD `NOT VALID` lalu `VALIDATE` di migrasi yang sama. Hanya menerima lebih banyak baris |
| `invoice` | CHECK `invoice_ttl_sesuai_metode` diganti: COD **atau TEMPO** → `ttl_menit`/`kedaluwarsa_pada` NULL | **Temuan K-1 (§14):** CHECK lama menolak tagihan tempo tanpa TTL |
| `invoice` | CHECK baru `invoice_tempo_hanya_b2b`: `metode_bayar <> 'TEMPO' OR (jenis_pesanan = 'INDIVIDU' AND grup_id IS NULL AND <penanda jalur B2B T-081>)` | Tempo tidak pernah untuk pesanan grup di E1 (§6.1). Penanda B2B mengikuti kolom dari T-081/T-083 |
| `invoice` | CHECK baru `invoice_tempo_status`: `metode_bayar = 'TEMPO' → status IN ('TEMPO','LUNAS')`; `status = 'TEMPO' → metode_bayar = 'TEMPO'` | Tagihan tempo tidak pernah DITERBITKAN/KEDALUWARSA, jadi job TTL J-01 tidak menyentuhnya |
| `invoice` | Trigger status: `TEMPO → LUNAS` hanya bila `piutang_tempo.status = 'LUNAS'` | `lunas_pada` = `waktu_ekonomi` jurnal terakhir yang membuat sisa 0 |
| `pembayaran` | Kolom `tujuan text NOT NULL DEFAULT 'TAGIHAN'`, CHECK `IN ('TAGIHAN','PIUTANG_TEMPO')`; trigger: `PIUTANG_TEMPO` ⇔ invoice `metode_bayar = 'TEMPO'` | Default mengisi baris lama secara instan (PG ≥ 11, tanpa rewrite) |
| `pembayaran` | CHECK `pembayaran_status` diperluas: `+ 'DITERIMA_TEMPO'`; `pembayaran_lunas_lengkap` diperluas: `DITERIMA_TEMPO` wajib `paid_at_gateway` | `DITERIMA_TEMPO` sengaja di luar `pembayaran_satu_hidup_uk` (beberapa pelunasan per tagihan). UK tetap menjamin maks. 1 `MENUNGGU` per tagihan |
| `pembayaran` | Trigger: `tujuan = 'PIUTANG_TEMPO'` tidak pernah → `LUNAS`/`LUNAS_TERLAMBAT`; `tujuan = 'TAGIHAN'` tidak pernah → `DITERIMA_TEMPO` | Mencegah jalur lama dan baru saling tertukar |
| `ledger_saldo` | CHECK `ledger_jenis` diperluas: `+ 'PAKAI_TEMPO'` (debit), `+ 'KELEBIHAN_TEMPO'` (kredit). `ledger_tanda_sesuai_jenis` diperluas | `REFUND` untuk sisa refund tagihan tempo memakai jenis & kunci asli (§6.2) |
| `antrean_tinjauan` | CHECK `tinjauan_jenis` diperluas: `+ 'TEMPO_LEWAT'`, `'TEMPO_PEMBAYARAN_DITAHAN'`, `'TEMPO_REFUND_DITAHAN'`, `'REKON_PIUTANG'` | — |
| `konfigurasi` | Kunci baru **tanpa baris bawaan** kecuali `tempo.aktif = 'false'` | §3.1 |

**Tidak dibuat di E0:** `akun_tempo`, undangan, KYC, pengajuan limit/hapus buku. Semuanya di T-088, sehingga E0 benar-benar tanpa permukaan yang bisa dipakai.

### 2.5 Kode E0 (T-087)

- `packages/domain/src/piutang/`: tipe jenis/akun buku, matriks pasangan, penurun kunci (`kunciPiutangTerbit`, `kunciPiutangBayar`, …), fungsi murni `rencanaPembayaran(sisa, jumlah) → {kePiutang, keSaldo}`, `rencanaPengurangan(sisa, dibayar, kembaliSaldo, refund) → {kePiutang, keSaldo, ditahan}`, `hitungJatuhTempo(terbit, jangkaHari)`, label Bahasa Indonesia.
- `packages/db/src/repo/ledger-piutang.ts`: `postingJurnal(tx, rencana)` (membungkus fungsi DB), `bacaPiutang`, `cariSelisihPiutang` (kueri rekonsiliasi §7, hanya membaca).
- Tidak ada rute API. Tidak ada job terjadwal. `tempo.aktif` disemai `false` oleh migrasi.
- Tes E0 menyalakan `tempo.aktif` hanya di DB uji dan menulis invoice TEMPO lewat fixture (§12).

---

## 3. E1 — Konfigurasi, kelayakan, undangan, limit (T-088)

### 3.1 Konfigurasi (semua kosong kecuali flag)

| Kunci | Bawaan | Arti bila kosong / tidak sah | Diubah oleh |
|---|---|---|---|
| `tempo.aktif` | `false` | Tempo tidak tersedia. Tagihan yang sudah ada tetap bisa dilunasi (E-5) | owner + TOTP ulang + atestasi gerbang (§10.5) |
| `tempo.limit_maks_per_akun_rp` | kosong | 0 → pengajuan limit ditolak `TEMPO_ANGKA_BELUM_DIATUR` | owner (angka pemilik, F2-29) |
| `tempo.plafon_total_rp` | kosong | 0 → tempo tidak tersedia untuk siapa pun | owner (F2-29) |
| `tempo.jangka_hari` | kosong | 0 → opsi "Bayar tempo" tidak tampil, API `TEMPO_ANGKA_BELUM_DIATUR` | owner (F2-29) |
| `tempo.syarat_min_pesanan_lunas` | kosong | Tidak ada akun yang layak diundang | owner (F2-29) |
| `tempo.syarat_min_umur_mitra_hari` | kosong | Tidak ada akun yang layak diundang | owner (F2-29) |
| `tempo.bayar_sebagian` | `false` | Pelunasan wajib sebesar seluruh sisa (fase-2 E-4) | owner, setelah TP-02 |
| env `TEMPO_TTL_INSTRUKSI_MENIT` | teknis | Masa berlaku QR/VA pelunasan (bukan angka bisnis) | Joseph (env) |
| env `TEMPO_PENGINGAT_HARI` | teknis, mis. daftar hari sebelum jatuh tempo | Hari pengingat in-app (E-5 "diatur env") | Joseph (env) |
| env `TEMPO_UNDANGAN_BERLAKU_JAM` | teknis | Undangan kedaluwarsa | Joseph (env) |

"Tidak sah" = bukan integer positif dalam batas `bigint`. Nilai rusak diperlakukan sama dengan kosong dan dicatat `log_audit KONFIG_TIDAK_SAH` (pola `saldo.koreksi_maks_rp`). Perubahan angka mana pun dicatat `log_admin` dan **tidak berlaku surut**: tagihan yang sudah terbit memakai snapshot `jangka_hari`, dan limit yang sudah disetujui tidak dipotong otomatis. Bila `limit_maks_per_akun_rp` turun di bawah limit akun yang sudah disetujui, limit efektif = `min(limit disetujui, limit_maks)` dan panel menandai akun itu.

### 3.2 `akun_tempo` & mesin status akun

Tabel `akun_tempo` (T-088): `akun_id` PK FK `akun`, `status`, `limit_rp` (bigint NULL, hanya dari keputusan limit DISETUJUI), `pengajuan_limit_id` (FK keputusan terakhir), `versi_perjanjian` (FK dokumen hukum berversi, pola T-017), `diundang_oleh`, `diundang_pada`, `undangan_kedaluwarsa_pada`, `alasan_status`, `versi`. Riwayat status: `riwayat_akun_tempo` append-only.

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

Pencabutan status Mitra/Franchise (C-2, D-1) → trigger/layanan menandai `akun_tempo → DICABUT` di transaksi yang sama. Piutang yang terbuka tetap harus dilunasi dan tetap ditagih.

Akun `DIBEKUKAN` (F-10, `akun.status`) tetap diperlakukan sesuai aturan lama: tidak bisa checkout atau memakai saldo. Pelunasan tempo lewat **gateway** oleh akun beku tetap diterima (uang masuk mengurangi piutang dan bukan kredit saldo). Kelebihannya mengikuti F-10 (`DANA_DITAHAN`). Akun `DIHAPUS` dengan piutang TERBUKA: `anonimkan_akun()` **ditolak** selama ada piutang TERBUKA (pesan "Selesaikan tagihan tempo dulu"), lihat TP-12 dan pertanyaan hukum §10.1.

### 3.3 Kelayakan & undangan (E-1)

Kandidat (dihitung server, `GET /api/admin/tempo/kandidat`):
1. `akun.status = 'AKTIF'`, `jenis_pelanggan IN ('MITRA_GROSIR','FRANCHISE')` dan terverifikasi (T-082/T-084).
2. Jumlah pesanan B2B `LUNAS` yang **selesai terkirim** (bukan dibatalkan/refund penuh) ≥ `tempo.syarat_min_pesanan_lunas`. Definisi "lunas" untuk syarat ini = invoice LUNAS lewat Xendit/saldo dan paket berstatus akhir terkirim (rekomendasi agen, TP-13).
3. Umur status Mitra/Franchise (sejak disetujui) ≥ `tempo.syarat_min_umur_mitra_hari`.
4. Tidak punya `akun_tempo` berstatus `DIUNDANG`/`MENUNGGU_LIMIT`/`AKTIF`/`DIBEKUKAN_TEMPO`/`DITINJAU_PULIH`.
5. Salah satu syarat kosong → daftar kandidat kosong + banner "Syarat riwayat belum diisi pemilik".

Undangan (`POST /api/admin/tempo/undangan`): izin `tempo.undang`, syarat dicek ulang di bawah kunci `akun_tempo` (atau insert dengan `ON CONFLICT` pada PK). Notifikasi in-app ke pembeli. WA hanya setelah template utility disetujui Meta.

Menerima undangan (`POST /api/tempo/undangan/terima`):
- **KYC (F2-28): NIK, foto KTP pemilik usaha, NIB.** Disimpan terenkripsi aplikasi (AES-GCM, kunci dari env `TEMPO_KYC_KUNCI`, rotasi lewat `kunci_versi`), foto di object storage region Indonesia (H12) dengan URL bertanda tangan berumur pendek, ditandai [RAHASIA]/[PII]. Tidak pernah dicatat di log, payload error, atau WA. Akses hanya lewat tombol tercatat (`tempo.kyc_lihat`, TOTP ulang, log_admin dengan alasan; pola AG-06).
- **Bagian KYC hanya dibangun setelah pendapat hukum** (§10.1). Sampai itu T-088 tertahan atau dipecah (TP-11).
- Persetujuan perjanjian tempo **berversi** (teks dari konsultan hukum; mekanisme T-017). Tanpa versi berlaku di DB → tombol terima tidak tampil (`PERJANJIAN_BELUM_ADA`).
- Hasil: `akun_tempo → MENUNGGU_LIMIT`.

### 3.4 Limit empat mata (E-2)

Tabel `pengajuan_limit_tempo` (append-only): `id`, `akun_id`, `limit_rp` (> 0), `alasan`, `diajukan_oleh` (admin), `dibuat_pada`. Tabel `keputusan_limit_tempo` (append-only, UNIQUE per pengajuan): `keputusan` (`DISETUJUI`/`DITOLAK`), `diputus_oleh`, CHECK `diputus_oleh ≠ diajukan_oleh` (trigger, pola 0004), `alasan`.

Aturan:
1. Ajukan: `tempo.limit_ajukan`. `limit_rp ≤ tempo.limit_maks_per_akun_rp`. Bila kosong/0 → 422 `TEMPO_ANGKA_BELUM_DIATUR`. Maks. 1 pengajuan menunggu per akun (UK parsial).
2. Putus: `tempo.limit_setujui`, pemutus ≠ pengaju, kedua admin AKTIF. Batas `limit_maks_per_akun_rp` dicek **ulang** saat disetujui (bisa sudah turun).
3. Plafon: saat disetujui, panel menampilkan Σ limit disetujui semua akun dibanding `tempo.plafon_total_rp` sebagai **peringatan**, bukan penolakan. Pagar keras plafon ada di checkout (§4.1) atas Σ **sisa piutang** (fase-2 E-2 "limit terpakai"). Lihat TP-05.
4. DISETUJUI → `akun_tempo.limit_rp = limit`, `MENUNGGU_LIMIT → AKTIF` (atau tetap AKTIF untuk perubahan). Menurunkan limit di bawah sisa piutang yang sedang terbuka diperbolehkan: tagihan berjalan tidak terpengaruh, dan checkout berikutnya memakai limit baru.
5. Semua aksi: log_admin + log_audit (tanpa nominal di WA, N-11).

### 3.5 Jatuh tempo

- `jatuh_tempo_pada` = **akhir hari** (23:59:59.999 WIB, disimpan sebagai `timestamptz` awal hari berikutnya 00:00 WIB, eksklusif) dari tanggal kalender WIB `tanggal(diterbitkan_pada, Asia/Jakarta) + jangka_hari`. Dihitung oleh `hitungJatuhTempo` di domain, snapshot di `piutang_tempo`. Basis "terbit" mengikuti fase-2 E-3; alternatif "sejak terkirim" ada di TP-03.
- "Lewat jatuh tempo" = `now() ≥ jatuh_tempo_pada` dan `status = 'TERBUKA'`.
- Hari libur tidak menggeser jatuh tempo di E1 (TP-03).
- Aging untuk panel (E.3): hari lewat = `floor((now − jatuh_tempo_pada) / 1 hari) + 1`, dalam kelompok 1–7, 8–30, > 30 hari. Batas kelompok ditetapkan PRD, bukan angka bisnis baru.

---

## 4. E1 — Alur uang

### 4.1 Checkout tempo (E-3)

`POST` checkout B2B yang ada (T-083/T-085) menerima `caraBayar: "TEMPO"`. Opsi hanya muncul di ringkasan dari server bila semua syarat di bawah terpenuhi. Klien tidak pernah mengirim nominal (pembayaran.md §3.1).

Di dalam transaksi penerbitan (urutan kunci §5), server memeriksa:

| # | Syarat | Gagal → |
|---|---|---|
| 1 | `tempo.aktif = true` (dibaca di dalam transaksi) | 404 `FITUR_NONAKTIF` |
| 2 | `tempo.jangka_hari` dan `tempo.plafon_total_rp` sah dan > 0 | 409 `TEMPO_ANGKA_BELUM_DIATUR` |
| 3 | `akun_tempo.status = 'AKTIF'`, `akun.status = 'AKTIF'`, Mitra/Franchise masih terverifikasi | 403 `TEMPO_TIDAK_AKTIF` / `AKUN_DIBEKUKAN` |
| 4 | Tidak ada `piutang_tempo` TERBUKA untuk akun (juga dijaga UK `piutang_tempo_satu_terbuka_uk`) | 409 `TEMPO_TAGIHAN_TERBUKA_ADA` |
| 5 | `total_rp ≤ min(akun_tempo.limit_rp, tempo.limit_maks_per_akun_rp)` | 409 `TEMPO_LIMIT_KURANG` |
| 6 | Σ `sisa_rp` semua piutang TERBUKA + `total_rp` ≤ `tempo.plafon_total_rp` (di bawah kunci advisory `tempo-plafon`) | 409 `TEMPO_PLAFON_PENUH` (pesan pembeli: "Tempo sedang tidak tersedia, silakan bayar di muka") |
| 7 | `pakai_saldo` = false. Saldo tidak dipakai saat checkout tempo (TP-04) | 422 `SALDO_TIDAK_UNTUK_TEMPO` |
| 8 | Bukan COD (struktural: `metode_bayar` tunggal) | — |
| 9 | Harga, pagar modal, minimum order B2B, stok, slot: **sama persis** dengan checkout B2B bayar di muka | kode error yang sudah ada |
| 10 | `jumlahDisetujuiRp` = total yang dilihat pembeli | 409 `TOTAL_BERUBAH` |

Efek (satu transaksi): insert invoice (`metode_bayar = 'TEMPO'`, `status = 'TEMPO'`, `ttl_menit`/`kedaluwarsa_pada` NULL, `saldo_dipakai_rp = 0`, `sisa_bayar_rp = total_rp`; kolom `sisa_bayar_rp` **tidak** dipakai sebagai sisa piutang, karena kebenarannya ada di `piutang_tempo.sisa_rp`), baris & snapshot (K-15), reservasi stok, jurnal `TERBIT`, promo (urutan T-032). Setelah commit: sapuan picking individu (`pesanan-individu-siap.ts`) memperlakukan `TEMPO` seperti `LUNAS` (**Temuan K-4**). Pembeli melihat "Tagihan tempo · jatuh tempo {tanggal}".

Idempotensi checkout mengikuti kunci yang sudah ada di jalur individu (advisory `(akun, kunci)`). Ketuk ganda → hasil yang sama. Karena UK satu-terbuka, invoice tempo kedua tidak mungkin terbit.

### 4.2 Membuat instruksi pelunasan (QRIS/VA)

`POST /api/tempo/tagihan/:invoiceId/bayar { metode: "QRIS"|"VA", kanal? }`:
- Pemilik = `pembayar_akun_id` sesi (lintas akun → 404). Piutang `TERBUKA`. Tinjauan `TEMPO_PEMBAYARAN_DITAHAN` terbuka atas tagihan ini → 409 `PEMBAYARAN_DITINJAU` (pola WH-05).
- Nominal = `piutang_tempo.sisa_rp` dibaca di bawah kunci. Bila `tempo.bayar_sebagian = true`, pembeli boleh mengirim `jumlahRp` dengan `minimum kanal (K-50) ≤ jumlahRp ≤ sisa`. Bila false, `jumlahRp` diabaikan dan nominal = sisa.
- Insert `pembayaran` (`tujuan = 'PIUTANG_TEMPO'`, `MENUNGGU`, `kunci_idempotensi = bayar:{invoice_id}:{n}`, `kedaluwarsa_pada = now + TEMPO_TTL_INSTRUKSI_MENIT`). UK `pembayaran_satu_hidup_uk` menjamin maks. 1 `MENUNGGU`, dan permintaan ganda mengembalikan instruksi yang sama. Commit, lalu `buatPembayaran` Xendit di luar transaksi dengan `external_id = pembayaran.id` (pembayaran.md §5.1 langkah 3–4, FP-01). VA closed amount, nama VA = merchant NEKAT (§5.3).
- Sisa berubah setelah instruksi dibuat (refund baris masuk) → instruksi lama **tidak** dibatalkan otomatis. Bila dibayar, kelebihannya ke saldo (§4.3). FE menampilkan "Nominal tagihan berubah, buat instruksi baru" dan tombol ganti instruksi (alur "ganti metode" §4.2 pembayaran.md).

### 4.3 Webhook & penerapan ke piutang (W6 tempo)

W1–W5b tidak berubah (token, parse, cari `pembayaran`, GET Xendit memakai ID dari DB, bandingkan nominal & status, dedupe `webhook_event`). Di W6, **sebelum** tabel keputusan §6.2 pembayaran.md:

```
jika pembayaran.tujuan = 'PIUTANG_TEMPO'  → penanganPiutang(pembayaran, hasilGet)
selain itu                                → alur lama (§6.2) tanpa perubahan
```

`penanganPiutang` (satu transaksi, urutan §5):

| Status GET | Kondisi di dalam kunci | Hasil | `webhook_proses.hasil` |
|---|---|---|---|
| PAID, nominal cocok | pembayaran ∈ {MENUNGGU, KEDALUWARSA, GAGAL}; piutang TERBUKA; tidak ada tinjauan terbuka | pembayaran → `DITERIMA_TEMPO` (isi `paid_at_gateway`, `webhook_diterima_pada`). Jurnal `BAYAR_GATEWAY`: `kePiutang = min(jumlah, sisa)`, `keSaldo = jumlah − kePiutang`. Bila `keSaldo > 0` → `ledger_saldo KELEBIHAN_TEMPO` kunci `kelebihan-tempo:{pembayaran_id}` (+ `dapat_dicairkan_sejak` K-34, TP-08). Sisa 0 → piutang LUNAS, invoice LUNAS, `akun_tempo DIBEKUKAN_TEMPO → DITINJAU_PULIH` | DIPROSES |
| PAID, nominal cocok | piutang **LUNAS** (dilunasi jalur lain lebih dulu) | seperti baris atas dengan `kePiutang = 0`, seluruh nominal → saldo `KELEBIHAN_TEMPO` | DIPROSES |
| PAID, nominal cocok | piutang **DIHAPUSBUKUKAN** | pembayaran → `DITERIMA_TEMPO`. Jurnal `TAMPUNG` (seluruh nominal). Tinjauan `TEMPO_PEMBAYARAN_DITAHAN` + alert. **Tidak** otomatis ke saldo (§4.6) | DIPROSES |
| PAID, nominal cocok | akun pembayar DIBEKUKAN (F-10) / DIHAPUS dan ada `keSaldo > 0` | Bagian piutang diterapkan. Bagian saldo → jurnal `TAMPUNG` untuk bagian itu + tinjauan `DANA_DITAHAN` (pola F-10/L-02) | DIPROSES |
| PAID | pembayaran sudah `DITERIMA_TEMPO` | no-op (kunci jurnal + update bersyarat) | DUPLIKAT |
| PAID, nominal beda (W5) | — | pembayaran → `NOMINAL_TIDAK_COCOK` (alur lama) + tinjauan. Tidak ada jurnal sampai diputus (§4.6) | NOMINAL_TIDAK_COCOK |
| EXPIRED / FAILED | pembayaran MENUNGGU | pembayaran → KEDALUWARSA / GAGAL; piutang tidak berubah | DIPROSES |

Aturan penting:
- **Tidak ada "terlambat" untuk pelunasan tempo.** PAID setelah `pembayaran.kedaluwarsa_pada` atau setelah `jatuh_tempo_pada` tetap mengurangi piutang. Tujuan uang adalah melunasi utang, bukan membeli slot. Status `LUNAS_TERLAMBAT` tidak pernah dipakai untuk `tujuan = 'PIUTANG_TEMPO'` (trigger §2.4).
- Basis waktu ekonomi = `paid_at` dari GET (F-11). Pembeli yang membayar tepat sebelum jatuh tempo tetapi webhook datang sesudahnya **tidak** dibekukan: J-22 memeriksa pembayaran `MENUNGGU` yang `paid_at`-nya sudah ada di GET sebelum membekukan (§7.1).
- Urutan acak: EXPIRED datang sebelum PAID → GET mengembalikan PAID → diproses sebagai PAID (pembayaran.md §6.4).
- Dua pelunasan bersamaan (QR lama terbayar + bayar saldo): keduanya serial di bawah kunci invoice. Yang kedua menemukan sisa lebih kecil atau 0, sehingga kelebihannya ke saldo. Uang tidak pernah hilang atau terhitung ganda.
- **Mode fallback aman:** bila kode tempo belum ter-deploy di worker tetapi baris `tujuan = 'PIUTANG_TEMPO'` ada, alur lama akan mencoba `LUNAS_TERLAMBAT`. Trigger §2.4 menolaknya, transaksi rollback, dan respons `5xx` membuat Xendit mengulang. Ini terlihat sebagai alert webhook, dan uang tetap di Xendit. Hal ini disengaja: lebih baik tertunda daripada salah catat.

### 4.4 Pelunasan dengan saldo

`POST /api/tempo/tagihan/:invoiceId/bayar-saldo { jumlahDisetujuiRp }` + header `Idempotency-Key` (UUID dari klien per tindakan konfirmasi, disimpan di `permintaan_pelunasan_tempo(id, invoice_id, akun_id, jumlah_rp)` UNIQUE `id`):
- Akun `AKTIF` (beku → 403, pola C16-01). Piutang TERBUKA.
- `tempo.bayar_sebagian = false`: `jumlahDisetujuiRp` wajib = sisa (beda → 409 `TOTAL_BERUBAH`), dan saldo wajib ≥ sisa (kurang → 409 `SALDO_KURANG`). Kombinasi "sebagian saldo + sebagian VA" **tidak** tersedia di mode ini, karena itu sama dengan pelunasan sebagian (fase-2 E-4). Pola ini sama dengan `bayar-saldo` T-065 §3.
- `tempo.bayar_sebagian = true`: `0 < jumlah ≤ min(sisa, saldo)`.
- Satu transaksi: `ledger_saldo PAKAI_TEMPO` (−jumlah) kunci `debit-tempo:{permintaan_id}`, jurnal `BAYAR_SALDO` kunci `piutang-saldo:{permintaan_id}` dengan `kunci_ledger_saldo` = kunci debit. Sisa 0 → piutang & invoice LUNAS, pembayaran `MENUNGGU` lain atas tagihan → KEDALUWARSA + outbox `BATAL_PEMBAYARAN_XENDIT`. QR yang tetap terbayar sesudahnya masuk ke §4.3 baris "piutang LUNAS", yaitu ke saldo.
- Permintaan diulang dengan `Idempotency-Key` sama → hasil yang sama. Kunci yang sama dengan isi berbeda → 409 `KUNCI_BENTROK`.

### 4.5 Pelunasan sebagian

Fase-2 E-4 menyatakan "Pelunasan sebagian tidak tersedia di E1", sedangkan brief T-086 meminta pelunasan sebagian dicakup. Spec ini **mendukung sebagian secara struktural** dan **mematikannya secara bawaan**:
- Ledger, `piutang_tempo.sisa_rp`, `DITERIMA_TEMPO` berulang, dan jurnal `PENGURANGAN` sudah menangani sisa yang turun bertahap. Ini **wajib** ada bahkan saat flag mati, karena refund baris (K-29) dan kelebihan instruksi lama sudah menghasilkan pengurangan sebagian.
- Yang dikendalikan `tempo.bayar_sebagian` hanya **pilihan pembeli** untuk membayar kurang dari sisa (§4.2, §4.4). Bawaan `false`. Menyalakannya butuh keputusan TP-02.
- Pelunasan sebagian **tidak** menghapus status lewat jatuh tempo. Selama sisa > 0, akun tetap `DIBEKUKAN_TEMPO`.

### 4.6 Pembayaran yang tidak boleh diterapkan otomatis

Tinjauan `TEMPO_PEMBAYARAN_DITAHAN` (uang di `TAMPUNGAN_TINJAUAN`) dan `NOMINAL_TIDAK_COCOK` atas pembayaran tempo diputus lewat pola T-065: admin A mengajukan, owner B (≠ A) memutus, TOTP ulang, `versiSebelum`. Tindakan (`pengajuan_tinjauan.tindakan` diperluas):

| Tindakan | Untuk | Efek saat DISETUJUI |
|---|---|---|
| `TERAPKAN_KE_PIUTANG` | `TAMPUNG` saat piutang masih TERBUKA (mis. akun beku kini AKTIF), atau `NOMINAL_TIDAK_COCOK` dengan nominal capture dari GET | Jurnal `LEPAS_TAMPUNGAN` (atau `BAYAR_GATEWAY` dengan nominal GET): ke piutang ≤ sisa, lebihnya ke saldo |
| `PEMULIHAN` | Piutang DIHAPUSBUKUKAN | Jurnal `LEPAS_TAMPUNGAN` → `PEMULIHAN_HAPUS_BUKU`. Piutang & invoice tidak berubah |
| `KEMBALIKAN_KE_SALDO` | Semua kasus, akun AKTIF | Jurnal `LEPAS_TAMPUNGAN` → `SALDO_PELANGGAN` + `ledger_saldo KELEBIHAN_TEMPO` kunci `kelebihan-tempo:{pembayaran_id}` |

T-065 `TERIMA_NOMINAL` / `KEMBALIKAN_KE_SALDO` lama **menolak** pembayaran `tujuan = 'PIUTANG_TEMPO'` (409 `BUKAN_TAGIHAN_BIASA`, **Temuan K-6**).

### 4.7 Jatuh tempo, pengingat, pembekuan (E-5)

Lihat J-22 di §7.1. Ringkas:
- Pengingat in-app pada hari-hari `TEMPO_PENGINGAT_HARI` sebelum jatuh tempo dan pada hari H. Kunci outbox `tempo-ingat:{invoice_id}:{hari}`. WA hanya setelah template utility Meta disetujui. Isi WA tanpa nominal bila dikirim ke owner (N-11). Ke pembeli boleh nominal miliknya sendiri, sesuai template yang disetujui.
- Lewat jatuh tempo: `akun_tempo AKTIF → DIBEKUKAN_TEMPO`, tinjauan `TEMPO_LEWAT` (UNIQUE per invoice), notifikasi pembeli "Tagihan tempo lewat jatuh tempo. Pesanan usaha baru ditahan sampai lunas."
- Blokir: checkout B2B (tempo maupun bayar di muka) membaca `akun_tempo` FOR SHARE dan menolak 403 `TEMPO_DIBEKUKAN`. Rute pelunasan §4.2/§4.4 tetap terbuka.
- Tombol mati: `tempo.aktif = false` menghentikan penerbitan baru seketika (dibaca di dalam transaksi checkout dan fungsi posting `TERBIT`). Pelunasan, pengingat, pembekuan, rekonsiliasi, dan panel **tetap jalan**.

### 4.8 Penagihan & hapus buku (proses admin)

- **Penagihan dilakukan manual oleh owner/admin di luar aplikasi** (F2-27). Aplikasi hanya mencatat: `catatan_penagihan` append-only (`invoice_id`, `admin_id`, `waktu`, `kanal` ∈ {TELEPON, KUNJUNGAN, WA_MANUAL, LAINNYA}, `hasil` ∈ {JANJI_BAYAR, TIDAK_TERHUBUNG, MENOLAK, LAINNYA}, `tanggal_janji?`, `catatan` 3–500 tanpa PII pihak ketiga). Aplikasi tidak mengirim pesan penagihan otomatis.
- **Hapus buku:** `pengajuan_hapus_buku` (owner A, alasan wajib, `versiSebelum` piutang) → `keputusan_hapus_buku` (owner B ≠ A, TOTP ulang). DISETUJUI → jurnal `HAPUS_BUKU` seluruh sisa (tidak ada hapus buku sebagian di E1), piutang `DIHAPUSBUKUKAN`, invoice tetap `TEMPO`, `akun_tempo → DICABUT`. **Tidak menyentuh saldo** (E-5). Saldo positif milik akun tidak otomatis dipotong (lihat pertanyaan hak jumpa utang §10.2).
- Syarat ajukan: piutang TERBUKA dan lewat jatuh tempo. Bila hanya ada satu owner, empat mata owner tidak bisa dipenuhi → TP-09.
- Setelah hapus buku, pembayaran yang masuk → §4.6 (`PEMULIHAN` atau `KEMBALIKAN_KE_SALDO`).

---

## 5. Urutan kunci (tambahan untuk `pembayaran.md` §3 butir 5)

T-087 menambahkan paragraf **"Posisi tempo (T-087/T-088)"** ke `docs/flow/pembayaran.md` §3 butir 5 dengan isi berikut. Prinsipnya: kunci tempo berada **setelah `akun` (FOR SHARE) dan `status_cod`, sebelum `akun_saldo`**, karena status tempo dibaca seperti status akun, dan ledger saldo tetap paling akhir.

```
… invoice → pembayaran → [antrean_tinjauan → pengajuan_*] → admin (FOR SHARE) → akun (FOR SHARE)
  → [status_cod] → advisory `tempo-plafon` (HANYA checkout tempo & persetujuan limit)
  → akun_tempo (FOR SHARE: checkout B2B bayar di muka; FOR UPDATE: semua penulis tempo)
  → piutang_tempo (FOR UPDATE, via fungsi posting; jurnal/entri = daun, insert saja)
  → akun_saldo (terakhir)
```

| Transaksi | Urutan |
|---|---|
| Checkout tempo (E-3) | urutan pesanan individu yang ada (advisory `(akun, kunci)` → alamat → slot → zona → gudang → stok → modal) → insert invoice → [promo] → `akun` FOR SHARE → advisory `tempo-plafon` → `akun_tempo` FOR UPDATE → baca Σ sisa piutang TERBUKA (tanpa kunci baris; serial karena advisory) → posting `TERBIT` |
| Checkout B2B bayar di muka | … → `akun` FOR SHARE → `akun_tempo` FOR SHARE (cek `DIBEKUKAN_TEMPO`) → `akun_saldo` |
| W6 tempo / job cek | invoice FOR UPDATE → pembayaran FOR UPDATE → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` → [`akun_saldo` bila kelebihan] |
| Bayar saldo tempo | `permintaan_pelunasan_tempo` (insert) → invoice FOR UPDATE → pembayaran MENUNGGU (urut id) → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` → `akun_saldo` |
| Refund atas tagihan tempo (K-29, F-21) | urutan jalur refund yang ada sampai invoice → … → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` → `akun_saldo`. **`kunciLedgerBatch` wajib diperluas** agar mengunci `akun_tempo` + `piutang_tempo` untuk invoice TEMPO di antara `akun` dan `akun_saldo` (**Temuan K-2**) |
| J-22 pembekuan | invoice FOR UPDATE (urut id) → pembayaran MENUNGGU (baca) → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` FOR SHARE → insert tinjauan (daun) |
| Persetujuan limit | `pengajuan_limit_tempo` FOR UPDATE → admin (FOR SHARE, urut id) → `akun` FOR SHARE → advisory `tempo-plafon` → `akun_tempo` FOR UPDATE |
| Hapus buku disetujui | invoice FOR UPDATE → `pengajuan_hapus_buku` FOR UPDATE → admin (FOR SHARE) → `akun` FOR SHARE → `akun_tempo` FOR UPDATE → `piutang_tempo` |
| Putus tinjauan tempo (§4.6) | invoice → pembayaran → `antrean_tinjauan` → `pengajuan_tinjauan` → admin → `akun` → `akun_tempo` → `piutang_tempo` → `akun_saldo` |
| Cabut Mitra/Franchise (C-2/D-1) | jalur cabut yang ada → `akun` FOR SHARE (tidak di-UPDATE oleh tempo) → `akun_tempo` FOR UPDATE |

Aturan tetap:
1. **Tidak ada transaksi tempo yang meng-UPDATE `akun`.** Semua status tempo ada di `akun_tempo`, sehingga larangan "UPDATE akun sambil memegang akun_saldo" (T-021) tidak tersentuh.
2. `akun_tempo` tidak pernah dikunci oleh transaksi yang sudah memegang `akun_saldo`.
3. Advisory `tempo-plafon` hanya diambil dua jalur di atas, selalu setelah `akun` FOR SHARE dan sebelum `akun_tempo`. Ini kunci global yang membuat penerbitan tempo serial. Volume E1 (berbasis undangan) kecil, sehingga ini dapat diterima. Dicatat sebagai batas skala untuk E2.
4. `anonimkan_akun()` yang ditolak karena piutang TERBUKA membaca `piutang_tempo` tanpa kunci baris setelah advisory `anonimkan_akun` (tidak menambah siklus).
5. 40P01/40001 di rute tempo → ulang dengan batas yang sama dengan penerbitan, lalu 503 `TEMPO_SIBUK` sebagai jaring pengaman. Tes kunci TMP-I-40…43 (§12).

---

## 6. Interaksi dengan alur lain

### 6.1 Cut-off grup, kunci harga, selisih

- **E1: tempo hanya untuk jalur pesanan B2B perorangan** (Mitra/Franchise, T-083/T-085). Tagihan grup tidak pernah tempo (CHECK `invoice_tempo_hanya_b2b`). Mitra yang ikut grup konsumen (C-4) membayar di muka seperti anggota biasa.
- Harga tagihan tempo **terkunci saat terbit** (snapshot K-15, P-19). Tidak ada cut-off untuk pesanan B2B perorangan, sehingga tidak ada `SELISIH_HARGA` atas tagihan tempo di E1.
- **Aturan yang berlaku bila kelak (E2) tempo diizinkan untuk grup:** kredit cut-off (`SELISIH_HARGA`, alokasi parsial F-09, A8) atas tagihan tempo **mengurangi piutang lebih dulu** lewat jurnal `PENGURANGAN` dengan kunci `piutang-kurang:{kunci kredit asli}`, dan sisanya baru ke saldo dibatasi `dibayar_rp − kembali_saldo_rp` (F2-26). Selisih **tidak** masuk saldo sementara piutang masih terbuka, karena itu sama dengan memberi kredit dari uang yang belum dibayar. Pagar modal P-23 tetap membatasi nominalnya. Aturan ini dicatat sekarang agar engine cut-off tidak dibangun dengan asumsi "selisih selalu ke saldo".

### 6.2 Refund atas pesanan tempo

Sumber: stok habis per baris setelah terbit (K-29/K-49), slot dibatalkan (F-21), keluhan disetujui (F-24, bila spec keluhan ada), ongkir dibatalkan.

Algoritma (`rencanaPengurangan`, di bawah kunci §5, nominal `R` dari engine-harga §5 seperti biasa):

```
O = piutang.sisa_rp ; P = piutang.dibayar_rp ; S = piutang.kembali_saldo_rp
kePiutang = min(R, O)
keSaldo   = min(R − kePiutang, P − S)
ditahan   = R − kePiutang − keSaldo          // > 0 hanya bila data tidak konsisten
```

- Status piutang `TERBUKA` atau `LUNAS`: jurnal `PENGURANGAN` (`kePiutang` ke `PIUTANG_TEMPO`, `keSaldo` ke `SALDO_PELANGGAN`) + bila `keSaldo > 0`, `ledger_saldo REFUND` dengan **jenis dan kunci asli** (mis. `refund:{baris}:STOK_HABIS`). Kunci asli menjamin tidak ada refund ganda lintas jalur.
- `ditahan > 0` → rollback bagian itu, tinjauan `TEMPO_REFUND_DITAHAN` + alert. Secara aritmetika tidak boleh terjadi karena Σ R ≤ total, dan sinyal ini berarti ada bug.
- Status `DIHAPUSBUKUKAN`: **tidak ada efek otomatis.** Tinjauan `TEMPO_REFUND_DITAHAN` (owner memutus, karena pembeli tidak pernah membayar bagian itu, tetapi barang juga tidak dikirim).
- **Temuan K-3:** `kredit()` di `ledger-saldo.ts` menolak invoice selain `LUNAS` (`INVOICE_TIDAK_SESUAI`). Jalur refund yang ada (job, pembatalan baris) akan **rollback** bila bertemu invoice TEMPO. T-088 wajib: (a) mengalihkan invoice `metode_bayar = 'TEMPO'` ke PIU sebelum `kredit()`, dan (b) memperluas pagar `kredit()` untuk invoice TEMPO: hanya bila dipanggil dari PIU dengan `kunci_ledger_saldo` berpasangan, dan Σ ≤ `dibayar_rp − kembali_saldo_rp`. Untuk invoice tempo yang sudah `LUNAS`, pagar lama (Σ ≤ `total_rp`) tetap berlaku ditambah pagar `dibayar`.
- Refund yang membuat sisa 0 → piutang `LUNAS`, invoice `LUNAS` (konsisten dengan K-45: invoice LUNAS tetap LUNAS walau seluruhnya dikembalikan). Bila akun `DIBEKUKAN_TEMPO` → `DITINJAU_PULIH`.

### 6.3 Slot dibatalkan

- Slot batal (F-21) dengan pilihan "pindah slot": tagihan tempo ikut pindah tanpa perubahan nominal dan **tanpa perubahan jatuh tempo** (basis terbit, TP-03). Panel menandai "slot dipindah" agar owner bisa menunda penagihan secara manual.
- Pilihan "batal": refund seluruh baris lewat §6.2. Bila belum ada pembayaran, piutang turun ke 0 → LUNAS, tanpa saldo.
- Slot batal setelah tagihan lewat jatuh tempo: pembekuan tetap sampai sisa 0.

### 6.4 COD

- Tempo dan COD saling eksklusif secara struktural (`invoice.metode_bayar` tunggal) dan B2B tidak COD (F2-18).
- Ledger piutang **tidak** dipakai untuk selisih tunai COD (AC-02). AC-02 butuh keputusan dan task sendiri. Fungsi posting menolak invoice yang bukan `metode_bayar = 'TEMPO'`.
- Pesanan tempo tidak dihitung di KPI COD mingguan (T-042), karena KPI COD hanya untuk pesanan individu konsumen. Bila T-042 menghitung semua pesanan individu, T-088 menambahkan filter (**Temuan K-7**, diverifikasi di `kpi-cod.ts`).

### 6.5 Promo, biaya admin, ongkir, PPN

- Sama persis dengan pesanan B2B bayar di muka. Pemakaian promo dianggap terpakai saat terbit (`status = 'TEMPO'` diperlakukan seperti `LUNAS` oleh trigger status 0013, **Temuan K-5**).
- PPN: nota mencantumkan rincian PPN seperti pesanan B2B biasa (F2-24). Kapan PPN terutang untuk penjualan tempo adalah pertanyaan konsultan pajak (§10.3), bukan perilaku aplikasi.

---

## 7. Job & rekonsiliasi

### 7.1 J-22 — Jatuh tempo & pengingat (`job_run` kunci `tempo-jatuh:{tanggal WIB}`)

Jadwal teknis: harian setelah tengah malam WIB, ditambah sapuan berkala (env) sebagai pengaman. Idempoten per invoice.

1. Kandidat: `piutang_tempo` TERBUKA dengan `jatuh_tempo_pada ≤ now()` dan `akun_tempo.status = 'AKTIF'`.
2. Per kandidat: jika ada pembayaran `MENUNGGU` atas tagihan itu, jalankan `cek:{pembayaran_id}` (GET) lebih dulu. PAID → §4.3, dan kandidat dievaluasi ulang.
3. Masih TERBUKA → transaksi J-22 (§5): `AKTIF → DIBEKUKAN_TEMPO` (update bersyarat), `riwayat_akun_tempo`, tinjauan `TEMPO_LEWAT` (`ON CONFLICT DO NOTHING`), notifikasi.
4. Pengingat: piutang TERBUKA dengan `tanggal(jatuh_tempo) − hari ∈ TEMPO_PENGINGAT_HARI` → outbox kunci `tempo-ingat:{invoice_id}:{hari}`.
5. `DITINJAU_PULIH` lebih dari ambang teknis (env) tanpa keputusan → ingatkan owner (hitungan saja).

### 7.2 J-23 — Rekonsiliasi piutang harian (`job_run` kunci `rekon-piutang:{tanggal WIB}`)

Hanya membaca dan melapor. **Tidak ada koreksi otomatis** (pola `cariSelisihSaldo`). Hasil disimpan di `rekonsiliasi_harian` (jenis baru `PIUTANG`).

| # | Pemeriksaan | Ekspektasi |
|---|---|---|
| R1 | Setiap jurnal: Σ D = Σ K, ≥ 2 entri | 0 pelanggaran |
| R2 | `piutang_tempo.sisa_rp` = Σ D − Σ K entri `PIUTANG_TEMPO` per invoice; `dibayar_rp`, `kembali_saldo_rp` = Σ entri sumbernya | 0 selisih |
| R3 | Status konsisten: `LUNAS ⇔ sisa 0 ∧ tanpa HAPUS_BUKU`; `TERBUKA ⇔ sisa > 0`; invoice `LUNAS ⇔ piutang LUNAS` untuk `metode_bayar = 'TEMPO'` | 0 pelanggaran |
| R4 | Setiap invoice `metode_bayar = 'TEMPO'` punya tepat satu jurnal `TERBIT` = `total_rp`, dan sebaliknya | 0 pelanggaran |
| R5 | Silang ledger: setiap entri `SALDO_PELANGGAN` ↔ satu `ledger_saldo` (kunci, tanda, nominal); setiap `ledger_saldo` `PAKAI_TEMPO`/`KELEBIHAN_TEMPO`/`REFUND` atas invoice TEMPO ↔ satu entri | 0 yatim di kedua sisi |
| R6 | Setiap pembayaran `DITERIMA_TEMPO` punya tepat satu jurnal `BAYAR_GATEWAY`/`TAMPUNG`, dengan D `KLIRING_GATEWAY` = `jumlah_rp`; dan sebaliknya | 0 pelanggaran |
| R7 | Σ D `KLIRING_GATEWAY` per hari WIB (`waktu_ekonomi`) = Σ pembayaran tempo yang dilaporkan Xendit SUCCEEDED pada hari itu. J-12 diperluas agar kandidatnya mencakup `DITERIMA_TEMPO` (**Temuan K-8**). Pencocokan ke payout/settlement Xendit mengikuti mekanisme payout yang ada (bila belum ada, dicatat sebagai celah lintas task) | drift Rp0 |
| R8 | Σ `sisa_rp` TERBUKA ≤ `tempo.plafon_total_rp` (bisa dilanggar bila plafon diturunkan) | peringatan, bukan galat |
| R9 | Piutang lewat jatuh tempo tetapi `akun_tempo` masih `AKTIF` (J-22 terlewat) | 0 |
| R10 | Saldo `TAMPUNGAN_TINJAUAN` per pembayaran > 0 tanpa tinjauan TERBUKA | 0 |

Alert: pelanggaran R1–R7, R9, R10 → tinjauan `REKON_PIUTANG` (satu per tanggal, data = hitungan + ≤ 20 id contoh, tanpa PII) + alert ke kanal operasional. R8 → peringatan panel. WA ke owner hanya hitungan, tanpa nominal (N-11). Contoh baris laporan panel (nominal hanya di panel ber-TOTP): "Piutang 29 Des: terbuka 4 tagihan; Σ sisa = Σ buku besar, drift Rp0; kliring vs Xendit drift Rp0".

---

## 8. API

Semua rute tempo (kecuali pelunasan atas tagihan yang sudah ada) mengembalikan 404 `FITUR_NONAKTIF` saat `tempo.aktif = false`. Rute pembeli: sesi OTP, `akun_id` dari sesi, CSRF, IDOR lintas akun → 404, `bekuBolehBaca` untuk GET (C16-01). Rute admin: lihat §1.

### 8.1 Pembeli

| Metode & rute | Isi | Hasil / galat |
|---|---|---|
| `GET /api/tempo/saya` | — | `{ status, limitRp?, limitTersediaRp?, tagihanTerbuka?: {invoiceId, sisaRp, jatuhTempoPada, lewat}, undangan?: {berlakuSampai, versiPerjanjian} }` |
| `POST /api/tempo/undangan/terima` | multipart: NIK, foto KTP, NIB, `versiPerjanjianId` | 200 `MENUNGGU_LIMIT` · 409 `UNDANGAN_TIDAK_BERLAKU` · 409 `PERJANJIAN_BERUBAH` · 422 validasi · 404 `FITUR_NONAKTIF` |
| `POST /api/tempo/undangan/tolak` | — | 200 |
| Checkout B2B (rute T-083) | `caraBayar: "TEMPO"`, `jumlahDisetujuiRp` | 201 invoice TEMPO · §4.1 |
| `GET /api/tempo/tagihan/:invoiceId` | — | `{ pokokRp, sisaRp, dibayarRp, jatuhTempoPada, status, riwayat: [{waktu, jenisTampil, jumlahRp}] , pembayaranHidup? }` |
| `POST /api/tempo/tagihan/:invoiceId/bayar` | `{ metode, kanal?, jumlahRp? }` | 200 instruksi · 409 `PIUTANG_TIDAK_TERBUKA` / `PEMBAYARAN_DITINJAU` · 422 `NOMINAL_DI_BAWAH_MINIMUM` |
| `POST /api/tempo/tagihan/:invoiceId/bayar-saldo` | `Idempotency-Key`, `{ jumlahDisetujuiRp }` | 200 · 409 `TOTAL_BERUBAH` / `SALDO_KURANG` / `KUNCI_BENTROK` · 403 `AKUN_DIBEKUKAN` |

Pelunasan (`/bayar`, `/bayar-saldo`, GET tagihan) **tetap tersedia** saat `tempo.aktif = false` (E-5).

### 8.2 Admin

| Metode & rute | Izin | Catatan |
|---|---|---|
| `GET /api/admin/tempo/ringkasan` | `laporan.keuangan` + TOTP ulang | Aging, Σ sisa vs plafon, limit disetujui vs plafon, status gerbang |
| `GET /api/admin/tempo/kandidat` | `tempo.undang` | §3.3 |
| `POST /api/admin/tempo/undangan` · `…/undangan/:akunId/batal` | `tempo.undang` | — |
| `POST /api/admin/tempo/akun/:akunId/limit` | `tempo.limit_ajukan` | `{ limitRp, alasan, versiSebelum }` |
| `POST /api/admin/tempo/limit/:pengajuanId/putuskan` | `tempo.limit_setujui` | `{ keputusan, alasan, totp }`; pemutus ≠ pengaju → 409 `EMPAT_MATA` |
| `POST /api/admin/tempo/akun/:akunId/cabut` · `…/pulihkan` | `tempo.cabut` / `tempo.pulihkan` | alasan wajib |
| `GET /api/admin/tempo/piutang?status&aging&cursor` | `laporan.keuangan` + TOTP ulang | Daftar tagihan tempo |
| `GET /api/admin/tempo/piutang/:invoiceId` | `laporan.keuangan` + TOTP ulang | Jurnal lengkap, catatan penagihan |
| `POST /api/admin/tempo/piutang/:invoiceId/penagihan` | `tempo.penagihan` | §4.8 |
| `POST /api/admin/tempo/piutang/:invoiceId/hapus-buku` · `/hapus-buku/:id/putuskan` | `tempo.hapus_buku_ajukan` / `_setujui` | empat mata owner |
| `POST /api/admin/tinjauan/:id/tempo` · `/tempo/putuskan` | `grup.lihat`+ajukan / `tempo.tinjauan_putus` | §4.6 |
| `POST /api/admin/tempo/kyc/:akunId/lihat` | `tempo.kyc_lihat` + TOTP ulang | URL bertanda tangan berumur pendek; log_admin + alasan |
| `GET /api/admin/tempo/ekspor?dari&sampai` | `laporan.keuangan` + TOTP ulang | CSV jurnal (tanpa PII KYC), untuk Finance Tracker |
| `POST /api/admin/konfigurasi/tempo-aktif` | `tempo.aktifkan` + TOTP ulang | §10.5. Mematikan: owner atau admin, tanpa atestasi |

---

## 9. UI (untuk T-088; rinci visual oleh UX Architect / UI Designer)

### 9.1 Pembeli (Mitra/Franchise, Bahasa Indonesia)

| Keadaan | Tampilan |
|---|---|
| Flag mati / bukan Mitra | Tidak ada apa pun tentang tempo |
| `DIUNDANG` | Kartu "Kamu diundang memakai Bayar Tempo" → formulir KYC + perjanjian (teks hukum berversi) |
| `MENUNGGU_LIMIT` | "Pengajuan sedang ditinjau" |
| `AKTIF`, tanpa tagihan | Di checkout B2B: opsi "Bayar tempo · jatuh tempo {tanggal}" dengan limit tersedia. Bila tidak memenuhi syarat, opsi tampil nonaktif dengan alasan singkat ("Melebihi limit tempo", "Tempo sedang tidak tersedia") |
| `AKTIF`, tagihan terbuka | Opsi tempo nonaktif ("Lunasi tagihan tempo sebelumnya dulu"). Halaman "Tagihan tempo": sisa, jatuh tempo, hitung hari, tombol "Bayar sekarang" (QRIS/VA/saldo) |
| Mendekati jatuh tempo | Banner kuning di beranda & halaman tagihan |
| `DIBEKUKAN_TEMPO` | Banner merah "Tagihan tempo lewat jatuh tempo. Pesanan usaha ditahan sampai lunas." Checkout B2B nonaktif, tombol bayar menonjol |
| `DITINJAU_PULIH` | "Tagihan lunas. Tempo akan dibuka kembali setelah ditinjau." Pesanan B2B bayar di muka sudah bisa |
| Instruksi lama, nominal berubah | "Nominal tagihan berubah. Buat instruksi baru." |
| Kelebihan bayar | Riwayat Poin NEKAT: "Kelebihan bayar tempo · +Rp{n}" |

Harga di kartu produk dan detail **tidak berubah** karena tempo (aturan harga CLAUDE.md). Tidak ada label "lebih mahal/murah dengan tempo".

### 9.2 Panel admin

Menu "Tempo" (tampil untuk peran berizin; nominal hanya setelah TOTP ulang):

| Tab | Isi & keadaan |
|---|---|
| Gerbang | Daftar 5 syarat §E.4 + status angka F2-29. Tombol "Nyalakan tempo" **nonaktif** sampai semua syarat dicentang owner dan angka sah. Tombol "Matikan tempo" selalu aktif |
| Kandidat | Daftar layak + alasan tidak layak. Kosong + banner bila syarat riwayat belum diisi |
| Akun tempo | Filter per status, limit, limit efektif (ditandai bila dipotong batas maks), riwayat |
| Pengajuan limit | Menunggu / diputus. Tombol setujui disembunyikan untuk pengaju sendiri |
| Piutang | Aging 1–7 / 8–30 / > 30, Σ sisa vs plafon (bar), detail jurnal, catatan penagihan, tombol hapus buku (owner) |
| Tinjauan | `TEMPO_LEWAT`, `TEMPO_PEMBAYARAN_DITAHAN`, `TEMPO_REFUND_DITAHAN`, `REKON_PIUTANG` |

Keadaan kosong wajib: "Angka tempo belum diisi pemilik, tempo tidak tersedia" (bila F2-29 kosong).

---

## 10. Daftar periksa hukum & arus kas sebelum E1 dinyalakan

Bagian ini berisi **pertanyaan**, bukan nasihat hukum, pajak, atau keuangan. Jawaban datang dari konsultan hukum, konsultan pajak, dan Finance Tracker, lalu diputuskan pemilik. Setiap butir dicentang di tab Gerbang (§10.5) dengan rujukan dokumen jawaban.

### 10.1 Status hukum kredit & OJK

1. Apakah penjualan barang oleh NEKAT sendiri kepada pelaku usaha, dengan pembayaran tertunda, tanpa bunga, biaya, atau denda, tergolong **kredit dagang (trade credit)** biasa, atau termasuk kegiatan pembiayaan/"paylater" yang memerlukan izin atau pendaftaran di **OJK**?
2. Apakah jawabannya berubah bila pembeli adalah **perorangan pemilik warung tanpa badan usaha** (bukan PT/CV), atau bila ada batas nilai, jangka waktu, atau frekuensi tertentu?
3. Apakah ada kewajiban pelaporan (mis. SLIK) atau larangan bagi pihak non-lembaga jasa keuangan yang memberi tempo berulang kepada banyak pembeli?
4. Apakah warung sebagai pembeli dilindungi **UU Perlindungan Konsumen** (sebagai konsumen akhir atau bukan), dan apa konsekuensinya terhadap isi perjanjian dan cara penagihan?
5. Apa batas cara penagihan yang boleh dilakukan owner/admin (waktu, kanal, menghubungi pihak lain, kunjungan), dan apa yang wajib dicatat?
6. Bila kelak ada biaya keterlambatan atau bunga (E2), apa yang berubah secara hukum? (Bukan untuk E1; dicatat agar E1 tidak membuat janji yang menutup opsi.)

### 10.2 Perjanjian tempo (teks dari konsultan)

1. Siapa para pihak: akun pengguna, badan usaha, atau pemilik usaha secara pribadi? Apakah dibutuhkan jaminan pribadi pemilik usaha?
2. Bagaimana limit, cara hitung jatuh tempo (§3.5), dan perubahan limit dinyatakan? Apakah perubahan angka oleh NEKAT butuh persetujuan ulang pembeli?
3. Apakah perjanjian memberi NEKAT hak **jumpa utang (set-off)**: refund/kredit atas tagihan tempo mengurangi piutang lebih dulu (F2-26), dan apakah saldo Poin NEKAT boleh dipotong untuk piutang lewat jatuh tempo tanpa tindakan pembeli? (Desain E1 **tidak** memotong saldo otomatis. Saldo dipakai hanya atas tindakan pembeli, §4.4.)
4. Apa konsekuensi lewat jatuh tempo yang boleh dicantumkan: penahanan pesanan B2B (F2-27), pencabutan tempo, penagihan?
5. Bagaimana pembeli diberi tahu dan menyetujui versi baru perjanjian (mekanisme berversi T-017)? Apakah persetujuan elektronik di aplikasi cukup, atau perlu tanda tangan elektronik tersertifikasi / e-meterai?
6. Hukum yang berlaku, penyelesaian sengketa, dan domisili?
7. Apa yang terjadi bila pembeli meminta hapus akun saat masih ada piutang (TP-12)?

### 10.3 KYC, data pribadi, pajak

1. Apa dasar pemrosesan yang sah menurut **UU PDP** untuk NIK, foto KTP, dan NIB, dan apakah data ini memang perlu (prinsip minimasi)?
2. Berapa lama data KYC boleh/wajib disimpan setelah tempo dicabut atau lunas, dan bagaimana menghapusnya (F2-35)?
3. Siapa yang boleh melihat data KYC, dan apakah tombol tercatat (AG-06) + TOTP cukup sebagai kontrol akses?
4. Apakah verifikasi NIB lewat OSS secara manual cukup? Apakah verifikasi NIK ke Dukcapil diperlukan atau diperbolehkan untuk tujuan ini?
5. Apakah dibutuhkan Penilaian Dampak Pelindungan Data Pribadi (DPIA) sebelum fitur dibuka?
6. (Konsultan pajak) Kapan **PPN** terutang atas penjualan tempo: saat penyerahan barang/terbit nota, atau saat pembayaran? Bila saat penyerahan, NEKAT membayar PPN sebelum menerima uang. Ini masukan untuk proyeksi arus kas §10.4.
7. (Konsultan pajak) Syarat agar piutang yang dihapus buku bisa diakui sebagai biaya secara pajak, dan dokumen apa yang harus disimpan aplikasi (catatan penagihan, keputusan hapus buku)?

### 10.4 Proyeksi arus kas (pemilik: Finance Tracker, disetujui owner)

Finance Tracker menyusun proyeksi dengan angka F2-29 terisi, lalu owner menyetujuinya (fase-2 §4.E.4 butir 4). Pertanyaan yang harus dijawab proyeksi:
1. Pada plafon penuh, berapa kas yang tertahan di piutang, dan apakah kas operasional + modal kerja masih cukup untuk membayar pemasok (termasuk sistem Gudang) sesuai termin mereka?
2. Berapa jeda antara pengeluaran (modal barang, ongkir armada, PPN §10.3.6, fee Xendit) dan penerimaan pelunasan + settlement Xendit?
3. Skenario tekanan: berapa kerugian bila sebagian atau **seluruh** plafon gagal bayar, dan apakah usaha tetap berjalan? Pada titik berapa plafon harus diturunkan atau tempo dimatikan (tombol mati)?
4. Apa dampaknya terhadap margin per pesanan, bila ada biaya modal (bunga pinjaman/kas yang tertahan) karena tempo tidak dikenakan biaya (F2-25)?
5. Seberapa sering proyeksi ditinjau ulang setelah E1 berjalan (mis. setiap perubahan plafon), dan metrik apa yang memicu peninjauan (aging > 30 hari, rasio hapus buku)?
6. Siapa yang berwenang mengubah plafon, dan apakah perubahan plafon juga perlu empat mata? (TP-10)

### 10.5 Gerbang aktivasi di aplikasi

`POST /api/admin/konfigurasi/tempo-aktif { aktif: true }` hanya diterima bila:
- owner, TOTP ulang, alasan;
- kelima butir fase-2 §4.E.4 diatestasi owner di tab Gerbang, masing-masing dengan rujukan (nomor dokumen/tanggal) yang disimpan di `log_admin`: (1) `keputusan.md` §2 memuat pengecualian tempo, (2) pendapat hukum §10.1–§10.3, (3) angka F2-29 terisi dan sah (dicek otomatis), (4) proyeksi arus kas §10.4 disetujui, (5) Reality Checker LULUS E1;
- versi perjanjian tempo berlaku ada di DB;
- rekonsiliasi J-23 terakhir bersih.

Aplikasi **tidak bisa** memverifikasi isi keputusan.md atau pendapat hukum. Atestasi adalah catatan tanggung jawab manusia, bukan bukti. Agen tidak pernah memanggil rute ini.

---

## 11. E2 — di luar cakupan

Tidak dibangun dan tidak disiapkan secara khusus di T-087/T-088 (fase-2 §5): penilaian kredit otomatis, kenaikan limit otomatis, cicilan, denda/bunga/biaya tempo, integrasi biro kredit, lebih dari satu tagihan terbuka per akun, tempo untuk pesanan grup, hapus buku sebagian, jurnal pembalik generik, potong saldo otomatis untuk piutang, COD B2B. Desain E0 tidak menutup opsi ini: matriks jurnal bisa ditambah jenis baru (expand-only), dan UK satu-terbuka bisa diganti batas hitungan.

---

## 12. Skenario uji

ID: `TMP-U-xx` (unit domain), `TMP-I-xx` (integrasi PG16 + HTTP), `TMP-E-xx` (E2E Playwright). Kolom "Task" = task yang wajib membuatnya hijau.

### 12.1 Unit (domain)

| ID | Task | Skenario | Ekspektasi |
|---|---|---|---|
| TMP-U-01 | 087 | Matriks pasangan: semua jenis §2.2 valid; pasangan lain | Valid lolos; lainnya `PASANGAN_TIDAK_SAH` |
| TMP-U-02 | 087 | `rencanaPembayaran(sisa, jumlah)`: jumlah < sisa, = sisa, > sisa, sisa 0 | Bagian piutang = min, kelebihan ke saldo, tidak ada nilai negatif |
| TMP-U-03 | 087 | `rencanaPengurangan` dengan O, P, S beragam (properti acak 10.000 kasus) | `kePiutang + keSaldo + ditahan = R`; `keSaldo ≤ P − S`; semua ≥ 0 |
| TMP-U-04 | 087 | `hitungJatuhTempo`: terbit 23:59 WIB, 00:00 WIB, lintas bulan/tahun | Akhir hari WIB ke-N, eksklusif |
| TMP-U-05 | 087 | Penurun kunci deterministik & kanonik (UUID huruf kecil) | Sumber sama → kunci sama |
| TMP-U-06 | 088 | Pembacaan konfigurasi: kosong, "0", negatif, bukan angka, melebihi bigint | Semua → tidak tersedia + `KONFIG_TIDAK_SAH` bila rusak |
| TMP-U-07 | 088 | Kelayakan §3.3 per syarat | Tepat satu alasan per syarat gagal |
| TMP-U-08 | 088 | Aging: hari lewat 0, 1, 7, 8, 30, 31 | Kelompok tepat |

### 12.2 Integrasi E0 (T-087)

| ID | Skenario | Ekspektasi |
|---|---|---|
| TMP-I-01 | Migrasi E0 di atas DB berisi data fixture lama | Sukses; semua tes lama hijau tanpa diubah; `pembayaran.tujuan = 'TAGIHAN'` untuk semua baris lama |
| TMP-I-02 | INSERT/UPDATE/DELETE langsung ke `jurnal_piutang`/`entri_piutang`/`piutang_tempo` sebagai peran aplikasi | Ditolak (hak & trigger) |
| TMP-I-03 | Posting jurnal tidak seimbang (memotong fungsi lewat peran migrasi) | Trigger tertunda menolak saat commit |
| TMP-I-04 | `TERBIT` dengan `tempo.aktif = false` | Ditolak di DB |
| TMP-I-05 | `TERBIT` untuk invoice XENDIT/COD | Ditolak |
| TMP-I-06 | Kunci idempotensi sama, isi sama ×2 paralel | Satu jurnal, kedua panggilan sukses |
| TMP-I-07 | Kunci sama, isi beda | `KUNCI_BENTROK`, rollback |
| TMP-I-08 | Pengurangan yang membuat `sisa_rp < 0` atau `kembali_saldo > dibayar` | CHECK gagal, rollback seluruh transaksi |
| TMP-I-09 | Dua invoice TEMPO TERBUKA untuk akun sama (paralel) | Tepat satu sukses (UK) |
| TMP-I-10 | Entri `SALDO_PELANGGAN` tanpa pasangan `ledger_saldo` | Trigger tertunda menolak |
| TMP-I-11 | `pembayaran.tujuan = 'PIUTANG_TEMPO'` → `LUNAS`/`LUNAS_TERLAMBAT`; `TAGIHAN` → `DITERIMA_TEMPO` | Ditolak trigger |
| TMP-I-12 | Webhook alur lama menerima PAID atas pembayaran `PIUTANG_TEMPO` (kode E1 belum ada) | Rollback, 5xx, uang tidak tercatat ke saldo, alert |
| TMP-I-13 | `cariSelisihPiutang` di DB bersih vs DB dengan proyeksi dimanipulasi (peran migrasi) | Bersih = []; manipulasi terdeteksi R2 |
| TMP-I-14 | Invoice TEMPO tidak tersentuh job TTL J-01 dan tidak muncul di indeks kedaluwarsa | Benar |

### 12.3 Integrasi E1 (T-088)

| ID | Skenario | Ekspektasi |
|---|---|---|
| TMP-I-20 | Semua rute tempo saat flag mati | 404 `FITUR_NONAKTIF`, kecuali pelunasan tagihan yang sudah ada |
| TMP-I-21 | Angka F2-29 kosong satu per satu | Kandidat kosong / pengajuan limit 422 / opsi tempo tidak tampil / plafon → tidak tersedia |
| TMP-I-22 | Undang akun tidak layak / sudah diundang | 409 |
| TMP-I-23 | Terima undangan tanpa versi perjanjian / versi berubah | 409 |
| TMP-I-24 | Ajukan & setujui limit oleh admin yang sama | 409 `EMPAT_MATA`; CHECK DB juga menolak |
| TMP-I-25 | Limit > batas maks saat ajukan; batas turun sebelum persetujuan | 422; persetujuan ditolak |
| TMP-I-26 | Checkout tempo sukses | Invoice TEMPO, jurnal TERBIT = total, piutang TERBUKA, picking tersapu, harga = jalur bayar di muka |
| TMP-I-27 | Checkout tempo kedua saat ada tagihan terbuka; dua checkout paralel | 409 `TEMPO_TAGIHAN_TERBUKA_ADA`; tepat satu sukses |
| TMP-I-28 | Melebihi limit; melebihi plafon; dua akun paralel di batas plafon | 409; tepat yang muat sukses (advisory) |
| TMP-I-29 | `pakai_saldo = true` dengan tempo | 422 |
| TMP-I-30 | Pelunasan VA penuh lewat webhook | `DITERIMA_TEMPO`, jurnal BAYAR_GATEWAY, piutang & invoice LUNAS |
| TMP-I-31 | Webhook PAID ×5 paralel + replay | Satu jurnal, satu efek |
| TMP-I-32 | EXPIRED datang sebelum PAID; PAID setelah instruksi kedaluwarsa; PAID setelah jatuh tempo | Semuanya diterapkan ke piutang |
| TMP-I-33 | Refund baris setelah VA dibuat, lalu VA dibayar penuh | Piutang 0, kelebihan → `KELEBIHAN_TEMPO`, R5 bersih |
| TMP-I-34 | QR terbayar setelah lunas lewat saldo | Seluruh nominal ke saldo |
| TMP-I-35 | Bayar saldo: sukses, `TOTAL_BERUBAH`, `SALDO_KURANG`, akun beku, replay `Idempotency-Key`, kunci sama isi beda | Sesuai §4.4 |
| TMP-I-36 | `bayar_sebagian = true`: dua pelunasan sebagian lalu sisa | Sisa turun bertahap; LUNAS di pelunasan ketiga; lewat jatuh tempo tetap beku sampai sisa 0 |
| TMP-I-37 | Nominal capture ≠ jumlah | NOMINAL_TIDAK_COCOK, tanpa jurnal; putus `TERAPKAN_KE_PIUTANG` empat mata |
| TMP-I-38 | T-065 `TERIMA_NOMINAL` atas pembayaran tempo | 409 `BUKAN_TAGIHAN_BIASA` |
| TMP-I-39 | Refund K-29 pada piutang TERBUKA tanpa pembayaran | Jurnal PENGURANGAN saja, tanpa saldo; job refund tidak rollback (regresi Temuan K-3) |
| TMP-I-40 | Kunci: checkout tempo ∥ webhook pelunasan ∥ J-22 ∥ refund K-29 pada akun yang sama (100 putaran) | Tanpa 40P01; hasil konsisten; R1–R10 bersih |
| TMP-I-41 | Kunci: persetujuan limit ∥ checkout tempo akun lain (advisory plafon) | Tanpa deadlock |
| TMP-I-42 | Kunci: pembekuan akun F-10 (UPDATE akun) ∥ transaksi tempo | Tidak ada siklus (tempo hanya FOR SHARE `akun`) |
| TMP-I-43 | Kunci: `kunciLedgerBatch` dengan campuran invoice XENDIT & TEMPO | Urutan §5 dipatuhi |
| TMP-I-44 | Refund pada piutang LUNAS sebagian dibayar saldo + VA | Ke saldo ≤ dibayar − kembali; pagar kredit() lama tetap |
| TMP-I-45 | Refund pada piutang DIHAPUSBUKUKAN | Tanpa efek uang, tinjauan `TEMPO_REFUND_DITAHAN` |
| TMP-I-46 | J-22: lewat jatuh tempo; ada pembayaran MENUNGGU yang ternyata PAID; dijalankan ×2 | Beku hanya bila masih terbuka; satu tinjauan; idempoten |
| TMP-I-47 | Akun `DIBEKUKAN_TEMPO`: checkout B2B bayar di muka; ikut grup konsumen | 403 `TEMPO_DIBEKUKAN`; grup konsumen sesuai TP-07 |
| TMP-I-48 | Lunas setelah beku → `DITINJAU_PULIH`; pulihkan oleh owner | Status sesuai; checkout tempo hanya setelah pulih |
| TMP-I-49 | Hapus buku: ajukan sebelum jatuh tempo; owner sama; sukses | 409; 409 `EMPAT_MATA`; jurnal HAPUS_BUKU, akun DICABUT, saldo tidak berubah |
| TMP-I-50 | Pembayaran setelah hapus buku | `TAMPUNG` + tinjauan; `PEMULIHAN` / `KEMBALIKAN_KE_SALDO` empat mata |
| TMP-I-51 | Tombol mati saat ada tagihan terbuka | Penerbitan baru ditolak; pelunasan, J-22, J-23 tetap jalan |
| TMP-I-52 | Cabut Mitra saat tempo AKTIF dengan piutang terbuka | `DICABUT`, piutang tetap ditagih & bisa dilunasi |
| TMP-I-53 | Hapus akun dengan piutang TERBUKA | Ditolak dengan pesan; tanpa piutang terbuka → normal |
| TMP-I-54 | IDOR: akun lain membaca/membayar tagihan tempo | 404 |
| TMP-I-55 | KYC: data terenkripsi di DB (tidak ada plaintext NIK), tidak ada di log/error; akses KYC tanpa TOTP / tanpa izin | Benar; 403 |
| TMP-I-56 | Aktivasi flag: tanpa atestasi lengkap / angka tidak sah / rekon kotor / bukan owner | Ditolak; mematikan selalu bisa |
| TMP-I-57 | J-23 pada data bersih setelah TMP-I-26…50 | Semua R bersih, drift Rp0 |
| TMP-I-58 | J-12 mencakup `DITERIMA_TEMPO` (Xendit palsu: SUCCEEDED tanpa webhook) | Diterapkan lewat jalur cek, satu jurnal |
| TMP-I-59 | Panel piutang: nominal hanya setelah TOTP ulang; WA laporan tanpa nominal | Benar |

### 12.4 E2E (Playwright, T-088, mode uji dengan `tempo.aktif` dinyalakan fixture)

| ID | Alur |
|---|---|
| TMP-E-01 | Admin mengundang → Mitra mengirim KYC + menyetujui perjanjian → admin A mengajukan limit → owner B menyetujui → Mitra checkout tempo → paket masuk picking |
| TMP-E-02 | Mitra melunasi lewat VA (FakeGateway + webhook) → tagihan lunas → opsi tempo muncul lagi |
| TMP-E-03 | Jam dimajukan melewati jatuh tempo → banner merah, checkout B2B nonaktif → bayar → `DITINJAU_PULIH` → owner memulihkan |
| TMP-E-04 | Stok habis satu baris setelah terbit → sisa tagihan turun → bayar sisa |
| TMP-E-05 | Flag mati: tidak ada jejak tempo di UI pembeli; tagihan lama masih bisa dibayar |
| TMP-E-06 | Panel: tab Gerbang menolak menyalakan sebelum semua syarat dicentang |

---

## 13. Pembagian task (satu PR per task)

### T-087 — Tempo E0: ledger piutang (Payments & Billing Engineer)

- **Isi:** migrasi §2.3–§2.4 (tabel piutang, fungsi posting, trigger tertunda, hak DB, perluasan CHECK `invoice`/`pembayaran`/`ledger_saldo`/`antrean_tinjauan`, `tempo.aktif = false`), domain `piutang/`, repo `ledger-piutang.ts` (posting, baca, `cariSelisihPiutang`), paragraf urutan kunci §5 di `pembayaran.md` §3 butir 5, baris §8.2 baru untuk `PAKAI_TEMPO`/`KELEBIHAN_TEMPO`.
- **Tidak termasuk:** rute, job, UI, `akun_tempo`, KYC.
- **Tes:** TMP-U-01…05, TMP-I-01…14.
- **Gerbang:** Code Reviewer + AI-Generated Code Auditor (hak DB, SECURITY DEFINER). Tidak butuh keputusan pemilik. Bisa dimulai setelah spec ini diterima.
- **Bukti:** `pnpm test` hijau, keluaran migrasi di DB fixture, kueri R1–R10 kosong.

### T-088 — Tempo E1: undangan, limit, checkout, pelunasan, jatuh tempo, panel (Payments & Billing Engineer + Backend Architect + Frontend Developer)

- **Isi:** §3–§9: `akun_tempo` + riwayat, undangan, KYC terenkripsi, perjanjian berversi, limit empat mata, checkout tempo di jalur B2B, rute pelunasan, W6 tempo, perluasan `kredit()`/`kunciLedgerBatch`/J-12/sapuan picking/trigger promo (Temuan K-2…K-8), J-22, J-23 (baris baru di tabel job `T-010-notifikasi-job.md`, `tz: Asia/Jakarta`, `missed: once`), hapus buku, tinjauan, panel & UI pembeli, tab Gerbang. **Flag tetap mati di semua lingkungan selain DB uji.**
- **Tes:** TMP-U-06…08, TMP-I-20…59, TMP-E-01…06.
- **Ketergantungan:** T-087, T-083 (jalur B2B), T-084/T-085 untuk Franchise (bisa menyusul: tanpa T-085, kandidat hanya Mitra).
- **Blocked sebagian:** bagian KYC menunggu pendapat hukum (F2-28). Bila pendapat hukum belum ada saat T-087 selesai, lihat TP-11. Aktivasi menunggu §10.5, termasuk F2-29 dan `keputusan.md` §2 oleh manusia.
- **Gerbang:** Evidence Collector (screenshot panel & pembeli), Code Reviewer, AI-Generated Code Auditor (PII KYC, IDOR, hak), API Tester (matriks §12.3), Reality Checker sebelum aktivasi mana pun (§E.4 butir 5).

---

## 14. Temuan terhadap kode (wajib ditangani task terkait)

| ID | Lokasi | Temuan | Ditangani |
|---|---|---|---|
| K-1 | migrasi `0022` CHECK `invoice_ttl_sesuai_metode` | Non-COD wajib `ttl_menit`/`kedaluwarsa_pada` NOT NULL, sehingga invoice TEMPO tanpa TTL ditolak | T-087 (ganti CHECK, perluasan) |
| K-2 | `ledger-saldo.ts` `kunciLedgerBatch` | Mengunci invoice → akun → `akun_saldo`. Untuk invoice TEMPO, `akun_tempo`/`piutang_tempo` harus dikunci di antara `akun` dan `akun_saldo`; bila dikunci belakangan, urutan §5 dilanggar | T-088 |
| K-3 | `ledger-saldo.ts` `kredit()` | `inv.status !== "LUNAS"` → `INVOICE_TIDAK_SESUAI`, sehingga refund atas invoice TEMPO membuat transaksi pemanggil (job refund/cut-off/pembatalan baris) rollback dan macet berulang | T-088 (pengalihan ke PIU + pagar `dibayar`) |
| K-4 | `pesanan-individu-siap.ts` | Sapuan picking hanya invoice INDIVIDU XENDIT `LUNAS`, sehingga pesanan tempo tidak pernah dipicking | T-088 |
| K-5 | trigger status invoice 0013 (promo) | Status `TEMPO` belum dikenal; pemakaian promo harus dianggap terpakai | T-087 (perluas) / T-088 (tes) |
| K-6 | `operasi-pembayaran.ts` tutup tagihan | `TERIMA_NOMINAL` mengandaikan invoice DITERBITKAN biasa; harus menolak `tujuan = 'PIUTANG_TEMPO'` | T-088 |
| K-7 | `kpi-cod.ts` | Periksa apakah pesanan individu non-COD (termasuk TEMPO) ikut dihitung; bila ya, tambahkan filter | T-088 (verifikasi) |
| K-8 | `rekonsiliasi-pembayaran.ts` J-12 | Kandidat berdasarkan status MENUNGGU/KEDALUWARSA/GAGAL/LUNAS/LUNAS_TERLAMBAT; `DITERIMA_TEMPO` harus ikut dicocokkan | T-088 |
| K-9 | `konfirmasi-pembayaran.ts` W6 | Tidak ada percabangan per tujuan; dispatch §4.3 ditambahkan sebelum tabel §6.2 | T-088 |

---

## 15. Asumsi

1. T-081/T-083 menghasilkan jalur pesanan B2B sebagai invoice `jenis_pesanan = 'INDIVIDU'` dengan penanda B2B (kolom atau level harga) yang bisa dipakai di CHECK `invoice_tempo_hanya_b2b`. Bila T-081 memilih jenis pesanan baru (mis. `B2B`), CHECK dan sapuan picking menyesuaikan tanpa mengubah desain piutang.
2. Mitra/Franchise "terverifikasi" punya penanda waktu persetujuan yang bisa dipakai untuk umur Mitra (T-082/T-084).
3. Xendit VA closed amount dan QRIS nominal tetap tetap berlaku untuk pelunasan (asumsi L3-a T-030 sama). Bila sandbox menunjukkan kanal menerima nominal beda, alur NOMINAL_TIDAK_COCOK §4.6 yang menangani.
4. Satu mata uang (IDR). Tidak ada FX.
5. Volume E1 kecil (berbasis undangan), sehingga advisory global `tempo-plafon` dapat diterima.

---

## 16. Butuh keputusan

Butir di bawah diusulkan untuk ditambahkan ke `project-specs/keputusan-terbuka.md` oleh manusia/koordinator (agen tidak mengubah `project-specs/`). **Semua angka diisi pemilik.** Agen hanya memberi rekomendasi untuk butir non-angka.

| ID | Pertanyaan | Pemilik | Rekomendasi agen | Jenis |
|---|---|---|---|---|
| TP-01 | Angka tempo: `tempo.limit_maks_per_akun_rp`, `tempo.plafon_total_rp`, `tempo.jangka_hari`, `tempo.syarat_min_pesanan_lunas`, `tempo.syarat_min_umur_mitra_hari` (= F2-29) | Randy | — (kosong → 0 → tempo tidak tersedia) | **angka — diisi pemilik** |
| TP-02 | Pelunasan sebagian oleh pembeli: fase-2 E-4 menyatakan tidak tersedia di E1, sedangkan brief T-086 meminta dicakup | Randy | Struktur mendukung (wajib untuk refund parsial). Pilihan pembeli di balik `tempo.bayar_sebagian = false` sampai diputuskan. Bila dinyalakan, batas minimum mengikuti minimum kanal K-50 (tanpa angka baru) | non-angka |
| TP-03 | Basis jatuh tempo: tanggal terbit (fase-2 E-3) atau tanggal barang diterima? Hari libur menggeser? Slot dipindah menggeser? | Randy | Terbit, tanpa geser libur, tanpa geser slot di E1. Owner menunda penagihan secara manual bila slot dipindah | non-angka |
| TP-04 | Boleh memakai saldo sebagian saat checkout tempo? | Joseph | Tidak. Piutang = total. Saldo boleh dipakai melunasi sesudahnya (F2-26) | non-angka |
| TP-05 | Plafon total dihitung atas Σ sisa piutang (terpakai) atau Σ limit yang disetujui? | Randy | Pagar keras atas Σ sisa (fase-2 E-2), dengan peringatan panel bila Σ limit disetujui > plafon | non-angka |
| TP-06 | Setelah lunas dari `DIBEKUKAN_TEMPO`: tempo pulih otomatis atau ditinjau owner? | Randy | Pesanan B2B bayar di muka langsung pulih (F2-27 "sampai lunas"). Tempo dibuka kembali hanya oleh owner (`DITINJAU_PULIH`) | non-angka |
| TP-07 | Akun `DIBEKUKAN_TEMPO`: apakah ikut grup konsumen juga diblokir? | Randy | Tidak. F2-27 hanya menyebut pesanan B2B; grup konsumen dibayar di muka | non-angka |
| TP-08 | Kelebihan bayar tempo ke saldo: berlaku masa tahan pencairan K-34 seperti `BAYAR_TERLAMBAT`? | Efan + Joseph | Ya, sama dengan kredit dari pembayaran lain | non-angka |
| TP-09 | Hapus buku "empat mata owner" bila hanya ada satu owner aktif | Randy | Owner + admin senior sebagai pengaju (owner tetap penyetuju); atau tunda hapus buku sampai ada owner kedua | non-angka |
| TP-10 | Perubahan plafon total & batas limit maks: cukup satu owner + TOTP, atau empat mata? | Randy | Kenaikan empat mata; penurunan cukup satu owner (mengurangi risiko) | non-angka |
| TP-11 | Bila pendapat hukum KYC belum ada saat T-087 selesai: tunggu, atau pecah T-088 menjadi T-088a (tanpa KYC, flag mati) dan T-088b (KYC)? | Joseph | Pecah. T-088a bisa di-review dan di-merge di balik flag mati; aktivasi tetap butuh T-088b | non-angka |
| TP-12 | Hapus akun (K-35) saat masih ada piutang TERBUKA | Randy (+ hukum) | Tolak hapus akun sampai lunas atau dihapus buku; pertanyaan §10.2.7 ke konsultan | non-angka |
| TP-13 | Definisi "pesanan lunas" untuk syarat riwayat | Randy | Pesanan B2B LUNAS dan paket berstatus akhir terkirim; tidak termasuk refund penuh | non-angka |
| TP-14 | Pembayaran yang masuk setelah hapus buku: pemulihan atau kembali ke saldo? | Randy | Selalu tinjauan empat mata (§4.6), bawaan usulan = `PEMULIHAN` | non-angka |
| TP-15 | Perlu jurnal pembalik generik (koreksi kesalahan) di E1? | Joseph | Tidak. Koreksi hanya lewat jenis yang ada + tinjauan. Bila rekonsiliasi menemukan kasus yang tidak tertangani, buat task terpisah | non-angka |
| TP-16 | Template WA pengingat & lewat jatuh tempo (utility Meta) | Randy | Ajukan ke Meta bersama template Fase 2 lain; sampai disetujui, in-app saja | non-angka |

**Tindakan manusia yang tetap dibutuhkan (bukan keputusan agen):** menambahkan tempo ke `keputusan.md` §2 (F2-36), pendapat hukum §10.1–§10.3, teks perjanjian tempo berversi, jawaban konsultan pajak §10.3.6–7, proyeksi arus kas §10.4 (Finance Tracker) dan persetujuannya oleh owner, pengisian angka TP-01.
