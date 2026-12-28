# T-074 — Spesifikasi Lingkaran Belanja (G-02)

| Atribut | Nilai |
|---|---|
| Task | T-074, branch `task/T-074-spec-lingkaran` (berbasis `task/T-073-prd-fase-2`) |
| Penyusun | Workflow Architect (squad Produk & flow, pemilik: Randy) |
| Versi / status | v0.1, 28 Des 2026 — **Draf**, menunggu review UX Architect, Backend Architect, AI-Generated Code Auditor (privasi) dan pass Reality Checker sebelum T-075 |
| Implementasi | T-075 (skema & API, Backend Architect), T-076 (UI + E2E, Frontend Developer + Test Automation) |
| Sumber wajib | `CLAUDE.md`; `project-specs/fase-2.md` §4.A, §9, §10; `keputusan-terbuka.md` bagian "Dari PRD Fase 2 — 28 Des" (F2-01 s.d. F2-05, F2-33), K-32, K-33, K-35, N-01, N-04, N-13, U-03, GR-01, GR-03, GR-04, SK-05, SK-07, F-22, F-23, CD-06, O-09, LG-02 |
| Dibaca | `docs/referensi/group-order/README.md` (G-02, R5, R9); `docs/spec/T-004-model-data.md` (§1, §3.1, §3.2, §3.8, §3.15, §6); `T-022a-engine-grup.md`; `T-024-link-grup.md`; `T-010-notifikasi-job.md` (§1.1, §1.7, §2, §3.3, §3.5); `T-017-persetujuan-sk.md`; `docs/flow/group-order.md` (B-01, B-02, B-12, B-13), `docs/flow/ongkir-slot.md` §5; kode `packages/db/src/skema/{akun,grup,notifikasi,log}.ts`, `packages/db/src/repo/grup.ts`, `packages/domain/src/grup/aturan.ts`, `packages/domain/src/notifikasi/{templat,pengirim-wa}.ts`, `apps/api/src/grup/rute.ts`, migrasi `0029` (trigger `akun_dihapus_cabut_sesi`) |
| Di luar cakupan | Referral/poin ajak teman (§5 PRD), WA undangan tanpa opt-in, admin mengelola lingkaran, "kick" anggota oleh pemilik, deep link native (Fase 5) |

**Tidak ada angka bisnis di dokumen ini.** Semua batas berupa kunci konfigurasi **tanpa nilai bawaan di kode**. Selama kunci kosong atau tidak sah, bagian fitur yang bergantung padanya **gagal tertutup** (tidak tersedia). Daftar angka yang harus diisi ada di §13. Panjang nama 1–40 karakter mengikuti teks PRD A-1 dan pola `akun.nama_panggilan` (batas teknis, bukan angka bisnis).

---

## 0. Ringkasan desain

1. **Lingkaran = daftar akun yang masing-masing menyetujui sendiri.** Menyimpan grup hanya membuat wadah dengan pemilik (host). **Tidak ada baris anggota yang dibuat sebelum anggota menekan "Ya"**: tawaran dihitung dari keikutsertaan di grup yang tertaut, bukan dari baris "diundang". Jadi relasi antartetangga tidak pernah tersimpan tanpa persetujuan (F2-01, R-03).
2. **"Belanja Bareng lagi" memakai jalur buat grup yang sudah ada** (`buatGrup` T-022a: zona, S&K, U-03, slot, batas laju GR-03). Jalur ini menambah tautan `grup_lingkaran` dan baris `undangan_grup` di **transaksi yang sama**. Menerima undangan = `POST /api/grup/:kode/gabung` yang sudah ada. Tidak ada jalan pintas yang melewati aturan grup §11–§17.
3. **Privasi:** yang tampil hanya `namaSamaran` (huruf awal + `***`) dan jumlah. Respons tidak memuat id akun, HP, alamat, atau isi keranjang. Alasan seseorang tidak diundang disatukan ke satu keranjang netral "Belum bisa diundang", kecuali "Beda zona" yang sudah diputuskan F2-04.
4. **Hapus akun & keluar = hapus baris**, ditegakkan oleh **trigger DB** pada `akun.status → DIHAPUS` (pola `akun_dihapus_cabut_sesi`, migrasi 0029), sehingga semua jalur hapus akun tercakup.
5. **WhatsApp hanya penguat.** Template marketing baru `lingkaran_undangan_v1` dikirim hanya ke akun dengan opt-in WA (N-13) **dan** opt-in promo, setelah template disetujui Meta. Sampai flag persetujuan dinyalakan, sistem **hanya mencatat log** (tanpa outbox). Jalur in-app dan link host selalu berfungsi.
6. **Expand-only**: 4 tabel baru, 3 kolom baru di `akun_notifikasi`, 1 trigger. Tidak ada `ALTER` pada `grup`/`peserta_grup`, tidak ada backfill, dan rollback cukup dengan mematikan flag.

---

## 1. Aktor

| Aktor | Peran |
|---|---|
| Pemilik (host) | Akun yang menyimpan grup sebagai lingkaran. Satu-satunya yang boleh mengganti nama dan menekan "Belanja Bareng lagi" |
| Anggota | Akun peserta grup tertaut yang menyetujui (`SETUJU`) |
| Calon anggota | Peserta grup tertaut yang belum menjawab tawaran |
| API (`apps/api`, rute `lingkaran/`) | Validasi sesi, CSRF, asal mutasi, batas laju; memanggil repo |
| Repo/domain (`packages/db`, `packages/domain/lingkaran`) | Aturan, transaksi, kunci |
| DB PostgreSQL 16 | Constraint, trigger hapus akun |
| Worker `wa-kirim` | Mengirim WA-42 bila semua gerbang lolos |
| Meta WhatsApp Cloud API | Pihak luar (template marketing) |
| Admin/owner | Mengisi konfigurasi & flag; tidak melihat isi lingkaran (§12, LB-12) |

## 2. Prasyarat

- Flag `fitur.lingkaran = true` (owner). Mati → semua rute §7 menjawab 404 `FITUR_NONAKTIF` dan web menyembunyikan semua pintu masuk.
- Kunci §13 terisi dan sah. `lingkaran.kebijakan_privasi_versi_min` terisi dengan versi Kebijakan Privasi yang sudah menyebut Lingkaran (R-03). Kosong → simpan & setuju ditolak 503 `LINGKARAN_BELUM_SIAP`.
- Login OTP (T-016) dan persetujuan S&K/Kebijakan Privasi berlaku (T-017, F-23) untuk simpan, setuju, dan Belanja Bareng lagi.
- Engine grup T-022a, slot & kapasitas CD-06 (T-060), dan outbox WA T-010/T-035 tersedia.

---

## 3. Model data — rencana migrasi expand-only

Nomor migrasi **tidak ditetapkan** (diambil saat T-075 dibuat: `NNNN_lingkaran_t075.sql`). Semua langkah hanya menambah. Tidak ada kolom yang diubah atau dihapus, dan tidak ada backfill. Skema Drizzle: `packages/db/src/skema/lingkaran.ts` (+ ekspor di `index.ts`). Konvensi T-004: `uuid_v7()`, `text + CHECK` (M4), `timestamptz`, FK `RESTRICT` kecuali disebut. **Tidak ada kolom PII baru**: nama tampilan selalu dihitung dari `akun.nama_panggilan` saat dibaca.

### 3.1 `lingkaran`

| Kolom | Tipe | Catatan |
|---|---|---|
| id | uuid | PK |
| pemilik_akun_id | uuid | FK `akun` NN. Berpindah (§6.4) |
| nama | text | NULL = nama bawaan dihitung saat baca: "Lingkaran {samaran pemilik saat ini}". `CHECK (nama IS NULL OR char_length(nama) BETWEEN 1 AND 40)`. Sanitasi di domain (§5.3) |
| zona_id | uuid | FK `zona` NN = zona grup sumber. Grup dari lingkaran wajib di zona ini (§6.3 cabang Z) |
| dibuat_dari_grup_id | uuid | FK `grup` NN, **UK** (satu grup hanya bisa disimpan sekali) |
| kolom audit | | `dibuat_pada`, `diubah_pada` |

Indeks: `(pemilik_akun_id)`.

### 3.2 `anggota_lingkaran`

| Kolom | Tipe | Catatan |
|---|---|---|
| lingkaran_id | uuid | FK `lingkaran` **ON DELETE CASCADE** (lingkaran dihapus berarti keanggotaan ikut hilang, F2-05) |
| akun_id | uuid | FK `akun` NN |
| status | text | `CHECK IN ('SETUJU','DITOLAK')`. **Tidak ada status "diundang/keluar"**: keluar = baris dihapus |
| disetujui_pada | timestamptz | wajib bila `SETUJU` |
| sumber | text | `CHECK IN ('HALAMAN_GRUP','STATUS_PESANAN','PENGATURAN')`, wajib bila `SETUJU` |
| dokumen_legal_id | uuid | FK `dokumen_legal` = versi **Kebijakan Privasi** sah milik akun saat menyetujui; wajib bila `SETUJU` |
| ditolak_pada | timestamptz | wajib bila `DITOLAK` (penanda "jangan tawari lagi", A-5) |

PK `(lingkaran_id, akun_id)`. Indeks `(akun_id, status)`, `(lingkaran_id, status, disetujui_pada, akun_id)` (urutan pewaris pemilik).
CHECK konsistensi: `(status='SETUJU' AND disetujui_pada, sumber, dokumen_legal_id NOT NULL AND ditolak_pada IS NULL) OR (status='DITOLAK' AND ditolak_pada IS NOT NULL AND disetujui_pada IS NULL AND sumber IS NULL AND dokumen_legal_id IS NULL)`.
Pemilik tidak boleh tercatat sebagai anggota. Ini ditegakkan di domain + tes (lintas tabel, tidak bisa CHECK).

