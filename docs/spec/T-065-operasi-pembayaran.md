# T-065 — Operasi pembayaran admin (keputusan sementara 24 Des 2026)

| Atribut | Nilai |
|---|---|
| Squad | Build & QA (Joseph) — Payments & Billing Engineer |
| Dasar | `project-specs/keputusan.md` §17 (DIPUTUSKAN 2026-12-24, sementara): TT-04, AG-01, AG-02, AG-03, AG-06, C16-01, C16-02; K-58 (21 Des); T-061 (WH-05/K-47) |
| Migrasi | `0026_operasi_pembayaran_t065.sql` (dicadangkan **0029**; ganti nomor saat merge — isi tidak berubah, `when` 1797900000000) |
| Flow | `docs/flow/pembayaran.md` §4.2, §6.2, §8.2, §11 (FP-05, FP-13), §14 (TC-PAY-16b/c) |

Tidak ada angka bisnis. Semua nominal berasal dari DB dan data tinjauan (hasil GET Xendit, bukan payload webhook).

## 1. Tutup tagihan four-eyes (TT-04 / AG-02, K-58)

Untuk tinjauan `NOMINAL_TIDAK_COCOK` atas pembayaran. Admin A mengajukan, admin B (≠ A) memutus.

| Tindakan | Syarat (dicek ulang di bawah kunci saat disetujui) | Efek saat DISETUJUI |
|---|---|---|
| `TERIMA_NOMINAL` | IDR; diterima ≥ `pembayaran.jumlah_rp`; invoice DITERBITKAN; `paid_at ≤ kedaluwarsa_pada`; grup TAGIHAN_TERBIT; semua peserta MENUNGGU_BAYAR (sama dengan I3) | QR/VA MENUNGGU lain → KEDALUWARSA + outbox batal; pembayaran → LUNAS; invoice → LUNAS (`lunas_pada = paid_at`); peserta → LUNAS + `akun_lunas`; kelebihan (boleh 0) → saldo; WA-02 / WA-02i |
| `KEMBALIKAN_KE_SALDO` | IDR | pembayaran → LUNAS_TERLAMBAT; SELURUH nominal diterima → saldo; invoice tetap DITERBITKAN (dilunasi dengan saldo §3, atau kedaluwarsa normal lewat J-01) |

- Kredit saldo lewat `KOREKSI_ADMIN` four-eyes (K-58): `pengajuan_koreksi_saldo` (pengaju = A) + keputusan (pemutus = B) + ledger kunci `koreksi:{id}` di transaksi yang sama. Batas `saldo.koreksi_maks_rp` (bila diisi pemilik) berlaku. Akun pembayar wajib AKTIF bila ada kredit.
- `jumlahDiterimaRp` di form = konfirmasi admin dari dasbor Xendit; wajib sama dengan nominal tinjauan (bukan sumber nominal).
- Mata uang bukan IDR → tidak ada tindakan panel (selesaikan di luar aplikasi, K-58).
- Pagar DB: `pembayaran` NOMINAL_TIDAK_COCOK hanya boleh → LUNAS / LUNAS_TERLAMBAT bila ada `pengajuan_tinjauan` DISETUJUI dengan tindakan yang cocok (trigger `cek_status_akhir_pembayaran`).
- GET/webhook berikutnya yang tetap beda nominal tidak membuka tinjauan baru untuk pembayaran yang sudah diputus.
- Tidak ada WA untuk `KEMBALIKAN_KE_SALDO` (teks WA-15 "masuk setelah batas waktu" tidak cocok; template baru butuh persetujuan Meta).

## 2. Lepas DANA_DITAHAN (AG-03, F-10)

| Sumber tinjauan | Kredit saat DISETUJUI (kunci asli) | Efek lain |
|---|---|---|
| `peserta_grup`, `alasan = GRUP_BATAL` | `REFUND` `refund:{peserta}:GRUP_BATAL:{grup}` = `kredit_tertahan_rp` | peserta DANA_DITAHAN → DIREFUND, `dana_ditahan = false`, `kredit_tertahan_rp = 0` |
| `pembayaran`, `jenis = BAYAR_TERLAMBAT` | `BAYAR_TERLAMBAT` `bayar_terlambat:{pembayaran}` | WA-15i (individu, audit O-4 T-061) / WA-15 (grup) |
| `invoice`, `jenis = SALDO_BALIK` | `SALDO_BALIK` `saldo-balik:{invoice}` | — |

