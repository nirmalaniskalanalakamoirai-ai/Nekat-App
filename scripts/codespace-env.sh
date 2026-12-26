# shellcheck shell=bash
# Pustaka env lingkungan uji Codespaces NEKAT (T-050). Di-`source` oleh codespace-mulai.sh dan
# cek-konfigurasi.sh, tidak dijalankan langsung.
#
# Aturan rahasia (CLAUDE.md #6, ADR-0001 §6):
# - Kunci Xendit HANYA dari Codespaces secrets (muncul sebagai env var di container). Tidak pernah
#   ditulis ke file, tidak pernah dicetak.
# - Kunci lokal (HMAC login, admin, versi harga) dibuat ACAK sekali per codespace di .env.codespace
#   (diabaikan git lewat pola `.env.*`), izin file 600. Bukan kunci produksi; hilang bila codespace dihapus.

NEKAT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NEKAT_ENV_FILE="${NEKAT_ROOT}/.env.codespace"
NEKAT_STATE="${NEKAT_STATE:-/tmp/nekat-codespace}"
NEKAT_PORT_WEB=5173
NEKAT_PORT_API=3000
NEKAT_NAMA_MERCHANT_BAWAAN="NEKAT Uji Coba"

# URL https publik port Codespaces; di luar Codespaces: http://localhost:PORT.
url_port() {
  local port="$1"
  local domain="${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}"
  if [[ -n "${CODESPACE_NAME:-}" && -n "$domain" ]]; then
    printf 'https://%s-%s.%s' "$CODESPACE_NAME" "$port" "$domain"
  else
    printf 'http://localhost:%s' "$port"
  fi
}

url_webhook() {
  printf '%s/api/webhook/xendit' "$(url_port "$NEKAT_PORT_WEB")"
}

acak_base64() {
  # $1 = jumlah byte. Satu baris, tanpa pembungkus.
  head -c "$1" /dev/urandom | base64 | tr -d '\n'
}

# Membuat .env.codespace bila belum ada. Tidak menimpa file lama (kunci admin TOTP terenkripsi & akun
# pembeli bergantung pada kunci yang sama).
buat_env_file() {
  if [[ -f "$NEKAT_ENV_FILE" ]]; then
    lengkapi_env_file
    return 0
  fi
  local lama
  lama="$(umask)"
  umask 077
  {
    echo "# DIBUAT OTOMATIS oleh scripts/codespace-mulai.sh (T-050). JANGAN di-commit (diabaikan git)."
    echo "# Kunci acak khusus codespace ini. Kunci Xendit TIDAK ada di sini (dari Codespaces secrets)."
    echo "NODE_ENV='development'"
    echo "TZ='UTC'"
    echo "LOG_LEVEL='info'"
    echo "# API hanya di loopback; dari luar hanya lewat proxy Vite di port ${NEKAT_PORT_WEB}."
    echo "HOST='127.0.0.1'"
    echo "PORT='${NEKAT_PORT_API}'"
    echo "# Proxy Vite (127.0.0.1/::1) = satu-satunya hop tepercaya. Lihat docs/panduan/codespaces-xendit.md."
    echo "TRUST_PROXY='127.0.0.1,::1'"
    echo "DATABASE_URL='postgres://nekat:nekat@localhost:5432/nekat'"
    echo "LOKASI_CONFIG='config/lokasi.example.json'"
    echo "LEGAL_DIR='docs/legal'"
    echo "INVENTORY_SOURCE='local'"
    echo "WA_MODE='log'"
    echo "ADMIN_TOTP_KUNCI='$(acak_base64 32)'"
    echo "ADMIN_TOTP_KUNCI_VERSI='1'"
    echo "ADMIN_HMAC_KUNCI='$(acak_base64 32)'"
    echo "HP_HMAC_KUNCI='$(acak_base64 32)'"
    echo "HP_HMAC_KUNCI_VERSI='1'"
    echo "OTP_KODE_KUNCI='$(acak_base64 32)'"
    echo "OTP_KODE_KUNCI_VERSI='1'"
    echo "SESI_PEMBELI_KUNCI='$(acak_base64 32)'"
    echo "VERSI_HARGA_KUNCI='$(acak_base64 48)'"
    echo "KODE_AMBIL_KUNCI='$(acak_base64 32)'"
    echo "# Token endpoint kode OTP dev: tanpa header ini /api/dev/otp-terakhir menjawab 404 (port Public)."
    echo "DEV_OTP_TOKEN='$(acak_base64 32)'"
  } >"${NEKAT_ENV_FILE}.baru"
  mv "${NEKAT_ENV_FILE}.baru" "$NEKAT_ENV_FILE"
  chmod 600 "$NEKAT_ENV_FILE"
  umask "$lama"
  echo "✓ .env.codespace dibuat (kunci lokal acak; tidak dicetak)."
}