### 3.3 `grup_lingkaran` (tautan grup ↔ lingkaran)

Tabel terpisah dipilih agar tidak perlu `ALTER` pada `grup`, yang dijaga trigger 0004/0032.

| Kolom | Tipe | Catatan |
|---|---|---|
| grup_id | uuid | PK, FK `grup` |
| lingkaran_id | uuid | FK `lingkaran` **ON DELETE SET NULL** (metrik "grup dari lingkaran" tetap ada setelah lingkaran dihapus) |
| asal | text | `CHECK IN ('SIMPAN','ULANG')`. `SIMPAN` = grup sumber; `ULANG` = dibuat oleh "Belanja Bareng lagi" |
| dibuat_pada | timestamptz | NN |

Indeks `(lingkaran_id, asal)`. Batas per slot (§6.3) dihitung dengan join `grup.slot_kirim_id` di bawah kunci advisory, karena tidak bisa dijadikan UK lintas tabel.

### 3.4 `undangan_grup`

| Kolom | Tipe | Catatan |
|---|---|---|
| id | uuid | PK (tidak pernah dipakai sebagai pengaman: query selalu `akun_id` = sesi, M10) |
| grup_id | uuid | FK `grup` NN |
| akun_id | uuid | FK `akun` NN = penerima |
| lingkaran_id | uuid | FK `lingkaran` ON DELETE SET NULL |
| status | text | `CHECK IN ('TERKIRIM','DITERIMA','DITOLAK','DIBATALKAN')` |
| diputus_pada | timestamptz | wajib bila status ≠ `TERKIRIM` |
| kolom audit | | |

**UK `(grup_id, akun_id)`** (anti undangan ganda). Indeks `(akun_id, status, dibuat_pada DESC)`.
"Kedaluwarsa" **tidak disimpan**. Undangan `TERKIRIM` dianggap kedaluwarsa saat dibaca bila grup tidak lagi `DIBUKA`/`AKTIF`, tagihan sudah terbit, atau `sekarang ≥ batasGabung` (T-022a). Tidak perlu job.

### 3.5 `akun_notifikasi` (tambah kolom; prasyarat WA)

Kolom ini **sudah dispesifikasikan T-010 §3.5 tetapi belum ada di skema** (lihat §14 RC-1): `promo_wa boolean NOT NULL DEFAULT false`, `promo_wa_sumber text NULL CHECK IN ('PENGATURAN','WA_BALASAN')`, `promo_wa_diubah_pada timestamptz NULL`. Bawaan `false` = aman (expand). Bila task lain menambahkannya lebih dulu, langkah ini dilewati (`ADD COLUMN IF NOT EXISTS` tidak dipakai; T-075 memeriksa urutan migrasi).

### 3.6 Trigger hapus akun (F2-05, K-35)

Fungsi `lingkaran_akun_dihapus()` (plpgsql, `SET search_path = pg_catalog, public, pg_temp`, CWE-426 pola T-056), dipasang sebagai `AFTER UPDATE OF status ON akun FOR EACH ROW WHEN (NEW.status = 'DIHAPUS' AND OLD.status IS DISTINCT FROM 'DIHAPUS')`, **di transaksi yang sama** dengan pengubahan status, termasuk lewat `anonimkan_akun()`:

1. `DELETE FROM anggota_lingkaran WHERE akun_id = NEW.id` (`SETUJU` dan `DITOLAK`).
2. `DELETE FROM undangan_grup WHERE akun_id = NEW.id` (relasi pengundang ↔ penerima ikut hilang).
3. Untuk setiap `lingkaran` dengan `pemilik_akun_id = NEW.id` (urut `id`, `FOR UPDATE`): pindah ke pewaris (§6.4). Tanpa pewaris → `DELETE lingkaran` (cascade anggota; `grup_lingkaran`/`undangan_grup` → `lingkaran_id` NULL).
4. `log_audit` per lingkaran: `LINGKARAN_PEMILIK_PINDAH` / `LINGKARAN_DIHAPUS` (aktor `SISTEM`, `ref_jenis='lingkaran'`, `data` tanpa id akun).

Hak: peran pemilik `anonimkan_akun` (SECURITY DEFINER) dan `app_rw` wajib punya `DELETE`/`UPDATE` pada tabel baru. Tes LB-I-30 membuktikan jalur `anonimkan_akun` tidak gagal izin. Bila trigger gagal, **hapus akun ikut gagal** (atomik; lebih baik daripada akun terhapus tetapi relasinya tertinggal).

### 3.7 Hak DB, view, rollback

- `app_rw`: SELECT/INSERT/UPDATE/DELETE pada 4 tabel baru (bukan append-only).
- `laporan_ro`: hanya view agregat `v_lingkaran_ringkas` (jumlah lingkaran, anggota `SETUJU`, grup `asal='ULANG'` per zona per minggu) **tanpa id akun**. Metrik PRD §2.3 "grup dari lingkaran".
- Tidak ada baris `konfigurasi` yang disisipkan migrasi (kosong = gagal tertutup).
- Rollback: `fitur.lingkaran=false` (cukup). Bila skema harus dicabut, tabel baru bisa di-drop karena tidak ada tabel lama yang mereferensinya. Kolom `promo_wa` dibiarkan.

### 3.8 Urutan kunci (tambahan pada T-022a §3)

Use case lingkaran **selalu mengunci `lingkaran` FOR UPDATE paling awal**, sebelum `slot_kirim`/`grup`. Urutannya: `lingkaran` → advisory `lingkaran-slot:{lingkaran}:{slot}` → urutan T-022a buat grup (`slot_kirim` FOR SHARE → advisory `grup-akun-slot` → `peserta_grup` → `akun` FOR SHARE).
**Risiko waktu yang diketahui:** trigger hapus akun memegang kunci baris `akun` lebih dulu lalu mengunci `lingkaran`, sedangkan "Belanja Bareng lagi" mengunci `lingkaran` lalu `akun` FOR SHARE. Urutan yang berlawanan ini bisa menimbulkan deadlock. Postgres akan membatalkan salah satunya (40P01). Penanganan: rute lingkaran memetakan 40P01 (bersama 55P03/57014) ke 503 `LINGKARAN_SIBUK` + `Retry-After`, dan pemanggil hapus akun mengulang sekali. Diuji LB-I-33.

---

## 4. Konfigurasi & flag (semua tanpa nilai bawaan di kode)

| Kunci | Kosong / tidak sah | Dipakai di |
|---|---|---|
| `fitur.lingkaran` | mati → 404 `FITUR_NONAKTIF` di semua rute §7; pintu masuk UI disembunyikan | semua |
| `lingkaran.kebijakan_privasi_versi_min` (teks versi) | 503 `LINGKARAN_BELUM_SIAP` pada simpan & setuju | §5.1 |
| `lingkaran.maks_anggota` (bil. bulat ≥ 1) | simpan & setuju ditolak 503 `LINGKARAN_BELUM_SIAP` | §5.2 |
| `lingkaran.maks_per_akun` (bil. bulat ≥ 1; Σ dimiliki + `SETUJU`) | simpan & setuju ditolak 503 | §5.1, §5.2 |
| `lingkaran.maks_ulang_per_slot` (bil. bulat ≥ 1) | "Belanja Bareng lagi" ditolak 503 | §6.3 |
| `wa.template.lingkaran_undangan_disetujui` (boolean) | `false`/kosong → WA hanya log (§8) | §8 |

Nilai rusak (bukan bilangan bulat positif) diperlakukan seperti kosong ditambah log peringatan `KONFIGURASI_TIDAK_VALID` (pola T-022a §2). F2-33 menyebut "nilai env". Tempat penyimpanannya (env atau tabel `konfigurasi`) diputuskan di **LB-01**. Batas laju permintaan **tidak menambah angka baru**: semua rute lingkaran memakai ember GR-03 yang sudah diputuskan (§7.3).

---

## 5. Persetujuan, privasi, nama samaran

### 5.1 Simpan sebagai lingkaran (A-1)

Syarat, dicek di dalam transaksi: pemanggil = host hidup grup (`peserta_grup.peran='HOST'`, status tidak nonaktif); `grup.status ∈ {HARGA_TERKUNCI, DIPROSES, SELESAI}`; grup belum disimpan (UK `dibuat_dari_grup_id`) dan belum tertaut ke lingkaran lain (PK `grup_lingkaran`); akun `AKTIF` dan persetujuan F-23 sah; persetujuan Kebijakan Privasi pemanggil berversi ≥ `kebijakan_privasi_versi_min`; Σ lingkaran dimiliki + keanggotaan `SETUJU` < `maks_per_akun`.
Hasil: `lingkaran` + `grup_lingkaran(asal='SIMPAN')` + `log_audit LINGKARAN_DIBUAT`. **Belum ada anggota.**

### 5.2 Tawaran & persetujuan anggota (A-2, F2-01)