Akun pembayar wajib AKTIF saat diajukan DAN saat disetujui (dicek di bawah `akun FOR SHARE`). Sumber lain → hanya dilihat.

## 3. Bayar tagihan dengan saldo (konsekuensi T-061 — rekomendasi agen)

QR lama terbayar terlambat (nominal masuk saldo) sementara tagihan masih aktif → `POST /api/tagihan/:id/bayar-saldo`. Aturan: `docs/flow/pembayaran.md` §4.2 "Bayar dengan saldo". Ringkas: hanya bila ada pembayaran LUNAS_TERLAMBAT, saldo menutup penuh, nominal yang disetujui = sisa bayar, akun AKTIF; ledger `debit-lunas:{invoice_id}`. `cekBolehBayarUlang(k, "SALDO")` tidak diblokir LUNAS_TERLAMBAT; jalur gateway tetap.

## 4. Izin (AG-01) & rute

| Izin | Peran | Rute |
|---|---|---|
| `grup.lihat` | owner, admin | `GET /api/admin/tinjauan/:id/operasi` |
| `tagihan.tutup_ajukan` | owner, admin | `POST /api/admin/tinjauan/:id/tutup-tagihan` |
| `tagihan.tutup_setujui` | owner | `POST /api/admin/tinjauan/:id/tutup-tagihan/putuskan` |
| `dana.lepas_ajukan` | owner, admin | `POST /api/admin/tinjauan/:id/lepas-dana` |
| `dana.lepas_setujui` | owner | `POST /api/admin/tinjauan/:id/lepas-dana/putuskan` |

Rekomendasi agen: pemutus hanya owner (setara `saldo.setujui`, karena memindah uang ke saldo). Peran "operasional senior" (AG-01) belum ada di skema; bila dibuat, izin pemutus bisa ditambahkan ke peran itu lewat migrasi.

Semua mutasi: sesi admin penuh ber-TOTP, CSRF, Origin/Sec-Fetch-Site, alasan 3–500, `versiSebelum` (`antrean_tinjauan.versi`), TOTP ulang sekali pakai (prasyarat dicek sebelum kode dipakai), log_admin (`entitas_jenis = pengajuan_tinjauan`) + log_audit di transaksi yang sama.

## 5. Urutan kunci (§3.5)

- Tutup tagihan disetujui: grup → peserta (urut id) → invoice → pembayaran invoice (urut id) → `antrean_tinjauan` → `pengajuan_tinjauan` → admin (FOR SHARE, urut id) → akun → akun_saldo.
- Lepas dana disetujui: [grup → peserta] → invoice → [pembayaran] → `antrean_tinjauan` → `pengajuan_tinjauan` → admin → akun → akun_saldo.
- Ajukan / tolak: `antrean_tinjauan` → `pengajuan_tinjauan` (tanpa uang).
- Bayar saldo: grup → peserta → invoice → pembayaran → akun → akun_saldo.

## 6. C16-01 / C16-02

- C16-01: `hookAutentikasi(..., { bekuBolehBaca: true })` di rute saldo & tagihan — akun DIBEKUKAN boleh GET; POST tetap 403 `AKUN_DIBEKUKAN`.
- C16-02: trigger `akun_dihapus_cabut_sesi` — akun → DIHAPUS (termasuk lewat `anonimkan_akun()`) mencabut semua sesi akun itu; pembekuan tidak mencabut sesi.

## 7. Di luar cakupan / tindak lanjut

- AG-06 (tampil-penuh HP/alamat per peserta lewat tombol tercatat) terikat daftar antar O-12 (T-040) — tidak dibangun di sini.
- PEMBAYARAN_YATIM: belum ada tindakan panel (pemilik dicari manual, K-58).
- Outbox `BATAL_PEMBAYARAN_XENDIT` dari pelunasan saldo/tutup tagihan diproses rekonsiliasi harian (J-12); QR hidup bisa tetap terbuka sampai itu, uang yang masuk → LUNAS_TERLAMBAT + saldo (§6.3).
- WA konfirmasi untuk pelunasan saldo tidak dikirim (pembeli melihat hasil langsung di layar).
