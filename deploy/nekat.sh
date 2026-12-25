#!/usr/bin/env bash
# Pembungkus operasi NEKAT di server (T-045b). Panduan untuk pemilik: docs/panduan/deploy-server.md
#
# Pemakaian (dari folder deploy/):
#   ./nekat.sh siapkan-env          buat .env.produksi berisi kunci acak (sekali, saat server baru);
#                                   file lama: hanya melengkapi kunci baru yang kosong (KODE_AMBIL_KUNCI)
#   ./nekat.sh mulai                build image versi git saat ini + jalankan semua (aman diulang)
#   ./nekat.sh status               status container (sehat/tidak)
#   ./nekat.sh cek                  cek konfigurasi tanpa mencetak rahasia + alamat webhook Xendit
#   ./nekat.sh log [api|worker|web|db|backup|siapkan]   200 baris log terakhir
#   ./nekat.sh admin                buat akun admin owner (interaktif, butuh aplikasi authenticator)
#   ./nekat.sh cadangkan            cadangan database sekarang
#   ./nekat.sh daftar-cadangan      daftar berkas cadangan
#   ./nekat.sh uji-pulih [berkas]   uji pulihkan cadangan ke database sementara (tidak menyentuh data aktif)
#   ./nekat.sh pulihkan <berkas>    GANTI database aktif dengan isi cadangan (minta konfirmasi)
#   ./nekat.sh perbarui             cadangkan → git pull → build → jalankan; gagal sehat = kembali otomatis
#   ./nekat.sh kembalikan           jalankan lagi versi sebelumnya (tanpa build)
#   ./nekat.sh siapkan-peran [--alihkan-pemilik]   role DB nekat_migrator & nekat_app (butuh T-056)
#   ./nekat.sh berhenti             hentikan semua container (data tetap)
#   ./nekat.sh compose <argumen…>   docker compose apa adanya dengan env & file yang benar
set -euo pipefail

DIR_DEPLOY="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR_DEPLOY"
ENV_FILE="$DIR_DEPLOY/.env.produksi"
CONTOH="$DIR_DEPLOY/.env.produksi.contoh"
F_VERSI="$DIR_DEPLOY/.versi"
F_SEBELUMNYA="$DIR_DEPLOY/.versi-sebelumnya"

dc() {
  docker compose --env-file "$ENV_FILE" -f "$DIR_DEPLOY/docker-compose.yml" "$@"
}

nilai_env() {
  # Nilai satu variabel dari .env.produksi (tanpa mengeksekusi file). Tidak pernah dicetak oleh pemanggil.
  grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- | sed -e "s/^['\"]//" -e "s/['\"]$//" || true
}

