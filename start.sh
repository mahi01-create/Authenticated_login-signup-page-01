#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
BACKEND_HOST="127.0.0.1"
BACKEND_PORT="8000"
FRONTEND_PORT="4200"

if [ ! -d "$BACKEND_DIR" ] || [ ! -d "$FRONTEND_DIR" ]; then
  echo "Error: Expected both '$BACKEND_DIR' and '$FRONTEND_DIR' to exist." >&2
  exit 1
fi

if [ -x "$BACKEND_DIR/venv/bin/python" ]; then
  PYTHON_BIN="$BACKEND_DIR/venv/bin/python"
else
  PYTHON_BIN="$(command -v python3)"
fi

port_in_use() {
  "$PYTHON_BIN" - "$1" << 'PY'
import socket, sys
port = int(sys.argv[1])
for host in ("127.0.0.1", "::1"):
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    try:
        with socket.socket(family, socket.SOCK_STREAM) as s:
            s.settimeout(0.25)
            if s.connect_ex((host, port)) == 0:
                sys.exit(0)
    except OSError:
        pass
sys.exit(1)
PY
}

kill_tree() {
  local pid="$1"
  local child
  if command -v pgrep >/dev/null 2>&1; then
    for child in $(pgrep -P "$pid" 2>/dev/null || true); do
      kill_tree "$child"
    done
  fi
  kill -TERM "$pid" 2>/dev/null || true
}

PIDS=()

cleanup() {
  trap - EXIT INT TERM
  for pid in "${PIDS[@]:-}"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill_tree "$pid"
    fi
  done
  wait "${PIDS[@]:-}" 2>/dev/null || true
}

trap cleanup EXIT INT TERM

if port_in_use "$BACKEND_PORT"; then
  echo "[backend] Already running on http://${BACKEND_HOST}:${BACKEND_PORT}"
else
  echo "[backend] Starting FastAPI on http://${BACKEND_HOST}:${BACKEND_PORT} ..."
  (
    cd "$BACKEND_DIR"
    exec "$PYTHON_BIN" -m uvicorn main:app --reload --host "$BACKEND_HOST" --port "$BACKEND_PORT"
  ) &
  PIDS+=($!)
fi

if port_in_use "$FRONTEND_PORT"; then
  echo "[frontend] Already running on http://localhost:${FRONTEND_PORT}"
else
  echo "[frontend] Starting Angular on http://localhost:${FRONTEND_PORT} ..."
  (
    cd "$FRONTEND_DIR"
    exec npm run start:only
  ) &
  PIDS+=($!)
fi

echo ""
echo "Both services starting:"
echo "  Frontend:  http://localhost:${FRONTEND_PORT}"
echo "  Backend:   http://${BACKEND_HOST}:${BACKEND_PORT}"
echo "  API Docs:  http://${BACKEND_HOST}:${BACKEND_PORT}/docs"
echo "  Dashboard: http://${BACKEND_HOST}:${BACKEND_PORT}/dashboard"
echo ""

if [ "${#PIDS[@]}" -eq 0 ]; then
  echo "Both services were already running."
  exit 0
fi

echo "Press Ctrl+C to stop both services."
wait -n "${PIDS[@]}"
