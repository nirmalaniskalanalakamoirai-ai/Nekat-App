# T-074 — Spesifikasi Lingkaran Belanja (G-02)

| Atribut | Nilai |
|---|---|
| Task | T-074, branch `task/T-074-spec-lingkaran` (berbasis `task/T-073-prd-fase-2`, digabung dengan `main`) |
| Penyusun | Workflow Architect (squad Produk & flow, pemilik: Randy) |
| Versi / status | v0.3, 28 Des 2026 — **Draf**, perbaikan putaran 2 (terakhir) atas verdict Reality Checker (§17). Menunggu review ulang Reality Checker sebelum T-075a |
| Implementasi | **T-075a** (skema, trigger, `anonimkan_akun`, simpan/persetujuan/keluar/GET), **T-075b** (belanja-lagi, undangan, kait gabung, refactor `buatGrup(tx)`), **T-076** (UI + E2E), task terpisah **"Prasyarat WA marketing SK-05"** (§18) |
| Sumber wajib | `CLAUDE.md`; `project-specs/fase-2.md` §4.A, §9, §10; `keputusan-terbuka.md` bagian "Dari PRD Fase 2 — 28 Des" (F2-01 s.d. F2-05, **F2-33 DIPUTUSKAN: batas teknis = env**), K-32, K-33, K-35, N-01, N-04, N-13, U-03, GR-01, GR-03, GR-04, SK-05, SK-07, F-22, F-23, CD-06, O-09, LG-02 |
| Dibaca | `docs/referensi/group-order/README.md` (G-02, R5, R9); `docs/spec/T-004-model-data.md` (§1, §3.1, §3.2, §3.8, §3.15, §6); `T-022a-engine-grup.md`; `T-024-link-grup.md`; `T-010-notifikasi-job.md` (§1.1, §1.7, §2, §3.3, §3.5); `T-017-persetujuan-sk.md`; `docs/flow/group-order.md` (B-01, B-02, B-12, B-13), `docs/flow/ongkir-slot.md` §5, `docs/flow/pembayaran.md` §3 butir 5 (urutan kunci); kode `packages/db/src/skema/{akun,grup,notifikasi,log,operasional}.ts`, `packages/db/src/repo/{grup,outbox-wa}.ts`, `packages/domain/src/grup/aturan.ts`, `packages/domain/src/notifikasi/{templat,pengirim-wa}.ts`, `apps/api/src/grup/{rute,layanan}.ts`, migrasi `0002` (`anonimkan_akun`), `0025` (SECURITY DEFINER), `0029` (trigger `akun_dihapus_cabut_sesi`) |
| Di luar cakupan | Referral/poin ajak teman (§5 PRD), WA undangan tanpa opt-in, admin mengelola lingkaran, "kick" anggota oleh pemilik, deep link native (Fase 5) |

**Tidak ada angka bisnis di dokumen ini.** Semua batas berupa variabel env (F2-33) atau kunci konfigurasi **tanpa nilai bawaan di kode**. Selama nilainya kosong atau tidak sah, bagian fitur yang bergantung padanya **gagal tertutup** (tidak tersedia). Daftar nilai yang harus diisi ada di §13. Panjang nama 1–40 karakter mengikuti teks PRD A-1 dan pola `akun.nama_panggilan` (batas teknis, bukan angka bisnis).

---

## 0. Ringkasan desain

1. **Lingkaran = daftar akun yang masing-masing menyetujui sendiri.** Menyimpan grup hanya membuat wadah dengan pemilik (host). **Tidak ada baris anggota yang dibuat sebelum anggota menekan "Ya"**: tawaran dihitung dari keikutsertaan di grup yang tertaut, bukan dari baris "diundang" (F2-01, R-03).
2. **"Belanja Bareng lagi" memakai jalur buat grup yang sudah ada** (inti `buatGrup(tx)` T-022a lewat `LayananGrup`: zona, S&K, U-03, slot, batas laju GR-03). Jalur ini menambah tautan `grup_lingkaran` dan baris `undangan_grup` di **transaksi yang sama**. Ketuk ganda dicegah dengan cek idempotensi tepat setelah `lingkaran FOR UPDATE`. Menerima undangan = `POST /api/grup/:kode/gabung` yang sudah ada.
3. **Privasi:** yang tampil hanya `namaSamaran` (huruf awal + `***`) dan jumlah. Respons tidak memuat id akun, HP, alamat, atau isi keranjang. "Beda zona" dan "Belum bisa diundang" tampil ke pemilik **sebagai jumlah saja** sampai LB-13 diputuskan.
4. **Hapus akun & keluar = hapus baris**, ditegakkan oleh **trigger DB** pada `akun.status → DIHAPUS`. `anonimkan_akun()` diubah: (a0) kunci advisory global `anonimkan_akun` menserialkan semua hapus akun, lalu (a) lingkaran milik akun dikunci **sebelum** `UPDATE akun`. Urutan kunci `lingkaran → akun` sama di semua jalur. WF-3 mengunci akun calon penerima FOR SHARE dan memeriksa ulang AKTIF sebelum menulis undangan, sehingga undangan tidak bisa lolos dari hapus akun. Bebas deadlock dibuktikan LB-I-38, LB-I-52, LB-I-53, LB-I-54.
5. **WhatsApp hanya penguat.** Di T-075 undangan WA **hanya log** (gerbang G1). Pengiriman nyata (opt-in promo, cabang MARKETING, WA-42 di katalog) dibangun di task terpisah "Prasyarat WA marketing SK-05" dan baru menyala setelah template disetujui Meta.
6. **Expand-only**: 4 tabel baru, 1 trigger baru, `CREATE OR REPLACE` `anonimkan_akun`. Tidak ada `ALTER` pada `grup`/`peserta_grup`, tidak ada backfill, dan rollback cukup dengan mematikan flag.

---

## 1. Aktor

| Aktor | Peran |
|---|---|
| Pemilik (host) | Akun yang menyimpan grup sebagai lingkaran. Satu-satunya yang boleh mengganti nama dan menekan "Belanja Bareng lagi" |
| Anggota | Akun peserta grup tertaut yang menyetujui (`SETUJU`) |
| Calon anggota | Peserta grup tertaut yang belum menjawab tawaran, atau pernah menjawab "Tidak" (`DITOLAK`) |
| API (`apps/api`, rute `lingkaran/` + `LayananGrup`) | Validasi sesi, CSRF, asal mutasi, batas laju; menyusun `KonteksBelanja` |
| Repo/domain (`packages/db`, `packages/domain/lingkaran`) | Aturan, transaksi, kunci |
| DB PostgreSQL 16 | Constraint, trigger hapus akun, `anonimkan_akun()` |
| Worker `wa-kirim` | (Task SK-05) mengirim WA-42 bila semua gerbang lolos |
| Meta WhatsApp Cloud API | Pihak luar (template marketing) |
| Admin/owner | Mengisi konfigurasi & flag; Joseph mengisi env; tidak melihat isi lingkaran (LB-12) |

## 2. Prasyarat

- Flag `fitur.lingkaran = true` (konfigurasi, owner; PRD §9). Mati → semua rute §7 menjawab 404 `FITUR_NONAKTIF` dan web menyembunyikan semua pintu masuk.
- Env §4 terisi dan sah. Konfigurasi `lingkaran.kebijakan_privasi_versi_min` menunjuk versi Kebijakan Privasi yang sudah menyebut Lingkaran (R-03). Kosong / tidak cocok → simpan & setuju ditolak 503 `LINGKARAN_BELUM_SIAP`.
- Login OTP (T-016) dan persetujuan S&K/Kebijakan Privasi berlaku (T-017, F-23) untuk simpan, setuju, dan Belanja Bareng lagi.
- Engine grup T-022a, slot & kapasitas CD-06 (T-060), dan outbox WA T-010/T-035 tersedia.

---

## 3. Model data — rencana migrasi expand-only (T-075a)

Nomor migrasi **tidak ditetapkan** (diambil saat T-075a dibuat: `NNNN_lingkaran_t075a.sql`). Semua langkah hanya menambah atau mengganti fungsi (`CREATE OR REPLACE`). Tidak ada kolom yang diubah atau dihapus, dan tidak ada backfill. Skema Drizzle: `packages/db/src/skema/lingkaran.ts` (+ ekspor di `index.ts`). Konvensi T-004: `uuid_v7()`, `text + CHECK` (M4), `timestamptz`, FK `RESTRICT` kecuali disebut. **Tidak ada kolom PII baru**: nama tampilan selalu dihitung dari `akun.nama_panggilan` saat dibaca.

### 3.1 `lingkaran`

| Kolom | Tipe | Catatan |
|---|---|---|
| id | uuid | PK |
| pemilik_akun_id | uuid | FK `akun` NN. Berpindah (§6.4) |
| nama | text | NULL = nama bawaan dihitung saat baca: "Lingkaran {samaran pemilik saat ini}". `CHECK (nama IS NULL OR char_length(nama) BETWEEN 1 AND 40)`. Sanitasi di domain (§5.3) |
| zona_id | uuid | FK `zona` NN = zona grup sumber. Grup dari lingkaran wajib di zona ini (LB-06) |
| dibuat_dari_grup_id | uuid | FK `grup` NN, **UK** (satu grup hanya bisa disimpan sekali) |
| kolom audit | | `dibuat_pada`, `diubah_pada` |

Indeks: `(pemilik_akun_id, id)` (dipakai `anonimkan_akun` untuk mengunci urut id).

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
Pemilik tidak boleh tercatat sebagai anggota. Ini ditegakkan di domain + tes LB-I-08 (lintas tabel, tidak bisa CHECK).

### 3.3 `grup_lingkaran` (tautan grup ↔ lingkaran)

Tabel terpisah dipilih agar tidak perlu `ALTER` pada `grup`, yang dijaga trigger 0004/0032.

| Kolom | Tipe | Catatan |
|---|---|---|
| grup_id | uuid | PK, FK `grup` |
| lingkaran_id | uuid | FK `lingkaran` **ON DELETE SET NULL** (metrik "grup dari lingkaran" tetap ada setelah lingkaran dihapus) |
| asal | text | `CHECK IN ('SIMPAN','ULANG')`. `SIMPAN` = grup sumber; `ULANG` = dibuat oleh "Belanja Bareng lagi" |
| dibuat_pada | timestamptz | NN |

Indeks `(lingkaran_id, asal)`. Batas per slot (§6.3) dihitung dengan join `grup.slot_kirim_id` di bawah kunci `lingkaran`, karena tidak bisa dijadikan UK lintas tabel.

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

**UK `(grup_id, akun_id)`** (anti undangan ganda). Indeks `(akun_id, status, dibuat_pada DESC)`, `(lingkaran_id, akun_id) WHERE status='TERKIRIM'`.
"Kedaluwarsa" **tidak disimpan**. Undangan `TERKIRIM` dianggap kedaluwarsa saat dibaca bila grup tidak lagi `DIBUKA`/`AKTIF`, tagihan sudah terbit, atau `sekarang ≥ batasGabung` (T-022a). Tidak perlu job.

### 3.5 `akun_notifikasi` — tidak diubah di T-075

Kolom `promo_wa` (T-010 §3.5) belum ada di skema (RC-1). Penambahannya pindah ke task **"Prasyarat WA marketing SK-05"** (§18), bukan T-075.

### 3.6 Hapus akun (F2-05, K-35)

**Jalur tunggal yang menandai `DIHAPUS` hari ini adalah `anonimkan_akun(p_akun_id)`** (0002, dijadikan SECURITY DEFINER di 0025). Tidak ada kode aplikasi lain yang meng-UPDATE status menjadi `DIHAPUS` (dicek: `grep` migrasi & `packages/db/src`, `apps`).

**(a) `CREATE OR REPLACE FUNCTION anonimkan_akun`** (isi lama dipertahankan persis; atribut SECURITY DEFINER, `search_path`, dan `REVOKE EXECUTE … FROM PUBLIC` dipasang ulang karena `CREATE OR REPLACE` mempertahankan pemilik tetapi T-075a menuliskannya eksplisit). Dua tambahan **di awal** badan fungsi, dalam urutan ini, sebelum `UPDATE akun`:

