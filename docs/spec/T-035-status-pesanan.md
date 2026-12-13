# T-035 — Status pesanan + notifikasi WhatsApp

Status: v0.1 (13 Des 2026) · Squad: Build & QA (Joseph) · Penyusun: Automation Governance Architect
Branch: `task/T-035-status-pesanan` dari `task/T-033c-ui-checkout`. **Merge setelah #56** (T-033c; #54/#55 sudah di main dan sudah digabung ke branch ini). Migrasi: **0015**.
Dasar: `docs/spec/T-010-notifikasi-job.md` (§1 katalog, §2 matriks & batas, §3.3 pengirim, §4 J-02/J-03/J-19), T-016 (port & adapter WA), T-023/T-030/T-033a/T-033b (penulis outbox), T-007 H-11, keputusan K-32, K-37, N-04/N-05/N-09/N-10/N-13 (DEFAULT, belum diputuskan), W-02, W-05, W-07, LG-04.

Aturan dokumen: tidak ada angka harga/margin/MOQ. Angka teknis bertanda **DEFAULT** = DEFAULT SEMENTARA T-010 (konfigurasi worker), bukan keputusan bisnis. Keputusan baru → `project-specs/keputusan-terbuka.md` bagian "Dari T-035" (SP-01..SP-09).

---

## 1. Verdict governance

| Otomasi | Verdict | Alasan singkat |
|---|---|---|
| Pengirim outbox WA (J-19 `wa-kirim`) di worker | **APPROVE** | Wajib kode (PII nomor + token, H4). Idempoten per kunci, opt-in, log tanpa nomor. Status aplikasi tetap sumber kebenaran. |
| J-03 `grup-pengingat` (WA-05/05b/06/06b) | **APPROVE AS PILOT** | Nilai jelas (grup tercapai), risiko rendah (hanya outbox, tidak mengubah status). Offset & jam = DEFAULT N-05/N-09, tinjau setelah pilot. WA-05/05b bisa digolongkan marketing oleh Meta (N-01). |
| J-02 `tagihan-pengingat` (WA-03a) | **APPROVE** | Satu pesan per tagihan, kritis, basi = tenggat. |
| WA-12/13/13c/14 (dikirim/diterima) | **PARTIAL** | Template & pengirim siap; pemicunya (status antar panel admin T-039) belum ada → tidak ada yang menulis outbox-nya. |
| n8n | Tidak dipakai | Semua alur di atas butuh PII/token (T-010 §5). |

Production tetap diblokir oleh N-03 (data ke Meta) dan W-04 (verifikasi Cloud API). Dev/CI memakai `WA_MODE=log`.

## 2. Pengirim outbox WA (`apps/worker/src/wa`, `packages/domain/src/notifikasi/pengirim-wa.ts`, `packages/db/src/repo/outbox-wa.ts`)

Alur per putaran `kirimBatchWa` (tiap menit, antrean `wa-kirim` policy `stately`):

1. `wa_jeda` berisi `SEMUA` → putaran berhenti (tidak mengklaim).
2. Klaim ≤ 50 baris `jenis='WA' AND status='MENUNGGU' AND kirim_setelah ≤ now AND lease habis`, `ORDER BY kritis DESC, kirim_setelah`, `FOR UPDATE SKIP LOCKED`, isi `lease_sampai` (+120 dtk, DEFAULT) & `pemegang`.
3. Per baris: template dari katalog `templat.ts` (tak dikenal → GAGAL `TEMPLATE_TIDAK_DIKENAL`); template dijeda → tunda 15 menit.
4. Evaluasi (T-010 §2.2): penerima AKTIF → **opt-in** (N-13) → toggle "ajak teman" (WA-05/05b, N-10) → `wa_tidak_tersedia` → basi → jam tenang 21.00–07.00 WIB untuk tidak kritis (tunda ke 07.00, atau `JAM_TENANG_BASI`) → maks 6 tidak kritis/akun/hari WIB. Tidak lolos → `KEDALUWARSA` + `alasan`.
5. Konteks (grup, kode link, peserta penerima, tenggat tagihan, cut-off, batas terbit = cut-off − `invoice.ttl_menit`, mulai slot, nama drop point/produk) → parameter T-010. Parameter tak lengkap / alasan di luar daftar tetap → GAGAL `PARAMETER_TIDAK_LENGKAP` (tanpa tebakan).
6. Nomor HP dibaca `akun.nomor_hp_e164` (AKTIF, tidak dianonimkan) tepat sebelum kirim, hanya di variabel lokal.
7. `mulaiKirim`: dalam satu transaksi, pastikan lease masih dipegang lalu `INSERT pesan_wa(kunci, status='ANTRE') ON CONFLICT DO NOTHING`. Hanya pemenang insert yang memanggil gateway. Baris yang sudah ada: terkirim → outbox `TERKIRIM`; `ANTRE` (pengirim sebelumnya mati di tengah panggilan) → `GAGAL HASIL_TIDAK_DIKETAHUI`, **tidak dikirim ulang** (SP-03).
8. Kirim (pembatas laju `WA_KIRIM_PER_DETIK`, DEFAULT 20/proses). Sukses → `pesan_wa` `LOG`/`DIKIRIM_KE_PENYEDIA` + wamid, outbox `TERKIRIM`.

