/**
 * Mainnet-fork harness (surfpool). Real LaunchLab, real StonkFun platform accounts, real donate.gg
 * relay; OUR program is written into the fork as an upgradeable program whose upgrade authority is
 * an in-memory throwaway key (no key file anywhere).
 *
 *   test-fork/fork.sh start   # surfpool on 127.0.0.1:8977, forked from SOL_RPC in .env.local
 *   npm run test:fork
 */
import { readFileSync } from 'node:fs'
import { AddressLookupTableProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { PROGRAM_ID } from '../lib/charity.ts'

export const FORK = process.env.FORK_RPC ?? 'http://127.0.0.1:8977'
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(FORK)) throw new Error(`⛔ fork tests run against a LOCAL fork only, got ${FORK}`)
export const conn = new Connection(FORK, 'confirmed')

export async function rpc(method, params) {
  const r = await fetch(FORK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  const j = await r.json()
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`)
  return j.result
}

/** Refuse to run against anything that is not a surfpool fork (a real node has no cheatcodes). */
export async function assertFork() {
  await rpc('surfnet_setAccount', [Keypair.generate().publicKey.toBase58(), { lamports: 1 }])
}

export const fund = (pk, sol) => rpc('surfnet_setAccount', [pk.toBase58(), { lamports: Math.round(sol * LAMPORTS_PER_SOL) }])

const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
export const programDataAddress = PublicKey.findProgramAddressSync([PROGRAM_ID.toBuffer()], LOADER)[0]

/** Writes program + programdata accounts so the fork runs our build with `authority` as upgrade authority. */
export async function installProgram(authority, soPath = new URL('../program/target/deploy/stonk_charity.so', import.meta.url)) {
  const elf = readFileSync(soPath)
  const rent = async (n) => await conn.getMinimumBalanceForRentExemption(n)
  if (process.env.FORK_LOADER !== 'upgradeable') {
    /*
     * ⚠ Since 8 Dec the program is LIVE, so the fork clones the mainnet (older) build and the fork's
     * program cache keeps running it whatever we write into its programdata. Written as an
     * executable LOADER-V2 account, the fork loads OUR build. Tests no longer call initialize
     * (setConfig writes the config), so nothing needs the upgradeable programdata.
     */
    await rpc('surfnet_setAccount', [PROGRAM_ID.toBase58(), { lamports: await rent(elf.length), data: elf.toString('hex'), owner: 'BPFLoader2111111111111111111111111111111111', executable: true }])
    // keep a programdata account answering for setup.ts's read of the upgrade authority
  }
  const header = Buffer.alloc(4 + 8 + 1 + 32)
  header.writeUInt32LE(3, 0) // UpgradeableLoaderState::ProgramData
  header.writeBigUInt64LE(BigInt(await conn.getSlot('confirmed')), 4)
  header[12] = 1 // Some(authority)
  authority.toBuffer().copy(header, 13)
  const pd = Buffer.concat([header, elf])
  await rpc('surfnet_setAccount', [programDataAddress.toBase58(), { lamports: await rent(pd.length), data: pd.toString('hex'), owner: LOADER.toBase58(), executable: false }])
  if (process.env.FORK_LOADER === 'upgradeable') {
    const prog = Buffer.alloc(4 + 32)
    prog.writeUInt32LE(2, 0)
    programDataAddress.toBuffer().copy(prog, 4)
    await rpc('surfnet_setAccount', [PROGRAM_ID.toBase58(), { lamports: await rent(prog.length), data: prog.toString('hex'), owner: LOADER.toBase58(), executable: true }])
  }
}

/** Sends a legacy-sized v0 tx signed by `signers` (first = fee payer). Returns { sig, logs, err }. */
export async function send(ixs, signers, { expectError = false, luts = [] } = {}) {
  const { blockhash } = await conn.getLatestBlockhash('confirmed')
  const msg = new TransactionMessage({ payerKey: signers[0].publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(luts)
  const tx = new VersionedTransaction(msg)
  tx.sign(signers)
  const bytes = tx.serialize().length
  let sig
  try {
    sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false })
  } catch (e) {
    const logs = e.logs ?? (typeof e.getLogs === 'function' ? await e.getLogs(conn).catch(() => []) : [])
    if (expectError) return { sig: null, logs, err: e, bytes }
    throw Object.assign(new Error(`send failed: ${e.message}\n${(logs ?? []).join('\n')}`), { logs })
  }
  for (let i = 0; i < 60; i++) {
    const st = (await conn.getSignatureStatuses([sig])).value[0]
    if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') break
    await new Promise((r) => setTimeout(r, 250))
  }
  const t = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 1 })
  const logs = t?.meta?.logMessages ?? []
  if (t?.meta?.err) {
    if (expectError) return { sig, logs, err: t.meta.err, bytes }
    throw new Error(`tx failed ${JSON.stringify(t.meta.err)}\n${logs.join('\n')}`)
  }
  if (expectError) throw new Error(`expected a failure, it landed: ${sig}`)
  return { sig, logs, err: null, bytes, tx: t }
}

/** The custom error name a failed send carries, from its logs. */
export const errorName = (res) => (res.logs ?? []).map((l) => /Error Code: (\w+)/.exec(l)?.[1]).find(Boolean) ?? JSON.stringify(res.err)

export const balance = (pk) => conn.getBalance(pk, 'confirmed').then(BigInt)

/** Creates + extends a lookup table on the fork and returns it once it is usable. */
export async function makeLut(authority, addresses) {
  const slot = await conn.getSlot('confirmed')
  const [create, lut] = AddressLookupTableProgram.createLookupTable({ authority: authority.publicKey, payer: authority.publicKey, recentSlot: slot - 1 })
  await send([create, AddressLookupTableProgram.extendLookupTable({ lookupTable: lut, authority: authority.publicKey, payer: authority.publicKey, addresses })], [authority])
  for (let i = 0; i < 40; i++) {
    const t = (await conn.getAddressLookupTable(lut)).value
    if (t && t.state.addresses.length === addresses.length && (await conn.getSlot('confirmed')) > slot + 1) return t
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('lookup table never became usable')
}

/** A Terms account for an EXISTING mint (terms cannot be registered once a mint exists, so graduated-pool tests write one). One burn leg. */
export async function writeBurnTerms(C, mint, { owedBurn, burnBps = 5000, quote = C.SOL_QUOTE }) {
  const { PublicKey: PK, Keypair: KP } = await import('@solana/web3.js')
  const termsBump = PK.findProgramAddressSync([Buffer.from('terms'), mint.toBuffer()], C.PROGRAM_ID)[1]
  const vaultBump = PK.findProgramAddressSync([Buffer.from('vault'), mint.toBuffer()], C.PROGRAM_ID)[1]
  const floor = BigInt(await conn.getMinimumBalanceForRentExemption(0))
  const b = Buffer.alloc(C.TERMS_SIZE)
  Buffer.from(C.ACCOUNT_DISC.Terms).copy(b, 0)
  let o = 8
  mint.toBuffer().copy(b, o); o += 32
  KP.generate().publicKey.toBuffer().copy(b, o); o += 32
  C.configIdKey('0xdc5048cf6f801b9b9a3d2d671f1869386bd455ec1fd4f2fb181c26985ec4ad46').toBuffer().copy(b, o); o += 32
  quote.mint.toBuffer().copy(b, o); o += 32
  quote.program.toBuffer().copy(b, o); o += 32
  b.writeUInt16LE(10000 - burnBps, o); o += 2
  b[o] = 1; o += 1
  b[o] = 4; b.writeUInt16LE(burnBps, o + 1); o += 43 * 5
  b.writeBigUInt64LE(owedBurn, o) // owed[0]
  o += 40 + 40 + 8 * 4 // owed, paid, donated, charity_owed, charity_sol_owed, donated_sol
  b.writeBigUInt64LE(floor, o); o += 8
  o += 8 // registered_at
  b[o] = vaultBump; b[o + 1] = termsBump
  const terms = C.termsPda(mint), vault = C.vaultPda(mint)
  await rpc('surfnet_setAccount', [terms.toBase58(), { lamports: await conn.getMinimumBalanceForRentExemption(b.length), data: b.toString('hex'), owner: C.PROGRAM_ID.toBase58(), executable: false }])
  await rpc('surfnet_setAccount', [vault.toBase58(), { lamports: Number(floor + (C.isNative(quote) ? owedBurn : 0n)) }])
  return { terms, vault, floor }
}

/**
 * Since 8 Dec 2026 the program is LIVE, so a fork clones the real config (admin = the operator) and
 * surfpool cannot delete an account (resetAccount re-clones). Tests therefore WRITE the config with
 * their own throwaway roles instead of calling initialize, exactly as if initialize had run.
 */
export async function setConfig({ admin, keeper, claimsSigner, minCharityBps = 5000 }) {
  const C = await import('../lib/charity.ts')
  const [pda, bump] = PublicKey.findProgramAddressSync([Buffer.from('config')], C.PROGRAM_ID)
  const b = Buffer.alloc(8 + 32 * 3 + 2 + 1)
  Buffer.from(C.ACCOUNT_DISC.Config).copy(b, 0)
  admin.toBuffer().copy(b, 8); keeper.toBuffer().copy(b, 40); claimsSigner.toBuffer().copy(b, 72)
  b.writeUInt16LE(minCharityBps, 104); b[106] = bump
  await rpc('surfnet_setAccount', [pda.toBase58(), { lamports: await conn.getMinimumBalanceForRentExemption(b.length), data: b.toString('hex'), owner: C.PROGRAM_ID.toBase58(), executable: false }])
}
