# Panduan: lingkungan uji NEKAT di GitHub Codespaces + Xendit mode test (dari HP Android)

Task T-050. Pengganti sementara server staging berbayar (T-045). Gratis selama kuota Codespaces akun
GitHub Anda belum habis, tanpa kartu kredit/debit.

Yang Anda dapat: satu "komputer" sementara di GitHub yang menjalankan seluruh NEKAT (database, API,
worker, web) dan punya satu alamat https yang bisa dibuka dari HP dan bisa menerima webhook Xendit mode test.

---

## 0. Aturan keamanan (baca dulu)

1. **Kunci Xendit tidak boleh ditempel di chat, issue, komentar PR, commit, atau file apa pun di repo.**
   Kunci hanya diketik di satu tempat: halaman **Codespaces secrets** GitHub (langkah 2).
   Kalau tidak sengaja tertempel di tempat lain: buka dashboard Xendit, hapus (revoke) kunci itu, buat yang baru.
2. **Hanya kunci MODE TEST** (berawalan `xnd_development_`). Kunci live (`xnd_production_`) ditolak oleh
   aplikasi, dan memang tidak boleh dipakai di sini.
3. **Port Public = siapa pun yang tahu alamatnya bisa membuka aplikasi uji ini.** Karena itu: hanya data
   palsu (bukan nomor HP/alamat pelanggan sungguhan), hanya kunci test, dan **hentikan codespace setelah selesai uji**.
   Di lingkungan uji ini kode OTP login tidak dikirim ke WhatsApp. Kode hanya bisa dibaca dari **terminal
   codespace** (`bash scripts/codespace-mulai.sh otp …`), yang memakai token rahasia acak `DEV_OTP_TOKEN`
   di `.env.codespace`. Lewat alamat publik, endpoint kode OTP menjawab 404 tanpa token itu. Token ini
   jangan disalin ke mana pun.
4. Yang boleh Public hanya port **5173**. Port 3000 (API langsung) sengaja tidak diteruskan; jangan
   menambahkannya di tab PORTS.

## 1. Persiapan sekali saja

Pakai **Chrome di HP**, bukan aplikasi GitHub (aplikasi GitHub tidak bisa membuka Codespaces).
Agar semua menu terlihat, aktifkan **⋮ → Situs desktop** di Chrome. Putar HP ke posisi mendatar (landscape)
saat bekerja di codespace.

**Hemat kuota.** Akun GitHub gratis mendapat **120 core-jam per bulan** (mesin 2-core = **60 jam nyala**) dan
**15 GB penyimpanan per bulan**. Tanpa kartu terdaftar, GitHub tidak bisa menagih: bila kuota habis,
codespace berhenti sendiri sampai bulan berikutnya.

1. Buka `https://github.com/settings/codespaces`.
2. **Default idle timeout**: isi `30` menit (codespace berhenti sendiri bila tidak ada aktivitas di editor/terminal).
3. **Default retention period**: isi mis. `7` hari (codespace yang lama berhenti dihapus otomatis, penyimpanan tidak terpakai).

## 2. Ambil kunci dari Xendit (mode Test) dan simpan sebagai Codespaces secrets

### 2a. Secret key (kunci API) mode Test

1. Masuk ke `https://dashboard.xendit.co`.
2. Pastikan tombol mode di bagian atas menunjukkan **Test Mode** (bukan Live).
3. Buka **Settings → Developers → API Keys** → **Generate secret key**.
4. Nama: `nekat-codespaces`. Izin (permission): **Money-in: Write**; produk lain biarkan **None**.
5. Salin kunci (diawali `xnd_development_`). Kunci hanya tampil sekali. **Jangan tempel ke mana pun selain langkah 2c.**

### 2b. Webhook verification token mode Test

1. Masih di **Test Mode**: **Settings → Developers → Webhooks**.
2. Di bagian atas ada **Webhook verification token**. Tekan **View/Lihat**, salin.
   Token ini **bukan** kunci API (tidak diawali `xnd_`).

### 2c. Simpan di GitHub (hanya untuk repo ini)

