#!/usr/bin/env bash
# From the Mac: build the site, check the bundle, copy code to the box, install deps there, run install.sh.
#   deploy/deploy.sh          # check only (build + bundle checks), copies nothing
#   deploy/deploy.sh --go     # copy + install (+ ENABLE_TIMERS=1 / ENABLE_WATCH=1 passed through)
set -euo pipefail
cd "$(dirname "$0")/.."
BOX=root@142.93.71.174
GO=0; [ "${1:-}" = "--go" ] && GO=1

# ⛔ .env.local must never reach a production build (Vite loads it in every mode).
[ ! -f web/.env.local ] || { echo "⛔ web/.env.local exists: remove it before a production build"; exit 1; }
npm run build
# ⛔ No local RPC, no key material, no api-key in the bundle.
if grep -rqE "127\.0\.0\.1|localhost:89|api-key=|helius-rpc" web/dist; then echo "⛔ the bundle names a local RPC or an RPC key"; exit 1; fi
[ -s web/dist/charities.json ] && [ "$(node -p "require('./web/dist/charities.json').length")" -ge 100 ] || { echo "⛔ charities.json missing or short"; exit 1; }
node --experimental-strip-types --test test/*.test.mjs
echo "build + checks OK"
[ $GO = 1 ] || { echo "(check only; pass --go to deploy)"; exit 0; }

ssh $BOX 'mkdir -p /srv/stonkcharity'
rsync -az --delete --exclude node_modules --exclude '.env*' --exclude 'program/target' --exclude 'program/node_modules' --exclude research --exclude test-fork \
  package.json package-lock.json lib api keeper deploy $BOX:/srv/stonkcharity/
rsync -az --delete web/dist/ $BOX:/srv/stonkcharity/web/
ssh $BOX "cd /srv/stonkcharity && npm ci --omit=dev --silent && \
  NODE_ENV=test node --experimental-strip-types --no-warnings --input-type=module -e \"await import('./api/server.mjs'); await import('./lib/read.ts'); await import('./keeper/src/pass.ts'); console.log('imports OK')\" && \
  ENABLE_TIMERS=${ENABLE_TIMERS:-0} ENABLE_WATCH=${ENABLE_WATCH:-0} bash deploy/install.sh"
for u in / /launch /api/site /api/launches /logos/; do printf '%s %s\n' "$(curl -s -o /dev/null -w '%{http_code}' https://stonkcharity.xyz$u)" "$u"; done
