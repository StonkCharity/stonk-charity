/**
 * The REAL upgrade path, rehearsed: the fork clones the LIVE v1 program from mainnet (authority =
 * the operator's wallet); its authority is handed to a test key (cheatcode), the v2 build is staged
 * in a buffer, the admin page's own checks (lib/upgrade.ts) must pass, the exact Upgrade
 * instruction the page signs is sent, and afterwards the program must behave as v2.
 * Also: the checks refuse a buffer whose bytes differ from the reviewed build.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Keypair, PublicKey, ComputeBudgetProgram } from '@solana/web3.js'
import { conn, assertFork, fund, send, rpc, setConfig } from './harness.mjs'
import * as C from '../lib/charity.ts'
import { checkUpgrade, upgradeIx, LOADER, programDataAddress, parseProgramData } from '../lib/upgrade.ts'

const so = readFileSync(new URL('../program/target/deploy/stonk_charity.so', import.meta.url))
const SHA = createHash('sha256').update(so).digest('hex')
const admin = Keypair.generate()
const buffer = Keypair.generate().publicKey

async function stageBuffer(addr, elf, authority) {
  const d = Buffer.concat([Buffer.from([1, 0, 0, 0, 1]), authority.toBuffer(), elf])
  await rpc('surfnet_setAccount', [addr.toBase58(), { lamports: await conn.getMinimumBalanceForRentExemption(d.length), data: d.toString('hex'), owner: LOADER.toBase58(), executable: false }])
}

before(async () => {
  await assertFork()
  await fund(admin.publicKey, 10)
})

test('the fork runs the live v1 program: v2 register (with a quote account) fails on it', async () => {
  const pd = parseProgramData((await conn.getAccountInfo(programDataAddress)).data)
  assert.equal(pd.authority.toBase58(), 'ADMyk5Zb1ZNc5j7fRwBt8AjGymo1GGDoea1YtRKodirK', 'mainnet authority is the operator')
  await rpc('surfnet_setProgramAuthority', [C.PROGRAM_ID.toBase58(), admin.publicKey.toBase58()])
  assert.ok(parseProgramData((await conn.getAccountInfo(programDataAddress)).data).authority.equals(admin.publicKey))
  await setConfig({ admin: admin.publicKey, keeper: admin.publicKey, claimsSigner: admin.publicKey })
  const m = Keypair.generate()
  const r = await send([C.registerIx({ payer: admin.publicKey, mint: m.publicKey, configId: C.configIdKey('0x' + '22'.repeat(32)), charityBps: 10000, legs: [], quoteMint: C.WSOL })], [admin, m], { expectError: true })
  assert.ok(r.err, 'v1 rejects the v2 account list')
})

test("the admin page's checks refuse a buffer that is not the reviewed build", async () => {
  const bad = Buffer.from(so)
  bad[1000] ^= 0xff
  const other = Keypair.generate().publicKey
  await stageBuffer(other, bad, admin.publicKey)
  const c = await checkUpgrade(conn, { buffer: other, expectedSha256: SHA, expectedLength: so.length, signer: admin.publicKey })
  assert.equal(c.ok, false)
  assert.match(c.problems.join(' '), /not the reviewed build/)
  const wrongAuth = await checkUpgrade(conn, { buffer: other, expectedSha256: SHA, expectedLength: so.length, signer: Keypair.generate().publicKey })
  assert.match(wrongAuth.problems.join(' '), /Connect the upgrade authority/)
})

test('upgrade with the reviewed build: checks pass, the Upgrade lands, the program is v2', async () => {
  await stageBuffer(buffer, so, admin.publicKey)
  const c = await checkUpgrade(conn, { buffer, expectedSha256: SHA, expectedLength: so.length, signer: admin.publicKey })
  assert.deepEqual(c.problems, [])
  assert.equal(c.ok, true)
  const spill0 = await conn.getBalance(admin.publicKey)
  const r = await send([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }), upgradeIx({ buffer, authority: admin.publicKey })], [admin])
  console.log(`  upgrade tx ${r.bytes} B; buffer rent back to the signer: ${(await conn.getBalance(admin.publicKey)) - spill0 > 2e9}`)
  assert.equal(await conn.getAccountInfo(buffer), null, 'the buffer is consumed')
  // the deployed bytes are now the reviewed build
  const pd = (await conn.getAccountInfo(programDataAddress)).data
  assert.equal(createHash('sha256').update(pd.subarray(45, 45 + so.length)).digest('hex'), SHA)
  // and it behaves as v2: register with a quote account works, the terms record the quote
  // ⚠ an upgraded program is only visible from a LATER slot: retry briefly rather than guess a delay
  const m = Keypair.generate()
  let landed = false
  for (let i = 0; i < 20 && !landed; i++) {
    const r = await send([C.registerIx({ payer: admin.publicKey, mint: m.publicKey, configId: C.configIdKey('0x' + '22'.repeat(32)), charityBps: 10000, legs: [], quoteMint: new PublicKey('6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx') })], [admin, m], { expectError: true }).catch(() => ({ err: null }))
    landed = r.err === null
    if (!landed) await new Promise((res) => setTimeout(res, 500))
  }
  assert.ok(landed, 'v2 register lands after the upgrade')
  const t = C.decodeTerms(C.termsPda(m.publicKey), (await conn.getAccountInfo(C.termsPda(m.publicKey))).data)
  assert.equal(t.quote.mint.toBase58(), '6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx')
  // the upgrade authority stays with the signer (freezing is a separate, deliberate act)
  assert.ok(parseProgramData(pd).authority.equals(admin.publicKey))
})