Galat per kelas (T-016 `KelasGalatWa` + `nasibGagalWa`):

| Kelas | Tindakan |
|---|---|
| SEMENTARA, 5xx/4xx eksplisit | `pesan_wa` ANTRE dihapus, `percobaan+1`, ulang 15 dtk×2^(n−1) maks 10 mnt ±20%; percobaan ke-8 atau lewat basi → GAGAL |
| SEMENTARA/BATAS tanpa respons (timeout, jaringan) | GAGAL `HASIL_TIDAK_DIKETAHUI`, tidak diulang (SP-03, pola W-07) |
| BATAS (429) | ulang setelah `tundaDetik` atau 60 dtk, percobaan tidak naik; lewat basi → `KEDALUWARSA BASI` |
| PENERIMA | GAGAL + `akun_notifikasi.wa_tidak_tersedia=true` (dihapus saat login OTP sukses berikutnya); `DIBLOKIR_SANDBOX` → `KEDALUWARSA DIBLOKIR_SANDBOX` |
| OPT_OUT_MARKETING | GAGAL |
| TEMPLATE | GAGAL + `wa_jeda('template:{nama}')` + alert `WA_TEMPLATE` |
| OTENTIKASI / KEBIJAKAN | pesan diulang setelah jeda, `wa_jeda('SEMUA')`, sisa batch dilepas, alert `WA_TOKEN`/`WA_KEBIJAKAN` (log level error = alert N-08) |

Buka jeda: hapus baris `wa_jeda` setelah perbaikan (manual; panel menyusul).

**Log**: satu baris JSON per peristiwa: `job`, `kode`, `outboxId`, `template`, `alasan`, `kelas`, `kodePenyedia`, `alert`. Tidak ada nomor/nama/alamat/parameter. LogGateway mencatat template + status duplikat saja.

**Mode**: `WA_MODE` dibaca worker dengan penjaga start yang sama dengan API (`bacaKonfigWhatsApp`; sandbox butuh `HP_HMAC_KUNCI[_VERSI|_LAMA]`). `WA_MODE` kosong → job WA tidak didaftarkan + peringatan (SP-07).

**Template yang dikonsumsi** (penulis yang sudah ada): `tagihan_terbit`, `tagihan_dibayar_host` (T-033b), `pembayaran_diterima`, `pembayaran_terlambat` (T-030), `tagihan_kedaluwarsa[_poin]` (T-033a; flag `kritis` diperbaiki menjadi true sesuai T-010), `grup_dikunci[_poin]`, `alokasi_parsial`, `grup_ditahan`, `grup_batal[_dana]` (T-023), serta template baru T-035 (J-02/J-03). Katalog juga memuat WA-04c, 06c/06d, 08c, 03b, 16, 12/13/13c/14 untuk penulis berikutnya (J-04, T-039, T-040).

## 3. Migrasi 0015 (expand-only)