- **Siapa yang ditawari (dihitung, tidak disimpan):** akun A ditawari lingkaran L bila: A `AKTIF`; A bukan pemilik L; tidak ada baris `anggota_lingkaran(L, A)`; ada grup G dengan `grup_lingkaran.lingkaran_id = L`, `G.status ∈ {HARGA_TERKUNCI, DIPROSES, SELESAI}`, dan A peserta G dengan status ∉ {`DIKELUARKAN`,`BATAL`,`DIREFUND`,`DANA_DITAHAN`}. Jadi peserta baru yang ikut grup ULANG lewat link host juga ditawari setelah grup itu berhasil.
- **Bawaan tidak tergabung.** Tidak menjawab = tidak ada baris = bukan anggota.
- **"Ya"**: syarat (di bawah `lingkaran` FOR UPDATE) = masih memenuhi tawaran (atau baris `DITOLAK` miliknya, jalur Pengaturan); F-23 sah; versi Kebijakan Privasi ≥ minimum; jumlah `SETUJU` < `maks_anggota`; Σ akun < `maks_per_akun`. Hasil: baris `SETUJU` (`disetujui_pada`, `sumber`, `dokumen_legal_id`). **Idempoten**: "Ya" kedua → 200 tanpa perubahan.
- **"Tidak"**: baris `DITOLAK`. Tawaran tidak muncul lagi untuk L, **sampai akun itu sendiri** memilih "Gabung" dari Pengaturan → Lingkaran → "Pernah kamu tolak" (A-5).
- **Cabut/keluar** (kapan saja, Pengaturan → Lingkaran): baris **dihapus** di transaksi yang sama + `undangan_grup` `TERKIRIM` milik akun itu dari L → `DIBATALKAN`. Pemilik **tidak diberi tahu siapa** yang keluar; hanya jumlah yang berubah (A-4). Akun yang keluar bisa ditawari lagi bila nanti ikut grup L yang berhasil (tidak ada penanda tersisa, F2-05). Mau tidak ditawari lagi = pilih "Tidak" (LB-04).
- **Jejak persetujuan:** bukti ada di baris itu sendiri (waktu, sumber, versi kebijakan) dan hilang bersama baris saat keluar/hapus akun. `log_audit` hanya mencatat `LINGKARAN_SETUJU`/`LINGKARAN_TOLAK`/`LINGKARAN_KELUAR` dengan `ref = lingkaran_id`, `data = { sumber }`, **tanpa id akun**, sehingga relasi antarakun tidak tersimpan di tabel append-only. Apakah ini cukup sebagai bukti persetujuan UU PDP → **LB-03 (+ hukum)**.

### 5.3 Nama samaran & data yang terlihat (F2-02, K-32)

| Pembaca | Melihat | Tidak pernah melihat |
|---|---|---|
| Pemilik | nama lingkaran, `namaSamaran` anggota `SETUJU` (urut acak per permintaan, bukan urut gabung), jumlah anggota, hasil undangan (§6.3) | id akun, HP, alamat, isi keranjang, siapa menolak, siapa keluar, alasan "Belum bisa diundang" |
| Anggota | nama lingkaran, samaran pemilik (`peran: PEMILIK`), samaran anggota lain, jumlah | sama seperti di atas; tidak melihat hasil undangan |
| Calon anggota (tawaran) | nama lingkaran, samaran pemilik, jumlah anggota | daftar anggota |
| Penerima undangan | nama lingkaran, samaran pemilik, slot, jam tutup grup, status grup | anggota lain yang diundang |

- `namaSamaran` = fungsi domain yang sama dengan halaman grup (`packages/domain/src/grup/aturan.ts`). Respons tidak memuat id anggota, sehingga daftar tidak bisa dipakai untuk IDOR.
- **Nama lingkaran** (diisi pengguna, tampil ke orang lain dan dipakai di WA): trim; buang baris baru/tab; 1–40 karakter; **tolak pola URL dan deret angka ≥ 6** (aturan sanitasi nama grup T-010 §1.1, mencegah nomor HP/link disisipkan). Ditolak → 422 `NAMA_TIDAK_VALID`. Di WA dipotong ke batas T-010.
- Log & error tracking: hanya `lingkaranId`, kode hasil, dan hitungan; tanpa nama lingkaran (bisa berisi nama orang).

---

## 6. Workflow tree

Notasi: `→` lanjut, `⟂` cabang gagal. Semua langkah berjalan di satu transaksi kecuali disebut lain. "Sekarang" = satu nilai per permintaan.

### 6.1 WF-1 Simpan sebagai lingkaran

| Langkah | Aksi | Cabang |
|---|---|---|
| 1 | Rute: sesi, CSRF, Origin/Sec-Fetch-Site, JSON, flag, batas laju | ⟂ 401 / 403 `CSRF_TIDAK_VALID` / 415 / 404 `FITUR_NONAKTIF` / 429 |
| 2 | Kunci `grup` FOR UPDATE via kode; pemanggil host hidup | ⟂ bukan peserta / kode tidak ada → **404** (sama, anti enumerasi); peserta bukan host → 403 `BUKAN_HOST` |
| 3 | Status grup ∈ {HARGA_TERKUNCI, DIPROSES, SELESAI} | ⟂ 409 `GRUP_BELUM_BERHASIL` |
| 4 | Sudah tertaut / sudah disimpan | ⟂ 200 idempoten bila milik pemanggil (kembalikan lingkaran yang sama); tertaut lingkaran lain → 409 `GRUP_SUDAH_TERTAUT` |
| 5 | Akun AKTIF, F-23, versi kebijakan, `maks_per_akun` | ⟂ 403 `AKUN_DIBEKUKAN` / 403 `BELUM_SETUJU_SK` / 409 `PERLU_SETUJU_KEBIJAKAN_BARU` / 409 `BATAS_LINGKARAN_AKUN` / 503 `LINGKARAN_BELUM_SIAP` |
| 6 | Sanitasi nama (opsional) | ⟂ 422 `NAMA_TIDAK_VALID` |
| 7 | Insert `lingkaran`, `grup_lingkaran(SIMPAN)`, `log_audit` → 201 | ⟂ pelanggaran UK karena balapan dua tab → ulang baca → 200 idempoten |

Terlihat: pemilik melihat "Lingkaran tersimpan · 0 anggota · menunggu persetujuan". Peserta lain melihat tawaran (WF-2) pada kunjungan berikutnya. DB: 1 lingkaran, 0 anggota. Log: `lingkaran simpan hasil=DIBUAT lingkaranId=…`.

### 6.2 WF-2 Jawab tawaran / keluar

| Langkah | Aksi | Cabang |
|---|---|---|
| 1 | Rute (seperti WF-1.1) | sama |
| 2 | `lingkaran` FOR UPDATE by id | ⟂ tidak ada / pemanggil tidak berhak melihat (bukan pemilik, anggota, atau calon) → **404** |
| 3a "Ya" | Cek tawaran berlaku atau baris `DITOLAK` sendiri; AKTIF; F-23; versi kebijakan; `maks_anggota`; `maks_per_akun` | ⟂ 403 `AKUN_DIBEKUKAN` / 403 `BELUM_SETUJU_SK` (→ H-08) / 409 `PERLU_SETUJU_KEBIJAKAN_BARU` / 409 `LINGKARAN_PENUH` / 409 `BATAS_LINGKARAN_AKUN` / 409 `PEMILIK_TIDAK_BISA_GABUNG` / 503 |
| 3b "Tidak" | Upsert `DITOLAK` (dari tidak ada; dari `SETUJU` = keluar + tandai jangan tawari) | idempoten |
| 3c Keluar | Anggota: `DELETE` baris + undangan TERKIRIM L → DIBATALKAN. Pemilik: §6.4 | ⟂ bukan anggota → 404 |
| 4 | `log_audit` tanpa id akun → 200 `{ statusSaya, jumlahAnggota }` | |

Balapan: dua "Ya" paralel di kursi terakhir → kunci `lingkaran` menserialkan; yang kedua 409 `LINGKARAN_PENUH`. "Ya" paralel dengan pemilik keluar → kunci yang sama; yang kedua melihat keadaan baru (pemilik bisa berpindah ke penyetuju baru, sesuai urutan `disetujui_pada`).

### 6.3 WF-3 "Belanja Bareng lagi" (A-3)

**Input**: `{ tujuan, slotKirimId? }`. `tujuan` milik pemilik, sama dengan `POST /api/grup` (zona selalu diturunkan server). Tanpa `slotKirimId` = slot terdekat yang bisa dipakai.

| # | Aksi | Cabang |
|---|---|---|
| 1 | Rute; ember `GRUP_BATAS_BUAT_AKUN_PER_JAM` (GR-03) **dipakai bersama** `POST /api/grup` | ⟂ 429 + `Retry-After` |
| 2 | `lingkaran` FOR UPDATE; pemanggil = pemilik | ⟂ tidak berhak → 404; anggota bukan pemilik → 403 `BUKAN_PEMILIK` |
| 3 | Pemilik AKTIF + F-23 (dicek ulang di langkah 7 oleh `buatGrup`) | ⟂ 403 `AKUN_DIBEKUKAN` (pemilik beku, **H-B05**), 403 `BELUM_SETUJU_SK` |
| 4 | ≥ 1 anggota `SETUJU` | ⟂ 409 `LINGKARAN_KOSONG` |
| 5 | `selesaikanTujuan` → zona tujuan = `lingkaran.zona_id` | ⟂ 403 `LUAR_ZONA`; zona lain → 409 `LINGKARAN_BEDA_ZONA` (**H-B03 pemilik**, LB-06) |
| 6 | Pilih slot. Kandidat = slot zona, `DIBUKA`, sebelum `batasGabung`, **tidak penuh** (kapasitas terisi ∧ muatan CD-06 ≥ kapasitas = penuh, perhitungan sama dengan T-060), dan pemilik belum punya grup hidup di slot itu (U-03). Urut `cut_off_pada`, lalu `id`. Dengan `slotKirimId`: slot itu harus memenuhi semua syarat | ⟂ tanpa kandidat → 409 `TIDAK_ADA_SLOT` (**H-B06**); slot dipilih: 404 `SLOT_TIDAK_DITEMUKAN` / 409 `SLOT_DITUTUP` / `SLOT_TERLALU_DEKAT_CUTOFF` / `SLOT_PENUH` / `SUDAH_PUNYA_GRUP_DI_SLOT` |
| 7 | Advisory `lingkaran-slot:{L}:{slot}`. **Idempoten**: grup `ULANG` L di slot itu milik pemanggil yang masih mengumpulkan → 200 dengan grup itu + ringkasan undangan (tidak membuat grup kedua; **H-B08 ketuk ganda**) | — |
| 8 | Hitung grup `ULANG` L di slot (semua status, termasuk BATAL) < `maks_ulang_per_slot` | ⟂ 409 `BATAS_ULANG_SLOT` (**H-B07**), 503 bila kunci kosong |
| 9 | Panggil inti `buatGrup` T-022a **di transaksi yang sama** (urutan kunci §3.8) | ⟂ semua galat T-022a diteruskan apa adanya; rollback penuh, tidak ada undangan |
| 10 | Insert `grup_lingkaran(ULANG)` | — |
| 11 | Tentukan penerima (§6.3.1); insert `undangan_grup` per penerima `ON CONFLICT (grup_id, akun_id) DO NOTHING` | — |
| 12 | WA: per penerima, gerbang §8 → outbox atau log saja | — |
| 13 | `log_audit LINGKARAN_BELANJA_LAGI` (`ref = grup`, `data = { lingkaranId, diundang, bedaZona, belumBisa }`, hitungan saja) → 201 | — |

