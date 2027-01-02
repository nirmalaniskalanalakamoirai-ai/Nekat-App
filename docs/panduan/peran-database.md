# Role database: `nekat_migrator` dan `nekat_app` (T-056, AH-12b)

Untuk staging dan production. Dev lokal, tes, dan CI tetap memakai **satu** `DATABASE_URL` (superuser
atau pemilik database). Tidak ada yang wajib diubah di sana.

| Role | Dipakai oleh | Env | Hak |
|---|---|---|---|
| `nekat_migrator` | `cli.js migrasi` (packages/db) dan `cli-antrean.js migrasi` (apps/worker) saja | `DATABASE_URL_MIGRASI` | Pemilik semua objek di `public` dan skema `pgboss`: DDL, `CREATE` di database. Bukan superuser, tanpa `TEMP` |
| `nekat_app` | `apps/api`, `apps/worker`, CLI `seed` / `sinkron-lokasi` / `muat-legal` | `DATABASE_URL` | `SELECT/INSERT/UPDATE/DELETE` tabel `public` dan `pgboss`, `USAGE, SELECT` sequence, `EXECUTE` fungsi. **Tidak memiliki skema atau objek apa pun.** Tanpa `CREATE` (database, `public`, `pgboss`), `TEMP`, `TRUNCATE`, `REFERENCES`, `TRIGGER`. Tidak bisa `ALTER`/`DROP`/`DISABLE TRIGGER`. Tidak bisa menulis `__drizzle_migrations` |

## Pagar tambahan

- **search_path sesi dipaksa** `public,pg_temp` lewat parameter startup koneksi (`OPSI_SESI_DB` di
  `buatDb` dan di koneksi pg-boss). Parameter ini mengalahkan `ALTER ROLE … SET search_path` yang bisa
  dipasang role mana pun untuk dirinya sendiri.
- **API dan worker menolak start** bila role yang dipakai punya setelan per-role, yaitu baris di
  `pg_db_role_setting` untuk role itu, global maupun per database (`periksaSetelanPeran`). Untuk memperbaiki:
  `ALTER ROLE nekat_app RESET ALL;` dan `ALTER ROLE nekat_app IN DATABASE nekat RESET ALL;`.
- PostgreSQL tidak bisa mencegah `nekat_app` memasang setelan per-role untuk dirinya sendiri. Akibatnya
  kini hanya DoS (start api/worker ditolak), bukan penyamaran tabel: `search_path` ditimpa opsi sesi, app
  tidak bisa membuat objek di skema mana pun, dan pemeriksaan saat start menolak setelan itu.
- **Penanda transaksi-lokal** `nekat.ledger`, `nekat.retensi`, `nekat.anonimisasi`, `nekat.lepas_pemakaian`
  hanya berlaku bila `current_user` adalah pemilik tabel (`jalur_pemilik`). Role aplikasi tidak bisa memakai
  `set_config` untuk melewati trigger. Jalur sahnya adalah fungsi `SECURITY DEFINER` milik migrator dengan
  `search_path` terkunci: `terapkan_ledger_saldo` (trigger ledger → saldo), `pangkas_webhook_payload`,
  `anonimkan_akun`, dan `lepas_pemakaian_promo`. `EXECUTE` dicabut dari PUBLIC. `siapkan-peran` memberi
  `nekat_app` EXECUTE hanya untuk `lepas_pemakaian_promo`, yang dipakai repo promo. `anonimkan_akun` dan
  `pangkas_webhook_payload` sengaja dicabut lagi dari `nekat_app` di setiap jalan ulang, karena tidak ada kode
  aplikasi yang memanggilnya: job retensi dan anonimisasi dijalankan operator sebagai migrator. Masa simpan
  payload webhook punya lantai tetap 90 hari. `konfigurasi.retensi.webhook_payload_hari` hanya bisa
  memperpanjangnya, karena tabel itu bisa ditulis aplikasi. Pada setup satu role (dev), pemilik = role aplikasi, jadi perilakunya sama seperti
  sebelumnya.
- **Akun usaha (T-082a1, migrasi 0040):** `nekat_app` punya DML biasa pada `akun_usaha`, `pengajuan_mitra`,
  `foto_pengajuan_mitra`, `outlet_franchise` (hak bawaan migrator). Keselarasan `akun.jenis_pelanggan` dijaga
  constraint trigger tertunda `akun_usaha_selaras` milik migrator; role app tidak bisa menonaktifkan/menghapus trigger
  (bukan pemilik tabel) dan tidak bisa memakai `session_replication_role`. Pencabutan sistem saat hapus akun hanya
  lewat `anonimkan_akun` (tetap `FUNGSI_KHUSUS_PEMILIK`).
- **Lingkaran Belanja (T-075a):** `nekat_app` punya DML biasa pada `lingkaran`, `anggota_lingkaran`,
  `grup_lingkaran`, `undangan_grup` (hak bawaan migrator). Hapus akun tetap hanya lewat `anonimkan_akun`
  (operator sebagai migrator); trigger `lingkaran_akun_dihapus` ikut berjalan di transaksi itu. Role laporan
  (bila dibuat, mis. `laporan_ro`) **hanya** diberi `SELECT` pada view agregat `v_lingkaran_ringkas` (tanpa id
  akun), tidak pada tabel dasar:
  `GRANT USAGE ON SCHEMA public TO laporan_ro; GRANT SELECT ON v_lingkaran_ringkas TO laporan_ro;`.
