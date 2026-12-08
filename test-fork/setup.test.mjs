/** deploy/setup.ts rehearsed on a fork: initialize, lookup table, read-backs, idempotent rerun, and refusals. */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair } from '@solana/web3.js'
import { conn, FORK, assertFork, fund, installProgram, setConfig } from './harness.mjs'
import { setup, isFork } from '../deploy/setup.ts'

const deployer = Keypair.generate(), admin = Keypair.generate().publicKey, keeper = Keypair.generate().publicKey, claims = Keypair.generate().publicKey
before(async () => {
  await assertFork()
  await fund(deployer.publicKey, 5)
})
test('the fork is recognised as a fork', async () => assert.equal(await isFork(FORK), true))
test('setup read-backs catch a config whose roles are not the ones asked for', async () => {
  await installProgram(deployer.publicKey)
  await setConfig({ admin: Keypair.generate().publicKey, keeper, claimsSigner: claims })
  await assert.rejects(setup({ conn, deployer, admin, keeper, claimsSigner: claims, log: () => {} }), /read-backs failed/)
})
test('setup with the config in place: creates the LUT, reads back; a rerun only reads back', async () => {
  await installProgram(deployer.publicKey)
  await setConfig({ admin, keeper, claimsSigner: claims })
  const r = await setup({ conn, deployer, admin, keeper, claimsSigner: claims, log: (s) => console.log('  ' + s) })
  assert.ok(r.lut)
  const again = await setup({ conn, deployer, admin, keeper, claimsSigner: claims, lut: r.lut, log: () => {} })
  assert.ok(again.lut.equals(r.lut))
})
