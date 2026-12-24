# Role database: `nekat_migrator` dan `nekat_app` (T-056, AH-12b)

Untuk staging dan production. Dev lokal, tes, dan CI tetap memakai **satu** `DATABASE_URL` (superuser
atau pemilik database). Tidak ada yang wajib diubah di sana.

| Role | Dipakai oleh | Env | Hak |
|---|---|---|---|
| `nekat_migrator` | `pnpm --filter @nekat/db migrasi` (`cli.js migrasi`) saja | `DATABASE_URL_MIGRASI` | Pemilik semua objek di `public`: DDL, `CREATE` di database & skema `public`. Bukan superuser, tanpa `TEMP` |
| `nekat_app` | `apps/api`, `apps/worker`, CLI `seed` / `sinkron-lokasi` / `muat-legal` | `DATABASE_URL` | `SELECT/INSERT/UPDATE/DELETE` semua tabel `public`, `USAGE, SELECT` sequence, `EXECUTE` fungsi. **Tanpa** `CREATE` (database & `public`), `TEMP`, `TRUNCATE`, `REFERENCES`, `TRIGGER`. Bukan pemilik tabel, jadi tidak bisa `ALTER`/`DROP`/`DISABLE TRIGGER`. Tidak bisa menulis `__drizzle_migrations` |

Pengecualian sempit: `nekat_app` **memiliki skema `pgboss`**. pg-boss (antrean job worker) memasang dan
memigrasi tabelnya sendiri saat start, dan bisa membuat partisi per antrean. Tabel bisnis tetap di `public`.
Worker otomatis tidak menjalankan `CREATE SCHEMA` bila skema `pgboss` sudah ada (`perluBuatSkemaPgBoss`).
Perintah itu butuh hak `CREATE` di database walau skemanya sudah ada.

Lapisan lain tetap berlaku untuk semua role, termasuk migrator dan superuser: trigger append-only
(UPDATE/DELETE), trigger `BEFORE TRUNCATE` (migrasi 0025), dan `search_path` tetap di semua fungsi.

## Menyiapkan (sekali per database, idempoten)

Jalankan dari mesin operator dengan URL superuser, atau dengan pemilik database yang punya `CREATEROLE`.
`DATABASE_URL_ADMIN` jangan pernah ditaruh di env api/worker.

```sh
pnpm build
# 1. Role + hak. Password opsional (kosong → role baru NOLOGIN; set nanti dengan \password di psql).
DATABASE_URL_ADMIN=postgres://postgres:…@host:5432/nekat \
NEKAT_MIGRATOR_SANDI=… NEKAT_APP_SANDI=… \
  pnpm db:siapkan-peran
# 2. Migrasi sebagai migrator.
DATABASE_URL_MIGRASI=postgres://nekat_migrator:…@host:5432/nekat pnpm --filter @nekat/db migrasi
# 3. Jalankan siapkan-peran SEKALI LAGI setelah migrasi pertama: mencabut hak nekat_app atas
#    __drizzle_migrations, yang baru dibuat di langkah 2.
DATABASE_URL_ADMIN=… pnpm db:siapkan-peran
# 4. api & worker: DATABASE_URL=postgres://nekat_app:…@host:5432/nekat
```

Opsi:

- `--cetak` mencetak SQL tanpa menyambung ke database, dan tanpa password. Dipakai untuk ditinjau atau
  dijalankan sendiri dengan `psql`.
- `--alihkan-pemilik` untuk database **lama** yang dulu dimigrasi role lain (mis. `postgres`). Pemilik
  semua tabel, sequence, fungsi, dan tipe di `public` dialihkan ke `nekat_migrator`, dan isi skema `pgboss`
  ke `nekat_app`. Tanpa opsi ini migrator tidak bisa meng-`ALTER` tabel lama.
- `--tanpa-skema-antrean` membuat skema `pgboss` tidak dibuat. Pakai ini bila worker memakai role sendiri.
- `--database <nama>` dipakai bila nama database tidak bisa dibaca dari URL.

Catatan keamanan:

- Password dikirim sebagai `ALTER ROLE … PASSWORD '…'`. Matikan `log_statement = 'ddl'/'all'` selama
  perintah berjalan, atau biarkan password kosong lalu set dengan `\password` (psql meng-hash-nya di sisi
  klien).
- `REVOKE TEMPORARY ON DATABASE … FROM PUBLIC` berlaku untuk semua role non-superuser di database itu.
- Objek baru buatan `nekat_migrator` otomatis memberi DML ke `nekat_app` (`ALTER DEFAULT PRIVILEGES`).
  Objek yang dibuat role **lain** tidak otomatis. Jalankan ulang `siapkan-peran` bila itu terjadi.

## Uji

`apps/worker/src/peran-db.int.test.ts` memakai role uji bernama acak. Tes ini menjalankan migrasi sebagai
migrator, lalu fixture checkout, cut-off J-05, webhook Xendit PAID, dan pg-boss sebagai app. Tes yang sama
memastikan `CREATE`/`TEMP`/`TRUNCATE`/`ALTER`/`DISABLE TRIGGER`/`session_replication_role` ditolak.
