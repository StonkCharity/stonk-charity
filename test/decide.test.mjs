import { test } from 'node:test'
import assert from 'node:assert/strict'
import { donationDecision, charityPending, LATE_MS } from '../keeper/src/decide.ts'
const SOL = 1_000_000_000n, now = Date.now()
test('$10 or more goes out at once', () => {
  assert.equal(donationDecision(SOL / 5n, 60, null, now).send, true) // $12
  assert.equal(donationDecision(170_000_000n, 60, null, now).send, true) // $10.20
  assert.equal(donationDecision(166_000_000n, 60, null, now).send, false) // $9.96
  assert.equal(donationDecision(SOL / 10n, 60, null, now).send, false) // $6
})
test('under $10 waits, but goes after 24 h from $1', () => {
  assert.equal(donationDecision(SOL / 20n, 60, now - LATE_MS + 1000, now).send, false)
  assert.equal(donationDecision(SOL / 20n, 60, now - LATE_MS, now).send, true) // $3 after a day
  assert.equal(donationDecision(SOL / 100n, 60, now - LATE_MS * 3, now).send, false) // $0.60 stays
})
test('SOL price unread: a fixed lamport amount stands in, never "send everything"', () => {
  assert.equal(donationDecision(170_000_000n, null, null, now).send, true)
  assert.equal(donationDecision(100_000_000n, null, null, now).send, false)
})
test('charity part of a vault', () => assert.equal(charityPending(5n, 1000n, 6000), 605n))