1. Buka `https://github.com/settings/codespaces` → bagian **Codespaces secrets** → **New secret**.
2. Buat tiga secret berikut. Untuk masing-masing, di **Repository access** pilih **hanya repo NEKAT ini**:

   | Name | Value |
   |---|---|
   | `XENDIT_SECRET_KEY` | secret key dari 2a |
   | `XENDIT_CALLBACK_TOKEN` | verification token dari 2b |
   | `PEMBAYARAN_NAMA_MERCHANT` | opsional, mis. `NEKAT Uji Coba` (3–64 huruf/angka/spasi) |

3. Simpan. Nilai secret tidak bisa dilihat lagi (hanya bisa diganti) — itu normal.

Tanpa dua secret pertama aplikasi tetap jalan, tetapi pembayaran memakai **gateway palsu** (QR/VA bohongan,
webhook Xendit menjawab 503). Berguna untuk mencoba tampilan saja.

## 3. Buat codespace

1. Buka halaman repo NEKAT di GitHub.
2. Tekan tombol hijau **Code** → tab **Codespaces** → **⋯** → **New with options…**
3. Pilih: Branch `main`, Region terdekat (Southeast Asia bila ada), **Machine type: 2-core**.
   Di halaman ini juga muncul kolom secret yang disarankan (`XENDIT_SECRET_KEY`, dll.); bila sudah diisi
   di langkah 2 akan tertulis sudah ada.
4. Tekan **Create codespace**. Pembuatan pertama ±5–10 menit (memasang semua bahan).
5. Editor (VS Code versi web) terbuka. Di panel bawah, terminal menjalankan persiapan otomatis lalu
   menjalankan aplikasi. Tunggu sampai muncul tulisan **`SIAP.`** dan daftar ✓.

Terminal tidak terlihat? Menu ☰ (kiri atas) → **Terminal → New Terminal**, lalu ketik:

```bash
bash scripts/codespace-mulai.sh
```

## 4. Cek konfigurasi

Di terminal:

```bash
bash scripts/cek-konfigurasi.sh
```

Hasilnya hanya ✓/✗ dan **tidak pernah menampilkan isi kunci** (hanya `xnd_development_…` dan panjangnya).
Bagian **Alamat** di bawah menampilkan:

- **Aplikasi** — `https://<nama-codespace>-5173.app.github.dev/`
- **Panel admin** — alamat yang sama + `/admin`
- **Webhook URL untuk Xendit** — alamat yang sama + `/api/webhook/xendit`

Kalau di bagian Pembayaran ada ✗, lihat bagian **Masalah umum** di bawah.

## 5. Buka aplikasi di HP

Di panel bawah buka tab **PORTS**. Baris **5173** (label "NEKAT web + API") → ikon globe 🌐 **Open in Browser**.
Selama port masih Private, hanya Anda (yang sedang login GitHub) yang bisa membukanya.

Satu alamat (port 5173) melayani halaman, API (`/api/...`), dan webhook.

## 6. Jadikan port 5173 Public (wajib agar webhook Xendit sampai)

Xendit tidak bisa login ke GitHub, jadi port harus Public saat menguji webhook.

- Cara 1 (terminal): `bash scripts/codespace-mulai.sh publik`
- Cara 2: tab **PORTS** → **tekan lama** baris **5173** → **Port Visibility** → **Public**.

⚠️ **Selama Public, siapa pun yang tahu alamatnya bisa membuka aplikasi uji ini.** Setelah selesai menguji:
`bash scripts/codespace-mulai.sh privat` lalu hentikan codespace (langkah 10).
Jangan menambahkan/membuat Public port **3000** (cek-konfigurasi memberi ✗ bila itu terjadi).

### 6a. Penguji pertama: cek perilaku X-Forwarded-For (sekali saja)

Batas laju webhook & OTP dihitung per IP klien yang dibaca dari header `X-Forwarded-For`. Belum diketahui
apakah penerus port Codespaces menambahkan IP asli ke header itu. Setelah port 5173 Public dan secret
Xendit terpasang (gateway xendit), jalankan sekali:

```bash
bash scripts/codespace-mulai.sh cek-xff
```

