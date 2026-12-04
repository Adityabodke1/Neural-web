#!/usr/bin/env bash
# Run the Electron desktop shell against the source checkout (hot-ish dev loop).
# Rebuild the web UI with: cd frontend && npm run build
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if ! command -v npm >/dev/null 2>&1; then
  export PATH="$HOME/.local/node/bin:$PATH"
fi

if [ ! -f "$ROOT/frontend/dist/index.html" ]; then
  echo "▸ first run: building web UI"
  (cd "$ROOT/frontend" && npm install --no-audit --no-fund && npm run build)
fi

cd "$ROOT/desktop"
[ -d node_modules ] || npm install --no-audit --no-fund
exec npx electron .
