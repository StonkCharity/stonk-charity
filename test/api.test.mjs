/** Offline: the API's input rules. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
process.env.NODE_ENV = 'test'
const api = await import('../api/server.mjs')

const BASE = 'https://stonkcharity.xyz/logos'
test('metadata: image must be one of OUR content-addressed logos', () => {
  assert.ok(api.metadataDoc({ name: 'A', symbol: 'B', image: `${BASE}/${'a'.repeat(32)}.png` }, BASE).doc)
  assert.ok(api.metadataDoc({ name: 'A', symbol: 'B', image: 'https://evil.example/x.png' }, BASE).error)
  assert.ok(api.metadataDoc({ name: 'A', symbol: 'B', image: `${BASE}/../x.png` }, BASE).error)
  assert.ok(api.metadataDoc({ name: 'A', symbol: 'B', image: `${BASE}/${'a'.repeat(32)}.svg` }, BASE).error)
  assert.ok(api.metadataDoc({ name: '', symbol: 'B', image: `${BASE}/${'a'.repeat(32)}.png` }, BASE).error)
})
test('metadata: links must be https; StonkFun shape', () => {
  const ok = api.metadataDoc({ name: 'Water', symbol: 'WATER', image: `${BASE}/${'a'.repeat(32)}.jpg`, website: 'https://water.org', twitter: 'https://x.com/water' }, BASE).doc
  assert.equal(ok.external_url, 'https://water.org')
  assert.deepEqual(ok.properties.files, [{ uri: `${BASE}/${'a'.repeat(32)}.jpg`, type: 'image/jpeg' }])
  assert.equal(ok.extensions.twitter, 'https://x.com/water')
  assert.ok(api.metadataDoc({ name: 'A', symbol: 'B', image: `${BASE}/${'a'.repeat(32)}.png`, website: 'javascript:alert(1)' }, BASE).error)
  assert.ok(api.metadataDoc({ name: 'N'.repeat(40), symbol: 'S'.repeat(20), image: `${BASE}/${'a'.repeat(32)}.png` }, BASE).doc.name.length === 32)
})
test('launch gate: closed by default, closed on garbage, open on a recorded mint', () => {
  const d = mkdtempSync(join(tmpdir(), 'gate-'))
  assert.equal(api.siteState(join(d, 'none.json'), false).launchOpen, false)
  writeFileSync(join(d, 'bad.json'), '{"mint":"0xabc"}')
  assert.equal(api.siteState(join(d, 'bad.json'), false).launchOpen, false)
  writeFileSync(join(d, 'ok.json'), JSON.stringify({ mint: 'Fq1hTE7f5ft6EKxTEmoX5ZzBaxaZtpTpkV99JCeff4vh', symbol: 'CHARITY' }))
  const s = api.siteState(join(d, 'ok.json'), false)
  assert.equal(s.launchOpen, true)
  assert.equal(s.token.symbol, 'CHARITY')
})
test('uploads: SVG refused by magic bytes, PNG accepted shape', async () => {
  const svg = await api.storeLogo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), { dir: mkdtempSync(join(tmpdir(), 'l-')), publicBase: 'http://127.0.0.1:9/x' })
  assert.equal(svg.status, 415)
  assert.match(svg.error, /SVG/)
  const fakePng = await api.storeLogo(Buffer.from('<svg>.png'), { dir: mkdtempSync(join(tmpdir(), 'l-')), publicBase: 'http://127.0.0.1:9/x' })
  assert.equal(fakePng.status, 415)
})
test('rate limiter refuses without recording', () => {
  for (let i = 0; i < 3; i++) assert.equal(api.rateLimited('t1', 1000, 3), false)
  assert.equal(api.rateLimited('t1', 1000, 3), true)
  assert.equal(api.rateLimited('t1', 1000, 3), true)
})
test('claims: a leg pays a session only when provider AND id match', () => {
  const terms = { legs: [{ kind: 'x', id: 42n, owed: 5n, paid: 0n }, { kind: 'github', id: 42n, owed: 7n, paid: 0n }, { kind: 'wallet', owed: 1n, paid: 0n }] }
  assert.deepEqual(api.legsFor({ users: { x: { id: '42', handle: 'a' } } }, terms).map((l) => l.leg), [0])
  assert.deepEqual(api.legsFor({ users: { github: { id: '42', handle: 'a' } } }, terms).map((l) => l.leg), [1])
  assert.deepEqual(api.legsFor({ users: { x: { id: '43' } } }, terms), [])
  assert.deepEqual(api.legsFor(null, terms), [])
})