wajib_env_file() {
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "✗ $ENV_FILE belum ada. Jalankan dulu: ./nekat.sh siapkan-env"
    exit 1
  fi
  local kurang=() n
  for n in NODE_ENV NEKAT_DOMAIN ACME_EMAIL POSTGRES_PASSWORD DATABASE_URL; do
    [[ -n "$(nilai_env "$n")" ]] || kurang+=("$n")
  done
  if ((${#kurang[@]} > 0)); then
    echo "✗ Belum diisi di .env.produksi: ${kurang[*]}  (nano .env.produksi)"
    exit 1
  fi
  case "$(nilai_env NODE_ENV)" in
    staging | production) ;;
    *)
      echo "✗ NODE_ENV di .env.produksi harus staging atau production"
      exit 1
      ;;
  esac
  if [[ "$(nilai_env NEKAT_DOMAIN)" == *"://"* || "$(nilai_env NEKAT_DOMAIN)" == */* ]]; then
    echo "✗ NEKAT_DOMAIN cukup nama domain, tanpa https:// dan tanpa garis miring (mis. nekat.contoh.id)"
    exit 1
  fi
}

acak_base64() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }
acak_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

# File lama (sebelum T-062): isi KODE_AMBIL_KUNCI bila belum ada/kosong. Kunci lain TIDAK disentuh.
# Nilai tidak dicetak; diteruskan lewat ENVIRON (bukan argumen yang terlihat di `ps`).
lengkapi_kunci_baru() {
  if grep -q '^KODE_AMBIL_KUNCI=..*' "$ENV_FILE"; then
    return 0
  fi
  local lama
  lama="$(umask)"
  umask 077
  if grep -q '^KODE_AMBIL_KUNCI=' "$ENV_FILE"; then
    N_KAMBIL="$(acak_base64 32)" awk '
      /^KODE_AMBIL_KUNCI=$/ { print "KODE_AMBIL_KUNCI=" ENVIRON["N_KAMBIL"]; next }
      { print }
    ' "$ENV_FILE" >"$ENV_FILE.baru"
  else
    { cat "$ENV_FILE"; printf '\n# T-062 kode ambil drop point (otomatis)\nKODE_AMBIL_KUNCI=%s\nKODE_AMBIL_KUNCI_VERSI=1\n' \
      "$(acak_base64 32)"; } >"$ENV_FILE.baru"
  fi
  mv "$ENV_FILE.baru" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  umask "$lama"
  echo "✓ KODE_AMBIL_KUNCI ditambahkan ke $ENV_FILE (kunci acak, tidak ditampilkan). Simpan ulang salinan file ini."
}

siapkan_env() {
  if [[ -f "$ENV_FILE" ]]; then
    echo "✓ $ENV_FILE sudah ada; tidak ditimpa (kunci lama dipakai akun & admin). Ubah dengan: nano .env.produksi"
    lengkapi_kunci_baru
    return 0
  fi
  local sandi lama
  sandi="$(acak_hex 24)"
  lama="$(umask)"
  umask 077
  # Salin contoh; isi baris [otomatis] dengan nilai acak. Nilai tidak pernah dicetak ke layar, dan
  # diteruskan ke awk lewat ENVIRON (bukan `-v`, yang terlihat di daftar proses `ps`).
  N_PG="$sandi" N_HP="$(acak_base64 32)" N_OTP="$(acak_base64 32)" N_SESI="$(acak_base64 32)" \
    N_TOTP="$(acak_base64 32)" N_AHMAC="$(acak_base64 32)" N_HARGA="$(acak_base64 48)" \
    N_KAMBIL="$(acak_base64 32)" awk '
    /^POSTGRES_PASSWORD=$/ { print "POSTGRES_PASSWORD=" ENVIRON["N_PG"]; next }
    /^DATABASE_URL=$/ { print "DATABASE_URL=postgres://nekat:" ENVIRON["N_PG"] "@db:5432/nekat"; next }
    /^HP_HMAC_KUNCI=$/ { print "HP_HMAC_KUNCI=" ENVIRON["N_HP"]; next }
    /^OTP_KODE_KUNCI=$/ { print "OTP_KODE_KUNCI=" ENVIRON["N_OTP"]; next }
    /^SESI_PEMBELI_KUNCI=$/ { print "SESI_PEMBELI_KUNCI=" ENVIRON["N_SESI"]; next }
    /^ADMIN_TOTP_KUNCI=$/ { print "ADMIN_TOTP_KUNCI=" ENVIRON["N_TOTP"]; next }
    /^ADMIN_HMAC_KUNCI=$/ { print "ADMIN_HMAC_KUNCI=" ENVIRON["N_AHMAC"]; next }
    /^VERSI_HARGA_KUNCI=$/ { print "VERSI_HARGA_KUNCI=" ENVIRON["N_HARGA"]; next }
    /^KODE_AMBIL_KUNCI=$/ { print "KODE_AMBIL_KUNCI=" ENVIRON["N_KAMBIL"]; next }
    { print }
  ' "$CONTOH" >"$ENV_FILE.baru"
  mv "$ENV_FILE.baru" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  umask "$lama"
  echo "✓ .env.produksi dibuat (kunci acak, tidak ditampilkan)."
  echo "  Berikutnya: nano .env.produksi → isi NODE_ENV, NEKAT_DOMAIN, ACME_EMAIL, Xendit, WhatsApp."
  echo "  SIMPAN SALINAN file ini di tempat aman (pengelola sandi). Hilang = akun pembeli & admin tidak bisa masuk."
}

versi_git() {
  local v
  v="$(git -C "$DIR_DEPLOY/.." rev-parse --short=12 HEAD)"
  if [[ -n "$(git -C "$DIR_DEPLOY/.." status --porcelain --untracked-files=no)" ]]; then
    v="${v}-ubah"
  fi
  printf '%s' "$v"
}

versi_aktif() { cat "$F_VERSI" 2>/dev/null || true; }

tunggu_sehat() {
  # Tunggu container api sehat (maks $1 detik). 0 = sehat.
  local batas="$1" id status i
  for ((i = 0; i < batas; i += 5)); do
    id="$(dc ps -q api 2>/dev/null || true)"
    if [[ -n "$id" ]]; then
      status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)"
      [[ "$status" == "healthy" ]] && return 0
    fi
    # siapkan gagal → api tidak akan pernah start.
    id="$(dc ps -a -q siapkan 2>/dev/null || true)"
    if [[ -n "$id" ]] && [[ "$(docker inspect --format '{{.State.Status}} {{.State.ExitCode}}' "$id" 2>/dev/null)" == exited\ [1-9]* ]]; then
      echo "✗ Langkah siapkan (migrasi) gagal:"
      dc logs --no-color --tail 40 siapkan || true
      return 1
    fi
    sleep 5
  done
  return 1
}

bangun_versi() {
  # $1 = versi image. Gagal = return 1 (container yang sedang jalan TIDAK disentuh).
  local versi="$1" s
  echo "→ Build image versi ${versi} (pertama kali bisa 5–15 menit)"
  # Satu per satu (bukan paralel) agar muat di VM kecil ber-RAM 1 GB (+ swap, panduan §2d).
  for s in api worker web; do
    if ! NEKAT_VERSI="$versi" dc build "$s"; then
      echo "✗ Build image ${s} versi ${versi} GAGAL. Aplikasi yang sedang jalan tidak diubah."
      return 1
    fi
  done
}

jalankan_versi() {
  # $1 = versi image, $2 = build|tanpa-build
  local versi="$1"
  mkdir -p "$DIR_DEPLOY/konfig" "$DIR_DEPLOY/cadangan"
  export NEKAT_VERSI="$versi"
  if [[ "$2" == "build" ]]; then
    bangun_versi "$versi" || return 1
  fi
  echo "→ Menjalankan versi ${versi}"
  if ! dc up -d --remove-orphans; then
    echo "✗ Gagal menjalankan. Log langkah siapkan (migrasi) & api:"
    dc logs --no-color --tail 30 siapkan api || true
    return 1
  fi
  echo "→ Menunggu API sehat…"
  if tunggu_sehat 300; then
    echo "✓ API sehat (versi ${versi})"
    return 0
  fi
  echo "✗ API tidak sehat dalam 5 menit. Log terakhir:"
  dc logs --no-color --tail 40 api || true
  return 1
}

catat_versi() {
  local baru="$1" lama
  lama="$(versi_aktif)"
  if [[ -n "$lama" && "$lama" != "$baru" ]]; then
    printf '%s\n' "$lama" >"$F_SEBELUMNYA"
  fi
  printf '%s\n' "$baru" >"$F_VERSI"
}

bersihkan_image() {
  # Simpan image versi aktif & sebelumnya (untuk kembalikan); hapus versi NEKAT lain yang lebih lama.
  local simpan aktif sebelum repo tag
  aktif="$(versi_aktif)"
  sebelum="$(cat "$F_SEBELUMNYA" 2>/dev/null || true)"
  for repo in nekat-api nekat-worker nekat-web; do
    docker image ls "$repo" --format '{{.Tag}}' | while read -r tag; do
      simpan=0
      [[ "$tag" == "$aktif" || "$tag" == "$sebelum" ]] && simpan=1
      ((simpan == 1)) || docker image rm "$repo:$tag" >/dev/null 2>&1 || true
    done
  done
  docker image prune -f >/dev/null 2>&1 || true
}

mulai() {
  wajib_env_file
  local versi
  versi="$(versi_git)"
  jalankan_versi "$versi" build
  catat_versi "$versi"
  dc ps
  echo
  echo "Berikutnya: ./nekat.sh cek"
}

perbarui() {
  wajib_env_file
  local lama baru
  lama="$(versi_aktif)"
  if [[ -n "$(dc ps -q db 2>/dev/null)" ]]; then
    echo "→ Cadangan pengaman sebelum update"
    dc exec -T -u postgres backup sh /skrip/cadangkan.sh
  fi
  echo "→ Mengambil kode terbaru (git pull --ff-only)"
  git -C "$DIR_DEPLOY/.." pull --ff-only
  baru="$(versi_git)"
  if [[ "$baru" == "$lama" ]]; then
    echo "✓ Sudah versi terbaru (${baru}). Menjalankan ulang tanpa build."
    jalankan_versi "$baru" tanpa-build
    return
  fi
  # Build dulu, terpisah: build gagal = berhenti di sini, versi lama tetap jalan tanpa disentuh.
  if ! bangun_versi "$baru"; then
    echo "✗ Update dibatalkan; tetap di versi ${lama:-?}. Kode di folder sudah ${baru}: perbaiki lalu ulangi."
    exit 1
  fi
  if jalankan_versi "$baru" tanpa-build; then
    catat_versi "$baru"
    bersihkan_image
    echo "✓ Update selesai: ${lama:-?} → ${baru}"
  elif [[ -n "$lama" ]]; then
    echo "✗ Versi ${baru} tidak sehat → KEMBALI otomatis ke ${lama}"
    echo "  PERHATIAN: bila versi baru sudah menjalankan migrasi database, versi lama bisa error;"
    echo "  dalam hal itu pulihkan cadangan pengaman yang baru dibuat (./nekat.sh daftar-cadangan, panduan §9d)."
    jalankan_versi "$lama" tanpa-build || true
    exit 1
  else
    exit 1
  fi
}

kembalikan() {
  wajib_env_file
  local sebelum aktif
  sebelum="$(cat "$F_SEBELUMNYA" 2>/dev/null || true)"
  aktif="$(versi_aktif)"
  if [[ -z "$sebelum" ]]; then
    echo "✗ Tidak ada catatan versi sebelumnya."
    exit 1
  fi
  echo "→ Kembali dari ${aktif:-?} ke ${sebelum}"
  echo "  Catatan: kode lama + skema database baru. Bila error, pulihkan cadangan sebelum update (panduan §9d)."
  if ! jalankan_versi "$sebelum" tanpa-build; then
    echo "✗ Versi ${sebelum} juga tidak sehat. Lihat ./nekat.sh log api (panduan §12 Masalah umum)."
    exit 1
  fi
  printf '%s\n' "$aktif" >"$F_SEBELUMNYA"
  printf '%s\n' "$sebelum" >"$F_VERSI"
}

pulihkan() {
  wajib_env_file
  local berkas="${1:-}" jawab
  if [[ -z "$berkas" ]]; then
    echo "Pemakaian: ./nekat.sh pulihkan harian/nekat-YYYYMMDDTHHMMSSZ.dump  (lihat ./nekat.sh daftar-cadangan)"
    exit 1
  fi
  berkas="${berkas#cadangan/}"
  echo "!! SELURUH isi database akan DIGANTI dengan isi ${berkas}."
  echo "   Pesanan/pembayaran yang masuk setelah cadangan itu dibuat AKAN HILANG dari database."
  read -r -p "   Ketik PULIHKAN untuk lanjut: " jawab
  [[ "$jawab" == "PULIHKAN" ]] || {
    echo "Dibatalkan."
    exit 1
  }
  export NEKAT_VERSI
  NEKAT_VERSI="$(versi_aktif)"
  NEKAT_VERSI="${NEKAT_VERSI:-lokal}"
  echo "→ Cadangan pengaman isi sekarang (sebelum database dihapus)"
  if ! dc exec -T -u postgres backup sh /skrip/cadangkan.sh; then
    echo "✗ Cadangan pengaman GAGAL. Tanpa itu, isi database sekarang tidak bisa dikembalikan bila pemulihan salah."
    echo "   Normalnya: BATALKAN, perbaiki dulu (./nekat.sh log backup). Lanjut hanya bila database sekarang memang"
    echo "   rusak/tidak bisa dibaca dan Anda yakin."
    read -r -p "   Ketik LANJUT-TANPA-CADANGAN untuk tetap lanjut, atau Enter untuk batal: " jawab
    [[ "$jawab" == "LANJUT-TANPA-CADANGAN" ]] || {
      echo "Dibatalkan. Database tidak diubah."
      exit 1
    }
  fi
  echo "→ Menghentikan api & worker"
  dc stop api worker
  if ! dc exec -T -u postgres -e NEKAT_KONFIRMASI_PULIH=PULIHKAN backup sh /skrip/pulihkan.sh "$berkas"; then
    echo "✗ Pemulihan GAGAL; api & worker masih dihentikan. Pulihkan cadangan pengaman yang baru dibuat"
    echo "   (berkas terbaru di ./nekat.sh daftar-cadangan) dengan perintah yang sama."
    exit 1
  fi
  echo "→ Menjalankan lagi (migrasi menyesuaikan skema bila cadangan lebih lama)"
  dc up -d
  tunggu_sehat 300 && echo "✓ Selesai. Cek: ./nekat.sh cek" || echo "✗ API belum sehat: ./nekat.sh log api"
}

siapkan_peran() {
  # Argumen tambahan diteruskan ke CLI (mis. --alihkan-pemilik untuk database lama).
  wajib_env_file
  export NEKAT_VERSI
  NEKAT_VERSI="$(versi_aktif)"
  NEKAT_VERSI="${NEKAT_VERSI:-lokal}"
  echo "→ Membuat/menyelaraskan role nekat_migrator & nekat_app (T-056, docs/panduan/peran-database.md)"
  # Nilai lewat environment proses (bukan argumen `-e NAMA=nilai`, yang terlihat di `ps`); tidak dicetak.
  DATABASE_URL_ADMIN="postgres://nekat:$(nilai_env POSTGRES_PASSWORD)@db:5432/nekat"
  NEKAT_MIGRATOR_SANDI="$(nilai_env NEKAT_MIGRATOR_SANDI)"
  NEKAT_APP_SANDI="$(nilai_env NEKAT_APP_SANDI)"
  export DATABASE_URL_ADMIN NEKAT_MIGRATOR_SANDI NEKAT_APP_SANDI
  if ! dc run --rm --no-deps -e DATABASE_URL_ADMIN -e NEKAT_MIGRATOR_SANDI -e NEKAT_APP_SANDI \
    siapkan node node_modules/@nekat/db/dist/cli.js siapkan-peran "$@"; then
    echo "✗ Gagal. Bila pesan di atas 'Pemakaian: …' tanpa siapkan-peran: T-056 belum ada di versi ini."
    exit 1
  fi
  echo "✓ Role siap. Lanjutkan panduan §11 (isi DATABASE_URL & DATABASE_URL_MIGRASI, lalu ./nekat.sh mulai)."
}

perintah="${1:-}"
shift || true
case "$perintah" in
  siapkan-env) siapkan_env ;;
  mulai) mulai ;;
  status)
    wajib_env_file
    NEKAT_VERSI="$(versi_aktif)" dc ps -a
    echo "Versi aktif: $(versi_aktif)  (sebelumnya: $(cat "$F_SEBELUMNYA" 2>/dev/null || echo -))"
    ;;
  cek)
    wajib_env_file
    NEKAT_VERSI="$(versi_aktif)" dc exec -T api node bin/cek-server.js
    ;;
  log)
    wajib_env_file
    NEKAT_VERSI="$(versi_aktif)" dc logs --no-color --tail 200 "${1:-api}"
    ;;
  admin)
    wajib_env_file
    NEKAT_VERSI="$(versi_aktif)" dc exec api node dist/cli-admin.js buat --peran owner
    ;;
  cadangkan)
    wajib_env_file
    NEKAT_VERSI="$(versi_aktif)" dc exec -T -u postgres backup sh /skrip/cadangkan.sh
    ;;
  daftar-cadangan)
    wajib_env_file
    NEKAT_VERSI="$(versi_aktif)" dc exec -T -u postgres backup sh -c 'cd /cadangan && ls -lh harian mingguan'
    ;;
  uji-pulih)
    wajib_env_file
    NEKAT_VERSI="$(versi_aktif)" dc exec -T -u postgres backup sh /skrip/uji-pulih.sh "${1:-}"
    ;;
  pulihkan) pulihkan "${1:-}" ;;
  perbarui) perbarui ;;
  kembalikan) kembalikan ;;
  siapkan-peran) siapkan_peran "$@" ;;
  berhenti)
    wajib_env_file
    NEKAT_VERSI="$(versi_aktif)" dc stop
    ;;
  compose)
    wajib_env_file
    NEKAT_VERSI="${NEKAT_VERSI:-$(versi_aktif)}" dc "$@"
    ;;
  *)
    sed -n '4,20p' "$0"
    exit 1
    ;;
esac
