#!/usr/bin/env bash
# Lingkungan uji GitHub Codespaces NEKAT (T-050). Pengganti sementara staging berbayar.
# Panduan untuk pemilik (dari HP): docs/panduan/codespaces-xendit.md
#
# Pemakaian (di Terminal codespace):
#   bash scripts/codespace-mulai.sh            # = mulai: build, migrasi, jalankan API + worker + web
#   bash scripts/codespace-mulai.sh siapkan    # pasang pnpm & dependensi, buat .env.codespace (otomatis saat dibuat)
#   bash scripts/codespace-mulai.sh berhenti   # hentikan API, worker, web
#   bash scripts/codespace-mulai.sh status     # cek konfigurasi + proses (= scripts/cek-konfigurasi.sh)
#   bash scripts/codespace-mulai.sh log [api|worker|web]   # 80 baris log terakhir
#   bash scripts/codespace-mulai.sh admin      # buat akun admin owner (interaktif, butuh aplikasi authenticator)
#   bash scripts/codespace-mulai.sh otp 0812…  # kode OTP login pembeli terakhir (WA mode log: tidak dikirim ke WA)
#   bash scripts/codespace-mulai.sh publik     # jadikan port web Public (untuk webhook Xendit)
#   bash scripts/codespace-mulai.sh privat     # kembalikan port web ke Private
#
# Proses: API (127.0.0.1:3000), worker (pg-boss), web = `vite preview` (5173) yang meneruskan /api ke API.
# Jadi SATU alamat publik (port 5173) melayani halaman + API + webhook Xendit.
set -euo pipefail
# shellcheck source=scripts/codespace-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/codespace-env.sh"

cd "$NEKAT_ROOT"
mkdir -p "$NEKAT_STATE"
export PATH="$HOME/.local/bin:$PATH"

pastikan_pnpm() {
  local ingin
  ingin="$(node -p 'require("./package.json").packageManager.split("@")[1]')"
  if ! command -v pnpm >/dev/null 2>&1 || [[ "$(pnpm -v 2>/dev/null)" != "$ingin" ]]; then
    echo "→ Memasang pnpm ${ingin} lewat corepack"
    mkdir -p "$HOME/.local/bin"
    corepack enable --install-directory "$HOME/.local/bin" pnpm
  fi
  local nvmrc
  nvmrc="$(tr -d '[:space:]' <.nvmrc)"
  if [[ "$(node -v)" != "v${nvmrc}" ]]; then
    echo "  • Peringatan: Node $(node -v) berbeda dari .nvmrc (v${nvmrc}). Samakan versi di .devcontainer/devcontainer.json."
  fi
}

siapkan() {
  pastikan_pnpm
  echo "→ Memasang dependensi (lockfile beku)"
  pnpm install --frozen-lockfile
  buat_env_file
}

tunggu_db() {
  local url hostport host port i
  url="${DATABASE_URL#*@}"
  hostport="${url%%/*}"
  host="${hostport%%:*}"
  port="${hostport##*:}"
  [[ "$port" == "$hostport" ]] && port=5432
  for i in $(seq 1 60); do
    if (exec 3<>"/dev/tcp/${host}/${port}") 2>/dev/null; then
      return 0
    fi
    sleep 1
    [[ "$i" == 1 ]] && echo "→ Menunggu PostgreSQL…"
  done
  echo "✗ PostgreSQL tidak bisa dihubungi. Coba: Codespaces > Rebuild container."
  return 1
}

hentikan() {
  local nama pid
  for nama in web worker api; do
    if [[ -f "$NEKAT_STATE/$nama.pid" ]]; then
      pid="$(cat "$NEKAT_STATE/$nama.pid")"
      # setsid → pid = id grup proses; hentikan seluruh grup (termasuk anak proses).
      if kill -0 "$pid" 2>/dev/null; then
        kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
        for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
        kill -KILL -- "-$pid" 2>/dev/null || true
      fi
      rm -f "$NEKAT_STATE/$nama.pid"
    fi
  done
}

jalankan_latar() {
  # $1 = nama, $2 = direktori kerja, sisanya = perintah. Log: $NEKAT_STATE/<nama>.log
  # `exec` agar pid yang dicatat = pid proses app (setsid → juga id grup prosesnya), tanpa shell perantara
  # yang ikut memegang stdout/kunci. 9>&- : proses latar tidak memegang kunci flock milik `mulai`.
  local nama="$1" dir="$2"
  shift 2
  (
    cd "$dir" || exit 1
    exec setsid nohup "$@" >"$NEKAT_STATE/$nama.log" 2>&1 </dev/null 9>&-
  ) &
  echo $! >"$NEKAT_STATE/$nama.pid"
}

tunggu_http() {
  local nama="$1" url="$2" i
  for i in $(seq 1 90); do
    if curl -fsS -o /dev/null --max-time 3 "$url" 2>/dev/null; then
      echo "  ✓ ${nama} siap"
      return 0
    fi
    sleep 1
  done
  echo "  ✗ ${nama} tidak menjawab. Lihat: bash scripts/codespace-mulai.sh log ${nama}"
  tail -n 20 "$NEKAT_STATE/${nama}.log" 2>/dev/null || true
  return 1
}