# File dari versi skrip lama: tambahkan variabel yang belum ada (tanpa mengubah kunci lama).
lengkapi_env_file() {
  if ! grep -q '^DEV_OTP_TOKEN=' "$NEKAT_ENV_FILE"; then
    echo "DEV_OTP_TOKEN='$(acak_base64 32)'" >>"$NEKAT_ENV_FILE"
    echo "✓ DEV_OTP_TOKEN ditambahkan ke .env.codespace (tidak dicetak)."
  fi
  # T-062: kode ambil drop point (file lama belum punya kunci ini).
  if ! grep -q '^KODE_AMBIL_KUNCI=' "$NEKAT_ENV_FILE"; then
    echo "KODE_AMBIL_KUNCI='$(acak_base64 32)'" >>"$NEKAT_ENV_FILE"
    echo "✓ KODE_AMBIL_KUNCI ditambahkan ke .env.codespace (tidak dicetak)."
  fi
  # T-057: cek-konfigurasi menolak TRUST_PROXY kosong; API di loopback di belakang proxy Vite.
  if ! grep -q '^HOST=' "$NEKAT_ENV_FILE"; then
    echo "HOST='127.0.0.1'" >>"$NEKAT_ENV_FILE"
  fi
  if ! grep -q '^TRUST_PROXY=' "$NEKAT_ENV_FILE"; then
    echo "TRUST_PROXY='127.0.0.1,::1'" >>"$NEKAT_ENV_FILE"
    echo "✓ TRUST_PROXY ditambahkan ke .env.codespace (proxy Vite lokal)."
  fi
}

# Memuat env untuk proses app ke shell ini (export). Memutuskan gateway pembayaran.
susun_env() {
  buat_env_file
  set -a
  # shellcheck source=/dev/null
  . "$NEKAT_ENV_FILE"
  set +a
  # Hanya untuk uji lokal di luar Codespaces (mis. PostgreSQL di port lain).
  if [[ -n "${NEKAT_DATABASE_URL:-}" ]]; then
    export DATABASE_URL="$NEKAT_DATABASE_URL"
  fi
  # Satu-satunya Origin yang boleh memanggil API login/admin = URL halaman (port web).
  APP_BASE_URL="$(url_port "$NEKAT_PORT_WEB")"
  VITE_BASE_URL_PUBLIK="$APP_BASE_URL"
  export APP_BASE_URL VITE_BASE_URL_PUBLIK

  if [[ -z "${PEMBAYARAN_NAMA_MERCHANT:-}" ]]; then
    export PEMBAYARAN_NAMA_MERCHANT="$NEKAT_NAMA_MERCHANT_BAWAAN"
  fi
  if [[ -n "${XENDIT_SECRET_KEY:-}" && -n "${XENDIT_CALLBACK_TOKEN:-}" ]]; then
    export PEMBAYARAN_GATEWAY="xendit"
    export NEKAT_ALASAN_GATEWAY=""
  else
    pakai_gateway_palsu "secret XENDIT_SECRET_KEY dan/atau XENDIT_CALLBACK_TOKEN belum diisi di Codespaces secrets"
  fi
}

pakai_gateway_palsu() {
  export PEMBAYARAN_GATEWAY="palsu"
  export NEKAT_ALASAN_GATEWAY="$1"
  # Kunci setengah jadi/tidak sah tidak diteruskan ke app (API akan gagal start karenanya).
  unset XENDIT_SECRET_KEY XENDIT_CALLBACK_TOKEN
}