- `akun_notifikasi` (opt-in N-13, `pengingat_ajak`, `wa_tidak_tersedia`), backfill dari `log_audit WA_OPTIN`. Login OTP dengan centang → upsert; tanpa centang → tidak mencabut (W-05 DEFAULT), hanya menghapus `wa_tidak_tersedia`.
- `pesan_wa` (UK `kunci`, UK parsial `wamid`), tanpa nomor/parameter.
- `wa_jeda`.
- `outbox` + `akun_id`, `kritis`, `alasan` (CHECK daftar tetap; WA KEDALUWARSA wajib beralasan), `lease_sampai`, `pemegang`; trigger `outbox_wa_isi_kolom` mengisi `akun_id`/`kritis` dari payload penulis lama; indeks antrean WA & hitung harian.
- Belum: `template_wa`, `wa_webhook_event`, `wa_pesan_masuk`, `wa_laju`, `daftar_tunggu` (webhook WA & F-18, ditunda).

## 4. Job pengingat

| Job | Antrean | Jadwal | Isi |
|---|---|---|---|
| J-03 | `grup-pengingat` (singleton) | `*/5 * * * *` key `sapu-5mnt`; `7 10 * * *` key `harian`, `tz: Asia/Jakarta`, `missed: once` (N-09 DEFAULT) | (a) harian & `batas − 180 mnt`: akun kurang (`min_akun − akun_menambah_barang`) → WA-05, selain itu `minimum − total_belanja_rp` > 0 → WA-05b; hanya akun berbarang; kunci bersama `wa:grup_kurang:grup:{g}:{a}:{YYYYMMDD}` → maks 1/hari WIB. Minimum belum dikonfigurasi → tidak ada WA-05b. (b) `batas − 30 mnt`: WA-06 ke berbarang belum Siap (basi `batas − 5`), semua Siap → WA-06b ke host. |
| J-02 | `tagihan-pengingat` (singleton) | `* * * * *` | Tagihan DITERBITKAN, `sisa_bayar > 0`, tanpa pembayaran LUNAS, `kedaluwarsa − 15 mnt ≤ now < kedaluwarsa`, TTL saat terbit ≥ 20 mnt → WA-03a ke pembayar, kunci `wa:tagihan_pengingat_bayar:invoice:{i}:{a}`, basi = kedaluwarsa (SP-06). |

Tanpa `invoice.ttl_menit` → J-03 tidak menulis apa pun (batas terbit tidak bisa dihitung, A-04). Offset menit = DEFAULT N-05 di `KONFIG_PENGINGAT_WA_BAWAAN`.

## 5. API status pesanan (`apps/api/src/pesanan/rute.ts`)

- `GET /api/pesanan` → `{ pesanan: RingkasanPesanan[], waktuServer }` (maks 100, terbaru dulu).
- `GET /api/pesanan/:id` → `DetailPesanan`. `id` = `peserta_grup.id`.
- Sesi `autentikasiPembeli` (hook bersama T-016c); `akunId` hanya dari sesi. Setiap query difilter `p.akun_id = sesi`. Milik orang lain, id acak, id rusak → **404 sama** (`PESANAN_TIDAK_DITEMUKAN`). `Cache-Control: no-store`.
- K-32: tidak membaca nama/HP/alamat siapa pun; barang = baris tagihan milik peserta ini (sebelum terbit: isi keranjang sendiri). Tagihan gabungan host (K-37): anggota non-pembayar melihat status saja (`id`, `totalRp`, saldo, sisa = null). Alamat rumah sendiri juga tidak dikirim (cukup "Diantar ke alamatmu").
- Status tampilan (domain `pesanan/status.ts`): MENGUMPULKAN, MENUNGGU_BAYAR, MENUNGGU_HOST, LUNAS, DIPERIKSA, DIKUNCI, GRUP_GAGAL, DIKIRIM, SIAP_DIAMBIL, DITERIMA, TIDAK_DITERIMA, DIKELUARKAN, BATAL; kelompok BERJALAN/SELESAI/BATAL; garis waktu T-007 (waktu hanya untuk grup dibuat, tagihan terbit, dibayar; sisanya menunggu T-039).
- Kredit Poin NEKAT = Σ ledger kredit (selisih/refund/saldo balik/bayar terlambat) atas tagihan peserta ini.