mulai() {
  exec 9>"$NEKAT_STATE/kunci"
  if ! flock -n 9; then
    echo "Proses mulai lain sedang berjalan; tunggu sampai selesai."
    exit 1
  fi
  if [[ ! -d node_modules ]]; then
    siapkan
  else
    pastikan_pnpm
  fi
  susun_env
  hentikan

  echo "→ Build semua paket (web memakai alamat ${APP_BASE_URL})"
  pnpm build >"$NEKAT_STATE/build.log" 2>&1 || {
    tail -n 40 "$NEKAT_STATE/build.log"
    echo "✗ Build gagal (log lengkap: $NEKAT_STATE/build.log)"
    exit 1
  }

  # Kunci Xendit tidak sah → jangan biarkan API gagal start; pakai gateway palsu + beri tahu.
  if [[ "$PEMBAYARAN_GATEWAY" == "xendit" ]] &&
    ! node scripts/cek-konfigurasi.js --hanya-pembayaran --diam; then
    echo "✗ Secret Xendit tidak sah (detail: bash scripts/cek-konfigurasi.sh). Sementara memakai gateway PALSU."
    node scripts/cek-konfigurasi.js --hanya-pembayaran || true
    pakai_gateway_palsu "secret Xendit tidak sah (lihat cek di atas)"
  fi

  tunggu_db
  echo "→ Migrasi & data referensi"
  node packages/db/dist/cli.js migrasi
  node packages/db/dist/cli.js seed
  node packages/db/dist/cli.js sinkron-lokasi --config "$LOKASI_CONFIG" --izinkan-uji ||
    echo "  • sinkron lokasi gagal (zona/drop point uji); app tetap dijalankan"
  node packages/db/dist/cli.js muat-legal --folder "$LEGAL_DIR" --izinkan-draf ||
    echo "  • muat dokumen legal gagal; rute persetujuan S&K bisa 503"

  echo "→ Menjalankan API, worker, web"
  jalankan_latar api "$NEKAT_ROOT" node apps/api/dist/server.js
  # Worker tidak membaca token callback (least privilege, T-030).
  jalankan_latar worker "$NEKAT_ROOT" env -u XENDIT_CALLBACK_TOKEN node apps/worker/dist/main.js
  jalankan_latar web "$NEKAT_ROOT/apps/web" \
    node_modules/.bin/vite preview --host 127.0.0.1 --port "$NEKAT_PORT_WEB" --strictPort

  local hasil=0
  tunggu_http api "http://127.0.0.1:${NEKAT_PORT_API}/health" || hasil=1
  tunggu_http web "http://127.0.0.1:${NEKAT_PORT_WEB}/" || hasil=1
  sleep 2
  if ! kill -0 "$(cat "$NEKAT_STATE/worker.pid")" 2>/dev/null; then
    echo "  ✗ worker berhenti. Lihat: bash scripts/codespace-mulai.sh log worker"
    tail -n 20 "$NEKAT_STATE/worker.log" || true
    hasil=1
  else
    echo "  ✓ worker berjalan"
  fi

  echo
  export NEKAT_PORT_WEB
  node scripts/cek-konfigurasi.js || hasil=1
  echo
  if [[ "$PEMBAYARAN_GATEWAY" != "xendit" ]]; then
    echo "CATATAN: pembayaran memakai gateway PALSU (${NEKAT_ALASAN_GATEWAY}). Webhook Xendit menjawab 503."
  fi
  if [[ "$hasil" == 0 ]]; then
    echo "SIAP. Buka alamat 'Aplikasi' di atas. Untuk webhook Xendit, port ${NEKAT_PORT_WEB} harus Public."
  else
    echo "ADA MASALAH. Lihat pesan ✗ di atas; panduan: docs/panduan/codespaces-xendit.md (Masalah umum)."
  fi
  return "$hasil"
}

ubah_visibilitas() {
  local vis="$1"
  if [[ -z "${CODESPACE_NAME:-}" ]]; then
    echo "Bukan di Codespaces."
    return 1
  fi
  if gh codespace ports visibility "${NEKAT_PORT_WEB}:${vis}" -c "$CODESPACE_NAME"; then
    echo "✓ Port ${NEKAT_PORT_WEB} sekarang ${vis}."
  else
    echo "✗ Tidak bisa mengubah otomatis. Ubah lewat tab PORTS (panduan langkah 6)."
    return 1
  fi
}

perintah="${1:-mulai}"
case "$perintah" in
  siapkan) siapkan ;;
  mulai) mulai ;;
  berhenti)
    hentikan
    echo "✓ API, worker, web dihentikan. Hentikan juga codespace-nya agar kuota tidak terpakai."
    ;;
  status | cek) exec bash scripts/cek-konfigurasi.sh ;;
  log)
    nama="${2:-api}"
    case "$nama" in api | worker | web | build) tail -n 80 "$NEKAT_STATE/$nama.log" ;;
      *) echo "Pilih: api | worker | web | build"; exit 1 ;;
    esac
    ;;
  admin)
    susun_env
    node apps/api/dist/cli-admin.js buat --peran owner
    ;;
  otp)
    if [[ -z "${2:-}" ]]; then
      echo "Pemakaian: bash scripts/codespace-mulai.sh otp 08xxxxxxxxxx"
      exit 1
    fi
    # Endpoint dev hanya ada di NODE_ENV development + WA_MODE=log. Nomor dikirim lewat body (bukan URL).
    node -e '
      const nomorHp = process.argv[1];
      fetch("http://127.0.0.1:" + process.argv[2] + "/api/dev/otp-terakhir", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nomorHp }),
      })
        .then((r) => r.json())
        .then((j) => console.log(j.kode ? "Kode OTP: " + j.kode : "Belum ada kode untuk nomor itu (minta kode dulu di aplikasi)."))
        .catch(() => { console.log("API belum hidup."); process.exit(1); });
    ' "$2" "$NEKAT_PORT_API"
    ;;
  publik) ubah_visibilitas public ;;
  privat) ubah_visibilitas private ;;
  *)
    sed -n '4,14p' "$0"
    exit 1
    ;;
esac
