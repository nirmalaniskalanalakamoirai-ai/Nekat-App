# T-030 — Webhook Xendit, job cek, rekonsiliasi: catatan implementasi

Status: catatan teknis (putaran perbaikan 1, 30 Nov 2026) · Squad: Build & QA (Joseph) · Penyusun: Payments & Billing Engineer.
Perilaku wajib tetap di `docs/flow/pembayaran.md` §6–§8; dokumen ini hanya mencatat asumsi & hal yang wajib diverifikasi.

## 1. Ringkasan alur

- `POST /api/webhook/xendit`: token `x-callback-token` dicek dulu (SHA-256 + `timingSafeEqual`) → batas laju terpisah (token salah per IP, token benar per IP longgar) → body mentah ≤ 32 KB → parse adapter → W3–W7 (`LayananKonfirmasi.prosesWebhook`).
- Replay murah (L1): `webhook-id` sudah tercatat, atau status pembayaran di DB sudah final dan sama dengan payload → `200 DUPLIKAT` tanpa GET.
- GET gagal (W4) / status beda (W5b) → baris outbox `CEK_PEMBAYARAN` (`cek:{pembayaran_id}`) di-commit sebelum respons; worker menyapunya ke antrean `pembayaran-cek-status`.
- Yatim (W3): `webhook_event` per event, tetapi tinjauan `PEMBAYARAN_YATIM` diagregasi satu baris per jam WIB (hitungan + ≤ 20 contoh), alert pada event pertama dan saat hitungan mencapai ambang (DEFAULT 20/jam).
- Payload PAID dengan `payment_request_id` ≠ `xendit_ref` DB → tinjauan `PEMBAYARAN_YATIM` per tagihan Xendit (entitas `tagihan_xendit`) + alert. Ref payload hanya data; GET tetap memakai ID dari DB.

## 2. Asumsi yang WAJIB diverifikasi di sandbox (lanjutan X-01)

| # | Asumsi | Risiko bila salah |
|---|---|---|
| L3-a | W5 membandingkan `request_amount` payment request dengan `pembayaran.jumlah_rp`, **bukan** nominal yang benar-benar di-capture (`captures[].capture_amount` / objek payment). Untuk VA closed amount dan QRIS nominal tetap keduanya diasumsikan sama. | Bila kanal menerima nominal berbeda tanpa mengubah `request_amount`, NOMINAL_TIDAK_COCOK tidak terdeteksi. Perbaikan: ambil objek payment (`latest_payment_id`) dan bandingkan nominal capture. |
| L3-b | `paid_at` = `updated` payment request berstatus SUCCEEDED (X-06 T-029). | `updated` bisa berubah karena peristiwa lain (mis. refund) → basis keterlambatan (F-11) bergeser. Perbaikan: pakai waktu capture dari objek payment. |
| L3-c | Bentuk payload v3 (`data.reference_id`, `data.status`, `data.payment_request_id`) dan header `webhook-id` (X-07, X-08). | Parse gagal → 400 berulang; dedup jatuh ke sidik payload. |
| L3-d | Token callback tanpa prefiks mode, terpisah per mode test/live (X-09). | Pemisahan mode hanya dijaga secret store per lingkungan. |

## 3. Catatan lintas task

- **Bayar lagi setelah LUNAS_TERLAMBAT** (T-029 / K-47): pembayaran LUNAS_TERLAMBAT berada di luar `pembayaran_satu_hidup_uk`. Selama invoice masih DITERBITKAN (mis. TTL belum lewat tetapi peserta sudah dikeluarkan — kasus K-47 DEFAULT), `POST /bayar` T-029 masih bisa membuat pembayaran baru, sehingga pembeli bisa membayar dua kali (yang pertama sudah masuk saldo). K-47/WH-05 DIPUTUSKAN 2026-12-24 (sementara); guard di `siapkan` T-029 dikerjakan T-061 (`cekBolehBayarUlang`: tinjauan nominal terbuka / LUNAS_TERLAMBAT / peserta tidak MENUNGGU_BAYAR → 409).
- Job TTL J-01 (`ttl:{invoice_id}`) belum dibangun; tanpanya kandidat rekonsiliasi "MENUNGGU lewat TTL" menumpuk (dibatasi `min(20.000, laju × 3.600 dtk)` per run, sisanya `terpotong`).
- Evaluasi syarat grup (G3/G4) setelah I3 diserahkan ke cut-off J-05.
- `lock_timeout` 2 detik di koneksi API (diperkenalkan T-022a) juga berlaku untuk transaksi webhook (kunci grup → peserta → invoice → pembayaran). Kunci tidak didapat dalam 2 detik → rollback → `5xx` → Xendit mengulang; tidak ada efek setengah jadi. Job cek (worker) tidak terkena batas ini kecuali koneksi worker diatur sama.
- Payload PAID dengan `payment_request_id` ≠ `xendit_ref` DB: tinjauan `PEMBAYARAN_YATIM` agregat per pembayaran per jam WIB (`ref_beda_per_jam`, hitungan + ≤ 20 ref unik), dicek sebelum jalan pintas L1 sehingga pembayaran ganda atas pembayaran yang sudah LUNAS tetap terlihat. Tagihan yatim yang terkonfirmasi PAID oleh rekonsiliasi (GET ref dari DB/outbox) tetap per tagihan (`tagihan_xendit`).
- ID event = `wh:{webhook-id}:{status}`: webhook-id yang dipakai ulang untuk status lain tidak dianggap replay.
- Rekonsiliasi berhenti pada tenggat waktu (`ANGGARAN_REKON_DETIK`, 3.600 dtk) dan menandai `terpotong`.