```sql
-- (a0) Serialkan semua hapus akun (N1): dua hapus akun paralel atas pemilik/anggota yang saling terkait
--      tidak boleh masing-masing memegang baris akun-nya lalu meminta akun lawan FOR SHARE di langkah pewaris.
PERFORM pg_advisory_xact_lock(hashtext('anonimkan_akun'));
-- (a)  Kunci lingkaran milik akun sebelum baris akun.
PERFORM 1 FROM lingkaran WHERE pemilik_akun_id = p_akun_id ORDER BY id FOR UPDATE;
```

Dengan ini urutan kunci jalur hapus akun = advisory `anonimkan_akun` → `lingkaran` (milik akun, urut id) → `akun` (UPDATE), sama dengan WF-2/WF-3/WF-4 (§3.8) setelah kunci advisory. Kunci advisory hanya diambil oleh `anonimkan_akun` (tidak oleh rute mana pun), sehingga tidak menambah siklus. Hapus akun jarang dan sudah berjalan lewat CS/retensi, jadi serialisasi global dapat diterima.

Tanpa (a0) siklusnya nyata: hapus A (pemilik L1, anggota L2) dan hapus B (pemilik L2, anggota L1) berjalan paralel. Masing-masing memegang baris akun-nya sendiri (UPDATE), lalu langkah pewaris (§6.4 langkah 2) meminta `akun` lawan FOR SHARE. Diuji LB-I-53.

**(b) Trigger `lingkaran_akun_dihapus`** (plpgsql, `SET search_path = pg_catalog, public, pg_temp`, CWE-426 pola T-056), `AFTER UPDATE OF status ON akun FOR EACH ROW WHEN (NEW.status = 'DIHAPUS' AND OLD.status IS DISTINCT FROM 'DIHAPUS')`, di transaksi yang sama (pola `akun_dihapus_cabut_sesi`, 0029):

1. `DELETE FROM anggota_lingkaran WHERE akun_id = NEW.id` (`SETUJU` dan `DITOLAK`). Tidak mengunci baris `lingkaran` lain (FK anak tidak mengunci induk saat DELETE).
2. `DELETE FROM undangan_grup WHERE akun_id = NEW.id`.
3. Untuk setiap `lingkaran` dengan `pemilik_akun_id = NEW.id` (urut `id`, `FOR UPDATE`; sudah dipegang oleh langkah (a), kecuali lingkaran yang baru berpindah ke akun ini setelah langkah (a), lihat catatan): pindah ke pewaris (§6.4). Tanpa pewaris → `DELETE lingkaran`.
4. `log_audit` per lingkaran: `LINGKARAN_PEMILIK_PINDAH` / `LINGKARAN_DIHAPUS` (aktor `SISTEM`, `ref_jenis='lingkaran'`, `data` tanpa id akun).

Catatan balapan: bila lingkaran M berpindah ke akun p (WF-4 lain) setelah langkah (a), transaksi WF-4 itu memegang `akun p FOR SHARE`, sehingga `UPDATE akun` pada (a) menunggu sampai WF-4 commit. Saat trigger mengunci M, M sudah bebas. WF-4 itu tidak menunggu apa pun yang dipegang `anonimkan_akun` (lingkaran milik p ≠ M), jadi tidak ada siklus.

Hak: pemilik fungsi `anonimkan_akun` dan `app_rw` punya `SELECT ... FOR UPDATE`/`UPDATE`/`DELETE` pada tabel baru. Bila trigger gagal, **hapus akun ikut gagal** (atomik).

**40P01 tetap dipetakan ke 503** di rute lingkaran **hanya sebagai jaring pengaman** untuk jalur `DIHAPUS` lain yang mungkin ditambahkan kelak tanpa mengikuti aturan (a). Aturan ini dicatat sebagai kewajiban di `pembayaran.md` §3 butir 5 (T-075a).

### 3.7 Hak DB, view, rollback

- `app_rw`: SELECT/INSERT/UPDATE/DELETE pada 4 tabel baru (bukan append-only).
- `laporan_ro`: **hanya** view agregat `v_lingkaran_ringkas` (jumlah lingkaran, anggota `SETUJU`, grup `asal='ULANG'` per zona per minggu) **tanpa id akun**. Tidak ada `SELECT` pada tabel dasar (LB-I-44).
- Tidak ada baris `konfigurasi` yang disisipkan migrasi (kosong = gagal tertutup).
- Rollback: `fitur.lingkaran=false` (cukup). Bila skema harus dicabut: kembalikan `anonimkan_akun` ke isi lama, drop trigger, lalu drop tabel baru (tidak ada tabel lama yang mereferensinya).

### 3.8 Urutan kunci (posisi ditambahkan T-075a ke `pembayaran.md` §3 butir 5)

- **`lingkaran` selalu kunci pertama** di semua transaksi yang menyentuhnya: WF-1 (setelah baris dibuat), WF-2, WF-3, WF-4, dan `anonimkan_akun` (sesudah advisory `anonimkan_akun`, sebelum `UPDATE akun`).
- WF-3 setelah `lingkaran FOR UPDATE`: urutan T-022a buat grup (`slot_kirim` FOR SHARE → advisory `grup-akun-slot` → `peserta_grup` → `akun` host FOR SHARE) → `grup_lingkaran` → **`akun` calon penerima FOR SHARE, urut id** (§6.3 langkah 10, N2) → **`undangan_grup` sebagai kunci daun** (hanya insert baris milik grup itu).
- **WF-2 (T-075a, putaran 1 implementasi):** `lingkaran` FOR UPDATE → advisory `lingkaran-akun:{akun sesi}` → `akun` sesi FOR SHARE **untuk "Ya" maupun "Tidak"**, baru kemudian predikat akses dibaca dan baris `anggota_lingkaran` ditulis. Alasan (CWE-362): FK `anggota_lingkaran → akun` hanya mengambil KEY SHARE, sedangkan `UPDATE akun` di `anonimkan_akun` adalah NO KEY UPDATE (indeks unik akun parsial), jadi tanpa FOR SHARE baris DITOLAK/SETUJU bisa ditulis setelah trigger hapus akun berjalan dan bertahan untuk akun DIHAPUS. Akun DIHAPUS setelah kunci → 404. Advisory `lingkaran-akun` menserialkan hitungan Σ dimiliki + SETUJU per akun sehingga `LINGKARAN_MAKS_PER_AKUN` tepat; hanya diambil jalur lingkaran (bukan `anonimkan_akun`), selalu sesudah `lingkaran`/`grup` dan sebelum `akun`, sehingga tidak menambah siklus. Aturan umum: **setiap insert/upsert baris yang mereferensikan `akun` di tabel lingkaran wajib mengunci akun itu FOR SHARE lebih dulu** (WF-1 pemilik, WF-2 akun sesi, WF-4 pewaris, WF-3 calon penerima).
- WF-1: `grup` FOR UPDATE → advisory `lingkaran-akun` → `akun` FOR SHARE → insert `lingkaran` (baris baru, belum bisa dikunci pihak lain) → `grup_lingkaran`. Tidak ada siklus karena tidak ada lingkaran lama yang dikunci.
- Gabung (kait undangan, WF-5): urutan T-022a tetap; `undangan_grup` di posisi daun setelah `peserta_grup`. Gabung tidak mengunci `lingkaran`.
- **Kunci advisory `lingkaran-slot` dihapus** (v0.1). `lingkaran FOR UPDATE` sudah menserialkan semua "Belanja Bareng lagi" untuk satu lingkaran.
- 55P03 / 57014 / 40P01 → 503 `LINGKARAN_SIBUK` + `Retry-After` (jaring pengaman; LB-I-38, LB-I-52, LB-I-53, dan LB-I-54 membuktikan jalur normal tidak menghasilkan 40P01).

---

## 4. Batas & flag (semua tanpa nilai bawaan di kode)

**Batas teknis = variabel env (F2-33, DIPUTUSKAN 28 Des 2026 sementara).** Diisi Joseph saat deploy. Kosong atau tidak sah (bukan bilangan bulat ≥ 1) → bagian fitur terkait gagal tertutup + log peringatan `KONFIGURASI_TIDAK_VALID` saat start (API tetap jalan; pola T-022a §2).

| Env | Kosong / tidak sah | Dipakai di |
|---|---|---|
| `LINGKARAN_MAKS_ANGGOTA` | simpan & setuju → 503 `LINGKARAN_BELUM_SIAP` | §5.2 |
| `LINGKARAN_MAKS_PER_AKUN` (Σ dimiliki + `SETUJU`) | simpan & setuju → 503 | §5.1, §5.2 |
| `LINGKARAN_MAKS_ULANG_PER_SLOT` | belanja-lagi → 503 | §6.3 |

Konfigurasi (tabel `konfigurasi`, owner; bukan angka):

| Kunci | Kosong / tidak sah | Dipakai di |
|---|---|---|
| `fitur.lingkaran` | mati → 404 `FITUR_NONAKTIF` di semua rute §7 | semua |
| `lingkaran.kebijakan_privasi_versi_min` (teks versi Kebijakan Privasi) | 503 `LINGKARAN_BELUM_SIAP` pada simpan & setuju | §5.4 |
| `wa.template.lingkaran_undangan_disetujui` (boolean, dipakai mulai task SK-05) | `false`/kosong → WA hanya log (§8) | §8 |

Batas laju permintaan **tidak menambah angka baru**: semua rute lingkaran memakai ember GR-03 yang sudah diputuskan (§7.3). Usulan memindahkan batas teknis dari env ke tabel `konfigurasi` hanya **usulan perubahan** F2-33 (LB-01).

---

## 5. Persetujuan, privasi, nama samaran

### 5.1 Simpan sebagai lingkaran (A-1)

Syarat, dicek di dalam transaksi: pemanggil = host hidup grup (`peserta_grup.peran='HOST'`, status tidak nonaktif); `grup.status ∈ {HARGA_TERKUNCI, DIPROSES, SELESAI}`; grup belum disimpan (UK `dibuat_dari_grup_id`) dan belum tertaut ke lingkaran lain (PK `grup_lingkaran`); akun `AKTIF` dan persetujuan F-23 sah; gerbang versi kebijakan §5.4 lolos; Σ lingkaran dimiliki + keanggotaan `SETUJU` < `LINGKARAN_MAKS_PER_AKUN`.
Hasil: `lingkaran` + `grup_lingkaran(asal='SIMPAN')` + `log_audit LINGKARAN_DIBUAT`. **Belum ada anggota.**

### 5.2 Tawaran & persetujuan anggota (A-2, F2-01)

- **Siapa yang ditawari (dihitung, tidak disimpan):** akun A ditawari lingkaran L bila: A `AKTIF`; A bukan pemilik L; tidak ada baris `anggota_lingkaran(L, A)`; ada grup G dengan `grup_lingkaran.lingkaran_id = L`, `G.status ∈ {HARGA_TERKUNCI, DIPROSES, SELESAI}`, dan A peserta G dengan status ∉ {`DIKELUARKAN`,`BATAL`,`DIREFUND`,`DANA_DITAHAN`}.
- **Bawaan tidak tergabung.** Tidak menjawab = tidak ada baris = bukan anggota.
- **"Ya"**: syarat (di bawah `lingkaran` FOR UPDATE, lalu `akun` FOR SHARE) = masih memenuhi tawaran **atau** punya baris `DITOLAK` sendiri (jalur Pengaturan); A bukan pemilik (→ 409 `PEMILIK_TIDAK_BISA_GABUNG`); F-23 sah; gerbang §5.4; jumlah `SETUJU` < `LINGKARAN_MAKS_ANGGOTA`; Σ akun < `LINGKARAN_MAKS_PER_AKUN`. Hasil: baris `SETUJU`. **Idempoten**: "Ya" kedua → 200 tanpa perubahan.
- **"Tidak"**: baris `DITOLAK`. Tawaran tidak muncul lagi untuk L, **sampai akun itu sendiri** memilih "Gabung" dari Pengaturan → Lingkaran → "Pernah kamu tolak" (A-5).
- **Cabut/keluar** (kapan saja, Pengaturan → Lingkaran): baris **dihapus** di transaksi yang sama + `undangan_grup` `TERKIRIM` milik akun itu dari L → `DIBATALKAN`. Pemilik **tidak diberi tahu siapa** yang keluar; hanya jumlah yang berubah (A-4).
- **Jejak persetujuan:** bukti ada di baris itu sendiri (waktu, sumber, versi kebijakan) dan hilang bersama baris saat keluar/hapus akun. `log_audit` hanya mencatat `LINGKARAN_SETUJU`/`LINGKARAN_TOLAK`/`LINGKARAN_KELUAR` dengan `ref = lingkaran_id`, `data = { sumber }`, **tanpa id akun** (LB-03).
- **Log aplikasi (pino):** rute persetujuan dan keluar **tidak pernah** mencatat `akunId` bersama `lingkaranId` di baris log yang sama (dan tidak memasukkan `lingkaranId` ke konteks permintaan yang berisi `akunId`). Yang boleh dicatat: kode hasil + `lingkaranId`, **atau** kode hasil + `akunId`, tidak keduanya. Diuji LB-I-41.

