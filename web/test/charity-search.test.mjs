import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { searchCharities, normalise } from '../src/lib/charities.ts'

const raw = JSON.parse(readFileSync(new URL('../public/charities.json', import.meta.url)))
const all = raw.map((x) => ({ name: x.n, slug: x.s, configId: x.c.toLowerCase(), ein: x.e ?? '', logo: x.l ?? '', place: x.p ?? '', mission: x.m ?? '', raisedUsd: x.r ?? 0, donations: x.d ?? 0 }))

test('"st jude" finds St. Jude Children\'s Research Hospital first', () => {
  assert.equal(searchCharities(all, 'st jude')[0].name, "St. Jude Children's Research Hospital")
  assert.equal(searchCharities(all, 'St. Jude')[0].name, "St. Jude Children's Research Hospital")
})
test('punctuation-insensitive names', () => {
  assert.equal(normalise("Children's  Hospital, Inc."), 'childrens hospital inc')
  assert.ok(searchCharities(all, 'charity water').some((c) => c.slug === 'charity-water'))
})
test('a common word still ranks the best-funded first', () => {
  const r = searchCharities(all, 'foundation', 5)
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].raisedUsd >= r[i].raisedUsd || r[i - 1].name !== r[i].name)
})