- `✓ HASIL XFF: AMAN` — IP asli dipakai; header palsu tidak bisa menghindari batas laju.
- `✗ HASIL XFF: BISA DIPALSUKAN` — klien bisa menghindari batas laju per IP. Untuk lingkungan uji ini
  diterima (kunci test, data palsu), tetapi **catat hasilnya di issue T-050**.

Apa pun hasilnya, pola ini (API di belakang proxy Vite + penerus port Codespaces) **tidak boleh dipakai
ulang untuk staging/production**; di sana `TRUST_PROXY` harus menunjuk reverse proxy sungguhan.
Sesudah cek ini webhook bertoken salah dari IP codespace tertahan ±1 menit; tunggu sebelum uji pembayaran.

## 7. Daftarkan Webhook URL di Xendit (mode Test)

1. Salin **Webhook URL untuk Xendit** dari hasil `bash scripts/cek-konfigurasi.sh`
   (bentuknya `https://<nama-codespace>-5173.app.github.dev/api/webhook/xendit`).
2. Dashboard Xendit, **Test Mode** → **Settings → Developers → Webhooks**.
3. Tempel URL itu di kolom produk **Payments / Payment Request (API v3)** — untuk peristiwa pembayaran
   berhasil, gagal, dan kedaluwarsa. (Nama kolom di dashboard bisa sedikit berbeda; pilih yang menyebut
   *payment* / *payment request*.) Simpan.
4. Tombol **Test** di Xendit boleh dicoba. Arti jawaban:
   - `200` — webhook sampai dan token cocok ✓ (data contoh Xendit tidak cocok tagihan mana pun → dicatat "yatim", normal).
   - `400` — sampai dan token cocok, tetapi isi contoh Xendit tidak dikenali NEKAT. Jalurnya sudah benar.
   - `401` — token tidak cocok: secret `XENDIT_CALLBACK_TOKEN` beda dengan token di dashboard (atau dari mode Live).
   - `503` — aplikasi memakai gateway palsu (secret belum ada/tidak sah) → jalankan cek-konfigurasi.
   - Gagal terhubung / halaman login GitHub — port 5173 belum Public atau codespace sedang mati.

Nama codespace (dan alamatnya) **tetap sama** selama codespace tidak dihapus, jadi URL cukup didaftarkan
sekali. Bila Anda membuat codespace baru, daftarkan ulang URL barunya.

## 8. Uji pembayaran QRIS / VA dengan simulator Xendit

Persiapan data uji (sekali per codespace):

1. Buat akun admin owner. Di terminal: `bash scripts/codespace-mulai.sh admin`
   Isi nama, nomor HP, kata sandi. Rahasia TOTP tampil **sekali**: di aplikasi Google Authenticator pilih
   **+ → Masukkan kunci penyiapan**, tempel rahasia itu, lalu ketik kode 6 digit yang muncul.
   Simpan kode pemulihan di tempat aman (bukan di chat).
2. Masuk ke **Panel admin** (`…/admin`). Isi data **uji** (angka contoh, bukan harga sungguhan):
   **Produk** / **Impor CSV**, **Harga & Margin**, **Stok & Gudang**, **Ongkir & Armada**, **Slot kirim**.
3. Konfigurasi masa berlaku tagihan (`invoice.ttl_menit`, `pembayaran.tenggang_detik`) belum diisi otomatis
   karena itu keputusan bisnis. Sampai diisi, log worker menampilkan `TTL_KONFIGURASI_KOSONG` dan tagihan
   tidak kedaluwarsa sendiri. Pembayaran tetap bisa diuji.

Alur uji:

1. Buka **Aplikasi** di HP → pilih zona **secara manual** → "Kelurahan Pilot" (data lokasi contoh, koordinat
   fiktif; deteksi GPS tidak akan cocok) → login dengan nomor HP uji.
   Kode OTP tidak dikirim ke WhatsApp; setelah menekan "kirim kode" di aplikasi, lihat kodenya di terminal
   codespace: `bash scripts/codespace-mulai.sh otp 08xxxxxxxxxx` (hanya bisa dari terminal; lewat alamat
   publik endpoint ini menjawab 404).
