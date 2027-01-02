# Backlog Fase 1 — MVP pilot individu

Sumber: `fase-1-mvp.md`, `keputusan.md` (wajib diikuti), `keputusan-terbuka.md`, `jadwal-otomatis.md`.
Disusun oleh Project Manager Senior, 10 Nov 2026. Satu task = satu branch = satu PR.

## Legenda status

| Status | Arti |
|---|---|
| `todo` | Siap dikerjakan bila semua task di kolom Tergantung sudah `done` |
| `in-progress` | Sedang dikerjakan agen |
| `review` | PR terbuka, menunggu Evidence Collector / Code Reviewer / persetujuan manusia |
| `done` | PR sudah di-merge |
| `blocked: alasan` | Gagal setelah 3 putaran perbaikan, atau terhalang hal teknis; alasan wajib ditulis |
| `menunggu keputusan #N` | Tidak bisa jalan sama sekali tanpa keputusan #N di `keputusan-terbuka.md` |

## Aturan backlog

- Semua task Jenis **kode** tergantung **T-001** (ADR tech stack sudah di-merge).
- Kolom Tergantung yang berisi `#N` artinya task menyentuh keputusan terbuka #N. Task tetap `todo` bila bisa dikerjakan dengan **field kosong / nilai konfigurasi** (misalnya harga & margin kosong, tarif ongkir kosong, koordinat dan domain dari konfigurasi). Agen **tidak boleh** mengisi harga, persentase margin, atau tarif.
- Produk tanpa harga tidak boleh tayang. Tidak ada harga di bawah modal. Pagar: harga grup individu ≥ Mitra Grosir ≥ Franchise.
- Rokok dan bir **tidak** masuk Fase 1: tidak ada kategori, seed, atau baris CSV untuk keduanya (import menolaknya).
- Mitra Grosir, Franchise, tempo, multi-gudang, dan aplikasi native berada di luar Fase 1. Pengecualian: pesanan dari drop point dihitung sebagai tingkat Mitra (`keputusan.md` #4), jadi tier harga Mitra tetap perlu ada di engine harga.
- Kunci API dan password hanya lewat environment variable.

## Tabel task

| ID | Judul | Squad | Agen | Jenis | Tergantung | Status |
|---|---|---|---|---|---|---|
| T-001 | ADR tech stack `docs/adr/0001-tech-stack.md`: bahasa/framework backend, PWA frontend, database, antrean job, hosting; mempertimbangkan integrasi Gudang (`InventorySource`), Xendit, gateway WhatsApp, n8n | Build & QA | Software Architect | non-kode | — | done (PR #1 di-merge 11 Nov; H1 & H10 disetujui) |
| T-002 | Peta flow group order lengkap: grup dibuka, belum aktif (<3 akun), aktif, tier MOQ tercapai, cut-off, kunci harga, selisih → saldo, grup gagal, refund, stok habis sebelum/sesudah cut-off, pembatalan | Produk & flow | Workflow Architect | non-kode | — | done (PR #2 di-merge 14 Nov 23.46 WIB; diselaraskan lewat T-047) |
| T-003 | Spesifikasi engine harga & pagar harga: rumus modal + margin per level, tier grup (1 pcs / 6+ / 12+), pagar antar level, pagar diskon + gratis ongkir ≥ modal, aturan "produk tanpa harga tidak tayang", harga kartu = harga detail. TANPA angka harga/margin | Harga & bisnis | Pricing Analyst + Backend Architect | non-kode | T-002 | done (PR #3 di-merge 14 Nov 23.45 WIB; diselaraskan lewat T-047) |
| T-004 | Model data & ERD: pengguna (unik per HP), persetujuan legal, zona, drop point, produk/SKU/satuan jual, tier harga, grup, peserta, pesanan, pembayaran, saldo (ledger), armada, tarif, aturan diskon, KPI COD, log admin | Build & QA | Backend Architect | non-kode | T-001, T-002, T-003 | done (PR #16 di-merge 16 Nov) |
| T-005 | Peta flow pembayaran: Xendit (QRIS / VA / e-wallet), webhook, kedaluwarsa, refund & selisih → saldo, pemakaian saldo; flow COD: kelayakan 3 minggu berturut-turut, batas Rp500.000, cabut otomatis/manual | Produk & flow | Workflow Architect + Payments & Billing Engineer | non-kode | T-002 | done (PR #29 di-merge 27 Nov) |
| T-006 | Flow ongkir, armada & slot kirim: rumus ongkir, pemilihan armada terkecil yang cukup (motor/tossa/pickup), slot harian, ambil di drop point = tingkat Mitra, kapasitas per slot. Tarif tidak diisi | Harga & bisnis | Operations Manager | non-kode | T-002, #4 | done (PR #34 di-merge 27 Nov) |
| T-007 | Spesifikasi UX halaman: pilih zona, katalog, detail, grup (dari link), login OTP, checkout, status pesanan, saldo, panel admin; design token & fondasi CSS mobile first | Produk & flow | UX Architect | non-kode | T-002 | done (PR #17 di-merge 16 Nov) |
| T-008 | Spesifikasi komponen UI: kartu produk (harga coret + aktif, progress "X/Y di zona kamu · Z lagi → harga"), pemilih satuan jual, pemilih slot kirim, tombol "Ajak tetangga via WhatsApp", banner "Tambah ke layar utama" | Produk & flow | UI Designer | non-kode | T-003, T-007 | done (PR #30 di-merge 27 Nov; judul T-027/T-028 diselaraskan menunggu U-02) |
| T-009 | Kontrak `InventorySource`: method, tipe data (SKU, stok tersedia, harga modal), arah balik permintaan picking, error & retry, toggle konfigurasi, perilaku `LocalInventory` vs `GudangApiInventory` | Build & QA | Software Architect | non-kode | T-001 | done (PR #4 di-merge 14 Nov 23.44 WIB; snapshot K-15 lewat T-047) |
| T-010 | Spesifikasi notifikasi WhatsApp & job otomatis: template (OTP, konfirmasi, pengingat cut-off, "kurang X orang", dikirim, diterima), pemicu, batas frekuensi; job cut-off, picking list, daftar antar, laporan harian, evaluasi KPI COD mingguan (jadwal WIB, idempotensi, log) | Build & QA | Automation Governance Architect | non-kode | T-002, T-005, T-006 | done (PR #38 di-merge 29 Nov) |
| T-011 | Rencana tes: skenario E2E Playwright, uji API, matriks skenario harga (pagar, tier, selisih → saldo, grup <3 akun, diskon di bawah modal ditolak), data uji tanpa harga asli | Build & QA | Test Automation Engineer + API Tester | non-kode | T-002, T-003, T-005, T-006 | review (PR #62; LULUS; RT-01–RT-09) |
| T-012 | Scaffold repo sesuai ADR + CI dasar (lint, unit test, build di setiap PR), `.env.example` tanpa rahasia | Build & QA | DevOps Automator | kode | T-001 | done (PR #8 di-merge 12 Nov 17.59 WIB atas persetujuan Joseph; termasuk perbaikan QA `180dcbe`, tes 12/12, CI hijau) |
| T-013 | Skema database & migrasi awal sesuai model data; seed kategori/subkategori contoh (tanpa rokok/bir, tanpa harga) | Build & QA | Backend Architect | kode | T-001, T-004, T-012 | dipecah: **T-013a** done (PR #19 di-merge 18 Nov) · **T-013b** done (PR #25 di-merge 24 Nov; peran DB/SECURITY DEFINER → T-045) |
| T-014 | Fondasi PWA: layout mobile first, design token, routing, manifest + service worker, Bahasa Indonesia | Build & QA | Frontend Developer | kode | T-001, T-007, T-012 | done (PR #18 di-merge 17 Nov) |
| T-015 | Zona: baca `config/lokasi.json` (gudang & drop point), cek radius 2–3 km dari drop point, halaman pilih lokasi tanpa login (izin lokasi / pilih manual), pesan "di luar zona" | Build & QA | Backend Architect + Frontend Developer | kode | T-001, T-013, T-014, #3 | done (PR #21 di-merge 18 Nov) · sinkron config → tabel zona/drop_point = **T-015b** done (PR #32 di-merge 27 Nov) |
| T-016 | Adapter gateway WhatsApp (interface, mode log/sandbox untuk dev) + login OTP WhatsApp: 1 akun per nomor HP terverifikasi, rate limit, kedaluwarsa OTP | Build & QA | Backend Architect | kode | T-001, T-010, T-013 | done (PR #41 di-merge 30 Nov; QA Evidence Collector 9/9; bug redirect → T-016b PR #44) |
| T-017 | Persetujuan S&K & Kebijakan Privasi: tampilkan `docs/legal/`, catat versi + waktu persetujuan per akun, wajib sebelum ikut grup | Build & QA | Frontend Developer + Backend Architect | kode | T-001, T-016, #5 | done (PR #46 di-merge 2 Des) |
| T-018 | Modul `InventorySource`: interface + `LocalInventory` (default) + toggle konfigurasi, dipakai katalog & stok | Build & QA | Backend Architect | kode | T-001, T-009, T-013 | done (PR #23 di-merge 19 Nov) · tindak lanjut: tabel idempotensi tahan lama masuk T-013b |
| T-019 | `GudangApiInventory`: sinkron SKU, stok, harga modal dari Gudang; kirim permintaan picking untuk pesanan terkonfirmasi; mock server Gudang untuk tes | Build & QA | Backend Architect | kode | T-001, T-018 | done (PR #33 di-merge 27 Nov; invoice/checkout wajib cek usia modal P-10) |
| T-020 | Engine harga: harga per level/tier = modal + margin, pagar antar level, tolak harga di bawah modal, produk tanpa harga tidak tayang; unit test sesuai T-003 (field margin kosong) | Build & QA | Backend Architect | kode | T-001, T-003, T-013, #1 | done (PR #24 di-merge 19 Nov) · default sementara K-41, K-42 |
| T-021 | Ledger saldo pengguna: kredit (selisih harga, refund), debit (pemakaian di checkout), riwayat saldo; tidak bisa negatif | Build & QA | Payments & Billing Engineer | kode | T-001, T-005, T-013 | done (PR #36 di-merge 29 Nov) |
| T-022 | Engine group order: grup = produk × zona × slot kirim, aktif bila ≥3 akun OTP berbeda, MOQ per tier dari admin, progress & "Z lagi → harga", cek stok via `InventorySource` | Build & QA | Backend Architect | kode | T-001, T-002, T-015, T-016, T-018, T-020 | sebagian: T-022a done (PR #43 di-merge 1 Des). Sisa T-022b: status KELUAR, progress "Z lagi", batas bisnis qty (GR-01) |
| T-023 | Cut-off grup: kunci harga final, grup gagal (<3 akun) → harga non-grup/refund sesuai flow, tier lebih murah tercapai → selisih ke saldo, stok habis → refund parsial ke saldo | Build & QA | Backend Architect | kode | T-001, T-021, T-022 | done (PR #49 di-merge) |
| T-024 | Link unik grup (`/g/XXXXXX`) + deep link: buka halaman grup langsung; PWA: buka web + ajakan "Tambah ke layar utama"; struktur deferred deep link disiapkan untuk app native; base URL dari konfigurasi | Build & QA | Frontend Developer + Backend Architect | kode | T-001, T-022, #6 | done (PR #47 di-merge; LG-01 selesai di #55/#56) |
| T-025 | API katalog: kategori + subkategori dengan jumlah produk, pencarian, hanya produk berharga & berstok, harga dari engine harga | Build & QA | Backend Architect | kode | T-001, T-013, T-018, T-020 | done (PR #26 di-merge 24 Nov) · tindak lanjut sebelum T-019: katalog baca snapshot lokal, data basi ≠ stok habis; PPN kosong → hanya produk bebas PPN tayang (K-46) |
| T-026 | UI katalog: tab kategori/subkategori dengan jumlah, pencarian, tombol + cepat, keranjang | Build & QA | Frontend Developer | kode | T-001, T-008, T-014, T-025 | done (PR #37 di-merge 2 Des) |
| T-027 | Komponen kartu produk: harga coret + harga aktif, progress grup "X/Y di zona kamu · Z lagi → harga", promo terpisah; harga sama dengan halaman detail | Build & QA | Frontend Developer | kode | T-001, T-008, T-022, T-026 | done (PR #51 di-merge; KP-01–KP-05) |
| T-028 | Halaman detail produk: pilih satuan jual (1 pcs, grup 6+, grup 12+), progress grup, tombol "Ikut grup" (cek S&K), tombol "Ajak tetangga via WhatsApp" berisi link grup | Build & QA | Frontend Developer | kode | T-001, T-017, T-024, T-027 | done (PR #54 di-merge) |
| T-029 | Integrasi Xendit: buat pembayaran QRIS / VA / e-wallet (mode sandbox), kunci via env, halaman instruksi bayar & kedaluwarsa | Build & QA | Payments & Billing Engineer | kode | T-001, T-005, T-013 | done (PR #39 di-merge 29 Nov; belum diuji ke Xendit nyata, X-01) |
| T-030 | Webhook Xendit: verifikasi callback token, idempoten, update status pesanan, refund & selisih → saldo | Build & QA | Payments & Billing Engineer | kode | T-001, T-021, T-029 | done (PR #42 di-merge 2 Des) |
| T-031 | Kalkulator ongkir & pemilihan armada (tarif dasar + kg × tarif/kg + km × tarif/km, armada terkecil yang cukup), ambil di drop point = ongkir 0 + tingkat Mitra; panel admin tarif & armada (field kosong) | Build & QA | Backend Architect | kode | T-001, T-006, T-013, T-020, #4 | done (PR #50 di-merge) |
| T-032 | Aturan diskon & gratis ongkir (% / nominal, produk/kategori/level/periode/zona, kuota, minimal belanja) + pagar "harga akhir ≥ modal" dengan peringatan; panel admin aturan | Build & QA | Backend Architect | kode | T-001, T-020, T-031 | done (PR #52 di-merge) |
| T-033 | Checkout: login OTP bila belum, pilih slot kirim (antar rumah / ambil di drop point), ringkasan ongkir & diskon, pakai saldo, pilih metode bayar Xendit | Build & QA | Frontend Developer | kode | T-001, T-016, T-017, T-028, T-029, T-031, T-032 | done (T-033a #53, T-033b #55, T-033c #56 di-merge) |
| T-034 | COD: status kelayakan per pengguna, tampil hanya bila lolos 3 minggu berturut-turut, batas Rp500.000 per pesanan, cabut manual dengan alasan tercatat; panel admin nilai KPI (default = usulan, bisa diubah) | Build & QA | Payments & Billing Engineer | kode | T-001, T-005, T-033, #2 | done (PR #67 merged 24 Des) |
| T-035 | Status pesanan + notifikasi WhatsApp: konfirmasi, pengingat cut-off, "kurang X orang", dikirim, diterima; halaman status pesanan | Build & QA | Automation Governance Architect + Backend Architect | kode | T-001, T-010, T-016, T-023, T-030 | done (PR #57 di-merge; SP-01–SP-09) |
| T-036 | Panel admin dasar: login & peran admin, CRUD produk/SKU/satuan jual, stok (lokal atau dari Gudang), log perubahan | Build & QA | Frontend Developer + Backend Architect | kode | T-001, T-013, T-014, T-018 | done (PR #35 di-merge 27 Nov; sisa T-036b–h) |
| T-037 | Panel admin harga & margin per tier: field KOSONG, validasi pagar & ≥ modal, produk tanpa harga ditandai "tidak tayang" | Build & QA | Frontend Developer + Backend Architect | kode | T-001, T-020, T-036, #1 | done (PR #60 di-merge) |
| T-038 | Bulk import CSV produk: template kolom (harga/margin boleh kosong), validasi per baris, laporan error, tolak kategori rokok/bir | Build & QA | Backend Architect | kode | T-001, T-036, T-037, #1 | done (PR #61 di-merge) |
| T-039 | Panel admin grup aktif & pesanan: daftar grup per zona/slot dengan progress, detail pesanan, ubah status kirim | Build & QA | Frontend Developer | kode | T-001, T-022, T-033, T-036 | done (PR #58 di-merge) |
| T-040 | Job pasca cut-off: daftar picking gudang (lokal atau kirim ke Gudang via `InventorySource`) dan daftar antar per slot & armada | Build & QA | Automation Governance Architect | kode | T-001, T-010, T-019, T-023, T-031 | done (PR #59 di-merge) |
| T-041 | Job laporan harian ke owner: grup tercapai, jumlah pesanan, repeat rate, biaya kirim per order | Harga & bisnis | Analytics Reporter + Automation Governance Architect | kode | T-001, T-035, T-040 | done (PR #65 merged 21 Des) |
| T-042 | Job mingguan evaluasi KPI COD: hitung KPI, naikkan hitungan minggu berturut-turut, gagal 1 minggu → cabut COD & reset, notifikasi pengguna | Build & QA | Automation Governance Architect | kode | T-001, T-010, T-034, #2 | done (PR #70 merged 24 Des) |
| T-043 | Tes E2E Playwright alur utama: pilih zona → katalog → ikut grup → checkout (Xendit sandbox) → cut-off → selisih ke saldo; plus grup gagal <3 akun | Build & QA | Test Automation Engineer | kode | T-001, T-011, T-023, T-030, T-033 | done (PR #75 & #81 merged 24 Des) |
| T-044 | Tes API & skenario harga: pagar harga, tier, diskon/gratis ongkir di bawah modal ditolak, ongkir & armada, webhook idempoten | Build & QA | API Tester | kode | T-001, T-011, T-020, T-023, T-030, T-032 | done (PR #66 merged 21 Des) |
| T-045 | CI/CD lengkap + lingkungan staging (deploy otomatis dari `main`), backup database harian, rahasia via env/secret store | Build & QA | DevOps Automator | kode | T-001, T-012, #6, K-19 | blocked: K-19 DIPUTUSKAN 19 Nov — belum ada server staging, sementara preview di Claude; sisa T-045 menunggu Joseph menyiapkan server |
| T-045a | Hardening CI: pin action per SHA, job `pnpm audit --prod`, Dependabot untuk github-actions (dipecah dari T-045, 14 Nov) | Build & QA | DevOps Automator | kode | T-012 | done (PR #11 di-merge 14 Nov 23.43 WIB) |
| T-046 | Gerbang rilis pilot: audit keamanan (rahasia bocor, akses data, celah) lalu Reality Checker di staging; production hanya setelah disetujui pemilik squad | Build & QA | AI-Generated Code Auditor + Reality Checker | non-kode | T-043, T-044, T-045 | todo |
| T-047 | Sinkronkan spesifikasi PR #2 (flow) & PR #3 (engine harga) dengan keputusan 12 Nov: H6 tanpa pembulatan, P-03 satuan 1 pcs/3 pcs/lusin/dus/koli, P-05 level "grosir", F-02, F-06, F-08, F-12, F-20, F-26, H14, P-10, P-22, P-28, F-29 (lunas 60 menit, belum lunas → grup batal), G-05 (field biaya admin flat kosong); ADR: H9 (OTP WA admin). Dikerjakan di branch PR yang ada, tanpa angka harga | Produk & flow + Harga & bisnis | Workflow Architect + Pricing Analyst | non-kode | PR #9 di-merge; klarifikasi K-11 (K-17, K-18 diputuskan 14 Nov; K-01–K-10, K-12–K-16, G-06, G-07 diputuskan 13 Nov) | done (PR #15 di-merge 16 Nov) |
| T-048 | Selaraskan sisa ADR-0001 dengan keputusan: §5.1/§9 H6 (tanpa pembulatan, masih "bulatkan ke atas"), §4.1/§9 H14 (tahan checkout), H5 (pencairan saldo bisa dicairkan, tinjauan hukum) | Build & QA | Software Architect | non-kode | T-047 | done (PR #27 di-merge 24 Nov) |
| T-049 | Selaraskan sisa ADR-0001 & `keputusan.md` §10: status ADR, baris H1–H4/H7/H8 DIPUTUSKAN, §5.3 vs K-20 & K-31, harga final saat tagihan (P-19/K-22/K-15) vs "dikunci saat cut-off", §4.2 vs K-37, istilah Mitra Grosir (dari review T-048, 22 Nov) | Build & QA | Software Architect | non-kode | T-048 | done (PR #40 di-merge 30 Nov; AD-01, AD-02; sisa §3.2 → T-049b) |
| T-050 | Lingkungan uji GitHub Codespaces (tanpa kartu): devcontainer PG16 + API + worker + web, port API publik untuk webhook Xendit test mode, kunci via Codespaces secrets, panduan dari HP Android | Build & QA | DevOps Automator | kode | T-001, T-030 | done (PR #68 merged 22 Des) |
| T-051 | Pesanan individu "Beli sendiri" (F-27) + skema K-57 (`invoice.grup_id` nullable, `jenis_pesanan`, `metode_bayar`) + penerbitan tagihan COD memanggil `cekKelayakanCodDalamTx`, konfirmasi tunai, gagal antar/penolakan, filter COD di job TTL | Build & QA | Payments & Billing Engineer + Backend Architect | kode | T-034 | done (PR #69 merged 24 Des) |
| T-052 | Lanjutan pesanan individu: input/pilih alamat di web (COD dari UI), layar admin COD, sambung sumber KPI individu/COD ke T-042, konsumen `COD_DITERBITKAN` ke picking, WA pesanan individu | Build & QA | Frontend Developer + Backend Architect | kode | T-051, T-042 | done (PR #71, #72, #73 merged 24 Des) |
| T-053 | Lanjutan COD & individu: retur/jadwal ulang COD (IND-04/05), slot batal berisi pesanan individu (IND-08), WA pesanan individu (IND-06), selisih tunai (AC-02), sambung sumber KPI individu ke T-042, pesanan individu di `/api/pesanan` | Build & QA | Backend Architect + Payments & Billing Engineer | kode | T-052, T-042 | sebagian: T-053a done (PR #76 merged); sisanya menunggu keputusan IND-04/05/08, AC-02 |
| T-054 | Perbaikan harga cut-off: cache harga 30 dtk bisa mengunci harga/modal basi → harga terkunci di bawah modal (direproduksi). Cache berversi + baca ulang modal FOR SHARE di transaksi cut-off & lepas tahanan | Build & QA | Backend Architect | kode | T-023, T-023b | done (PR #74 merged 24 Des) |
| T-055 | Pengerasan harga lanjutan: CHECK DB `harga_final_rp*penyebut > modal_cutoff_rp*pembilang` bila PPN; kunci `satuan_jual` FOR SHARE sebelum baca modal (race ganti timpaan) di cut-off & checkout; galat port sementara → SEMENTARA bukan HARGA_TIDAK_TERSEDIA | Build & QA | Backend Architect | kode | T-054, T-052c (migrasi setelah 0023) | done (PR #77 merged 24 Des) |
| T-056 | Pengerasan DB sebelum produksi (AH-12): `SET search_path` pada semua fungsi lama (~40), trigger TRUNCATE, peran `app_rw` tanpa DDL/TEMP + migrator terpisah, trigger INSERT wajib φ pada baris BARANG, unique `kejadian_antar_cod(invoice_id) WHERE membatalkan` | Build & QA | Backend Architect + DevOps Automator | kode | T-055 | done (PR #80 merged 24 Des) |
| T-057 | Pengerasan aplikasi dari audit pra-rilis: TRUST_PROXY wajib di produksi, TOTP untuk pengaturan promo/ongkir, OTP dev aman, inventaris rute semua opsi, header keamanan global, CI postgres:16 | Build & QA | Backend Architect | kode | T-046 (audit) | done (PR #78 merged 24 Des) |
| T-058 | Tes E2E lanjutan: WA, admin TOTP, COD, stok, akun beku, host bayar semua, offline (21 tes) | Build & QA | Test Automation Engineer | kode | T-043 | done (PR #85 merged 25 Des) |
| T-059 | Tindak lanjut review: kunci sinkron Gudang, alert timpaan < modal Gudang, header cache, TOTP | Build & QA | Backend Architect | kode | T-054..T-057 | done (PR #86 merged 25 Des) |
| T-060 | Aturan checkout §17: kapasitas slot (CD-06), promo pesanan individu (CD-07), 1 COD terbuka (CD-10), KPI owner-only (CD-01) | Build & QA | Backend Architect | kode | §17 | done (PR #87 merged 25 Des) |
| T-061 | Penjaga bayar ulang (WH-05/K-47) + WA bayar terlambat individu | Build & QA | Payments & Billing Engineer | kode | §17 | done (PR #88 merged 25 Des) |
| T-062 | Kode ambil drop point (PK-11), AES-GCM + HMAC, serah dengan kode | Build & QA | Backend Architect | kode | §17 | done (PR #89 merged 26 Des) |
| T-064 | UX katalog & grup §17 (tujuan tambah, harga grup per sesi, slug, stok) | Build & QA | Frontend Developer + Backend Architect | kode | §17 | done (PR #90 merged 26 Des) |
| T-065 | Operasi pembayaran admin (tutup tagihan & lepas dana empat mata, bayar pakai saldo) | Build & QA | Payments & Billing Engineer | kode | T-061 | done (PR #91 merged 26 Des) |
| T-063 | Jadwal ulang COD (IND-04), barang kembali (IND-05/PK-04), slot batal individu (IND-08), selisih tunai (AC-02) | Build & QA | Backend Architect | kode | §17 | done (PR #92 merged 27 Des) |
| T-066 | Stok lokal dikurangi saat picking + cut-off satu snapshot (tutup celah oversell) | Build & QA | Backend Architect | kode | T-063 | done (PR #93 merged 27 Des) |
| T-067 | AG-09: anggota grup minta batal setelah slot dipindah (F-21), refund per anggota, keluarkan dari picking | Build & QA | Payments & Billing Engineer | kode | T-063 | done (PR #94 merged 27 Des) |
| T-068 | Siklus grup §17 (perpanjangan, keluar, host, pindah slot sebelum terbit) | Build & QA | Backend Architect | kode | §17 | done (PR #95 merged 27 Des) |
| T-072 | Admin, COD & pengerasan login (AG-06, AG-01, K-53, K-54, W-06, AL-04) | Build & QA | Backend Architect + Frontend Developer | kode | §17 | done (PR #96 merged 27 Des) |
| T-071 | Checkout & web pembeli (BS-04, AL-02, CU-03, CU-05, K-49, W-05/N-10/SK-08) | Build & QA | Frontend Developer + Backend Architect | kode | T-072 | done (PR #97 merged 27 Des) |
| T-070 | Cut-off per peserta: kredit ditahan (CO-05/L-02), refund ongkir, kuotasi/penanggungan ongkir (PK-14/O-13), laporan v2 (LH-03) | Build & QA | Payments & Billing Engineer | kode | T-071 | done (PR #98 merged 28 Des) |
| T-069 | Terbit otomatis di batas checkout J-04 (CO-01, GR-02, N-06, N-07, O-08, CK-12, K-11) | Build & QA | Backend Architect | kode | T-070 | done (PR #99 merged 28 Des) |

### Fase 2 (PRD `project-specs/fase-2.md`, sementara — disetujui pemilik proyek 28 Des)

| ID | Task | Squad | Agen | Jenis | Bergantung | Status |
|---|---|---|---|---|---|---|
| T-073 | Draf PRD Fase 2 + keputusan F2-01..36 | Produk & flow | Product Manager | dokumen | Fase 1 | done (PR #100 merged 29 Des) |
| T-074 | Spec Lingkaran Belanja (G-02) | Produk & flow | Workflow Architect | dokumen | T-073 | done (PR #102 merged 29 Des) |
| T-075a | Lingkaran: skema, persetujuan, keluar, hapus akun | Build & QA | Backend Architect | kode | T-074 | done (PR #104 merged 29 Des) |
| T-075b | Lingkaran: Belanja Bareng lagi, undangan, hook gabung, refactor buatGrup(tx) | Build & QA | Backend Architect | kode | T-075a | done (PR #105 merged 30 Des) |
| T-075c | Prasyarat WA marketing SK-05 (promo_wa, cabang MARKETING, WA-42, toggle) | Build & QA | Backend Architect | kode | T-075b | siap (kirim nyata menunggu Meta) |
| T-076 | Lingkaran: UI "Belanja Bareng lagi" + E2E | Build & QA | Frontend Developer | kode | T-075b | review (PR #107; CI hijau) |
| T-077 | Spec + ADR-0002 multi-gudang | Build & QA | Software Architect | dokumen | T-073 | done (PR #101 merged 29 Des) |
| T-078a | Multi-gudang: sinkron, kunci, trigger, katalog dari DB | Build & QA | Backend Architect | kode | T-077 | done (PR #103 merged 29 Des) |
| T-078b | Multi-gudang: peran `operasional_gudang`, admin_gudang, cakupan rute | Build & QA | Backend Architect | kode | T-078a | done (PR #106 merged 30 Des) |
| T-079 | Stok per gudang (panel, CSV `kode_gudang`, Gudang API) | Build & QA | Backend Architect | kode | T-078b | review (PR #108; migrasi 0040) |
| T-080a | Paket & daftar antar per gudang, J-08, picking, panel | Build & QA | Backend Architect | kode | T-079 | review (PR #112; migrasi 0041) |
| T-080b | armada_gudang, peringatan kapasitas, laporan v3 | Build & QA | Backend Architect | kode | T-080a | siap |
| T-080c | E2E dua gudang | Build & QA | Test Automation Engineer | kode | T-080b | siap |
| T-081 | Spec akun usaha (Mitra Grosir & Franchise) | Produk & flow | Workflow Architect | dokumen | T-073 | done (PR #109 merged 30 Des) — build dipecah T-082a1/a2/a3, T-082b–d, T-083a, T-083b0, T-083b–c, T-084a–c, T-085a–b |
| T-082a1 | Akun usaha: skema, sinkron jenis_pelanggan, anonimkan | Build & QA | Backend Architect | kode | T-081 | review (PR #114; migrasi dinomori ulang saat merge) |
| T-082a2 | Akun usaha: penyimpanan & unggah foto | Build & QA | Backend Architect | kode | T-082a1 | siap |
| T-082a3 | Akun usaha: rute pengajuan Mitra | Build & QA | Backend Architect | kode | T-082a2 | siap |
| T-082b–d | Verifikasi admin, panel, S3 | Build & QA | Backend Architect + Frontend Developer | kode | T-082a3 | siap (Mitra pertama menunggu AU-06) |
| T-083 | Jalur pesanan Mitra (harga MITRA_GROSIR, bayar di muka) | Build & QA | Backend Architect | kode | T-082 | siap (pakai menunggu F2-22, F2-32) |
| T-084 | Franchise: outlet, dry-run pagar, flag, kolom harga | Build & QA | Backend Architect | kode | T-081 | siap (pakai menunggu F2-34) |
| T-085 | Jalur pesanan Franchise | Build & QA | Backend Architect | kode | T-084, T-083 | siap (pakai menunggu F2-34) |
| T-086 | Spec tempo + daftar periksa hukum & arus kas | Produk & flow | Payments & Billing Engineer | dokumen | T-073 | done (PR #110 merged 30 Des) |
| T-087 | Tempo E0: skema piutang terpisah, flag mati | Build & QA | Payments & Billing Engineer | kode | T-086 | review (PR #113; migrasi dinomori ulang saat merge) |
| T-088a | Tempo E1 jalur uang (flag mati) | Build & QA | Payments & Billing Engineer | kode | T-087, T-083b | siap (aktivasi blocked: F2-29, keputusan.md §2) |
| T-088b | Tempo E1 sisi admin (undangan, limit, hapus buku, tinjauan, gerbang) | Build & QA | Payments & Billing Engineer | kode | T-088a | siap (aktivasi blocked) |
| T-088c | Tempo KYC | Build & QA | Payments & Billing Engineer | kode | T-088b | blocked: pendapat hukum |
| T-089 | Gerbang rilis Fase 2 per gelombang | Build & QA | AI-Generated Code Auditor + Reality Checker | QA | T-046 | blocked: staging (K-19) |
| T-045b | Paket deploy tanpa server: Dockerfile, docker-compose, Caddy (HTTPS, CSP, HSTS), backup harian + uji pulih, `deploy/nekat.sh`, panduan server, CI image-deploy | Build & QA | DevOps Automator | kode | T-045 | done (PR #79 merged 24 Des; image-deploy CI lulus dengan image asli) |
Jumlah: 49 task (14 non-kode, 35 kode).

Update 13 Des: #52, #53 di-merge → T-032 done, T-033a done. T-028 → PR #54, T-033b → PR #55. Siap berikutnya: T-033c UI checkout.

Update 14 Des: #52–#57 di-merge → T-028, T-032, T-033, T-035 done. T-039 → PR #58. Siap berikutnya: T-040, T-034, T-037, T-038.

Update 12 Des: #49, #50, #51 di-merge → T-023, T-031, T-027 done. T-032 → PR #52, T-033a (J-01) → PR #53. Siap berikutnya: T-033 checkout, T-028 detail produk.

Update 7 Des: #45, #46, #47 di-merge → T-016c, T-017, T-024 done. T-023 → PR #49, T-031 → PR #50, T-027 → PR #51 (urutan #49 → #50 → #51). Siap berikutnya: T-033 checkout, J-01 TTL, T-028.

Update 1 Des: #43 (T-022a) dan #44 (T-016b) di-merge. T-016c → PR #45, T-017 → PR #46 (setelah #45). Siap berikutnya: T-023 cut-off, T-024 link grup, T-022b.

Update 30 Nov malam: #40 (T-049) dan #41 (T-016) di-merge → done. T-030 → PR #42, T-022a → PR #43, T-016b (redirect ?kembali=) → PR #44. Sub-task baru T-022b (status KELUAR, progress "Z lagi", batas bisnis qty GR-01). Siap berikutnya: T-016c, T-017 S&K, T-023 cut-off (hitung total BigInt, jangan pakai cache), T-024.

Update 29 Nov malam: #36, #38, #39 di-merge → T-021, T-010, T-029 done. PR #41 (T-016) sudah digabung dengan main (742 tes). Sub-task baru T-016c: pasang hook login pembeli ke rute saldo & tagihan + cek akun DIBEKUKAN. Siap berikutnya: T-016c, T-030 webhook, T-022.

Update 29 Nov: T-049 → PR #40, T-016 → PR #41. Sub-task baru: T-049b (ADR §3.2 setelah #36), QA browser T-016 (Evidence Collector), penyatuan kripto/konfig admin & pembeli, migrasi W-02. Siap berikutnya: T-030 (setelah #39), T-022 engine group order, T-017 S&K.

Update 27 Nov malam: T-010 → PR #38, T-029 → PR #39 (review). Siap berikutnya: T-016 (OTP WA + auth pengguna; T-010 di #38), T-030 webhook (setelah #39), T-049. Sub-task tercatat: VALIDATE CONSTRAINT pembayaran_kanal_va; CSP seluruh aplikasi; endpoint batch keranjang (T-022).

Update 27 Nov sore: #32, #34, #35 di-merge → T-015b, T-006, T-036 done. T-021 → PR #36, T-026 → PR #37. Siap berikutnya: T-010 (T-006 done), T-029 (Xendit sandbox, mock), T-049, T-016 setelah T-010.

Update 27 Nov siang: #28–#31, #33 di-merge → T-005, T-008, T-019 done. T-006 → PR #34, T-036 → PR #35 (review). Sub-task baru (belum di tabel): T-036b kelola admin, T-036c tinjauan kategori, T-036d rotasi kunci TOTP, T-036e rate limit bersama + header proxy, T-036f E2E admin, T-036g penundaan progresif, T-036h UI pemetaan SKU Gudang; migrasi skema pembayaran (K-57) & ongkir (T-006 §2.1). Siap berikutnya: T-021, T-029 (T-005 done), T-026 (T-008 done), T-010 (setelah #34), T-049.

Update 27 Nov (Build 26–27 Nov): T-005 → PR #29, T-008 → PR #30, T-015b → PR #32, T-019 → PR #33 (semua review). PR gabungan keputusan.md §15 → #28; perbaikan gitlink worktree → #31. Siap berikutnya: T-006, T-010 (non-kode), T-036, T-049; T-021/T-029 setelah #29 di-merge; T-026 setelah #30 di-merge.

## Urutan kerja yang disarankan

Mengikuti `jadwal-otomatis.md`: maks. 3 task per sesi Build (01.13, 05.13, 17.13). PR disetujui tim pada jam cek 13.00–14.00, lalu di-merge pada sesi 14.17.

1. **Gelombang 0 — fondasi keputusan (non-kode):** T-001, T-002, T-003. T-002 tidak menunggu T-001, jadi ketiganya bisa jalan di sesi Build pertama. Semua task kode menunggu ADR T-001 di-merge.
2. **Gelombang 1 — spesifikasi (non-kode):** T-004, T-005, T-006, lalu T-007, T-008, T-009, lalu T-010, T-011.
3. **Gelombang 2 — kerangka kode:** T-012 → T-013, T-014 → T-018, T-020, T-021.
4. **Gelombang 3 — inti group order:** T-015, T-016 → T-017, T-022 → T-023, T-024. Paralel: T-019 (Gudang API).
5. **Gelombang 4 — belanja:** T-025 → T-026 → T-027 → T-028; T-029 → T-030; T-031 → T-032 → T-033.
6. **Gelombang 5 — admin, COD, notifikasi:** T-036 → T-037 → T-038, T-039; T-034, T-035.
7. **Gelombang 6 — job otomatis:** T-040 → T-041; T-042.
8. **Gelombang 7 — tes & rilis:** T-043, T-044, T-045 → T-046.

Jalur kritis: T-001 → T-004 → T-013 → T-020 → T-022 → T-023 → T-033 → T-043 → T-046.

Update 15 Nov (Build): PR #2/#3/#4/#9/#10 di-merge 14 Nov malam → T-002, T-003, T-009 done. Dikerjakan: T-047 → PR #15, T-004 → PR #16, T-007 → PR #17 (review). Baru: T-048 (sisa ADR). Siap berikutnya: T-005, T-006 (non-kode); T-008 setelah T-007; T-013 setelah T-004.

Update 14 Nov 22.30 (Build): K-17, K-18, P-09, P-11–P-13, P-15, P-16, P-23, P-26, P-27 diputuskan → cakupan T-047 bertambah (host bayar = invoice gabungan + QR, grup < Rp100.000 harga satuan + perbandingan, margin 0 ditolak, diskon tidak menumpuk, P-27 tampilkan alasan + jalan keluar). K-20 baru menyentuh T-025 ("hanya produk berstok"). Tidak ada task siap; status tidak berubah.

Update 14 Nov 14.20 (Tindak Lanjut): tidak ada jawaban/approve baru → status task tidak berubah.

Update 14 Nov 09.15 (QA): PR #11 (T-045a) LULUS setelah 1 putaran (`4e3508d`); temuan sisa dicatat di T-045. T-047 juga perlu memperbarui snapshot F-08 → K-15 di T-009 (PR #4). Tidak ada task blocked baru.

Update 14 Nov 02.15 (Build): tidak ada jawaban baru; satu-satunya task siap adalah T-045 → dipecah: T-045a (hardening CI) → PR #11; sisa T-045 blocked (K-19 + registry image diblokir). Task lain tetap menunggu merge PR #2/#3/#4/#9.

Update 13 Nov 14.20 (Tindak Lanjut): G-07, K-12–K-16 diputuskan → cakupan T-047 bertambah: tiap akun bayar sendiri + opsi host bayar saat invoice (T-023/T-030), akun tak lunas 60 menit dikeluarkan & grup batal bila lunas < 3 (T-002/T-024), satu ledger saldo = loyalty point (T-021), harga grup individu = Mitra Grosir (T-003/T-020), snapshot harga & modal saat invoice menggantikan F-08 (T-020/T-023), batas 5% dari modal di konfigurasi (T-032). T-047 masih menunggu merge PR #9 (+ K-11, K-17, K-18). Tidak ada task blocked.

Update 13 Nov 12.20 (Build): 16 jawaban dicatat (F-30, G-04, G-06, K-01–K-03, K-05–K-10, P-06–P-08) → cakupan T-047 bertambah: loyalty point = saldo ledger & bisa dicairkan (T-021/T-030), harga termurah grup ≥ Rp100.000 total (T-020/T-022), snapshot harga saat invoice (P-08), ongkir di invoice setelah final (T-031/T-033), modal per satuan jual + kolom tanggal kedaluwarsa timpaan modal (T-018/T-036), PPN dari konfigurasi (T-020/T-033), batas bawah margin promo 5% (T-032). Tidak ada task baru yang siap; tidak ada yang blocked teknis.

Update 13 Nov (QA 09.13): PR #10 (referensi UI, tanpa ID task) diselaraskan dengan G-01/G-03 dan LULUS; T-047 juga menunggu G-07, K-12, K-13 (baru). Tidak ada task blocked.

Update 13 Nov: G-01 (grup per keranjang, campur produk) berdampak ke T-002, T-003, T-004, T-022–T-024, T-027/T-028 (grup bukan lagi produk × zona × slot); G-03 (loyalty point) berdampak ke T-021, T-023, T-030, T-033 — judul task diselaraskan lewat T-047 setelah G-06 dijawab.

Update 12 Nov: #1 (CSV produk dari Efan), #3 & #6 (diisi setelah aplikasi jadi, tetap via konfigurasi), #4 (tarif lewat integrasi aplikasi eksternal → T-006/T-031 perlu adapter tarif) DIPUTUSKAN — lihat `keputusan-terbuka.md`.

Catatan keputusan terbuka (tidak menghentikan pekerjaan agen, tetapi wajib terisi sebelum production):
- #1 margin & harga: produk tanpa harga tidak tayang, jadi pilot tidak bisa jualan sebelum Efan mengisi.
- #3 koordinat gudang & drop point: zona memakai nilai di `config/lokasi.json`; staging boleh memakai koordinat uji.
- #4 tarif ongkir: field kosong di panel admin; checkout antar rumah belum bisa dipakai sebelum diisi.
- #2 nilai KPI COD: pakai usulan di `keputusan.md` #2 sebagai default yang bisa diubah admin.
- #5 data badan usaha di `docs/legal/`: mekanisme persetujuan berversi; teks final menyusul.
- #6 domain: base URL dari konfigurasi; staging memakai domain sementara.

| T-090 | Stabilkan LB-I-35 & TC-MG-018c (akar flaky CI) | Build & QA | Test Automation Engineer | kode | — | review (PR #111) |
