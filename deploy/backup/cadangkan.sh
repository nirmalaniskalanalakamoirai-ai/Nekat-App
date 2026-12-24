#!/bin/sh
# Satu kali cadangan database NEKAT (T-045b). Dijalankan di container `backup` (image postgres, user postgres):
#   otomatis oleh jadwal.sh, atau manual: ./nekat.sh cadangkan
# Koneksi dari env libpq: PGHOST PGUSER PGPASSWORD PGDATABASE (tidak pernah dicetak).
#
# Hasil di $CADANGAN_DIR:
#   harian/nekat-<UTC>.dump        pg_dump format custom (terkompresi), diverifikasi `pg_restore --list`
#   harian/nekat-<UTC>.dump.sha256 checksum
#   harian/nekat-<UTC>.peran.sql   daftar role (tanpa password) — untuk server baru dengan role T-056
#   mingguan/…                     salinan cadangan hari CADANGAN_HARI_MINGGUAN
#   .terakhir-berhasil             penanda waktu (dibaca sehat.sh)
# Rotasi: simpan CADANGAN_SIMPAN_HARIAN (bawaan 7) harian + CADANGAN_SIMPAN_MINGGUAN (bawaan 4) mingguan.
set -eu
umask 077

DIR="${CADANGAN_DIR:-/cadangan}"
SIMPAN_HARIAN="${CADANGAN_SIMPAN_HARIAN:-7}"
SIMPAN_MINGGUAN="${CADANGAN_SIMPAN_MINGGUAN:-4}"
HARI_MINGGUAN="${CADANGAN_HARI_MINGGUAN:-7}"

mkdir -p "$DIR/harian" "$DIR/mingguan"
cap="$(date -u +%Y%m%dT%H%M%SZ)"
nama="nekat-${cap}"
tujuan="$DIR/harian/${nama}.dump"
sementara="$DIR/harian/.${nama}.sebagian"

hapus_sementara() { rm -f "$sementara" "$sementara.peran"; }
trap hapus_sementara EXIT
trap 'exit 1' INT TERM
# Sisa berkas setengah jadi dari proses yang dulu terputus (mis. container dimatikan saat pg_dump).
find "$DIR/harian" -maxdepth 1 -name '.nekat-*.sebagian*' -mmin +60 -exec rm -f {} + 2>/dev/null || true

echo "[cadangan] mulai ${nama}"
# --create: ikut menyimpan CREATE DATABASE + hak tingkat database (mis. GRANT CREATE untuk nekat_migrator,
# T-056) agar pemulihan penuh tidak kehilangan hak itu. Uji pulih (database lain) mengabaikan bagian ini.
pg_dump --format=custom --compress=6 --create --no-password --file="$sementara"
# Verifikasi berkas bisa dibaca pg_restore (daftar isi) sebelum dianggap berhasil.
pg_restore --list "$sementara" >/dev/null
pg_dumpall --roles-only --no-role-passwords --no-password --database="${PGDATABASE:-postgres}" >"$sementara.peran"

mv "$sementara.peran" "$DIR/harian/${nama}.peran.sql"
mv "$sementara" "$tujuan"
(cd "$DIR/harian" && sha256sum "${nama}.dump" >"${nama}.dump.sha256")

if [ "$(date -u +%u)" = "$HARI_MINGGUAN" ]; then
  for f in "${nama}.dump" "${nama}.dump.sha256" "${nama}.peran.sql"; do
    ln -f "$DIR/harian/$f" "$DIR/mingguan/$f" 2>/dev/null || cp -p "$DIR/harian/$f" "$DIR/mingguan/$f"
  done
  echo "[cadangan] juga disimpan sebagai cadangan mingguan"
fi

# Rotasi: nama berkas memuat waktu UTC → urutan nama = urutan waktu. Hapus yang tertua di luar jatah.
rotasi() {
  folder="$1"
  simpan="$2"
  # Glob tanpa cocok menghasilkan pola apa adanya → disaring grep.
  printf '%s\n' "$folder"/nekat-*.dump | grep -E '/nekat-[0-9]{8}T[0-9]{6}Z\.dump$' | sort -r |
    tail -n +"$((simpan + 1))" | while read -r lama; do
      dasar="${lama%.dump}"
      rm -f "$lama" "$lama.sha256" "$dasar.peran.sql"
      echo "[cadangan] rotasi: hapus $(basename "$folder")/$(basename "$lama")"
    done
}
rotasi "$DIR/harian" "$SIMPAN_HARIAN"
rotasi "$DIR/mingguan" "$SIMPAN_MINGGUAN"

date -u +%s >"$DIR/.terakhir-berhasil"
ukuran="$(du -h "$tujuan" | cut -f1)"
echo "[cadangan] ✓ selesai harian/${nama}.dump (${ukuran})"
