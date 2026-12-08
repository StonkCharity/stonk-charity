# Stonk Charity — HANDOFF

Launch a token on StonkFun and its trading fees go to a charity, for good.
https://stonkcharity.xyz · https://x.com/stonkcharity · Solana · StonkFun (Raydium LaunchLab, SOL pair)

Same product as Pons Charity (RHC) and Montra Charity (Elysium). Read this file first.

## How the money moves (all proven on a mainnet fork, 8 Dec 2026)

1. A launch is a plain StonkFun **standard** LaunchLab pool whose `creator` is our program's vault PDA
   `["vault", mint]`. LaunchLab's `creator` does not sign: the launcher's wallet is the `payer`.
2. StonkFun forwards the creator's 0.5% share as **native SOL** to `pool.creator`, also to off-curve
   PDAs, also after graduation (verified on mainnet: forwarder `5CEbueQn…SPAG`).
3. Terms are written by `register`, signed by the MINT keypair while the mint does not exist: charity
   (donate.gg config id), charity share ≥ 50%, up to 5 legs (wallet / X id / GitHub id / burn). Immutable.
4. Keeper (permissionless work, keeper only pays fees): `split` books new SOL, `donate` sends the
   charity's share to **donate.gg's Solana relay** (`RLAYHr9…RZu`, `donate_pubkey_config_id_with_payer_v1`),
   credited to the vault. No bridge. donate.gg fee 3% on its own charity configs.
5. Wallet legs: `pay_wallet` (anyone). X/GitHub legs: `/api/claim` after OAuth, sent by the claims
   signer. Burn leg: keeper `burn` buys on the token's own pool and burns.

⛔ No withdraw, rescue or owner path to any vault. Admin rotates keeper / claims signer only.

## Layout

| path | what |
| --- | --- |
| `program/` | Anchor 0.31.1 program `3zqVpo17RKhMYV5y1g5TncTKxoQHJBApNrjMa5ofB2qh` (keypair `program/target/deploy/stonk_charity-keypair.json`). Cargo.lock pinned (copied from ~/pairs; Cargo 1.79 cannot parse edition-2024 crates). |
| `lib/` | shared TS (strip-types): `charity.ts` client, `launch.ts` (plan + `compileLaunch` atomic/two), `launchlab.ts`, `cpmm.ts`, `read.ts`, `lut.ts`, `stonkfun.ts` |
| `api/server.mjs` | :8830 loopback. logos/metadata, `/api/launches` (cached, shared in-flight, stale-on-error), `/api/rpc` (whitelisted proxy, key never in the page), `/api/pricing`, gate `/api/site`, OAuth, `/api/claimable`, `/api/claim` |
| `keeper/run.ts` | `pass` / `index` / `watch` / `health` |
| `web/` | the site (Vite root; root package.json drives it) |
| `deploy/` | `deploy.sh` (check, `--go`), `install.sh` (box), `units/`, `caddy-switch.sh` + `Caddyfile.snippet`, `deploy-program.sh`, `setup.ts` |
| `test/` | offline (16) · `test-fork/` real-mainnet-fork tests, `npm run test:fork` (fresh surfpool fork on :8977 per file, upstream = `SOL_RPC` in `.env.local`) |

## Traps already paid for

- 🔴 Review 8 Dec: first `burn` checked only the swap PROGRAM → keeper could route through its own CPMM
  pool and take the burn leg (PoC passed). Fixed: pool PDA pinned, ix whitelisted, vault's own
  accounts, on-chain floor 95% of x·y=k from pre-swap reserves, ≤ 1% of pool SOL side.
  `test-fork/rogue-pool.test.mjs` is that PoC, now refused.
- ⛔ Pre-funding the mint address between a separate register and launch BLOCKS LaunchLab create
  (`already in use`, fork-proven). `compileLaunch` goes atomic when it fits (≤ 2 extra recipients with
  a dev buy, anything without); else two txs + one retry on a fresh mint.
- The launch tx needs the lookup table (`lib/lut.ts`); without it worst case overflowed 1232 B.
- `ataOf` must allow off-curve owners (spl-token's default throws on the vault PDA).
- node strip-types cannot strip TS parameter properties.
- `/var/lib/stonkcharity` must be 751 (Caddy traverses to /logos), Montra lost 32 min to 750.

## State (8 Dec 2026, end of day one)

- 🟢 Program LIVE on mainnet `3zqVpo17…B2qh` (bytes == build), config initialized (admin ADMyk…dirK,
  keeper 4VPose65…5k3U, claims signer GwBHNMBX…3i2F), LUT `GdjjZgai…61qd` FROZEN, upgrade authority
  = ADMyk…dirK (operator), deployer swept to himYS.
- 🟢 SITE LIVE https://stonkcharity.xyz (Caddy block `# stonkcharity site`, backup
  `Caddyfile.bak-before-stonkcharity-site-20261208-150433`), LAUNCHING CLOSED (gate) until the main token.
- API :8830 active; index + health timers on; KEEPER TIMER OFF and DRY; keeper/claims signer UNFUNDED.
- Browser-verified on a fork in the operator's Chrome: launch from the form (atomic, 1132 B, terms +
  dev buy exact), token page, X claim to a fresh wallet, mobile 390/320 no overflow, contrast AA.
- Local stack: `node --experimental-strip-types test-fork/local-stack.mjs` + `npm run dev` (:5650);
  test wallet `test-fork/test-wallet.js` (Wallet Standard, in-page Ed25519 key, fork only).

## Go-live (operator steps marked YOU)

0. ✅ DONE 8 Dec: deployer key, buffer key on the Mac (`solana-keygen new --no-bip39-passphrase -o ~/.stonkcharity-deployer/deployer.json`, same for `buffer.json`); fund deployer ~5.6 SOL (≈2.4 comes back after deploy).
1. ✅ DONE: `deploy/deploy-program.sh` (dry) → `--go`. Compares dumped bytes with the build.
2. ✅ DONE: Box: `deploy/deploy.sh --go` (code + install.sh: generates keeper + claims signer ON THE BOX, prints addresses). Put `SOL_RPC=` in `/root/stonkcharity-ops/api.env`.
3. ADMIN = ADMyk5Zb1ZNc5j7fRwBt8AjGymo1GGDoea1YtRKodirK (operator, 8 Dec); also the upgrade authority after deploy. Fund keeper ~0.1 SOL, claims signer ~0.02 SOL.
4. ✅ DONE (LUT GdjjZgai…61qd, frozen): `deploy/setup.ts` with `CONFIRM_MAINNET=stonkcharity` → prints `LUT_ADDRESS` → api.env.
5. YOU: X + GitHub OAuth apps with callbacks `https://stonkcharity.xyz/api/auth/callback/x|github` → api.env (`X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_BEARER_TOKEN`, `TWITTERAPI_IO_KEY`?, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`).
6. YOU: main token: launch wallet + ticker → `MAIN_WALLET`, `MAIN_SYMBOL` in api.env; `ENABLE_WATCH=1`.
7. ✅ DONE caddy switch; index+health timers on. Keeper timer: `ENABLE_TIMERS=1 bash deploy/install.sh` once the keeper is funded.
8. Arm: `SEND=1` appended to `/root/stonkcharity-ops/keeper.key.env` only when the operator says so.
9. After a clean run of weeks: freeze the program (`solana program set-upgrade-authority --final`), operator's call.