### 5.3 Nama samaran & data yang terlihat (F2-02, K-32)

| Pembaca | Melihat | Tidak pernah melihat |
|---|---|---|
| Pemilik | nama lingkaran, `namaSamaran` anggota `SETUJU` (urut acak per permintaan, bukan urut gabung), jumlah anggota, hasil undangan **berupa samaran yang diundang + jumlah "beda zona" + jumlah "belum bisa diundang"** (§6.3.1) | id akun, HP, alamat, isi keranjang, siapa menolak, siapa keluar, siapa beda zona, alasan "belum bisa" |
| Anggota `SETUJU` | nama lingkaran, samaran pemilik (`peran: PEMILIK`), samaran anggota lain, jumlah | sama seperti di atas; tidak melihat hasil undangan |
| Calon anggota (tawaran **atau** `DITOLAK`) | **hanya tampilan calon**: nama lingkaran, samaran pemilik, jumlah anggota | daftar anggota |
| Penerima undangan | nama lingkaran, samaran pemilik, slot, jam tutup grup, status grup | anggota lain yang diundang |

- `namaSamaran` = fungsi domain yang sama dengan halaman grup (`packages/domain/src/grup/aturan.ts`). Respons tidak memuat id anggota.
- **Nama lingkaran**: trim; buang baris baru/tab; 1–40 karakter; **tolak pola URL dan deret angka ≥ 6** (aturan sanitasi nama grup T-010 §1.1). Ditolak → 422 `NAMA_TIDAK_VALID`. Di WA dipotong ke batas T-010.
- Log & error tracking: hanya `lingkaranId`, kode hasil, dan hitungan; tanpa nama lingkaran.

### 5.4 Gerbang versi Kebijakan Privasi (R-03)

Dibandingkan berdasarkan **`berlaku_mulai`**, bukan teks versi:

1. `D_min` = baris `dokumen_legal` dengan `jenis = 'KEBIJAKAN_PRIVASI'` dan `versi = lingkaran.kebijakan_privasi_versi_min`. **Tidak ada baris yang cocok (atau kunci kosong) → gagal tertutup** (503 `LINGKARAN_BELUM_SIAP`).
2. `D_akun` = dokumen Kebijakan Privasi yang persetujuannya **sah** untuk akun menurut aturan F-23 (`sudahSetujuSk` / `statusPersetujuanLegal` T-017), dengan `berlaku_mulai` terbesar di antara yang disetujui akun.
3. Lolos bila `D_akun.berlaku_mulai ≥ D_min.berlaku_mulai`. Selain itu → 409 `PERLU_SETUJU_KEBIJAKAN_BARU` (UI ke H-08).
4. `anggota_lingkaran.dokumen_legal_id` diisi `D_akun.id`.

Diuji LB-U-12 dan LB-I-13 (termasuk versi bertanggal lebih awal dengan teks versi "lebih besar", dan kunci menunjuk versi yang tidak ada).

---

## 6. Workflow tree

Notasi: `→` lanjut, `⟂` cabang gagal. Semua langkah berjalan di satu transaksi kecuali disebut lain. "Sekarang" = satu nilai per permintaan.

### 6.1 WF-1 Simpan sebagai lingkaran (T-075a)

| Langkah | Aksi | Cabang |
|---|---|---|
| 1 | Rute: sesi, CSRF, Origin/Sec-Fetch-Site, JSON, flag, batas laju | ⟂ 401 / 403 `CSRF_TIDAK_VALID` / 415 / 404 `FITUR_NONAKTIF` / 429 |
| 2 | Kunci `grup` FOR UPDATE via kode; pemanggil host hidup | ⟂ bukan peserta / kode tidak ada → **404** (sama, anti enumerasi); peserta bukan host → 403 `BUKAN_HOST` |
| 3 | Status grup ∈ {HARGA_TERKUNCI, DIPROSES, SELESAI} | ⟂ 409 `GRUP_BELUM_BERHASIL` |
| 4 | Sudah tertaut / sudah disimpan | ⟂ 200 idempoten bila milik pemanggil; tertaut lingkaran lain → 409 `GRUP_SUDAH_TERTAUT` |
| 5 | Akun AKTIF, F-23, gerbang §5.4, `LINGKARAN_MAKS_PER_AKUN` | ⟂ 403 `AKUN_DIBEKUKAN` / 403 `BELUM_SETUJU_SK` / 409 `PERLU_SETUJU_KEBIJAKAN_BARU` / 409 `BATAS_LINGKARAN_AKUN` / 503 `LINGKARAN_BELUM_SIAP` |
| 6 | Sanitasi nama (opsional) | ⟂ 422 `NAMA_TIDAK_VALID` |
| 7 | Insert `lingkaran`, `grup_lingkaran(SIMPAN)`, `log_audit` → 201 | ⟂ pelanggaran UK karena balapan dua tab → ulang baca → 200 idempoten |

Terlihat: pemilik melihat "Lingkaran tersimpan · 0 anggota · menunggu persetujuan". DB: 1 lingkaran, 0 anggota. Log: `lingkaran simpan hasil=DIBUAT lingkaranId=…`.

### 6.2 WF-2 Jawab tawaran / keluar (T-075a)

| Langkah | Aksi | Cabang |
|---|---|---|
| 1 | Rute (seperti WF-1.1) | sama |
| 2 | `lingkaran` FOR UPDATE by id | ⟂ tidak ada / pemanggil tidak berhak melihat (bukan pemilik, anggota, atau calon) → **404** |
| 3a "Ya" | `akun` FOR SHARE; cek tawaran berlaku atau baris `DITOLAK` sendiri; AKTIF; bukan pemilik; F-23; §5.4; batas | ⟂ 403 `AKUN_DIBEKUKAN` / 403 `BELUM_SETUJU_SK` (→ H-08) / 409 `PERLU_SETUJU_KEBIJAKAN_BARU` / 409 `LINGKARAN_PENUH` / 409 `BATAS_LINGKARAN_AKUN` / 409 `PEMILIK_TIDAK_BISA_GABUNG` / 503 |
| 3b "Tidak" | Upsert `DITOLAK` (dari tidak ada; dari `SETUJU` = keluar + tandai jangan tawari, undangan TERKIRIM L → DIBATALKAN) | idempoten |
| 3c Keluar | Anggota: `DELETE` baris + undangan TERKIRIM L → DIBATALKAN. Pemilik: WF-4 | ⟂ bukan anggota/pemilik → 404 |
| 4 | `log_audit` tanpa id akun → 200 `{ statusSaya, jumlahAnggota }` | |

Balapan: dua "Ya" paralel di kursi terakhir → kunci `lingkaran` menserialkan; yang kedua 409 `LINGKARAN_PENUH`.

### 6.3 WF-3 "Belanja Bareng lagi" (A-3, T-075b)

**Input**: `{ tujuan, slotKirimId? }`. `tujuan` milik pemilik, sama dengan `POST /api/grup` (zona selalu diturunkan server). Tanpa `slotKirimId` = slot terdekat yang bisa dipakai. Rute memanggil **`LayananGrup`** (`apps/api/src/grup/layanan.ts`) yang menyiapkan snapshot katalog & konfigurasi grup dan menyusun `KonteksBelanja`, sama seperti `POST /api/grup`.

| # | Aksi | Cabang |
|---|---|---|
| 1 | Rute; ember `GRUP_BATAS_BUAT_AKUN_PER_JAM` (GR-03) **dipakai bersama** `POST /api/grup` | ⟂ 429 + `Retry-After` |
| 2 | `lingkaran` FOR UPDATE; pemanggil = pemilik | ⟂ tidak berhak → 404; anggota bukan pemilik → 403 `BUKAN_PEMILIK` |
| 3 | **Idempotensi (sebelum pemilihan slot, tanpa memandang `slotKirimId`)**: ada `grup_lingkaran(L, asal='ULANG')` yang grupnya masih mengumpulkan (`DIBUKA`/`AKTIF`, tagihan belum terbit, **di slot mana pun**) dan **host hidup grup itu saat ini** (`peserta_grup.peran='HOST'`, status tidak nonaktif) **= pemanggil** → **200 `SUDAH_ADA`** dengan grup itu + ringkasan undangan yang tersimpan. Tidak membuat grup kedua (**H-B08**) | — |
| 4 | Pemilik AKTIF + F-23 (dicek ulang di langkah 8 oleh `buatGrup`) | ⟂ 403 `AKUN_DIBEKUKAN` (**H-B05**), 403 `BELUM_SETUJU_SK` |
| 5 | ≥ 1 anggota `SETUJU` | ⟂ 409 `LINGKARAN_KOSONG` |
| 6 | `selesaikanTujuan` → zona tujuan = `lingkaran.zona_id` | ⟂ 403 `LUAR_ZONA`; zona lain → 409 `LINGKARAN_BEDA_ZONA` (LB-06) |
| 7 | Pilih slot. Kandidat = slot zona, `DIBUKA`, sebelum `batasGabung`, **tidak penuh** (kapasitas terisi ∧ muatan CD-06 ≥ kapasitas, perhitungan sama dengan T-060), pemilik belum punya grup hidup di slot itu (U-03), dan hitungan grup ULANG L di slot itu (semua status, termasuk BATAL) < `LINGKARAN_MAKS_ULANG_PER_SLOT`. Urut `cut_off_pada`, lalu `id`. Dengan `slotKirimId`: slot itu harus memenuhi semua syarat | ⟂ tanpa kandidat → 409 `TIDAK_ADA_SLOT` (**H-B06**); slot dipilih: 404 `SLOT_TIDAK_DITEMUKAN` / 409 `SLOT_DITUTUP` / `SLOT_TERLALU_DEKAT_CUTOFF` / `SLOT_PENUH` / `SUDAH_PUNYA_GRUP_DI_SLOT` / `BATAS_ULANG_SLOT` (**H-B07**); env kosong → 503 |
| 8 | Panggil inti **`buatGrup(tx, …)`** T-022a di transaksi yang sama (urutan kunci §3.8). `buatGrup` memeriksa ulang slot di bawah `slot_kirim FOR SHARE` (`cekSlotBolehGabung`), sehingga slot yang tertutup atau melewati batas di antara langkah 7 dan 8 ditolak | ⟂ semua galat T-022a diteruskan apa adanya (`SLOT_DITUTUP`, `SLOT_TERLALU_DEKAT_CUTOFF`, …); rollback penuh, tidak ada undangan |
| 9 | Insert `grup_lingkaran(ULANG)` | — |
| 10 | Tentukan calon penerima (§6.3.1, dibaca tanpa kunci). **Kunci `akun` semua calon penerima FOR SHARE dalam satu pernyataan, urut `id`** (setelah kunci `lingkaran`, sesuai urutan `lingkaran → akun`), lalu **baca ulang `akun.status` dan baris `anggota_lingkaran` dengan pernyataan baru**. Bukan AKTIF atau baris hilang → digolongkan ulang (`BELUM_BISA` / tidak dihitung). Baru kemudian insert `undangan_grup` per penerima sah `ON CONFLICT (grup_id, akun_id) DO NOTHING`. Alasan (N2): tanpa kunci ini, `undangan_grup(G,p)` yang belum commit tidak terlihat oleh `DELETE` trigger hapus akun p dan akan commit setelah p `DIHAPUS`. Dengan kunci: bila hapus akun p sudah meng-UPDATE akun, WF-3 menunggu lalu melihat `DIHAPUS`; bila WF-3 lebih dulu memegang FOR SHARE, `UPDATE akun` p menunggu WF-3 commit, lalu trigger menghapus undangan yang sudah terlihat. Hapus akun p tidak menunggu apa pun yang dipegang WF-3 (p bukan pemilik L), jadi tidak ada siklus (LB-I-54) | — |
| 11 | WA: gerbang G1 (§8). Di T-075 selalu **log saja** | — |
| 12 | `log_audit LINGKARAN_BELANJA_LAGI` (`ref = grup`, `data = { lingkaranId, diundang, bedaZona, belumBisa }`, hitungan saja) → 201 | — |