**6.3.1 Penggolongan anggota `SETUJU` (dihitung di dalam transaksi):**

| Golongan | Syarat | Diundang? | Terlihat oleh pemilik |
|---|---|---|---|
| `DIUNDANG` | akun AKTIF ∧ zona acuan = zona grup ∧ tidak punya grup hidup di slot itu ∧ belum peserta grup itu | ya | samaran |
| `BEDA_ZONA` (F2-04) | zona acuan ada dan ≠ zona grup | tidak | samaran + chip "Beda zona" |
| `BELUM_BISA` | akun DIBEKUKAN, atau sudah punya grup hidup di slot itu (U-03), atau zona acuan tidak diketahui | tidak | **hanya jumlah** ("{n} belum bisa diundang saat ini"), tanpa samaran atau alasan |

**Zona acuan anggota** = zona dari keikutsertaan terakhir akun itu: `grup.zona_id` dari `peserta_grup` terbaru (`bergabung_pada`) atau `pesanan_individu.zona_id` terbaru, mana yang lebih baru. Server **tidak menyimpan** zona pilihan pengguna (pilihan itu hanya di `localStorage` web), sehingga ini satu-satunya sumber yang tersedia tanpa kolom PII baru. Penggolongan ini hanya petunjuk. **Gerbang keras tetap `cekZona` saat anggota bergabung.** Zona acuan yang keliru paling buruk membuat undangan ditolak `ZONA_BERBEDA` saat diterima (LB-05).

**Respons 201/200:** `{ grup: KonteksBelanja (T-022a), pathLink, undangan: { diundang: [samaran], bedaZona: [samaran], belumBisa: n } }`. UI langsung membuka lembar bagikan R9 dengan link grup baru (T-024 §2).

### 6.4 WF-4 Pemilik keluar / pemilik dihapus (A-4, K-33, GR-04)

Pewaris = anggota `SETUJU` dengan akun **AKTIF**, urut `disetujui_pada` naik, lalu `akun_id` (pola K-33: "paling awal bergabung"; GR-04: hanya akun AKTIF).
- Pewaris ada → `pemilik_akun_id = pewaris`; baris anggota pewaris dihapus (pemilik tidak tercatat sebagai anggota); `nama` tetap (NULL tetap dihitung dari samaran pemilik baru); grup & undangan yang sudah ada **tidak berubah** (grup punya host sendiri, K-33); `log_audit LINGKARAN_PEMILIK_PINDAH`; pewaris melihat banner in-app "Kamu sekarang pemilik Lingkaran {nama}" (tanpa WA).
- Tidak ada pewaris AKTIF (kosong, atau semua anggota beku) → `DELETE lingkaran` (cascade anggota). Grup ULANG yang masih berjalan tetap berjalan; undangan `TERKIRIM` tetap bisa diterima selama grup mengumpulkan (aturan grup tetap berlaku).
- Pemilik **dibekukan** (bukan dihapus): kepemilikan **tidak** pindah (pembekuan bisa dicabut). Lingkaran tetap ada, tetapi "Belanja Bareng lagi" ditolak (WF-3.3). Anggota tetap bisa keluar. Batas waktu pemindahan otomatis → LB-07.

### 6.5 WF-5 Menerima / menolak undangan

- **Terima** = `POST /api/grup/:kode/gabung { tujuan }` (T-022a, **tidak diubah aturannya**). Tambahan di transaksi gabung yang sama: bila ada `undangan_grup(grup, akun sesi)` `TERKIRIM` → `DITERIMA`. Semua gerbang lama tetap berlaku: S&K, zona, U-03, `SLOT_TERLALU_DEKAT_CUTOFF`, `GRUP_TUTUP`, `AKUN_DIBEKUKAN`. Gabung gagal → undangan tetap `TERKIRIM`.
- **Tolak** = `POST /api/undangan/:id/tolak` → `DITOLAK` (idempoten). Hanya menolak undangan ini, bukan keluar dari lingkaran. Host tidak diberi tahu.
- Tolak setelah sudah bergabung → 409 `UNDANGAN_SUDAH_DITERIMA`. Tolak undangan kedaluwarsa → 200 tanpa perubahan (tidak membocorkan status grup).

### 6.6 Pohon cabang wajib

| ID | Kasus | Saat simpan / setuju | Saat "Belanja Bareng lagi" | Saat terima undangan | Terlihat |
|---|---|---|---|---|---|
| **H-B01** | Anggota keluar | baris dihapus; undangan TERKIRIM dari L → DIBATALKAN (transaksi sama) | tidak dihitung; tidak diundang | undangan DIBATALKAN tidak tampil di kotak Undangan; link grup tetap bisa dipakai seperti link biasa | pemilik: jumlah berkurang, tanpa nama |
| **H-B02** | Anggota dihapus (K-35) | trigger §3.6: anggota & undangan dihapus di transaksi hapus akun | tidak ada baris | — | pemilik: jumlah berkurang |
| **H-B03** | Akun dibekukan | "Ya"/simpan → 403 `AKUN_DIBEKUKAN`; baris lama tetap | anggota beku → `BELUM_BISA` (jumlah saja); pemilik beku → 403 | gabung → 403 `AKUN_DIBEKUKAN` (T-022a) | anggota beku: GET lingkaran/undangan tetap boleh dibaca (pola C16-01), mutasi 403 |
| **H-B04** | Beda zona | — | anggota: `BEDA_ZONA`, tidak diundang (F2-04); pemilik zona lain → 409 `LINGKARAN_BEDA_ZONA` | zona acuan keliru → gabung 403 `ZONA_BERBEDA` → UI "Grup ini untuk zona lain" | chip "Beda zona" hanya di hasil undangan milik pemilik |
| **H-B05** | Host/pemilik dihapus | trigger: pindah ke pewaris AKTIF / lingkaran dihapus (§6.4) | pewaris bisa menekan "Belanja Bareng lagi" | undangan grup lama tetap sah selama grup mengumpulkan (host grup berpindah lewat jalur K-33/hapus akun yang ada) | pewaris: banner pemilik baru |
| **H-B06** | Slot penuh / tidak ada slot | — | otomatis melewati slot penuh, tertutup, terlalu dekat cut-off, dan slot tempat pemilik sudah punya grup; habis → 409 `TIDAK_ADA_SLOT`; slot dipilih penuh → 409 `SLOT_PENUH` | slot penuh **setelah** grup dibuat tidak menghalangi gabung; tagihan nanti 409 `SLOT_PENUH` (CD-06) → host boleh pindah slot (O-09) | "Jadwal kirim terdekat sudah penuh. Pilih jadwal lain." |
| **H-B07** | Batas laju / batas teknis | 429 (ember GR-03) / 409 `LINGKARAN_PENUH` / `BATAS_LINGKARAN_AKUN` / 503 kunci kosong | 429 (ember buat grup GR-03 bersama) / 409 `BATAS_ULANG_SLOT` / 503 | ember GR-03 gabung yang ada | hitung mundur dari `Retry-After` |
| **H-B08** | Undangan ganda | "Ya" ganda idempoten; simpan ganda idempoten | ketuk ganda/dua tab → grup yang sama (langkah 7); UK `(grup_id, akun_id)` mencegah dua undangan untuk satu akun; satu akun dari dua lingkaran berbeda bisa menerima dua undangan dari dua grup di slot sama → hanya satu yang bisa diterima (U-03: `SUDAH_PUNYA_GRUP_DI_SLOT`) | sudah peserta → tombol "Buka grup"; gabung kedua 409 `SUDAH_ANGGOTA` | kartu undangan lain di slot sama: "Kamu sudah ikut grup lain di jadwal ini" |
| H-B09 | Persetujuan dicabut setelah undangan dibuat, WA masih antre | undangan → DIBATALKAN | — | — | worker memeriksa ulang status undangan sebelum kirim (§8) → tidak dikirim |
| H-B10 | Kebijakan Privasi versi baru (F-23) | "Ya" → 403 `BELUM_SETUJU_SK` → H-08 lalu kembali | pemilik → 403 → H-08 | gabung → H-08 (T-017) | keanggotaan lama tetap; LB-08 |
| H-B11 | Grup sumber/ULANG batal sebelum berhasil | tawaran tidak muncul (status bukan berhasil) | grup BATAL tetap dihitung di `BATAS_ULANG_SLOT` (anti putaran buat-batal) | undangan → kedaluwarsa saat baca | "Undangan ini sudah tidak berlaku" |
| H-B12 | Flag dimatikan saat ada data | rute 404 `FITUR_NONAKTIF`; data tetap; trigger hapus akun **tetap aktif** | — | undangan tidak tampil; link grup tetap berfungsi sebagai link biasa | pintu masuk hilang |
| H-B13 | Kunci DB / deadlock | 503 `LINGKARAN_SIBUK` + `Retry-After` (55P03, 57014, 40P01) | sama; rollback penuh | sama dengan T-022a | "Sedang ramai, coba lagi" |

