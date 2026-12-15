#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

command -v node >/dev/null || { printf 'Node.js 20+ is required.\n' >&2; exit 1; }
command -v npm >/dev/null || { printf 'npm is required.\n' >&2; exit 1; }
node -e 'const major = Number(process.versions.node.split(".")[0]); if (major < 20) process.exit(1)' || {
  printf 'Node.js 20+ is required; found %s.\n' "$(node --version)" >&2
  exit 1
}

# Install production dependencies only. This installs ws, not Electron or build tools.
npm --prefix "$ROOT_DIR/app" install --omit=dev --ignore-scripts --no-audit --no-fund
printf 'Headless server dependencies installed. cloudflared must be installed separately.\n'