**6.3.1 Penggolongan anggota `SETUJU` (dihitung di dalam transaksi):**

| Golongan | Syarat | Diundang? | Terlihat oleh pemilik (bawaan sampai LB-13) |
|---|---|---|---|
| `DIUNDANG` | akun AKTIF ∧ zona acuan = zona grup ∧ tidak punya grup hidup di slot itu ∧ belum peserta grup itu | ya | samaran |
| `BEDA_ZONA` (F2-04) | zona acuan ada dan ≠ zona grup | tidak | **jumlah saja** ("{n} beda zona") |
| `BELUM_BISA` | akun DIBEKUKAN, atau sudah punya grup hidup di slot itu (U-03), atau zona acuan tidak diketahui | tidak | **jumlah saja** ("{n} belum bisa diundang saat ini") |

**Zona acuan anggota** = zona dari keikutsertaan terakhir akun itu: `grup.zona_id` dari `peserta_grup` terbaru (`bergabung_pada`) atau `pesanan_individu.zona_id` terbaru, mana yang lebih baru (riwayat belanja). Server tidak menyimpan zona pilihan pengguna (hanya `localStorage` web, RC-4). Penggolongan ini hanya petunjuk; **gerbang keras tetap `cekZona` saat anggota bergabung** (LB-05). Bahwa jumlah beda zona dihitung dari riwayat belanja **diungkapkan di teks persetujuan** (§9) dan wajib disebut di Kebijakan Privasi (R-03).

**Respons 201/200:** `{ hasil: "BARU" | "SUDAH_ADA", grup: KonteksBelanja (T-022a), pathLink, undangan: { diundang: [samaran], bedaZona: n, belumBisa: n } }`. UI langsung membuka lembar bagikan R9 dengan link grup (T-024 §2).

### 6.4 WF-4 Pemilik keluar / pemilik dihapus (A-4, K-33, GR-04)

Pewaris = anggota `SETUJU` dengan akun **AKTIF**, urut `disetujui_pada` naik, lalu `akun_id` (pola K-33; GR-04: hanya akun AKTIF).

Prosedur (di bawah `lingkaran` FOR UPDATE yang sudah dipegang; **tidak ada kunci baris `anggota_lingkaran` sebelum langkah 2**):
1. Baca daftar kandidat dengan `SELECT` biasa (tanpa `FOR UPDATE`), urut seperti di atas.
2. Untuk kandidat berikutnya: `SELECT status FROM akun WHERE id = kandidat FOR SHARE` (boleh menunggu transaksi hapus akun kandidat). **Setelah kunci didapat**, baca ulang `akun.status` dan baris `anggota_lingkaran(L, kandidat)` dengan pernyataan baru (READ COMMITTED melihat commit terbaru). Bukan AKTIF atau baris sudah hilang → kandidat berikutnya.
3. Kandidat sah → `pemilik_akun_id = kandidat`; `DELETE` baris anggota kandidat; `nama` tetap; grup & undangan yang sudah ada **tidak berubah** (grup punya host sendiri); `log_audit LINGKARAN_PEMILIK_PINDAH`; pewaris melihat banner in-app "Kamu sekarang pemilik Lingkaran {nama}" (tanpa WA).
4. Kandidat habis → `DELETE lingkaran` (cascade anggota). Grup ULANG yang masih berjalan tetap berjalan; undangan `TERKIRIM` tetap bisa diterima selama grup mengumpulkan.

Alasan urutan: transaksi hapus akun kandidat memegang `akun` (UPDATE) lalu menghapus baris `anggota_lingkaran` miliknya. Bila WF-4 mengunci baris anggota lebih dulu lalu menunggu `akun`, keduanya saling menunggu. Dengan langkah 1–2, WF-4 hanya menunggu `akun`, dan hapus akun tidak menunggu apa pun yang dipegang WF-4. Diuji LB-I-36.

Pemilik **dibekukan** (bukan dihapus): kepemilikan **tidak** pindah. Lingkaran tetap ada, tetapi "Belanja Bareng lagi" ditolak (WF-3.4). Anggota tetap bisa keluar (LB-07).

### 6.5 WF-5 Menerima / menolak undangan (T-075b)

- **Terima** = `POST /api/grup/:kode/gabung { tujuan }` (T-022a, **aturannya tidak diubah**). Tambahan di transaksi gabung yang sama, di posisi daun setelah `peserta_grup`: bila ada `undangan_grup(grup, akun sesi)` `TERKIRIM` → `DITERIMA`. Gabung gagal → undangan tetap `TERKIRIM`. Gabung tanpa undangan berperilaku persis seperti sebelumnya (regresi LB-I-35).
- **Tolak** = `POST /api/undangan/:id/tolak` → `DITOLAK` (idempoten). Hanya menolak undangan ini, bukan keluar dari lingkaran. Host tidak diberi tahu.
- Tolak setelah sudah bergabung → 409 `UNDANGAN_SUDAH_DITERIMA`. Tolak undangan kedaluwarsa → 200 tanpa perubahan.

### 6.6 Pohon cabang wajib

| ID | Kasus | Saat simpan / setuju | Saat "Belanja Bareng lagi" | Saat terima undangan | Terlihat |
|---|---|---|---|---|---|
| **H-B01** | Anggota keluar | baris dihapus; undangan TERKIRIM dari L → DIBATALKAN (transaksi sama) | tidak dihitung; tidak diundang | undangan DIBATALKAN tidak tampil; link grup tetap bisa dipakai seperti link biasa | pemilik: jumlah berkurang, tanpa nama |
| **H-B02** | Anggota dihapus (K-35) | trigger §3.6: anggota & undangan dihapus di transaksi `anonimkan_akun` | tidak ada baris | — | pemilik: jumlah berkurang |
| **H-B03** | Akun dibekukan | "Ya"/simpan → 403 `AKUN_DIBEKUKAN`; baris lama tetap | anggota beku → `BELUM_BISA` (jumlah); pemilik beku → 403 | gabung → 403 `AKUN_DIBEKUKAN` (T-022a) | akun beku: GET tetap boleh (pola C16-01), keluar boleh, mutasi lain 403 |
| **H-B04** | Beda zona | — | anggota: `BEDA_ZONA`, tidak diundang, pemilik hanya melihat jumlah; pemilik zona lain → 409 `LINGKARAN_BEDA_ZONA` | zona acuan keliru → gabung 403 `ZONA_BERBEDA` → UI "Grup ini untuk zona lain" | — |
| **H-B05** | Host/pemilik dihapus | `anonimkan_akun` mengunci lingkaran miliknya, trigger memindahkan ke pewaris AKTIF / menghapus lingkaran (§6.4) | pewaris bisa menekan "Belanja Bareng lagi" | undangan grup lama tetap sah selama grup mengumpulkan (lihat A6: host grup yang dihapus **tidak** dipindah otomatis hari ini) | pewaris: banner pemilik baru |
| **H-B06** | Slot penuh / tutup / tidak ada slot | — | slot penuh, tertutup, terlalu dekat cut-off, slot dengan grup pemilik, dan slot yang mencapai batas ULANG dilewati; habis → 409 `TIDAK_ADA_SLOT`; slot dipilih penuh → 409 `SLOT_PENUH`; slot tertutup/lewat batas di antara pemilihan dan `buatGrup` → galat T-022a, rollback | slot penuh **setelah** grup dibuat tidak menghalangi gabung; tagihan nanti 409 `SLOT_PENUH` (CD-06) → host boleh pindah slot (O-09) | "Jadwal kirim terdekat sudah penuh. Pilih jadwal lain." |
| **H-B07** | Batas laju / batas teknis | 429 (ember GR-03) / 409 `LINGKARAN_PENUH` / `BATAS_LINGKARAN_AKUN` / 503 env kosong | 429 (ember buat grup GR-03 bersama) / 409 `BATAS_ULANG_SLOT` / 503 | ember GR-03 gabung yang ada | hitung mundur dari `Retry-After` |
| **H-B08** | Undangan ganda / ketuk ganda | "Ya" ganda idempoten; simpan ganda idempoten | ketuk ganda/dua tab (dengan atau tanpa `slotKirimId`) → langkah 3 mengembalikan grup yang sama (200 `SUDAH_ADA`); UK `(grup_id, akun_id)` mencegah dua undangan untuk satu akun; satu akun dari dua lingkaran berbeda bisa menerima dua undangan dari dua grup di slot sama → hanya satu yang bisa diterima (U-03) | sudah peserta → "Buka grup"; gabung kedua 409 `SUDAH_ANGGOTA` | kartu undangan lain di slot sama: "Kamu sudah ikut grup lain di jadwal ini" |
| H-B09 | Persetujuan dicabut setelah undangan dibuat | undangan → DIBATALKAN | — | — | (task SK-05) worker memeriksa ulang status undangan sebelum kirim |
| H-B10 | Kebijakan Privasi versi baru (F-23) | "Ya" → 403 `BELUM_SETUJU_SK` → H-08 lalu kembali | pemilik → 403 → H-08 | gabung → H-08 (T-017) | keanggotaan lama tetap; LB-08 |
| H-B11 | Grup sumber/ULANG batal sebelum berhasil | tawaran tidak muncul | grup BATAL tetap dihitung di batas ULANG per slot; tidak lagi "masih mengumpulkan" sehingga langkah 3 tidak mengembalikannya | undangan → kedaluwarsa saat baca | "Undangan ini sudah tidak berlaku" |
| H-B12 | Flag dimatikan saat ada data | rute 404 `FITUR_NONAKTIF`; data tetap; trigger hapus akun **tetap aktif** | — | undangan tidak tampil; link grup tetap berfungsi | pintu masuk hilang |
| H-B13 | Kunci DB | 503 `LINGKARAN_SIBUK` + `Retry-After` (55P03, 57014; 40P01 sebagai jaring pengaman) | sama; rollback penuh | sama dengan T-022a | "Sedang ramai, coba lagi" |
| H-B14 | Pewaris sedang dihapus saat pemilik keluar | — | — | — | WF-4 menunggu `akun` pewaris, membaca ulang, lalu memilih kandidat berikutnya; tanpa deadlock (LB-I-36) |

---

## 7. API

Semua rute di bawah hook `AutentikasiPembeli` (T-016). Mutasi wajib cookie sesi + token CSRF + `Content-Type: application/json` + cek Origin/`Sec-Fetch-Site` (`pembeli/asal-mutasi.ts`). Semua respons `Cache-Control: no-store`. Body ketat: field tak dikenal (mis. `akunId`, `pemilikAkunId`, `status`) → 400 `INPUT_TIDAK_VALID`. **`akunId` hanya dari sesi.** Log akses menyamarkan segmen `:kode`, `:id` (`/api/lingkaran/[id]`).

### 7.1 Rute

