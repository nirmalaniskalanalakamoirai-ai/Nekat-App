# T-033a — Job TTL tagihan (J-01) & alert CUTOFF_TERTAHAN

| Atribut | Nilai |
|---|---|
| Task | T-033a (sub-task, prasyarat rilis T-023), branch `task/T-033a-ttl-tagihan` |
| Basis | `main` @ 31a2dff (memuat #49 T-023, #50 T-031, #51; di-merge tanpa rebase pada putaran perbaikan 3). T-032 (migrasi 0013) belum di-merge: tes gabungan J-01 + promo menyusul setelah T-032 masuk main |
| Penyusun | Payments & Billing Engineer (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Sumber wajib | `project-specs/keputusan.md` K-12, K-47 (terbuka, DEFAULT), F-13, K-29; `docs/flow/pembayaran.md` §3.5, §4.1 I4, §6.2–§6.3, §7, §8.2; `docs/spec/T-010-notifikasi-job.md` §2.1 (WA-03/03s), §4.2 J-01, §4.3 (alert); `docs/spec/T-023-cutoff-grup.md` §1, §8, §10; `docs/spec/T-030-webhook-xendit.md` §3; ledger T-021 (`saldo-balik:{invoice_id}`) |
| Keputusan baru | TT-01–TT-07 di `project-specs/keputusan-terbuka.md` |
| Migrasi | **Tidak ada.** Semua kebutuhan dipenuhi skema yang ada (0000–0011). Nomor 0014 tidak dipakai |

Tidak ada angka bisnis di kode maupun dokumen ini. `invoice.ttl_menit` dan `pembayaran.tenggang_detik` dibaca dari tabel `konfigurasi`. Bila salah satu kosong atau rusak, J-01 gagal tertutup.

## 1. Lingkup

| Bagian | Berkas |
|---|---|
| Domain: konfigurasi (gagal tertutup), keputusan awal, orkestrasi `LayananTtl`, alert `CUTOFF_TERTAHAN`, kunci | `packages/domain/src/pembayaran/ttl.ts` |
| Repo: transaksi kedaluwarsa (urutan kunci global), sapuan, lease `job_run`, grup tertahan, pencatat alert | `packages/db/src/repo/ttl-tagihan.ts` |
| Dipakai ulang dari T-023 (diekspor, tidak diubah perilakunya) | `ambilLeaseJob`, `batalkanGrupKurangLunasDalamTx` di `packages/db/src/repo/cutoff-grup.ts` |
| Dipakai ulang dari T-030 | `LayananKonfirmasi.cek` (GET final → jalur webhook §6.2), `kunciBatalXendit` |
| Dipakai ulang dari T-021 | `kembalikanSaldoInvoice` (SALDO_BALIK), `kunciLedgerBatch` |
| Worker: antrean `tagihan-ttl`, `tagihan-ttl-sapu`, `cutoff-tertahan-alert`; env alert | `apps/worker/src/ttl/jobs.ts`, `config.ts`, `main.ts`, `.env.example` |

**Ditunda**

| Hal | Bergantung | Perilaku sekarang |
|---|---|---|
| Lepas kuota promo | T-032 (branch lain, migrasi 0013) | Tidak ada kode di J-01: kuota promo dilepas trigger 0013 (T-032) di transaksi yang sama saat status invoice → KEDALUWARSA. Port `lepasKuotaDiskon` / `OpsiRepoTtl` putaran awal dihapus (R2) |
| Penjadwalan `startAfter = kedaluwarsa_pada + tenggang` saat tagihan terbit | T-033 (penerbit tagihan) | Sapuan tiap menit menjadi jalur utama. Keterlambatan maksimal ±1 menit + tenggang |
| Filter COD `metode_bayar <> 'COD'` | K-57 (kolom belum ada) | Fase 1 hanya tagihan grup, dan grup tanpa COD (K-31). TODO di `sapuJatuhTempo` |
| Tabel `alert_operasional` + WA-31 ke admin | T-041 | Alert = log terstruktur `{"alert":true,kode,ref,sumber}` level error + baris `log_audit ALERT_{kode}` sebagai dedup (TT-05) |
| Guard bayar ulang setelah LUNAS_TERLAMBAT / peserta DIKELUARKAN | K-47, WH-05 (T-029) | Dikerjakan T-061 (DIPUTUSKAN 2026-12-24 sementara; lihat pembayaran.md §4.2) |
| Alert `JOB_TERLAMBAT` (`job_terlambat_detik > 300`) | T-045 metrik | Belum. `CUTOFF_TERTAHAN` menangkap dampaknya di tingkat grup |

## 2. Alur J-01 per tagihan (`LayananTtl.proses`)

Urutan mengikuti `pembayaran.md` §7.

0. Baca konfigurasi. Bila `invoice.ttl_menit` atau `pembayaran.tenggang_detik` kosong atau rusak, hasilnya `KONFIGURASI_KOSONG`: tanpa GET, tanpa transaksi, dan alert `TTL_KONFIGURASI` sekali per jam WIB. Nilai jsonb berupa teks (mis. `"30"`) ditolak. Repo sengaja membaca `nilai::text` lalu mem-parse-nya sendiri, karena kolom jsonb Drizzle mem-parse ulang string.
1. `ambilLease(ttl:{invoice_id})`, lease 120 dtk. Hasil `null` (dipegang worker lain atau sudah SELESAI) → `LEASE_TIDAK_DIDAPAT`.
2. Ringkasan tanpa kunci (`putuskanPraTtl`) memberi salah satu hasil berikut:
   - bukan DITERBITKAN → `DILEWATI`;
   - `sekarang < kedaluwarsa_pada + tenggang` → `BELUM_WAKTUNYA`;
   - ada pembayaran NOMINAL_TIDAK_COCOK → `TINJAUAN_NOMINAL` (tagihan tetap DITERBITKAN sampai admin memutuskan, K-58);
   - selain itu → periksa semua pembayaran MENUNGGU.
3. Untuk setiap pembayaran MENUNGGU, GET ke gateway di luar transaksi:
   - GET gagal → galat dilempar dan pg-boss mengulang (5×, backoff 30 dtk). Tagihan **tidak** dikedaluwarsakan. Bila sudah ≥ 5 menit lewat batas, kirim alert `TTL_XENDIT` (sekali per tagihan per jam). Sapuan berikutnya mengirim ulang job.
   - Gateway tidak mengenal pembayaran (putaran perbaikan 1, probe P6a). `HasilCekStatus` kini membawa `pasti`:
     - `pasti: true` hanya bila pencarian `reference_id` menjawab 2xx dengan daftar sah tanpa pembayaran ini (adapter `xendit.ts`; GatewayPalsu selalu pasti). Tagihan aman dikedaluwarsakan, dan outbox `BATAL_PEMBAYARAN_XENDIT` berbasis `reference_id` tetap ditulis (`batal-xendit:{pembayaran}:tanpa-ref`, payload `xenditRef: null`). Outbox tanpa ref itu dicari ulang **sekali per run rekonsiliasi harian** J-12 (03.17 WIB), bukan oleh J-01. Bila tagihan muncul belakangan, rekonsiliasi menutupnya; bila sudah PAID, rekonsiliasi menjadwalkan J-13 (→ LUNAS_TERLAMBAT + saldo); bila pencarian lagi-lagi tidak pasti, diulang di run berikutnya (maks. percobaan X-05).
     - **R2 (audit):** `pasti: true` HANYA bila `has_more` bukan `true` DAN setiap item `data` punya `reference_id === pembayaranId`. Daftar 200 yang memuat tagihan lain atau halaman lanjutan = tidak pasti.
     - `pasti: false` (404 GET per `xendit_ref`, endpoint pencarian 404/405) = **tidak tahu**. Diperlakukan sebagai galat sementara: tagihan tidak dikedaluwarsakan, job diulang, lease dilepas, dan alert `TTL_XENDIT` dikirim bila sudah lewat ambang.
     - Pembayaran yang pembuatannya gagal permanen sudah berstatus GAGAL (T-029), jadi tidak termasuk MENUNGGU.
   - Status final (PAID/EXPIRED/FAILED) → `LayananKonfirmasi.cek` (jalur J-13 = jalur webhook §6.2), lalu baca ulang (maks. 3 putaran). Bila PAID dalam TTL, tagihan menjadi LUNAS dan hasilnya `LUNAS_LEWAT_GET`. Bila PAID setelah TTL, pembayaran menjadi LUNAS_TERLAMBAT + BAYAR_TERLAMBAT, dan tagihannya tetap dikedaluwarsakan.
   - Masih menunggu → `kedaluwarsakan` (tutup QR/VA; `xendit_ref` DB atau ref hasil GET). `TIDAK_AKTIF` (status berubah) → baca ulang. Galat lain → lanjut, lalu outbox `BATAL_PEMBAYARAN_XENDIT` (`batal-xendit:{pembayaran}:{ref}`) ditulis di transaksi langkah 4 dan dicoba lagi oleh rekonsiliasi J-12.
4. `repo.kedaluwarsakan` dijalankan sebagai **satu transaksi** (§3).
5. Lease diakhiri. Status `SELESAI` bila tagihan sudah final (`DILEWATI`, `KEDALUWARSA`, `LUNAS_LEWAT_GET`). Hasil lain → `LEPAS` (`lease_sampai = sekarang − 1 ms`), sehingga worker mana pun bisa langsung melanjutkan. Hal yang sama berlaku saat galat.

Sapuan `tagihan-ttl-sapu` (tiap menit, `singleton`) memilih tagihan DITERBITKAN dengan `kedaluwarsa_pada ≤ sekarang − tenggang` yang tidak punya pembayaran NOMINAL_TIDAK_COCOK (indeks `invoice_kedaluwarsa_idx`, maks. 500). Tagihan terpilih dikirim ke `tagihan-ttl` (`stately`, `singletonKey = ttl:{invoice_id}`). Urutannya (R1, pola kursor T-023): tagihan yang belum pernah dicoba lebih dulu, lalu yang percobaan terakhirnya paling lama (`job_run.diubah_pada`). Dengan begitu tagihan yang GET-nya terus gagal tidak memblokir tagihan lain.

Anggaran waktu (R1): total panggilan gateway per eksekusi dibatasi `ANGGARAN_GATEWAY_TTL_MS` (80 dtk, di bawah `expireInSeconds` 120). Bila habis → `PERLU_ULANG` tanpa transaksi; dilanjutkan run berikutnya.

Data rusak (R2): `jumlah_rp` pembayaran yang bukan bilangan bulat aman (mis. > 2^53) → `DATA_TIDAK_KONSISTEN`. Tagihan tidak disentuh (tanpa GET, tanpa transaksi), lease dilepas, alert `TTL_DATA_TIDAK_KONSISTEN` sekali per tagihan (jendela `sekali`). Tanpa migrasi.

Label hasil (R2): `LUNAS_LEWAT_GET` hanya bila J-01 sendiri menjalankan jalur konfirmasi T-030 dan tagihan menjadi LUNAS. LUNAS oleh jalur lain (webhook) → `DILEWATI`. Galat saat mengakhiri lease ditangkap dan dicatat (`TTL_LEASE_GAGAL`); lease habis sendiri dalam 120 dtk.

Koneksi DB (R2, audit): klien pool yang diputus server saat transaksi aktif (`pg_terminate_backend`, restart) tidak lagi menjadi `uncaughtException`. `buatDb` memasang listener `error` per klien saat `connect`; query yang berjalan tetap gagal ke pemanggil (rollback, job diulang). Dites di `packages/db/src/koneksi-putus.int.test.ts`.

Log (R1): baris level error `ALERT` hanya dicetak bila pencatat alert menyatakan **baru** (dedup per jendela). Pengulangan dicetak sebagai warn.

**Putaran perbaikan 3:**

- **Hanya MENUNGGU yang ditutup & dikedaluwarsakan.** Status gateway `LAINNYA` (AUTHORIZED/PENDING dsb.) dan jawaban MENUNGGU dengan `external_id` yang tidak cocok → `GalatGateway("RESPONS_TIDAK_VALID")`: job diulang, alert `TTL_XENDIT` bila lewat ambang.
- **Alert agregat (anti badai).** `PermintaanAlert.jendelaAgregat`: per (kode, ref, jendela) hanya dicatat sebagai rincian di `log_audit ALERT_{kode}` (log warn `alertRinci`). Alert level error dikirim sekali per kode per jam WIB dengan `ref_jenis = global`, `ref_id = kode`, `data.jumlahRef` = jumlah ref saat itu. Berlaku untuk `TTL_XENDIT`, `TTL_DATA_TIDAK_KONSISTEN`, `TTL_EVALUASI_GRUP_GAGAL`, `CUTOFF_TERTAHAN`. `TTL_KONFIGURASI` sudah global (satu ref). Tes: 25 tagihan gagal → 1 alert error, 24 warn, 25 rincian.
- **Loop TIDAK_AKTIF.** Tutup gateway yang terus `TIDAK_AKTIF` padahal GET menunggu (3 putaran per eksekusi) → `PERLU_ULANG` + alert `TTL_XENDIT` (`kodeGalat: TIDAK_AKTIF_BERULANG`) bila sudah lewat ambang 5 menit.
- **Pencarian `reference_id` dengan > 1 item** → ambigu: tidak dipilih, `pasti: false` (adapter).
- **`SET LOCAL lock_timeout`** di transaksi kedaluwarsa, env `TTL_LOCK_TIMEOUT_MS` (100–60000, DEFAULT 5000). SQLSTATE 55P03 → `KUNCI_SIBUK` → `PERLU_ULANG` (lease dilepas, sapuan mengirim ulang), bukan galat data.
- **Pemegang lease** = pemegang proses + id job pg-boss.
- **Galat di savepoint evaluasi grup** → selain `log_audit`, alert `TTL_EVALUASI_GRUP_GAGAL` (agregat).
- **Anggaran waktu** juga diperiksa sebelum `konfirmasi.cek` (GET ulang di jalur T-030).

J-01 hanya didaftarkan bila gateway pembayaran aktif, karena GET wajib dilakukan sebelum mengedaluwarsakan. `cutoff-tertahan-alert` selalu didaftarkan.

## 3. Transaksi kedaluwarsa (`ttl-tagihan.ts`)

**Urutan kunci** (pembayaran.md §3.5, searah J-05 dan webhook T-030):

`grup` FOR UPDATE → `reservasi_stok` grup (urut id) → `peserta_grup` grup FOR UPDATE (urut id) → **semua** `invoice` grup FOR UPDATE (urut id) → `pembayaran` invoice FOR UPDATE (urut id) → **UPDATE status pembayaran & invoice → KEDALUWARSA** → `kunciLedgerBatch` (akun FOR SHARE → akun_saldo FOR UPDATE, urut id).

**R2, keputusan lintas branch:** aturan/kuota promo dikunci setelah invoice/pembayaran dan sebelum akun FOR SHARE / akun_saldo. Karena itu UPDATE status invoice (yang memicu trigger 0013 T-032) dilakukan sebelum `kunciLedgerBatch`. Semua keputusan (DILEWATI, BELUM_WAKTUNYA, TINJAUAN_NOMINAL, PERLU_ULANG) diambil sebelum kunci akun, jadi jalur tanpa efek tidak pernah mengunci akun_saldo.

`slot_kirim` hanya dibaca tanpa kunci untuk masa basi WA.

**Keputusan dari baris di dalam kunci**

| Kondisi | Hasil |
|---|---|
| Invoice bukan DITERBITKAN | `DILEWATI` |
| Belum lewat `kedaluwarsa + tenggang` | `BELUM_WAKTUNYA` |
| Ada NOMINAL_TIDAK_COCOK | `TINJAUAN_NOMINAL` |
| Ada pembayaran LUNAS (invarian rusak) | galat → rollback |
| Ada MENUNGGU yang **tidak** ada di `diperiksa` (dibuat setelah GET) | `PERLU_ULANG`: tidak pernah dikedaluwarsakan tanpa jawaban gateway |

**Efek** (I4):

1. Pembayaran MENUNGGU → KEDALUWARSA dan invoice → KEDALUWARSA, keduanya lewat update bersyarat.
2. SALDO_BALIK `saldo-balik:{invoice_id}` (T-021): nominal & akun diambil dari entri `debit:`. Akun dihapus → tinjauan `DANA_DITAHAN` (entitas invoice).
3. Reservasi AKTIF baris invoice → DILEPAS.
4. Kuota promo: dilepas trigger 0013 (T-032) oleh UPDATE status invoice di butir 1, transaksi yang sama (tanpa kode J-01).
5. Peserta (`invoice_peserta` aktif) MENUNGGU_BAYAR → DIKELUARKAN + `dikeluarkan_pada` (K-12; mode HOST: semua peserta tagihan gabungan).
6. Outbox `BATAL_PEMBAYARAN_XENDIT` untuk tagihan gateway yang gagal ditutup.
7. WA-03/03s, kunci `wa:tagihan_kedaluwarsa:invoice:{invoice}:{akun}`. Pembayar menerima 03s bila poin kembali > 0, selain itu 03. Akun lain yang dikeluarkan menerima 03. Hanya akun AKTIF. Basi = cut-off + 24 jam.
   **Perbedaan dari T-010 §2.1 (R3, dicatat):**
   - (a) penerima non-pembayar = akun peserta yang **benar-benar dikeluarkan** transaksi ini (`invoice_peserta` aktif, MENUNGGU_BAYAR), bukan "semua anggota bila HOST". Peserta tagihan gabungan yang sudah berstatus lain tidak menerima WA-03;
   - (b) akun beku/dihapus dilewati; pembayar beku dengan SALDO_BALIK tidak menerima 03s;
   - (c) bila cut-off sudah lewat saat J-01 berjalan, basi dihitung dari `sekarang + 24 jam`, bukan cut-off;
   - (d) `kritis: false`;
   - (e) `nominalRp` hanya untuk pembayar (= SALDO_BALIK yang baru ditulis; 0 pada eksekusi ulang).
8. `log_audit TTL_TAGIHAN_KEDALUWARSA`.

**Evaluasi grup (K-12)** berjalan di **savepoint**, hanya bila grup `TAGIHAN_TERBIT` dan tidak ada invoice lain yang masih DITERBITKAN:

- `batalkanGrupKurangLunasDalamTx` membaca data grup yang sama dengan J-05, lalu menjalankan `evaluasiCutoff` T-023.
- Hanya hasil `BATAL_KURANG_AKUN_LUNAS` yang diterapkan, lewat `terapkanBatalKurangLunas` T-023: REFUND `refund:{peserta}:GRUP_BATAL:{grup}`, DANA_DITAHAN untuk pembayar beku, reservasi dilepas, WA-08/08b. Aturan uang tidak diduplikasi.
- Hasil lain (syarat terpenuhi, DITAHAN, butuh data luar) → `MENUNGGU_CUTOFF`, diputuskan J-05 saat cut-off.
- Galat di savepoint (mis. nominal di luar batas aman) → savepoint di-rollback, `log_audit TTL_EVALUASI_GRUP_GAGAL`, kedaluwarsa tetap commit, dan J-05 menangani grup itu (DITAHAN `DATA_TIDAK_KONSISTEN` bila perlu).
- `log_audit` grup ditulis T-023 sebagai `CUTOFF_GRUP_BATAL`; J-01 menambah `TTL_GRUP_BATAL` (TT-06).

**Uang tidak pernah ganda**

- Tagihan kedaluwarsa hanya menerima SALDO_BALIK (= saldo terpakai, satu kunci).
- Dana tagihan LUNAS kembali lewat REFUND per peserta (satu kunci per peserta per grup).
- Ledger T-021 menolak REFUND pada invoice yang sudah menerima SALDO_BALIK, dan sebaliknya.
- PAID yang datang setelah kedaluwarsa hanya menambah BAYAR_TERLAMBAT sebesar `jumlah_rp` pembayaran itu, sehingga total = `saldo_dipakai + sisa_bayar` = `total_rp`.

## 4. Race dengan webhook PAID

Webhook T-030 (`terapkan`) juga mengunci grup lebih dulu, sehingga keduanya berserial per grup:

| Yang lebih dulu | Akhir |
|---|---|
| Webhook PAID (`paid_at ≤ kedaluwarsa`) | I3: invoice & pembayaran LUNAS, peserta LUNAS. J-01 melihat invoice LUNAS → `DILEWATI`. Saldo tetap melekat pada tagihan |
| J-01 | Invoice & pembayaran KEDALUWARSA, peserta DIKELUARKAN, SALDO_BALIK. Webhook kemudian: pembayaran KEDALUWARSA → **LUNAS_TERLAMBAT** + BAYAR_TERLAMBAT `jumlah_rp` (§6.3, K-47 DEFAULT, tidak menghidupkan peserta). Bila grup sudah BATAL, pembayar ini tetap menerima seluruh dananya tepat sekali |

GET yang mengatakan "menunggu" lalu pembayaran terjadi sebelum transaksi: tutup QR → `TIDAK_AKTIF` → baca ulang → jalur PAID. Bila pembayaran terjadi setelah tutup, berlaku baris kedua tabel di atas.

## 5. Alert CUTOFF_TERTAHAN

- Antrean `cutoff-tertahan-alert`, tiap menit, `singleton`.
- Grup berstatus DIBUKA/AKTIF/TAGIHAN_TERBIT/CUT_OFF/DITAHAN yang slotnya `cut_off_pada + tenggang + CUTOFF_TERTAHAN_MENIT ≤ sekarang` mendapat alert sekali per grup per jendela `CUTOFF_TERTAHAN_JENDELA_MENIT`. Jendela `w{n}` dihitung sejak saat ambang.
- Data alert: `status` dan `alasan` (`MENUNGGU_TAGIHAN` = ada tagihan DITERBITKAN/peserta MENUNGGU_BAYAR, `DITAHAN`, `BELUM_FINAL`).
- Tenggang kosong dianggap 0, sehingga alert lebih awal (arah aman).
- Env (nilai teknis, 1–1440): `CUTOFF_TERTAHAN_MENIT` (DEFAULT 5, T-010 J-05), `CUTOFF_TERTAHAN_JENDELA_MENIT` (DEFAULT 60). Nilai rusak membuat worker gagal start, dan pesannya hanya menyebut nama variabel.
- Dedup (`buatPencatatAlert`): `pg_advisory_xact_lock(hashtextextended('ALERT_{kode}:{refJenis}:{ref}'))`, lalu cek/insert `log_audit` `ALERT_{kode}` dengan `data.jendela`. Dua worker serentak tetap menghasilkan satu alert (dites).
- Sesudah itu worker mencetak `{"alert":true,"kode":…,"ref":…,"sumber":"ttl"}` (level error, mekanisme alert N-08 yang sudah ada).
- `TTL_XENDIT` dan `TTL_KONFIGURASI` memakai pencatat yang sama dengan jendela per jam WIB.

## 6. Tes

| Tes | Berkas | Isi |
|---|---|---|
| Unit domain (30) | `packages/domain/src/pembayaran/ttl.test.ts` | Konfigurasi gagal tertutup (kosong, teks, 0, pecahan, di luar batas); `putuskanPraTtl`; kunci & jendela; orkestrasi: tutup → transaksi, konfigurasi kosong, lease, GET gagal (lease LEPAS, alert hanya bila lama), GET PAID → konfirmasi → LUNAS_LEWAT_GET, gateway tidak kenal, tutup gagal / TIDAK_AKTIF, ref dari GET, PERLU_ULANG berbatas, nominal/belum waktunya/DILEWATI; alert tertahan per jendela & tenggang kosong; R1: "tidak ada" pasti vs tidak pasti, anggaran waktu, 10 sapuan konfigurasi kosong → 1 log ALERT; R2: label DILEWATI vs LUNAS_LEWAT_GET, `jumlah_rp` tidak aman, akhiriLease gagal; R3: LAINNYA & external_id beda → galat, TIDAK_AKTIF berulang → alert, KUNCI_SIBUK, alert evaluasi grup, pemegang + id job, anggaran sebelum cek, mode agregat |
| Unit worker (3) | `apps/worker/src/ttl/jobs.test.ts` | Opsi antrean (stately, 5×, 30 dtk, 120 dtk), jadwal tiap menit, singletonKey `ttl:{id}`, data rusak, env CUTOFF_TERTAHAN (bawaan/sah/rusak) |
| Adapter Xendit (R1) | `packages/adapters/src/pembayaran/xendit.test.ts` | Pencarian 404 → `pasti: false`; pencarian sah daftar kosong → `pasti: true`; GET per ref 404 → `pasti: false`; R2: daftar 200 berisi tagihan lain / `has_more: true` → `pasti: false`; R3: > 1 item → tidak dipilih, `pasti: false` |
| Rekonsiliasi (R1) | `apps/worker/src/pembayaran/pembayaran.int.test.ts` | Outbox tutup tanpa ref: pencarian tak tersedia → diulang (`TIDAK_DIKETAHUI`); tersedia → PR ditutup, TERKIRIM |
| Integrasi PG16 (21) | `apps/worker/src/ttl/ttl.int.test.ts` | Trigger 0010 aktif; kedaluwarsa dasar + rerun tanpa efek + trigger tetap menolak reservasi mundur / baris baru pada invoice final; **grup BATAL lunas < 3 lewat fungsi T-023** (refund = dana lunas, SALDO_BALIK = saldo terpakai, Σ tepat, J-05 sesudahnya DILEWATI); konfigurasi kosong / teks; belum waktunya; GET gagal (alert sekali, lease dilepas); PAID dalam TTL; PAID setelah TTL (total = tagihan); tutup gagal → outbox; NOMINAL_TIDAK_COCOK & PERLU_ULANG; **paralel 2 worker + 8 transaksi untuk 2 tagihan satu grup → efek sekali**; lease worker mati → diambil alih setelah habis; **race webhook PAID vs J-01** (10 putaran: 2 urutan pasti + 8 serentak, kedua hasil wajib muncul, uang tidak ganda); J-01 lalu PAID pada grup BATAL; alert CUTOFF_TERTAHAN (dua worker serentak, jendela berikutnya, grup belum lewat ambang tidak di-alert); **R1:** ref NULL + gateway "tidak dikenal" tidak pasti → tidak kedaluwarsa, sapuan mengirim ulang, satu alert `TTL_XENDIT`, jawaban pasti → kedaluwarsa + outbox tanpa ref; hal yang sama dengan adapter Xendit sungguhan (mock HTTP); urutan sapuan; **R2:** daftar pencarian berisi tagihan lain / `has_more` lewat adapter sungguhan → tidak kedaluwarsa; `jumlah_rp` > 2^53 → tagihan tidak disentuh, satu alert; **R3:** 25 tagihan gagal → 1 alert error agregat; `lock_timeout` → KUNCI_SIBUK lalu berhasil; LAINNYA → tidak ditutup/kedaluwarsa; CUTOFF_TERTAHAN agregat. Semua diakhiri `cariSelisihSaldo` = kosong |

Trigger T-023 yang dilalui jalur J-01 dengan kode sungguhan: `reservasi_stok_invoice_final` (AKTIF → DILEPAS pada invoice KEDALUWARSA), `grup_status_maju` (TAGIHAN_TERBIT → BATAL), `peserta_grup_tidak_mundur_setelah_kunci`, `invoice_peserta_tetap`, `baris_invoice_snapshot_tetap`. Tidak ada yang menolak.

## 7. Catatan untuk task lain

- **T-033 (penerbit tagihan):** kirim `tagihan-ttl` dengan `startAfter = kedaluwarsa_pada + tenggang` dan `singletonKey = ttl:{invoice_id}` saat terbit. Isi `invoice_peserta` untuk semua peserta tagihan gabungan agar ikut DIKELUARKAN.
- **T-032:** trigger 0013 melepas kuota promo saat invoice → KEDALUWARSA. J-01 mengubah status itu setelah kunci invoice/pembayaran dan sebelum kunci akun/akun_saldo (urutan R2). Tidak ada port.
- **T-041:** pindahkan `buatPencatatAlert` ke `alert_operasional` (UK kode, ref, jam_WIB) + WA-31.
- **T-045:** `job_run` baris `ttl:{invoice_id}` (satu per tagihan) perlu dipangkas berkala di J-18.
- **Isi konfigurasi sebelum pilot:** `invoice.ttl_menit` (F-26) dan `pembayaran.tenggang_detik` (Joseph, K-47). Tanpa keduanya tidak ada tagihan yang kedaluwarsa, sehingga grup tertahan dan `CUTOFF_TERTAHAN` berbunyi.
