import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Keypair, PublicKey } from '@solana/web3.js'
import { parseBuffer, parseProgramData, sha256Hex, upgradeIx, LOADER, programDataAddress } from '../lib/upgrade.ts'
import { PROGRAM_ID } from '../lib/charity.ts'
const so = readFileSync(new URL('../program/target/deploy/stonk_charity.so', import.meta.url))
test('sha256Hex equals node crypto on the real build', async () => assert.equal(await sha256Hex(so), createHash('sha256').update(so).digest('hex')))
test('buffer / programdata headers parse', () => {
  const a = Keypair.generate().publicKey
  const buf = Buffer.concat([Buffer.from([1, 0, 0, 0, 1]), a.toBuffer(), so])
  const p = parseBuffer(buf)
  assert.ok(p.authority.equals(a))
  assert.equal(p.elf.length, so.length)
  const pd = Buffer.alloc(45); pd.writeUInt32LE(3, 0); pd[12] = 1; a.toBuffer().copy(pd, 13)
  assert.ok(parseProgramData(pd).authority.equals(a))
  assert.throws(() => parseBuffer(Buffer.alloc(40)))
})
test('upgrade instruction: loader Upgrade (3), 7 accounts, authority the only signer', () => {
  const auth = Keypair.generate().publicKey, buffer = Keypair.generate().publicKey
  const ix = upgradeIx({ buffer, authority: auth })
  assert.ok(ix.programId.equals(LOADER))
  assert.deepEqual([...ix.data], [3, 0, 0, 0])
  assert.ok(ix.keys[0].pubkey.equals(programDataAddress) && ix.keys[1].pubkey.equals(PROGRAM_ID) && ix.keys[2].pubkey.equals(buffer))
  assert.deepEqual(ix.keys.map((k) => k.isSigner), [false, false, false, false, false, false, true])
  assert.equal(programDataAddress.toBase58(), PublicKey.findProgramAddressSync([PROGRAM_ID.toBuffer()], LOADER)[0].toBase58())
})
