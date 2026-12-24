#!/bin/sh
# Langkah "siapkan" sebelum api & worker start (T-045b). Dijalankan service `siapkan` di docker-compose.yml
# (image api, direktori kerja /app). Tidak pernah mencetak URL/password.
#
#   1. migrasi skema  — DATABASE_URL_MIGRASI (role pemilik/DDL, T-056) bila diisi, selain itu DATABASE_URL.
#                       Bekerja baik sebelum maupun sesudah T-056 di-merge (CLI lama hanya membaca DATABASE_URL).
#   2. seed referensi — DATABASE_URL (idempoten).
#   3. sinkron zona   — bila $LOKASI_CONFIG ada. NEKAT_IZINKAN_DATA_UJI=1 → --izinkan-uji (staging saja).
#   4. dokumen legal  — NEKAT_IZINKAN_DRAF_LEGAL=1 → --izinkan-draf (staging saja; production menunggu SK-02).
# Langkah 1–2 gagal = exit 1 (api & worker tidak dijalankan). Langkah 3–4 gagal = peringatan saja (data lama
# tetap dipakai; rute terkait bisa 503) agar perbaikan konfigurasi tidak memadamkan seluruh aplikasi.
set -eu

CLI="${NEKAT_CLI_DB:-node_modules/@nekat/db/dist/cli.js}"

if [ -z "${DATABASE_URL:-}" ]; then
  echo "✗ DATABASE_URL belum diisi di .env.produksi"
  exit 1
fi

case "${NODE_ENV:-}" in
  staging | production) ;;
  *)
    echo "✗ NODE_ENV harus staging atau production di server (sekarang: '${NODE_ENV:-kosong}')"
    exit 1
    ;;
esac

if [ "${NODE_ENV}" = "production" ]; then
  if [ "${NEKAT_IZINKAN_DATA_UJI:-0}" = "1" ] || [ "${NEKAT_IZINKAN_DRAF_LEGAL:-0}" = "1" ]; then
    echo "✗ NEKAT_IZINKAN_DATA_UJI / NEKAT_IZINKAN_DRAF_LEGAL tidak boleh 1 di production"
    exit 1
  fi
fi

echo "→ Migrasi skema"
if [ -n "${DATABASE_URL_MIGRASI:-}" ]; then
  echo "  (memakai role migrasi terpisah: DATABASE_URL_MIGRASI)"
  DATABASE_URL="$DATABASE_URL_MIGRASI" node "$CLI" migrasi
else
  node "$CLI" migrasi
fi

echo "→ Seed data referensi"
env -u DATABASE_URL_MIGRASI node "$CLI" seed

echo "→ Sinkron zona & drop point"
if [ -f "${LOKASI_CONFIG:-konfig/lokasi.json}" ]; then
  if [ "${NEKAT_IZINKAN_DATA_UJI:-0}" = "1" ]; then
    set -- --izinkan-uji
  else
    set --
  fi
  env -u DATABASE_URL_MIGRASI node "$CLI" sinkron-lokasi --config "${LOKASI_CONFIG:-konfig/lokasi.json}" "$@" ||
    echo "  ⚠ sinkron zona GAGAL (lihat pesan di atas). Data zona lama tetap dipakai."
else
  echo "  ⚠ ${LOKASI_CONFIG:-konfig/lokasi.json} tidak ada: rute zona menjawab 503. Lihat panduan langkah 6c."
fi

echo "→ Dokumen legal (S&K, Kebijakan Privasi)"
if [ "${NEKAT_IZINKAN_DRAF_LEGAL:-0}" = "1" ]; then
  set -- --izinkan-draf
else
  set --
fi
env -u DATABASE_URL_MIGRASI node "$CLI" muat-legal --folder "${LEGAL_DIR:-docs/legal}" "$@" ||
  echo "  ⚠ muat dokumen legal GAGAL: rute persetujuan S&K bisa 503."

echo "✓ Database siap"
