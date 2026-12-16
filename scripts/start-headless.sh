#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ADDRESS="127.0.0.1:8787"
SERVER_PID=""
NGROK_PID=""

command -v ngrok >/dev/null || { printf 'Install and authenticate the ngrok CLI first.\n' >&2; exit 1; }
LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/macorant-ngrok.XXXXXX")"

cleanup() {
  if [[ -n "$NGROK_PID" ]]; then kill "$NGROK_PID" 2>/dev/null || true; fi
  if [[ -n "$SERVER_PID" ]]; then kill "$SERVER_PID" 2>/dev/null || true; fi
  wait 2>/dev/null || true
  rm -rf -- "$LOG_DIR"
}
trap cleanup EXIT
trap 'exit 0' INT TERM

wait_for_value() {
  local pid="$1" log="$2" pattern="$3" name="$4" value
  for ((attempt = 0; attempt < 150; attempt++)); do
    value="$(sed -n "$pattern" "$log" | tail -n 1)"
    if [[ -n "$value" ]]; then
      printf '%s\n' "$value"
      return
    fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.2
  done
  printf '%s did not start successfully.\n' "$name" >&2
  tail -n 20 "$log" >&2
  return 1
}

node "$ROOT_DIR/app/multiplayer/server/run.cjs" "$@" --host 127.0.0.1 --port 8787 >"$LOG_DIR/server.log" 2>&1 &
SERVER_PID=$!
LOCAL_INVITE="$(wait_for_value "$SERVER_PID" "$LOG_DIR/server.log" 's/.*"invite": "\([^"]*\)".*/\1/p' Macorant)"

# The WebSocket server checks that the upstream Host header includes its port.
ngrok http "$ADDRESS" --host-header="$ADDRESS" --log=stdout --log-format=logfmt --log-level=info >"$LOG_DIR/ngrok.log" 2>&1 &
NGROK_PID=$!
PUBLIC_HOST="$(wait_for_value "$NGROK_PID" "$LOG_DIR/ngrok.log" 's/.* url=https:\/\/\([A-Za-z0-9.-]*\).*/\1/p' ngrok)"

printf 'Private Macorant invite\nwss://%s/ws?room=%s\n' "$PUBLIC_HOST" "${LOCAL_INVITE##*room=}"
printf '\nPress Ctrl+C to stop the server and tunnel.\n'

while kill -0 "$SERVER_PID" 2>/dev/null && kill -0 "$NGROK_PID" 2>/dev/null; do
  sleep 1
done
printf 'Macorant or ngrok stopped unexpectedly.\n' >&2
exit 1