2. Ikut/buat grup → checkout → pilih **QRIS** atau **Virtual Account** → tagihan tampil.
3. Dashboard Xendit, **Test Mode** → menu transaksi / **Payments** → buka payment request yang baru dibuat →
   tombol **Simulate payment** (nama tombol bisa sedikit berbeda). Untuk VA, simulasi juga bisa dari halaman
   detail VA dengan nominal yang **persis sama** dengan tagihan.
4. Dalam beberapa detik Xendit mengirim webhook. Status tagihan di aplikasi berubah menjadi lunas
   (muat ulang halaman bila perlu). Cek log: `bash scripts/codespace-mulai.sh log api` → cari `webhook-xendit`.

Catat hasil uji (berhasil/gagal, kode status, jam) di issue. **Tanpa kunci, tanpa token, tanpa isi payload.**
Bentuk webhook Xendit v3 di kode masih asumsi (X-01…X-09 di `packages/adapters/src/pembayaran/`);
lingkungan ini justru untuk membuktikannya.

## 9. Perintah yang berguna

| Perintah | Fungsi |
|---|---|
| `bash scripts/codespace-mulai.sh` | Build + migrasi + jalankan ulang API, worker, web |
| `bash scripts/cek-konfigurasi.sh` | Cek ✓/✗ + alamat webhook (tanpa menampilkan rahasia) |
| `bash scripts/codespace-mulai.sh log api` | Log API (juga `worker`, `web`, `build`) |
| `bash scripts/codespace-mulai.sh otp 08…` | Kode OTP login terakhir untuk nomor itu |
| `bash scripts/codespace-mulai.sh admin` | Buat akun admin owner |
| `bash scripts/codespace-mulai.sh publik` / `privat` | Ubah visibilitas port 5173 |
| `bash scripts/codespace-mulai.sh cek-xff` | Uji sekali perilaku X-Forwarded-For (langkah 6a) |
| `bash scripts/codespace-mulai.sh berhenti` | Hentikan app (codespace tetap menyala) |

Setelah `git pull` (kode baru), jalankan `bash scripts/codespace-mulai.sh` lagi.

## 10. Menghentikan codespace & memantau kuota

**Selalu hentikan setelah selesai** — codespace yang menyala memakai kuota walau HP ditutup.

- `https://github.com/codespaces` → pada codespace NEKAT tekan **⋯ → Stop codespace**.
- Atau di editor: ☰ → **Codespaces: Stop Current Codespace** (lewat Command Palette).
- Menyalakan lagi: `https://github.com/codespaces` → tekan nama codespace. Aplikasi otomatis dijalankan
  ulang (tunggu `SIAP.`). Data database tetap tersimpan. Cek visibilitas port dengan
  `bash scripts/cek-konfigurasi.sh` (bisa kembali Private); ulangi langkah 6 bila mau menguji webhook.
- Pemakaian kuota: `https://github.com/settings/billing` → **Usage** → filter **Codespaces**
  (core-jam dan GB penyimpanan bulan ini).
- Tidak dipakai lama (mis. > 1 minggu)? **Delete** codespace agar penyimpanan tidak terpakai. Data uji ikut
  terhapus; codespace baru = alamat webhook baru.

## 11. Masalah umum

| Gejala | Penyebab & solusi |
|---|---|
| Pembayaran ✗ "kunci LIVE" | Secret berisi `xnd_production_…`. Ganti dengan kunci Test (`xnd_development_…`), lalu Stop & nyalakan lagi codespace. |
| Pembayaran ✗ `XENDIT_CALLBACK_TOKEN` | Yang ditempel adalah kunci API, atau token terpotong/berspasi. Salin ulang dari Webhooks → Verification token (mode Test). |
| Secret baru tidak terbaca | Secret hanya dibaca saat codespace menyala. Stop lalu nyalakan lagi codespace. Pastikan Repository access secret mencakup repo ini. |
| "gateway PALSU" padahal secret sudah diisi | Salah satu secret kosong / tidak sah. Jalankan `bash scripts/cek-konfigurasi.sh` dan baca baris ✗/•. |
| Xendit Test → 401 | Token di Xendit (mode Test) ≠ secret `XENDIT_CALLBACK_TOKEN`. Bila token di-regenerate, perbarui secret lalu restart codespace. |
| Xendit Test → gagal terhubung / 302 | Port 5173 belum Public, atau codespace mati (idle timeout). |
| Halaman "Blocked request. This host is not allowed" | Codespace dibuat dari versi lama repo. Jalankan `git pull` lalu `bash scripts/codespace-mulai.sh`. |
| `✗ api tidak menjawab` | `bash scripts/codespace-mulai.sh log api` — baris pertama menyebut variabel yang salah (nilai tidak dicetak). |
| `PostgreSQL tidak bisa dihubungi` | ☰ → Command Palette → **Codespaces: Rebuild Container**. |
| Tampilan lama setelah update | Aplikasi PWA menyimpan tampilan lama: muat ulang halaman 2×. |
| Kuota hampir habis | Hentikan codespace yang tidak dipakai, kurangi idle timeout, hapus codespace lama. |