---

## 7. API

Semua rute di bawah hook `AutentikasiPembeli` (T-016). Mutasi wajib cookie sesi + token CSRF + `Content-Type: application/json` + cek Origin/`Sec-Fetch-Site` (`pembeli/asal-mutasi.ts`). Semua respons `Cache-Control: no-store`. Body ketat: field tak dikenal (mis. `akunId`, `pemilikAkunId`, `status`) → 400 `INPUT_TIDAK_VALID`. **`akunId` hanya dari sesi.** Log akses menyamarkan segmen `:kode`, `:id` (`/api/lingkaran/[id]`).

### 7.1 Rute

| Metode & path | Body | Sukses | Galat utama |
|---|---|---|---|
| `GET /api/lingkaran` | — | 200 `{ dimiliki[], anggota[], ditolak[] }`, tiap item `{ id, nama, samaranPemilik, jumlahAnggota, peranSaya }` | 404 `FITUR_NONAKTIF` |
| `GET /api/lingkaran/tawaran` | — | 200 `{ tawaran[] { lingkaranId, nama, samaranPemilik, jumlahAnggota } }` (dihitung §5.2) | — |
| `GET /api/lingkaran/:id` | — | 200 `{ id, nama, peranSaya, pemilik { samaran }, anggota[] { samaran }, jumlahAnggota, bisaBelanjaLagi, alasanTidakBisa? }` | 404 (tidak ada = tidak berhak) |
| `POST /api/grup/:kode/lingkaran` | `{ nama? }` | 201 / 200 idempoten `{ lingkaran }` | 404, 403 `BUKAN_HOST`/`AKUN_DIBEKUKAN`/`BELUM_SETUJU_SK`, 409 `GRUP_BELUM_BERHASIL`/`GRUP_SUDAH_TERTAUT`/`BATAS_LINGKARAN_AKUN`/`PERLU_SETUJU_KEBIJAKAN_BARU`, 422 `NAMA_TIDAK_VALID`, 503 `LINGKARAN_BELUM_SIAP` |
| `PATCH /api/lingkaran/:id` | `{ nama: string \| null }` (null = bawaan) | 200 | 404, 403 `BUKAN_PEMILIK`/`AKUN_DIBEKUKAN`, 422 |
| `POST /api/lingkaran/:id/persetujuan` | `{ setuju: boolean, sumber: "HALAMAN_GRUP" \| "STATUS_PESANAN" \| "PENGATURAN" }` | 200 `{ statusSaya, jumlahAnggota }` | 404, 403 `AKUN_DIBEKUKAN`/`BELUM_SETUJU_SK`, 409 `LINGKARAN_PENUH`/`BATAS_LINGKARAN_AKUN`/`PEMILIK_TIDAK_BISA_GABUNG`/`PERLU_SETUJU_KEBIJAKAN_BARU`, 503 |
| `POST /api/lingkaran/:id/keluar` | `{}` | 200 `{ keluar: true, pemilikDipindah: boolean, lingkaranDihapus: boolean }` | 404. Akun beku **tetap boleh** keluar (hak penarikan persetujuan UU PDP), jadi tidak ada 403 `AKUN_DIBEKUKAN` di rute ini |
| `POST /api/lingkaran/:id/belanja-lagi` | `{ tujuan, slotKirimId? }` | 201 / 200 idempoten (§6.3) | §6.3 + semua galat `POST /api/grup` |
| `GET /api/undangan` | — | 200 `{ undangan[] { id, lingkaran { nama, samaranPemilik }, grup { kode, pathLink, slot, jamTutup }, keadaan: "BARU" \| "DITERIMA" \| "KEDALUWARSA" \| "BENTROK_SLOT" } }` (`TERKIRIM`+`DITERIMA` saja, urut terbaru) | — |
| `POST /api/undangan/:id/tolak` | `{}` | 200 | 404, 409 `UNDANGAN_SUDAH_DITERIMA` |
| `POST /api/grup/:kode/gabung` | (tetap) | (tetap) + undangan → `DITERIMA` | (tetap) |

`sumber` dipilih klien hanya sebagai label tampilan. Server memvalidasi syarat tawaran tanpa memercayai `sumber`.

### 7.2 Aturan auth, CSRF, IDOR

1. **IDOR (M10, CWE-639):** setiap query `lingkaran` memakai predikat akses `pemilik_akun_id = sesi OR EXISTS anggota(SETUJU/DITOLAK, sesi) OR tawaran-berlaku(sesi)`. Gagal → **404 yang identik** dengan id tidak ada (body, header, dan waktu sebanding; tidak ada 403 yang membedakan "ada tetapi bukan milikmu"). Pengecualian: anggota yang sah tetapi bukan pemilik dan meminta aksi pemilik → 403 `BUKAN_PEMILIK`. Ini aman karena ia memang sudah melihat lingkaran itu.
2. `undangan_grup`: selalu `WHERE id = :id AND akun_id = sesi`. Selain itu → 404.
3. Tes lintas akun wajib per rute (T-044 / LB-I-40..45).
4. **Enumerasi:** rute ber-`:id` memakai jatah enumerasi T-022a (404 dihitung, dikembalikan bila bukan 404) dengan ember yang sama dengan `:kode`, sehingga penyerang tidak mendapat jatah tambahan.
5. **CSRF:** mutasi tanpa token valid → 403 `CSRF_TIDAK_VALID`; klien web mengambil ulang token **sekali** (pola T-024 `api.ts`).
6. Akun DIBEKUKAN boleh GET dan `keluar`. Mutasi lain → 403 `AKUN_DIBEKUKAN`. Akun DIHAPUS: sesi sudah dicabut (trigger 0029) → 401.
7. Admin tidak punya rute ke lingkaran di T-075 (LB-12).

### 7.3 Batas laju (tanpa angka baru)

| Ember (GR-03, sudah diputuskan) | Rute lingkaran yang ikut |
|---|---|
| `GRUP_BATAS_PERMINTAAN_AKUN_PER_MENIT`, `GRUP_BATAS_PERMINTAAN_IP_PER_MENIT` | semua rute §7.1 |
| `GRUP_BATAS_ENUMERASI_AKUN/IP_PER_MENIT` | rute ber-`:id` / `:kode` |
| `GRUP_BATAS_BUAT_AKUN_PER_JAM` | `belanja-lagi` (ember sama dengan `POST /api/grup`) |

Catatan: limiter GR-03 ada di **memori per proses** (`apps/api/src/grup/batas.ts`). Batas yang harus tepat (`maks_ulang_per_slot`, `maks_anggota`, `maks_per_akun`) karena itu **dihitung di DB di bawah kunci**, tidak di memori.

---

## 8. WhatsApp (F2-03, N-01, N-04, N-13)

**Template usulan** (diajukan ke Meta oleh manusia, kategori **MARKETING**, bahasa `id`):

| Kode | Nama | Variabel | Teks usulan | Tombol |
|---|---|---|---|---|
| WA-42 | `lingkaran_undangan_v1` | 1 nama lingkaran (disanitasi §5.3, kosong → "Belanja Bareng"), 2 jam tutup WIB | "Lingkaran Belanja {{1}} membuka Belanja Bareng baru di NEKAT. Grup tutup pukul {{2}} WIB. Lihat undangannya di aplikasi." | URL `https://{DOMAIN}/g/{{1}}` (wajib login, LG-02) + balas cepat "Berhenti promo" |

