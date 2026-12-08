# Stonk Charity

Launch a token on Stonk and choose a charity to receive its trading fees.

https://stonkcharity.xyz · https://x.com/stonkcharity

Every token launched here is paired with a charity. The charity, the fee split and the fee tier are fixed onchain from the moment the token is created. At least half of every fee goes to the charity; the rest can go to wallets, X accounts, GitHub users or a buyback and burn.

## How it works

1. **Launch.** The site builds a StonkFun (Raydium LaunchLab) launch whose creator is a vault owned by the Stonk Charity program. The program records the charity and the split before the token exists.
2. **Trading earns fees.** StonkFun pays the creator's share of every trade's fee, in the token's pair (SOL, USDC, STONK, a stock token or any other pair), to the vault.
3. **It reaches the charity.** The keeper books the charity's share and donates it through Donate.gg's donation relay on Solana, naming the charity in the same transaction. A pair the relay does not accept is converted to SOL first. Every donation is onchain.

## Program

`3zqVpo17RKhMYV5y1g5TncTKxoQHJBApNrjMa5ofB2qh` (Solana mainnet, Anchor). Source in `program/`.

## Layout

| Path | What |
| --- | --- |
| `program/` | the onchain program |
| `lib/` | shared TypeScript: instructions, launch building, pool reads |
| `api/` | the site's API |
| `keeper/` | donations, conversions, payouts, burns, the event indexer and the launch watcher |
| `web/` | the site (Vite, React) |
| `test/`, `web/test/` | offline tests |
| `test-fork/` | tests against a mainnet fork |
