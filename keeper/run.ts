/**
 * The keeper's entry point. One command per systemd unit:
 *
 *   node --experimental-strip-types keeper/run.ts pass     # distribute / pay / burn (DRY unless SEND=1)
 *   node --experimental-strip-types keeper/run.ts index    # donations + burns indexes
 *   node --experimental-strip-types keeper/run.ts watch    # the launch gate (long-running, exits once open)
 *   node --experimental-strip-types keeper/run.ts health   # status.json for /api/status
 *
 * Env: SOL_RPC, KEEPER_KEY_FILE (pass), SEND=1 (arm), STATE_DIR, MAIN_WALLET + MAIN_SYMBOL (watch),
 * KICK_FILE (watch writes it after opening so a pass runs at once).
 * ⛔ SEND must be exactly "1": anything else is a dry pass.
 */
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { Connection, Keypair, PublicKey } from '@solana/web3.js'
import { runPass } from './src/pass.ts'
import { indexOnce } from './src/index.ts'
import { findMainLaunch, writeMainToken, setMainImage } from './src/watch.ts'
import { copyTokenImage } from './src/image.ts'
import { configPda, decodeConfig } from '../lib/charity.ts'
import { fetchPricing } from '../lib/stonkfun.ts'
import { readAllTerms } from '../lib/read.ts'
import { vaultPda, vaultQuote, isNative } from '../lib/charity.ts'
import { charityPending, donationDecision } from './src/decide.ts'

const RPC = process.env.SOL_RPC ?? ''
if (!RPC) {
  console.error('SOL_RPC is not set')
  process.exit(2)
}
const conn = new Connection(RPC, 'confirmed')
const STATE = process.env.STATE_DIR ?? '/var/lib/stonkcharity'
const files = {
  state: join(STATE, 'index-state.json'),
  donations: process.env.DONATIONS_INDEX ?? join(STATE, 'donations.json'),
  burns: process.env.BURNS_INDEX ?? join(STATE, 'burns.json'),
  main: process.env.MAIN_TOKEN_FILE ?? join(STATE, 'main-token.json'),
  watch: join(STATE, 'watch-state.json'),
  lastPass: join(STATE, 'last-pass.json'),
  waiting: join(STATE, 'donate-waiting.json'),
  status: process.env.STATUS ?? join(STATE, 'status.json'),
  kick: process.env.KICK_FILE ?? join(STATE, 'kick'),
}
const stamp = () => new Date().toISOString()
const writeJson = (f: string, d: unknown) => {
  writeFileSync(`${f}.tmp`, JSON.stringify(d, null, 2))
  renameSync(`${f}.tmp`, f)
}
/** The key from KEEPER_KEY (a JSON byte array, injected by systemd from a root-only file) or a key file. */
const loadKey = (envJson: string | undefined, file: string | undefined) => {
  const raw = envJson && envJson.trim().startsWith('[') ? envJson : file ? readFileSync(file, 'utf8') : ''
  if (!raw) throw new Error('no keeper key (KEEPER_KEY or KEEPER_KEY_FILE)')
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)))
}

const mode = process.argv[2]

