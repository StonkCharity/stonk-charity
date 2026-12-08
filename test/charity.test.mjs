/** Offline: the hand-written client must match the program's IDL byte for byte. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Keypair, PublicKey } from '@solana/web3.js'
import * as C from '../lib/charity.ts'

const idl = JSON.parse(readFileSync(new URL('../program/target/idl/stonk_charity.json', import.meta.url)))

test('every instruction discriminator matches the IDL, and the IDL has no instruction we do not know', () => {
  const names = idl.instructions.map((i) => i.name).sort()
  assert.deepEqual(names, Object.keys(C.INSTRUCTION_DISC).sort())
  for (const i of idl.instructions) assert.deepEqual([...C.INSTRUCTION_DISC[i.name]], i.discriminator, i.name)
})

test('⛔ no escape hatch: the program has no withdraw/rescue/close/sweep instruction', () => {
  for (const i of idl.instructions) assert.ok(!/withdraw|rescue|close|sweep|drain|transfer|upgrade|migrate/i.test(i.name), i.name)
})

test('account + event discriminators match the IDL', () => {
  for (const a of idl.accounts) assert.deepEqual([...C.ACCOUNT_DISC[a.name]], a.discriminator, a.name)
  for (const e of idl.events.filter((e) => C.EVENT_DISC[e.name])) assert.deepEqual([...C.EVENT_DISC[e.name]], e.discriminator, e.name)
  for (const k of Object.keys(C.EVENT_DISC)) assert.ok(idl.events.some((e) => e.name === k), k)
})

test('IDL address is the program id the client uses', () => assert.equal(idl.address, C.PROGRAM_ID.toBase58()))

test('instruction account lists match the IDL order and count', () => {
  const m = Keypair.generate().publicKey, p = Keypair.generate().publicKey, cfg = Keypair.generate().publicKey
  const built = {
    register: C.registerIx({ payer: p, mint: m, configId: cfg, charityBps: 10000, legs: [] }),
    split: C.splitIx({ mint: m }),
    donate: C.donateIx({ payer: p, mint: m, configId: cfg }),
    pay_wallet: C.payWalletIx({ mint: m, leg: 0, recipient: p }),
    pay_wallet_token: C.payWalletTokenIx({ mint: m, leg: 0, recipient: p, quote: { mint: cfg, program: C.WSOL } }),
    claim_account: C.claimAccountIx({ claimsSigner: p, mint: m, leg: 0, recipient: p }),
    claim_account_token: C.claimAccountTokenIx({ claimsSigner: p, mint: m, leg: 0, recipient: p, quote: { mint: cfg, program: C.WSOL } }),
  }
  for (const [name, ix] of Object.entries(built)) {
    const want = idl.instructions.find((i) => i.name === name).accounts
    assert.equal(ix.keys.length, want.length, name)
    want.forEach((a, k) => {
      assert.equal(ix.keys[k].isSigner, !!a.signer, `${name}.${a.name} signer`)
      assert.equal(ix.keys[k].isWritable, !!a.writable, `${name}.${a.name} writable`)
    })
  }
})

test('Terms size = the program InitSpace (8 + struct)', () => {
  // mint, creator, config_id, quote_mint, quote_program (160) + charity_bps 2 + n_legs 1 + legs 5×43 + owed 40 + paid 40
  // + donated, charity_owed, charity_sol_owed, donated_sol, floor, registered_at (48) + 2 bumps
  assert.equal(C.TERMS_SIZE, 8 + 160 + 2 + 1 + 215 + 40 + 40 + 48 + 2)
})

test('decodeTerms round-trips a hand-encoded account', () => {
  const b = Buffer.alloc(C.TERMS_SIZE)
  Buffer.from(C.ACCOUNT_DISC.Terms).copy(b)
  const k = () => Keypair.generate().publicKey
  const mint = k(), creator = k(), cfg = k(), qm = k(), qp = k(), w = k()
  let o = 8
  for (const x of [mint, creator, cfg, qm, qp]) { x.toBuffer().copy(b, o); o += 32 }
  b.writeUInt16LE(6000, o); o += 2
  b[o++] = 2
  b[o] = 1; b.writeUInt16LE(3000, o + 1); w.toBuffer().copy(b, o + 3); o += 43
  b[o] = 3; b.writeUInt16LE(1000, o + 1); b.writeBigUInt64LE(583231n, o + 35); o += 43 * 4
  b.writeBigUInt64LE(11n, o); b.writeBigUInt64LE(22n, o + 8); o += 40
  b.writeBigUInt64LE(33n, o); o += 40
  b.writeBigUInt64LE(1000n, o); b.writeBigUInt64LE(77n, o + 8); b.writeBigUInt64LE(5n, o + 16); b.writeBigUInt64LE(9n, o + 24); b.writeBigUInt64LE(650240n, o + 32); b.writeBigInt64LE(1765000000n, o + 40)
  const t = C.decodeTerms(PublicKey.default, b)
  assert.ok(t.mint.equals(mint) && t.creator.equals(creator) && t.configId.equals(cfg) && t.quote.mint.equals(qm) && t.quote.program.equals(qp))
  assert.equal(t.charityBps, 6000)
  assert.ok(t.legs[0].wallet.equals(w))
  assert.equal(t.legs[1].id, 583231n)
  assert.deepEqual([t.legs[0].owed, t.legs[1].owed, t.legs[0].paid], [11n, 22n, 33n])
  assert.deepEqual([t.donated, t.charityOwed, t.charitySolOwed, t.donatedSol, t.floor, t.registeredAt], [1000n, 77n, 5n, 9n, 650240n, 1765000000])
})

test('splitProblems mirrors the program rules', () => {
  const w = Keypair.generate().publicKey
  assert.deepEqual(C.splitProblems(10000, []), [])
  assert.deepEqual(C.splitProblems(5000, [{ kind: 'wallet', bps: 5000, wallet: w }]), [])
  assert.ok(C.splitProblems(4999, [{ kind: 'wallet', bps: 5001, wallet: w }]).length)
  assert.ok(C.splitProblems(6000, [{ kind: 'wallet', bps: 3000, wallet: w }]).length)
  assert.ok(C.splitProblems(6000, [{ kind: 'burn', bps: 2000 }, { kind: 'burn', bps: 2000 }]).length)
  assert.ok(C.splitProblems(6000, [{ kind: 'x', bps: 4000, id: 0n }]).length)
})

test('config ids: EVM hex and Solana base58 are the same 32 bytes (St. Jude)', () => {
  const k = C.configIdKey('0xdc5048cf6f801b9b9a3d2d671f1869386bd455ec1fd4f2fb181c26985ec4ad46')
  assert.equal(k.toBase58(), 'Fq1hTE7f5ft6EKxTEmoX5ZzBaxaZtpTpkV99JCeff4vh') // donate.gg's own idBase58
  assert.equal(C.configIdHex(k), '0xdc5048cf6f801b9b9a3d2d671f1869386bd455ec1fd4f2fb181c26985ec4ad46')
})

test('parseEvents reads only lines emitted by OUR program', () => {
  const ev = Buffer.alloc(120)
  Buffer.from(C.EVENT_DISC.Donated).copy(ev)
  ev.writeBigUInt64LE(5n, 104)
  const line = 'Program data: ' + ev.toString('base64')
  const ours = [`Program ${C.PROGRAM_ID.toBase58()} invoke [1]`, line, `Program ${C.PROGRAM_ID.toBase58()} success`]
  const theirs = ['Program Evil1111111111111111111111111111111111 invoke [1]', line, 'Program Evil1111111111111111111111111111111111 success']
  assert.equal(C.parseEvents(ours).length, 1)
  assert.equal(C.parseEvents(ours)[0].amount, 5n)
  assert.equal(C.parseEvents(theirs).length, 0)
  // our event inside a nested CPI frame of another program is not ours either
  assert.equal(C.parseEvents([`Program ${C.PROGRAM_ID.toBase58()} invoke [1]`, 'Program Evil1111111111111111111111111111111111 invoke [2]', line, 'Program Evil1111111111111111111111111111111111 success', `Program ${C.PROGRAM_ID.toBase58()} success`]).length, 0)
})
