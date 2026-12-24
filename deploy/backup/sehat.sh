#!/bin/sh
# HEALTHCHECK container `backup`: sehat bila cadangan terakhir yang berhasil berumur ≤ 26 jam.
DIR="${CADANGAN_DIR:-/cadangan}"
terakhir="$(cat "$DIR/.terakhir-berhasil" 2>/dev/null || echo 0)"
case "$terakhir" in '' | *[!0-9]*) terakhir=0 ;; esac
umur=$(($(date -u +%s) - terakhir))
if [ "$umur" -le 93600 ]; then
  echo "cadangan terakhir $((umur / 3600)) jam lalu"
  exit 0
fi
echo "cadangan terakhir lebih dari 26 jam lalu / belum pernah"
exit 1