if (mode === 'pass') {
  const keeper = loadKey(process.env.KEEPER_KEY, process.env.KEEPER_KEY_FILE)
  const send = process.env.SEND === '1'
  const cfg = decodeConfig((await conn.getAccountInfo(configPda(), 'confirmed'))!.data as Buffer)
  if (!cfg.keeper.equals(keeper.publicKey)) console.log(`${stamp()} ⚠ this key is not the program's keeper (${cfg.keeper.toBase58()}): burns will be refused`)
  const t0 = Date.now()
  console.log(`${stamp()} pass start ${send ? 'ARMED' : 'DRY'} keeper ${keeper.publicKey.toBase58()} balance ${(await conn.getBalance(keeper.publicKey)) / 1e9} SOL`)
  const solUsd = await fetchPricing().then((p) => p.prices.solUsd).catch(() => null)
  const waiting: Record<string, number> = (() => { try { return JSON.parse(readFileSync(files.waiting, 'utf8')) } catch { return {} } })()
  console.log(`${stamp()} SOL $${solUsd ?? 'unread'}; charity shares go out at $10 (or after 24 h from $1)`)
  const quoteUsdCache = new Map<string, Promise<number | null>>()
  const quoteUsd = (mint: string) => {
    if (!quoteUsdCache.has(mint)) quoteUsdCache.set(mint, fetchPricing(mint).then((p) => p.prices.quoteUsd ?? null).catch(() => null))
    return quoteUsdCache.get(mint)!
  }
  const actions = await runPass(conn, keeper, { send, only: process.env.ONLY, solUsd, quoteUsd, waiting, log: (a) => console.log(`${stamp()} ${a.mint.slice(0, 8)} ${a.what}: ${a.status}${a.lamports ? ` ${Number(a.lamports) / 1e9} SOL` : ''}${a.sig ? ` ${a.sig}` : ''}${a.detail ? ` (${a.detail})` : ''}`) })
  if (send) writeJson(files.waiting, waiting)
  const errors = actions.filter((a) => /error|failed|unknown|refused/.test(a.status)).length
  writeJson(files.lastPass, { at: stamp(), armed: send, ms: Date.now() - t0, actions: actions.length, errors })
  console.log(`${stamp()} pass done in ${Date.now() - t0} ms, ${actions.length} actions, ${errors} not clean`)
} else if (mode === 'index') {
  const r = await indexOnce(conn, files)
  console.log(`${stamp()} index: ${r.fetched} new signatures, ${r.donations} donations, ${r.burns} burns, complete=${r.complete}`)
} else if (mode === 'watch') {
  const wallet = new PublicKey(process.env.MAIN_WALLET ?? '')
  const symbol = process.env.MAIN_SYMBOL ?? ''
  if (!symbol) throw new Error('MAIN_SYMBOL is not set')
  if (existsSync(files.main)) {
    console.log(`${stamp()} main token already recorded; launching is open. Nothing to watch.`)
    process.exit(0)
  }
  // ⛔ launches before arming are ignored: start from the wallet's newest signature now
  let cursor: string | null = (() => {
    try {
      return JSON.parse(readFileSync(files.watch, 'utf8')).cursor ?? null
    } catch {
      return null
    }
  })()
  if (cursor === null) {
    cursor = (await conn.getSignaturesForAddress(wallet, { limit: 1 }, 'confirmed'))[0]?.signature ?? null
    writeJson(files.watch, { cursor, armedAt: stamp(), wallet: wallet.toBase58(), symbol })
  }
  console.log(`${stamp()} watching ${wallet.toBase58()} for $${symbol} after ${cursor ?? '(no history)'}`)
  const POLL = Number(process.env.WATCH_POLL_MS ?? 1200)
  const LOGO_DIR = process.env.LOGO_DIR ?? join(STATE, 'logos')
  const LOGO_BASE = process.env.LOGO_PUBLIC_BASE ?? 'https://stonkcharity.xyz/logos'
  for (;;) {
    try {
      const r = await findMainLaunch(conn, wallet, symbol, cursor)
      if (r.found) {
        // 1. the gate, at once
        writeMainToken(files.main, r.found)
        writeFileSync(files.kick, stamp())
        const lag = Date.now() - Date.parse(r.found.at)
        console.log(`${stamp()} ✅ main token ${r.found.mint} ($${r.found.symbol}, pool ${r.found.pool}, quote ${r.found.quoteMint}) tx ${r.found.tx}: LAUNCHING IS OPEN (${Math.round(lag / 1000)} s after the block)`)
        // 2. the image, into our own store (the site shows the bundled logo until then)
        for (let attempt = 1; attempt <= 6; attempt++) {
          const img = await copyTokenImage(r.found.uri, { dir: LOGO_DIR, publicBase: LOGO_BASE }).catch(() => null)
          if (img) {
            setMainImage(files.main, r.found.mint, img.url)
            console.log(`${stamp()} image copied from ${img.source} → ${img.url}`)
            break
          }
          console.log(`${stamp()} image not readable yet (attempt ${attempt}/6); the site shows the bundled logo`)
          await new Promise((res) => setTimeout(res, 5000 * attempt))
        }
        process.exit(0)
      }
      if (r.newest && r.newest !== cursor) {
        cursor = r.newest
        writeJson(files.watch, { cursor, wallet: wallet.toBase58(), symbol, at: stamp() })
      }
    } catch (e) {
      console.log(`${stamp()} watch read failed (retrying): ${String((e as Error)?.message ?? e).slice(0, 200)}`)
    }
    await new Promise((r) => setTimeout(r, POLL))
  }
} else if (mode === 'trigger') {
  /*
   * ⭐ The donation trigger: the keeper timer runs every 5 min, and this kicks a pass AT ONCE when any
   * charity share is ready to go out by the $10 rule (decide.ts). Cheap: the launch list (one
   * getProgramAccounts) every 10 min, all vault balances in one batched read every 30 s.
   * Never signs; it only touches the kick file the keeper's path unit watches.
   */
  const POLL = Number(process.env.TRIGGER_POLL_MS ?? 30_000)
  let terms: Awaited<ReturnType<typeof readAllTerms>> = []
  let termsAt = 0
  let solUsd: number | null = null
  let priceAt = 0
  let lastKick = 0
  console.log(`${stamp()} donation trigger: vaults every ${POLL / 1000} s, kick at $10 (or 24 h from $1)`)
  for (;;) {
    try {
      if (Date.now() - termsAt > 10 * 60_000) { terms = await readAllTerms(conn); termsAt = Date.now() }
      if (Date.now() - priceAt > 5 * 60_000) { solUsd = await fetchPricing().then((p) => p.prices.solUsd).catch(() => solUsd); priceAt = Date.now() }
      const waiting: Record<string, number> = (() => { try { return JSON.parse(readFileSync(files.waiting, 'utf8')) } catch { return {} } })()
      const ready: string[] = []
      const prices = new Map<string, number | null>()
      for (const t of terms) {
        const k = t.quote.mint.toBase58()
        if (!prices.has(k)) prices.set(k, isNative(t.quote) ? solUsd : await fetchPricing(k).then((p) => p.prices.quoteUsd ?? null).catch(() => null))
      }
      for (let i = 0; i < terms.length; i += 100) {
        const chunk = terms.slice(i, i + 100)
        // SOL pairs: the vault's lamports; token pairs: the vault's quote account
        const keys = chunk.map((t) => (isNative(t.quote) ? vaultPda(t.mint) : vaultQuote(vaultPda(t.mint), t.quote)))
        const infos = await conn.getMultipleAccountsInfo(keys, 'confirmed')
        for (let k = 0; k < chunk.length; k++) {
          const t = chunk[k]
          const native = isNative(t.quote)
          const info = infos[k]
          const held = t.legs.reduce((s, l) => s + l.owed, 0n) + t.charityOwed
          const bal = native ? BigInt(info?.lamports ?? 0) : info && info.data.length >= 72 ? (info.data as Buffer).readBigUInt64LE(64) : 0n
          const floor = native ? t.floor : 0n
          const fresh = bal > floor + held ? bal - floor - held : 0n
          const pending = charityPending(t.charityOwed, fresh, t.charityBps)
          const decimals = native ? 9 : (await conn.getAccountInfo(t.quote.mint, 'confirmed'))?.data.readUInt8(44) ?? 9
          if (t.charitySolOwed > 0n || donationDecision(pending, prices.get(t.quote.mint.toBase58()) ?? null, waiting[t.mint.toBase58()] ?? null, Date.now(), decimals, native).send) ready.push(t.mint.toBase58())
        }
      }
      // ⚠ terms (owed / charity_owed) are re-read on the next 10-min refresh; right after a pass the
      // balances already reflect it, so a stale `held` can only UNDER-count fresh money, never invent it.
      if (ready.length && Date.now() - lastKick > 60_000) {
        writeFileSync(files.kick, stamp())
        lastKick = Date.now()
        termsAt = 0 // re-read terms after the pass books it
        console.log(`${stamp()} kick: ${ready.length} charity share(s) ready (${ready.map((m) => m.slice(0, 6)).join(', ')})`)
      }
    } catch (e) {
      console.log(`${stamp()} trigger read failed (retrying): ${String((e as Error)?.message ?? e).slice(0, 160)}`)
    }
    await new Promise((r) => setTimeout(r, POLL))
  }
} else if (mode === 'health') {
  const checks: { name: string; ok: boolean; detail: string }[] = []
  try {
    const slot = await conn.getSlot('confirmed')
    checks.push({ name: 'rpc', ok: true, detail: `slot ${slot}` })
  } catch (e) {
    checks.push({ name: 'rpc', ok: false, detail: 'the RPC did not answer' })
  }
  try {
    const kp = process.env.KEEPER_PUBKEY ? new PublicKey(process.env.KEEPER_PUBKEY) : null
    if (kp) {
      const bal = await conn.getBalance(kp)
      checks.push({ name: 'keeper balance', ok: bal >= 20_000_000, detail: `${bal / 1e9} SOL` })
    }
  } catch {
    checks.push({ name: 'keeper balance', ok: false, detail: 'unread' })
  }
  try {
    const lp = JSON.parse(readFileSync(files.lastPass, 'utf8'))
    const age = Date.now() - Date.parse(lp.at)
    checks.push({ name: 'last pass', ok: age < 40 * 60_000 && lp.armed === true, detail: `${Math.round(age / 60_000)} min ago, ${lp.armed ? 'armed' : 'DRY'}, ${lp.errors} not clean` })
  } catch {
    checks.push({ name: 'last pass', ok: false, detail: 'no pass recorded' })
  }
  const bad = checks.filter((c) => !c.ok)
  writeJson(files.status, { at: stamp(), level: bad.length ? 'warn' : 'ok', code: bad.length ? 503 : 200, checks })
  console.log(`${stamp()} health ${bad.length ? 'WARN' : 'ok'}: ${checks.map((c) => `${c.name}=${c.ok ? 'ok' : 'BAD'} (${c.detail})`).join(', ')}`)
} else {
  console.error('usage: run.ts pass|index|watch|trigger|health')
  process.exit(2)
}
