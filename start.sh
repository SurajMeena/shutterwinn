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
if [[ ! -f build-culling/index.html ]]; then
  if [[ ! -d node_modules ]]; then npm ci; fi
  npm run build
fi
export SHUTTERWINN_OPEN="${SHUTTERWINN_OPEN:-1}"
exec "$runtime" -u culling/server.py
