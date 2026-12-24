#!/bin/sh
# UJI PULIH (T-045b): membuktikan cadangan benar-benar bisa dipulihkan, TANPA menyentuh database aktif.
#   ./nekat.sh uji-pulih [harian/nekat-….dump]      (bawaan: cadangan harian terbaru)
# Langkah: cek sha256 → buat database sementara `nekat_uji_pulih` → pg_restore → bandingkan jumlah tabel,
# migrasi, dan baris beberapa tabel inti dengan database aktif → hapus database sementara.
# Jalankan sebulan sekali dan setelah mengubah apa pun soal cadangan; catat hasilnya (panduan §9b).
set -eu

DIR="${CADANGAN_DIR:-/cadangan}"
UJI="nekat_uji_pulih"
AKTIF="${PGDATABASE:-nekat}"

if [ "$#" -ge 1 ] && [ -n "$1" ]; then
  case "$1" in
    /*) berkas="$1" ;;
    *) berkas="$DIR/$1" ;;
  esac
else
  terbaru="$(printf '%s\n' "$DIR"/harian/nekat-*.dump | grep -E '/nekat-[0-9]{8}T[0-9]{6}Z\.dump$' | sort -r | head -n 1 || true)"
  if [ -z "$terbaru" ]; then
    echo "✗ Belum ada cadangan di $DIR/harian. Jalankan dulu: ./nekat.sh cadangkan"
    exit 1
  fi
  berkas="$terbaru"
fi
[ -f "$berkas" ] || {
  echo "✗ Berkas tidak ada: $berkas"
  exit 1
}

echo "→ Berkas: ${berkas#"$DIR"/}"
if [ -f "$berkas.sha256" ]; then
  (cd "$(dirname "$berkas")" && sha256sum -c --quiet "$(basename "$berkas").sha256") ||
    {
      echo "✗ Checksum TIDAK cocok: berkas rusak"
      exit 1
    }
  echo "  ✓ checksum sha256 cocok"
else
  echo "  • tidak ada berkas .sha256 (dilewati)"
fi

bersihkan() { dropdb --if-exists --force "$UJI" >/dev/null 2>&1 || true; }
trap bersihkan EXIT
bersihkan
createdb "$UJI"
echo "→ Memulihkan ke database sementara ${UJI}…"
pg_restore --no-password --exit-on-error --no-owner --no-privileges --dbname="$UJI" "$berkas"
echo "  ✓ pg_restore tanpa galat"

hitung() {
  # $1 = database, $2 = SQL → satu angka
  psql --no-password -X -A -t -v ON_ERROR_STOP=1 -d "$1" -c "$2"
}
SQL_TABEL="SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'"
SQL_MIGRASI="SELECT count(*) FROM public.__drizzle_migrations"

t_uji="$(hitung "$UJI" "$SQL_TABEL")"
t_aktif="$(hitung "$AKTIF" "$SQL_TABEL")"
m_uji="$(hitung "$UJI" "$SQL_MIGRASI")"
m_aktif="$(hitung "$AKTIF" "$SQL_MIGRASI")"
echo "  tabel public : pulih ${t_uji} / aktif ${t_aktif}"
echo "  migrasi      : pulih ${m_uji} / aktif ${m_aktif}"
hasil=0
if [ "$t_uji" -lt 1 ] || [ "$m_uji" -lt 1 ]; then
  echo "  ✗ hasil pulih kosong"
  hasil=1
fi
if [ "$m_uji" -gt "$m_aktif" ]; then
  echo "  ✗ cadangan punya migrasi lebih banyak dari database aktif (berkas dari server lain?)"
  hasil=1
elif [ "$m_uji" -lt "$m_aktif" ]; then
  echo "  • database aktif sudah dimigrasi lebih baru dari cadangan ini (wajar setelah update)"
fi

# Jumlah baris tabel inti (yang ada). Angka pulih ≤ aktif wajar (data bertambah setelah cadangan dibuat).
for tabel in akun produk grup peserta_grup invoice pembayaran ledger_saldo dokumen_legal zona; do
  ada="$(hitung "$UJI" "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='${tabel}'")"
  if [ "$ada" = "1" ]; then
    echo "  baris ${tabel}: pulih $(hitung "$UJI" "SELECT count(*) FROM public.\"${tabel}\"") / aktif $(hitung "$AKTIF" "SELECT count(*) FROM public.\"${tabel}\"")"
  fi
done

if [ "$hasil" = 0 ]; then
  echo "✓ UJI PULIH BERHASIL ($(date -u +%FT%TZ)) — catat tanggal & nama berkas di log operasi."
else
  echo "✗ UJI PULIH GAGAL — cadangan tidak bisa diandalkan. Periksa log container backup."
fi
exit "$hasil"
