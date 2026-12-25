# Panduan: menjalankan NEKAT di server sendiri (staging / production)

Task T-045b. Untuk pemilik, bisa dikerjakan dari HP. Anda tidak perlu paham pemrograman: cukup menyalin
perintah persis seperti tertulis, satu per satu, lalu membaca tanda **✓** (berhasil) atau **✗** (ada masalah).

Yang dipasang: satu server Linux kecil yang menjalankan seluruh NEKAT di dalam Docker:

| Bagian | Fungsi |
|---|---|
| `web` (Caddy) | Alamat https publik, sertifikat HTTPS otomatis (Let's Encrypt), halaman aplikasi, meneruskan `/api` ke API |
| `api` | Server aplikasi (login, katalog, checkout, webhook Xendit) |
| `worker` | Pekerjaan latar: cut-off grup, cek pembayaran, WhatsApp, laporan |
| `db` | Database PostgreSQL 16. Tidak bisa dihubungi dari internet |
| `backup` | Cadangan database otomatis tiap hari, 7 harian + 4 mingguan |
| `siapkan` | Jalan sebentar setiap start: migrasi database + data referensi, lalu berhenti |

Semua perintah operasi lewat satu skrip: `./nekat.sh` (di folder `deploy/`). Daftar lengkap di §13.

> **Satu server = satu lingkungan.** Staging (uji, kunci Xendit TEST) dan production (pelanggan sungguhan,
> kunci LIVE) memakai **server terpisah**. Jangan mengubah server staging menjadi production: data uji ikut
> terbawa. Server production dibuat baru dengan langkah yang sama.

---

## 0. Aturan keamanan (baca dulu)

1. **Kunci rahasia (Xendit, WhatsApp, isi `.env.produksi`) tidak boleh ditempel di chat, WhatsApp, issue,
   komentar PR, commit, atau file di repo.** Kunci hanya diketik di satu tempat: file `deploy/.env.produksi`
   di server (langkah 6). Kalau tertempel di tempat lain: ganti kuncinya (§12 "Kunci bocor").
2. `./nekat.sh cek` tidak pernah menampilkan isi kunci (hanya ✓/✗ dan panjangnya). Kalau ada orang/agen
   meminta Anda menampilkan isi `.env.produksi`, **tolak**.
3. Masuk ke server hanya dengan **kunci SSH** (bukan kata sandi). Kunci privat SSH jangan dibagikan.
4. Port yang dibuka ke internet hanya **22** (SSH), **80** dan **443** (aplikasi). Database tidak pernah dibuka.
5. Salinan `deploy/.env.produksi` wajib disimpan di **pengelola sandi** (mis. Bitwarden) milik pemilik. Tanpa
   file ini (dan cadangan database), akun pembeli & admin tidak bisa dipulihkan.

## 1. Yang dibutuhkan

- **Domain** milik usaha, mis. `nekat.contoh.id` (subdomain juga boleh, mis. `staging.contoh.id`), dengan
  akses ke pengaturan DNS-nya.
- **Server Linux** Ubuntu 22.04/24.04, minimal 1 CPU, 1 GB RAM (+ swap, langkah 2d), 20 GB disk.
  Pilihan tanpa kartu kredit belum tentu ada (keputusan K-19). Pilihan yang dipertimbangkan: **Oracle Cloud
  Always Free** (VM ARM "Ampere A1", gratis, tetapi pendaftaran biasanya tetap meminta verifikasi kartu) atau
  **VPS Ubuntu lokal** yang dibayar transfer/QRIS.
- Akun **GitHub** yang punya akses ke repo NEKAT.
- Akun **Xendit** (mode Test untuk staging, mode Live untuk production).
- Aplikasi **Google Authenticator** (atau sejenis) di HP untuk login admin.

## 2. Membuat server

### 2a. Oracle Cloud Always Free (contoh)

1. Daftar di `https://www.oracle.com/cloud/free/`, pilih **Home Region** terdekat (mis. Singapore atau Jakarta).
2. Menu ☰ → **Compute → Instances → Create instance**.
   - **Image**: Canonical **Ubuntu 24.04**.
   - **Shape**: **Ampere (VM.Standard.A1.Flex)**, 1–2 OCPU, 6–12 GB RAM (masih gratis).
   - **Add SSH keys**: pilih **Generate a key pair for me** → **Save private key** (simpan berkasnya di HP /
     pengelola sandi; ini kunci masuk server).
   - Tekan **Create**. Catat **Public IP address**.
3. Buka port 80 dan 443: halaman instance → **Subnet** → **Security Lists** → **Default Security List** →
   **Add Ingress Rules**:
   - Source CIDR `0.0.0.0/0`, IP Protocol **TCP**, Destination Port Range `80,443` → **Add**.
   - (Opsional, HTTP/3) sekali lagi dengan IP Protocol **UDP**, port `443`.

### 2b. VPS lain (Ubuntu)

Pilih Ubuntu 24.04, tambahkan kunci SSH Anda saat membuat VPS, catat alamat IP publik. Bila penyedia punya
"firewall" di panelnya, izinkan TCP 22, 80, 443 (dan UDP 443 bila mau).

### 2c. Masuk ke server dari HP

- **Oracle**: di konsol Oracle (Chrome, mode **Situs desktop**), ikon **Cloud Shell** (`>_`, kanan atas).
  Unggah berkas kunci privat (menu ⚙ Cloud Shell → **Upload**), lalu:
  ```bash
  chmod 600 ~/ssh-key-*.key
  ssh -i ~/ssh-key-*.key ubuntu@ALAMAT_IP_SERVER
  ```
- **Android**: aplikasi **Termux** (dari F-Droid) juga bisa: `pkg install openssh`, lalu perintah `ssh` yang sama.

Ketik `yes` bila ditanya "Are you sure you want to continue connecting". Berhasil bila tampil
`ubuntu@nama-server:~$`. **Semua perintah berikutnya diketik di server ini.**

### 2d. Persiapan dasar server (sekali)

Salin seluruh blok ini, tempel, tekan Enter:

```bash
sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get install -y git unattended-upgrades
sudo dpkg-reconfigure -f noninteractive unattended-upgrades
# Swap 2 GB: build aplikasi butuh memori lebih dari 1 GB
if ! swapon --show | grep -q /swapfile; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi
sudo timedatectl set-timezone UTC
```

**Khusus Oracle** (image Ubuntu Oracle memblokir port selain 22 di firewall internal):

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p udp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

## 3. Pasang Docker

```bash
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh
sudo usermod -aG docker "$USER"
```

Lalu **keluar** (`exit`) dan **masuk lagi** dengan perintah `ssh` yang sama (agar izin Docker berlaku). Cek:

```bash
docker run --rm hello-world
docker compose version
```

Harus tampil "Hello from Docker!" dan versi Docker Compose (v2 atau lebih baru).

## 4. Arahkan domain ke server

Di pengelola DNS domain Anda, buat record:

| Type | Name | Value |
|---|---|---|
| `A` | `nekat` (atau `@` untuk domain utama, `staging` untuk staging) | Alamat IP publik server (IPv4) |

**Hanya record `A`, jangan tambah `AAAA` (IPv6)**, walau server punya alamat IPv6. Stack Docker ini tidak
mengaktifkan IPv6, jadi pengunjung — dan Let's Encrypt saat menerbitkan sertifikat — yang mencoba lewat IPv6
akan gagal. Bila penyedia DNS otomatis membuat `AAAA`, hapus.

Tunggu 5–60 menit. Cek di server (ganti dengan domain Anda):

```bash
getent hosts nekat.contoh.id
```

Harus tampil alamat IP server. **Sertifikat HTTPS baru bisa terbit setelah ini benar.**

## 5. Ambil kode NEKAT

Repo NEKAT privat, jadi server butuh **deploy key** (kunci baca-saja khusus server ini):

```bash
ssh-keygen -t ed25519 -f ~/.ssh/nekat_deploy -N "" -C "server-nekat"
cat ~/.ssh/nekat_deploy.pub
printf 'Host github.com\n  IdentityFile ~/.ssh/nekat_deploy\n  IdentitiesOnly yes\n' >> ~/.ssh/config
```

Salin baris `ssh-ed25519 …` yang tampil (ini kunci **publik**, aman disalin). Di GitHub: halaman repo NEKAT →
**Settings → Deploy keys → Add deploy key** → Title `server-staging` (atau `server-production`) → tempel →
**jangan** centang "Allow write access" → **Add key**.

Kembali ke server (ganti `PEMILIK/nekat-app` dengan alamat repo Anda):

```bash
sudo mkdir -p /opt/nekat && sudo chown "$USER": /opt/nekat
git clone git@github.com:PEMILIK/nekat-app.git /opt/nekat
cd /opt/nekat/deploy
```

## 6. Isi konfigurasi

### 6a. Buat file rahasia dengan kunci acak

```bash
cd /opt/nekat/deploy
./nekat.sh siapkan-env
```

Ini membuat `deploy/.env.produksi` (hanya bisa dibaca user Anda, diabaikan git) berisi kunci acak untuk
database, login, admin, checkout, dan kode ambil drop point (`KODE_AMBIL_KUNCI`). Kunci tidak ditampilkan.

**Server yang sudah berjalan sebelum T-062** (file `.env.produksi` sudah ada): jalankan lagi
`./nekat.sh siapkan-env`. File lama tidak ditimpa; hanya `KODE_AMBIL_KUNCI` yang masih kosong diisi kunci
acak. Lalu `./nekat.sh mulai` dan simpan ulang salinan `.env.produksi`. Tanpa kunci ini kode ambil nonaktif
(pembeli tidak melihat kode; serah di drop point hanya dengan kode authenticator admin). Mengganti kunci
membuat kode yang sedang beredar tidak berlaku (paket tersebut diserahkan tanpa kode).

### 6b. Isi bagian yang harus diisi manual

```bash
nano .env.produksi
```

(Di nano: geser dengan tombol panah; simpan **Ctrl+O** lalu **Enter**; keluar **Ctrl+X**. Di Termux/Cloud
Shell, tombol Ctrl ada di baris tombol tambahan.)

Isi **untuk start pertama** (aplikasi menolak start bila ada isian setengah jadi, jadi bagian yang belum
siap dibiarkan kosong dulu):

| Variabel | Staging | Production |
|---|---|---|
| `NODE_ENV` | `staging` | `production` |
| `NEKAT_DOMAIN` | mis. `staging.contoh.id` (tanpa `https://`) | mis. `nekat.contoh.id` |
| `ACME_EMAIL` | email pengelola (pemberitahuan sertifikat) | sama |
| `NEKAT_IZINKAN_DATA_UJI` | `1` bila memakai contoh zona fiktif | **`0`** |
| `NEKAT_IZINKAN_DRAF_LEGAL` | `1` (S&K masih draf) | **`0`** (menunggu SK-02) |
| `PEMBAYARAN_GATEWAY`, `XENDIT_SECRET_KEY`, `XENDIT_CALLBACK_TOKEN` | **biarkan kosong** — diisi di §8 | **biarkan kosong** — diisi di §8 |
| `PEMBAYARAN_NAMA_MERCHANT` | nama badan usaha (3–64 karakter), boleh diisi sekarang | sama |
| `WA_MODE` | `log` dulu (lihat catatan di bawah) | **`meta`**, WAJIB dari start pertama |
| `WA_API_VERSI`, `WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN` | kosong selama `log` | **WAJIB** diisi dari WhatsApp Manager (lihat `.env.example`) |

Catatan WhatsApp:

- **Staging**: `WA_MODE=log` membuat aplikasi bisa start walau kredensial Meta belum ada, tetapi kode OTP
  **tidak terkirim**, jadi belum ada yang bisa login sebagai pembeli (`./nekat.sh cek` menandai ✗ — itu memang
  diharapkan di tahap ini). Setelah kredensial Meta ada: `WA_MODE=sandbox`, isi tiga variabel WA di atas +
  `WA_SANDBOX_NOMOR_IZIN` (hanya nomor penguji), lalu `./nekat.sh mulai`.
- **Production**: aplikasi **menolak start** tanpa `WA_MODE=meta` lengkap dengan kredensialnya (`log` dan
  `sandbox` ditolak di production). Siapkan akun WhatsApp Business badan usaha sebelum server production
  dinyalakan.

Penjelasan setiap variabel ada di `.env.example` (akar repo). Jangan mengubah baris kunci acak yang sudah
terisi (`HP_HMAC_KUNCI`, `ADMIN_TOTP_KUNCI`, dst.): menggantinya setelah aplikasi dipakai membuat akun lama
tidak bisa masuk.

**Simpan salinan** isi `.env.produksi` ke pengelola sandi sekarang (buka dengan `nano`, salin ke catatan
aman di pengelola sandi). Bukan ke chat, email, atau WhatsApp.

### 6c. Data zona & drop point

```bash
cp ../config/lokasi.example.json konfig/lokasi.json
nano konfig/lokasi.json
```

Contoh berisi koordinat **fiktif** bertanda `"uji": true`: hanya diterima di staging dengan
`NEKAT_IZINKAN_DATA_UJI=1`. Untuk production, isi gudang, zona, dan drop point sungguhan (format: T-015),
hapus `"uji": true`. Tanpa berkas ini aplikasi tetap jalan, tetapi pemilihan zona menjawab "belum diatur".

## 7. Jalankan

```bash
cd /opt/nekat/deploy
./nekat.sh mulai
```

Pertama kali 5–15 menit (membuat image). Selesai bila tampil `✓ API sehat` dan tabel status. Lalu:

```bash
./nekat.sh cek
```

Hasilnya hanya ✓/✗, tanpa isi kunci. Pada start pertama wajar ada dua hal belum ✓: Pembayaran ("gateway
nonaktif", diisi di §8) dan — di staging — WhatsApp `log`. Bagian **Alamat** menampilkan alamat aplikasi, panel admin, dan
**Webhook URL untuk Xendit**. Buka alamat aplikasi di HP: harus tampil gembok (HTTPS) tanpa peringatan.

Catatan: bila `cek` menulis alamat publik "tidak bisa dihubungi dari dalam server", buka alamat itu dari HP.
Sebagian penyedia cloud memang tidak mengizinkan server memanggil IP publiknya sendiri.

### 7a. Akun admin owner

```bash
./nekat.sh admin
```

Isi nama, nomor HP, kata sandi. Rahasia TOTP tampil **sekali**: di Google Authenticator pilih
**+ → Masukkan kunci penyiapan**, tempel, lalu ketik kode 6 digit yang muncul. Simpan kode pemulihan di
pengelola sandi. Panel admin: `https://DOMAIN/admin`.

## 8. Daftarkan Webhook URL di Xendit

1. Dashboard Xendit: **Test Mode** untuk staging, **Live Mode** untuk production (tombol di atas).
2. **Settings → Developers → API Keys → Generate secret key**, izin **Money-in: Write**, lainnya **None**.
   Salin kunci → `nano .env.produksi`, isi `XENDIT_SECRET_KEY` dan ubah `PEMBAYARAN_GATEWAY=xendit` (keduanya
   bersama `XENDIT_CALLBACK_TOKEN` dari langkah 3 — jangan start dengan salah satu saja). Kunci hanya tampil
   sekali. Staging: kunci Test `xnd_development_…`; production: kunci Live `xnd_production_…`.
3. **Settings → Developers → Webhooks**: salin **Webhook verification token** → isi `XENDIT_CALLBACK_TOKEN`.
4. Di halaman yang sama, kolom produk **Payments / Payment Request (API v3)** (peristiwa pembayaran berhasil,
   gagal, kedaluwarsa): isi `https://DOMAIN/api/webhook/xendit` (persis seperti tampil di `./nekat.sh cek`).
   Simpan.
5. Pastikan `PEMBAYARAN_NAMA_MERCHANT` terisi. Setelah mengubah `.env.produksi`, terapkan: `./nekat.sh mulai`, lalu `./nekat.sh cek` (bagian Pembayaran ✓).
6. Tombol **Test** di Xendit: `200`/`400` = jalur & token benar; `401` = token beda dengan dashboard (atau
   beda mode Test/Live); `503` = gateway belum aktif (lihat `./nekat.sh cek`); gagal terhubung = DNS/port 443.

## 9. Cadangan & pemulihan

### 9a. Otomatis

Container `backup` membuat cadangan setiap hari jam **02:30 WIB** (`CADANGAN_JAM_UTC=19:30`), dan sekali
saat pertama start. Berkas di `/opt/nekat/deploy/cadangan/`:

- `harian/` — 7 terakhir, `mingguan/` — 4 terakhir (cadangan hari Minggu).
- Setiap cadangan dicek bisa dibaca dan diberi checksum `.sha256`. Status `backup` di `./nekat.sh status`
  menjadi **unhealthy** bila cadangan terakhir lebih tua dari 26 jam.

Perintah:

```bash
./nekat.sh cadangkan          # cadangan sekarang
./nekat.sh daftar-cadangan    # daftar berkas
```

### 9b. Uji pulih — WAJIB sebulan sekali

Cadangan yang belum pernah dicoba dipulihkan belum tentu bisa dipakai. Uji ini memulihkan cadangan ke
database **sementara**, membandingkannya dengan database aktif, lalu menghapusnya. Data aktif tidak tersentuh.

```bash
./nekat.sh uji-pulih
```

Harus berakhir `✓ UJI PULIH BERHASIL`. Catat tanggal + nama berkas di log operasi (issue/progress). Bila
`✗`: jangan tunda, laporkan ke squad Build & QA.

### 9c. Salinan di luar server (sangat disarankan)

Cadangan di server ikut hilang bila server rusak/terhapus. Kirim salinan terenkripsi ke penyimpanan lain
(mis. Google Drive) dengan **rclone**. Langkah singkat (detail di `deploy/backup/kirim-offsite.sh`):

1. `sudo apt-get install -y rclone`
2. `sudo rclone config` → buat remote penyimpanan (mis. nama `gdrive`), lalu remote jenis **crypt** di atasnya
   (mis. nama `nekat-aman`, tujuan `gdrive:nekat-cadangan`). rclone meminta **dua** sandi: `password` dan
   `password2` (salt). Pilih sandi acak dan **simpan keduanya** di pengelola sandi: tanpa keduanya cadangan di
   luar server tidak bisa dibuka dari server baru. Cadangan berisi data pribadi pembeli: **wajib lewat remote crypt**.
3. Isi `RCLONE_TUJUAN=nekat-aman:` di `.env.produksi`.
4. Coba: `sudo bash /opt/nekat/deploy/backup/kirim-offsite.sh`
5. Otomatis tiap hari: `sudo crontab -e`, tambahkan baris
   `30 20 * * * cd /opt/nekat/deploy && bash backup/kirim-offsite.sh >> /var/log/nekat-offsite.log 2>&1`
6. Retensi di tujuan: skrip hanya **menyalin** (berkas lama di tujuan tidak ikut terhapus saat dirotasi di
   server). Saran: simpan harian 30 hari dan mingguan 6 bulan — sebulan sekali jalankan
   `sudo rclone delete nekat-aman:harian --min-age 30d` dan `sudo rclone delete nekat-aman:mingguan --min-age 180d`.
   Lama penyimpanan data pribadi mengikuti Kebijakan Privasi; angka final diputuskan pemilik.

### 9d. Memulihkan database (keadaan darurat)

**Mengganti seluruh isi database** dengan isi cadangan. Pesanan/pembayaran setelah waktu cadangan itu
**hilang dari database** (catat dulu dari dashboard Xendit). Lakukan hanya atas keputusan pemilik.

```bash
./nekat.sh daftar-cadangan
./nekat.sh pulihkan harian/nekat-20270101T193000Z.dump     # ganti dengan nama berkas yang dipilih
```

Skrip meminta Anda mengetik `PULIHKAN`, membuat cadangan pengaman isi sekarang, menghentikan api & worker,
memulihkan, lalu menjalankan lagi (migrasi menyesuaikan skema). Akhiri dengan `./nekat.sh cek`.
Bila cadangan pengaman **gagal**, skrip berhenti sebelum database dihapus. Lanjut hanya bila database sekarang
memang rusak, dengan mengetik `LANJUT-TANPA-CADANGAN`.

### 9e. Server hilang total

1. Buat server baru: langkah 2–5.
2. Kembalikan `deploy/.env.produksi` dari pengelola sandi (`nano .env.produksi`, tempel, simpan,
   `chmod 600 .env.produksi`) dan `konfig/lokasi.json`.
3. `./nekat.sh mulai` (database kosong dibuat).
4. Salin berkas cadangan terakhir (dari rclone: `sudo rclone copy nekat-aman:harian/NAMA.dump cadangan/harian/`,
   ikut berkas `.sha256` dan `.peran.sql`), lalu `./nekat.sh pulihkan harian/NAMA.dump`.
5. Bila memakai role database terpisah (§11): `./nekat.sh siapkan-peran` (password role tidak ikut cadangan).
6. Arahkan DNS ke IP baru (langkah 4).

## 10. Update & kembali ke versi sebelumnya

Update ke versi terbaru di branch `main` (hanya setelah rilis disetujui pemilik squad, CLAUDE.md aturan 3):

```bash
cd /opt/nekat/deploy
./nekat.sh perbarui
```

Urutannya: cadangan pengaman → `git pull` → build image versi baru → jalankan → tunggu API sehat. Cadangan
atau build gagal = berhenti, versi lama tetap jalan tanpa disentuh. Bila versi baru tidak sehat dalam 5 menit,
skrip **otomatis kembali** ke versi sebelumnya.

Kembali manual ke versi sebelumnya (tanpa build, < 1 menit):

```bash
./nekat.sh kembalikan
```

**Penting soal database:** migrasi database hanya maju. Bila versi baru sudah menambah/mengubah tabel, versi
lama bisa error walau image-nya sudah kembali. Dalam hal itu pulihkan **cadangan pengaman** yang dibuat
`perbarui` tepat sebelum update (§9d, berkas terbaru sebelum jam update).

`./nekat.sh status` menampilkan versi aktif & sebelumnya (kode commit git).

## 11. Role database terpisah (setelah T-056 di-merge)

Bawaan: api, worker, dan migrasi memakai satu user database (`nekat`, superuser container). Setelah T-056
ada di `main`, pisahkan hak (lihat `docs/panduan/peran-database.md`): migrasi memakai `nekat_migrator`,
aplikasi memakai `nekat_app` yang tidak bisa mengubah struktur tabel.

1. Isi dua sandi acak baru di `.env.produksi`:
   ```bash
   echo "NEKAT_MIGRATOR_SANDI=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')" >> .env.produksi
   echo "NEKAT_APP_SANDI=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')" >> .env.produksi
   ```
   (Baris kosong `NEKAT_MIGRATOR_SANDI=` / `NEKAT_APP_SANDI=` di atasnya boleh dihapus; yang dipakai baris terakhir.)
2. `./nekat.sh siapkan-peran` → membuat kedua role (aman diulang).
3. `nano .env.produksi`, ubah dua baris (sandi = nilai dari langkah 1, terlihat di file):
   - `DATABASE_URL=postgres://nekat_app:SANDI_APP@db:5432/nekat`
   - `DATABASE_URL_MIGRASI=postgres://nekat_migrator:SANDI_MIGRATOR@db:5432/nekat`
4. Database **lama** (sudah dipakai sebelum langkah ini, tabelnya dibuat user `nekat`): alihkan pemilik
   tabel sekali ke `nekat_migrator`: `./nekat.sh siapkan-peran --alihkan-pemilik`.
5. `./nekat.sh mulai`, lalu sekali lagi `./nekat.sh siapkan-peran` (mencabut hak `nekat_app` atas tabel
   migrasi yang baru dibuat), lalu `./nekat.sh cek` → "Terhubung sebagai nekat_app".

## 12. Masalah umum

| Gejala | Penyebab & solusi |
|---|---|
| Browser: "koneksi tidak aman" / sertifikat tidak terbit | DNS belum mengarah ke IP server (langkah 4) atau port 80/443 tertutup (langkah 2a/2d). Lihat `./nekat.sh log web`. Setelah diperbaiki: `./nekat.sh mulai`. Jangan mengulang berkali-kali dalam satu jam (batas Let's Encrypt) |
| `✗ Langkah siapkan (migrasi) gagal` | `./nekat.sh log siapkan`. Pesan menyebut nama variabel yang salah, mis. `DATABASE_URL` |
| `API tidak sehat` / `Konfigurasi … tidak valid: NAMA_VARIABEL` | `./nekat.sh log api`, perbaiki variabel yang disebut di `.env.produksi`, lalu `./nekat.sh mulai` |
| Build berhenti / "Killed" | Memori kurang: pastikan swap aktif (`swapon --show`, langkah 2d) |
| Disk penuh | `docker system df` lalu `docker builder prune -f`. Jangan hapus folder `cadangan/` atau volume |
| `backup` unhealthy | `./nekat.sh log backup`; lalu `./nekat.sh cadangkan` untuk mencoba langsung |
| Pembeli tidak menerima OTP | `WA_MODE` harus `sandbox` (hanya nomor di daftar izin) atau `meta`; `log` tidak mengirim apa pun |
| `Pool overlaps with other one on this network` | Subnet `172.30.10.0/24` bentrok. Ganti subnet + tiga alamat IP di `docker-compose.yml` bersamaan (squad Build & QA) |
| Kunci bocor | Xendit: revoke di dashboard, buat baru, isi `.env.produksi`, `./nekat.sh mulai`. Kunci aplikasi (`HP_HMAC_KUNCI`, `ADMIN_*`, `OTP_*`, `SESI_*`): jangan diganti sendiri; ada prosedur rotasi (`.env.example`), hubungi squad Build & QA |

## 13. Ringkasan perintah (dari `/opt/nekat/deploy`)

| Perintah | Fungsi |
|---|---|
| `./nekat.sh siapkan-env` | Buat `.env.produksi` berisi kunci acak (sekali); file lama: hanya melengkapi kunci baru yang kosong (`KODE_AMBIL_KUNCI`) |
| `./nekat.sh mulai` | Build + jalankan / terapkan perubahan `.env.produksi` |
| `./nekat.sh status` | Status container + versi aktif |
| `./nekat.sh cek` | Cek konfigurasi ✓/✗ + alamat webhook (tanpa rahasia) |
| `./nekat.sh log api` | Log (juga `worker`, `web`, `db`, `backup`, `siapkan`) |
| `./nekat.sh admin` | Buat akun admin owner |
| `./nekat.sh cadangkan` / `daftar-cadangan` | Cadangan sekarang / daftar berkas |
| `./nekat.sh uji-pulih` | Uji pulih bulanan (data aktif aman) |
| `./nekat.sh pulihkan <berkas>` | Ganti database dengan cadangan (darurat) |
| `./nekat.sh perbarui` / `kembalikan` | Update ke `main` terbaru / kembali ke versi sebelumnya |
| `./nekat.sh siapkan-peran` | Role database terpisah (T-056, §11) |
| `./nekat.sh berhenti` | Hentikan semua (data tetap) |

## Lampiran: detail teknis (untuk squad Build & QA)

- Berkas: `deploy/Dockerfile` (target `api`, `worker`, `web`), `deploy/docker-compose.yml`, `deploy/Caddyfile`,
  `deploy/nekat.sh`, `deploy/backup/*.sh`, `deploy/bin/*` (siapkan-db, healthcheck, cek-server).
- Image: multi-stage, `pnpm deploy --prod` (tanpa devDependencies), kode milik root & hanya-baca, proses
  sebagai user non-root (`node` uid 1000, `caddy` uid 10001), root filesystem read-only, `cap_drop: ALL`,
  `no-new-privileges`. Base image dipin ke versi persis; **digest belum dipin** (TODO T-045, registry tidak
  terjangkau saat T-045b). Dependabot (ekosistem docker) memantau `deploy/Dockerfile`.
- Jaringan: `tepi` (Caddy 172.30.10.10 ↔ api 172.30.10.20), `data` (internal, tanpa internet: db, siapkan,
  api, worker, backup), `keluar` (internet untuk worker). API mendengar hanya di 172.30.10.20, `TRUST_PROXY`
  = 172.30.10.10; Caddy tanpa `trusted_proxies` sehingga `X-Forwarded-For` kiriman klien diganti IP asli.
  Bila kelak di belakang CDN/Cloudflare: tambah `trusted_proxies` di Caddyfile.
- Header: CSP `default-src 'self'` (img `https:` untuk URL gambar produk dari admin, `blob:` untuk QR tagihan,
  `data:`), HSTS 1 tahun, `X-Frame-Options: DENY` + `frame-ancestors 'none'`, Referrer-Policy,
  Permissions-Policy `geolocation=(self)`, COOP/CORP. Batas body: `/api/admin/impor-produk/*` 3 MiB, `/api/*` 1 MiB,
  statis 64 KiB; `read_body` 2 menit (impor dari HP lambat). Tidak ada log akses Caddy (path bisa memuat kode grup).
- Urutan start: `db` sehat → `siapkan` (migrasi dengan `DATABASE_URL_MIGRASI` bila diisi, selain itu
  `DATABASE_URL`; seed; sinkron-lokasi; muat-legal) harus exit 0 → `api`, `worker` → `web` setelah api sehat.
  Variabel operator (`POSTGRES_PASSWORD`, `DATABASE_URL_MIGRASI`, `DATABASE_URL_ADMIN`, sandi role) dikosongkan
  untuk api/worker; worker juga tanpa `XENDIT_CALLBACK_TOKEN`/`DEV_OTP_TOKEN`.
- Cadangan: `pg_dump -Fc --create` (ikut hak tingkat database untuk role T-056) + `pg_dumpall --roles-only
  --no-role-passwords`, verifikasi `pg_restore --list`, sha256, rotasi 7/4. Uji pulih ke `nekat_uji_pulih`.
- CI: job `image-deploy` di `.github/workflows/ci.yml` membangun ketiga image (tanpa push) dan menjalankan
  stack compose yang sama (domain `localhost`), lalu cadangan + uji pulih.
