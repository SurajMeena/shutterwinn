#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
runtime=culling/.venv/bin/python
if [[ ! -x "$runtime" ]]; then
  if ! python3 -c 'import sys; sys.exit(sys.version_info < (3,12))'; then
    echo 'Install Python 3.12 or newer from https://www.python.org/downloads/ and try again.' >&2
    exit 1
  fi
  echo "Preparing ShutterWinn in a private Python environment…"
  python3 -m venv culling/.venv
fi
if ! "$runtime" -c 'import PIL, pillow_heif, cv2, imagehash' 2>/dev/null; then
  "$runtime" -m pip install -r culling/requirements.txt
fi
# Release ZIPs ship the compiled UI and omit the source entry point.
if [[ ! -f build-culling/index.html ]] || {
  [[ -f src/index.jsx && -f package.json ]] && ! "$runtime" -B scripts/build_stamp.py
}; then
  echo "Building the ShutterWinn interface and Chrome extension…"
  if ! command -v node >/dev/null 2>&1 || ! node -e 'const [M,m]=process.versions.node.split(".").map(Number); process.exit(M>22||(M===22&&m>=12)?0:1)'; then
    echo 'Building ShutterWinn from source requires Node.js 22.12 or newer (https://nodejs.org/).' >&2
    echo 'Or download the prebuilt release (no Node.js needed): https://github.com/SurajMeena/shutterwinn/releases/latest/download/shutterwinn.zip' >&2
    exit 1
  fi
  if ! command -v npm >/dev/null 2>&1; then
    echo 'Source builds require npm. Install it with Node.js or use the prebuilt ZIP.' >&2
    exit 1
  fi
  if [[ ! -d node_modules ]]; then
    npm ci --include=dev --include=optional
  else
    node scripts/check-build.mjs || {
      status=$?
      if [[ "$status" != 2 ]]; then exit "$status"; fi
      echo 'Reinstalling the locked build dependencies…'
      npm ci --include=dev --include=optional
    }
  fi
  npm run build
fi
export SHUTTERWINN_OPEN="${SHUTTERWINN_OPEN:-1}"
exec "$runtime" -u culling/server.py
