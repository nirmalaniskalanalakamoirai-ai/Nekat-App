# T-017 — Persetujuan S&K & Kebijakan Privasi

Status: v0.1 (30 Nov 2026) · Squad: Build & QA (Joseph) · Penyusun: Backend Architect + Frontend Developer
Dasar: `keputusan.md` §3 (wajib setuju sebelum ikut grup), **F-23** (S&K/Kebijakan Privasi berubah → persetujuan
ulang wajib sebelum gabung berikutnya), K-35 (hapus akun), H12/K-43 (data di Indonesia, log tanpa PII), #5
([kurung siku] dibiarkan dulu); T-004 §3.2 (`dokumen_legal`, `persetujuan_legal`); T-007 H-07, H-08.
Tanpa angka harga. **Tanpa migrasi** (skema T-004 sudah cukup). Isi hukum `docs/legal/*.md` tidak diubah.

## 1. Komponen

| Lapis | File | Isi |
|---|---|---|
| shared | `packages/shared/src/legal.ts` | Jenis, slug URL (`syarat`, `privasi`), judul, `TEKS_PERSETUJUAN_WAJIB` (persis dari akhir `kebijakan-privasi.md`, dijaga tes), kanal |
| domain | `packages/domain/src/legal/aturan.ts` | **Satu sumber aturan F-23**: `statusPersetujuanLegal`, `sudahSetujuSemuaLegal`, `cekVersiDisetujui` |
| db | `packages/db/src/legal/manifes.ts` | Baca & validasi `docs/legal/versi.json`, hash SHA-256 isi |
| db | `packages/db/src/repo/persetujuan-legal.ts` | `sudahSetujuSk` (pengganti versi PR #43), status per akun, `setujui`, pemuat `muatDokumenLegal` |
| db | `packages/db/src/cli.ts` | Perintah `muat-legal` (root: `pnpm db:muat-legal`) |
| api | `apps/api/src/legal/` | `LayananLegalPg` (teks dari berkas, versi dari DB), rute |
| api | `apps/api/src/pembeli/asal-mutasi.ts` | Cek JSON + Origin + Sec-Fetch-Site untuk mutasi pembeli (aturan sama dengan T-016) |
| web | `apps/web/src/legal/` | `/legal/syarat`, `/legal/privasi`, H-08 `/persetujuan`, pengurai Markdown minimal (tanpa innerHTML) |
| web | `apps/web/src/masuk/HalamanMasuk.tsx` | Setelah masuk: ke H-08 bila perlu setuju, lalu kembali ke tujuan semula |

## 2. Aturan F-23 (identik dengan `sudahSetujuSk` PR #43)

Per jenis dokumen (S&K, Kebijakan Privasi), dengan `sekarang` dari pemanggil:

1. **Berlaku** = baris `dokumen_legal` jenis itu dengan `berlaku_mulai ≤ sekarang`. Tidak ada → perlu setuju
   (`DOKUMEN_BELUM_ADA`), gerbang grup **gagal tertutup**. Versi masa depan tidak memengaruhi apa pun.
2. **Versi berlaku** (yang ditampilkan & satu-satunya yang boleh disetujui) = berlaku dengan `berlaku_mulai` terbesar.
3. **Batas wajib** = versi berlaku terbaru dengan `wajib_setuju_ulang = true` (boleh tidak ada).
4. Sah bila akun punya persetujuan atas dokumen **berlaku** dengan `berlaku_mulai ≥ batas wajib`
   (tanpa batas wajib: versi berlaku mana pun). Akun lolos gerbang grup bila kedua jenis sah.

Skenario wajib (diuji di domain, repo PG16, dan HTTP): v1 disetujui → v2 (wajib) berlaku → v3 (tidak wajib) berlaku
→ **perlu setuju** (`VERSI_BARU`), versi yang diminta = v3; persetujuan v2 atau v3 cukup; setelah v4 (wajib) berlaku,
v3 tidak cukup lagi. Hanya S&K terbaru + Kebijakan Privasi lama → ditolak.

## 3. Versi dokumen: manifes + CLI (manual, bukan otomatis di production)

`docs/legal/versi.json` mendaftar `{ jenis, versi, berkas, berlakuMulai (ISO + zona waktu), wajibSetujuUlang, draf }`.
Hash = SHA-256 isi berkas (BOM dibuang, CRLF → LF).

```bash
pnpm build
DATABASE_URL=… pnpm db:muat-legal --kering         # pratinjau
DATABASE_URL=… pnpm db:muat-legal                  # terapkan; --izinkan-draf hanya dev/staging
```

- **Idempoten**: versi yang sudah ada dengan hash, tanggal, dan flag sama → "sudah ada", tidak ditulis ulang.
- **Semua atau tidak sama sekali** (satu transaksi + advisory lock; dua operator paralel aman). Konflik → exit 1:
  isi berkas berbeda untuk versi yang sudah dimuat (harus versi baru), tanggal/flag berbeda, versi baru tidak lebih
  baru dari semua versi yang ada, versi pengganti berlaku surut atau kurang dari **jeda minimal** (bawaan 5 menit,
  env `LEGAL_JEDA_MINIMAL_MENIT` 1–10080) dari waktu muat, entri `draf` tanpa `--izinkan-draf`.
- Waktu acuan = **jam DB** (`clock_timestamp()` dibaca di transaksi yang sudah memegang advisory lock; bukan `now()`
  yang = awal transaksi, dan bukan jam mesin operator). Jeda minimal juga menjamin versi baru sudah ada di cache API
  (60 dtk) sebelum berlaku.
- Setiap versi baru dicatat di `log_audit` (`DOKUMEN_LEGAL_DIMUAT`, aktor SISTEM, hash + tanggal, tanpa PII).
- Versi 1 saat ini bertanda `draf: true` dan bertanggal sementara 30 Nov 2026 (menunggu SK-01/SK-02).
- Mengganti isi dokumen: tambah entri versi baru; bila berkas lama ditimpa sebelum versi baru berlaku, salin dulu
  berkas lama ke `docs/legal/arsip/` dan arahkan `berkas` entri lama ke sana (API hanya menyajikan teks yang hash-nya
  cocok dengan DB).

## 4. API

| Rute | Akses | Hasil |
|---|---|---|
| `GET /api/legal/:jenis` (`syarat`, `privasi`) `[?versi=N]` | publik | `{ jenis, slug, judul, versi, berlakuMulai, hashIsi, isi }` versi berlaku; `cache-control: public, max-age=60` (dengan `?versi=`: 300, URL per versi). `?versi=` bukan versi berlaku → **409 `VERSI_BERUBAH` + `versiBerlaku`** (`no-store`, tanpa teks). Slug lain → 404, versi berformat aneh → 400. Belum ada / teks tidak cocok hash → 503 (`no-store`) + alert `LEGAL_TEKS_TIDAK_COCOK` sekali per versi |
| `GET /api/persetujuan` | sesi pembeli | `{ perluSetuju, dokumen: [{ jenis, slug, judul, versiBerlaku, berlakuMulai, perluSetuju, alasan, versiDisetujui }] }`; `no-store` |
| `POST /api/persetujuan` | sesi + CSRF + JSON + Origin, akun **AKTIF** | body `{ dokumen: [{ jenis, versi, hashIsi (SHA-256 hex teks yang ditampilkan) }] (1–2, jenis unik), kanal?: "PWA" \| "APP" }` (strict) → status + `baru` |

POST: versi harus versi berlaku sekarang **dan** `hashIsi` harus sama dengan `dokumen_legal.hash_isi` versi itu (lain →
**409 `VERSI_BERUBAH`** + status terbaru; tidak ada yang dicatat — bukti bahwa teks yang disetujui = teks yang
tercatat), teksnya harus tersedia di server (503). Idempoten: `ON CONFLICT (akun, dokumen) DO NOTHING`; audit
`PERSETUJUAN_LEGAL` (aktor PENGGUNA, `{persetujuanId, dokumenLegalId, jenis, versi, kanal}`) hanya untuk baris baru.
**Akun `DIBEKUKAN`/`DIHAPUS` tidak boleh menyetujui** (konsisten dengan T-016c: akun beku juga tidak bisa ikut
grup): hook sesi menjawab 403 `AKUN_DIBEKUKAN`/`AKUN_DIHAPUS` untuk GET dan POST, dan repo menolak lagi (lapis kedua,
status akun dibaca `FOR SHARE` di transaksi pencatatan). Akun hanya dari sesi, tidak pernah dari body. Galat: 400
input, 401 belum masuk, 403 CSRF/Origin/akun, 409 versi/hash, 415 bukan JSON. Satu `sekarang` per permintaan setuju.

**Data minimum:** hanya akun, dokumen, `disetujui_pada`, kanal. `ip_hmac` dan `user_agent_ringkas` tidak diisi
(SK-03). Log permintaan hanya `{ baru, kanal }`. Teks dibaca dari berkas sekali saat start (`LEGAL_DIR`, bawaan
`docs/legal`); manifes rusak → API tetap jalan, rute legal 503.

## 5. Web

- `/legal/syarat`, `/legal/privasi`: publik, dimuat lazy. Markdown diurai jadi elemen React (judul, paragraf, daftar,
  tabel bergulir di dalam kotaknya, tebal/miring); tidak ada HTML mentah yang dieksekusi.
- H-08 `/persetujuan?kembali=…`: wajib login (belum → `/masuk?kembali=<tujuan>`); tidak perlu setuju → langsung ke
  tujuan. Judul "Sebelum ikut grup" atau "Ada pembaruan Syarat & Ketentuan" (`VERSI_BARU`); 3 butir ringkas; tombol
  "Baca …" membuka **lembar** (`<dialog>`) berisi teks versi yang akan disetujui; kotak wajib **tidak dicentang
  bawaan** dengan teks persis dokumen; "Kamu tetap bisa melihat katalog…" + tautan katalog.
- Teks kedua dokumen dimuat di awal lewat `?versi=<versi status>` (kunci react-query memuat versi, URL per versi →
  cache HTTP tidak menyajikan versi lama). "Setuju & lanjut" `aria-disabled` + alasan terbaca (`kesiapanSetuju`)
  selama: teks belum termuat, teks ≠ versi status (pesan + "Muat ulang"), belum dicentang, atau sedang menyimpan.
  Yang dikirim = versi + `hashIsi` teks yang termuat. 409 (`GET ?versi=` atau POST) → status dimuat ulang (atas
  tindakan pengguna / setelah POST), centang dilepas.
- Kembali ke tujuan: `tujuanSetelahSetuju` = `tujuanSetelahMasuk` (T-016) + tolak putaran ke `/persetujuan`.
- Layar masuk (H-07 cabang): setelah verifikasi (dan bila sudah masuk) memanggil `GET /api/persetujuan`; perlu setuju
  dan dokumen tersedia → `/persetujuan?kembali=<tujuan>`, selain itu ke tujuan. Halaman lain cukup memakai
  `linkMasuk(asal)` (satu tingkat `kembali=`; `kembali` bersarang menunggu #44 karena main menolak `%2F`).

## 6. Penyatuan dengan PR #43 (T-022a) — SELESAI

#43 sudah di main dan digabung ke branch ini. Kini hanya ada **satu** `sudahSetujuSk(tx, akunId, sekarang)`, di
`packages/db/src/repo/persetujuan-legal.ts` (aturan domain §2):

1. Salinan SQL di `packages/db/src/repo/grup.ts` dihapus; gerbang buat/gabung grup (`wajibAkunBolehIkut`) mengimpor
   fungsi tunggal itu. Tanda tangan sama; semantik sama (batas wajib = versi wajib berlaku terbaru, `≥` termasuk seri
   tanggal, dokumen belum ada → gagal tertutup, versi masa depan diabaikan).
2. `grup-persetujuan.int.test.ts` (#43) tetap dipertahankan sebagai tes kesetaraan dan kini menguji fungsi tunggal
   itu; tes grup HTTP (`apps/api/src/grup/grup.int.test.ts`) ikut lulus.
3. Sisa: pesan galat grup "belum setuju S&K" di web mengarah ke `linkMasuk(asal)` (layar masuk meneruskan ke H-08)
   atau langsung `linkPersetujuan(asal)` bila sudah masuk — dikerjakan bersama UI grup (T-028/H-05).

## 7. Tes

- Domain: aturan F-23 lengkap, batas tepat `berlaku_mulai = sekarang`, tanpa versi wajib, versi masa depan.
- DB (unit): manifes asli valid, teks kotak wajib = dokumen, validasi manifes, hash CRLF/BOM.
- DB (PG16): F-23 via SQL nyata, setujui (versi salah semua-atau-tidak, idempoten, audit tanpa PII, tanpa IP/UA),
  6 POST paralel → tepat 2 baris + 2 audit, akun dihapus, append-only; `muat-legal` (draf, kering, idempoten, isi
  berubah, tanggal mundur, berlaku surut, dua pemuat paralel).
- DB (PG16, putaran 1): hash isi beda → `HASH_TIDAK_COCOK`; akun DIBEKUKAN ditolak; pemuat memakai jam DB (surut,
  jeda minimal 5 menit, jeda bisa diatur).
- API (rute, palsu): publik/cache, `?versi=` (200/409/400), slug `__proto__`, hash teks tidak cocok, 401/403
  CSRF/Origin/415, **akun DIBEKUKAN 403 (GET & POST)**, body strict (tanpa/format `hashIsi`), 409 versi & hash,
  idempoten, kanal.
- API (PG16): login OTP nyata → F-23 lewat HTTP dengan jam bergerak; berkas diubah tanpa versi → 503; manifes asli
  disajikan utuh.
- Web: pengurai Markdown (dokumen asli tanpa kehilangan kata, tanpa putaran), tujuan & arah setelah masuk,
  `kesiapanSetuju` (tanpa centang → diblokir; teks belum termuat / versi beda → diblokir; payload versi + hash) dan
  `tindakanSetelahGagal` (409 → muat ulang). **Tes render komponen H-08 belum ada**: repo belum punya jsdom /
  testing-library (butuh dependensi baru) → dicek Evidence Collector di browser: `aria-disabled` tanpa centang,
  409 memuat ulang status, lembar baca, kembali ke tujuan.

## 8. Di luar cakupan

- SK-08 (trigger append-only `dokumen_legal`, tes diferensial dengan #43 — kini tidak perlu karena fungsi sudah tunggal, tautan `/legal/*` di footer/akun, judul
  netral & angka ringkasan dari konfigurasi). Kotak promo WA opsional di H-08 (SK-05), pemberitahuan WA sebelum versi baru berlaku (SK-06), penarikan
  persetujuan (SK-07), panel admin untuk versi dokumen (sementara CLI), tes E2E Playwright & QA browser
  (Evidence Collector), penyatuan cek asal mutasi di `masuk/rute.ts` dengan `pembeli/asal-mutasi.ts`.
