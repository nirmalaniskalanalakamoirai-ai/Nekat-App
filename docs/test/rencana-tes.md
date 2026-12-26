# T-011 — Rencana tes NEKAT

| Atribut | Nilai |
|---|---|
| Task | T-011 (non-kode), branch `task/T-011-rencana-tes` |
| Penyusun | Test Automation Engineer + API Tester (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Dipakai oleh | T-043 (E2E Playwright), T-044 (uji API & skenario harga), T-045 (CI/CD + staging), T-046 (gerbang rilis pilot) |
| Sumber wajib | `CLAUDE.md`; `project-specs/keputusan.md`; `project-specs/backlog.md` (T-011, T-043–T-046); `docs/flow/group-order.md` §11 (TC-GO-*), `docs/flow/pembayaran.md` §12 (TC-PAY-*, TC-COD-*), `docs/flow/ongkir-slot.md` §11 (TC-OS-*); `docs/spec/engine-harga.md` §9 (TC-HE-*), `docs/spec/T-008-komponen-ui.md` (TC-UI-*), `docs/spec/T-010-notifikasi-job.md` (TC-NJ-*); spesifikasi T-0xx lain di `docs/spec/` |
| Keputusan baru | RT-01–RT-09 di `project-specs/keputusan-terbuka.md` (section paling akhir) |
| Snapshot repo | `origin/main` 19 Des (setelah merge #59 T-040 dan #60 T-037): 138 berkas tes vitest, 36 di antaranya integrasi PostgreSQL (`*.int.test.ts`) |

Dokumen ini **tidak mengisi angka bisnis**: harga, modal, margin, β, TTL, tarif, PPN, minimum belanja, dan kapasitas tidak ditulis di sini. Di mana sebuah tes butuh nilai, yang dipakai adalah **nilai fiktif** buatan factory di lingkungan uji. Nilai production diisi pemilik lewat panel.

---

## 0. Prinsip

1. **Piramida dulu.** Aturan uang dan harga dibuktikan di unit dan integrasi PG. E2E hanya untuk perjalanan pengguna yang risikonya justru ada di sambungan antarbagian: UI ↔ API ↔ worker ↔ Xendit ↔ outbox WA. Rinciannya di §2.
2. **Setup lewat API/fixture, assert lewat UI.** Login, produk, konfigurasi, saldo awal, dan akun beku disiapkan lewat fixture (RT-01, RT-03). Langkah yang sedang diuji saja yang diklik.
3. **Tanpa sleep.** Tes menunggu kondisi: assertion web-first, `waitForResponse`, URL, atau polling status API dengan `expect.poll`. `waitForTimeout` dilarang. Untuk mengatur waktu (cut-off, TTL), kita memajukan data waktu secara terkendali (RT-02), bukan menunggu jam berjalan.
4. **Tiap tes memiliki datanya sendiri.** Setiap tes E2E membuat zona/slot, produk, dan akun sendiri. Cut-off berlaku per slot, jadi slot terpisah membuat tes aman dijalankan paralel. Tes tidak boleh bergantung pada "akun seed" bersama.
5. **Pemilih elemen gaya pengguna.** Urutan prioritas: `getByRole`/`getByLabel`/`getByText`. Saat ini `apps/web/src` belum punya satu pun `data-testid`. `data-testid` baru ditambahkan bila semantik tidak cukup, dan itu dikerjakan di T-043 lewat PR UI biasa.
6. **Setiap kegagalan bisa di-debug dari artefak.** Untuk setiap kegagalan di CI, trace, screenshot, video, log konsol, dan log jaringan disimpan.
7. **Retry adalah alat ukur, bukan obat.** Lajur yang memblokir merge memakai `retries: 0`. Tes baru harus lulus `--repeat-each=10` sebelum merge. Tes yang flaky dikarantina dalam 24 jam dan dibuatkan tiket akar masalah.
8. **Data uji fiktif.** Semua nama, nomor HP, alamat, dan koordinat adalah fiktif. Nomor HP hanya dipakai di `WA_MODE=log`, kecuali nomor uji yang terdaftar sebagai HMAC di `WA_SANDBOX_NOMOR_IZIN`. Data uji tidak memakai harga asli maupun data Gudang asli.

---

## 1. Strategi lapisan

### 1.1 Ringkasan lapisan

| Lapisan | Tujuan | Alat | Lingkungan | Data uji | Kapan jalan | Status sekarang |
|---|---|---|---|---|---|---|
| **L1 Unit & properti** | Aturan murni: engine harga, pagar, tier, promo/β, ongkir/armada, cut-off, TTL, status pesanan, templat WA | vitest 5 (`pnpm test`), uji properti acak buatan sendiri (TC-HE-47, G8) | Node 22, tanpa I/O | Konstanta fiktif di berkas tes ("SEMUA ANGKA FIKTIF") | Setiap PR (CI job `verifikasi`) | **Kuat.** `packages/domain/src/**` (harga, promo, ongkir, grup/cutoff, pembayaran/ttl, notifikasi) |
| **L1b Komponen web** | Render & logika halaman: kartu, detail, checkout, grup, link WA | vitest + `react-dom/server` `renderToStaticMarkup`; logika murni (`logika.ts`, `terbit.ts`) | Node, tanpa browser | Respons API tiruan (`contoh.test-util.ts`) | Setiap PR | **Baik untuk statis**. Fokus, scroll, polling, dan klik nyata belum diuji (T-033c §5: ini tugas T-043) |
| **L2 Integrasi PG** | Invarian DB (CHECK, trigger, append-only), transaksi uang, race/paralel, idempotensi job | vitest + PostgreSQL nyata (`DATABASE_URL_TEST`; tes `describe.skipIf` bila kosong) | CI: service `postgres:17`. Lokal/laporan: PostgreSQL 16 (lihat **RT-04**) | Skema dimigrasi per berkas; baris fiktif dibuat di tes | Setiap PR | **Kuat.** 36 berkas `*.int.test.ts` (ledger, cut-off, TTL, webhook, checkout, promo, harga, pengiriman, WA) |
| **L3 API (HTTP)** | Kontrak rute: status code, galat, autentikasi/CSRF/TOTP, IDOR, rate limit, body jahat | vitest + `app.inject` Fastify (in-process) di atas PG nyata; adapter Xendit/WA/Gudang memakai mock HTTP | Sama dengan L2 | Factory fiktif + gateway palsu | Setiap PR | **Baik per rute.** Belum ada matriks skenario harga lintas rute (katalog → grup → checkout → cut-off) dan belum ada inventaris otomatis "setiap rute punya tes lintas akun" (M10). Ini isi T-044, lihat §3 |
| **L4 E2E Playwright** | Perjalanan pembeli dan admin di browser nyata, sampai worker & webhook | `@playwright/test`, project `mobile-chromium` (390×844) wajib, `webkit` (iOS) nightly | **Lajur A (CI):** API + worker + web build di runner, PG service, Xendit mock HTTP, `WA_MODE=log`. **Lajur B (staging):** Xendit sandbox mode test, webhook publik (RT-05) | Fixture seed uji (RT-03): zona/slot/produk/konfigurasi fiktif per tes | A: setiap PR (blokir setelah stabil). B: nightly + sebelum rilis | **Belum ada.** Playwright hanya pernah dipakai manual untuk screenshot QA (T-027/T-028/T-037) |
| **L5 Keamanan** | Rahasia bocor, dependensi rentan, akses data, header, celah umum | gitleaks (CI job `rahasia`), `pnpm audit --prod --audit-level=high` (CI job `audit`), tes IDOR di L2/L3, review AI-Generated Code Auditor; usulan DAST baseline di staging (RT-08) | CI + staging | Tanpa data asli | Setiap PR (gitleaks, audit); sebelum rilis (audit agen, DAST) | **Sebagian.** gitleaks & audit sudah ada (image gitleaks belum dipin digest, TODO T-045). DAST belum |
| **L6 Beban ringan** | Bukti kapasitas teknis pilot: tidak ada efek ganda di bawah beban, lag job wajar | Alat ditentukan di RT-07 (kandidat: k6 atau autocannon). Untuk race, tes paralel L2 tetap jadi sumber utama | Staging saja, **tidak pernah production** | Ribuan akun/grup fiktif dari fixture seed | Sebelum rilis pilot + setelah perubahan job besar | **Belum ada.** Race kecil sudah tercakup L2 (10× terbit paralel, 10× webhook paralel, 8 worker cut-off) |

### 1.2 Catatan per lapisan

**L1/L2 (pertahankan):**

- Aturan uang tetap dibuktikan di L1 + L2. Tes uang tidak boleh dipindah ke E2E.
- Rujukan TC-* di nama tes sudah konsisten untuk TC-HE, TC-OS, TC-PAY, TC-UI, dan sebagian TC-NJ. Untuk TC-GO, banyak skenario sudah diuji tetapi **tanpa ID di nama tes**. Usulan untuk T-044: tambahkan ID TC-GO ke judul `it(...)` yang sudah ada, supaya matriks ini bisa dicek otomatis lewat `grep`.
- Versi PostgreSQL di CI (`postgres:17`) berbeda dengan versi yang tercatat di progress/laporan (PG16). Staging dan production harus memakai versi yang sama dengan CI. Ini diputuskan di RT-04.

**L3 (T-044):**

- Tetap memakai `app.inject` di atas PG nyata untuk sebagian besar matriks, karena cepat dan deterministik.
- Tambahan **smoke HTTP hitam** ke staging yang read-only atau memakai data uji sendiri: health, katalog, 401/403 tanpa sesi, dan webhook token salah → 401.
- Tambahan **meta-tes inventaris rute**: daftar semua rute Fastify yang punya parameter id, lalu pastikan setiap rute itu punya tes akses lintas akun → 404 (M10, T-004).

**L4 (T-043):**

- **Lajur A (deterministik, CI).** Kebutuhan: API, worker, dan `vite preview` jalan di runner; PG service; Xendit diganti server mock HTTP yang meniru Payments API v3 dan bisa "membayar" lalu mengirim webhook bertoken; `WA_MODE=log`; `INVENTORY_SOURCE=local`. Login memakai `POST /api/dev/otp-terakhir`, yang hanya tersedia di development/test.
- **Lajur B (staging).** Xendit sandbox mode test dengan simulasi pembayaran (endpoint simulasinya harus diverifikasi di X-01). Webhook datang dari Xendit ke URL HTTPS publik staging. Lajur ini mulai **tidak memblokir**, lalu menjadi syarat rilis (§4).
- Fixture: sesi admin worker-scoped (TOTP dibangkitkan dari rahasia admin uji di secret store); akun pembeli per tes; zona/slot per tes.
- Artefak (`trace: retain-on-failure`, screenshot, video, konsol, HAR) diunggah saat gagal.

**L5 (T-046):** daftar periksa lengkap di §4.

**L6:** target diambil dari spesifikasi yang sudah ada (TC-NJ-37: laju WA ≤ `WA_KIRIM_PER_DETIK`, tanpa pesan ganda, lag cut-off sesuai spesifikasi). Skenario minimum:

- banyak grup ber-cut-off di satu slot (J-05);
- badai webhook PAID dan replay;
- ledakan OTP terhadap anggaran global (`OTP_ANGGARAN_*`);
- penerbitan tagihan paralel lintas grup yang memperebutkan stok.

Hasil yang dinilai: **tidak ada efek ganda** (ledger, WA, picking) dan **tidak ada 5xx selain 503 + Retry-After yang memang dirancang**.

### 1.3 Data uji fiktif

| Jenis | Aturan |
|---|---|
| Produk & harga | Dibuat factory per tes, dengan nama berawalan "Produk Uji". Modal dan harga level adalah nilai fiktif yang memenuhi atau sengaja melanggar pagar sesuai skenario. Tidak menyalin harga dari Gudang atau dari dokumen bisnis |
| Konfigurasi (`invoice.ttl_menit`, `pembayaran.tenggang_detik`, `grup.min_akun`, `grup.minimum_belanja_rp`, `promo.batas_bawah_bp` (β), `slot.min_menit_grup_baru`, `biaya_admin.per_akun_per_grup`, tarif & kapasitas armada, PPN) | Diisi fixture seed uji (RT-03) **hanya** di DB uji/staging, dengan nilai fiktif yang dipilih per skenario. Fixture **menolak jalan** bila `NODE_ENV=production`. Tes yang menguji "kosong = gagal tertutup" sengaja mengosongkannya |
| Zona & drop point | `config/lokasi.json` versi uji, dengan koordinat fiktif. Geolokasi browser diatur lewat opsi `geolocation` + `permissions` Playwright |
| Akun & nomor HP | Dibangkitkan per tes. Hanya dipakai di `WA_MODE=log`. Lajur sandbox WA memakai nomor uji yang terdaftar sebagai HMAC (`WA_SANDBOX_NOMOR_IZIN`) dan tidak ditulis di repo |
| Admin | Dibuat lewat CLI `admin:buat` di lingkungan uji. Rahasia TOTP-nya disimpan di secret store CI, tidak di repo |
| Pembayaran | Lajur A: mock HTTP Xendit. Lajur B: kunci `xnd_development_…` dan callback token mode test dari dashboard Xendit, disimpan di secret store staging |
| Gudang | `INVENTORY_SOURCE=local` dengan stok fiktif. Mode `gudang` hanya diuji dengan mock HTTP (sudah ada di `gudang.int.test.ts`) |

---

## 2. Matriks skenario E2E alur utama (T-043)

**Kolom "Kesiapan" menjawab: bisakah tes E2E ini ditulis sekarang?**

- **Siap**: fiturnya sudah ada; tes bisa ditulis begitu prasyarat umum §5 terpenuhi.
- **Sebagian**: hanya sebagian langkah bisa lewat UI, atau hanya satu lajur yang bisa jalan.
- **Terhalang**: ada penghalang spesifik di luar prasyarat umum.

Kolom "Cakupan lapisan bawah" menunjukkan tes L1–L3 yang sudah membuktikan aturan di balik langkah itu. E2E **tidak mengulang** aturan tersebut; E2E hanya membuktikan sambungannya.

### 2.1 Alur utama

| ID | Langkah / skenario | Setup (API/fixture) | Verifikasi di browser | TC rujukan | Cakupan lapisan bawah | Kesiapan |
|---|---|---|---|---|---|---|
| E2E-01 | Pilih zona di `/zona` (titik dalam radius → zona tersimpan; luar radius → pesan luar zona) | Lokasi uji + `geolocation` | Zona tampil di kepala katalog; luar zona → teks galat, tanpa katalog berharga | TC-OS-29 | `packages/domain/src/zona.test.ts`, `apps/web/src/zona/simpanan.test.ts`, `packages/shared/src/konfig-lokasi.test.ts` | Siap |
| E2E-02 | Katalog: kartu, harga aktif/coret, stok habis, tanpa istilah internal | Produk uji tayang + satu produk stok 0 | Kartu tampil; "Stok habis, segera distok"; DOM tanpa "Mitra", "drop point", "modal", "tier", "MOQ" | TC-UI-02/04/06/08, TC-OS-32, TC-HE-15 | `apps/web/src/komponen/KartuProduk/KartuProduk.test.ts`, `apps/web/src/halaman/Katalog.test.ts`, `apps/api/src/katalog.test.ts` | Siap |
| E2E-03 | Detail produk: harga satuan default **sama** dengan kartu (PG-6); pilih satuan jual | Produk dengan ≥2 satuan jual | Dari `waitForResponse` daftar katalog dan detail, `harga.hargaSatuan`/`harga.hargaBelanjaBareng`/`promo` identik (field versi T-008 seperti `hargaCoret`/`keteranganHarga` menyusul bila API katalog menambahkannya), dan teks harga kartu = teks harga detail; promo di chip terpisah | TC-UI-01/03/20/21/25, TC-HE-14, TC-GO-47 | `apps/web/src/halaman/DetailProduk.test.ts` (render kartu vs detail dari respons sama), `apps/api/src/admin/harga.int.test.ts` (kartu = detail = pratinjau) | Siap (perbandingan dengan halaman grup menyusul setelah DP-04) |
| E2E-04 | Masuk OTP → sesi → kembali ke halaman asal | Lajur A: ambil OTP lewat `/api/dev/otp-terakhir` | Sesi aktif: halaman berlogin (mis. `/pesanan`) terbuka tanpa diarahkan ke `/masuk`; redirect `?kembali=` benar. `/akun` (H-13) masih placeholder, jadi tidak dipakai | TC-NJ-01, TC-GO-61 | `apps/api/src/masuk/masuk.int.test.ts`, `apps/web/src/masuk/tujuan.test.ts` | Siap di lajur A; lajur B menunggu **RT-01** |
| E2E-05 | S&K: belum setuju → diarahkan ke `/persetujuan` sebelum buat/ikut grup; setuju → lanjut | Dokumen legal dimuat (`db:muat-legal --izinkan-draf` di lingkungan uji) | Halaman S&K tampil; setelah setuju, aksi grup berhasil; versi baru wajib setuju ulang | T-017 (F-23) | `apps/api/src/legal/legal.int.test.ts`, `packages/db/src/persetujuan-legal.int.test.ts`, `apps/api/src/grup/grup.int.test.ts` ("S&K belum disetujui") | Siap |
| E2E-06 | Buat grup `/grup/baru`: pilih slot & drop point → "Buat grup & ajak tetangga" → `/g/KODE` + bagikan WA | Slot DIBUKA milik tes | URL `/g/[A-Z0-9]{6}`; link wa.me berisi link grup tepat sekali; tanpa "Rp"/"Mitra" di pesan | TC-GO-01, TC-UI-39b/40/41/46/48 | `apps/api/src/grup/grup.int.test.ts`, `apps/web/src/grup/link.test.ts` | Siap |
| E2E-07 | Ikut grup dari link oleh akun ke-2 dan ke-3 (context browser terpisah); akun yang sama gabung dua kali | Grup dari E2E-06 | "Ikut grup" → anggota; gabung ulang → tetap 1 akun | TC-GO-06, TC-GO-57 | `apps/api/src/grup/grup.int.test.ts` (paralel gabung), `apps/api/src/checkout/checkout.int.test.ts` (LG-01) | Siap |
| E2E-08 | Tambah barang ke keranjang grup → progres "X/Y orang"; akun ke-3 → Harga Belanja Bareng berlaku | **Sementara lewat API** `PUT /api/grup/:kode/keranjang/:satuanJualId` | Progres & harga aktif di H-05/katalog berubah setelah refetch | TC-UI-12c/12g/14, TC-HE-16/18, TC-GO-02 | `apps/api/src/grup/grup.int.test.ts` ("akun ke-3 memicu AKTIF"), `apps/web/src/grup/progres.test.ts` | **Sebagian**: web belum bisa menambah barang ke grup (DP-04/U-03, CU-07) → **RT-06** |
| E2E-09 | Checkout `/checkout/:kode`: anggota "Siap · Rp…", host "Terbitkan tagihan" (konfirmasi dua langkah) → `/tagihan/:id` | Grup terpenuhi, semua anggota memilih drop point | Fokus & scroll kartu, tombol konfirmasi, navigasi ke tagihan (daftar klik nyata dari T-033c §5) | TC-GO-02/04/43/44, CK-11 | `apps/api/src/checkout/checkout.int.test.ts`, `apps/web/src/checkout/{logika,terbit,HalamanCheckout}.test.ts` | Siap |
| E2E-10 | Bayar QRIS/VA → instruksi tampil → pembayaran (mock/sandbox) → webhook → tagihan LUNAS di UI | Tagihan dari E2E-09 | Instruksi QR/VA tampil tanpa data sensitif lain; `expect.poll` status → "Lunas"; garis waktu pesanan "Dibayar" | TC-PAY-01/02/27, TC-GO-41 | `apps/api/src/tagihan/bayar.int.test.ts`, `apps/api/src/webhook/xendit.int.test.ts`, `packages/adapters/src/pembayaran/xendit.test.ts` | **Sebagian**: lajur A siap; lajur B terhalang X-01 + staging (K-19) |
| E2E-11 | Bayar dengan saldo (menutup penuh / sebagian + QRIS) | Saldo awal akun lewat fixture (RT-03) | Toggle saldo; rincian "saldo dipakai"; LUNAS tanpa Xendit bila saldo cukup | TC-GO-13/14, TC-PAY-05 | `packages/db/src/ledger-saldo.int.test.ts`, `apps/api/src/checkout/checkout.int.test.ts` (CK-11, R-3) | Siap |
| E2E-12 | Cut-off: harga final terkunci; harga turun → selisih masuk saldo; `/pesanan/:id` menampilkan kredit | Picu cut-off slot tes (**RT-02**) setelah harga level diturunkan lewat panel | Status "Harga final terkunci"; "Kredit Poin NEKAT" di `/pesanan/:id` = selisih. Riwayat saldo di `/saldo` menyusul, karena H-12 masih placeholder | TC-GO-23/12, TC-HE-26, TC-PAY-19 | `apps/worker/src/cutoff/cutoff.int.test.ts`, `apps/api/src/checkout/checkout.int.test.ts` ("alur penuh … selisih ke saldo pembayar") | Siap (RT-02 diputuskan: opsi a). **Ada** di T-043 (`apps/e2e/tests/alur-grup.spec.ts`; harga diturunkan lewat fixture, bukan panel) |
| E2E-13 | Status pesanan + WA mode log: H-11 berjalan/selesai/batal; WA sesuai transisi | Alur E2E-09–E2E-12 | Garis waktu `/pesanan/:id`; baris `pesan_wa` berstatus LOG dengan templat yang benar, dicek lewat fixture baca (RT-03) | T-035, TC-NJ-01/05/27 | `apps/worker/src/wa/wa.int.test.ts`, `apps/api/src/pesanan/pesanan.int.test.ts`, `packages/domain/src/notifikasi/pengirim-wa.test.ts` | Siap. **Ada** di T-058 (`pengiriman-admin.spec.ts`: dikunci → siap diambil/diantar → diterima; `grup-gagal.spec.ts`: tagihan terbit → kedaluwarsa → grup batal / batal dana). Cek WA lewat fixture baca DB uji `fixtures/wa.ts` (PL-12 lajur A): `pesan_wa` LOG untuk template kritis; template tidak kritis boleh DITUNDA jam tenang 21–07 WIB |
| E2E-14 | Admin: daftar picking & daftar antar setelah cut-off | Sesi admin (TOTP) + grup HARGA_TERKUNCI | Picking tanpa nama/HP/alamat; unduh kontak hanya dengan `pii.lihat` + TOTP ulang | TC-OS-33b/34, TC-NJ-28 | `apps/worker/src/pengiriman/pengiriman.int.test.ts`, `apps/api/src/admin/pengiriman.int.test.ts` | Siap. **Ada** di T-058 (`pengiriman-admin.spec.ts`): admin dibuat lewat CLI `cli-admin.js buat` (PL-11), masuk lewat form kata sandi + TOTP; picking tanpa nama/HP/alamat; unduh kontak terkunci sampai kode TOTP baru (tanpa kode → 403 `TOTP_WAJIB`), tercatat `pii.lihat`. Grup terkunci lewat API + RT-02 a. Uji izin `pii.lihat` negatif belum: peran seed `admin` juga memegang `pii.lihat` |
| E2E-15 | Admin ubah status paket (dikemas → dikirim/siap diambil → diterima); pembeli melihat status | Paket dari E2E-14 | Status maju di panel; status mundur ditolak; H-11 pembeli "Diterima"; WA-12/13/14 di log | T-040, F-28 | `apps/api/src/admin/pengiriman.int.test.ts`, `apps/worker/src/pengiriman/pengiriman.int.test.ts` | Siap. **Ada** di T-058 (`pengiriman-admin.spec.ts`: drop point & antar rumah, mundur → 422 `DITOLAK`) |
| E2E-16 | Tidak diambil di drop point (F-28) | Paket SIAP_DIAMBIL | Wajib TOTP; peserta DITERIMA; tanpa WA dan tanpa uang bergerak | PK-13, F-28 | Sama dengan E2E-15 | Siap. **Ada** di T-058 (`pengiriman-admin.spec.ts`) |
| E2E-17 | Jadwal kirim dipindah F-21 → anggota minta batal dari H-11 (AG-09) | Grup HARGA_TERKUNCI (picking ditunda), admin batal slot lewat API + TOTP | Kartu "Jadwal kirim dipindah"; "Batalkan pesanan" + konfirmasi → dana tersisa ke Poin NEKAT (saldo kembali ke saldo sebelum belanja), kunci `refund:{peserta}:SLOT_BATAL:{slot}`; anggota lain "Tetap kirim"; picking → paket hanya anggota yang tetap kirim | AG-09, F-21, TC-OS-28 | `packages/db/src/minta-batal-anggota.int.test.ts`, `apps/api/src/pesanan/minta-batal.int.test.ts`, `apps/web/src/pesanan/minta-batal.test.ts` | **Ada** di T-067 (`minta-batal-slot.spec.ts`) |

### 2.2 Cabang gagal

| ID | Skenario | Setup | Verifikasi di browser | TC rujukan | Cakupan lapisan bawah | Kesiapan |
|---|---|---|---|---|---|---|
| E2E-20 | Grup gagal < syarat: grup tanpa tagihan sampai cut-off, dan grup dengan akun lunas < `grup.min_akun` | Dua grup di slot tes; picu cut-off (RT-02) | Status "Grup gagal/batal" dan refund penuh terlihat di `/pesanan/:id` (kredit Poin NEKAT); tidak ada tagihan tambahan (`/saldo` H-12 masih placeholder) | TC-GO-10/32/55, TC-PAY-18/30 | `apps/worker/src/cutoff/cutoff.int.test.ts`, `apps/worker/src/ttl/ttl.int.test.ts` | Siap (RT-02 a). **Ada** di T-043 (`apps/e2e/tests/grup-gagal.spec.ts`, E2E-20a & 20b) |
| E2E-21 | TTL kedaluwarsa: anggota tidak bayar → J-01 → DIKELUARKAN, saldo yang dipakai kembali | Tagihan terbit + kedaluwarsa dimajukan (RT-02) | Halaman tagihan tanpa instruksi bayar, status "Kedaluwarsa/Dikeluarkan"; saldo yang dipakai kembali, terlihat di kredit `/pesanan/:id` | TC-GO-08/09/11, TC-PAY-06/17 | `apps/worker/src/ttl/ttl.int.test.ts`, `apps/api/src/checkout/checkout.int.test.ts` ("alur TTL") | Siap (RT-02 a: `diterbitkan_pada` & `kedaluwarsa_pada` digeser bersama, CHECK TTL tetap terpenuhi). **Ada** di T-043 (`grup-gagal.spec.ts`) |
| E2E-22 | Bayar terlambat: PAID setelah TTL → LUNAS_TERLAMBAT, seluruh dana ke saldo, tetap dikeluarkan | Seperti E2E-21, lalu mock/sandbox membayar | Kredit di `/pesanan/:id` = nominal pembayaran; pesanan tetap "Dikeluarkan" | TC-PAY-15/16/20, TC-GO-15 | `apps/api/src/webhook/xendit.int.test.ts`, `apps/worker/src/ttl/ttl.int.test.ts` | **Sebagian**: TTL lewat bisa lewat fixture (RT-02 a); "bayar" setelah TTL butuh pembayaran gateway yang belum bisa disimulasikan di lajur A (gateway palsu di memori API) → lajur B / X-01. Dicek ulang T-058: tetap terhalang (tidak ada jalur simulasi PAID di gateway palsu) |
| E2E-23 | Stok habis: (a) saat memilih, (b) saat terbit 422 `STOK_KURANG`, (c) setelah lunas lalu alokasi FIFO di cut-off | Stok lokal diatur lewat panel admin / fixture | (a) tombol "+" diganti teks habis; (b) pesan + "Lihat grup", tanpa tagihan; (c) refund baris di saldo (butuh RT-02) | TC-UI-06/06b/22, TC-GO-18/19/29, TC-PAY-21 | `apps/api/src/checkout/checkout.int.test.ts` (stok paralel), `apps/worker/src/cutoff/cutoff.int.test.ts` (FIFO), `apps/web/src/komponen/KartuProduk/KartuProduk.test.ts` | Siap. **Ada**: (a) di E2E-02 (`zona-katalog.spec.ts`, kartu "Stok habis" tanpa tombol tambah); (b)(c) di T-058 (`stok-habis.spec.ts`; stok diturunkan lewat fixture, tampilan checkout dibekukan terkendali `fixtures/jaringan.ts`). Catatan (c): akun yang tidak kebagian sama sekali melihat "Grup batal · RpX masuk Poin NEKAT" walau grupnya tetap jalan (lihat §2.4 temuan T-058) |
| E2E-24 | Harga berubah → 409 `CHECKOUT_BERUBAH` saat Siap/terbit | Admin mengubah harga level lewat panel setelah anggota membuka checkout | Kartu "Total berubah" (`role="alert"`, terfokus): "Tadi kamu melihat RpA. Total terbaru RpB." → "Setuju & Siap · RpB" | T-033c §3, CK-11, probe R4 | `apps/api/src/checkout/checkout.int.test.ts` (probe R4, modal basi), `apps/web/src/checkout/terbit.test.ts` | Siap. **Ada** di T-058 (`harga-berubah.spec.ts`: harga diubah lewat panel Harga & Margin + TOTP; polling anggota dibekukan sampai PUT /siap) |
| E2E-25 | Akun beku: akun dibekukan setelah gabung | Bekukan akun lewat fixture (RT-03) | `/checkout/:kode` dan `/tagihan/:id` → pesan "akun dibekukan" tanpa tombol coba lagi; progres grup turun. `/saldo` (H-12) & `/akun` (H-13) belum diverifikasi karena masih placeholder | TC-GO-48/49, TC-PAY-23 | `apps/api/src/pembeli/pembeli.int.test.ts`, `apps/api/src/grup/grup.int.test.ts`, `apps/worker/src/cutoff/cutoff.int.test.ts` | Siap. **Ada** di T-058 (`akun-beku.spec.ts`) |
| E2E-26 | Slot terlalu dekat cut-off / slot penuh saat buat grup | Slot dengan cut-off dekat; slot kapasitas penuh | Slot tidak bisa dipilih / pesan "Jadwal ini baru saja penuh…" | TC-OS-27, TC-UI-30/33, TC-GO-33 | `packages/domain/src/grup/grup.test.ts`, `apps/api/src/grup/grup.int.test.ts` | **Sebagian**: "penuh" (`SLOT_PENUH`, `pemakaian_slot`) belum dibangun. Bagian "terlalu dekat cut-off" **Ada** di T-058 (`slot-dekat.spec.ts`; server menjawab 409 `SLOT_TERLALU_DEKAT_CUTOFF`) |
| E2E-27 | Akses lintas akun dari browser: akun B membuka `/tagihan/:id` dan `/pesanan/:id` milik A | Dua akun | "Tidak ditemukan", tanpa data A | TC-PAY-24, TC-GO-46 | `apps/api/src/tagihan/bayar.int.test.ts`, `apps/api/src/pesanan/pesanan.int.test.ts` | Siap |
| E2E-28 | Host bayar semua (mode HOST): anggota melihat "Tagihanmu dibayar oleh host"; selisih cut-off ke saldo host | Grup terpenuhi; host memilih bayar semua | Daftar samaran tanpa HP/alamat; anggota tanpa tombol bayar; saldo host bertambah setelah cut-off | TC-GO-07/12/58, TC-PAY-19 | `apps/api/src/checkout/checkout.int.test.ts` (HOST, R-3), `apps/api/src/pesanan/pesanan.int.test.ts` | Siap. **Ada** di T-058 (`host-bayar-semua.spec.ts`) |

### 2.2b Beli sendiri (pesanan individu, T-051 / T-052a)

Ditambahkan T-043 (matriks awal disusun sebelum F-27). Keranjang lokal → `/checkout/sendiri`.

| ID | Skenario | Setup | Verifikasi di browser | Cakupan lapisan bawah | Kesiapan |
|---|---|---|---|---|---|
| E2E-33 | Beli sendiri, ambil di drop point, bayar penuh dengan Saldo NEKAT | Produk uji + saldo awal fixture | Rincian barang & total harga satuan; status "dibuat dan sudah dibayar dengan Saldo NEKAT"; `/pesanan` bagian "Beli sendiri" → Lunas | `apps/api/src/pesanan-individu/pesanan-individu.int.test.ts` | Siap. **Ada** (`apps/e2e/tests/beli-sendiri.spec.ts`) |
| E2E-34 | Beli sendiri, antar ke rumah: tambah alamat (titik GPS dalam zona) → ongkir → tagihan QRIS | Produk uji; tarif armada uji; `geolocation` | Alamat tersimpan & terpilih; ongkir > 0; tagihan dengan instruksi QRIS (gateway palsu) | `apps/api/src/alamat/alamat.int.test.ts`, `apps/api/src/ongkir/ongkir.int.test.ts` | Siap. **Ada** (lunas lewat QRIS = lajur B) |
| E2E-35 | COD: akun layak COD memilih bayar di tempat; akun belum layak tidak melihat opsi COD; penyelesaian four-eyes di panel | Status COD akun lewat fixture (RT-03, jalur job KPI: baris netral → log + UPDATE per minggu); 2 admin CLI | Opsi COD tampil/tersembunyi sesuai kelayakan (hanya antar rumah); pesanan COD tanpa batas bayar; admin A catat tunai (TOTP) → admin B setujui → LUNAS; ditolak saat diantar → DIBATALKAN, saldo kembali | `packages/db/src/cod.int.test.ts`, `apps/api/src/admin/cod.int.test.ts` | Siap. **Ada** di T-058 (`cod.spec.ts`) |

### 2.3 Lintas halaman

| ID | Skenario | Verifikasi | TC rujukan | Kesiapan |
|---|---|---|---|---|
| E2E-30 | Lebar 320 px dan zoom 200% di katalog, detail, checkout, tagihan | `scrollWidth ≤ clientWidth`; target sentuh terukur ≥ ukuran T-007; banner PWA tidak menutupi CTA | TC-UI-13/56 | Siap. **Ada** di T-058 (`lintas-halaman.spec.ts`: 320 px ≈ zoom 400% di 1280 px; tombol "+" ≥ 48 px). Banner PWA belum dicek (service worker diblokir di suite) |
| E2E-31 | Offline (`context.setOffline(true)`) | Harga "—", "+" nonaktif, pita offline; jadwal slot tidak bisa dipilih; online lagi → muat ulang | TC-UI-10/38 | Siap. **Ada** di T-058 (`lintas-halaman.spec.ts`: katalog + "Buat pesanan" beli sendiri; pilihan slot offline belum) |
| E2E-32 | Aksesibilitas otomatis halaman utama (axe) + navigasi keyboard pemilih satuan/slot | Tanpa pelanggaran serius; panah memilih opsi aktif | TC-UI-27/12h/57 | Siap, belum ditulis: butuh dependensi `@axe-core/playwright` (belum ada di lockfile; tambah lewat PR dependensi) |

### 2.4 Ringkasan kesiapan E2E

| Status | Jumlah | ID |
|---|---|---|
| Siap | 27 | E2E-01–07, 09, 11–16, 20, 21, 23, 24, 25, 27, 28, 30–35 |
| Sebagian | 4 | E2E-08 (DP-04, barang lewat API), E2E-10 (LUNAS QRIS butuh lajur B), E2E-22 (bayar setelah TTL butuh gateway), E2E-26 (slot penuh belum dibangun) |
| Terhalang | 0 | — (RT-02 diputuskan 21 Des: opsi a) |
| **Total** | **31** | **Diimplementasikan T-043 (lajur A, `apps/e2e`):** E2E-01–07, 08 (API), 09, 10 (instruksi QRIS), 11, 12, 20, 21, 27, 33, 34. **T-058:** 13, 14, 15, 16, 23 (b/c; a di E2E-02), 24, 25, 26 (bagian terlalu dekat cut-off), 28, 30, 31, 35. Belum: 22 (gateway), 26 slot penuh (belum dibangun), 32 (axe) |

**Catatan T-058 (lajur A).**

- **Admin uji (PL-11):** `fixtures/admin.ts` menjalankan CLI operator `apps/api/dist/cli-admin.js buat` (stdin: kata sandi, lalu kode authenticator dihitung dari "Kunci manual" yang dicetak). Kunci `ADMIN_TOTP_KUNCI`/`ADMIN_HMAC_KUNCI` acak per run dan diteruskan `scripts/jalankan.js` (`E2E_ADMIN_*`). Kode TOTP per admin memakai langkah yang naik ketat (server menolak langkah yang sudah/lebih lama dipakai, jendela ±1); bila jatah jendela habis tes menunggu langkah maju lewat `expect.poll` (maks. ±30 dtk), bukan sleep.
- **Batas laju masuk admin** di-hardcode 10/menit per IP (tidak ada env). Tumpukan E2E kini memakai `TRUST_PROXY=127.0.0.1` (server web uji = reverse proxy lokal) dan tiap "laptop admin" uji membawa `X-Forwarded-For` alamat TEST-NET sendiri; permintaan pembeli tetap 127.0.0.1.
- **WA (PL-12):** `fixtures/wa.ts` membaca `outbox` + `pesan_wa` dari DB uji dan memicu `wa-kirim` sekali; template tidak kritis boleh tertunda jam tenang (hardcode 21–07 WIB), jadi tes tidak bergantung jam dinding.
- **Tampilan basi terkendali:** `fixtures/jaringan.ts` menjawab polling pratinjau checkout dengan respons pertama sampai mutasi pemicu dikirim (E2E-23b, E2E-24), menggantikan ketergantungan pada interval polling 30 dtk.
- **Temuan (UX, butuh keputusan produk, bukan bug kode):** pada alokasi FIFO cut-off (E2E-23c), akun yang tidak kebagian barang sama sekali melihat status H-11 "Grup batal · RpX masuk Poin NEKAT" padahal grupnya tetap jalan untuk anggota lain. Teks yang lebih tepat (mis. "Stok habis · RpX masuk Poin NEKAT") perlu diputuskan pemilik T-035; tes saat ini hanya mengunci bagian kredit.

Tidak masuk matriks karena fiturnya belum dibangun:

- COD (TC-COD-01–16; T-034, T-042);
- terbit otomatis K-39 (TC-NJ-17–19);
- antar rumah dari web (CU-03; hanya ada di API/ongkir);
- adapter ongkir eksternal (TC-OS-08–10/12);
- webhook status WA (TC-NJ-10/46; SP-05);
- import CSV (TC-HE-40–44; T-038 sudah masuk, baris API-A12 Tercakup di L1/L3; E2E belum).

Saat fitur-fitur itu selesai, task masing-masing menambah baris ke matriks ini.

---

## 3. Matriks uji API & skenario harga (T-044)

**Status:**

- **Tercakup**: ada tes otomatis yang membuktikan aturan di lapisan yang tepat. Berkasnya disebut di baris.
- **Sebagian**: hanya sebagian cabang yang diuji, hanya di unit tanpa jalur HTTP/DB padahal jalur itu berisiko, atau fiturnya belum lengkap.
- **Belum**: belum ada tes.

> **Pembaruan T-044 (merge setelah #62, #64, #65).** Status di bawah sudah memuat tes T-044: B11, B12, B17, B18, B19, C10 → Tercakup; G12 → Tercakup (termasuk rute T-038 impor & T-041 laporan); A09 → Tercakup setelah TEMUAN T-044 #1 diperbaiki di #64 (T-023b); A12 → Tercakup (tes T-038). Judul tes lama yang membuktikan baris bertanda TC-GO kini diberi ID TC-GO (tanpa perubahan logika) agar matriks bisa dicek dengan `grep`.

Path disingkat: `api/` = `apps/api/src/`, `worker/` = `apps/worker/src/`, `domain/` = `packages/domain/src/`, `db/` = `packages/db/src/`, `adapters/` = `packages/adapters/src/`, `web/` = `apps/web/src/`.

### 3.1 Pagar harga (≥ modal, urutan level)

| ID | Skenario | TC | Status | Berkas tes |
|---|---|---|---|---|
| API-A01 | Modal kosong / ≤ 0 / pecahan → tidak tayang, tanpa harga 0, tanpa pembulatan | TC-HE-01 | Tercakup | `domain/harga/hitung.test.ts` |
| API-A02 | Harga = modal (`MARGIN_NOL`) / < modal / persen negatif ditolak di engine, panel (422), dan DB | TC-HE-05/06, P-16, AH-03 | Tercakup | `domain/harga/hitung.test.ts`, `api/admin/harga.int.test.ts`, `db/admin-harga.int.test.ts` |
| API-A03 | Urutan Satuan ≥ Mitra Grosir ≥ Franchise (sama boleh; level nonaktif tetap ditolak di panel/DB) | TC-HE-08/09/10, AH-01/02 | Tercakup | `domain/harga/hitung.test.ts`, `db/admin-harga.int.test.ts`, `api/admin/harga.int.test.ts` |
| API-A04 | Persen yang menghasilkan pecahan rupiah → tidak dipakai / simpan ditolak | TC-HE-03/04, AH-04 | Tercakup | `domain/harga/hitung.test.ts`, `api/admin/harga.test.ts` |
| API-A05 | PPN: produk kena PPN tanpa faktor → tidak tayang; pagar memakai nilai tanpa PPN | TC-HE-12/13, K-28 | Sebagian | `domain/harga/hitung.test.ts`, `domain/grup/cutoff.test.ts`. Input tarif/DPP PPN belum dibangun (AH-07), jadi jalur API dengan PPN terisi belum bisa diuji |
| API-A06 | Harga kartu = detail = halaman grup = pratinjau (PG-6) | TC-HE-14, TC-GO-47, TC-UI-01/25 | Sebagian | `api/admin/harga.int.test.ts` (kartu = detail = pratinjau), `web/halaman/DetailProduk.test.ts`. Halaman grup & E2E belum (E2E-03) |
| API-A07 | Snapshot tagihan tidak berubah saat modal/harga diubah admin | TC-HE-21, TC-GO-22, K-15 | Tercakup | `db/admin-harga.int.test.ts` |
| API-A08 | Tagihan tidak pernah di bawah modal terkini (modal basi, CHECK 0014) | P-10, CK-11 | Tercakup | `api/checkout/checkout.int.test.ts` |
| API-A09 | Modal kedaluwarsa (> batas P-10) → tampilan/terbit/cut-off ditahan | TC-HE-39, TC-GO-21 | Tercakup | `apps/api/src/katalog.test.ts:321` (snapshot basi → "tidak diketahui"), `packages/domain/src/checkout/susun.test.ts:231` (P-10 → `STOK_SEDANG_DICEK`), `api/checkout/gudang-slot.int.test.ts` (terbit dengan modal Gudang basi → 503), `worker/cutoff/skenario-harga.int.test.ts` (port harga nyata atas PG: modal segar → terkunci; modal kosong → DITAHAN `HARGA_TIDAK_TERSEDIA`). `worker/cutoff/temuan-modal-basi.int.test.ts` (cut-off dengan modal Gudang basi → DITAHAN `HARGA_TIDAK_TERSEDIA`, tanpa ledger; TEMUAN T-044 #1 diperbaiki di #64) |
| API-A10 | Overflow angka → galat eksplisit, bukan hasil salah | TC-HE-45 | Tercakup | `domain/harga/hitung.test.ts`, `api/grup/grup.int.test.ts` (DoS overflow) |
| API-A11 | Properti acak: PG-1/2/7/8, K ≥ 0, Σ alokasi = total, tanpa non-integer | TC-HE-46/47 | Tercakup | `domain/harga/hitung.test.ts` |
| API-A12 | Import CSV harga/modal (format, sel kosong, rokok/bir, pratinjau-terapkan) | TC-HE-40–44 | Tercakup | `domain/admin/impor-csv.test.ts` (TC-HE-40 format sel, BOM/pemisah, formula ditolak, modal pecahan ditolak), `domain/admin/impor-rencana.test.ts` (sel kosong = tidak berubah P-11, rokok/bir ditolak P-24, pagar harga/kemasan per produk IC-03, properti acak), `api/admin/impor.int.test.ts` (PG: pratinjau → terapkan, SAVEPOINT per produk + pagar DB 0018 (TC-HE-44), paralel/idempoten, izin & TOTP), `api/admin/impor.test.ts`, `web/admin/impor.test.ts` |

### 3.2 Tier & jenis harga (grup, satuan, MOQ, cut-off)

| ID | Skenario | TC | Status | Berkas tes |
|---|---|---|---|---|
| API-B01 | Katalog: `hargaAktif = Hi`, `hargaGrup = Hg` | TC-HE-15 | Sebagian | `api/katalog.test.ts` (tayang/tidak tayang per pagar), `web/komponen/KartuProduk/KartuProduk.test.ts` (render). Belum ada assert bahwa respons katalog memuat `hargaGrup = Hg` |
| API-B02 | Syarat grup terpenuhi → Harga Mitra Grosir walau 1 pcs | TC-HE-16/20, K-09/K-14 | Tercakup | `domain/harga/baris.test.ts`, `domain/grup/grup.test.ts`, `api/grup/grup.int.test.ts` |
| API-B03 | Akun cukup tetapi total < minimum → harga satuan + perbandingan | TC-HE-17, TC-GO-04, K-18 | Tercakup | `domain/grup/grup.test.ts`, `domain/checkout/susun.test.ts`, `api/checkout/checkout.int.test.ts` (CK-11/P11) |
| API-B04 | Akun berbarang kurang → `KURANG_AKUN`; host tanpa barang tidak dihitung | TC-HE-18, TC-GO-03 | Tercakup | `domain/checkout/susun.test.ts`, `domain/grup/grup.test.ts`, `api/checkout/checkout.int.test.ts` |
| API-B05 | MOQ grosir terpenuhi walau syarat grup belum → `GROSIR_MOQ` | TC-HE-19, TC-GO-05, P-05 | Sebagian | `domain/harga/baris.test.ts`, `domain/checkout/susun.test.ts`. Belum ada skenario HTTP checkout yang menerbitkan baris `GROSIR_MOQ` |
| API-B06 | Mitra Grosir kosong → harga satuan + `GROSIR_TIDAK_TERSEDIA` | TC-HE-11, K-27 | Tercakup | `domain/harga/hitung.test.ts`, `domain/grup/grup.test.ts` |
| API-B07 | Cut-off harga turun → F = Hc, selisih (D − F) × a ke saldo pembayar | TC-HE-26, TC-GO-23 | Tercakup | `domain/grup/cutoff.test.ts`, `worker/cutoff/cutoff.int.test.ts`, `api/checkout/checkout.int.test.ts` (alur penuh) |
| API-B08 | Cut-off harga naik → F = D, tanpa tagihan tambahan | TC-HE-27, P-19 | Tercakup | `domain/grup/cutoff.test.ts` |
| API-B09 | Mode HOST: semua selisih ke saldo host | TC-GO-12, TC-PAY-19 | Tercakup | `api/checkout/checkout.int.test.ts` (R-3) |
| API-B10 | Cut-off modal ≥ D → DITAHAN, tanpa ledger/picking + WA-09 | TC-HE-28, TC-GO-24 | Tercakup | `domain/grup/cutoff.test.ts`, `worker/cutoff/cutoff.int.test.ts` |
| API-B11 | Nilai bersih setelah diskon < modal cut-off → DITAHAN | TC-HE-29, TC-GO-25, P-26 | Tercakup | `domain/grup/cutoff.test.ts`, `worker/cutoff/skenario-harga.int.test.ts` (baris DISKON di PG, modal naik → DITAHAN `DI_BAWAH_MODAL` tanpa ledger/picking; batas = modal → terkunci) |
| API-B12 | Kredit dibatasi pagar modal (biaya admin penyesuaian) | TC-HE-30, TC-GO-26, P-23 | Tercakup | `domain/grup/cutoff.test.ts`, `worker/cutoff/skenario-harga.int.test.ts` (harga turun, nilai bersih final = lantai modal, kredit = sisa; saldo = Σ ledger) |
| API-B13 | Alokasi parsial / a = 0 → refund unit tak teralokasi, FIFO waktu bayar | TC-HE-31/32, TC-GO-29/30 | Tercakup | `domain/grup/cutoff.test.ts`, `worker/cutoff/cutoff.int.test.ts` |
| API-B14 | Rerun/paralel cut-off → tanpa ledger, WA, atau picking ganda | TC-GO-31, TC-PAY-22/31, TC-NJ-23 | Tercakup | `worker/cutoff/cutoff.int.test.ts` (8 transaksi + 4 worker) |
| API-B15 | Lepas tahanan (G7) / batal admin (G8) / batas tahan F-13 | TC-GO-27/28 | Tercakup | `worker/cutoff/tahanan.int.test.ts`, `api/admin/grup.int.test.ts` |
| API-B16 | Grup dengan akun lunas < `grup.min_akun` saat cut-off → BATAL + refund seluruh dana (barang + biaya admin + ongkir − subsidi) ke pembayar | TC-GO-10, TC-HE-34, TC-PAY-18 | Tercakup | `apps/worker/src/cutoff/cutoff.int.test.ts:405`, `packages/domain/src/grup/cutoff.test.ts:230` |
| API-B17 | Gudang tak terjangkau saat checkout → 503 `STOK_SEDANG_DICEK`, tanpa tagihan | TC-GO-20, H14 | Tercakup | `apps/api/src/checkout/rute.test.ts`, `packages/domain/src/checkout/susun.test.ts`, `apps/web/src/checkout/logika.test.ts`, `api/checkout/gudang-slot.int.test.ts` (mode gudang, snapshot stok/modal > P-10 → 503 `STOK_SEDANG_DICEK` tanpa tagihan/reservasi; sinkron pulih → 201) |
| API-B18 | Cut-off: modal naik, nilai bersih − subsidi ongkir < modal → DITAHAN | TC-OS-22, P-26 | Tercakup | `packages/domain/src/grup/cutoff.test.ts` ("subsidi ongkir baris ikut lantai nilai bersih"), `worker/cutoff/skenario-harga.int.test.ts` (baris SUBSIDI_ONGKIR di PG → DITAHAN; kontrol: nilai bersih final ≥ modal × a + S, CHECK DB) |
| API-B19 | Penerbitan tagihan bersamaan dengan admin membatalkan slot → satu menang | TC-OS-35 | Tercakup | `apps/worker/src/cutoff/tahanan.int.test.ts` (F-21 batal slot, paralel ×4, deadlock), `api/checkout/gudang-slot.int.test.ts` (terbit vs batal slot serentak ×5: batal slot ditolak selama ada grup yang belum terkunci, termasuk saat terbit sedang berjalan (O-10), sehingga terbit selalu menang; tidak ada tagihan hidup di slot DIBATALKAN; slot batal → grup baru 409). Bila O-10 mengizinkan batal slot sebelum kunci harga, baris ini wajib ditinjau ulang |
| API-B20 | Peserta lunas membatalkan sebelum cut-off (refund penuh; grup tetap/BATAL) dan ditolak setelah cut-off | TC-GO-54/55/56, K-30 | Belum | Fitur batal oleh peserta belum dibangun (hanya batal grup/slot oleh admin) |

### 3.3 Diskon & gratis ongkir di bawah modal ditolak

| ID | Skenario | TC | Status | Berkas tes |
|---|---|---|---|---|
| API-C01 | Diskon dibatasi sampai `modal × q × (1 + β)`; sisa tidak dipindah | TC-HE-23, P-07, K-16 | Tercakup | `domain/promo/promo.test.ts`, `domain/checkout/susun.test.ts` |
| API-C02 | DB menolak baris di bawah modal / potongan melewati β (CHECK 0014) | P-07, K-16 | Tercakup | `api/checkout/checkout.int.test.ts` ("CHECK 0014") |
| API-C03 | β kosong → tanpa potongan (gagal tertutup); aktivasi aturan tanpa β ditolak; hanya owner yang mengubah β | DS-06 | Tercakup | `domain/promo/promo.test.ts`, `domain/checkout/susun.test.ts`, `api/admin/promo.int.test.ts`, `db/promo.int.test.ts` |
| API-C04 | Diskon tidak menumpuk (paralel juga) | TC-HE-22, TC-GO-38, P-15 | Tercakup | `domain/promo/promo.test.ts`, `db/promo.int.test.ts` |
| API-C05 | Gratis ongkir: minimal belanja dihitung sesudah diskon | TC-HE-35, TC-GO-35, TC-OS-20, P-13 | Tercakup | `domain/promo/promo.test.ts` |
| API-C06 | Gratis ongkir gagal pagar → `TIDAK_MEMENUHI_SYARAT` + jalan keluar; ongkir normal; tagihan tetap terbit | TC-HE-36, TC-GO-36, TC-OS-21, P-27 | Tercakup | `domain/promo/promo.test.ts`, `domain/checkout/susun.test.ts` |
| API-C07 | Pagar gabungan diskon + subsidi | DS-01 | Tercakup | `domain/promo/promo.test.ts` ("pagar memakai potongan diskon + subsidi bersama") |
| API-C08 | Alokasi subsidi ΣS = S_total; alokasi diskon Σ = total | TC-HE-24/37 | Tercakup | `domain/promo/promo.test.ts` |
| API-C09 | Mode HOST + gratis ongkir: satu subsidi di tagihan, baris per peserta | TC-OS-43 | Sebagian | `api/checkout/checkout.int.test.ts` (HOST + promo per akun). Subsidi ongkir mode HOST belum punya skenario khusus |
| API-C10 | Panel harga: dampak promo (AMAN/DIBATASI/TERBLOKIR) dan konfirmasi | AH-05 | Tercakup | `packages/domain/src/admin/harga.test.ts:422` (`dampakPromoHarga`), `api/admin/harga-promo.int.test.ts` (rute pratinjau/simpan: DIBATASI/TERBLOKIR → 422 `PERLU_KONFIRMASI` sebelum TOTP dipakai, tanda benar → 200 + log; dampak lama tidak diulang, memburuk diulang; tanpa β → tanpa peringatan) |
| API-C11 | Biaya admin kosong → tanpa baris; terisi → sekali per akun | TC-GO-39, TC-HE-25 | Tercakup | `domain/checkout/susun.test.ts`, `db/skema-transaksi.int.test.ts` |

### 3.4 Ongkir & armada

| ID | Skenario | TC | Status | Berkas tes |
|---|---|---|---|---|
| API-D01 | Pemilihan armada, pecah muatan, seri | TC-OS-01–05 | Tercakup | `domain/ongkir/hitung.test.ts` |
| API-D02 | Satu unit > kapasitas terbesar → `ARMADA_TIDAK_CUKUP` | TC-OS-06 | Tercakup | `domain/ongkir/hitung.test.ts` |
| API-D03 | Tanpa pembulatan; pecahan < Rp1 dibuang & dicatat | TC-OS-07, O-01 | Tercakup | `domain/ongkir/hitung.test.ts` |
| API-D04 | Tarif belum diisi → antar rumah 503 gagal tertutup, drop point tetap Rp0 | TC-OS-11 | Tercakup | `domain/ongkir/hitung.test.ts`, `api/ongkir/ongkir.int.test.ts` |
| API-D05 | Adapter ongkir eksternal & fallback sumber | TC-OS-08–10/12 | Belum | Adapter belum dibangun (hanya port `ONGKIR_JADI`) |
| API-D06 | Pembagian ongkir ke peserta antar rumah; sisa ke host / antar paling awal | TC-OS-13–15/39 | Tercakup | `domain/ongkir/hitung.test.ts`, `domain/checkout/susun.test.ts` |
| API-D07 | Mode HOST: satu angka ongkir, baris per peserta | TC-OS-16 | Sebagian | `api/checkout/checkout.int.test.ts` (HOST "ongkir per peserta"). Σ = ongkir grup tidak diuji tersendiri |
| API-D08 | Klien mengirim `ongkir_rp`/berat/nominal di body → diabaikan/400 | TC-OS-31, TC-GO-45 | Tercakup | `api/ongkir/rute.test.ts`, `api/checkout/checkout.int.test.ts` |
| API-D09 | Admin tarif: aktif tanpa tarif ditolak, kunci optimistik, append-only, log | — | Tercakup | `api/ongkir/ongkir.int.test.ts`, `db/ongkir.int.test.ts`, `api/admin/ongkir.test.ts` |
| API-D10 | Kapasitas slot: dua grup bersaing, `SLOT_PENUH`, pemakaian berkurang saat dikeluarkan | TC-OS-23/24/41/42 | Belum | Fitur `pemakaian_slot` di penerbitan belum dibangun |
| API-D11 | Slot terlalu dekat cut-off / ditutup | TC-OS-27, TC-GO-33 | Tercakup | `domain/grup/grup.test.ts`, `api/grup/grup.int.test.ts` |
| API-D12 | Luar zona / drop point zona lain / alamat akun lain | TC-OS-29, TC-GO-57 | Tercakup | `api/grup/grup.int.test.ts`, `api/checkout/checkout.int.test.ts`, `api/ongkir/ongkir.int.test.ts` |
| API-D13 | Ganti cara kirim setelah tagihan terbit → 409 | TC-OS-30 | Tercakup | `api/checkout/checkout.int.test.ts` (`TAGIHAN_SUDAH_TERBIT`), `api/checkout/rute.test.ts` |
| API-D14 | Payload tanpa PII: picking (tercakup); adapter ongkir (belum ada) | TC-OS-33/33b | Sebagian | `worker/pengiriman/pengiriman.int.test.ts` |
| API-D15 | Semua barang alokasi 0 → ongkir kembali (A8), rerun tidak ganda | TC-OS-19 | Tercakup | `worker/cutoff/cutoff.int.test.ts` |
| API-D16 | Penanggungan ongkir / kuotasi per invoice | TC-OS-40/46 | Belum | Belum ditulis (PK-14, menunggu K-44/ONG-06) |
| API-D17 | Muatan armada daftar antar (first-fit) | PK-05 | Tercakup | `worker/pengiriman/pengiriman.int.test.ts`, `domain/pengiriman/pengiriman.test.ts` |

### 3.5 Webhook idempoten & pembayaran

| ID | Skenario | TC | Status | Berkas tes |
|---|---|---|---|---|
| API-E01 | Token salah / panjang beda / ganda → 401 tanpa menyentuh DB; belum dikonfigurasi → 503 | TC-PAY-08/32, TC-GO-59 | Tercakup | `api/webhook/xendit.int.test.ts` |
| API-E02 | Body > batas → 413; bukan JSON → 400 | TC-PAY-32 | Tercakup | `api/webhook/xendit.int.test.ts` |
| API-E03 | PAID diulang / 10 paralel → satu transisi, satu event, `DUPLIKAT` | TC-PAY-09, TC-GO-41 | Tercakup | `api/webhook/xendit.int.test.ts` |
| API-E04 | EXPIRED sebelum PAID (GET = PAID) | TC-PAY-10 | Tercakup | `api/webhook/xendit.int.test.ts` |
| API-E05 | Payload PAID palsu / GET masih PENDING → 503, tanpa event | TC-PAY-11/25 | Tercakup | `api/webhook/xendit.int.test.ts` |
| API-E06 | Nominal beda → `NOMINAL_TIDAK_COCOK` + tinjauan | TC-PAY-12 | Tercakup | `api/webhook/xendit.int.test.ts`, `worker/ttl/ttl.int.test.ts` |
| API-E07 | `external_id` tak dikenal → `YATIM`, 200 | TC-PAY-13 | Tercakup | `api/webhook/xendit.int.test.ts` |
| API-E08 | GET timeout/5xx → 503 tanpa efek; ulang berhasil | TC-PAY-14 | Tercakup | `api/webhook/xendit.int.test.ts` |
| API-E09 | Bayar terlambat → `LUNAS_TERLAMBAT`, seluruh nominal ke saldo | TC-PAY-15, TC-GO-15 | Tercakup | `api/webhook/xendit.int.test.ts`, `worker/ttl/ttl.int.test.ts`, `worker/pembayaran/pembayaran.int.test.ts` |
| API-E10 | Race PAID vs J-01 | TC-GO-42, TC-PAY-16/17 | Tercakup | `worker/ttl/ttl.int.test.ts` |
| API-E11 | Pembayar dibekukan saat kredit → `DANA_DITAHAN`, tanpa ledger | TC-PAY-23 | Tercakup | `api/webhook/xendit.int.test.ts`, `worker/cutoff/cutoff.int.test.ts` |
| API-E12 | `xendit_ref` NULL → GET memakai `external_id` | TC-PAY-26 | Tercakup | `api/webhook/xendit.int.test.ts`, `api/tagihan/bayar.int.test.ts` |
| API-E13 | `POST /bayar` paralel / ganti metode / batal timeout / nominal minimum | TC-PAY-27/28/29 | Tercakup | `api/tagihan/bayar.int.test.ts` |
| API-E14 | Production dengan kunci test → gagal start | TC-PAY-33 | Tercakup | `adapters/pembayaran/xendit.test.ts` |
| API-E15 | E-wallet untuk tagihan grup ditolak | TC-PAY-03, K-36 | Tercakup | `db/skema-transaksi.int.test.ts` |
| API-E16 | Rekonsiliasi & job cek J-12/J-13 | TC-NJ-31 | Tercakup | `worker/pembayaran/pembayaran.int.test.ts` |
| API-E17 | Kontrak payload & simulasi **Xendit sandbox asli** (bukan mock) | X-01 | Belum | Butuh akun sandbox + staging publik (§4 GR-07, §5) |
| API-E18 | Webhook status WhatsApp (tanda tangan, ukuran, urutan status) | TC-NJ-10/11/46 | Belum | J-20 belum dibangun (SP-05) |

### 3.6 Kuota promo

| ID | Skenario | TC | Status | Berkas tes |
|---|---|---|---|---|
| API-F01 | N reservasi paralel tidak melebihi kuota; idempoten | — | Tercakup | `db/promo.int.test.ts` |
| API-F02 | Maks per akun (paralel) | — | Tercakup | `db/promo.int.test.ts` |
| API-F03 | Dua grup paralel memperebutkan kuota 1 → tepat satu berdiskon, yang lain dihitung ulang | — | Tercakup | `api/checkout/checkout.int.test.ts` |
| API-F04 | Tagihan gabungan (K-37) tidak memakan kuota dua kali | K-37 | Tercakup | `db/promo.int.test.ts` |
| API-F05 | Tagihan kedaluwarsa → reservasi seluruh rantai dilepas | — | Tercakup | `api/checkout/checkout.int.test.ts` (R-3 HOST + saldo) |
| API-F06 | Admin ubah kuota ≥ terpakai, versi optimistik; `terpakai` hanya ditulis trigger | — | Tercakup | `db/promo.int.test.ts` |
| API-F07 | Aturan berakhir / di luar periode tidak dipakai ulang | — | Tercakup | `db/promo.int.test.ts` |

### 3.7 Akses, autentikasi, dan guard (wajib di T-044, lihat flow group-order §9)

| ID | Skenario | TC | Status | Berkas tes |
|---|---|---|---|---|
| API-G01 | Tagihan/saldo akun lain → 404 | TC-PAY-24 | Tercakup | `api/tagihan/bayar.int.test.ts`, `api/pembeli/pembeli.int.test.ts` |
| API-G02 | Pesanan akun lain → 404 yang sama | M10 | Tercakup | `api/pesanan/pesanan.int.test.ts` |
| API-G03 | Keranjang akun lain → hanya ringkasan/404 | TC-GO-46, K-32 | Tercakup | `api/grup/grup.int.test.ts` |
| API-G04 | Bukan host terbit → 403 `BUKAN_HOST` | TC-GO-44 | Tercakup | `api/checkout/checkout.int.test.ts` |
| API-G05 | Ubah keranjang setelah terbit → 409 | TC-GO-43, K-22 | Tercakup | `api/grup/grup.int.test.ts`, `api/checkout/checkout.int.test.ts` |
| API-G06 | Enumerasi kode grup → 429; tanpa login tidak ada detail | TC-GO-60 | Tercakup | `api/grup/grup.int.test.ts` |
| API-G07 | OTP salah berkali-kali tidak di-reset oleh kirim ulang | TC-GO-61 | Tercakup | `api/masuk/masuk.int.test.ts` |
| API-G08 | Akun beku/dihapus → 403/401 | TC-GO-48 | Tercakup | `api/pembeli/pembeli.int.test.ts`, `api/grup/grup.int.test.ts` |
| API-G09 | Admin: tanpa CSRF/TOTP/izin → 403; TOTP dipakai ulang → 403 | — | Tercakup | `api/admin/harga.int.test.ts`, `api/admin/grup.int.test.ts`, `api/admin/admin.int.test.ts` |
| API-G10 | IDOR paket lintas slot | — | Tercakup | `api/admin/pengiriman.int.test.ts`, `worker/pengiriman/pengiriman.int.test.ts` |
| API-G11 | Produk rokok/bir ditolak tayang/masuk keranjang | TC-GO-51 | Tercakup | `api/admin/admin.int.test.ts` (kategori terlarang), `api/grup/grup.int.test.ts` (produk tidak tayang) |
| API-G12 | Inventaris otomatis: **setiap** rute ber-id punya tes lintas akun | M10 | Tercakup | `api/akses/inventaris-rute.test.ts` (inventaris = semua rute terdaftar, termasuk root lewat `printRoutes`; rute baru tanpa kelas → gagal; izin admin cocok dengan config), `api/akses/akses-lintas-akun.int.test.ts` (PG nyata, sesi OTP & admin TOTP sungguhan: semua rute pembeli tanpa sesi/cookie admin → 401; setiap rute ber-id: akun B → 404 identik dengan id tidak ada + data A tetap + kontrol positif A (rute yang merusak fixture dijalankan A di grup sekali pakai); id alamat A di body ditolak; semua rute admin tanpa sesi/cookie pembeli → 401; tiap rute berizin → 403 `TANPA_IZIN` bagi admin pemegang semua izin kecuali izin rute itu; izin di dalam handler (nominal laporan `laporan.keuangan`) → 403) |
| API-G13 | Log/outbox/`pesan_wa` tanpa nomor HP & kode OTP | TC-NJ-25 | Tercakup | `api/masuk/masuk.int.test.ts`, `worker/wa/wa.int.test.ts`, `api/tagihan/bayar.int.test.ts` |

### 3.7b Saldo & ledger

| ID | Skenario | TC | Status | Berkas tes |
|---|---|---|---|---|
| API-H01 | Dua checkout/debit bersamaan memakai saldo yang sama → total debit ≤ saldo, tidak pernah negatif | TC-PAY-07 | Tercakup | `packages/db/src/ledger-saldo.int.test.ts` ("dua (dan lebih) debit bersamaan …"), `packages/db/src/skema-transaksi.int.test.ts` |
| API-H02 | Penulisan ledger gagal di transaksi kunci harga → rollback penuh; run ulang mengkredit tepat sekali | TC-GO-50 | Tercakup | `packages/db/src/ledger-saldo.int.test.ts` ("gagal di transaksi pemanggil → kredit ikut rollback"), `apps/worker/src/cutoff/cutoff.int.test.ts` (paralel/rerun) |
| API-H03 | Refund grup BATAL = Σ(D × q) − P_total + biaya admin (+ ongkir − subsidi) | TC-HE-34, K-26 | Tercakup | `packages/domain/src/grup/cutoff.test.ts:230`, `apps/worker/src/cutoff/cutoff.int.test.ts:405`, `packages/db/src/ledger-saldo.int.test.ts` (Σ ≤ total invoice) |
| API-H04 | Event ledger idempoten (replay, paralel, kunci bentrok); saldo = Σ ledger | TC-PAY-22/30/31 | Tercakup | `packages/db/src/ledger-saldo.int.test.ts` |
| API-H05 | Saldo balik saat kedaluwarsa sekali saja; akun DIBEKUKAN tidak bisa memakai saldo | TC-PAY-06, TC-GO-13 | Tercakup | `packages/db/src/ledger-saldo.int.test.ts`, `apps/worker/src/ttl/ttl.int.test.ts` |

### 3.8 Ringkasan status matriks T-044

| Kelompok | Baris | Tercakup | Sebagian | Belum |
|---|---|---|---|---|
| A Pagar harga | 12 | 10 | 2 | 0 |
| B Tier & jenis harga | 20 | 17 | 2 | 1 |
| C Diskon & gratis ongkir | 11 | 10 | 1 | 0 |
| D Ongkir & armada | 17 | 12 | 2 | 3 |
| E Webhook & pembayaran | 18 | 16 | 0 | 2 |
| F Kuota promo | 7 | 7 | 0 | 0 |
| G Akses & guard | 13 | 13 | 0 | 0 |
| H Saldo & ledger | 5 | 5 | 0 | 0 |
| **Total** | **103** | **90** | **7** | **6** |

Setelah T-044 (dengan #64 dan #65): dari 6 baris **Belum**, 5 disebabkan fiturnya belum dibangun (API-B20, D05, D10, D16, E18). Sisanya **API-E17** (sandbox Xendit asli) butuh akun sandbox + staging publik. 7 baris **Sebagian** tersisa: A05 (input PPN belum ada, AH-07), A06 (halaman grup/E2E, T-043), B01, B05, C09, D07, D14 (adapter ongkir belum ada).

> Catatan pemeliharaan G12: setiap rute HTTP baru WAJIB diberi kelas di `apps/api/src/akses/inventaris-rute.test-util.ts`; rute pembeli ber-id juga wajib punya skenario di tabel `IDOR` (`akses-lintas-akun.int.test.ts`). Tanpa itu `TC-G12-01` / `TC-G12-10` gagal.

### 3.9 Temuan T-044 (kode produksi tidak diubah di T-044)

| ID | Baris | Ringkasan | Tes |
|---|---|---|---|
| TEMUAN T-044 #1 | API-A09 | Cut-off (J-05) tidak memeriksa umur modal. `buatPortHargaCutoff` hanya menahan modal basi bila `KonfigurasiHarga.batasUsiaModalMenit` terisi, tetapi worker (`apps/worker/src/main.ts:146`) memberi `KONFIGURASI_HARGA_BAWAAN` (nilainya `null`); `maksUmurDataMenit` hanya dipakai untuk status stok. Modal Gudang yang tidak disinkron berjam-jam tetap dipakai sebagai modal cut-off, bertentangan dengan header `cutoff/harga.ts` dan spes T-023 §9 ("≤ umur data P-10"). Dampak: pagar "tidak di bawah modal" saat kunci harga memakai modal lama bila modal Gudang naik selama sinkron mati. Checkout sudah benar (P-10 → 503) | **Diperbaiki di #64 (T-023b)**: port harga cut-off menurunkan batas usia modal dari P-10. `worker/cutoff/temuan-modal-basi.int.test.ts` kini `it` biasa |

---

## 4. Daftar periksa gerbang rilis pilot (T-046)

Butir GR-18–GR-20 ditambahkan di putaran review 1. Urutan: semua butir "otomatis" hijau → audit agen → Reality Checker di staging → persetujuan manusia pemilik squad (CLAUDE.md aturan 3). Kolom **Manusia** = langkah yang tidak boleh diputuskan atau dikerjakan agen.

| ID | Butir | Cara verifikasi / bukti | Pemilik | Manusia? | Status 19 Des |
|---|---|---|---|---|---|
| GR-01 | **Audit rahasia (gitleaks)** seluruh riwayat git bersih | CI job `rahasia` hijau di commit rilis (`--redact`, `fetch-depth: 0`); image gitleaks dipin per digest (TODO T-045) | DevOps Automator | **Ya bila ada temuan**: rotasi kunci & pembersihan riwayat diputuskan Joseph | Job ada; pin digest belum |
| GR-02 | Dependensi produksi tanpa kerentanan high/critical | CI job `audit` (`pnpm audit --prod --audit-level=high`) hijau | DevOps Automator | Tidak (kecuali pengecualian → Joseph) | Ada |
| GR-03 | Audit kode AI: rahasia di kode, akses data/IDOR, PII di log, SQL injection, CSRF, rate limit | Laporan AI-Generated Code Auditor; matriks §3.7 hijau; API-G12 dibuat | AI-Generated Code Auditor | Tidak (temuan kritis → pemilik squad) | Belum |
| GR-04 | **Hardening DB (AH-12)**: (a) `search_path` dipin di semua fungsi plpgsql; (b) role `app_rw` tanpa DDL & tanpa `TEMP`, pemilik skema hanya untuk migrasi; (c) trigger `BEFORE TRUNCATE` di tabel append-only; (d) review peran DB & semua fungsi `SECURITY DEFINER` (pemilik fungsi, hak `EXECUTE` hanya untuk peran yang perlu; sisa T-013b → T-045) | Query katalog di staging: `pg_proc.proconfig` untuk fungsi plpgsql skema aplikasi; `has_database_privilege('app_rw', current_database(), 'TEMP') = false`; daftar trigger TRUNCATE per tabel append-only; daftar `pg_proc.prosecdef = true` + pemilik + ACL. Tes integrasi baru di T-045 | Joseph + DevOps | **Ya**: keputusan AH-12 + pembuatan role di server | Belum diputuskan |
| GR-05 | **Konfigurasi wajib terisi** di production: `invoice.ttl_menit`, `pembayaran.tenggang_detik` (TTL); `promo.batas_bawah_bp` (β, K-16); `grup.min_akun`, `grup.minimum_belanja_rp`, `slot.min_menit_grup_baru`; tarif & kapasitas armada yang aktif; **PPN** (tarif/DPP, AH-07: input belum dibangun); `biaya_admin.per_akun_per_grup` (boleh kosong **bila disengaja**); `saldo.koreksi_maks_rp`; `retensi.webhook_payload_hari`; `menit_siap_picking` per slot; harga level semua produk tayang; `satuan_jual.moq_mitra_grosir` per produk bila MOQ grosir dipakai (P-05; kosong = tanpa jalur `GROSIR_MOQ`); flag `ongkir.harga_mitra_drop_point` (TC-OS-45, bawaan mati) dikonfirmasi pemilik | Skrip cek read-only (RT-09) melaporkan kunci kosong/tidak sah **tanpa mencetak nilai**; bukti screenshot panel | Efan (owner) mengisi; agen hanya memeriksa | **Ya**: angka bisnis diisi pemilik | Belum (PPN terhalang AH-07) |
| GR-06 | Env & mode production benar | API & worker start dengan `NODE_ENV=production`; pagar start-up menolak `WA_MODE=log/sandbox`, kunci Xendit test, kunci yang sama dipakai ulang (TC-NJ-02, TC-PAY-33); `TRUST_PROXY` & `APP_BASE_URL` terisi; secret di secret store, bukan di file | DevOps Automator | **Ya**: Joseph mengisi secret store | Pagar ada (tes); server belum |
| GR-07 | **Xendit sandbox (X-01)** terverifikasi: expires_at & display_name QRIS/VA, VA nominal tetap sekali pakai, idempotency-key, pencarian `reference_id`; X-02 prefiks kunci; X-03 nama merchant; X-04 daftar bank | Catatan verifikasi + E2E lajur B (E2E-10, E2E-22) hijau 10× berturut di staging; API-E17 | Joseph (+ Payments Engineer) | **Ya**: akun Xendit badan usaha & hasil uji sandbox | Belum |
| GR-08 | **Meta WhatsApp**: N-03 (persetujuan hukum pemrosesan di luar negeri, disebut di Kebijakan Privasi) dan W-04 (verifikasi asumsi Cloud API: template authentication + tombol salin, format nomor, versi Graph, kode galat); template disetujui Meta | Catatan uji sandbox Meta dengan nomor uji; daftar template berstatus APPROVED; `WA_MODE=meta` hanya di production | Joseph (+ hukum) | **Ya** | Belum |
| GR-09 | **S&K final (SK-04)**: teks S&K & Kebijakan Privasi selaras keputusan, disusun konsultan hukum; dimuat sebagai versi 1 lewat `db:muat-legal` (tanpa `--izinkan-draf`) | `docs/legal/versi.json` final + log muat; E2E-05 hijau terhadap versi final | Randy (+ hukum) | **Ya** | Belum |
| GR-10 | **Staging (K-19)** tersedia dan setara production (versi Node, PostgreSQL (RT-04), reverse proxy, TLS) | Prasyarat §5 terpenuhi; deploy otomatis dari `main` (T-045) | Joseph (+ Finance untuk penyedia) | **Ya**: penyedia & pembuatan server | Terhalang (K-19: belum ada server) |
| GR-11 | Suite hijau: L1–L3 di CI; E2E lajur A memblokir merge; E2E lajur B hijau 10× berturut di staging; flake rate tercatat | Laporan CI + artefak; tidak ada tes dikarantina pada journey kritis (E2E-09/10/12/20/21) | Test Automation Engineer + API Tester | Tidak | Belum (L4 belum ada) |
| GR-12 | Backup harian + **uji restore** sukses ke DB kosong | Log backup; catatan drill restore (waktu, ukuran, cek `saldo = Σ ledger`) | DevOps Automator | **Ya**: Joseph menyetujui lokasi & kunci backup | Belum (T-045) |
| GR-13 | Branch protection `main`: wajib PR, CI hijau, review | Pengaturan repo | Joseph (admin repo) | **Ya** | Belum (dicatat di ci.yml) |
| GR-14 | Uji beban ringan di staging tanpa efek ganda (§1.2 L6) | Laporan RT-07 | Test Automation Engineer | Tidak | Belum |
| GR-15 | Keputusan terbuka bertanda "wajib sebelum production" ditutup (minimal X-01, N-03, W-04, SK-04, AH-12, AH-07). K-19 sendiri sudah diputuskan (19 Nov: belum ada server); yang masih terbuka adalah **penyediaan server staging** (GR-10) | Tabel di `keputusan-terbuka.md` | Pemilik masing-masing | **Ya** | Belum |
| GR-18 | **DAST baseline** (pasif, mis. OWASP ZAP baseline) terhadap staging tanpa temuan high yang belum ditangani (RT-08) | Laporan pemindaian + triase AI-Generated Code Auditor | Test Automation Engineer + AI-Generated Code Auditor | **Ya**: Joseph memutuskan RT-08 dan menerima risiko sisa | Belum |
| GR-19 | Bump Node ke Active LTS sebelum pilot (H15) di CI, staging, production; suite hijau setelah bump | `.nvmrc` + `engines` + CI hijau | DevOps Automator | Tidak (kecuali kendala kompatibilitas → Joseph) | Belum (T-045) |
| GR-20 | Jalur alert gagal-tertutup sampai ke manusia: alert `TTL_KONFIGURASI`, `TTL_XENDIT`, `CUTOFF_TERTAHAN`, `PICKING_BELUM_TERKIRIM`, `DAFTAR_ANTAR_SIAP`, tinjauan webhook benar-benar terkirim ke kanal on-call dan diuji sekali di staging | Catatan uji alert per kode di staging (picu kondisi lewat fixture) | DevOps Automator + Automation Governance Architect | **Ya**: Joseph menentukan penerima/kanal alert | Belum |
| GR-16 | **Reality Checker** di staging (default NEEDS WORK) → LULUS | Laporan Reality Checker dengan bukti screenshot/trace | Reality Checker | Tidak (agen) | Belum |
| GR-17 | **Persetujuan rilis** oleh pemilik squad | Persetujuan tertulis (issue/PR rilis) | Joseph (+ Randy, Efan untuk butir squad mereka) | **Ya** | Belum |

---

## 5. Prasyarat lingkungan staging (masukan T-045)

Agar E2E lajur B (dan smoke L3, beban L6) bisa jalan:

| ID | Prasyarat | Catatan |
|---|---|---|
| PL-01 | Server staging + PostgreSQL **versi sama dengan CI & production** (RT-04), dipin per digest/minor | K-19 masih menunggu penyedia |
| PL-02 | Domain HTTPS **publik** untuk staging, agar webhook Xendit mode test bisa masuk; reverse proxy dengan `TRUST_PROXY` benar | Tanpa URL publik, lajur B tidak bisa menerima webhook. Alternatifnya tunnel, tetapi itu kurang setara production |
| PL-03 | API, web build, dan **semua job yang terdaftar di worker** berjalan, dengan **health check per job** (job terakhir jalan, status lease, antrean), bukan hanya health check proses | Worker sering terlupa. Tanpa worker, tidak ada cut-off/TTL/picking/WA. Daftar job diambil dari pendaftaran di `apps/worker/src/main.ts`, bukan disalin manual |
| PL-04 | `NODE_ENV=staging`, semua secret di GitHub Environment `staging` / secret manager host, **berbeda** dari production | `.env.example` jadi daftar acuan |
| PL-05 | Xendit **mode test**: `XENDIT_SECRET_KEY=xnd_development_…`, `XENDIT_CALLBACK_TOKEN` mode test, URL webhook staging didaftarkan di dashboard test; kanal VA uji aktif | Bergantung X-01; endpoint simulasi bayar diverifikasi di X-01 |
| PL-06 | `WA_MODE=log` (atau `sandbox` dengan nomor uji di `WA_SANDBOX_NOMOR_IZIN`) | `meta` ditolak di luar production |
| PL-07 | Mekanisme login E2E di staging (RT-01) | `/api/dev/otp-terakhir` tidak ada di staging |
| PL-08 | Fixture seed uji (RT-03): zona/slot/produk/stok/harga/konfigurasi fiktif per tes, saldo awal, bekukan akun; **ditolak di production** | Dipanggil Playwright `globalSetup`/fixture; tiap tes memakai slot sendiri |
| PL-09 | Kontrol waktu untuk cut-off & TTL (RT-02) | Tanpa ini E2E-12/20/21/22 tidak bisa dijalankan tanpa menunggu jam nyata |
| PL-10 | `config/lokasi.json` staging dengan zona & drop point fiktif; `INVENTORY_SOURCE=local` | Data Gudang asli tidak dipakai di staging |
| PL-11 | Admin uji dibuat lewat CLI; rahasia TOTP di secret CI; peran owner & admin terpisah untuk uji izin | Untuk E2E-14–16, E2E-24 |
| PL-12 | Akses baca uji untuk verifikasi `pesan_wa`/outbox dan status job (endpoint internal bertoken atau koneksi DB read-only dari runner) | Untuk E2E-13; tidak boleh terbuka publik |
| PL-13 | Dokumen legal dimuat (draf di staging, final sebelum rilis) | `db:muat-legal --izinkan-draf` |
| PL-14 | Reset/isolasi data: DB staging bisa di-reset terjadwal, atau data uji diberi awalan dan dibersihkan | Hindari penumpukan data uji yang membuat tes lambat |
| PL-15 | Penyimpanan artefak CI (trace/video) dengan retensi terbatas, tanpa PII asli | Semua data uji fiktif |
| PL-16 | Runner CI bisa menjangkau staging (allowlist IP bila ada firewall) | — |
| PL-17 | Backup harian + uji restore (bagian T-045, juga butir GR-12) | — |

---

## 6. Rencana implementasi (urutan usulan)

1. **T-044 tahap 1 (bisa mulai sekarang).** Tutup baris "Sebagian" di §3 dengan integrasi PG/HTTP, tambahkan ID TC-GO ke judul tes, dan buat meta-tes API-G12.
2. **T-043 tahap 1 (lajur A di CI).** Paket `apps/e2e` + config Playwright (lampiran A) + mock Xendit + fixture seed uji. Mulai dengan baris berstatus **Siap**, sebagai job CI terpisah yang belum memblokir. Setelah 10 run beruntun hijau, job dijadikan pemblokir merge (RT-05).
3. **Setelah RT-02 diputuskan.** Kerjakan E2E-12, E2E-20–E2E-22 (alur paling kritis uang).
4. **Setelah staging (K-19, T-045).** Jalankan lajur B, smoke L3, uji beban L6, DAST (RT-08), lalu gerbang T-046.

---

## Lampiran A — Rancangan konfigurasi Playwright (untuk T-043, belum dipasang)

Kerangka ini **sengaja tidak di-commit sebagai kode** di T-011. Alasannya: menambah paket di `apps/*` mengubah `pnpm-lock.yaml` dan ikut dijalankan langkah `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm -r typecheck`, dan `pnpm build` di CI. Artinya CI yang sudah ada ikut berubah, padahal itu di luar lingkup T-011. T-043 memasangnya bersama job CI `e2e` sendiri.

```ts
// apps/e2e/playwright.config.ts (rancangan)
import { defineConfig, devices } from "@playwright/test";

const BASE_URL = process.env["BASE_URL"];
if (!BASE_URL) throw new Error("BASE_URL wajib diisi (lajur A: URL lokal; lajur B: URL staging)");

export default defineConfig({
  testDir: "./tests",
  forbidOnly: !!process.env["CI"],
  retries: 0, // lajur pemblokir; flake diukur di lajur karantina terpisah
  fullyParallel: true, // aman karena tiap tes punya zona/slot sendiri
  outputDir: "test-results",
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: BASE_URL,
    locale: "id-ID",
    timezoneId: "Asia/Jakarta",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    { name: "mobile-chromium", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
    { name: "webkit-ios", use: { ...devices["iPhone 14"] }, grep: /@nightly/ },
  ],
});
```

Aturan tambahan untuk T-043:

- Tidak boleh ada tes yang lulus tanpa assertion, dan tidak boleh ada `test.skip` tanpa tiket.
- `waitForTimeout` dilarang lewat aturan lint (`no-restricted-properties`).
- Tes yang dikarantina diberi tag `@karantina` dan dijalankan di job non-blokir.
