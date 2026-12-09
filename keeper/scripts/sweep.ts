/**
 * Wind-down sweep (9 Dec 2026): the keeper's and the claims signer's whole SOL balance to the
 * address the operator named. DRY unless `--send`. Run BY THE OPERATOR on the box.
 *   node --experimental-strip-types keeper/scripts/sweep.ts [--send]
 */
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js'

const TO = new PublicKey('himYSjpEF2wmuMEMK56RZf9hM77YxDGkitCor9EJPBP')
const FEE = 5000
const send = process.argv.includes('--send')
const conn = new Connection(process.env.SOL_RPC ?? 'https://api.mainnet-beta.solana.com', 'confirmed')
for (const name of ['KEEPER_KEY', 'CLAIMS_SIGNER_KEY']) {
  const raw = process.env[name]
  if (!raw) { console.log(`${name}: not set, skipped`); continue }
  const k = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)))
  const bal = await conn.getBalance(k.publicKey, 'confirmed')
  const amount = bal - FEE
  if (amount <= 0) { console.log(`${name} ${k.publicKey.toBase58()}: ${bal / 1e9} SOL, nothing to send`); continue }
  console.log(`${name} ${k.publicKey.toBase58()}: ${(amount / 1e9).toFixed(9)} SOL → ${TO.toBase58()}${send ? '' : ' (dry)'}`)
  if (!send) continue
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: k.publicKey, toPubkey: TO, lamports: amount }))
  console.log('  sent', await sendAndConfirmTransaction(conn, tx, [k], { commitment: 'confirmed' }))
}
