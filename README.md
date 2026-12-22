# NEKAT App

Aplikasi one-klik toserba + grosir berbasis group order.

- Aturan kerja & tim agen: `CLAUDE.md`
- Keputusan bisnis final: `project-specs/keputusan.md`
- Spesifikasi Fase 1: `project-specs/fase-1-mvp.md`
- Tech stack & arsitektur: `docs/adr/0001-tech-stack.md`
- Jadwal agen otomatis: `project-specs/jadwal-otomatis.md`
- Draf S&K & Kebijakan Privasi: `docs/legal/`
- Laporan harian: `laporan/` dan `project-specs/progress.md`

## Menjalankan kode

Prasyarat: Node.js sesuai `.nvmrc` (`nvm use`) dan pnpm sesuai field `packageManager` di
`package.json` (`corepack enable` atau pasang pnpm versi itu).

```bash
pnpm install          # pasang dependensi (CI memakai --frozen-lockfile)
pnpm lint             # ESLint + aturan batas modul
pnpm format:check     # Prettier (perbaiki dengan: pnpm format)
pnpm typecheck        # TypeScript strict di semua paket
pnpm test             # Vitest (unit test)
pnpm build            # build semua paket & app ke dist/
```

Menjalankan app secara lokal:

```bash
pnpm --filter @nekat/web dev                   # PWA (Vite), http://localhost:5173
pnpm build && pnpm --filter @nekat/api start   # API, cek http://localhost:3000/health
NODE_ENV=development DATABASE_URL=postgres://... pnpm --filter @nekat/worker start   # worker pg-boss
```

Env worker: `NODE_ENV` (wajib, pagar mode test/live), `DATABASE_URL`, `INVENTORY_*`, dan untuk job
pembayaran T-030 (cek status & rekonsiliasi harian) `PEMBAYARAN_GATEWAY`, `PEMBAYARAN_NAMA_MERCHANT`,
`XENDIT_SECRET_KEY`, `XENDIT_KANAL_VA`. Worker **tidak** membaca `XENDIT_CALLBACK_TOKEN` (least privilege:
token hanya untuk API yang melayani webhook). `PEMBAYARAN_GATEWAY` kosong/`nonaktif` → job pembayaran tidak
didaftarkan.

Webhook Xendit (T-030, `POST /api/webhook/xendit`): batas laju dihitung per IP klien (`req.ip`). Bila API
berada di belakang reverse proxy, **`TRUST_PROXY` wajib diisi** alamat proxy itu; tanpa itu semua
permintaan terlihat dari IP proxy dan berbagi satu bucket (banjir token salah bisa menahan webhook sah).

Zona & drop point (T-015b): `config/lokasi.json` adalah satu-satunya sumber koordinat dan radius;
tabel `gudang`/`zona`/`drop_point` hanya cerminannya (tanpa koordinat). Setiap kali config
berubah, jalankan setelah `pnpm build`:

```bash
DATABASE_URL=postgres://... pnpm db:sinkron-lokasi --kering   # pratinjau, tidak menulis
DATABASE_URL=postgres://... pnpm db:sinkron-lokasi            # terapkan (idempoten, dicatat di log_audit)
# opsi: --config <path> (default $LOKASI_CONFIG atau config/lokasi.json), --izinkan-uji (config "uji": true),
#       --paksa (lepas/pindah gudang walau masih ada slot DIBUKA / grup belum final; dicatat)
```

Entri yang dihapus dari config dihapus dari DB bila belum dipakai, selain itu hanya dinonaktifkan.
Zona/drop point/gudang yang masih dipakai slot kirim DIBUKA atau grup belum final tidak dilepas
(dan zonanya tidak pindah gudang) tanpa `--paksa`.
Drop point tidak boleh pindah zona (pakai kode baru). API memperingatkan di log saat start bila DB
belum sesuai config.

Dokumen legal (T-017): versi S&K & Kebijakan Privasi ada di `docs/legal/versi.json`. Memuat versi
baru ke tabel `dokumen_legal` dilakukan manual (bukan otomatis saat deploy), setelah `pnpm build`:

```bash
DATABASE_URL=postgres://... pnpm db:muat-legal --kering   # pratinjau
DATABASE_URL=postgres://... pnpm db:muat-legal            # terapkan (idempoten, dicatat di log_audit)
# opsi: --folder <path> (default $LEGAL_DIR atau docs/legal), --izinkan-draf (dev/staging: dokumen masih DRAF)
```

Isi berkas yang sudah dimuat tidak boleh diubah tanpa entri versi baru (hash diperiksa CLI & API).

Lingkungan uji tanpa server berbayar (GitHub Codespaces + Xendit mode test, T-050): lihat
`docs/panduan/codespaces-xendit.md`.

Daftar variabel ada di `.env.example`. Untuk dev lokal boleh salin ke `.env` (diabaikan git) lalu
muat ke shell; app belum membaca file `.env` sendiri.

## Struktur

```
apps/api       Fastify HTTP API
apps/worker    proses job pg-boss (terpisah dari API)
apps/web       React + Vite (PWA)
packages/domain    fungsi murni (harga, ledger, grup) — hanya boleh impor shared
packages/shared    skema Zod, tipe Rupiah, teks bersama
packages/db        skema Drizzle & migrasi (T-013)
packages/adapters  Xendit, WhatsApp, InventorySource, Clock
config/        konfigurasi non-rahasia (lokasi.example.json = contoh struktur)
```

Aturan batas modul (dicek `pnpm lint` di CI): `domain` → `shared` saja; `db`/`adapters` →
`domain`, `shared`; `web` → `shared` saja (tidak ada perhitungan harga di klien); `api`/`worker`
merangkai semuanya.

Paket `@nekat/*` dibaca langsung dari `src/` saat dev, tes, dan typecheck (kondisi export
`@nekat/source`); `pnpm build` menghasilkan `dist/` untuk runtime Node.

Rahasia hanya lewat environment variable; `.env.example` berisi nama variabel saja.

Agen di `.claude/agents/` berasal dari [agency-agents](https://github.com/msitarzewski/agency-agents) (MIT).
