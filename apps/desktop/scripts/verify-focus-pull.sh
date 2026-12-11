#!/usr/bin/env bash
set -euo pipefail

run_node() { pnpm exec node "$@"; }

ROOT=/tmp/holi-focus-check
PORT=9333
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.."

cleanup() {
  if [[ -n "${APP_PID:-}" ]]; then kill "$APP_PID" 2>/dev/null || true; fi
  pkill -f "better-holi-final/node_modules/.pnpm/electron@" 2>/dev/null || true
}
trap cleanup EXIT

echo "== fixture"
rm -rf "$ROOT"
mkdir -p "$ROOT/local"
git init --bare -q -b main "$ROOT/origin.git"
git clone -q "$ROOT/origin.git" "$ROOT/teammate"
git -C "$ROOT/teammate" config user.email teammate@holi.invalid
git -C "$ROOT/teammate" config user.name Teammate
echo '# Notes' > "$ROOT/teammate/README.md"
git -C "$ROOT/teammate" add -A
git -C "$ROOT/teammate" commit -qm 'seed'
git -C "$ROOT/teammate" push -q origin main
git clone -q "$ROOT/origin.git" "$ROOT/local/notes"

echo "== launch"
HOLI_VAULT_ROOT="$ROOT" pnpm exec electron-vite dev -- --remote-debugging-port=$PORT \
  > "$ROOT/app.log" 2>&1 &
APP_PID=$!
for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:$PORT/json/list" > /dev/null 2>&1; then break; fi
  sleep 1
done
curl -sf "http://127.0.0.1:$PORT/json/list" > /dev/null || { echo "FAIL: app never opened a page"; exit 1; }

echo "== adopt the vault"
run_node cdp.mjs "window.holi.trpc({path:'vaults.add',type:'mutation',input:{remote:'local/notes'}}).then(r=>JSON.stringify(r))"
run_node cdp.mjs "window.holi.trpc({path:'vaults.open',type:'mutation',input:{remote:'local/notes'}}).then(r=>r.ok?'opened':'FAILED: '+r.message)"

echo "== a teammate publishes"
echo 'arrived by focus' > "$ROOT/teammate/focus-pull.md"
git -C "$ROOT/teammate" add -A
git -C "$ROOT/teammate" commit -qm 'focus-pull'
git -C "$ROOT/teammate" push -q origin main

echo "== switch away and back"
osascript -e 'tell application "Finder" to activate'
sleep 1
osascript -e 'tell application "Electron" to activate'

echo "== waiting for the pull"
for i in $(seq 1 15); do
  if [[ -f "$ROOT/local/notes/focus-pull.md" ]]; then
    echo "PASS: the focus pull landed after ${i}s (interval is 180s, so it was the focus)"
    exit 0
  fi
  sleep 1
done

echo "FAIL: nothing arrived in 15s — the focus pull did not fire"
echo "---- app log (tail) ----"
tail -30 "$ROOT/app.log"
exit 1
