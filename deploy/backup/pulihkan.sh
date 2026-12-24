#!/bin/sh
# PULIHKAN database aktif dari cadangan (T-045b). MENGGANTI SELURUH ISI database `nekat`.
# Jangan dijalankan langsung: pakai `./nekat.sh pulihkan <berkas>` yang meminta konfirmasi, membuat cadangan
# pengaman dulu, menghentikan api & worker, lalu menjalankan skrip ini di container `backup`.
set -eu

DIR="${CADANGAN_DIR:-/cadangan}"
DB="${PGDATABASE:-nekat}"

if [ "${NEKAT_KONFIRMASI_PULIH:-}" != "PULIHKAN" ]; then
  echo "✗ Jalankan lewat ./nekat.sh pulihkan <berkas> (butuh konfirmasi)."
  exit 1
fi
[ "$#" -ge 1 ] || {
  echo "Pemakaian: pulihkan.sh harian/nekat-….dump"
  exit 1
}
case "$1" in
  /*) berkas="$1" ;;
  *) berkas="$DIR/$1" ;;
esac
[ -f "$berkas" ] || {
  echo "✗ Berkas tidak ada: $berkas"
  exit 1
}

if [ -f "$berkas.sha256" ]; then
  (cd "$(dirname "$berkas")" && sha256sum -c --quiet "$(basename "$berkas").sha256") || {
    echo "✗ Checksum TIDAK cocok: berkas rusak, pemulihan dibatalkan"
    exit 1
  }
  echo "  ✓ checksum sha256 cocok"
fi
# Uji baca dulu sebelum database aktif dihapus.
pg_restore --list "$berkas" >/dev/null

peran="${berkas%.dump}.peran.sql"
if [ -f "$peran" ]; then
  echo "→ Role dari cadangan (password tidak ikut dicadangkan)"
  # Galat "role … already exists" wajar (role sudah ada); galat lain ditampilkan sebagai peringatan.
  galat_peran="$(psql --no-password -X -q -d postgres -f "$peran" 2>&1 >/dev/null | grep -v 'already exists' || true)"
  if [ -n "$galat_peran" ]; then
    echo "  ⚠ sebagian role tidak bisa dibuat (pemulihan tetap lanjut; cek pesan di bawah):"
    printf '%s\n' "$galat_peran" | head -n 20 | sed 's/^/    /'
  fi
  echo "  • Role baru dari cadangan tanpa password: setelah ini jalankan ./nekat.sh siapkan-peran bila memakai role T-056."
fi

echo "→ Mengganti database ${DB}"
dropdb --no-password --maintenance-db=postgres --if-exists --force "$DB"
if pg_restore --list --create "$berkas" | grep -q "DATABASE - ${DB} "; then
  # Cadangan berisi CREATE DATABASE + hak tingkat database → dibuat ulang persis (pemilik & GRANT).
  # --create tidak bisa digabung --single-transaction; gagal di tengah = pulihkan cadangan pengaman.
  pg_restore --no-password --exit-on-error --create --dbname=postgres "$berkas"
else
  createdb --no-password --maintenance-db=postgres --owner="${PGUSER:-nekat}" "$DB"
  pg_restore --no-password --exit-on-error --single-transaction --dbname="$DB" "$berkas"
  echo "  • cadangan lama tanpa hak tingkat database: bila memakai role T-056, jalankan ./nekat.sh siapkan-peran"
fi
echo "✓ Database ${DB} dipulihkan dari ${berkas#"$DIR"/}"
