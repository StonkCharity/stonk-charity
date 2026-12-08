import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseLaunches, capUsd, launchesBy, walletLegs, isGraduated } from '../src/lib/launches.ts'
import { parseDonations, totalLamports, donationsForCharity } from '../src/lib/donations.ts'
import { parseBurns, totalBurned } from '../src/lib/burns.ts'
import { indexByCharity, statFor, totals } from '../src/lib/charityStats.ts'
import { toConfigHex, toConfigBase58 } from '../src/lib/configId.ts'
import { configIdKey, configIdHex } from '../../lib/charity.ts'

const HEX = '0xdc5048cf6f801b9b9a3d2d671f1869386bd455ec1fd4f2fb181c26985ec4ad46'
const B58 = toConfigBase58(HEX)
const ME = 'himYS1111111111111111111111111111111111111'
const row = (o = {}) => ({
  mint: 'M1111111111111111111111111111111111111111', name: 'Water', symbol: 'WATER', uri: '', creator: ME,
  configId: B58, charityBps: 5000,
  legs: [{ kind: 'wallet', bps: 5000, wallet: ME, owed: '123', paid: '9007199254740993' }],
  donated: '1500000000', undistributed: '0', charityOwed: '7', stage: 'curve', progress: 0.5, priceSol: 1e-7,
  supply: '1000000000000000', decimals: 6, marketCapSol: 100, registeredAt: 10, poolId: 'P', ...o,
})

test('config ids: the site\'s base58 and the directory\'s hex are the same 32 bytes as lib/charity.ts', () => {
  assert.equal(B58, configIdKey(HEX).toBase58())
  assert.equal(toConfigHex(B58), HEX)
  assert.equal(configIdHex(configIdKey(B58)), HEX)
  assert.equal(toConfigHex(HEX.toUpperCase().replace('0X', '0x')), HEX)
  assert.equal(toConfigHex('nope'), null)
})

test('/api/launches: amounts become exact bigints', () => {
  const a = parseLaunches({ ok: true, stale: false, at: 1, solUsd: 150, launches: [row()] })
  const l = a.launches[0]
  assert.equal(l.donated, 1_500_000_000n)
  assert.equal(l.legs[0].paid, 9007199254740993n, 'past 2^53, exact')
  assert.equal(l.configHex, HEX)
  assert.equal(a.solUsd, 150)
})

test('⛔ a failed /api/launches is null, never an empty list', () => {
  assert.equal(parseLaunches({ ok: false, launches: [] }), null)
  assert.equal(parseLaunches('<html>'), null)
  assert.deepEqual(parseLaunches({ ok: true, launches: [] }).launches, [], 'a real empty answer is an answer')
})

test('⛔ market cap: unread price or SOL price is null, never zero', () => {
  const l = parseLaunches({ ok: true, launches: [row()] }).launches[0]
  assert.equal(capUsd(l, { solUsd: 150, quoteUsd: {} }), 15000)
  assert.equal(capUsd(l, { solUsd: null, quoteUsd: {} }), null)
  assert.equal(capUsd({ ...l, marketCapQuote: null }, { solUsd: 150, quoteUsd: {} }), null)
})

test('a launch is in exactly one stage section', () => {
  for (const stage of ['curve', 'migrating', 'graduated']) {
    const l = parseLaunches({ ok: true, launches: [row({ stage })] }).launches[0]
    assert.equal(isGraduated(l), stage !== 'curve')
  }
})

test('launches by a wallet; no wallet means none, never everyone\'s', () => {
  const ls = parseLaunches({ ok: true, launches: [row({ registeredAt: 1 }), row({ mint: 'X', registeredAt: 5 }), row({ creator: 'other' })] }).launches
  assert.deepEqual(launchesBy(ls, ME).map((l) => l.registeredAt), [5, 1])
  assert.deepEqual(launchesBy(ls, null), [])
  assert.equal(walletLegs(ls[0], ME).length, 1)
  assert.equal(walletLegs(ls[0], 'someone').length, 0)
})

test('⛔⛔ /api/donations unreadable is UNREADABLE, never an empty register', () => {
  assert.equal(parseDonations({ ok: false, rows: [] }).ok, false)
  assert.equal(parseDonations(null).ok, false)
  const d = parseDonations({ ok: true, complete: true, rows: [
    { mint: 'M', configId: B58, lamports: '5', tx: 'a', slot: 1, at: 1_700_000_000 },
    { mint: 'M', configId: B58, lamports: 'junk', tx: 'b', slot: 2 },
    { mint: 'N', configId: B58, lamports: '7', tx: 'c', slot: 3 },
  ] })
  assert.equal(d.ok, true); assert.equal(d.complete, true)
  assert.deepEqual(d.rows.map((r) => r.tx), ['c', 'a'], 'newest first, the bad row dropped')
  assert.equal(totalLamports(d.rows), 12n)
  assert.equal(donationsForCharity(d.rows, HEX).length, 2, 'joined by hex or base58')
})

test('/api/burns: one token, exact, incomplete says so', () => {
  const b = parseBurns({ ok: true, complete: false, rows: [
    { mint: 'M', burned: '123456789012345678901', spent: '1', tx: 'a', slot: 2 },
    { mint: 'N', burned: '1', spent: '1', tx: 'b', slot: 3 },
  ] }, 'M')
  assert.equal(b.complete, false)
  assert.equal(totalBurned(b.rows), 123456789012345678901n)
  assert.equal(parseBurns({ ok: false }).ok, false)
})

test('charity stats come from launches HERE; absence is absence, not zero', () => {
  const ls = parseLaunches({ ok: true, launches: [row(), row({ mint: 'Y', donated: '500000000' })] }).launches
  const i = indexByCharity(ls, (l) => (Number(l.donated) / 1e9) * 100)
  assert.equal(statFor(i, HEX).launches, 2)
  assert.equal(statFor(i, HEX).donatedUsd, 200)
  assert.equal(statFor(i, HEX).unpriced, 0)
  assert.equal(statFor(i, '0x' + '11'.repeat(32)), null)
  assert.equal(totals(i).charities, 1)
})
