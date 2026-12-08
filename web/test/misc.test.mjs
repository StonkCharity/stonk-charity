import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { defaultWebsite, twitterLink, telegramLink, SITE_URL } from '../src/lib/brand.ts'
import { parsePath } from '../src/lib/router.ts'
import { resolveImage } from '../src/lib/logo.ts'
import { parseCharities, searchCharities, charityByConfig } from '../src/lib/charities.ts'
import * as C from '../src/lib/constants.ts'
import { PROGRAM_ID, RELAY_PROGRAM, MIN_CHARITY_BPS } from '../../lib/charity.ts'
import { LAUNCHLAB_PROGRAM } from '../../lib/launchlab.ts'

test('⛔ the addresses the pages link to are the chain layer\'s own', () => {
  assert.equal(C.CHARITY_PROGRAM, PROGRAM_ID.toBase58())
  assert.equal(C.RELAY_PROGRAM, RELAY_PROGRAM.toBase58())
  assert.equal(C.LAUNCHLAB_PROGRAM, LAUNCHLAB_PROGRAM.toBase58())
  assert.equal(C.MIN_CHARITY_BPS, MIN_CHARITY_BPS)
})

test('a launch with no website gets the site root; a typed one is kept, trimmed', () => {
  assert.equal(defaultWebsite(''), SITE_URL)
  assert.equal(defaultWebsite('  \n'), SITE_URL)
  assert.equal(defaultWebsite('  https://example.org '), 'https://example.org')
})

test('social links become the https links the metadata accepts', () => {
  assert.equal(twitterLink('@stonkcharity'), 'https://x.com/stonkcharity')
  assert.equal(twitterLink('x.com/stonkcharity'), 'https://x.com/stonkcharity')
  assert.equal(twitterLink('not a handle!'), '')
  assert.equal(telegramLink('@mygroup'), 'https://t.me/mygroup')
  assert.equal(telegramLink('https://t.me/mygroup'), 'https://t.me/mygroup')
})

test('routes: real paths, a token only for a base58 mint', () => {
  assert.deepEqual(parsePath('/launch/'), { name: 'launch' })
  assert.deepEqual(parsePath('/how-it-works'), { name: 'how' })
  assert.deepEqual(parsePath('/token/A6uTfMNdKmHXtPTTo2V9Wm6TuX3DEdk1V9XEsGpRfomo'), { name: 'token', mint: 'A6uTfMNdKmHXtPTTo2V9Wm6TuX3DEdk1V9XEsGpRfomo' })
  assert.deepEqual(parsePath('/token/0xabc'), { name: 'home' })
})

test('images: ipfs through a gateway that serves, nothing unvalidated reaches src', () => {
  assert.equal(resolveImage('ipfs://bafyX'), 'https://gateway.pinata.cloud/ipfs/bafyX')
  assert.equal(resolveImage('javascript:alert(1)'), null)
  assert.equal(resolveImage(''), null)
})

test('the charity directory parses, searches by rank and joins by either id form', () => {
  const rows = JSON.parse(readFileSync(new URL('../public/charities.json', import.meta.url), 'utf8'))
  const all = parseCharities(rows)
  assert.ok(all.length > 2000)
  assert.equal(searchCharities(all, "St. Jude Children's")[0].slug, 'st-jude')
  assert.ok(searchCharities(all, 'hospital').length > 0)
  const c = all[0]
  assert.equal(charityByConfig(all, c.configId.toUpperCase().replace('0X', '0x'))?.slug, c.slug)
})

/* ── COPY RULES (hard): no em dashes, "--", emojis or build-status narration in user-facing text ── */
function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|html)$/.test(n) ? [p] : []
  })
}
/* comments become blank lines, so reported line numbers stay true */
const blank = (m) => m.replace(/[^\n]/g, '')
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, blank)
  .replace(/<!--[\s\S]*?-->/g, blank)
  .split('\n').map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1')).join('\n')

test('⛔ copy rules: no em dash, no "--", no emoji, no build-status narration in shipped text', () => {
  const root = new URL('..', import.meta.url).pathname
  const bad = []
  for (const f of [...files(join(root, 'src')), join(root, 'index.html')]) {
    if (f.endsWith('.css')) continue
    const code = stripComments(readFileSync(f, 'utf8'))
    code.split('\n').forEach((line, i) => {
      if (/—/.test(line)) bad.push(`${f}:${i + 1} em dash`)
      /* a spaced double hyphen used as a dash; BEM modifiers like `split--sm` are not text */
      if (/(^|[\s>'"])--([\s<'"]|$)/.test(line)) bad.push(`${f}:${i + 1} "--"`)
      if (/\p{Extended_Pictographic}/u.test(line.replace(/[©®™]/g, ''))) bad.push(`${f}:${i + 1} emoji`)
      if (/coming soon|not live yet|launching soon|under construction/i.test(line)) bad.push(`${f}:${i + 1} build status`)
      if (/["'>]\s*#[A-Za-z]\w+/.test(line) && !/#[0-9a-fA-F]{3,8}\b|href=|#how|#top|#donations|#launch|#explore/.test(line)) bad.push(`${f}:${i + 1} hashtag?`)
    })
  }
  assert.deepEqual(bad, [])
})

test('our own logo store loads same-origin from any of our hosts; strangers\' hosts are left alone', () => {
  const f = '0123456789abcdef0123456789abcdef'
  assert.equal(resolveImage(`https://stonkcharity.xyz/logos/${f}.json`), `/logos/${f}.json`)
  // ⛔ local hosts are mapped in DEV builds only (production bundles must not name them); node = production semantics
  assert.equal(resolveImage(`http://127.0.0.1:8830/logos/${f}.png`), `http://127.0.0.1:8830/logos/${f}.png`)
  assert.equal(resolveImage(`https://evil.example/logos/${f}.png`), `https://evil.example/logos/${f}.png`)
})
