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
- `retries: 0`. Tes flaky diberi tag `@karantina` (lajur non-blokir: `E2E_KARANTINA=1 pnpm e2e -- --grep @karantina`).
- Suite Xendit sandbox `@sandbox`: `E2E_XENDIT_SANDBOX=1` + `XENDIT_SECRET_KEY`/`XENDIT_CALLBACK_TOKEN` mode test.
