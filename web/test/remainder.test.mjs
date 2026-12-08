import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Keypair, PublicKey } from '@solana/web3.js'
import {
  BLANK_REMAINDER, maxSharePct, withShare, remainderTotalBps, remainderErrors, toLegs, walletProblem, rebalance,
} from '../src/lib/remainder.ts'
import { splitProblems } from '../../lib/charity.ts'

/**
 * ⛔⛔ The program refuses a split whose shares do not make exactly 10,000 with the charity's. The
 * form keeps them summing to 100 as they are typed, which is only safe to claim if it is true for
 * every path in, so it is asserted here rather than read off the JSX.
 */
const W = Array.from({ length: 6 }, () => Keypair.generate().publicKey.toBase58())
const wallet = (id, bps, i = Number(id) - 1) => ({ id, kind: 'wallet', value: W[i], resolved: null, bps })
const state = (burnOn, ...bpsList) => ({
  burn: { on: burnOn, bps: burnOn ? bpsList[0] : 0 },
  recipients: (burnOn ? bpsList.slice(1) : bpsList).map((b, i) => wallet(String(i + 1), b)),
})

test('⛔⛔ any typed value leaves the legs summing to exactly 100%', () => {
  for (const s of [state(true, 3400, 3300, 3300), state(false, 5000, 5000), state(true, 2500, 2500, 2500, 2500), state(false, 2000, 2000, 2000, 2000, 2000)]) {
    const keys = [...(s.burn.on ? ['burn'] : []), ...s.recipients.map((x) => x.id)]
    for (const k of keys) for (const typed of [-40, 0, 1, 7, 50, 99, 100, 500]) {
      assert.equal(remainderTotalBps(withShare(s, k, typed)), 10000, `${keys.length} legs, ${k} := ${typed}`)
    }
  }
})

test('⛔ no leg can be driven to zero', () => {
  const s = state(true, 3400, 3300, 3300)
  for (const typed of [100, 500, 98]) {
    const next = withShare(s, 'burn', typed)
    assert.ok(next.burn.bps > 0)
    for (const r of next.recipients) assert.ok(r.bps > 0)
  }
})

test('⛔ the cap is 100 minus one point for every other leg', () => {
  assert.equal(maxSharePct(state(false, 10000)), 100)
  assert.equal(maxSharePct(state(true, 5000, 5000)), 99)
  assert.equal(withShare(state(true, 2500, 2500, 2500, 2500), 'burn', 100).burn.bps, 9700)
})

test('⭐ raising one leg takes from the others in proportion', () => {
  const next = withShare(state(false, 2000, 6000, 2000), '1', 40)
  assert.equal(next.recipients[0].bps, 4000)
  assert.ok(next.recipients[1].bps > next.recipients[2].bps)
})

test('rebalance splits evenly in whole percent and sums to 100', () => {
  const r = rebalance(state(true, 0, 0, 0))
  assert.equal(remainderTotalBps(r), 10000)
  assert.deepEqual([r.burn.bps, ...r.recipients.map((x) => x.bps)], [3400, 3300, 3300])
})

test('BLANK_REMAINDER is a valid one-leg state at 100%', () => {
  assert.equal(remainderTotalBps(BLANK_REMAINDER), 10000)
})

test('⛔ a wallet must be a real, ON-CURVE Solana address', () => {
  assert.equal(walletProblem(W[0]), null)
  assert.match(walletProblem('0xc42c1009665d9a5e465f93977b87241dee432a22'), /valid Solana address/)
  assert.match(walletProblem(''), /valid Solana address/)
  // a program-derived address cannot sign: SOL sent there could never move again
  const pda = PublicKey.findProgramAddressSync([Buffer.from('vault')], new PublicKey('3zqVpo17RKhMYV5y1g5TncTKxoQHJBApNrjMa5ofB2qh'))[0]
  assert.match(walletProblem(pda.toBase58()), /program address/)
  assert.match(remainderErrors({ burn: { on: false, bps: 0 }, recipients: [{ ...wallet('1', 10000), value: pda.toBase58() }] }), /program address/)
})

test('⛔ the same wallet twice, an unresolved account and six legs are all refused', () => {
  assert.match(remainderErrors({ burn: { on: false, bps: 0 }, recipients: [wallet('1', 5000, 0), { ...wallet('2', 5000, 0) }] }), /already in the list/)
  assert.match(remainderErrors({ burn: { on: false, bps: 0 }, recipients: [{ id: 'a', kind: 'x', value: 'someone', resolved: null, bps: 10000 }] }), /Find each account/)
  assert.match(remainderErrors(state(true, 1000, 1800, 1800, 1800, 1800, 1800)), /At most 5/)
})

test('⛔⛔ toLegs gives shares of the WHOLE fee that the program accepts, at every charity share', () => {
  const x = { id: 'x', kind: 'x', value: '@a', resolved: { provider: 'x', id: '1234567', handle: 'a', name: 'A', avatar: null }, bps: 2000 }
  const g = { id: 'g', kind: 'github', value: 'b', resolved: { provider: 'github', id: '99', handle: 'b', name: 'B', avatar: null }, bps: 3000 }
  const r = { burn: { on: true, bps: 1700 }, recipients: [wallet('1', 3300), x, g] }
  assert.equal(remainderErrors(r), null)
  for (let charity = 5000; charity < 10000; charity += 100) {
    const legs = toLegs(r, charity)
    assert.deepEqual(splitProblems(charity, legs), [], `charity ${charity}`)
    assert.equal(legs[0].kind, 'burn')
    assert.equal(legs[2].id, 1234567n, 'the numeric id, never the handle')
    assert.ok(legs[1].wallet.equals(new PublicKey(W[0])))
  }
  assert.deepEqual(toLegs(r, 10000), [], 'all to the charity means no legs')
  assert.deepEqual(splitProblems(10000, []), [])
})