| Metode & path | Task | Body | Sukses | Galat utama |
|---|---|---|---|---|
| `GET /api/lingkaran` | 075a | — | 200 `{ dimiliki[], anggota[], ditolak[] }`, tiap item `{ id, nama, samaranPemilik, jumlahAnggota, peranSaya }` | 404 `FITUR_NONAKTIF` |
| `GET /api/lingkaran/tawaran` | 075a | — | 200 `{ tawaran[] { lingkaranId, nama, samaranPemilik, jumlahAnggota } }` | — |
| `GET /api/lingkaran/:id` | 075a | — | pemilik/anggota: 200 `{ id, nama, peranSaya, pemilik { samaran }, anggota[] { samaran }, jumlahAnggota, bisaBelanjaLagi, alasanTidakBisa? }`; **calon (tawaran atau `DITOLAK`)**: 200 `{ id, nama, peranSaya: "CALON", pemilik { samaran }, jumlahAnggota }` tanpa daftar anggota | 404 (tidak ada = tidak berhak) |
| `POST /api/grup/:kode/lingkaran` | 075a | `{ nama? }` | 201 / 200 idempoten `{ lingkaran }` | 404, 403 `BUKAN_HOST`/`AKUN_DIBEKUKAN`/`BELUM_SETUJU_SK`, 409 `GRUP_BELUM_BERHASIL`/`GRUP_SUDAH_TERTAUT`/`BATAS_LINGKARAN_AKUN`/`PERLU_SETUJU_KEBIJAKAN_BARU`, 422 `NAMA_TIDAK_VALID`, 503 `LINGKARAN_BELUM_SIAP` |
| `PATCH /api/lingkaran/:id` | 075a | `{ nama: string \| null }` (null = bawaan) | 200 | 404, 403 `BUKAN_PEMILIK`/`AKUN_DIBEKUKAN`, 422 |
| `POST /api/lingkaran/:id/persetujuan` | 075a | `{ setuju: boolean, sumber: "HALAMAN_GRUP" \| "STATUS_PESANAN" \| "PENGATURAN" }` | 200 `{ statusSaya, jumlahAnggota }` | 404, 403 `AKUN_DIBEKUKAN`/`BELUM_SETUJU_SK`, 409 `LINGKARAN_PENUH`/`BATAS_LINGKARAN_AKUN`/`PEMILIK_TIDAK_BISA_GABUNG`/`PERLU_SETUJU_KEBIJAKAN_BARU`, 503 |
| `POST /api/lingkaran/:id/keluar` | 075a | `{}` | 200 `{ keluar: true, pemilikDipindah: boolean, lingkaranDihapus: boolean }` | 404. Akun beku **tetap boleh** keluar (hak penarikan persetujuan UU PDP) |
| `POST /api/lingkaran/:id/belanja-lagi` | 075b | `{ tujuan, slotKirimId? }` | 201 `BARU` / 200 `SUDAH_ADA` (§6.3) | §6.3 + semua galat `POST /api/grup` |
| `GET /api/undangan` | 075b | — | 200 `{ undangan[] { id, lingkaran { nama, samaranPemilik } \| null, grup { kode, pathLink, slot, jamTutup }, keadaan: "BARU" \| "DITERIMA" \| "KEDALUWARSA" \| "BENTROK_SLOT" } }` | — |
| `POST /api/undangan/:id/tolak` | 075b | `{}` | 200 | 404, 409 `UNDANGAN_SUDAH_DITERIMA` |
| `POST /api/grup/:kode/gabung` | 075b | (tetap) | (tetap) + undangan → `DITERIMA` | (tetap) |

`sumber` hanya label tampilan. Server memvalidasi syarat tawaran tanpa memercayai `sumber`.

### 7.2 Aturan auth, CSRF, IDOR

1. **IDOR (M10, CWE-639):** setiap query `lingkaran` memakai predikat akses `pemilik_akun_id = sesi OR EXISTS anggota(SETUJU/DITOLAK, sesi) OR tawaran-berlaku(sesi)`. Gagal → 404 lewat **jalur kode dan objek galat yang sama** dengan id yang tidak ada (body dan header identik; tidak ada 403 yang membedakan "ada tetapi bukan milikmu"). Pengecualian: anggota/calon yang sah meminta aksi pemilik → 403 `BUKAN_PEMILIK`.
2. `undangan_grup`: selalu `WHERE id = :id AND akun_id = sesi`. Selain itu → 404.
3. Tes lintas akun wajib per rute (T-044; LB-I-46..51).
4. **Enumerasi:** rute ber-`:id` memakai jatah enumerasi T-022a (404 dihitung, dikembalikan bila bukan 404) dengan ember yang sama dengan `:kode`.
5. **CSRF:** mutasi tanpa token valid → 403 `CSRF_TIDAK_VALID`; klien web mengambil ulang token **sekali** (pola T-024 `api.ts`).
6. Akun DIBEKUKAN boleh GET dan `keluar`. Mutasi lain → 403 `AKUN_DIBEKUKAN`. Akun DIHAPUS: sesi sudah dicabut (trigger 0029) → 401.
7. Admin tidak punya rute ke lingkaran di T-075 (LB-12).

### 7.3 Batas laju (tanpa angka baru)

| Ember (GR-03, sudah diputuskan) | Rute lingkaran yang ikut |
|---|---|
| `GRUP_BATAS_PERMINTAAN_AKUN_PER_MENIT`, `GRUP_BATAS_PERMINTAAN_IP_PER_MENIT` | semua rute §7.1 |
| `GRUP_BATAS_ENUMERASI_AKUN/IP_PER_MENIT` | rute ber-`:id` / `:kode` |
| `GRUP_BATAS_BUAT_AKUN_PER_JAM` | `belanja-lagi` (ember sama dengan `POST /api/grup`) |

Limiter GR-03 ada di **memori per proses** (`apps/api/src/grup/batas.ts`). Batas yang harus tepat (`LINGKARAN_MAKS_*`) karena itu **dihitung di DB di bawah kunci `lingkaran`**.

---

## 8. WhatsApp (F2-03, N-01, N-04, N-13)

**Di T-075 hanya gerbang G1 yang dibangun, dan hasilnya selalu "log saja".** Pengiriman nyata dipindah ke task **"Prasyarat WA marketing SK-05"** (§18).

| # | Gerbang | Task | Bila gagal |
|---|---|---|---|
| G1 | `wa.template.lingkaran_undangan_disetujui = true` **dan** task SK-05 sudah ter-merge | T-075b (cek), SK-05 (mengaktifkan) | **Hanya log**: tidak ada baris outbox; log terstruktur `lingkaran_wa_dilewati alasan=TEMPLATE_BELUM_DISETUJUI grupId jumlah` (tanpa id akun) + metrik `lingkaran_wa_dilewati_total`. Di T-075 jalur ini selalu dipakai |
| G2 | Penerima golongan `DIUNDANG` | SK-05 | tidak ada outbox |
| G3 | Outbox `jenis='WA'`, `akun_id` = penerima (kolom), `kritis=false`, kunci `wa:lingkaran_undangan:undangan:{undangan_id}:{akun_id}`, basi = `batasGabung` grup. **Payload** `{ template: "lingkaran_undangan", akunId, ref: { jenis: "undangan", id }, parameter: { lingkaranId, grupId } }`. **Tidak ada kolom kategori di outbox**: kategori (`MARKETING`) diambil worker dari `KATALOG_TEMPLATE_WA` lalu ditulis ke `pesan_wa.kategori` | SK-05 | — |
| G4 | Worker: akun AKTIF → opt-in WA (N-13) → `promo_wa = true` (SK-05) → jendela marketing & maks per 7 hari (N-04) → `wa_tidak_tersedia` → basi → **undangan masih `TERKIRIM`** (H-B09) | SK-05 | `KEDALUWARSA` + alasan yang ada (`TANPA_OPTIN`, `OPT_OUT`, `BASI`, …) |

**Template usulan** (diajukan ke Meta oleh manusia, kategori **MARKETING**, bahasa `id`):

| Kode | Nama | Parameter isi (body) | Parameter tombol URL | Teks usulan |
|---|---|---|---|---|
| WA-42 | `lingkaran_undangan_v1` | body `{{1}}` = nama lingkaran (disanitasi §5.3; kosong → "Belanja Bareng"), body `{{2}}` = jam tutup WIB | tombol URL `https://{DOMAIN}/g/{{1}}` dengan **parameter tombol `{{1}}` tersendiri** = kode grup (penomoran Meta terpisah dari body) + balas cepat "Berhenti promo" | "Lingkaran Belanja {{1}} membuka Belanja Bareng baru di NEKAT. Grup tutup pukul {{2}} WIB. Lihat undangannya di aplikasi." |

