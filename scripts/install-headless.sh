#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

command -v node >/dev/null || { printf 'Node.js 20+ is required.\n' >&2; exit 1; }
command -v npm >/dev/null || { printf 'npm is required.\n' >&2; exit 1; }
node -e 'const major = Number(process.versions.node.split(".")[0]); if (major < 20) process.exit(1)' || {
  printf 'Node.js 20+ is required; found %s.\n' "$(node --version)" >&2
  exit 1
}

# The minimal server archive may already include ws. Install only that runtime
# dependency when it is missing; never pull in the desktop app or Electron.
if node -e 'require.resolve("ws", { paths: [process.argv[1]] })' "$ROOT_DIR/app" >/dev/null 2>&1; then
  printf 'Headless server dependencies are already present.\n'
else
  npm --prefix "$ROOT_DIR/app" install --no-save --omit=dev --ignore-scripts --no-audit --no-fund ws@8.23.2
  node -e 'require.resolve("ws", { paths: [process.argv[1]] })' "$ROOT_DIR/app" >/dev/null || {
    printf 'Failed to install the ws runtime dependency.\n' >&2
    exit 1
  }
fi
printf 'Headless server dependencies are ready. cloudflared must be installed separately or set with MACORANT_CLOUDFLARED.\n'
