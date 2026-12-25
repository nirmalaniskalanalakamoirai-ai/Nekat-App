# T-039 — Admin grup & pesanan

| Atribut | Nilai |
|---|---|
| Task | T-039, branch `task/T-039-admin-grup-pesanan` (dari `task/T-033c-ui-checkout`, **merge setelah #56**) |
| Penyusun | Backend Architect (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Sumber wajib | `keputusan.md` F-10, F-13, F-21, K-26, K-29, K-33, K-45, CO-05, CO-09; `keputusan-terbuka.md` CO-*, CK-*, TT-*, O-10, O-12, K-58; `docs/flow/group-order.md` §3 (G7/G8, A6, A11); `docs/flow/ongkir-slot.md` §5.4; `docs/flow/pembayaran.md` §3.5; `docs/spec/T-023-cutoff-grup.md`; `docs/spec/T-010-notifikasi-job.md` J-10, WA-08/16; pola panel T-036/T-031/T-032 |
| Keputusan baru | AG-01–AG-13 di `project-specs/keputusan-terbuka.md` |
| Migrasi | `0016_admin_grup_t039.sql` (expand-only; 0015 dipakai T-035) |

Tidak ada angka bisnis dan tidak ada aturan uang baru. Semua uang bergerak lewat fungsi domain/ledger T-021/T-023 yang sudah ada.

## 1. Lingkup

| Bagian | Berkas |
|---|---|
| Domain: `evaluasiLepasTahan` (G7 = `evaluasiCutoff` untuk grup DITAHAN), `evaluasiBatalDitahan` (G8, aturan refund SAMA dengan G4 lewat `rencanaBatalBerdana`), aturan murni panel (halangan batal slot, slot tujuan, batas tahan F-13, samaran HP, CSV aman, tindakan tinjauan) | `packages/domain/src/grup/cutoff.ts`, `admin-grup.ts`, izin di `admin/akses.ts` |
| Repo: G7 permintaan + pemrosesan, G8 batal, J-10; bacaan panel; batal slot F-21; tutup catatan tinjauan; daftar/ekspor pesanan | `packages/db/src/repo/tahanan-grup.ts`, `admin-grup.ts`; refaktor kecil `cutoff-grup.ts` (`kunciTransaksiGrup`, `terapkanBatalBerdana`, `terapkanKunciHarga(dari)`) |
| Worker: job `grup-lepas-tahan` (G7) dan `grup-ditahan-batas` (J-10), cron tiap menit, `singleton` | `apps/worker/src/cutoff/tahanan.ts`, `worker.ts`, `main.ts` |
| API: rute `/api/admin/grup|slot|tinjauan|pesanan`, TOTP ulang per tindakan | `apps/api/src/admin/rute-grup.ts`, `layanan-auth.ts#verifikasiTotpTindakan` |
| Web: menu Grup, Antrean tinjauan, Slot kirim, Pesanan & tagihan | `apps/web/src/admin/Grup.tsx`, `Tinjauan.tsx`, `Slot.tsx`, `Pesanan.tsx`, `GrupUmum.tsx` |

## 2. Keamanan tindakan

Semua rute mewarisi lapis T-036: sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin/`Sec-Fetch-Site`, JSON, batas laju, header keamanan.

| Rute | Izin | Tambahan |
|---|---|---|
| `GET /grup-opsi`, `/grup`, `/grup/:id`, `/slot`, `/tinjauan` | `grup.lihat` | detail: `pii.lihat` → inisial + HP tersamar (AG-06) |
| `POST /grup/:id/lepas-tahan` (G7) | `grup.lepas_tahan` | alasan, `versiSebelum`, **TOTP ulang** |
| `POST /grup/:id/batalkan` (G8) | `grup.batalkan` | alasan, `versiSebelum`, **TOTP ulang** |
| `POST /slot/:id/batalkan` (F-21) | `slot.batalkan` | alasan, `versiSebelum`, **TOTP ulang**, `abaikanKapasitas` |
| `POST /tinjauan/:id/tutup` | `tinjauan.tangani` | alasan; hanya GRUP_DITAHAN yang grupnya sudah tidak DITAHAN (tanpa uang) |
| `GET /pesanan` | `pesanan.lihat` | tanpa PII |
| `POST /pesanan/ekspor` | `pesanan.ekspor` | CSV tanpa PII (AG-07), maks 5.000 baris, tercatat `log_admin pesanan_ekspor` |

- **TOTP ulang** (`kodeTotp`): jatah percobaan & penguncian sama dengan login; satu langkah TOTP hanya diterima sekali (`terimaLangkahTotp`). Gagal sampai terkunci → semua sesi admin dicabut. Salah → 403 `TOTP_TIDAK_VALID`.
- **Kunci optimistik**: grup/slot `versi` = `diubah_pada` (mikrodetik). Beda → 409.
- **Log**: setiap tindakan menulis `log_admin` (izin, alasan, `ip_hmac`, sebelum/sesudah tanpa PII) dan `log_audit` di transaksi yang sama.

## 3. Grup DITAHAN

### 3.1 G7 lepas tahanan
1. Admin → `ajukanLepasTahan`: `grup` FOR UPDATE, cek versi, status DITAHAN, batas tahan F-13 belum lewat, insert `permintaan_lepas_tahan` (maks satu MENUNGGU per grup, indeks unik parsial) + log.
2. Worker `grup-lepas-tahan`: evaluasi tanpa kunci → InventorySource & engine harga **di luar transaksi** (port SAMA dengan J-05) → satu transaksi berkunci: `grup` → permintaan → `kunciTransaksiGrup` → `evaluasiLepasTahan` ulang.
   - `KUNCI_HARGA` → `terapkanKunciHarga(dari DITAHAN)`: snapshot cut-off, SELISIH/ALOKASI/REFUND_ONGKIR ke ledger, picking, WA; permintaan SELESAI; tinjauan GRUP_DITAHAN SELESAI (penanggung = admin peminta).
   - `DITAHAN` → tetap DITAHAN, `alasan_status` diperbarui; permintaan TIDAK_LOLOS (hasil = alasan).
   - lainnya (mis. akun lunas < 3) → TIDAK_LOLOS; grup tetap DITAHAN (AG-10).
   - stok sementara / data luar berubah → tunda 60 dtk; 5× → GAGAL. Galat transaksi dihitung sama.
   - batas tahan lewat → TIDAK_LOLOS `BATAS_TAHAN_LEWAT`.

### 3.2 G8 batal (admin) dan J-10 batas tahan (F-13)
Satu fungsi `batalkanGrupDitahanDalamTx`: `grup` FOR UPDATE → versi (admin) → status DITAHAN → `kunciTransaksiGrup` → (J-10: batas tahan diperiksa ulang di bawah kunci slot) → `evaluasiBatalDitahan`:
- refund per peserta LUNAS = Σ nilai baris aktifnya (barang, diskon, biaya admin K-26, ongkir K-25, subsidi) ke **pembayar**, kunci `refund:{peserta}:GRUP_BATAL:{grup}` (sama dengan G4; idempoten lintas admin/J-10);
- Σ per invoice **wajib** = `total − sudah kembali`; selain itu `DATA_TIDAK_KONSISTEN` → tidak ada uang bergerak (admin 422; J-10 mencatat sekali `GRUP_DITAHAN_BATAS_TIDAK_KONSISTEN`);
- pembayar beku → `DANA_DITAHAN` + tinjauan (jalur T-023);
- grup BATAL (`DIBATALKAN_ADMIN` / `DITAHAN_KEDALUWARSA`), reservasi DILEPAS, WA-08/08b, permintaan G7 menunggu → TIDAK_LOLOS.
- Pagar ledger T-021 tetap lapis kedua (nominal > dana → ditolak, dites).

J-10: batas = awal slot (WIB) − `slot_kirim.menit_siap_picking` (NULL → awal slot, AG-11). Grup diambil urut batas tahan; grup yang sudah tercatat `GRUP_DITAHAN_BATAS_TIDAK_KONSISTEN` tidak diambil lagi (dicatat sekali, menunggu admin).

WA (putaran 1, setelah merge T-035): WA-08/08b J-10 memakai kode alasan `DITAHAN_KEDALUWARSA` yang dipetakan ke teks tetap "pesanan tidak dapat diproses" (AG-14). WA-09 `waktuKabar` = mulai slot − `menit_siap_picking` bila terisi (`outbox-wa.ts#konteks`, `KonteksWa.batasTahan`).

## 4. Antrean tinjauan

| Jenis | Tindakan di panel |
|---|---|
| GRUP_DITAHAN, grup masih DITAHAN | G7 / G8 (di detail grup) |
| GRUP_DITAHAN, grup sudah tidak DITAHAN | Tutup catatan (tanpa uang) |
| PEMBAYARAN_YATIM, NOMINAL_TIDAK_COCOK, INVOICE_FINAL_BELUM_LUNAS | lihat saja — menunggu K-58/TT-04/TT-08 (AG-02) |
| DANA_DITAHAN | lihat saja — menunggu F-10/A11 (AG-03) |
| Lainnya (katalog/stok/picking) | panel masing-masing |

## 5. Batal slot (F-21, ongkir-slot §5.4)

Satu transaksi: semua `grup` slot asal FOR UPDATE (urut id) → kedua `slot_kirim` FOR UPDATE urut id → baca ulang grup slot asal (grup baru di luar kunci → 409, coba lagi) → halangan (`halanganBatalSlot`: grup sebelum cut-off/O-10, DITAHAN, DIPROSES → 422, AG-08) → slot tujuan (`cekSlotTujuan`: zona sama, DIBUKA, belum mulai) → asal DIBATALKAN → grup HARGA_TERKUNCI dipindah (kapasitas: AG-04) → WA-16 per akun peserta TERKUNCI (`wa:slot_dipindah:grup:{g}:{akun}:{slot_tujuan}`) → log. Tagihan & ledger tidak disentuh (harga tetap). Slot yang sudah DIBATALKAN bisa dipanggil lagi untuk memindahkan sisa grup. Permintaan picking lama: AG-05. Anggota minta batal (`SLOT_BATAL`): AG-09 → dibangun T-067 (batal slot kini juga mencatat `pindah_slot_grup`; lihat `pembayaran.md` catatan T-067).

Urutan kunci ini tidak deadlock dengan transaksi grup (grup → slot FOR SHARE), cut-off/tutup slot (grup-grup → slot), maupun gabung/buat grup (slot FOR SHARE tanpa kunci grup lain) — dites.

## 6. Migrasi 0016 (expand-only)

- `slot_kirim.menit_siap_picking` (NULL, CHECK 0–10080).
- `permintaan_lepas_tahan` + indeks unik MENUNGGU per grup; trigger: status hanya maju, grup/admin/alasan tetap, tanpa DELETE.
- Trigger `slot_status_akhir`: DIBATALKAN tidak bisa hidup lagi.
- Trigger `grup_pindah_slot`: `grup.slot_kirim_id` hanya berubah bila slot asal DIBATALKAN, tujuan DIBUKA zona sama, grup HARGA_TERKUNCI.
- Izin baru + pemetaan owner/admin (AG-01); seed ikut.
- Jurnal: idx 16, `when` 1796600000000 (> 0015 T-035 = 1796500000000). T-035 di-merge ke branch ini (putaran 1).
- Pagar urutan (putaran 1): `periksaJurnalMigrasi` (idx berurutan, `when` naik ketat, tag = idx, setiap .sql ada di jurnal) dijalankan sebelum migrasi dan dites; setelah migrasi `jalankanMigrasi` memastikan setiap `when` jurnal tercatat di `__drizzle_migrations` — terlewat → galat jelas menyebut tag (CLI `migrasi` dan start).

## 7. Tes

| Tes | Berkas | Isi |
|---|---|---|
| Unit domain | `packages/domain/src/grup/cutoff.test.ts`, `admin-grup.test.ts` | G7 = cut-off; G8 refund penuh, dana sebagian kembali → tidak konsisten, properti 300 kasus Σ refund = dana; halangan slot, batas tahan, samaran, CSV anti-formula, tindakan tinjauan |
| Unit worker | `apps/worker/src/cutoff/tahanan.test.ts` | data luar di luar transaksi, tunda/GAGAL, galat dihitung, J-10 per grup |
| Unit API | `apps/api/src/admin/grup.test.ts` | izin terpisah, TOTP ulang + penguncian mencabut sesi, body ketat, 409/503, CSV |
| Integrasi PG16 worker | `apps/worker/src/cutoff/tahanan.int.test.ts` | G8 refund + log + WA; G8 paralel ×8 → sekali; refund tidak melebihi dana (domain & ledger); G7 TIDAK_LOLOS lalu HARGA_TERKUNCI, dua worker → sekali; G7 paralel ×6; batas tahan; J-10 sebelum/sesudah batas + paralel; F-21 pindah/halangan/kapasitas/trigger; F-21 paralel ×4; **deadlock**: batal slot vs J-05 vs gabung serentak 6 putaran → tanpa 40P01 |
| Integrasi PG16 API | `apps/api/src/admin/grup.int.test.ts` | 401/403 CSRF/TOTP salah/TOTP dipakai ulang/tanpa izin; paralel dua admin → 200+409; lepas tahanan 202/409; samaran PII; daftar & ekspor tanpa PII + log; izin ekspor |

Penyesuaian tes lama: probe G6 T-023 kini membatalkan slot dulu sebelum memindah grup (trigger 0016).

## 8. Ditunda

AG-02 (aksi pembayaran yatim/nominal), AG-03 (lepas dana ditahan), AG-05 (picking ulang), AG-06 (kontak penuh), AG-09 (pembeli minta batal SLOT_BATAL), status kirim paket WA-12/13/14 (backlog T-039 "ubah status kirim") menunggu model paket T-040.
