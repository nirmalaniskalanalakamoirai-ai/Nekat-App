#!/usr/bin/env bash
# Cek konfigurasi lingkungan uji Codespaces (T-050) TANPA mencetak rahasia: hanya ✓/✗, prefiks mode
# kunci (xnd_development_…) dan panjangnya. Juga mencetak Webhook URL untuk didaftarkan di Xendit.
#   bash scripts/cek-konfigurasi.sh
set -euo pipefail
# shellcheck source=scripts/codespace-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/codespace-env.sh"

susun_env
export NEKAT_PORT_WEB

echo "== Cek konfigurasi NEKAT (Codespaces: ${CODESPACE_NAME:-tidak})"
status=0
node "${NEKAT_ROOT}/scripts/cek-konfigurasi.js" || status=$?

# Visibilitas port web (Xendit hanya bisa mengirim webhook ke port Public). Butuh gh di codespace.
if [[ -n "${CODESPACE_NAME:-}" ]] && command -v gh >/dev/null 2>&1; then
  vis="$(gh codespace ports -c "$CODESPACE_NAME" --json sourcePort,visibility \
    -q ".[] | select(.sourcePort == ${NEKAT_PORT_WEB}) | .visibility" 2>/dev/null || true)"
  echo
  case "$vis" in
    public) echo "  ✓ Port ${NEKAT_PORT_WEB} Public (Xendit bisa mengirim webhook). Ingat: matikan setelah uji." ;;
    private | org) echo "  • Port ${NEKAT_PORT_WEB} masih ${vis}: webhook Xendit TIDAK akan sampai. Lihat panduan langkah 6." ;;
    *) echo "  • Visibilitas port ${NEKAT_PORT_WEB} tidak bisa dicek otomatis; lihat tab PORTS." ;;
  esac
  # Port API langsung harus tetap Private (yang Public cukup port web).
  vis_api="$(gh codespace ports -c "$CODESPACE_NAME" --json sourcePort,visibility \
    -q ".[] | select(.sourcePort == ${NEKAT_PORT_API}) | .visibility" 2>/dev/null || true)"
  if [[ "$vis_api" == "public" ]]; then
    echo "  ✗ Port ${NEKAT_PORT_API} (API langsung) Public. Kembalikan ke Private."
    status=1
  fi
fi
exit "$status"
