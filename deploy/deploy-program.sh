#!/usr/bin/env bash
# Deploys (or upgrades) the program to mainnet the way that is proven from this Mac: TPU sends (no
# --use-rpc), our OWN buffer key (a rerun resumes, no seed phrase), priority fee, max-len with 25%
# headroom for upgrades. Then dumps the deployed bytes and compares them with the build.
#   DEPLOYER=~/.stonkcharity-deployer/deployer.json BUFFER=~/.stonkcharity-deployer/buffer.json \
#   deploy/deploy-program.sh [--go]
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
RPC="$(grep -m1 '^SOL_RPC=' .env.local | cut -d= -f2-)"
SO=program/target/deploy/stonk_charity.so
PROG=program/target/deploy/stonk_charity-keypair.json
: "${DEPLOYER:?set DEPLOYER}"; : "${BUFFER:?set BUFFER}"
SIZE=$(stat -f%z "$SO"); MAX=$(( SIZE * 125 / 100 ))
echo "program $(solana-keygen pubkey "$PROG")  size $SIZE  max-len $MAX"
echo "deployer $(solana-keygen pubkey "$DEPLOYER") balance $(solana balance -u "$RPC" "$(solana-keygen pubkey "$DEPLOYER")" 2>&1 | sed 's/api-key=[^ ]*/…/')"
[ "${1:-}" = "--go" ] || { echo "(dry: pass --go to deploy)"; exit 0; }
LOG=deploy/logs/program-$(date +%Y%m%d-%H%M%S).log; mkdir -p deploy/logs
solana program deploy -u "$RPC" -k "$DEPLOYER" --program-id "$PROG" --buffer "$BUFFER" --max-len "$MAX" \
  --max-sign-attempts 100 --with-compute-unit-price 50000 "$SO" 2>&1 | sed 's/api-key=[^ ]*/api-key=…/g' | tee "$LOG"
solana program dump -u "$RPC" "$(solana-keygen pubkey "$PROG")" /tmp/stonkcharity-dump.so >/dev/null
A=$(head -c "$SIZE" /tmp/stonkcharity-dump.so | shasum -a 256 | cut -d' ' -f1); B=$(shasum -a 256 "$SO" | cut -d' ' -f1)
[ "$A" = "$B" ] && echo "✅ deployed bytes == build ($B)" || { echo "⛔ deployed bytes differ from the build"; exit 1; }
