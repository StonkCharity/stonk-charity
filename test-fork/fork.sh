#!/usr/bin/env bash
# Starts / stops the surfpool mainnet fork the fork tests use. Port 8977 (ws 8978), never 8899:
# other sessions run validators on the default ports.
set -euo pipefail
cd "$(dirname "$0")/.."
PIDF=/private/tmp/stonk-charity-fork.pid
LOG=/private/tmp/stonk-charity-fork.log
case "${1:-start}" in
  start)
    if [ -f "$PIDF" ] && kill -0 "$(cat "$PIDF")" 2>/dev/null; then echo "fork already running (pid $(cat "$PIDF"))"; exit 0; fi
    RPC="$(grep -m1 '^SOL_RPC=' .env.local | cut -d= -f2-)"
    [ -n "$RPC" ] || { echo "SOL_RPC missing in .env.local"; exit 1; }
    nohup "$HOME/.local/bin/surfpool" start --rpc-url "$RPC" -p 8977 -w 8978 --no-tui --no-studio --no-deploy --ci -y -t 400 >"$LOG" 2>&1 &
    echo $! >"$PIDF"
    for _ in $(seq 1 60); do
      if curl -s -m 2 -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getSlot"}' http://127.0.0.1:8977 | grep -q result; then echo "fork up on :8977 (pid $(cat "$PIDF"))"; exit 0; fi
      sleep 1
    done
    echo "fork did not come up; tail of $LOG:"; tail -20 "$LOG" | sed 's/api-key=[^ "]*/api-key=…/g'; exit 1 ;;
  restart)
    "$0" stop >/dev/null; sleep 1; exec "$0" start ;;
  stop)
    if [ -f "$PIDF" ]; then kill "$(cat "$PIDF")" 2>/dev/null || true; rm -f "$PIDF"; echo stopped; else echo "not running"; fi ;;
esac
