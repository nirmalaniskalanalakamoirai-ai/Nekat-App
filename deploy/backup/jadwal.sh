#!/bin/sh
# Penjadwal cadangan harian di container `backup` (T-045b). Tanpa cron: tidur sampai CADANGAN_JAM_UTC
# berikutnya (bawaan 19:30 UTC = 02:30 WIB), lalu jalankan cadangkan.sh. Gagal = dicatat, coba lagi besok
# (status tidak sehat terlihat di `./nekat.sh status` lewat sehat.sh).
set -eu

JAM="${CADANGAN_JAM_UTC:-19:30}"
DIR="${CADANGAN_DIR:-/cadangan}"
SKRIP="$(dirname "$0")"

case "$JAM" in
  [0-2][0-9]:[0-5][0-9]) ;;
  *)
    echo "[jadwal] CADANGAN_JAM_UTC harus HH:MM (UTC), sekarang '${JAM}'"
    exit 1
    ;;
esac

jalankan() {
  sh "$SKRIP/cadangkan.sh" || echo "[jadwal] ✗ cadangan GAGAL $(date -u +%FT%TZ); dicoba lagi pada jadwal berikutnya"
}

# Saat container (re)start: bila belum ada cadangan berhasil dalam 24 jam terakhir, langsung cadangkan.
terakhir="$(cat "$DIR/.terakhir-berhasil" 2>/dev/null || echo 0)"
case "$terakhir" in '' | *[!0-9]*) terakhir=0 ;; esac
if [ $(($(date -u +%s) - terakhir)) -gt 86400 ]; then
  echo "[jadwal] belum ada cadangan 24 jam terakhir → cadangkan sekarang"
  jalankan
fi

while true; do
  sekarang="$(date -u +%s)"
  target="$(date -u -d "today ${JAM}" +%s)"
  if [ "$target" -le "$sekarang" ]; then
    target="$(date -u -d "tomorrow ${JAM}" +%s)"
  fi
  echo "[jadwal] cadangan berikutnya $(date -u -d "@${target}" +%FT%TZ)"
  sleep $((target - sekarang))
  jalankan
done
