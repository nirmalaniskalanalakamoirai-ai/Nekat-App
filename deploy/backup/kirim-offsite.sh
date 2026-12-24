#!/usr/bin/env bash
# Salinan cadangan ke LUAR server (opsional, T-045b). Berjalan di server (bukan di container), memakai rclone.
# Tanpa ini, cadangan hilang bila server/VM terhapus. Panduan §9c.
#
# Persiapan sekali (di server):
#   sudo apt-get install -y rclone
#   sudo rclone config          → buat remote penyimpanan (mis. Google Drive "gdrive"), lalu remote TERENKRIPSI
#                                 jenis "crypt" di atasnya (mis. "nekat-aman" → gdrive:nekat-cadangan).
#                                 Cadangan berisi data pribadi pembeli: WAJIB lewat remote crypt.
#   isi RCLONE_TUJUAN di deploy/.env.produksi, mis. RCLONE_TUJUAN=nekat-aman:
#
# Jalankan (sebagai root, karena berkas cadangan milik user postgres container dan hanya bisa dibaca root):
#   sudo bash deploy/backup/kirim-offsite.sh
# Otomatis tiap hari 1 jam setelah cadangan (sudo crontab -e):
#   30 20 * * * cd /opt/nekat/deploy && bash backup/kirim-offsite.sh >> /var/log/nekat-offsite.log 2>&1
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ENV_FILE=".env.produksi"
tujuan="$(grep -E '^RCLONE_TUJUAN=' "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d "\"'" || true)"

if [[ -z "$tujuan" ]]; then
  echo "• RCLONE_TUJUAN kosong di $ENV_FILE: salinan luar server tidak dikirim (lihat panduan §9c)."
  exit 0
fi
if ! command -v rclone >/dev/null 2>&1; then
  echo "✗ rclone belum terpasang: sudo apt-get install -y rclone"
  exit 1
fi

# "remote:" → "remote:harian"; "remote:folder" / "remote:folder/" → "remote:folder/harian".
if [[ "$tujuan" == *: ]]; then dasar="$tujuan"; else dasar="${tujuan%/}/"; fi

echo "→ $(date -u +%FT%TZ) kirim cadangan ke ${tujuan%%:*}: (isi berkas tidak dicetak)"
# copy (bukan sync): berkas yang dirotasi di server TIDAK ikut terhapus di tujuan. Hapus manual / atur
# lifecycle di penyimpanan tujuan bila kuota menipis.
rclone copy cadangan/harian "${dasar}harian" --include 'nekat-*' --immutable --log-level NOTICE
rclone copy cadangan/mingguan "${dasar}mingguan" --include 'nekat-*' --immutable --log-level NOTICE
echo "✓ selesai"
