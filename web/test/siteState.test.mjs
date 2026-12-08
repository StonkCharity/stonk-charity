import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSite, isPlatformToken, CLOSED } from '../src/lib/siteState.ts'

const T = { mint: 'A6uTfMNdKmHXtPTTo2V9Wm6TuX3DEdk1V9XEsGpRfomo', creator: 'himYS1111111111111111111111111111111111111', name: 'Stonk Charity', symbol: 'CHARITY', image: 'https://stonkcharity.xyz/logos/x.png', tx: '5x', slot: 1, at: null }

test('before any answer the site is closed', () => {
  assert.equal(CLOSED.launchOpen, false)
  assert.equal(CLOSED.token, null)
  assert.equal(CLOSED.known, false)
})

test('a closed answer stays closed and carries no token', () => {
  const s = parseSite({ launchOpen: false, token: null, config: { lut: '', mainSymbol: 'CHARITY' } })
  assert.equal(s.launchOpen, false); assert.equal(s.token, null); assert.equal(s.known, true)
})

test('an open answer carries the token, the lookup table and the main symbol', () => {
  const s = parseSite({ launchOpen: true, token: T, config: { lut: T.mint, mainSymbol: 'STONKC' } })
  assert.equal(s.token.symbol, 'CHARITY')
  assert.equal(s.lut, T.mint)
  assert.equal(s.mainSymbol, 'STONKC')
  assert.equal(isPlatformToken(s, T.mint), true)
  assert.equal(isPlatformToken(s, '1'.repeat(32)), false)
})

test('⛔ anything that is not the API answer is NOT read as open', () => {
  assert.equal(parseSite('<!doctype html>'), null)
  assert.equal(parseSite(null), null)
  assert.equal(parseSite({}), null)
  assert.equal(parseSite({ launchOpen: 'true', token: T }), null)
})

test('a malformed token or config is dropped, not trusted', () => {
  const s = parseSite({ launchOpen: true, token: { ...T, mint: '0xnope' }, config: { lut: 'x', mainSymbol: '<b>' } })
  assert.equal(s.token, null)
  assert.equal(s.lut, '')
  assert.equal(s.mainSymbol, 'CHARITY')
})
