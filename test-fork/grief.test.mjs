/**
 * Review finding 6: between register and the launch the mint address is public. Can a stranger
 * block the launch by sending the mint address lamports first?
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair, SystemProgram } from '@solana/web3.js'
import { conn, assertFork, fund, installProgram, programDataAddress, send, makeLut, setConfig } from './harness.mjs'
import * as C from '../lib/charity.ts'
import { planCharityLaunch, freshView } from '../lib/launch.ts'
import { readPool, readFeeConfig } from '../lib/launchlab.ts'
import { fetchPricing } from '../lib/stonkfun.ts'
import { lutAddresses } from '../lib/lut.ts'

const admin = Keypair.generate(), launcher = Keypair.generate(), griefer = Keypair.generate()
let pricing, lut
before(async () => {
  await assertFork()
  for (const k of [admin, launcher, griefer]) await fund(k.publicKey, 20)
  await installProgram(admin.publicKey)
  await setConfig({ admin: admin.publicKey, keeper: admin.publicKey, claimsSigner: admin.publicKey })
  pricing = await fetchPricing()
  lut = await makeLut(admin, lutAddresses(pricing))
})

test('a launch whose mint address was pre-funded by a stranger', async () => {
  const mint = Keypair.generate()
  const fees = await readFeeConfig(conn, freshView(pricing, mint.publicKey, C.vaultPda(mint.publicKey)))
  const plan = planCharityLaunch({ payer: launcher.publicKey, pricing, name: 'Grief', symbol: 'GRIEF', uri: 'https://stonkcharity.xyz/logos/x.json', devBuy: 100_000_000n, configId: C.configIdKey('0xdc5048cf6f801b9b9a3d2d671f1869386bd455ec1fd4f2fb181c26985ec4ad46'), charityBps: 10000, legs: [] }, mint, fees)
  await send(plan.registerIxs, [launcher, mint])
  await send([SystemProgram.transfer({ fromPubkey: griefer.publicKey, toPubkey: mint.publicKey, lamports: 1_000_000 })], [griefer])
  const r = await send(plan.launchIxs, [launcher, mint], { luts: [lut], expectError: true }).catch((e) => ({ landed: true, e }))
  if (r.landed) {
    console.log('  LaunchLab TOLERATES a pre-funded mint: the launch landed anyway')
    const view = await readPool(conn, mint.publicKey)
    assert.ok(view.creator.equals(plan.vault))
  } else {
    console.log('  ⛔ pre-funding BLOCKS the launch:', (r.logs ?? []).filter((l) => /already in use|Error|failed/.test(l)).slice(-3).join(' | '))
  }
})
