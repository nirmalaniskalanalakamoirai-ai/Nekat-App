# T-041 — Job laporan harian ke owner (J-16)

| Atribut | Nilai |
|---|---|
| Task | T-041, branch `task/T-041-laporan-harian` (dari `origin/main` dcb80a3 + merge `task/T-038-import-csv` 9512a22; putaran review: merge `origin/main` 7886ca2 setelah #61 di-merge) |
| Penyusun | Analytics Reporter + Automation Governance Architect (squad Harga & bisnis, pemilik: Efan; teknis: Joseph) |
| Status | Lulus Code Review & Security Audit; putaran perbaikan ringan 21 Des (§8) |
| Sumber wajib | CLAUDE.md (KPI: grup tercapai, repeat rate, biaya kirim/order); `keputusan-terbuka.md` N-09, N-11, N-08, N-13, PK-14, O-13, K-44; T-010 §1.6 (WA-30), §2.1 (J-16), §4.1–§4.3, §5, §6 NG-19, §7 HANDOFF T-041, TC-NJ-24/33/34/41; T-035 (pengirim WA); T-039/T-040 (pola izin + TOTP ulang); `docs/flow/ongkir-slot.md` §2.1 (`penanggungan_ongkir`), `docs/flow/group-order.md` G4/G12/G13 |
| Keputusan baru | LH-01–LH-10 di `project-specs/keputusan-terbuka.md` |
| Migrasi | `0020_laporan_harian_t041.sql` (expand-only; `when` 1797000000000) |

Tidak ada angka bisnis, target, atau ambang KPI di kode/seed. Laporan hanya mencatat angka; tidak ada status "baik/buruk".

## 1. Urutan merge

**Update 21 Des:** #61 sudah di `main` (3eb379b); branch ini memuat merge `origin/main`, jadi 0019 → 0020 berurutan tanpa syarat tambahan.

Riwayat: PR #61 (T-038, migrasi **0019**) belum ada di `main` saat branch ini dibuat (`git ls-remote`: `task/T-038-import-csv` = 9512a22). Pagar jurnal migrasi (idx berurutan, `when` naik ketat) mewajibkan 0019 ada sebelum 0020, sehingga branch ini **memuat merge `origin/task/T-038-import-csv`** (pola T-037 ← T-040). **Merge PR T-041 SETELAH #61.** Bila #61 berubah lagi sebelum merge, branch ini perlu merge ulang dari `main`.

## 2. Alur

```
06.07 WIB (cron "7 6 * * *", tz Asia/Jakarta, missed: once; antrean singleton, 300 dtk · 3×)
  J-16 laporan-harian  → tanggal = kemarin WIB (atau data.tanggal untuk run manual)
    SATU transaksi:
      pg_advisory_xact_lock('laporan:{tanggal}') → laporan sudah ada? → selesai (idempoten)
      penerima = konfigurasi laporan.penerima_admin  (kosong → admin AKTIF berperan owner)
      agregat dalam SATU pernyataan SQL (snapshot konsisten) → domain susunLaporanHarian
      INSERT laporan_harian(tanggal, hitungan, nominal, penerima_wa)
      INSERT outbox WA-30 per penerima: kunci wa:admin_laporan_harian:laporan:{YYYYMMDD}:{admin_id}
  wa-kirim (T-035) → template admin: nomor dari tabel admin, jam tenang → terkirim 07.00 WIB
Panel /admin/laporan → hitungan tanpa TOTP; angka uang = laporan.keuangan + TOTP ulang; CSV aman
```

Run manual (`data.tanggal`) dan repo menolak tanggal **hari ini atau sesudahnya (WIB)**: hari berjalan belum selesai dan snapshot tidak bisa diubah. `laporan.penerima_admin` maksimal **50** id (lebih → tidak sah, tanpa WA + alert); id dicocokkan dengan `id = ANY($1::uuid[])` (satu parameter). Job didaftarkan walau `WA_MODE` kosong (laporan tetap ada di panel; outbox dikirim saat pengirim aktif). Penerima 0 → log alert `LAPORAN_TANPA_PENERIMA` (NG-19).

## 3. Definisi metrik (tanggal WIB D = [00.00, 24.00) WIB, server UTC)

Semua hitungan bilangan bulat ≥ 0. Rasio = basis poin (1 bp = 0,01%), BigInt, dibulatkan ke bawah, **kosong (null) bila penyebut 0**. Rupiah = BigInt, disimpan sebagai string desimal. Angka "snapshot" = keadaan saat laporan disusun (06.07 WIB D+1), bukan saat D.

### 3.1 Grup

| Metrik | Definisi |
|---|---|
| `grup.dibuka` | grup dengan `dibuat_pada` ∈ D |
| `grup.ditutup` (WA "grup tutup") | kohort grup yang `slot_kirim.cut_off_pada` ∈ D (slot grup saat ini; grup yang dipindah F-21 ikut slot barunya) |
| `grup.tercapai` | kohort dengan status saat ini HARGA_TERKUNCI / DIPROSES / SELESAI |
| `grup.lanjutSatuan`, `ditahan` | kohort berstatus LANJUT_SATUAN / DITAHAN |
| `grup.batal` + `batalPerAlasan` | kohort BATAL / GAGAL, per `alasan_status` (kode; kosong/tidak sah → `TANPA_ALASAN`) |
| `grup.belumDievaluasi` | kohort masih DIBUKA/AKTIF/TAGIHAN_TERBIT/CUT_OFF (cut-off tertinggal) |
| `grup.tingkatTercapaiBp` | tercapai ÷ ditutup |
| `grup.pesertaGrupTercapai` | peserta grup tercapai yang statusnya bukan DIKELUARKAN/BATAL/DIREFUND (`STATUS_PESERTA_NONAKTIF`); peserta DANA_DITAHAN, DITOLAK, TIDAK_DIAMBIL tetap dihitung |

**Penyimpangan yang disengaja dari T-010 §4.3** (bagian LH-05): T-010 menyebut "grup dibuat / tagihan terbit / harga terkunci / gagal / batal". "Tagihan terbit" **tidak punya angka sendiri**: TAGIHAN_TERBIT adalah tahap antara (semua grup tercapai melewatinya), dan grup yang masih TAGIHAN_TERBIT saat laporan disusun tercakup `belumDievaluasi`. Angka tagihan yang relevan untuk owner adalah tagihan **lunas** (§3.2).

### 3.2 Pesanan & repeat

| Metrik | Definisi |
|---|---|
| `pesanan.tagihanLunas` | invoice `LUNAS` dengan `lunas_pada` ∈ D (gabungan host = 1 tagihan) |
| `pesanan.pesananLunas` (WA "pesanan") | peserta berbeda yang tercakup tagihan lunas itu (`invoice_peserta`) |
| `pesanan.pembeliUnik` | akun berbeda dari pesanan lunas itu |
| `pesanan.pesananSelesai` | peserta DITERIMA dengan waktu selesai paket ∈ D; waktu selesai = `paket.diterima_pada`, atau `tidak_diambil_pada` (F-28/PK-13: dianggap diterima) |
| `repeat.*` | jendela 30 hari [D−29, D] (T-010 §4.3): `pembeli` = akun dengan ≥ 1 pesanan selesai di jendela; `pembeliBerulang` = akun dengan ≥ 2; `repeatRateBp` = berulang ÷ pembeli |

### 3.3 Uang (hanya `nominal`, panel ber-TOTP)

| Metrik | Definisi |
|---|---|
| `tagihanLunas.totalRp`, `saldoDipakaiRp`, `ongkirDitagihRp`, `subsidiOngkirRp`, `biayaAdminRp` | Σ kolom invoice untuk tagihan lunas D |
| `kreditSaldoRp[jenis]` | Σ `ledger_saldo.jumlah_rp` jenis REFUND, REFUND_ONGKIR, SELISIH_HARGA, SALDO_BALIK, BAYAR_TERLAMBAT dengan `dibuat_pada` ∈ D. Jumlah entrinya (tanpa Rupiah) ada di `hitungan.kreditSaldo` |
| `biayaKirimPerOrder` | **T-070 (LH-03, PK-14, O-13; versi snapshot 2)**: kohort grup tutup D yang tercapai. Biaya kirim = Σ `kuotasi_ongkir.ongkir_rp` yang dipakai tagihan (biaya armada hasil tarif per unit, **tanpa** tambahan ongkir minimum zona AL-02; ongkir ditagih tetap pendapatan, bukan biaya). Per order = ⌊biaya ÷ pesanan lunas⌋ (pembagi LH-03 = peserta berbeda dengan tagihan aktif LUNAS di kohort itu), null bila pembagi 0. Ditambah Σ `penanggungan_ongkir` kohort per alasan. Hitungan (tanpa Rupiah): `pesananLunas`, `grupTercapai`, `grupTanpaKuotasi` (grup tercapai dengan peserta antar rumah lunas tetapi tanpa kuotasi — tagihan terbit sebelum migrasi 0035 → biaya kurang tercatat), jumlah baris penanggungan. Rupiah hanya di `nominal`. Laporan versi 1 tetap `BELUM_TERSEDIA` (snapshot tidak diubah). Biaya armada **aktual** (bukan kuotasi) belum dicatat |

### 3.4 Operasional

| Metrik | Definisi |
|---|---|
| `tinjauanTerbuka[jenis]`, `tinjauanTerbukaTotal` | snapshot `antrean_tinjauan` TERBUKA |
| `grupDitahanTerbuka` | snapshot grup DITAHAN |
| `outboxGagal[jenis]` | snapshot SEMUA baris outbox yang masih `GAGAL` saat laporan disusun (setara tinjauan TERBUKA: yang belum ditangani tetap terhitung setiap hari, bukan hanya yang gagal di D). Mencakup semua jenis: WA, PICKING, `CEK_PEMBAYARAN`, dan `BATAL_PEMBAYARAN_XENDIT` (tagihan Xendit yatim yang gagal ditutup, diproses best-effort oleh J-12) |
| `rekonsiliasi` | baris `rekonsiliasi_harian` D: `SELESAI` (`selesai_pada` terisi) / `BELUM_SELESAI` / `TIDAK_ADA` (J-12 belum menulis, mis. gateway mati). Laporan tidak menunggu (TC-NJ-33) |
| `cekSaldo` | **BELUM_TERSEDIA** (`J14_BELUM_DIBANGUN`): tabel `saldo_cek_harian` J-14 belum ada |

### 3.5 Isi WA-30 (N-11: hitungan + link panel, tanpa uang/PII)

Template `admin_laporan_harian_v1` teks persis T-010 §1.6: "Laporan NEKAT tanggal {{1}} siap: {{2}} grup tutup, {{3}} pesanan, {{4}} butir perlu tindakan. Rincian di panel admin." + tombol URL **statis** "Panel → /admin/laporan". {{1}} = "19 Des 2026", {{2}} = `grup.ditutup`, {{3}} = `pesanan.pesananLunas`, {{4}} = butir. Payload outbox: `{template, adminId, ref:{jenis:"laporan", id:tanggal}, parameter:{tanggal, grupTutup, pesanan, butir}, kritis:false}`; basi +24 jam. Template ada di katalog T-010 → **bukan DRAF**; tetap perlu persetujuan Meta (W-04/N-03) seperti template lain.

### 3.6 Butir perlu tindakan ({{4}})

`tinjauanTerbukaTotal + outboxGagalTotal + (rekonsiliasi ≠ SELESAI ? 1 : 0)`, dengan tinjauan dan outbox GAGAL sama-sama **snapshot yang belum ditangani** (§3.4). Grup DITAHAN sudah tercakup tinjauan `GRUP_DITAHAN`. Definisi ini tafsiran agen (LH-05, diputuskan sesuai default 21 Des).

## 4. Pengirim WA untuk penerima admin

Katalog T-035 hanya untuk akun pembeli. Ditambah `KATALOG_TEMPLATE_WA_ADMIN` (penerima `admin`) dan `definisiTemplateWaPengirim`. Untuk template admin: `akunId` baris outbox diabaikan (diset null sebelum `mulaiKirim`, jadi `pesan_wa.akun_id` selalu NULL); `payload.adminId` → `admin.status` harus AKTIF, nomor dari `admin.nomor_hp_e164` (tidak pernah disimpan/dicatat); **tanpa opt-in pembeli (N-13) dan tanpa batas harian per akun**; jam tenang (template tidak kritis) & basi tetap berlaku (06.07 → terkirim 07.00 WIB); jalur `mulaiKirim`/galat sama (satu kunci = paling banyak satu kirim, SP-03). `pesan_wa.akun_id` = NULL. (LH-04)

## 5. Data & keamanan

- Tabel `laporan_harian(tanggal PK, versi, hitungan jsonb, nominal jsonb, penerima_wa, kirim_ulang_ke, dibuat_pada, diubah_pada)`: CHECK `hitungan.tanggal = tanggal` & versi cocok; trigger menolak DELETE dan perubahan isi (hanya `kirim_ulang_ke` boleh naik); TRUNCATE ditolak; fungsi trigger `SET search_path` (AH-12a).
- Izin baru `laporan.lihat` (owner & admin, LH-01). Nominal: izin lama `laporan.keuangan` (seed: hanya owner) **+ TOTP ulang per tampilan/unduhan** (LH-02). Izin dicek sebelum TOTP (tanpa memakai jatah percobaan).
- API: `GET /api/admin/laporan`, `GET /api/admin/laporan/:tanggal` (tanpa uang); `POST /api/admin/laporan/:tanggal/nominal`, `POST /api/admin/laporan/unduh` (rentang ≤ 366 hari, CSV `barisCsv`/`selCsv` @nekat/shared, CWE-1236). Respons `no-store`. Setiap tampilan nominal & unduhan → `log_admin` (entitas `laporan_harian`).
- Panel menyembunyikan angka uang lagi saat tab tidak terlihat atau tombol "Sembunyikan" ditekan, dan memanggil `mutation.reset()` agar nominal tidak tertinggal di cache React Query.
- `POST …/nominal`: urutan izin `laporan.keuangan` → laporan ada? (404) → TOTP. Tanggal tanpa laporan tidak memakai langkah TOTP sekali pakai.
- Tanpa PII: agregat count/sum; snapshot & payload tidak memuat id akun, nama, nomor.

## 6. Ditunda (tidak dibangun di T-041)

| Butir | Alasan |
|---|---|
| `POST /internal/laporan/{tanggal}/kirim-ulang` (T-010 §4.3, TC-NJ-48) | kolom `kirim_ulang_ke` sudah ada; endpoint + Idempotency-Key + log_audit → task lanjutan (LH-07) |
| `GET /internal/ringkasan-harian/{tanggal}` untuk n8n | n8n opsional (T-010 §5), butuh `N8N_TOKEN_INTERNAL` + allowlist IP (LH-08) |
| ~~Biaya kirim per order, Σ penanggungan ongkir per alasan~~ | dibangun T-070 (§3.3, versi 2). Sisa: biaya armada aktual, `ARMADA_AKTUAL_LEBIH_MAHAL`, `ANTAR_GAGAL`, alert Σ penanggungan per slot > ambang (ambang kosong = tanpa alert, O-13) |
| Hasil J-14 cek saldo | J-14/`saldo_cek_harian` belum dibangun |
| Invoice COD lewat slot (pembayaran.md §10.3) | COD individu belum dibangun (K-31) |
| UI ubah penerima laporan | belum ada panel konfigurasi; isi lewat `konfigurasi` (LH-06) |

## 7. Tes

| Tes | Berkas |
|---|---|
| Unit KPI: batas tengah malam WIB, properti 2.000 instan acak, kabisat, tanggal tanpa data, rasio BigInt, nominal > 2^53, deterministik, CSV aman | `packages/domain/src/laporan/laporan-harian.test.ts` |
| Unit WA-30: katalog, susun (0 sah, tanpa Rupiah), evaluasi admin (jam tenang 06.07 → 07.00), kirim ke nomor admin | `packages/domain/src/notifikasi/pengirim-wa.test.ts` |
| Unit job: cron 06.07 `tz` + `missed: once`, tanggal kemarin, data rusak ditolak | `apps/worker/src/laporan/jobs.test.ts` |
| Integrasi PG16: KPI dari data fiktif, job ganda (5 paralel + ulang) → satu laporan & satu WA, WA tanpa nominal sampai gateway, penerima dari konfigurasi, trigger snapshot, log_admin, izin seed | `apps/worker/src/laporan/laporan.int.test.ts` |
| API izin/TOTP: tanpa izin 403, keuangan tanpa lihat 403, TOTP wajib/salah/dipakai ulang, CSV tanpa/dengan nominal, rentang | `apps/api/src/admin/laporan.test.ts` |
| Format web | `apps/web/src/admin/laporan.test.ts` |

## 8. Putaran perbaikan 21 Des (setelah Code Review & Security Audit LULUS)

1. Nominal: 404 untuk tanggal tanpa laporan diperiksa **sebelum** TOTP (tes: kode yang sama masih diterima sesudahnya).
2. Tes integrasi tagihan gabungan host (3 peserta) + tagihan DIGANTI: `tagihanLunas` 2 < `pesananLunas` 4, total Rupiah tanpa dobel.
3. Outbox GAGAL = snapshot semua yang masih GAGAL (§3.4, §3.6).
4. `laporan.penerima_admin` maks. 50 id + `ANY(uuid[])`.
5. Jalur penerima admin: `akunId` = null sebelum `mulaiKirim` (tes).
6. Run manual & repo menolak tanggal ≥ hari ini (WIB) (tes).
7. Web: `mutation.reset()` saat `visibilitychange` / Sembunyikan.
8. §3.1: "tagihan terbit" sengaja tanpa angka; definisi `pesertaGrupTercapai`; `BATAL_PEMBAYARAN_XENDIT` di `outboxGagal`.
