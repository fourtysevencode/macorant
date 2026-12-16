#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
HOST="${MACORANT_HOST:-127.0.0.1}"
PORT="${MACORANT_PORT:-8787}"
TUNNEL_CONFIG="${MACORANT_TUNNEL_CONFIG-}"
TUNNEL_HOST="${MACORANT_TUNNEL_HOST:-macorant.ronakbuilds.tech}"
if [[ -z "${MACORANT_TUNNEL_CONFIG+x}" && -f "${HOME:-}/.cloudflared/macorant-config.yml" ]]; then
  TUNNEL_CONFIG="$HOME/.cloudflared/macorant-config.yml"
fi
SERVER_PID=""
TUNNEL_PID=""
LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/macorant-headless.XXXXXX")"

cleanup() {
  trap - EXIT INT TERM
  for pid in "$TUNNEL_PID" "$SERVER_PID"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  [[ -z "$TUNNEL_PID" ]] || wait "$TUNNEL_PID" 2>/dev/null || true
  [[ -z "$SERVER_PID" ]] || wait "$SERVER_PID" 2>/dev/null || true
  rm -rf "$LOG_DIR"
}
trap cleanup EXIT
trap 'exit 0' INT TERM

fail_with_log() {
  printf '\n%s\n' "$1" >&2
  [[ ! -s "$LOG_DIR/server.log" ]] || { printf '\nServer log:\n' >&2; tail -n 30 "$LOG_DIR/server.log" >&2; }
  [[ ! -s "$LOG_DIR/tunnel.log" ]] || { printf '\nTunnel log:\n' >&2; tail -n 30 "$LOG_DIR/tunnel.log" >&2; }
  exit 1
}

command -v node >/dev/null || { printf 'Node.js 20+ is required.\n' >&2; exit 1; }
node -e 'const major = Number(process.versions.node.split(".")[0]); if (major < 20) process.exit(1)' || {
  printf 'Node.js 20+ is required; found %s.\n' "$(node --version)" >&2
  exit 1
}

if [[ ! -d "$ROOT_DIR/app/node_modules/ws" ]]; then
  "$ROOT_DIR/scripts/install-headless.sh"
fi

if [[ -n "${MACORANT_CLOUDFLARED:-}" ]]; then
  CLOUDFLARED="$MACORANT_CLOUDFLARED"
elif command -v cloudflared >/dev/null; then
  CLOUDFLARED="$(command -v cloudflared)"
elif [[ "$(uname -s)-$(uname -m)" == "Darwin-arm64" ]]; then
  CLOUDFLARED="$ROOT_DIR/app/multiplayer/vendor/darwin-arm64/cloudflared"
else
  printf 'Install cloudflared or set MACORANT_CLOUDFLARED to its executable path.\n' >&2
  exit 1
fi
[[ -x "$CLOUDFLARED" ]] || { printf 'cloudflared is not executable: %s\n' "$CLOUDFLARED" >&2; exit 1; }

if [[ -n "$TUNNEL_CONFIG" ]]; then
  "$CLOUDFLARED" tunnel --config "$TUNNEL_CONFIG" ingress validate
fi

printf 'Starting headless server on %s:%s...\n' "$HOST" "$PORT"
node "$ROOT_DIR/app/multiplayer/server/run.cjs" --host "$HOST" --port "$PORT" >"$LOG_DIR/server.log" 2>&1 &
SERVER_PID=$!

LOCAL_INVITE=""
for ((attempt = 0; attempt < 100; attempt++)); do
  LOCAL_INVITE="$(sed -n 's/.*"invite": "\([^"]*\)".*/\1/p' "$LOG_DIR/server.log" | tail -n 1)"
  [[ -n "$LOCAL_INVITE" ]] && break
  kill -0 "$SERVER_PID" 2>/dev/null || fail_with_log 'The headless server stopped before creating a room. Is the port already in use?'
  sleep 0.1
done
[[ -n "$LOCAL_INVITE" ]] || fail_with_log 'Timed out waiting for the headless server.'
ROOM="${LOCAL_INVITE##*room=}"

if [[ -n "$TUNNEL_CONFIG" ]]; then
  printf 'Starting named Cloudflare Tunnel for %s...\n' "$TUNNEL_HOST"
  "$CLOUDFLARED" tunnel --config "$TUNNEL_CONFIG" --no-autoupdate run >"$LOG_DIR/tunnel.log" 2>&1 &
else
  printf 'Creating Cloudflare Quick Tunnel...\n'
  "$CLOUDFLARED" tunnel --url "http://$HOST:$PORT" --no-autoupdate --http-host-header "$HOST:$PORT" >"$LOG_DIR/tunnel.log" 2>&1 &
fi
TUNNEL_PID=$!

TUNNEL_READY=""
for ((attempt = 0; attempt < 300; attempt++)); do
  kill -0 "$SERVER_PID" 2>/dev/null || fail_with_log 'The headless server stopped while starting Cloudflare Tunnel.'
  kill -0 "$TUNNEL_PID" 2>/dev/null || fail_with_log 'Cloudflare Tunnel stopped before creating an invitation.'
  if [[ -n "$TUNNEL_CONFIG" ]]; then
    if grep -qF 'Registered tunnel connection' "$LOG_DIR/tunnel.log"; then
      TUNNEL_READY=1
    fi
  else
    TUNNEL_HOST="$(sed -n 's/.*https:\/\/\([a-z0-9-]*\.trycloudflare\.com\).*/\1/p' "$LOG_DIR/tunnel.log" | tail -n 1)"
    TUNNEL_READY="$TUNNEL_HOST"
  fi
  [[ -n "$TUNNEL_READY" ]] && break
  sleep 0.2
done
[[ -n "$TUNNEL_READY" ]] || fail_with_log 'Timed out waiting for Cloudflare Tunnel.'

printf '\nInvite link (share privately):\n'
printf 'wss://%s/ws?room=%s\n\n' "$TUNNEL_HOST" "$ROOM"
printf 'Every player must use Multiplayer -> Join match, including the host player.\n'
printf 'Press Ctrl+C to stop the tunnel and server.\n\n'

wait "$TUNNEL_PID" || fail_with_log 'Cloudflare Tunnel stopped unexpectedly.'
