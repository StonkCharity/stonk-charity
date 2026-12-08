#!/usr/bin/env bash
# Runs ON THE BOX as root, after deploy.sh copied the code to /srv/stonkcharity.
# Creates the service user and state dirs, generates the keeper + claims-signer keys ON THE BOX
# (root-only env files; only addresses are printed), installs the units. Idempotent.
# Starts nothing that signs: the keeper stays DRY until SEND=1 is added to keeper.key.env by hand.
set -euo pipefail
OPS=/root/stonkcharity-ops
id stonkcharity >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin stonkcharity
install -d -m 700 -o root -g root "$OPS"
install -d -m 755 -o root -g root /srv/stonkcharity
# ⛔ 751, not 750: Caddy (user caddy) must traverse to /logos (Montra was broken for 32 min by 750).
install -d -m 751 -o stonkcharity -g stonkcharity /var/lib/stonkcharity
install -d -m 755 -o stonkcharity -g stonkcharity /var/lib/stonkcharity/logos
touch "$OPS/api.env" "$OPS/addresses.env" "$OPS/keeper.key.env"
chmod 600 "$OPS/api.env" "$OPS/addresses.env" "$OPS/keeper.key.env"

newkey() { (cd /srv/stonkcharity && node --input-type=module -e "
import { Keypair } from '@solana/web3.js'
const k = Keypair.generate(); console.log(JSON.stringify(Array.from(k.secretKey)) + ' ' + k.publicKey.toBase58())"); }
pub_of() { (cd /srv/stonkcharity && node --input-type=module -e "
import { Keypair } from '@solana/web3.js'; console.log(Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.argv[1]))).publicKey.toBase58())" "$1"); }
setvar() { # file key value
  if grep -q "^$2=" "$1"; then sed -i "s|^$2=.*|$2=$3|" "$1"; else echo "$2=$3" >> "$1"; fi; }

if ! grep -q '^KEEPER_KEY=\[' "$OPS/keeper.key.env"; then
  read -r K A <<<"$(newkey)"; umask 077; echo "KEEPER_KEY=$K" >> "$OPS/keeper.key.env"; unset K
  echo "generated keeper key"
fi
KA=$(pub_of "$(grep -oP '^KEEPER_KEY=\K.*' "$OPS/keeper.key.env")")
setvar "$OPS/addresses.env" KEEPER_PUBKEY "$KA"

if ! grep -q '^CLAIMS_SIGNER_KEY=\[' "$OPS/api.env"; then
  read -r K A <<<"$(newkey)"; umask 077; echo "CLAIMS_SIGNER_KEY=$K" >> "$OPS/api.env"; unset K
  echo "generated claims signer key"
fi
SA=$(pub_of "$(grep -oP '^CLAIMS_SIGNER_KEY=\K.*' "$OPS/api.env")")
setvar "$OPS/addresses.env" CLAIMS_SIGNER_PUBKEY "$SA"

echo "keeper:        $KA   (pays fees; needs ~0.1 SOL)"
echo "claims signer: $SA   (sends X/GitHub claims; needs ~0.02 SOL)"
grep -q '^SEND=1' "$OPS/keeper.key.env" && echo "keeper is ARMED (SEND=1)" || echo "keeper is DRY (no SEND=1)"

cp /srv/stonkcharity/deploy/units/stonkcharity-* /etc/systemd/system/
systemctl daemon-reload
if grep -q '^SOL_RPC=https' "$OPS/api.env"; then
  systemctl enable --quiet stonkcharity-api.service
  systemctl restart stonkcharity-api.service
  sleep 2; echo "api: $(systemctl is-active stonkcharity-api.service)"
else
  echo "no SOL_RPC in api.env yet: API not started"
fi
if [ "${ENABLE_TIMERS:-0}" = 1 ]; then
  for t in keeper index health; do systemctl enable --now --quiet "stonkcharity-$t.timer"; done
  systemctl enable --now --quiet stonkcharity-keeper.path
  systemctl enable --quiet stonkcharity-trigger.service && systemctl restart stonkcharity-trigger.service
  systemctl list-timers 'stonkcharity-*' --no-pager | head -6
fi
if [ "${ENABLE_WATCH:-0}" = 1 ]; then
  grep -q '^MAIN_WALLET=' "$OPS/api.env" && grep -q '^MAIN_SYMBOL=' "$OPS/api.env" || { echo "MAIN_WALLET / MAIN_SYMBOL missing in api.env"; exit 1; }
  systemctl enable --quiet stonkcharity-watch.service && systemctl restart stonkcharity-watch.service
  sleep 2; echo "watch: $(systemctl is-active stonkcharity-watch.service)"
fi
