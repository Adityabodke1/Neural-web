#!/usr/bin/env bash
# Build a NEURAL WEB desktop installer for the current OS.
#
#   scripts/build-desktop.sh linux      -> AppImage + .deb
#   scripts/build-desktop.sh mac        -> .dmg + .zip   (run on macOS)
#   scripts/build-desktop.sh win        -> .exe installer + portable (run on Windows)
#
# Extra flags are forwarded to electron-builder, e.g.
#   scripts/build-desktop.sh mac --x64
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-linux}"
shift || true

# Node installed with nvm / ~/.local is not always on non-interactive PATH.
if ! command -v npm >/dev/null 2>&1; then
  export PATH="$HOME/.local/node/bin:$PATH"
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "npm is required (Node 20+). Install Node.js first." >&2
  exit 1
fi

PY="${PYTHON:-$ROOT/.venv/bin/python}"
if [ ! -x "$PY" ]; then
  echo "Python venv not found at $PY" >&2
  echo "Create it with: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt" >&2
  exit 1
fi

case "$TARGET" in
  linux|mac|win) ;;
  *) echo "usage: $0 [linux|mac|win] [electron-builder flags]" >&2; exit 2 ;;
esac

echo "▸ building web UI"
cd "$ROOT/frontend"
npm install --no-audit --no-fund
npm run build

echo "▸ bundling the Python backend"
cd "$ROOT"
"$PY" -c "import PyInstaller" 2>/dev/null || "$PY" -m pip install pyinstaller
"$PY" desktop/scripts/build_backend.py

echo "▸ packaging the desktop app ($TARGET)"
cd "$ROOT/desktop"
npm install --no-audit --no-fund
npx electron-builder "--$TARGET" "$@"

echo
echo "✓ installers are in: $ROOT/desktop/release"
ls -lh "$ROOT/desktop/release" 2>/dev/null || true
