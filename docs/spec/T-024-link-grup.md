# T-024 — Link unik grup `/g/:kode` + deep link

| Atribut | Nilai |
|---|---|
| Task | T-024, branch `task/T-024-link-grup` |
| Penyusun | Frontend Developer (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Sumber | `project-specs/keputusan.md` §3 (link unik + deferred deep link + PWA), #6 (domain dari konfigurasi), K-22, K-32, K-33, G-01, H11; `docs/flow/group-order.md` B-01/B-02/B-03; `docs/spec/T-007-ux-halaman.md` H-05/H-06; `docs/spec/T-008-komponen-ui.md` §4; `docs/spec/T-022a-engine-grup.md` §4 |
| API | Tidak diubah. Memakai `GET /api/grup/:kode`, `POST …/gabung`, `POST …/keluar` dari T-022a |

Tidak ada harga yang diisi di kode. Nominal di keranjang anggota hanya diformat dari respons server.

## 1. Halaman H-05 `/g/:kode` (`apps/web/src/grup/`)

| Berkas | Isi |
|---|---|
| `kode.ts` | `POLA_KODE_GRUP` = CHECK DB `grup_kode_link_format` (`^[A-HJ-NP-Z2-9]{6}$`), `normalisasiKode`, `pathGrup`, `pathApiGrup` (selalu `encodeURIComponent`) |
| `api.ts` | Klien GET/gabung/keluar; CSRF pembeli diambil lewat `GET /api/saya` bila belum ada di memori; 403 `CSRF_TIDAK_VALID` → token dikosongkan, diambil ulang, dicoba **sekali** lagi (pola `tagihan/api.ts`, T-016c); `Retry-After` dibaca untuk 429/503 |
| `tampilan.ts` | Keputusan tampilan murni: data/galat → state; teks status, progres "X akun · syarat Y akun", pesan galat gabung/keluar |
| `link.ts` | Base URL, link undangan, teks ajakan WhatsApp, URL `wa.me`, data Web Share |
| `HalamanGrup.tsx`, `AjakTetangga.tsx`, `grup.css` | UI |

**Alur keadaan**

| Keadaan | Tampilan |
|---|---|
| Kode format salah | Sama dengan 404 ("Link grup tidak ditemukan" + "Ke katalog"). API **tidak** dipanggil (hemat jatah anti enumerasi) |
| Kode huruf kecil/berspasi | Dialihkan (`replace`) ke URL kanonik huruf besar |
| 401 (belum masuk) | "Kamu diajak Belanja Bareng" + "Masuk untuk ikut grup" → `linkMasuk('/g/KODE')` (anti open redirect T-016b) |
| 404 | "Link grup tidak ditemukan" tanpa info lain |
| 429 | "Terlalu banyak percobaan" + "Coba lagi dalam N detik" (dari `Retry-After`; tombol Coba lagi nonaktif selama hitungan) |
| 503 `GRUP_SIBUK` | "Grup sedang ramai" + Coba lagi |
| 403 `AKUN_DIBEKUKAN` / `AKUN_DIHAPUS` (T-016c) | Pesan sendiri + "Ke katalog", **tanpa** Coba lagi |
| 503 lain / galat | Pesan server + Coba lagi |
| Jaringan putus, atau offline tanpa data (query TanStack dijeda, tidak menghasilkan galat) | "Gagal terhubung. Periksa sinyal lalu coba lagi." — bukan skeleton tanpa akhir |
| Bukan anggota | Slot kirim, jam tutup, status, progres akun. **Tanpa** nama/isi barang anggota (K-32). Tombol "Ikut grup" hanya bila status DIBUKA/AKTIF, tagihan belum terbit (K-22), dan `bisaGabung` |
| Anggota | Kepala (host disamarkan), status, progres, keranjang sendiri (subtotal & total dari server), daftar anggota bernama samaran (huruf awal di avatar), tombol ajak, ajakan pasang PWA, "Keluar dari grup" (konfirmasi; teks host menyebut perpindahan host K-33) |

Query: tanpa retry otomatis dan tanpa refetch saat fokus (404/429 tidak memboroskan jatah enumerasi). Polling 30 detik hanya untuk anggota selama grup mengumpulkan (T-007 H-05: pengumuman `polite` maks 1×/30 detik).

**Ikut grup:** belum masuk → `linkMasuk`. Zona belum dipilih → `/zona?kembali=/g/KODE` (sudah didukung `tujuanSetelahZona`). Galat gabung dipetakan: 401 → Masuk; 403 `BELUM_SETUJU_SK` → `linkPersetujuan('/g/KODE')` (layar H-08 T-017); 403 `AKUN_DIBEKUKAN`/`AKUN_DIHAPUS` → pesan tanpa aksi; 403 `CSRF_TIDAK_VALID` setelah ulang sekali → muat ulang; 403 `LUAR_ZONA`/`ZONA_BERBEDA` → pilih zona; 409 `SUDAH_ANGGOTA`/`GRUP_TUTUP` → muat ulang; 429/503 → coba lagi.

**LG-01 (T-024b):** web mengirim `tujuan: { jenis: "DROP_POINT", dropPointKode }`. Pengguna memilih tempat ambil sendiri dari daftar drop point zona di HP (`GET /api/zona`); tanpa pilihan bawaan, kecuali zona dengan tepat satu drop point (langsung terpilih, tetap ditampilkan). "Antar ke rumah" tampil nonaktif dengan teks "Antar ke rumah segera tersedia" (API alamat belum ada). Server memetakan kode → id drop point aktif **di zona grup** (gabung) / **zona slot** (buat grup); kode tak dikenal, nonaktif, atau milik zona lain → 422 `TUJUAN_TIDAK_VALID`, sama persis dengan id tidak sah. Agar urutan galat tidak menjadi oracle zona, repo lebih dulu menjalankan semua cek yang tidak bergantung tujuan (slot ditutup/terlalu dekat cut-off, status akun + S&K, sudah anggota, sudah punya grup di slot; pra-cek tanpa kunci, cek berkunci T-022a tetap di tempatnya), dan zona grup nonaktif → `LUAR_ZONA` sebelum kode dicari. Dites di PG16: galat identik untuk kode zona grup, zona lain, dan tak dikenal. Sisa selisih yang diterima dicatat di LG-07. Web menampilkan galat itu tepat di bawah tombol sebagai "Tempat ambil yang kamu pilih tidak melayani grup ini…" + tombol Pilih zona. Tombol "Ikut grup" nonaktif sampai ada pilihan sah; alasannya tampil di bawah tombol (daftar sedang dimuat / belum termuat / pilih zona / pilih tempat). Bentuk id lama tetap diterima (drop point zona lain → `ZONA_BERBEDA` seperti T-022a). Tanpa migrasi.

## 2. Ajak tetangga (T-008 §4)

- Link = `{BASE_URL}{pathLink}`; `pathLink` dari server dipakai hanya bila berbentuk `/g/{kode yang sama}` dengan opsional `?ref=` opaque (F-22, dibuat server, diteruskan persis — TC-UI-41); selain itu disusun dari kode.
- `BASE_URL` = env build `VITE_BASE_URL_PUBLIK` (http/https, tanpa kredensial/query/fragment), cadangan `location.origin`. Tidak ada domain di kode (TC-UI-44).
- Pesan bawaan tanpa Rp, nama/HP anggota, "Mitra", "drop point". Link ditambahkan **sekali** di baris terakhir saat kirim (link yang diketik ulang dibuang).
- `https://wa.me/?text=` + `encodeURIComponent`, dibuka dengan `location.href`.
- "Salin link" (Clipboard API; gagal → kotak link dipilih + "Tekan lama untuk menyalin"), "Bagikan lainnya" hanya bila `navigator.share` ada (link di `url`, tidak di `text`).
- Lembar = `<dialog>` modal (fokus pertama ke "Kirim lewat WhatsApp", Esc / ketuk latar menutup, fokus kembali ke pemicu). Tidak dirender setelah tagihan terbit / grup tutup. Offline → tombol nonaktif + keterangan.

## 3. Ajakan "Tambah ke layar utama" (H-06)

- `pwa/pasang.ts` menangkap `beforeinstallprompt` sejak aplikasi dimuat (`main.tsx`), karena event bisa datang sebelum H-05 dirender; `appinstalled` menyembunyikan ajakan.
- `pwa/pasang-logika.ts` (murni, dites): tombol "Pasang" bila ada prompt; iPhone/iPad (termasuk iPadOS yang mengaku Macintosh) → petunjuk manual 2 langkah; tidak tampil bila `display-mode: standalone`.
- "Nanti saja" → waktu disimpan di `localStorage` `nekat:ajakan-pasang-ditutup` (dalam `try/catch`), tidak muncul 7 hari. Prompt ditolak di dialog sistem juga dicatat.
- Di H-05 ditampilkan inline (bukan melayang) untuk anggota, agar tidak menutupi tombol.

## 4. Deep link app native (disiapkan, Fase 5)

Template (nilai `GANTI_*` = placeholder, bukan rahasia; fingerprint sertifikat & Team ID memang publik):

- `docs/deeplink/assetlinks.template.json` → disajikan sebagai `https://{domain}/.well-known/assetlinks.json` (Android App Links, path `/g/*`).
- `docs/deeplink/apple-app-site-association.template.json` → `https://{domain}/.well-known/apple-app-site-association` (tanpa ekstensi, `Content-Type: application/json`, tanpa redirect).

Template sengaja **tidak** di `apps/web/public/` agar tidak tersaji ke publik dengan nilai palsu. Service worker sudah mengecualikan `/.well-known/` dari `navigateFallback` agar berkas itu tidak dijawab `index.html`.

**Saat app native ada:**
1. Salin template ke `apps/web/public/.well-known/` (atau sajikan dari reverse proxy), isi nama paket / fingerprint Play App Signing / Team ID + Bundle ID.
2. App terpasang: OS membuka app langsung di `/g/KODE`; app memvalidasi kode dengan pola yang sama lalu memanggil `GET /api/grup/:kode`.
3. **Deferred (belum terpasang)** — Android: halaman web menautkan ke Play Store dengan `referrer=grup%3DKODE` (Play Install Referrer API); app membaca referrer sekali saat pertama dibuka, memvalidasi pola, lalu membuka `/g/KODE`. iOS: ditunda ke Fase 5 (H11); tidak memakai fingerprinting atau clipboard (privasi).
4. Kode dari referrer/URL diperlakukan sebagai masukan tak tepercaya (validasi pola, encode di URL API).

## 5. Konfigurasi

| Env | Tempat | Keterangan |
|---|---|---|
| `VITE_BASE_URL_PUBLIK` | build web (`apps/web/.env` atau env CI) | Ikut ke bundle publik, bukan rahasia. Kosong → origin halaman |

## 6. Tes

`grup/kode.test.ts` (pola = CHECK DB, normalisasi, encode), `grup/link.test.ts` (base URL, link, WIB, teks ajakan, TC-UI-40/41/42/46/48/49), `grup/api.test.ts` (fetch palsu: CSRF ambil/segarkan/ulang sekali, Retry-After, body bukan JSON, jaringan), `grup/tampilan.test.ts` (keputusan tampilan 404/401/403 akun/429/503/offline tanpa data, ikut/keluar/ajak per status, pesan galat, Retry-After), `pwa/pasang-logika.test.ts` (mode ajakan, jeda 7 hari, iOS).

## 7. Keputusan terbuka (usulan)

| # | Keputusan | Pemilik | Rekomendasi |
|---|---|---|---|
| LG-01 | Sumber `tujuan` gabung dari web: API butuh `dropPointId`/`alamatId` (UUID) yang tidak pernah dikirim ke web | Joseph | **Dikerjakan T-024b, menunggu persetujuan Joseph.** API gabung & buat grup juga menerima `{ jenis: "DROP_POINT", dropPointKode }`; server memetakan kode → id di zona grup/slot; kode tak dikenal/zona lain → `TUJUAN_TIDAK_VALID` (sama dengan id tidak sah). Tanpa drop point bawaan: pengguna memilih dari daftar zona (zona satu drop point langsung terpilih). Antar rumah/alamat tetap di T-022b/T-033 |
| LG-02 | Pengunjung belum masuk: flow B-02.2 mengizinkan melihat jam tutup & jumlah akun, tetapi `GET /api/grup/:kode` mewajibkan login | Randy + Joseph | Fase 1 tetap wajib masuk (anti enumerasi, K-32); halaman menampilkan ajakan masuk. Bila konversi rendah, buat ringkasan publik minimal dengan batas laju per IP |
| LG-03 | Cadangan base URL: task memakai `location.origin`, T-008 §4.3 meminta tanpa bawaan (tombol disembunyikan) | Joseph | Build production wajib mengisi `VITE_BASE_URL_PUBLIK` (cek di CI); cadangan origin hanya untuk dev/preview. Jangka panjang: server mengirim `link` lengkap dari `APP_BASE_URL` |
| LG-04 | Nama grup di pesan WhatsApp & kepala H-05: API belum punya nama grup | Randy | Sementara tanpa nama ("Belanja Bareng di NEKAT"); tambah nama grup terfilter (maks 30 huruf) di T-022b bila diinginkan |
| LG-05 | Deferred deep link Android lewat Play Install Referrer | Joseph | Pakai Install Referrer saja (tanpa SDK atribusi pihak ketiga, tanpa fingerprinting); iOS tetap ditunda (H11) |
| LG-06 | Ajakan pasang PWA untuk anggota tampil setiap buka H-05 (selama tidak ditutup 7 hari), bukan hanya tepat setelah ikut | Randy | Seperti sekarang; tinjau dengan UX Researcher bila dianggap mengganggu |