## Catatan teknis (untuk tim Build & QA)

- `.devcontainer/`: container `app` (Node sesuai `.nvmrc`, pnpm via corepack dari `packageManager`) +
  `db` PostgreSQL 16 (hanya `localhost`, kredensial container sekali pakai). Mesin minimum 2-core.
- `scripts/codespace-mulai.sh`: `siapkan` (postCreate: `pnpm install --frozen-lockfile`, buat
  `.env.codespace` berisi kunci lokal acak, izin 600, diabaikan git) dan `mulai` (postStart: build, migrasi,
  seed, sinkron lokasi contoh `--izinkan-uji`, muat legal `--izinkan-draf`, jalankan app di latar).
- Web = `vite preview` di 5173 yang meneruskan `/api` ke API `127.0.0.1:3000` (konfigurasi proxy yang
  sudah ada di `apps/web/vite.config.ts`). `allowedHosts` Vite hanya membuka host
  `$CODESPACE_NAME-5173.$GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN` dan hanya bila variabel itu ada. Hanya
  port 5173 yang diteruskan (`forwardPorts`); 3000 `onAutoForward: ignore`.
- `DEV_OTP_TOKEN` (acak di `.env.codespace`): `POST /api/dev/otp-terakhir` hanya menjawab bila header
  `x-nekat-dev-token` cocok (constant-time); selain itu 404. Subperintah `otp` memanggil `127.0.0.1:3000`
  langsung dengan header itu. Tanpa variabel ini (dev lokal) perilaku lama tidak berubah.
- Build web dan proses `vite preview` dijalankan tanpa variabel rahasia (Xendit, kunci lokal, DATABASE_URL).
- `APP_BASE_URL` = `https://$CODESPACE_NAME-5173.$GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN` → satu-satunya
  Origin yang diterima API login/admin; cookie `Secure` berjalan karena alamatnya https.
- `HOST=127.0.0.1`, `TRUST_PROXY=127.0.0.1,::1`: API hanya bisa dihubungi dari proxy Vite di mesin yang sama
  (syarat `.env.example`), dan IP klien untuk batas laju webhook/OTP diambil dari `X-Forwarded-For` yang
  diteruskan Vite. **Belum terverifikasi**: apakah penerus port Codespaces menambahkan IP klien asli ke
  `X-Forwarded-For`. Bila tidak, klien bisa memalsukan header itu untuk menghindari batas laju per IP.
  Dampak dibatasi ke lingkungan uji (kunci test, data palsu); jangan pakai pola ini untuk staging/production.
  Penguji pertama menjalankan `cek-xff` (langkah 6a) dan mencatat hasilnya di issue T-050.
- Gateway: `xendit` bila kedua secret ada **dan** lolos validator asli `bacaKonfigPembayaran`; selain itu
  `palsu` dan variabel Xendit tidak diteruskan ke proses. Worker dijalankan tanpa `XENDIT_CALLBACK_TOKEN`
  dan `DEV_OTP_TOKEN`.
- `hentikan` hanya membunuh PID dari berkas `.pid` bila baris perintah & direktori kerjanya cocok dengan
  proses app (PID lama yang dipakai ulang proses lain tidak tersentuh).
