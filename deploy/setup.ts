/**
 * Mainnet setup AFTER the program is deployed (deploy-program.sh): initialize the config, create the
 * launch lookup table, and read everything back. Idempotent: a rerun skips what exists and still
 * reads it all back.
 *
 *   SOL_RPC=… DEPLOYER_KEY_FILE=~/.stonkcharity-deployer/deployer.json ADMIN=<pubkey> \
 *   KEEPER_PUBKEY=<pubkey> CLAIMS_SIGNER_PUBKEY=<pubkey> CONFIRM_MAINNET=stonkcharity \
 *   node --experimental-strip-types deploy/setup.ts
 *
 * ⛔ A surfpool fork answers like mainnet (same genesis hash), so the fork is detected by its
 * cheatcode and REFUSED unless REHEARSAL=1. ⛔ Mainnet needs CONFIRM_MAINNET=stonkcharity.
 */
import { readFileSync } from 'node:fs'
import { AddressLookupTableProgram, Connection, Keypair, PublicKey, SYSVAR_SLOT_HASHES_PUBKEY, TransactionMessage, VersionedTransaction, ComputeBudgetProgram, type TransactionInstruction } from '@solana/web3.js'
import { PROGRAM_ID, configPda, decodeConfig, initializeIx } from '../lib/charity.ts'
import { lutAddresses } from '../lib/lut.ts'
import { fetchPricing } from '../lib/stonkfun.ts'

const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
export const programDataOf = (id = PROGRAM_ID) => PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0]

export async function isFork(rpc: string) {
  const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'surfnet_setAccount', params: [Keypair.generate().publicKey.toBase58(), { lamports: 1 }] }) }).then((x) => x.json()).catch(() => null)
  return Boolean(r && !r.error)
}

async function sendIxs(conn: Connection, payer: Keypair, ixs: TransactionInstruction[]) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }), ...ixs] }).compileToV0Message())
  tx.sign([payer])
  const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 5 })
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed')
  if (res.value.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(res.value.err)}`)
  return sig
}

/** A real, recent slot every node has (getSlot('finalized') flakes on load-balanced RPCs). */
async function recentLutSlot(conn: Connection) {
  const info = await conn.getAccountInfo(SYSVAR_SLOT_HASHES_PUBKEY, 'confirmed')
  if (!info) throw new Error('SlotHashes unreadable')
  return Number(info.data.readBigUInt64LE(8 + 40 * 32))
}

export async function setup(o: { conn: Connection; deployer: Keypair; admin: PublicKey; keeper: PublicKey; claimsSigner: PublicKey; lut?: PublicKey | null; log?: (s: string) => void }) {
  const { conn, deployer } = o
  const log = o.log ?? console.log
  // 1. the program exists, is executable, and its upgrade authority is the deployer
  const prog = await conn.getAccountInfo(PROGRAM_ID, 'confirmed')
  if (!prog?.executable) throw new Error(`program ${PROGRAM_ID.toBase58()} is not deployed`)
  const pd = await conn.getAccountInfo(programDataOf(), 'confirmed')
  if (!pd) throw new Error('programdata missing')
  const auth = pd.data[12] === 1 ? new PublicKey(pd.data.subarray(13, 45)) : null
  log(`program ${PROGRAM_ID.toBase58()} executable, upgrade authority ${auth?.toBase58() ?? 'NONE (frozen)'}`)
  // 2. config
  let cfgInfo = await conn.getAccountInfo(configPda(), 'confirmed')
  if (!cfgInfo) {
    if (!auth?.equals(deployer.publicKey)) throw new Error('only the upgrade authority can initialize, and that is not the deployer')
    const sig = await sendIxs(conn, deployer, [initializeIx({ payer: deployer.publicKey, admin: o.admin, keeper: o.keeper, claimsSigner: o.claimsSigner, minCharityBps: 5000, programData: programDataOf() })])
    log(`initialized config ${configPda().toBase58()} tx ${sig}`)
    cfgInfo = await conn.getAccountInfo(configPda(), 'confirmed')
  } else log(`config ${configPda().toBase58()} exists`)
  const cfg = decodeConfig(cfgInfo!.data as Buffer)
  // 3. lookup table
  const pricing = await fetchPricing()
  const want = lutAddresses(pricing)
  let lut = o.lut ?? null
  if (!lut) {
    const [create, addr] = AddressLookupTableProgram.createLookupTable({ authority: deployer.publicKey, payer: deployer.publicKey, recentSlot: await recentLutSlot(conn) })
    const sig = await sendIxs(conn, deployer, [create, AddressLookupTableProgram.extendLookupTable({ lookupTable: addr, authority: deployer.publicKey, payer: deployer.publicKey, addresses: want })])
    log(`created lookup table ${addr.toBase58()} tx ${sig}`)
    lut = addr
  }
  let table = null
  for (let i = 0; i < 40 && !table?.state.addresses.length; i++) {
    table = (await conn.getAddressLookupTable(lut, { commitment: 'confirmed' })).value
    if (!table?.state.addresses.length) await new Promise((r) => setTimeout(r, 500))
  }
  // 4. read-backs
  const checks: [string, boolean][] = [
    ['config.admin', cfg.admin.equals(o.admin)],
    ['config.keeper', cfg.keeper.equals(o.keeper)],
    ['config.claims_signer', cfg.claimsSigner.equals(o.claimsSigner)],
    ['config.min_charity_bps = 5000', cfg.minCharityBps === 5000],
    ['lookup table holds every launch address', !!table && want.every((a) => table!.state.addresses.some((b) => b.equals(a)))],
    ['lookup table authority is the deployer (can extend if StonkFun moves a platform)', !!table?.state.authority?.equals(deployer.publicKey)],
  ]
  for (const [n, ok] of checks) log(`${ok ? 'ok ' : 'BAD'} ${n}`)
  if (checks.some(([, ok]) => !ok)) throw new Error('read-backs failed')
  return { lut, config: cfg, upgradeAuthority: auth }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rpc = process.env.SOL_RPC ?? ''
  const fork = await isFork(rpc)
  if (fork && process.env.REHEARSAL !== '1') throw new Error('⛔ that RPC is a surfpool fork; set REHEARSAL=1 to rehearse')
  if (!fork && process.env.CONFIRM_MAINNET !== 'stonkcharity') throw new Error('⛔ mainnet: set CONFIRM_MAINNET=stonkcharity')
  const conn = new Connection(rpc, 'confirmed')
  const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.DEPLOYER_KEY_FILE!, 'utf8'))))
  const pk = (k: string) => new PublicKey(process.env[k] ?? (() => { throw new Error(`${k} missing`) })())
  const r = await setup({ conn, deployer, admin: pk('ADMIN'), keeper: pk('KEEPER_PUBKEY'), claimsSigner: pk('CLAIMS_SIGNER_PUBKEY'), lut: process.env.LUT_ADDRESS ? new PublicKey(process.env.LUT_ADDRESS) : null })
  console.log(`\nLUT_ADDRESS=${r.lut!.toBase58()}   (put this in /root/stonkcharity-ops/api.env)`)
}