Tanpa nominal harga, tanpa samaran atau nama orang, dan tanpa daftar barang (T-010 §1.1). Tombol URL menunggu domain (#6).

**Gerbang, dievaluasi berurutan** (langkah 12 WF-3 lalu worker):

| # | Gerbang | Bila gagal |
|---|---|---|
| G1 | `wa.template.lingkaran_undangan_disetujui = true` (dinyalakan manusia setelah status Meta `APPROVED`) | **Hanya log**: tidak ada baris outbox; log terstruktur `lingkaran_wa_dilewati alasan=TEMPLATE_BELUM_DISETUJUI grupId jumlah` (tanpa id akun) + metrik `lingkaran_wa_dilewati_total`. Ini jalur bawaan sekarang |
| G2 | Penerima golongan `DIUNDANG` | tidak ada outbox |
| G3 | Outbox `jenis='WA'`, `kategori=MARKETING`, `kritis=false`, kunci `wa:lingkaran_undangan:undangan:{undangan_id}:{akun_id}`, basi = `batasGabung` grup, payload hanya id | — |
| G4 | Worker: akun AKTIF → opt-in WA (N-13) → **`promo_wa = true`** (SK-05) → jendela marketing & maks per 7 hari (N-04) → `wa_tidak_tersedia` → basi → **undangan masih `TERKIRIM`** (cek baru, H-B09) | `KEDALUWARSA` + alasan yang ada (`TANPA_OPTIN`, `OPT_OUT`, `BASI`, …). Undangan tidak lagi TERKIRIM → `BASI` |

Prasyarat kode (T-075, lihat §14): kolom `promo_wa` (§3.5); cabang `MARKETING` di `evaluasiKirimWa` (cek `promo_wa`, jendela 09.00–19.00, maks per 7 hari; kini tidak ada); entri `KATALOG_TEMPLATE_WA` WA-42; toggle "Info promo" di Pengaturan (SK-05). `WA_MODE=log` di dev/CI tetap berarti `pesan_wa.status = LOG` (lain dengan G1). Kedua jalur dites.

Fallback selalu tersedia: kotak Undangan in-app dan lembar bagikan host (link `/g/{kode}`, dikirim host lewat WhatsApp miliknya sendiri).

---

## 9. UI (untuk T-076; rinci visual oleh UX Architect / UI Designer)

| Layar / komponen | Keadaan | Tampilan |
|---|---|---|
| **H-05 grup** — kartu "Simpan sebagai Lingkaran" | host ∧ status berhasil ∧ belum tertaut | tombol + isian nama opsional (placeholder nama bawaan) |
| | sudah tersimpan | "Tersimpan di Lingkaran {nama} · {n} anggota" + "Buka lingkaran" |
| | status lain / bukan host / flag mati | tidak dirender |
| **Ajakan gabung** (H-05 & H-11 status pesanan) | ada tawaran | "Gabung Lingkaran {nama}?" + teks "Kamu bisa diundang lagi oleh {samaran pemilik}. Anggota lain hanya melihat nama samaranmu. Bisa keluar kapan saja." + **Ya / Tidak** (sama menonjol, tidak ada pilihan bawaan) |
| | 403 `BELUM_SETUJU_SK` / 409 kebijakan baru | ke H-08 lalu kembali |
| | 409 penuh / batas | pesan netral, ajakan disembunyikan |
| **Pengaturan → Lingkaran** `/lingkaran` | memuat / kosong / galat / offline | skeleton / "Belum ada lingkaran" / pesan + Coba lagi / "Gagal terhubung…" |
| | ada data | bagian "Lingkaranku" (dimiliki), "Aku anggota", "Pernah kamu tolak" (tombol "Gabung") |
| **Detail** `/lingkaran/:id` | pemilik | nama (ubah), daftar samaran (huruf awal di avatar, R5), jumlah, **"Belanja Bareng lagi"**, "Keluar" (konfirmasi menyebut perpindahan pemilik) |
| | anggota | nama, daftar samaran, "Keluar dari lingkaran" |
| | pemilik beku | tombol nonaktif + "Akunmu sedang dibekukan, hubungi CS" |
| | 404 | "Lingkaran tidak ditemukan" (sama untuk semua sebab) |
| **Lembar "Belanja Bareng lagi"** | pilih tujuan | pemilih cara kirim (pola `PilihDropPoint`/alamat) + slot terdekat (pratinjau dari `GET /api/grup/slot-kirim`) |
| | mengirim | tombol `aria-disabled` + "Membuat grup…" (cegah ketuk ganda di klien; server tetap idempoten) |
| | sukses | ringkasan "{a} diundang · {b} beda zona · {c} belum bisa diundang" lalu **lembar bagikan R9** (T-024 §2) |
| | 409 `TIDAK_ADA_SLOT` / `SLOT_PENUH` / `BATAS_ULANG_SLOT` / `LINGKARAN_BEDA_ZONA` / `LINGKARAN_KOSONG` | pesan khusus + aksi (pilih jadwal lain / tutup) |
| | 429 / 503 | hitung mundur `Retry-After` / "Sedang ramai" |
| **Kotak Undangan** `/undangan` (badge di navigasi) | BARU | kartu: nama lingkaran, samaran pemilik, slot, jam tutup, **"Lihat grup"** (→ H-05 `/g/{kode}`, alur ikut T-024) + "Tolak" |
| | DITERIMA | "Kamu sudah ikut" + "Buka grup" |
| | KEDALUWARSA | abu-abu, "Undangan ini sudah tidak berlaku" |
| | BENTROK_SLOT | "Kamu sudah ikut grup lain di jadwal ini" |
| | kosong | "Belum ada undangan" |

Aksesibilitas (pola T-024): lembar = `<dialog>` modal dengan fokus pertama ke tombol utama, Esc menutup, fokus kembali ke pemicu. Hasil aksi diumumkan lewat `role="status"`. Teks tidak memuat angka bisnis.

---

## 10. Handoff contracts

**API → repo `belanjaLagi`**
- Payload: `{ akunId (sesi), lingkaranId, tujuan, slotKirimId | null, sekarang, konfigGrup, konfigLingkaran }`
- Sukses: `{ jenis: "BARU" | "SUDAH_ADA", konteks: KonteksBelanja, undangan: { diundang: string[], bedaZona: string[], belumBisa: number } }`
- Gagal: `GalatLingkaran | GalatGrup { kode }`. Retryable hanya 55P03/57014/40P01.
- Timeout: `statement_timeout`/`lock_timeout` DB yang sama dengan T-022a → 503.

**Repo → outbox (transaksi sama)**
- Payload: `{ template: "lingkaran_undangan", ref: { jenis: "undangan", id }, parameter: { lingkaranId, grupId } }`, tanpa HP atau teks.
- Hasil: insert `ON CONFLICT DO NOTHING`.

**Worker `wa-kirim` → Meta**: kontrak T-010 §3.3 tanpa perubahan, ditambah gerbang G4.

**Trigger hapus akun → tabel lingkaran**: in-DB. Gagal = rollback hapus akun dengan galat yang tercatat (`log` nama galat saja).

---

## 11. Cleanup inventory

| Sumber daya | Dibuat di | Dibersihkan oleh | Cara |
|---|---|---|---|
| `lingkaran` | WF-1 | pemilik keluar tanpa pewaris / hapus akun | DELETE (cascade anggota; SET NULL di tautan & undangan) |
| `anggota_lingkaran` SETUJU | WF-2 Ya | keluar / hapus akun / lingkaran dihapus | DELETE |
| `anggota_lingkaran` DITOLAK | WF-2 Tidak | hapus akun / lingkaran dihapus / pengguna memilih Gabung | DELETE / UPDATE ke SETUJU |
| `grup` + peserta host (ULANG) | WF-3.9 | gagal di langkah 10–13 → rollback transaksi; setelah commit mengikuti siklus grup biasa | transaksi |
| `grup_lingkaran` | WF-1/3 | tidak dihapus (metrik); `lingkaran_id` NULL bila lingkaran hilang | SET NULL |
| `undangan_grup` | WF-3.11 | keluar (DIBATALKAN), hapus akun (DELETE), kedaluwarsa (dihitung saat baca) | — |
| outbox WA-42 | WF-3.12 | worker (`KEDALUWARSA`/`TERKIRIM`) | T-010 |

Retensi `grup_lingkaran` dan `undangan_grup` yang sudah final (DITERIMA/DITOLAK/DIBATALKAN) untuk akun yang masih aktif → LB-09.

---

## 12. Butuh keputusan

Butir baru dari spec ini. Status awal semuanya **TERBUKA**. Rekomendasi agen dipakai sebagai perilaku bawaan kode yang gagal tertutup sampai diputuskan. Agen tidak mengubah `project-specs/`. Butir-butir ini dipindahkan manusia ke `keputusan-terbuka.md`.

| # | Pertanyaan | Pemilik | Rekomendasi / bawaan kode | Jenis |
|---|---|---|---|---|
| LB-01 | Tempat batas teknis lingkaran: env (F2-33) atau tabel `konfigurasi` (owner via panel)? | Joseph | Tabel `konfigurasi` (bisa diubah tanpa deploy, tercatat `log_admin`). Kosong = gagal tertutup, tanpa nilai bawaan di kode | non-angka |
| LB-02 | **Angka** `lingkaran.maks_anggota`, `lingkaran.maks_per_akun`, `lingkaran.maks_ulang_per_slot` | Joseph (+ Randy) | — (kosong → fitur terkait tidak tersedia) | **angka — TERBUKA** |
| LB-03 | Bukti persetujuan disimpan hanya di baris anggota (hilang saat keluar/hapus), `log_audit` tanpa id akun. Cukup untuk UU PDP? | Randy (+ hukum) | Ya, sesuai F2-05 "tanpa jejak". Bila hukum meminta bukti tersimpan: tabel bukti terpisah dengan masa simpan dari hukum | non-angka |
| LB-04 | Keluar = baris dihapus, sehingga akun bisa ditawari lagi bila ikut grup lingkaran itu yang berhasil. Atau keluar = otomatis "jangan tawari lagi"? | Randy | Hapus total (F2-05). Yang tidak mau ditawari memilih "Tidak" | non-angka |
| LB-05 | Zona acuan anggota = zona keikutsertaan terakhir (grup/pesanan individu). Diterima? | Randy | Ya. Petunjuk saja; gerbang keras tetap `cekZona` saat gabung | non-angka |
| LB-06 | Pemilik yang pindah zona: "Belanja Bareng lagi" ditolak `LINGKARAN_BEDA_ZONA`, atau lingkaran ikut pindah zona? | Randy | Ditolak (gagal tertutup). Pindah zona lingkaran = fitur lanjutan | non-angka |
| LB-07 | Pemilik dibekukan lama: perlukah kepemilikan pindah otomatis setelah N hari? | Randy | Tidak pindah (pembekuan bisa dicabut). Bila diinginkan, N = **angka pemilik** | non-angka (+ angka bila ya) |
| LB-08 | Kebijakan Privasi versi baru (F-23): keanggotaan lingkaran tetap atau perlu persetujuan ulang khusus lingkaran? | Randy (+ hukum) | Tetap. Setiap aksi tetap lewat gerbang F-23; teks versi baru wajib menyebut Lingkaran (`lingkaran.kebijakan_privasi_versi_min`) | non-angka |
| LB-09 | Retensi `undangan_grup` final dan `grup_lingkaran` | Randy (+ hukum) | Ikut retensi transaksi grup (T-004 §6.3). Undangan final tanpa transaksi dianonimkan bersama akun | non-angka |
| LB-10 | Siapa boleh menyimpan grup sebagai lingkaran: host saja (A-1) atau juga anggota (teks "Solusi" PRD)? | Randy | Host saja (satu pemilik, lebih sederhana untuk privasi) | non-angka |
| LB-11 | Pemilik mengundang lingkaran ke grup yang **sudah ada** (slot tempat ia sudah punya grup) | Randy | Tidak di T-075: slot itu dilewati otomatis. Kandidat task lanjutan | non-angka |
| LB-12 | Admin/CS melihat lingkaran (dukungan pelanggan, sybil R-02) | Randy + Joseph | Tidak ada akses isi di T-075. Hanya view agregat. Sinyal sybil tetap GR-01/B-13 | non-angka |
| LB-13 | Chip "Beda zona" per samaran ke pemilik (F2-04) memberi petunjuk perpindahan tetangga. Ganti dengan jumlah saja? | Randy (+ hukum) | Ikuti F2-04 (per samaran). Tinjau setelah UX Researcher | non-angka |
| LB-14 | Teks template WA-42 + kategori MARKETING + kebutuhan opt-in promo (`promo_wa`, SK-05) yang belum ada di kode | Randy (+ Growth) | Ajukan WA-42 setelah domain (#6) dan verifikasi bisnis. Bangun `promo_wa` + toggle "Info promo" di T-075 | non-angka |
| LB-15 | Pewaris kepemilikan: "paling awal bergabung" diartikan `disetujui_pada` terawal di antara anggota AKTIF; tanpa anggota AKTIF → lingkaran dihapus (analog GR-04) | Randy | Seperti tertulis | non-angka |

**Tindakan luar:** teks Kebijakan Privasi versi Fase 2 yang menyebut Lingkaran (konsultan hukum), persetujuan template WA-42 di Meta, domain (#6).

---

## 13. Angka yang harus diisi pemilik (ringkas)

| Kunci | Pemilik | Status |
|---|---|---|
| `lingkaran.maks_anggota` | Joseph (+ Randy) | kosong → gagal tertutup |
| `lingkaran.maks_per_akun` | Joseph (+ Randy) | kosong → gagal tertutup |
| `lingkaran.maks_ulang_per_slot` | Joseph (+ Randy) | kosong → gagal tertutup |
| `lingkaran.kebijakan_privasi_versi_min` (versi, bukan angka bisnis) | Randy + hukum | kosong → gagal tertutup |
| N hari LB-07 (hanya bila diputuskan "ya") | Randy | — |

Batas laju memakai nilai GR-03 yang sudah diputuskan. Batas WA marketing memakai N-04.

---

## 14. Temuan terhadap kode (untuk Reality Checker / T-075)

| # | Temuan | Severity | Dampak | Penyelesaian |
|---|---|---|---|---|
| RC-1 | `akun_notifikasi` tidak punya `promo_wa` walaupun T-010 §3.5 menyebutnya. Opt-in promo (SK-05) belum dibangun | High | WA marketing tidak bisa diberi gerbang dengan benar | §3.5 + toggle Pengaturan di T-075 |
| RC-2 | `evaluasiKirimWa` (`packages/domain/src/notifikasi/pengirim-wa.ts`) tidak punya cabang `MARKETING` (jendela 09–19, maks per 7 hari, `promo_wa`) | High | Template marketing akan diperlakukan seperti utility | Tambah cabang + tes sebelum WA-42 diaktifkan |
| RC-3 | Tabel `template_wa` (status Meta, T-010 §3.5) tidak ada di skema | Medium | Persetujuan template tidak bisa dibaca sistem | Flag manual `wa.template.lingkaran_undangan_disetujui` (G1) sampai J-15/`template_wa` ada |
| RC-4 | Server tidak menyimpan zona pilihan pengguna (hanya `localStorage` web) | Medium | "Beda zona" (F2-04) tidak punya sumber pasti | Zona acuan §6.3.1 + LB-05 |
| RC-5 | Limiter GR-03 di memori per proses | Medium | Batas lintas instans tidak tepat | Batas lingkaran yang harus tepat dihitung di DB (§7.3) |
| RC-6 | Trigger hapus akun berlawanan urutan kunci dengan WF-3 | Medium | Deadlock sesekali | §3.8 + LB-I-33 |
| RC-7 | `peserta_grup.ref_pengundang_akun_id` (F-22) ada tetapi tidak dipakai lingkaran | Low | — | Tidak diisi oleh WF-3. Atribusi lingkaran lewat `grup_lingkaran`/`undangan_grup` |

---

## 15. Skenario uji

Lapisan: **U** = unit domain (`packages/domain/src/lingkaran/*.test.ts`), **I** = integrasi PG16 repo + HTTP (`*.int.test.ts`), **E** = E2E Playwright (data palsu, `WA_MODE=log`, Codespaces DV-01). Setiap cabang §6.6 punya minimal satu tes.

### 15.1 Unit

| ID | Skenario | Hasil |
|---|---|---|
| LB-U-01 | Sanitasi nama: trim, buang baris baru/tab, 0/41 karakter, URL, deret 6 angka, emoji | valid / `NAMA_TIDAK_VALID`; 1 & 40 karakter lolos |
| LB-U-02 | Nama bawaan dari samaran pemilik (nama kosong → "Lingkaran Anggota") | sesuai `namaSamaran` |
| LB-U-03 | Kelayakan tawaran: status grup ×; status peserta ×; pemilik; sudah SETUJU/DITOLAK; akun beku | tabel kebenaran §5.2 |
| LB-U-04 | Penggolongan §6.3.1: AKTIF/zona sama → DIUNDANG; zona lain → BEDA_ZONA; beku / U-03 / zona tak diketahui → BELUM_BISA | sesuai |
| LB-U-05 | Zona acuan: peserta grup vs pesanan individu terbaru, seri waktu | yang terbaru; seri → id terbesar |
| LB-U-06 | Pemilihan slot: urut cut-off; lewati tertutup / terlalu dekat cut-off / penuh / U-03; tanpa kandidat | slot benar / `TIDAK_ADA_SLOT` |
| LB-U-07 | Pewaris: urut `disetujui_pada`, seri `akun_id`; abaikan beku; kosong | pewaris / hapus |
| LB-U-08 | Konfigurasi kosong / 0 / negatif / pecahan / teks | gagal tertutup (`LINGKARAN_BELUM_SIAP`) |
| LB-U-09 | Keadaan undangan saat baca: grup DIBUKA/AKTIF sebelum batas → BARU; tagihan terbit / BATAL / lewat batasGabung → KEDALUWARSA; punya grup lain di slot → BENTROK_SLOT | sesuai |
| LB-U-10 | Evaluasi WA-42: G1 mati → log saja; tanpa opt-in; `promo_wa=false`; jam di luar jendela; batas 7 hari; undangan DIBATALKAN | alasan benar |
| LB-U-11 | Pemetaan galat → HTTP (tabel §7.1) termasuk 40P01 → 503 | lengkap, tiap kode punya status |

### 15.2 Integrasi (PG16 + HTTP)

| ID | Skenario | Hasil |
|---|---|---|
| LB-I-01 | Simpan dari grup HARGA_TERKUNCI oleh host | 201; 1 lingkaran, 0 anggota, `grup_lingkaran(SIMPAN)` |
| LB-I-02 | Simpan dari DIBUKA/AKTIF/TAGIHAN_TERBIT/BATAL/GAGAL/LANJUT_SATUAN | 409 `GRUP_BELUM_BERHASIL` |
| LB-I-03 | Simpan oleh anggota bukan host / bukan peserta | 403 `BUKAN_HOST` / 404 |
| LB-I-04 | Simpan dua kali dan dua permintaan paralel | 201 lalu 200 idempoten; tepat 1 baris |
| LB-I-05 | **Tidak ada baris anggota sebelum "Ya"** (kriteria Fase 2 §2.2.1) | `anggota_lingkaran` kosong setelah simpan & setelah peserta membuka halaman |
| LB-I-06 | "Ya" → SETUJU dengan `dokumen_legal_id` Kebijakan Privasi sah; "Ya" kedua idempoten | 200; 1 baris |
| LB-I-07 | "Tidak" → DITOLAK; tawaran hilang; Gabung dari Pengaturan → SETUJU | sesuai |
| LB-I-08 | "Ya" tanpa memenuhi tawaran (akun luar menebak id) | 404 |
| LB-I-09 | `maks_anggota` tercapai; dua "Ya" paralel di kursi terakhir | satu 200, satu 409 `LINGKARAN_PENUH` |
| LB-I-10 | `maks_per_akun` tercapai (gabungan dimiliki + anggota) | 409 `BATAS_LINGKARAN_AKUN` |
| LB-I-11 | Kunci konfigurasi kosong / tidak sah | 503 `LINGKARAN_BELUM_SIAP` di simpan/setuju/belanja-lagi |
| LB-I-12 | Versi Kebijakan Privasi < minimum / F-23 berubah | 409 `PERLU_SETUJU_KEBIJAKAN_BARU` / 403 `BELUM_SETUJU_SK` |
| LB-I-13 | **H-B01** keluar: baris dihapus, undangan TERKIRIM → DIBATALKAN, satu transaksi; pemilik hanya melihat jumlah | sesuai; respons pemilik tanpa info siapa keluar |
| LB-I-14 | Pemilik keluar: pewaris AKTIF terawal, baris pewaris dihapus, nama bawaan berubah | sesuai |
| LB-I-15 | Pemilik keluar tanpa anggota / semua anggota beku | lingkaran dihapus; `grup_lingkaran.lingkaran_id` NULL |
| LB-I-16 | Belanja Bareng lagi sukses: grup baru di slot terdekat zona, `grup_lingkaran(ULANG)`, undangan untuk DIUNDANG saja | 201; jumlah undangan = jumlah DIUNDANG |
| LB-I-17 | **H-B04** anggota beda zona; pemilik tujuan zona lain | BEDA_ZONA tanpa undangan; 409 `LINGKARAN_BEDA_ZONA` |
| LB-I-18 | **H-B03** anggota beku → BELUM_BISA (jumlah saja); pemilik beku → 403; anggota beku keluar → 200 | sesuai |
| LB-I-19 | **H-B06** slot terdekat penuh (CD-06) → slot berikut; semua penuh/tertutup → `TIDAK_ADA_SLOT`; `slotKirimId` penuh → `SLOT_PENUH` | sesuai |
| LB-I-20 | U-03: pemilik sudah punya grup di slot terdekat → dilewati; anggota punya grup di slot → BELUM_BISA | sesuai |
| LB-I-21 | **H-B08** ketuk ganda / dua tab paralel | 1 grup, respons kedua 200 `SUDAH_ADA` dengan grup yang sama; undangan tidak dobel |
| LB-I-22 | **H-B07** `maks_ulang_per_slot`: buat → host keluar (grup BATAL) → buat lagi sampai batas | 409 `BATAS_ULANG_SLOT` (BATAL ikut dihitung) |
| LB-I-23 | Ember GR-03 buat grup dipakai bersama `POST /api/grup` | campuran keduanya → 429 pada batas yang sama |
| LB-I-24 | Galat T-022a di langkah 9 (S&K, `SLOT_TERLALU_DEKAT_CUTOFF`) | rollback penuh: tanpa grup, tautan, undangan, outbox |
| LB-I-25 | Terima undangan lewat gabung → DITERIMA di transaksi gabung; gabung gagal (zona) → tetap TERKIRIM | sesuai |
| LB-I-26 | Tolak undangan; tolak setelah diterima; tolak kedaluwarsa | 200 / 409 `UNDANGAN_SUDAH_DITERIMA` / 200 tanpa perubahan |
| LB-I-27 | Dua lingkaran mengundang akun sama ke dua grup di slot sama | dua undangan; terima kedua → 409 `SUDAH_PUNYA_GRUP_DI_SLOT`; GET menandai BENTROK_SLOT |
| LB-I-28 | Undangan kedaluwarsa saat baca (tagihan terbit, BATAL, lewat batas) | `keadaan: KEDALUWARSA` |
| LB-I-30 | **H-B02** `anonimkan_akun()` untuk anggota: baris anggota & undangan terhapus di transaksi yang sama; hak `DELETE` cukup | sesuai; tidak ada galat izin |
| LB-I-31 | **H-B05** `anonimkan_akun()` untuk pemilik: pindah ke pewaris / lingkaran dihapus; `log_audit` tanpa id akun | sesuai |
| LB-I-32 | Trigger gagal (simulasi constraint) → hapus akun ikut rollback | status akun tetap |
| LB-I-33 | Deadlock hapus akun vs belanja-lagi paralel | satu lolos; yang lain 503 `LINGKARAN_SIBUK` / diulang; tidak ada keadaan setengah |
| LB-I-34 | WA G1 mati: tidak ada outbox, ada log `lingkaran_wa_dilewati` tanpa id akun/HP | sesuai |
| LB-I-35 | WA G1 nyala: outbox hanya untuk DIUNDANG; worker menolak tanpa opt-in / `promo_wa=false` / undangan DIBATALKAN; kunci idempoten | sesuai; `WA_MODE=log` → `pesan_wa` LOG |
| LB-I-36 | Flag mati: semua rute 404 `FITUR_NONAKTIF`; trigger hapus akun tetap jalan | sesuai |
| LB-I-37 | `log_audit` & log pino tidak memuat nama lingkaran, id akun anggota, HP | pemindaian string |
| LB-I-40 | **IDOR** akun B: GET/PATCH/persetujuan/keluar/belanja-lagi lingkaran milik A (bukan anggota/calon) | 404 identik dengan id acak |
| LB-I-41 | IDOR undangan: GET/tolak undangan akun lain | 404 |
| LB-I-42 | Body ketat: `akunId`, `pemilikAkunId`, `status`, `lingkaranId` di body | 400 |
| LB-I-43 | CSRF: tanpa token / token salah / Origin asing / `Sec-Fetch-Site: cross-site` / bukan JSON | 403 / 403 / 403 / 403 / 415 |
| LB-I-44 | Respons tidak memuat id akun, HP, alamat, isi keranjang (skema respons ketat + pemindaian) | lolos |
| LB-I-45 | Enumerasi id: 404 berulang menghabiskan ember yang sama dengan `:kode` | 429 setelah batas GR-03 |
| LB-I-46 | Anggota bukan pemilik memanggil PATCH / belanja-lagi | 403 `BUKAN_PEMILIK` |

### 15.3 E2E (Playwright)

| ID | Skenario | Hasil |
|---|---|---|
| LB-E-01 | Grup 3 akun sampai HARGA_TERKUNCI (fixture) → host simpan → anggota A "Ya", anggota B "Tidak" | lingkaran 1 anggota; B tidak melihat ajakan lagi |
| LB-E-02 | Host "Belanja Bareng lagi" → lembar bagikan dengan link `/g/{kode}` baru → A melihat kotak Undangan → Terima → H-05 → ikut grup | A peserta grup baru |
| LB-E-03 | A keluar dari Pengaturan → host melihat jumlah turun tanpa nama; undangan A hilang | sesuai |
| LB-E-04 | Anggota beda zona (fixture zona acuan lain) | ringkasan menampilkan "Beda zona"; tidak ada undangan |
| LB-E-05 | Slot terdekat penuh / tidak ada slot | pesan "Jadwal kirim terdekat sudah penuh…" / "Belum ada jadwal…" |
| LB-E-06 | Ketuk ganda "Belanja Bareng lagi" (klik cepat + jaringan lambat) | satu grup |
| LB-E-07 | Kebijakan Privasi versi baru → "Ya" diarahkan ke H-08 lalu kembali ke ajakan | sesuai |
| LB-E-08 | Akun beku (fixture) membuka lingkaran | bisa membaca, tombol aksi nonaktif dengan pesan CS, keluar tetap bisa |
| LB-E-09 | Flag mati | tidak ada pintu masuk di H-05, Pengaturan, navigasi |
| LB-E-10 | Pemilik dihapus (CLI/admin fixture `anonimkan_akun`) → pewaris membuka lingkaran | banner pemilik baru, tombol "Belanja Bareng lagi" tersedia |
| LB-E-11 | Aksesibilitas: fokus lembar, Esc, pengumuman `role="status"`, ajakan Ya/Tidak bisa dipakai dengan keyboard | lolos axe + cek manual Evidence Collector |
| LB-E-12 | Privasi tampilan: snapshot DOM halaman lingkaran & undangan tidak memuat nomor HP fixture / alamat fixture | lolos |

---

## 16. Asumsi

| # | Asumsi | Diverifikasi | Risiko bila salah |
|---|---|---|---|
| A1 | Semua jalur hapus akun mengubah `akun.status` ke `DIHAPUS` (langsung atau lewat `anonimkan_akun`) | Sebagian: trigger 0029 memakai pola yang sama | Relasi tertinggal → pelanggaran F2-05. Mitigasi: trigger di DB, bukan di kode jalur |
| A2 | `buatGrup` T-022a bisa dipanggil sebagai inti di dalam transaksi luar tanpa mengubah urutan kuncinya | Belum (kini `buatGrup` membuka transaksinya sendiri) | T-075 perlu memecah `buatGrup` menjadi inti `(tx, …)` + pembungkus |
| A3 | Kapasitas CD-06 bisa dihitung untuk pemilihan slot di luar transaksi penerbitan tanpa kunci advisory kapasitas | Belum | Slot dianggap tidak penuh padahal penuh. Dampak rendah: gerbang keras tetap di penerbitan tagihan (`SLOT_PENUH`, O-09) |
| A4 | Pengguna memahami "nama samaran" huruf awal + `***`; dua anggota dengan huruf sama tidak membingungkan | Belum (UX Researcher) | Ganti tampilan (bukan data) |
| A5 | Meta menerima WA-42 sebagai MARKETING dengan teks tanpa nominal | Belum | Teks disesuaikan (versi `_v2`) |
| A6 | Host grup ULANG yang dihapus ditangani jalur K-33/hapus akun yang ada | Belum diverifikasi di kode `anonimkan_akun` | Grup ULANG tanpa host → di luar cakupan spec ini; dicatat untuk Reality Checker |

## 17. Log audit spec vs kode

| Tanggal | Temuan | Tindakan |
|---|---|---|
| 2026-12-28 | Spec awal dibuat dari PRD T-073 dan kode `main` + branch T-073 | RC-1..RC-7 dicatat; LB-01..LB-15 dibuka |