Tanpa nominal harga, tanpa samaran atau nama orang, dan tanpa daftar barang (T-010 §1.1). Tombol URL menunggu domain (#6). `WA_MODE=log` di dev/CI (status `pesan_wa = LOG`) berbeda dengan G1 "log saja" (tidak ada outbox sama sekali).

Fallback selalu tersedia: kotak Undangan in-app dan lembar bagikan host (link `/g/{kode}`, dikirim host lewat WhatsApp miliknya sendiri).

---

## 9. UI (untuk T-076; rinci visual oleh UX Architect / UI Designer)

| Layar / komponen | Keadaan | Tampilan |
|---|---|---|
| **H-05 grup** — kartu "Simpan sebagai Lingkaran" | host ∧ status berhasil ∧ belum tertaut | tombol + isian nama opsional (placeholder nama bawaan) |
| | sudah tersimpan | "Tersimpan di Lingkaran {nama} · {n} anggota" + "Buka lingkaran" |
| | status lain / bukan host / flag mati | tidak dirender |
| **Ajakan gabung** (H-05 & H-11 status pesanan) | ada tawaran | "Gabung Lingkaran {nama}?" + **teks persetujuan** (di bawah) + **Ya / Tidak** (sama menonjol, tidak ada pilihan bawaan) |
| | 403 `BELUM_SETUJU_SK` / 409 kebijakan baru | ke H-08 lalu kembali |
| | 409 penuh / batas | pesan netral, ajakan disembunyikan |
| **Pengaturan → Lingkaran** `/lingkaran` | memuat / kosong / galat / offline | skeleton / "Belum ada lingkaran" / pesan + Coba lagi / "Gagal terhubung…" |
| | ada data | bagian "Lingkaranku" (dimiliki), "Aku anggota", "Pernah kamu tolak" (tombol "Gabung", tampilan calon) |
| **Detail** `/lingkaran/:id` | pemilik | nama (ubah), daftar samaran (huruf awal di avatar, R5), jumlah, **"Belanja Bareng lagi"**, "Keluar" (konfirmasi menyebut perpindahan pemilik) |
| | anggota | nama, daftar samaran, "Keluar dari lingkaran" |
| | calon / `DITOLAK` | nama, samaran pemilik, jumlah anggota, teks persetujuan + "Gabung" |
| | pemilik beku | tombol nonaktif + "Akunmu sedang dibekukan, hubungi CS" |
| | 404 | "Lingkaran tidak ditemukan" (sama untuk semua sebab) |
| **Lembar "Belanja Bareng lagi"** | pilih tujuan | pemilih cara kirim (pola `PilihDropPoint`/alamat) + slot terdekat (pratinjau dari `GET /api/grup/slot-kirim`) |
| | mengirim | tombol `aria-disabled` + "Membuat grup…" (server tetap idempoten) |
| | sukses (`BARU`/`SUDAH_ADA`) | ringkasan "{a} diundang · {b} beda zona · {c} belum bisa diundang" (angka saja untuk b dan c) lalu **lembar bagikan R9** (T-024 §2). `SUDAH_ADA` menambah keterangan "Grup dari lingkaran ini sudah ada" |
| | 409 `TIDAK_ADA_SLOT` / `SLOT_PENUH` / `SLOT_DITUTUP` / `SLOT_TERLALU_DEKAT_CUTOFF` / `BATAS_ULANG_SLOT` / `LINGKARAN_BEDA_ZONA` / `LINGKARAN_KOSONG` | pesan khusus + aksi (pilih jadwal lain / tutup) |
| | 429 / 503 | hitung mundur `Retry-After` / "Sedang ramai" |
| **Kotak Undangan** `/undangan` (badge di navigasi) | BARU | kartu: nama lingkaran, samaran pemilik, slot, jam tutup, **"Lihat grup"** (→ H-05 `/g/{kode}`) + "Tolak" |
| | DITERIMA | "Kamu sudah ikut" + "Buka grup" |
| | KEDALUWARSA | abu-abu, "Undangan ini sudah tidak berlaku" |
| | BENTROK_SLOT | "Kamu sudah ikut grup lain di jadwal ini" |
| | kosong | "Belum ada undangan" |

**Teks persetujuan (wajib, R-03; finalisasi kata oleh UX Architect + hukum, isi tidak boleh dikurangi):**
> Kalau kamu bergabung, {samaran pemilik} bisa mengundangmu lagi ke Belanja Bareng berikutnya. Anggota lain hanya melihat nama samaranmu, tanpa nomor HP, alamat, atau isi belanjaanmu. Saat mengundang, pemilik melihat **jumlah** anggota yang berada di zona lain, yang kami hitung dari zona belanja terakhirmu, tanpa menyebut nama. Kamu bisa keluar kapan saja dari Pengaturan → Lingkaran.

Aksesibilitas (pola T-024): lembar = `<dialog>` modal dengan fokus pertama ke tombol utama, Esc menutup, fokus kembali ke pemicu. Hasil aksi diumumkan lewat `role="status"`. Teks tidak memuat angka bisnis.

---

## 10. Handoff contracts

**Rute → `LayananGrup.belanjaLagi` (apps/api)**
- Payload: `{ akunId (sesi), lingkaranId, tujuan, slotKirimId | null, sekarang }`. Layanan menambahkan snapshot katalog, `konfigGrup`, dan batas lingkaran dari env, lalu menyusun `KonteksBelanja` dari hasil repo (sama dengan `buatGrup`).
- Sukses: `{ hasil: "BARU" | "SUDAH_ADA", konteks: KonteksBelanja, undangan: { diundang: string[], bedaZona: number, belumBisa: number } }`.
- Gagal: `GalatLingkaran | GalatGrup { kode }`. Retryable hanya 55P03/57014/40P01 (503).
- Timeout: `statement_timeout`/`lock_timeout` DB yang sama dengan T-022a → 503.

**Repo `buatGrup(tx, m)` (refactor T-075b)**: inti tanpa membuka transaksi; `buatGrup(m)` lama menjadi pembungkus `db.transaction(tx => buatGrup(tx, m))`. Perilaku & urutan kunci `POST /api/grup` tidak berubah (regresi: tes T-022a yang ada wajib lulus tanpa diubah).

**Repo → outbox** (task SK-05): bentuk G3 di §8.

**`anonimkan_akun` → trigger → tabel lingkaran**: in-DB. Gagal = rollback hapus akun dengan galat tercatat (nama galat saja).

---

## 11. Cleanup inventory

| Sumber daya | Dibuat di | Dibersihkan oleh | Cara |
|---|---|---|---|
| `lingkaran` | WF-1 | pemilik keluar tanpa pewaris / hapus akun tanpa pewaris | DELETE (cascade anggota; SET NULL di tautan & undangan) |
| `anggota_lingkaran` SETUJU | WF-2 Ya | keluar / hapus akun / lingkaran dihapus / jadi pemilik (WF-4) | DELETE |
| `anggota_lingkaran` DITOLAK | WF-2 Tidak | hapus akun / lingkaran dihapus / pengguna memilih Gabung | DELETE / UPDATE ke SETUJU |
| `grup` + peserta host (ULANG) | WF-3.8 | gagal di langkah 9–12 → rollback; setelah commit mengikuti siklus grup biasa | transaksi |
| `grup_lingkaran` | WF-1/3 | tidak dihapus (metrik); `lingkaran_id` NULL bila lingkaran hilang | SET NULL |
| `undangan_grup` | WF-3.10 | keluar (DIBATALKAN), hapus akun (DELETE), kedaluwarsa (dihitung saat baca) | — |
| outbox WA-42 | task SK-05 | worker (`KEDALUWARSA`/`TERKIRIM`) | T-010 |

Retensi `grup_lingkaran` dan `undangan_grup` final untuk akun yang masih aktif → LB-09.

---

## 12. Butuh keputusan

Butir baru dari spec ini. Status awal semuanya **TERBUKA**. Rekomendasi agen dipakai sebagai perilaku bawaan kode yang gagal tertutup sampai diputuskan. Agen tidak mengubah `project-specs/`. Butir-butir ini dipindahkan manusia ke `keputusan-terbuka.md`.

| # | Pertanyaan | Pemilik | Rekomendasi / bawaan kode | Jenis |
|---|---|---|---|---|
| LB-01 | **Usulan perubahan F2-33** (yang sudah diputuskan: env): pindahkan batas teknis lingkaran ke tabel `konfigurasi` agar bisa diubah tanpa deploy? | Joseph | Bawaan kode **mengikuti F2-33 (env)**. Perubahan hanya bila Joseph menyetujui usulan ini | non-angka (usulan) |
| LB-02 | **Angka** `LINGKARAN_MAKS_ANGGOTA`, `LINGKARAN_MAKS_PER_AKUN`, `LINGKARAN_MAKS_ULANG_PER_SLOT` | Joseph (+ Randy) | — (kosong → fitur terkait tidak tersedia) | **angka — TERBUKA** |
| LB-03 | Bukti persetujuan disimpan hanya di baris anggota (hilang saat keluar/hapus), `log_audit` tanpa id akun. Cukup untuk UU PDP? | Randy (+ hukum) | Ya, sesuai F2-05 "tanpa jejak". Bila hukum meminta bukti tersimpan: tabel bukti terpisah dengan masa simpan dari hukum | non-angka |
| LB-04 | Keluar = baris dihapus, sehingga akun bisa ditawari lagi bila ikut grup lingkaran itu yang berhasil. Atau keluar = otomatis "jangan tawari lagi"? | Randy | Hapus total (F2-05). Yang tidak mau ditawari memilih "Tidak" | non-angka |
| LB-05 | Zona acuan anggota = zona keikutsertaan terakhir (grup/pesanan individu). Diterima? | Randy | Ya. Petunjuk saja; gerbang keras tetap `cekZona`; diungkapkan di teks persetujuan | non-angka |
| LB-06 | Pemilik yang pindah zona: "Belanja Bareng lagi" ditolak `LINGKARAN_BEDA_ZONA`, atau lingkaran ikut pindah zona? | Randy | Ditolak (gagal tertutup) | non-angka |
| LB-07 | Pemilik dibekukan lama: perlukah kepemilikan pindah otomatis setelah N hari? | Randy | Tidak pindah. Bila ya, N = **angka pemilik** | non-angka (+ angka bila ya) |
| LB-08 | Kebijakan Privasi versi baru (F-23): keanggotaan tetap atau perlu persetujuan ulang khusus lingkaran? | Randy (+ hukum) | Tetap. Setiap aksi tetap lewat gerbang F-23 + §5.4 | non-angka |
| LB-09 | Retensi `undangan_grup` final dan `grup_lingkaran` | Randy (+ hukum) | Ikut retensi transaksi grup (T-004 §6.3) | non-angka |
| LB-10 | Siapa boleh menyimpan grup sebagai lingkaran: host saja (A-1) atau juga anggota? | Randy | Host saja | non-angka |
| LB-11 | Pemilik mengundang lingkaran ke grup yang **sudah ada** | Randy | Tidak di T-075; slot itu dilewati otomatis | non-angka |
| LB-12 | Admin/CS melihat lingkaran | Randy + Joseph | Tidak ada akses isi; hanya view agregat | non-angka |
| LB-13 | Pemilik melihat samaran anggota yang "Beda zona" (bacaan harfiah F2-04) atau hanya jumlah? | Randy (+ hukum) | **Bawaan: jumlah saja** (memberi petunjuk perpindahan tetangga). Per samaran hanya setelah diputuskan dan teks persetujuan + Kebijakan Privasi diperbarui | non-angka |
| LB-14 | Teks template WA-42 + kategori MARKETING + opt-in promo (`promo_wa`, SK-05) | Randy (+ Growth) | Dikerjakan task "Prasyarat WA marketing SK-05"; ajukan WA-42 setelah domain (#6) | non-angka |
| LB-15 | Pewaris kepemilikan: `disetujui_pada` terawal di antara anggota AKTIF; tanpa anggota AKTIF → lingkaran dihapus (analog GR-04) | Randy | Seperti tertulis | non-angka |
| LB-16 | Celah yang sudah ada (A6): `anonimkan_akun` tidak menjalankan K-33/GR-04, sehingga grup yang host-nya dihapus saat masih mengumpulkan tetap ber-host akun DIHAPUS | Joseph (+ Randy) | Di luar T-074/T-075; buka task perbaikan Fase 1 (pindahkan host/batalkan grup di `anonimkan_akun` atau tolak hapus akun selama ada grup hidup) | non-angka |

**Tindakan luar:** teks Kebijakan Privasi versi Fase 2 yang menyebut Lingkaran dan hitungan zona dari riwayat belanja (konsultan hukum), persetujuan template WA-42 di Meta, domain (#6).

---

## 13. Nilai yang harus diisi (ringkas)

| Nilai | Tempat | Pemilik | Status |
|---|---|---|---|
| `LINGKARAN_MAKS_ANGGOTA` | env (F2-33) | Joseph (+ Randy) | kosong → gagal tertutup |
| `LINGKARAN_MAKS_PER_AKUN` | env | Joseph (+ Randy) | kosong → gagal tertutup |
| `LINGKARAN_MAKS_ULANG_PER_SLOT` | env | Joseph (+ Randy) | kosong → gagal tertutup |
| `lingkaran.kebijakan_privasi_versi_min` (versi, bukan angka bisnis) | konfigurasi | Randy + hukum | kosong / tidak cocok dokumen → gagal tertutup |
| N hari LB-07 (hanya bila "ya") | — | Randy | — |

Batas laju memakai nilai GR-03 yang sudah diputuskan. Batas WA marketing memakai N-04.

---

## 14. Temuan terhadap kode

| # | Temuan | Severity | Penyelesaian |
|---|---|---|---|
| RC-1 | `akun_notifikasi` tidak punya `promo_wa` walaupun T-010 §3.5 menyebutnya; opt-in promo (SK-05) belum dibangun | High | Task "Prasyarat WA marketing SK-05" (§18). T-075 tidak bergantung padanya (G1 log saja) |
| RC-2 | `evaluasiKirimWa` tidak punya cabang `MARKETING` (jendela 09–19, maks per 7 hari, `promo_wa`) | High | Task SK-05 |
| RC-3 | Tabel `template_wa` (status Meta) tidak ada | Medium | Flag manual `wa.template.lingkaran_undangan_disetujui` (G1) |
| RC-4 | Server tidak menyimpan zona pilihan pengguna (hanya `localStorage` web) | Medium | Zona acuan §6.3.1 + LB-05 |
| RC-5 | Limiter GR-03 di memori per proses | Medium | Batas lingkaran dihitung di DB (§7.3) |
| RC-6 | (v0.1) Trigger hapus akun berlawanan urutan kunci dengan WF-3 | Medium | **Diselesaikan v0.2**: `anonimkan_akun` mengunci `lingkaran` sebelum `akun` (§3.6) |
| RC-7 | `peserta_grup.ref_pengundang_akun_id` (F-22) tidak dipakai lingkaran | Low | Atribusi lewat `grup_lingkaran`/`undangan_grup` |
| RC-8 | Outbox tidak punya kolom kategori; kategori dari `KATALOG_TEMPLATE_WA`, penerima dari `outbox.akun_id` atau `payload.akunId` (`repo/outbox-wa.ts`) | Info | Bentuk G3 di §8 mengikuti kode |
| RC-9 | `anonimkan_akun` tidak menjalankan K-33/GR-04 untuk grup hidup (lihat A6) | Medium (celah lama) | LB-16 |

---

## 15. Skenario uji

Lapisan: **U** = unit domain (`packages/domain/src/lingkaran/*.test.ts`), **I** = integrasi PG16 repo + HTTP (`*.int.test.ts`), **E** = E2E Playwright (data palsu, `WA_MODE=log`, Codespaces DV-01). Setiap cabang §6.6 punya minimal satu tes. Kolom Task = task yang wajib menulis tes itu.

### 15.1 Unit

| ID | Task | Skenario | Hasil |
|---|---|---|---|
| LB-U-01 | 075a | Sanitasi nama: trim, buang baris baru/tab, 0/41 karakter, URL, deret 6 angka, emoji | valid / `NAMA_TIDAK_VALID`; 1 & 40 karakter lolos |
| LB-U-02 | 075a | Nama bawaan dari samaran pemilik (nama kosong → "Lingkaran Anggota") | sesuai `namaSamaran` |
| LB-U-03 | 075a | Kelayakan tawaran: status grup ×; status peserta ×; pemilik; sudah SETUJU/DITOLAK; akun beku | tabel kebenaran §5.2 |
| LB-U-04 | 075b | Penggolongan §6.3.1 + keluaran pemilik: samaran hanya untuk DIUNDANG; BEDA_ZONA & BELUM_BISA hanya angka | sesuai |
| LB-U-05 | 075b | Zona acuan: peserta grup vs pesanan individu terbaru, seri waktu | yang terbaru; seri → id terbesar |
| LB-U-06 | 075b | Pemilihan slot: urut cut-off; lewati tertutup / terlalu dekat cut-off / penuh / U-03 / batas ULANG; tanpa kandidat | slot benar / `TIDAK_ADA_SLOT` |
| LB-U-07 | 075a | Urutan pewaris: `disetujui_pada`, seri `akun_id`; abaikan beku; kosong | pewaris / hapus |
| LB-U-08 | 075a | Env batas kosong / 0 / negatif / pecahan / teks | gagal tertutup (`LINGKARAN_BELUM_SIAP`) |
| LB-U-09 | 075b | Keadaan undangan saat baca: BARU / KEDALUWARSA (tagihan terbit, BATAL, lewat batasGabung) / BENTROK_SLOT | sesuai |
| LB-U-10 | 075b | G1: flag mati atau SK-05 belum ada → keputusan "log saja", tanpa outbox | sesuai |
| LB-U-11 | 075a | Pemetaan galat → HTTP (tabel §7.1) termasuk 40P01 → 503 | lengkap |
| LB-U-12 | 075a | Gerbang versi §5.4: `D_akun.berlaku_mulai` <, =, > `D_min`; teks versi "lebih besar" tetapi tanggal lebih awal → ditolak; kunci tidak cocok dokumen mana pun → gagal tertutup | sesuai |
| LB-U-13 | 075b | Cek idempotensi WF-3: grup ULANG L yang host hidupnya saat ini = pemanggil, masih mengumpulkan di slot lain → `SUDAH_ADA`; grup BATAL / tagihan terbit / host sudah pindah (K-33) → tidak | sesuai |

### 15.2 Integrasi (PG16 + HTTP)

| ID | Task | Skenario | Hasil |
|---|---|---|---|
| LB-I-01 | 075a | Simpan dari grup HARGA_TERKUNCI oleh host | 201; 1 lingkaran, 0 anggota, `grup_lingkaran(SIMPAN)` |
| LB-I-02 | 075a | Simpan dari DIBUKA/AKTIF/TAGIHAN_TERBIT/BATAL/GAGAL/LANJUT_SATUAN | 409 `GRUP_BELUM_BERHASIL` |
| LB-I-03 | 075a | Simpan oleh anggota bukan host / bukan peserta | 403 `BUKAN_HOST` / 404 |
| LB-I-04 | 075a | Simpan dua kali dan dua permintaan paralel | 201 lalu 200 idempoten; tepat 1 baris |
| LB-I-05 | 075a | **Tidak ada baris anggota sebelum "Ya"** (kriteria Fase 2 §2.2.1) | `anggota_lingkaran` kosong setelah simpan & setelah peserta membuka halaman |
| LB-I-06 | 075a | "Ya" → SETUJU dengan `dokumen_legal_id` = `D_akun`; "Ya" kedua idempoten | 200; 1 baris |
| LB-I-07 | 075a | "Tidak" → DITOLAK; tawaran hilang; Gabung dari Pengaturan → SETUJU | sesuai |
| LB-I-08 | 075a | Pemilik mengirim "Ya" ke lingkarannya sendiri | 409 `PEMILIK_TIDAK_BISA_GABUNG`; tidak ada baris anggota |
| LB-I-09 | 075a | "Ya" tanpa memenuhi tawaran (akun luar menebak id) | 404 |
| LB-I-10 | 075a | `LINGKARAN_MAKS_ANGGOTA` tercapai; dua "Ya" paralel di kursi terakhir | satu 200, satu 409 `LINGKARAN_PENUH` |
| LB-I-11 | 075a | `LINGKARAN_MAKS_PER_AKUN` tercapai (dimiliki + anggota) | 409 `BATAS_LINGKARAN_AKUN` |
| LB-I-12 | 075a | Env `LINGKARAN_MAKS_ANGGOTA` / `LINGKARAN_MAKS_PER_AKUN` kosong / tidak sah | 503 `LINGKARAN_BELUM_SIAP` di simpan & persetujuan |
| LB-I-13 | 075a | Gerbang versi dengan `dokumen_legal` nyata: akun menyetujui versi lebih lama / sama / lebih baru dari `D_min`; kunci menunjuk versi tak ada; F-23 berubah | 409 / 200 / 200 / 503 / 403 `BELUM_SETUJU_SK` |
| LB-I-14 | 075a | **H-B01** keluar: baris dihapus, undangan TERKIRIM → DIBATALKAN, satu transaksi; pemilik hanya melihat jumlah | sesuai |
| LB-I-15 | 075a | Pemilik keluar: pewaris AKTIF terawal, baris pewaris dihapus, nama bawaan berubah | sesuai |
| LB-I-16 | 075a | Pemilik keluar tanpa anggota / semua anggota beku | lingkaran dihapus; `grup_lingkaran.lingkaran_id` NULL |
| LB-I-17 | 075a | Pengguna `DITOLAK` membuka `GET /api/lingkaran/:id` | 200 tampilan calon: tanpa `anggota[]`, `peranSaya: CALON` |
| LB-I-18 | 075b | Belanja Bareng lagi sukses: grup baru di slot terdekat zona, `grup_lingkaran(ULANG)`, undangan untuk DIUNDANG saja; respons lewat `LayananGrup` berisi `KonteksBelanja` lengkap | 201 |
| LB-I-19 | 075b | **H-B04** anggota beda zona; pemilik tujuan zona lain | jumlah `bedaZona` tanpa samaran, tanpa undangan; 409 `LINGKARAN_BEDA_ZONA` |
| LB-I-20 | 075b | **H-B03** anggota beku → `belumBisa` (jumlah); pemilik beku → 403; anggota beku keluar → 200 | sesuai |
| LB-I-21 | 075b | **H-B06** slot terdekat penuh (CD-06) → slot berikut; semua penuh/tertutup → `TIDAK_ADA_SLOT`; `slotKirimId` penuh → `SLOT_PENUH` | sesuai |
| LB-I-22 | 075b | Belanja-lagi vs slot ditutup / cut-off: job tutup slot (T-023) atau jam melewati `batasGabung` di antara pemilihan slot dan `buatGrup` (penghalang tes di antara langkah 7 dan 8) | 409 `SLOT_DITUTUP` / `SLOT_TERLALU_DEKAT_CUTOFF`; tanpa grup, tautan, atau undangan |
| LB-I-23 | 075b | U-03: pemilik sudah punya grup di slot terdekat → dilewati; anggota punya grup di slot → `belumBisa` | sesuai |
| LB-I-24 | 075b | **H-B08** ketuk ganda / dua permintaan paralel **tanpa `slotKirimId`**, termasuk saat slot terdekat berubah di antara keduanya | 1 grup; respons kedua 200 `SUDAH_ADA` dengan grup yang sama; undangan tidak dobel |
| LB-I-25 | 075b | **H-B07** `LINGKARAN_MAKS_ULANG_PER_SLOT`: buat → host keluar (grup BATAL) → buat lagi sampai batas | slot itu dilewati / 409 `BATAS_ULANG_SLOT` bila dipilih (BATAL ikut dihitung) |
| LB-I-26 | 075b | Ember GR-03 buat grup dipakai bersama `POST /api/grup` | campuran keduanya → 429 pada batas yang sama |
| LB-I-27 | 075b | Galat T-022a di langkah 8 (S&K) | rollback penuh |
| LB-I-28 | 075b | Terima undangan lewat gabung → DITERIMA di transaksi gabung; gabung gagal (zona) → tetap TERKIRIM | sesuai |
| LB-I-29 | 075b | Tolak undangan; tolak setelah diterima; tolak kedaluwarsa | 200 / 409 `UNDANGAN_SUDAH_DITERIMA` / 200 tanpa perubahan |
| LB-I-30 | 075b | Dua lingkaran mengundang akun sama ke dua grup di slot sama | dua undangan; terima kedua → 409 `SUDAH_PUNYA_GRUP_DI_SLOT`; GET menandai BENTROK_SLOT |
| LB-I-31 | 075b | Undangan kedaluwarsa saat baca (tagihan terbit, BATAL, lewat batas) | `keadaan: KEDALUWARSA` |
| LB-I-32 | 075a | **H-B02** `anonimkan_akun()` untuk anggota: baris anggota & undangan terhapus di transaksi yang sama; hak cukup (peran `retensi` memanggil fungsi) | sesuai; tidak ada galat izin |
| LB-I-33 | 075a | **H-B05** `anonimkan_akun()` untuk pemilik: pindah ke pewaris / lingkaran dihapus; `log_audit` tanpa id akun | sesuai |
| LB-I-34 | 075a | Trigger gagal (simulasi constraint) → hapus akun ikut rollback | status akun tetap |
| LB-I-35 | 075b | **Regresi T-022a gabung**: seluruh tes `grup.int.test.ts` dan repo grup yang ada lulus tanpa diubah; gabung tanpa undangan tidak menulis apa pun ke `undangan_grup`; urutan kunci gabung tidak berubah | lulus |
| LB-I-36 | 075a | **Balapan pewaris (H-B14)**: transaksi T1 = `anonimkan_akun(pewaris)` sudah meng-UPDATE akun (belum commit); T2 = pemilik keluar. T2 menunggu `akun` pewaris FOR SHARE; T1 commit; T2 membaca ulang → kandidat berikutnya (atau hapus lingkaran). Juga urutan sebaliknya (T2 lebih dulu memegang `akun` FOR SHARE) | tidak ada 40P01; pemilik akhir = anggota AKTIF yang benar; tidak ada pemilik berstatus DIHAPUS |
| LB-I-37 | 075a | Pemilik dihapus saat ada lingkaran M yang sedang dipindahkan kepadanya (WF-4 lain memegang `akun` FOR SHARE) | `anonimkan_akun` menunggu, lalu trigger memindahkan/ menghapus M; tanpa deadlock |
| LB-I-38 | 075b | **Tidak ada deadlock**: `anonimkan_akun(pemilik)` dan `belanja-lagi` oleh pemilik yang sama dijalankan paralel berulang (≥ 100 putaran dengan penghalang) | 0 kejadian 40P01; hasil selalu salah satu: (a) grup dibuat lalu lingkaran pindah/dihapus, atau (b) belanja-lagi 404 karena lingkaran sudah tidak dimiliki |
| LB-I-39 | 075b | G1 (T-075): tidak ada outbox untuk undangan, ada log `lingkaran_wa_dilewati` tanpa id akun/HP | sesuai |
| LB-I-40 | 075a | Flag mati: semua rute 404 `FITUR_NONAKTIF`; trigger hapus akun tetap jalan | sesuai |
| LB-I-41 | 075a | Log: pino pada persetujuan/keluar tidak pernah memuat `akunId` dan `lingkaranId` di baris yang sama; `log_audit` tanpa id akun; tidak ada nama lingkaran/HP di log mana pun | pemindaian log tes |
| LB-I-42 | 075a | Anggota bukan pemilik memanggil PATCH / belanja-lagi (075b) | 403 `BUKAN_PEMILIK` |
| LB-I-43 | 075a | Respons tidak memuat id akun, HP, alamat, isi keranjang (skema respons ketat + pemindaian) | lolos |
| LB-I-44 | 075a | `laporan_ro` hanya bisa membaca `v_lingkaran_ringkas`; `SELECT` pada `lingkaran`/`anggota_lingkaran`/`grup_lingkaran`/`undangan_grup` → `permission denied`; view tidak memuat kolom id akun | sesuai |
| LB-I-45 | 075a | Enumerasi id: 404 berulang menghabiskan ember yang sama dengan `:kode` | 429 setelah batas GR-03 |
| LB-I-46 | 075a | **IDOR** akun B: GET/PATCH/persetujuan/keluar lingkaran milik A (bukan anggota/calon) | 404 identik (body & header) dengan id acak |
| LB-I-47 | 075b | IDOR belanja-lagi lingkaran milik A oleh akun luar | 404 identik |
| LB-I-48 | 075b | IDOR undangan: GET/tolak undangan akun lain | 404 |
| LB-I-49 | 075a | Body ketat: `akunId`, `pemilikAkunId`, `status`, `lingkaranId` di body | 400 |
| LB-I-50 | 075a | CSRF: tanpa token / token salah / Origin asing / `Sec-Fetch-Site: cross-site` / bukan JSON | 403 / 403 / 403 / 403 / 415 |
| LB-I-51 | 075a | Calon (tawaran) membuka detail | tampilan calon, tanpa daftar anggota |
| LB-I-52 | 075a | **`anonimkan_akun` vs jalur T-075a**: hapus akun X paralel berulang (≥ 100 putaran dengan penghalang) dengan (i) "Ya" X ke lingkaran Y, (ii) X keluar dari lingkaran Y, (iii) pemilik Y keluar dengan X sebagai pewaris (WF-4), (iv) X sebagai pemilik keluar | 0 kejadian 40P01; keadaan akhir konsisten (tidak ada baris anggota atau pemilik berstatus DIHAPUS) |
| LB-I-53 | 075a | **Dua hapus akun paralel saling terkait (N1)**: A pemilik L1 + anggota L2, B pemilik L2 + anggota L1; `anonimkan_akun(A)` dan `anonimkan_akun(B)` paralel berulang | 0 kejadian 40P01 (advisory menserialkan); setelah keduanya: L1 dan L2 dihapus atau pindah ke anggota AKTIF lain; tidak ada referensi ke A/B |
| LB-I-54 | 075b | **Undangan vs hapus akun (N2)**: penghalang tes membuat WF-3 berhenti setelah membaca calon dan sebelum mengunci akun; `anonimkan_akun(p)` berjalan (dua urutan: hapus commit lebih dulu / WF-3 memegang FOR SHARE lebih dulu) | tidak pernah ada `undangan_grup` untuk p setelah keduanya commit; 0 kejadian 40P01; p tidak terhitung `diundang` bila hapus lebih dulu |
| LB-I-55 | 075b | Env `LINGKARAN_MAKS_ULANG_PER_SLOT` kosong / tidak sah | belanja-lagi 503 `LINGKARAN_BELUM_SIAP`; tanpa grup |

### 15.3 E2E (Playwright, T-076)

| ID | Skenario | Hasil |
|---|---|---|
| LB-E-01 | Grup 3 akun sampai HARGA_TERKUNCI (fixture) → host simpan → anggota A "Ya", anggota B "Tidak" | lingkaran 1 anggota; B tidak melihat ajakan lagi |
| LB-E-02 | Host "Belanja Bareng lagi" → lembar bagikan dengan link `/g/{kode}` baru → A melihat kotak Undangan → Terima → H-05 → ikut grup | A peserta grup baru |
| LB-E-03 | A keluar dari Pengaturan → host melihat jumlah turun tanpa nama; undangan A hilang | sesuai |
| LB-E-04 | Anggota beda zona (fixture zona acuan lain) | ringkasan menampilkan "1 beda zona" tanpa samaran; tidak ada undangan |
| LB-E-05 | Slot terdekat penuh / tidak ada slot | pesan "Jadwal kirim terdekat sudah penuh…" / "Belum ada jadwal…" |
| LB-E-06 | Ketuk ganda "Belanja Bareng lagi" **tanpa memilih slot** (klik cepat + jaringan lambat) | satu grup; ketukan kedua menampilkan grup yang sama |
| LB-E-07 | Kebijakan Privasi versi baru → "Ya" diarahkan ke H-08 lalu kembali ke ajakan | sesuai |
| LB-E-08 | Akun beku membuka lingkaran | bisa membaca, tombol aksi nonaktif dengan pesan CS, keluar tetap bisa |
| LB-E-09 | Flag mati | tidak ada pintu masuk di H-05, Pengaturan, navigasi |
| LB-E-10 | Pemilik dihapus (fixture `anonimkan_akun`) → pewaris membuka lingkaran | banner pemilik baru, tombol "Belanja Bareng lagi" tersedia |
| LB-E-11 | Aksesibilitas: fokus lembar, Esc, `role="status"`, Ya/Tidak dengan keyboard | lolos axe + cek manual Evidence Collector |
| LB-E-12 | Privasi tampilan: DOM halaman lingkaran & undangan tidak memuat nomor HP / alamat fixture; teks persetujuan memuat kalimat hitungan zona | lolos |
| LB-E-13 | Pengguna yang pernah menolak membuka lingkaran dari "Pernah kamu tolak" | tampilan calon tanpa daftar anggota; "Gabung" berhasil |

---

## 16. Asumsi

| # | Asumsi | Diverifikasi | Risiko bila salah |
|---|---|---|---|
| A1 | Satu-satunya jalur yang menandai `DIHAPUS` adalah `anonimkan_akun()` | **Ya** (28 Des): `grep` migrasi 0002–0036, `packages/db/src`, `apps` | Jalur baru tanpa kunci `lingkaran` lebih dulu → kemungkinan 40P01 (jaring pengaman 503) dan wajib mengikuti `pembayaran.md` §3 butir 5 |
| A2 | `buatGrup` bisa dipecah menjadi inti `(tx, …)` tanpa mengubah urutan kuncinya | Belum (kini membuka transaksi sendiri) | Refactor T-075b; regresi LB-I-35 |
| A3 | Kapasitas CD-06 bisa dihitung untuk pemilihan slot tanpa kunci advisory kapasitas | Belum | Slot dianggap tidak penuh padahal penuh; gerbang keras tetap di penerbitan tagihan |
| A4 | Pengguna memahami samaran huruf awal + `***` | Belum (UX Researcher) | Ganti tampilan |
| A5 | Meta menerima WA-42 sebagai MARKETING dengan teks tanpa nominal | Belum | Teks `_v2` |
| A6 | Host grup yang dihapus ditangani K-33/GR-04 | **Diverifikasi: TIDAK.** `anonimkan_akun` (0002) hanya meng-NULL-kan PII akun, alamat, dan jejak IP persetujuan, lalu menandai `DIHAPUS`; tidak menyentuh `grup`/`peserta_grup`. Repo grup tidak punya kait hapus akun. **Celah yang sudah ada** sebelum Fase 2 | Grup hidup dengan host DIHAPUS tidak bisa menerbitkan tagihan oleh host; tercatat LB-16 / RC-9, di luar cakupan T-075 |

## 17. Log audit spec vs kode

| Tanggal | Temuan | Tindakan |
|---|---|---|
| 2026-12-28 | v0.1: spec awal dari PRD T-073 dan kode `main` + branch T-073 | RC-1..RC-7; LB-01..LB-15 |
| 2026-12-28 | v0.2: verdict Reality Checker "PERLU PERBAIKAN" | (1) cek idempotensi dipindah tepat setelah `lingkaran FOR UPDATE`, sebelum pilih slot, slot mana pun; (2) `anonimkan_akun` mengunci lingkaran sebelum `akun`, urutan `lingkaran → akun` di semua jalur, prosedur pewaris tanpa kunci baris anggota; (3) batas = env (F2-33), LB-01 jadi usulan; (4) gerbang versi berdasarkan `berlaku_mulai`; (5) "beda zona" jumlah saja + pengungkapan di teks persetujuan; (6) T-075 dipecah 075a/075b + task SK-05; opsional: outbox tanpa kategori + `akunId` di payload, lewat `LayananGrup`, advisory `lingkaran-slot` dihapus, posisi kunci di `pembayaran.md`, tampilan calon untuk DITOLAK, IDOR "jalur kode sama", aturan log, parameter tombol WA-42 terpisah, tes baru, A6 diverifikasi (celah lama, LB-16) |
| 2026-12-28 | v0.3: putaran 2 (N1, N2) | N1: advisory global `anonimkan_akun` sebelum langkah (a), tes LB-I-53; N2: WF-3 langkah 10 mengunci akun calon penerima FOR SHARE urut id + baca ulang AKTIF, tes LB-I-54; `grup_lingkaran.dibuat_oleh_akun_id` dihapus (idempotensi = host hidup saat ini); LB-I-38 pindah ke T-075b, LB-I-52 untuk T-075a; LB-I-12 dipecah (LB-I-55) |
| 2026-12-29 | Implementasi T-075b (catatan penyimpangan, tanpa mengubah aturan) | (1) `GET /api/undangan`: `lingkaran` bernilai `null` bila lingkaran sudah dihapus (tautan SET NULL); undangan tetap tampil & bisa dipakai selama grup mengumpulkan. (2) Metrik `lingkaran_wa_dilewati_total` (§8 G1) **belum dibangun** karena API belum punya infrastruktur metrik; hitungan diturunkan dari log terstruktur `lingkaran_wa_dilewati` (alasan, grupId, jumlah). (3) `POST /api/undangan/:id/tolak` menjawab `{ ditolak: true }`. (4) WF-3: pra-cek akses tanpa kunci sebelum `lingkaran FOR UPDATE` (akun luar/anggota tidak mengambil kunci), cek ulang di bawah kunci tetap dilakukan |

---

## 18. Pembagian task implementasi

| Task | Isi | Tergantung | Tes wajib |
|---|---|---|---|
| **T-075a** — Skema & keanggotaan lingkaran | Migrasi §3 (4 tabel, view `v_lingkaran_ringkas`, hak), `CREATE OR REPLACE anonimkan_akun` + trigger §3.6, posisi kunci lingkaran di `docs/flow/pembayaran.md` §3 butir 5, env §4, gerbang versi §5.4, rute `GET /api/lingkaran`, `GET /api/lingkaran/tawaran`, `GET /api/lingkaran/:id`, `POST /api/grup/:kode/lingkaran`, `PATCH`, `persetujuan`, `keluar` (WF-1, WF-2, WF-4) | T-074 | LB-U kolom 075a, LB-I kolom 075a (termasuk LB-I-36, LB-I-37, LB-I-52, LB-I-53) |
| **T-075b** — Belanja Bareng lagi & undangan | Refactor `buatGrup(tx)`, `LayananGrup.belanjaLagi`, rute `belanja-lagi`, `GET /api/undangan`, `tolak`, kait `DITERIMA` di gabung, G1 log saja (WF-3, WF-5) | T-075a | LB-U & LB-I kolom 075b, LB-I-35 (regresi), LB-I-38, LB-I-54, LB-I-55 |
| **T-076** — UI + E2E | §9, LB-E-01..13 | T-075b | LB-E |
| **Prasyarat WA marketing SK-05** (ID diberi Project Manager Senior) | Kolom `promo_wa` (+ sumber, waktu) di `akun_notifikasi` (RC-1), toggle "Info promo" di Pengaturan (SK-05), cabang `MARKETING` di `evaluasiKirimWa` (RC-2: `promo_wa`, jendela, maks per 7 hari), entri WA-42 di `KATALOG_TEMPLATE_WA`, gerbang G2–G4 untuk undangan lingkaran, cek ulang status undangan di worker | T-075b; persetujuan Meta untuk menyalakan G1 | Uji evaluator marketing, outbox G3 (payload `akunId`, tanpa kategori), H-B09 |
