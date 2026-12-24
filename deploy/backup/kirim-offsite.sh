#!/usr/bin/env bash
# Salinan cadangan ke LUAR server (opsional, T-045b). Berjalan di server (bukan di container), memakai rclone.
# Tanpa ini, cadangan hilang bila server/VM terhapus. Panduan §9c.
#
# Persiapan sekali (di server):
#   sudo apt-get install -y rclone
#   sudo rclone config          → buat remote penyimpanan (mis. Google Drive "gdrive"), lalu remote TERENKRIPSI
#                                 jenis "crypt" di atasnya (mis. "nekat-aman" → gdrive:nekat-cadangan).
#                                 Cadangan berisi data pribadi pembeli: WAJIB lewat remote crypt.
#                                 Simpan DUA nilai crypt di pengelola sandi: `password` DAN `password2` (salt).
#                                 Keduanya wajib untuk membaca cadangan dari server baru; hilang = cadangan
#                                 luar server tidak bisa dibuka.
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
# copy (bukan sync): berkas yang dirotasi di server TIDAK ikut terhapus di tujuan (melindungi dari
# penghapusan tak sengaja di server). Retensi di tujuan diatur terpisah: saran simpan harian 30 hari dan
# mingguan 6 bulan, mis. bulanan jalankan
#   sudo rclone delete <RCLONE_TUJUAN>harian --min-age 30d; sudo rclone delete <RCLONE_TUJUAN>mingguan --min-age 180d
# (hanya bila disetujui pemilik: data pribadi tidak disimpan lebih lama dari perlu, Kebijakan Privasi).
rclone copy cadangan/harian "${dasar}harian" --include 'nekat-*' --immutable --log-level NOTICE
rclone copy cadangan/mingguan "${dasar}mingguan" --include 'nekat-*' --immutable --log-level NOTICE
echo "✓ selesai"