## 6. Web H-11 (`apps/web/src/pesanan`)

`/pesanan`: tab Berjalan/Selesai/Batal (dengan jumlah), kartu (Belanja Bareng · Host · jadwal slot · chip status teks · total bila pembayar), kosong "Belum ada pesanan" + "Mulai belanja". `/pesanan/:id`: status besar (+ jadwal, cara ambil) → "Bayar tagihan" (`/tagihan/:id`) bila bisa dibayar / "Lihat grup" saat mengumpulkan → garis waktu `<ol>` dengan `aria-current="step"` + teks sr-only per keadaan (bukan hanya warna) → barang (parsial "a dari q tersedia") → tagihan → kredit → bantuan. State: memuat (skeleton), 401 → `/masuk?kembali=`, 403 pesan server, 404, offline (pita + data terakhir), galat + "Coba lagi". Polling 60 dtk (daftar) / 30 dtk (detail), lazy route.

Screenshot 390×844 terang/gelap (data API tiruan): daftar, detail, galat — lihat laporan.

## 7. Tes

| Berkas | Isi |
|---|---|
| `packages/domain/src/notifikasi/pengirim-wa.test.ts` | TC-NJ-27 (katalog: semua kode §1.3–1.5, jumlah {{n}}, variabel tidak di awal/akhir/berdampingan), TC-NJ-26, TC-NJ-14/15/16, opt-in, backoff, susun parameter, galat per kelas (5xx/timeout/429/PENERIMA/sandbox/TEMPLATE/OTENTIKASI TC-NJ-09), peristiwa tanpa nomor |
| `packages/domain/src/notifikasi/pengingat-wa.test.ts` | jendela J-03, F-17 "terhitung", TC-NJ-39, WA-06/06b, periode WIB |
| `packages/domain/src/pesanan/status.test.ts` | kode status, kelompok, garis waktu |
| `apps/worker/src/wa/jobs.test.ts` | antrean/policy, dua jadwal ber-`key` (TC-NJ-42), `tz`+`missed` (TC-NJ-24/41), bentuk log |
| `apps/worker/src/wa/wa.int.test.ts` (PG16) | trigger 0015; bentuk payload T-023/T-030/T-033a/T-033b terkirim dengan parameter benar; **opt-in** (tanpa/dicabut/ajak mati); **5 pengirim paralel → tepat 1 panggilan per kunci** (40 pesan); pengirim mati → tidak kirim ulang; 5xx→ulang→1 wamid, timeout tidak diulang (TC-NJ-06); PENERIMA (TC-NJ-07); **log/outbox/pesan_wa tanpa nomor HP** (LogGateway asli); J-03 sekali/hari (TC-NJ-13/39) + WA-06/06b; J-02 (TC-NJ-21) |
| `apps/api/src/pesanan/pesanan.int.test.ts` (PG16) | 401, daftar hanya milik sendiri, **IDOR → 404 sama** (termasuk anggota grup yang sama), mode host tanpa id/nominal/PII host, garis waktu, barang pra-tagihan |
| `apps/web/src/pesanan/teks.test.ts` | teks status T-007, format slot |

## 8. Ditunda

- Webhook status WA (`/webhook/whatsapp`, `wa-status`, J-20), `template_wa` + J-15, `wa_laju` (laju bersama OTP), jeda 6 dtk per penerima, anggaran harian — T-016 lanjutan.
- J-04 (K-39 peringatan 5 menit, keluarkan, terbit otomatis) — butuh use case terbit SISTEM (T-022/T-033b) + CK-12.
- Pemicu WA-12/13/13c/14 (status antar T-039), WA-16 (F-21), WA-03b (K-29), WA-04c (O-08).
- Pengaturan opt-in/pengingat di H-13 Akun (cabut opt-in N-13), panel buka `wa_jeda`.
- Template `individu_*` (F-27 belum ada spec pesanan individu).
- Nama grup (LG-04): semua WA memakai "Belanja Bareng".
- Nota/unduh PPN, aksi K-11 "lanjut/batal" di H-11, waktu langkah dikunci/disiapkan/diantar.