- **Trigger append-only (UPDATE/DELETE) dan `BEFORE TRUNCATE`** (migrasi 0025) berlaku untuk `nekat_app`
  dan `nekat_migrator`. Trigger ini **bukan** batas terhadap superuser (bisa
  `session_replication_role = replica`) atau terhadap pemilik tabel (bisa `ALTER TABLE … DISABLE
  TRIGGER`). Karena itu URL migrator dan superuser tidak boleh ada di env api/worker.

## Menyiapkan (sekali per database, idempoten)

Jalankan dari mesin operator dengan URL superuser, atau dengan **pemilik database yang punya
`CREATEROLE`**. Pada PG16+ role buatan admin non-superuser hanya memberi `ADMIN OPTION` kepada admin.
`siapkan-peran` otomatis memasang `createrole_self_grant = 'set, inherit'` untuk sesinya sendiri agar admin
bisa memakai role yang baru dibuatnya (`CREATE SCHEMA … AUTHORIZATION`, `ALTER DEFAULT PRIVILEGES`). Bila
role sudah ada dan dibuat admin lain, jalankan dulu
`GRANT nekat_migrator TO <admin> WITH SET TRUE, INHERIT TRUE;`. Atribut `SUPERUSER/CREATEDB/…` hanya
dicabut bila memang terpasang, karena admin non-superuser tidak boleh menyebutnya sama sekali.
`DATABASE_URL_ADMIN` jangan pernah ditaruh di env api/worker.

```sh
pnpm build
# 1. Role + hak. Password opsional (kosong → role baru NOLOGIN; set nanti dengan \password di psql).
DATABASE_URL_ADMIN=postgres://admin:…@host:5432/nekat \
NEKAT_MIGRATOR_SANDI=… NEKAT_APP_SANDI=… \
  pnpm db:siapkan-peran
# 2. Migrasi skema bisnis sebagai migrator.
DATABASE_URL_MIGRASI=postgres://nekat_migrator:…@host:5432/nekat pnpm --filter @nekat/db migrasi
# 3. Pasang/migrasikan tabel pg-boss sebagai migrator (juga setiap kali versi pg-boss naik).
DATABASE_URL_MIGRASI=postgres://nekat_migrator:…@host:5432/nekat pnpm db:antrean-migrasi
# 4. Jalankan siapkan-peran SEKALI LAGI: mencabut hak nekat_app atas __drizzle_migrations dan memberi DML
#    atas tabel pg-boss yang baru dibuat. `cli.js migrasi` memperingatkan bila langkah ini belum dilakukan.
DATABASE_URL_ADMIN=… pnpm db:siapkan-peran
# 5. api & worker: DATABASE_URL=postgres://nekat_app:…@host:5432/nekat
```

Worker yang memakai `nekat_app` tidak membuat skema (`createSchema: false` bila `pgboss` sudah ada). Bila
versi pg-boss lebih baru dari skema di database, start worker gagal karena tidak punya hak DDL. Jalankan
langkah 3.

Opsi `siapkan-peran`:

- `--cetak` mencetak SQL tanpa menyambung ke database, dan tanpa password. Dipakai untuk ditinjau atau
  dijalankan sendiri dengan `psql`.
- `--alihkan-pemilik` untuk database **lama** yang dulu dimigrasi role lain (mis. `postgres`). Pemilik
  semua tabel, sequence, fungsi, dan tipe di `public` dan `pgboss` dialihkan ke `nekat_migrator`. Butuh
  superuser.
- `--tanpa-skema-antrean` membuat skema `pgboss` tidak dibuat.
- `--database <nama>` dipakai bila nama database tidak bisa dibaca dari URL.

Catatan keamanan:

- Password dikirim sebagai `ALTER ROLE … PASSWORD '…'`. Matikan `log_statement = 'ddl'/'all'` selama
  perintah berjalan, atau biarkan password kosong lalu set dengan `\password` (psql meng-hash-nya di sisi
  klien).
- `REVOKE TEMPORARY ON DATABASE … FROM PUBLIC` berlaku untuk semua role non-superuser di database itu.
- Objek baru buatan `nekat_migrator` otomatis memberi DML/EXECUTE ke `nekat_app` (`ALTER DEFAULT
  PRIVILEGES`). Objek yang dibuat role **lain** tidak otomatis. Jalankan ulang `siapkan-peran` bila itu
  terjadi.

## Uji

`apps/worker/src/peran-db.int.test.ts` memakai role uji bernama acak. Tes ini menjalankan migrasi dan
pemasangan pg-boss sebagai migrator, lalu fixture checkout, cut-off J-05, webhook Xendit PAID, dan worker
pg-boss sebagai app. Tes yang sama memastikan:

- `CREATE` (termasuk di `pgboss`), `TEMP`, `TRUNCATE`, `ALTER`, `DISABLE TRIGGER`, dan
  `session_replication_role` ditolak;
- `set_config` keempat penanda tidak lagi melewati trigger;
- setelan per-role ditimpa opsi sesi dan ditolak saat start;
- `siapkan-peran` berjalan oleh pemilik database non-superuser ber-`CREATEROLE`.
