# E2E Playwright — lajur A (T-043)

Rencana & ID skenario: `docs/test/rencana-tes.md` §2. Kontrol waktu: RT-02 opsi (a).

## Menjalankan

```bash
pnpm build          # sekali, atau: pnpm e2e --build
pnpm e2e            # nyalakan PG16 sekali pakai + API + worker + web, jalankan semua tes, lalu bersihkan
pnpm e2e -- --repeat-each=10   # cek flaky sebelum merge
```

- PostgreSQL: `E2E_PG_ADMIN_URL` (mis. service CI) → database baru `nekat_e2e_<acak>`; kosong → `initdb`
  PostgreSQL 16 di tmp (`E2E_PG_BIN`, bawaan `/usr/lib/postgresql/16/bin`; root → dijalankan sebagai `postgres`).
- Pakai ulang tumpukan yang sudah jalan: isi `E2E_BASE_URL`, `E2E_DATABASE_URL`, `E2E_DEV_OTP_TOKEN`.
  `pnpm e2e --tumpukan-saja` menyalakan tumpukan dan menulis env itu ke `test-results/tumpukan/env.sh`.
- Log API/worker/web: `test-results/tumpukan/*.log`. Artefak gagal: `test-results/artefak/`, laporan:
  `playwright-report/`.

## Aturan

- Tiap tes menyewa satu zona kolam `e2e-NN` (`fixtures/lokasi.e2e.json`, gudang cabang sendiri) + slot sendiri;
  produk & akun dibuat per tes. Tidak ada data seed bersama.
- Setup lewat API/DB (fixtures), aksi yang diuji lewat UI. Barang ke keranjang grup lewat API (RT-06).
- Tanpa `waitForTimeout` (lint). Waktu: fixture memajukan `cut_off_pada` / TTL tagihan milik tes lalu memicu job
  worker sekali (`fixtures/pekerja.ts`).
- Semua harga/saldo/tarif di fixtures FIKTIF, hanya untuk DB uji sekali pakai.
- Admin uji (T-058): dibuat lewat CLI `apps/api/dist/cli-admin.js buat` (`fixtures/admin.ts`), kunci admin acak per
  run (`E2E_ADMIN_TOTP_KUNCI`, `E2E_ADMIN_HMAC_KUNCI`; ikut ditulis ke `env.sh` mode `--tumpukan-saja`). Kode TOTP
  sekali pakai per langkah naik; kehabisan jatah jendela = menunggu langkah maju (`expect.poll`, maks. ±30 dtk).
  Context admin (`contextAdmin`) membawa `X-Forwarded-For` TEST-NET sendiri karena API uji memakai
  `TRUST_PROXY=127.0.0.1` dan batas masuk admin 10/menit per IP.
- WA mode log: `fixtures/wa.ts` membaca `outbox`/`pesan_wa` dari DB uji dan memicu job `wa-kirim` sekali.
- `retries: 0`. Tes flaky diberi tag `@karantina` (lajur non-blokir: `E2E_KARANTINA=1 pnpm e2e -- --grep @karantina`).
- Suite Xendit sandbox `@sandbox`: `E2E_XENDIT_SANDBOX=1` + `XENDIT_SECRET_KEY`/`XENDIT_CALLBACK_TOKEN` mode test.
- Pagar DB: fixture menolak `E2E_DATABASE_URL` yang namanya bukan `nekat_e2e_*` (kecuali `E2E_IZINKAN_DB_NON_UJI=1`).
  Dengan `E2E_PG_ADMIN_URL` di luar CI, database uji dihapus setelah run (`E2E_SIMPAN_DB=1` untuk menyimpan).

## Artefak & data sensitif

Trace Playwright (`test-results/artefak/**/trace.zip`, juga yang diunggah CI saat gagal) merekam header &
cookie permintaan, termasuk header `x-nekat-dev-token` (token OTP dev) dan cookie sesi pembeli uji. Semuanya
acak per run dan hanya berlaku untuk tumpukan + DB uji sekali pakai yang sudah dimatikan; jangan pernah
menjalankan suite ini dengan token/DB staging atau production. `test-results/tumpukan/env.sh` (izin 600) tidak
ikut diunggah.
