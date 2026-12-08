import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DASH, fmtSol, fmtUnits, fmtUsd, fmtUsdCompact, parseSol, usdOf, toMs, pct } from '../src/lib/format.ts'

test('⛔ an unread amount is a dash, a real zero is 0', () => {
  assert.equal(fmtSol(null), DASH)
  assert.equal(fmtSol(0n), '0')
  assert.equal(fmtUsd(null), DASH)
  assert.equal(fmtUsdCompact(null), null)
  assert.equal(fmtUsdCompact(0), null, 'a market cap of zero beside a live token is a claim')
})

test('⛔⛔ SOL is TRUNCATED from the bigint, never rounded up', () => {
  assert.equal(fmtSol(1_999_999_999n, 4), '1.9999')
  assert.equal(fmtSol(1_234_567_890_123n, 2), '1,234.56')
  assert.equal(fmtSol(1_000_000_000n), '1')
  assert.equal(fmtSol(50n, 4), '<0.0001')
  assert.equal(fmtUnits(123456789012345678901234567n, 18, 2), '123,456,789.01')
})

test('figures are pinned to en-US grouping', () => {
  assert.equal(fmtSol(2_705_000_000_000n, 0), '2,705')
  assert.equal(fmtUsd(1234.5), '$1,235')
  assert.equal(fmtUsd(12.3), '$12.30')
  assert.equal(fmtUsdCompact(12_400), '$12.4k')
  assert.equal(fmtUsdCompact(1_250_000), '$1.3m')
})

test('USD = SOL x solUsd, and an unknown price is null', () => {
  assert.equal(usdOf(2_000_000_000n, 150), 300)
  assert.equal(usdOf(2_000_000_000n, null), null)
  assert.equal(usdOf(null, 150), null)
})

test('a typed SOL amount converts exactly, and junk is refused', () => {
  assert.equal(parseSol(''), 0n)
  assert.equal(parseSol('0.1'), 100_000_000n)
  assert.equal(parseSol('1.123456789'), 1_123_456_789n)
  assert.equal(parseSol('1.1234567891'), null, 'more than 9 decimals is not lamports')
  assert.equal(parseSol('1e3'), null)
  assert.equal(parseSol('-1'), null)
})

test('indexer timestamps: ms, seconds or ISO', () => {
  assert.equal(toMs(1_700_000_000), 1_700_000_000_000)
  assert.equal(toMs(1_700_000_000_000), 1_700_000_000_000)
  assert.equal(toMs('2026-12-08T00:00:00Z'), Date.parse('2026-12-08T00:00:00Z'))
  assert.equal(toMs(null), null)
})

test('percent from basis points', () => {
  assert.equal(pct(5000), '50')
  assert.equal(pct(1650), '16.5')
})
