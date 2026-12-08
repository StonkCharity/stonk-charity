#!/usr/bin/env bash
# Runs ON THE BOX at go-live: replaces the "# stonkcharity holding page" blocks with the site.
# Backup first, `caddy validate` before `reload` (never stop/restart: other sites share this Caddy),
# restore the backup on any failure, then check stonkcharity AND neighbours answer.
set -euo pipefail
CF=/etc/caddy/Caddyfile
SNIP=/srv/stonkcharity/deploy/Caddyfile.snippet
TS=$(date +%Y%m%d-%H%M%S)
cp "$CF" "$CF.bak-before-stonkcharity-site-$TS"
python3 - "$CF" "$SNIP" <<'P'
import sys, re
cf, snip = sys.argv[1], sys.argv[2]
s = open(cf).read()
start = s.index('# stonkcharity holding page')
# the holding page is two blocks: www redirect, then the apex
# ⛔ '\nstonkcharity.xyz {' with the newline: without it this matched INSIDE 'www.stonkcharity.xyz {'
# (caught by the dry run, 1 Dec 2026: validate refused two stonkcharity.xyz blocks).
i = s.index('\nstonkcharity.xyz {', s.index('www.stonkcharity.xyz {', start)) + 1
depth = 0
for j in range(i, len(s)):
    if s[j] == '{': depth += 1
    elif s[j] == '}':
        depth -= 1
        if depth == 0: end = j + 1; break
s = s[:start] + open(snip).read().strip() + '\n' + s[end:]
open(cf, 'w').write(s)
P
if caddy validate --config "$CF" --adapter caddyfile >/tmp/sc-caddy.log 2>&1; then
  systemctl reload caddy
else
  cp "$CF.bak-before-stonkcharity-site-$TS" "$CF"; tail -5 /tmp/sc-caddy.log; echo "INVALID: restored"; exit 1
fi
sleep 3
for d in stonkcharity.xyz montracharity.xyz ponscharity.family pump.family; do printf '%s %s\n' "$d" "$(curl -s -o /dev/null -w '%{http_code}' -m 15 https://$d/)"; done
curl -fsS -m 10 https://stonkcharity.xyz/api/health && echo " api via caddy ok"
echo "backup: $CF.bak-before-stonkcharity-site-$TS"
