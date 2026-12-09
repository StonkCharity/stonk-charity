/**
 * Stonk Charity's only server. Ported from Montra Charity's (same rules, same comments where the
 * rule is the same), with the chain layer swapped for Solana:
 *
 *  - logos + token metadata JSON, content addressed, fetched back BYTE FOR BYTE before saying yes;
 *  - the launch list, read off the chain (Terms + pools) and cached here so one RPC quota serves
 *    every visitor (`/api/launches`, in-flight reads shared, stale-on-error);
 *  - the launch gate (`/api/site`), opened by the keeper's watcher when our own token launches;
 *  - donations / burns indexes and health, written by the keeper's timers, only READ here;
 *  - sign in with X / GitHub, and the one thing a session can do: have an X/GitHub leg's owed SOL
 *    paid to a wallet. The claims signer co-signs `claim_account` ONLY for a leg whose on-chain id
 *    is the signed-in account's id, and sends it itself (it pays the fee).
 *
 * ⛔ SVG is refused (script on the wallet origin). ⛔ The logo store is outside the deploy root.
 * ⛔ Loopback only; Caddy is the only way in.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'

import { isProvider } from './identity.mjs'
import { xProvider } from './providers/x.mjs'
import { githubProvider, handleForGithubId } from './providers/github.mjs'
import { handleForXId } from './providers/twitterapiio.mjs'
import { stubProvider } from './providers/stub.mjs'
import { claimAccountIx, claimAccountTokenIx, decodeTerms, termsPda, isNative, LEG } from '../lib/charity.ts'
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { quoteRoute } from '../lib/quotes.ts'
import { readLaunches } from '../lib/read.ts'
import { fetchPairs, fetchPricing, fetchThickraise, fetchToken } from '../lib/stonkfun.ts'

const PORT = Number(process.env.PORT || 8830)
const DIR = process.env.LOGO_DIR || '/var/lib/stonkcharity/logos'
const PUBLIC_BASE = process.env.LOGO_PUBLIC_BASE || 'https://stonkcharity.xyz/logos'
const STATUS = process.env.STATUS ?? '/var/lib/stonkcharity/status.json'
const BURNS = process.env.BURNS_INDEX ?? '/var/lib/stonkcharity/burns.json'
const DONATIONS = process.env.DONATIONS_INDEX ?? '/var/lib/stonkcharity/donations.json'
const MAIN_TOKEN_FILE = process.env.MAIN_TOKEN_FILE ?? '/var/lib/stonkcharity/main-token.json'
const GATE_OFF = process.env.LAUNCH_GATE === 'off'
/* ⛔ Wound down for good (operator, 9 Dec 2026): launching closed whatever the gate says; our own token stays shown. */
const LAUNCH_CLOSED = process.env.LAUNCH_CLOSED === '1'
const PUBLIC_URL = process.env.PUBLIC_URL ?? 'https://stonkcharity.xyz'
const MAX_BYTES = 4 * 1024 * 1024
const SOL_RPC = process.env.SOL_RPC ?? ''
const conn = SOL_RPC ? new Connection(SOL_RPC, 'confirmed') : null

/* ── the launch gate ────────────────────────────────────────────────────────────────────────────
   ⛔ Closed is the default. A missing or unreadable file never reads as "open". */
const isMint = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)
export function siteState(file = MAIN_TOKEN_FILE, gateOff = GATE_OFF, closed = LAUNCH_CLOSED) {
  let token = null
  try {
    const t = JSON.parse(readFileSync(file, 'utf8'))
    if (isMint(t.mint)) {
      token = {
        mint: t.mint, creator: String(t.creator ?? ''), name: String(t.name ?? ''), symbol: String(t.symbol ?? ''),
        image: String(t.image ?? ''), pool: isMint(t.pool) ? t.pool : '', quoteMint: isMint(t.quoteMint) ? t.quoteMint : '',
        tx: String(t.tx ?? ''), slot: t.slot ?? null, at: t.at ?? null,
      }
    }
  } catch { /* no record: closed */ }
  if (closed) return { launchOpen: false, closed: true, token }
  return { launchOpen: gateOff || token !== null, token }
}
const CLOSED = { error: 'launching is closed' }
/* Public config the site needs, from the environment so a redeploy never bakes in a wrong address. */
const PUBLIC_CONFIG = {
  lut: process.env.LUT_ADDRESS ?? '',
  mainSymbol: process.env.MAIN_SYMBOL ?? 'CHARITY',
  /* A staged program upgrade for /admin/upgrade (buffer, reviewed build's sha256 and length). */
  upgrade: process.env.UPGRADE_BUFFER ? { buffer: process.env.UPGRADE_BUFFER, sha256: process.env.UPGRADE_SHA256 ?? '', length: Number(process.env.UPGRADE_LENGTH ?? 0) } : null,
}

/* ── identity ─────────────────────────────────────────────────────────────────────────────────── */
const providers = new Map()
if (process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET) {
  providers.set('x', xProvider(process.env.X_CLIENT_ID, process.env.X_CLIENT_SECRET, process.env.X_BEARER_TOKEN, process.env.TWITTERAPI_IO_KEY))
}
if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
  providers.set('github', githubProvider(process.env.GITHUB_CLIENT_ID, process.env.GITHUB_CLIENT_SECRET))
}
/* 🔴🔴 Stub sign-in authenticates anybody as anybody: refused on a public origin, decided by the origin. */
if (process.env.STUB_AUTH === '1') {
  if (PUBLIC_URL.startsWith('https://')) throw new Error('STUB_AUTH is set on an https origin. That would sign anybody in as anybody.')
  providers.set('x', stubProvider('x', 'X'))
  providers.set('github', stubProvider('github', 'GitHub'))
}

/* The claims signer: a key FILE (solana-keygen JSON), readable only by this service's user. */
/* The claims signer: CLAIMS_SIGNER_KEY (a JSON byte array, injected by systemd from a root-only
   env file) or CLAIMS_SIGNER_KEY_FILE. */
let claimsSigner = null
{
  const raw = process.env.CLAIMS_SIGNER_KEY?.trim().startsWith('[') ? process.env.CLAIMS_SIGNER_KEY : process.env.CLAIMS_SIGNER_KEY_FILE ? readFileSync(process.env.CLAIMS_SIGNER_KEY_FILE, 'utf8') : ''
  if (raw) claimsSigner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)))
}
const claimingOn = Boolean(claimsSigner && conn)

const redirectFor = (name) => `${PUBLIC_URL}/api/auth/callback/${name}`
const pending = new Map()
const sessions = new Map()
const MAX_PENDING = 5_000
const MAX_SESSIONS = 20_000
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000
const sweepOld = (map, ttl) => {
  const cutoff = Date.now() - ttl
  for (const [k, v] of map) if (v.createdAt < cutoff) map.delete(k)
}
const readCookie = (req, name) => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === name) return decodeURIComponent(rest.join('='))
  }
  return null
}
/* SameSite=Lax so the cookie survives the OAuth redirect back. */
const setCookie = (res, name, value, maxAgeSeconds) => {
  const bits = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`]
  if (PUBLIC_URL.startsWith('https://')) bits.push('Secure')
  const existing = res.getHeader('set-cookie')
  res.setHeader('set-cookie', existing ? [].concat(existing, bits.join('; ')) : bits.join('; '))
}
const sameState = (a, b) => {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}
const sessionOf = (req) => {
  const token = readCookie(req, 'charity_session')
  if (!token) return null
  const found = sessions.get(token)
  if (!found) return null
  if (Date.now() - found.createdAt > SESSION_TTL_MS) { sessions.delete(token); return null }
  return found
}

/* ── uploads ──────────────────────────────────────────────────────────────────────────────────── */
const SIGNATURES = [
  { ext: 'png', type: 'image/png', match: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'jpg', type: 'image/jpeg', match: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', type: 'image/gif', match: (b) => b.subarray(0, 6).toString('ascii').startsWith('GIF8') },
  { ext: 'webp', type: 'image/webp', match: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
  { ext: 'avif', type: 'image/avif', match: (b) => b.subarray(4, 8).toString('ascii') === 'ftyp' && b.subarray(8, 12).toString('ascii').startsWith('avif') },
]
const RATE_WINDOW_MS = 60 * 60 * 1000
const seen = new Map()
export function rateLimited(who, now = Date.now(), limit = 40) {
  const hits = (seen.get(who) ?? []).filter((t) => t > now - RATE_WINDOW_MS)
  if (hits.length >= limit) { seen.set(who, hits); return true }
  hits.push(now)
  seen.set(who, hits)
  if (seen.size > 5000) for (const [other, times] of seen) if (other !== who && !times.some((t) => t > now - RATE_WINDOW_MS)) seen.delete(other)
  return false
}
/** ⛔⛔ The bytes, not the status: an SPA answers every path with index.html and a 200. */
export async function servesExactly(url, body) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'cache-control': 'no-cache' } })
    if (!r.ok) return { ok: false, why: `HTTP ${r.status}` }
    const got = Buffer.from(await r.arrayBuffer())
    if (!got.equals(Buffer.from(body))) return { ok: false, why: `it answers with ${got.length} other bytes` }
    return { ok: true }
  } catch (e) {
    return { ok: false, why: e?.name === 'TimeoutError' ? 'no answer in 15 s' : 'unreachable' }
  }
}
function storeFile(name, body, config) {
  mkdirSync(config.dir, { recursive: true })
  const path = join(config.dir, name)
  let exists = false
  try { exists = statSync(path).size === body.length } catch { exists = false }
  if (!exists) writeFileSync(path, body, { mode: 0o644 })
}
export async function storeLogo(body, config = { dir: DIR, publicBase: PUBLIC_BASE }) {
  if (body.length === 0) return { ok: false, status: 400, error: 'the upload was empty' }
  if (body.length > MAX_BYTES) return { ok: false, status: 413, error: `that is larger than the ${MAX_BYTES / 1024 / 1024} MB limit` }
  const kind = SIGNATURES.find((s) => s.match(body))
  if (!kind) {
    const head = body.subarray(0, 512).toString('utf8').toLowerCase()
    return {
      ok: false,
      status: 415,
      error: head.includes('<svg')
        ? 'An SVG can contain scripts and these are served from the same site you connect a wallet on, so it cannot be accepted. Use PNG, JPEG, GIF, WebP or AVIF.'
        : 'That does not look like a PNG, JPEG, GIF, WebP or AVIF.',
    }
  }
  const name = `${createHash('sha256').update(body).digest('hex').slice(0, 32)}.${kind.ext}`
  const url = `${config.publicBase}/${name}`
  try { storeFile(name, body, config) } catch (err) { return { ok: false, status: 500, error: `could not store the image: ${err?.message ?? err}` } }
  const check = await servesExactly(url, body)
  if (!check.ok) return { ok: false, status: 502, error: `Stored, but ${url} does not serve it (${check.why}). Not using that address.` }
  return { ok: true, url, bytes: body.length, type: kind.type }
}

/**
 * The metadata JSON a Solana wallet/indexer reads from the mint's `uri`, in the shape StonkFun's own
 * launches publish (read off a real launch). Only these fields are written; the image must be one
 * of OUR logo URLs, so a token can never point at a picture that later changes.
 */
export function metadataDoc(meta, publicBase = PUBLIC_BASE) {
  const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '')
  const name = str(meta?.name, 32)
  const symbol = str(meta?.symbol, 10)
  const image = str(meta?.image, 300)
  if (!name || !symbol) return { error: 'name and symbol are required.' }
  if (!image.startsWith(`${publicBase}/`) || !/^[0-9a-f]{32}\.(png|jpg|gif|webp|avif)$/.test(image.slice(publicBase.length + 1))) return { error: 'image must be a logo uploaded here.' }
  const ext = image.split('.').pop()
  const type = SIGNATURES.find((s) => s.ext === ext)?.type ?? 'image/png'
  const links = {}
  for (const k of ['website', 'twitter', 'telegram']) {
    const v = str(meta?.[k], 200)
    if (v) {
      if (!/^https:\/\/[^\s"<>]+$/.test(v)) return { error: `${k} must be an https link.` }
      links[k] = v
    }
  }
  const description = str(meta?.description, 500) || `${name} was launched on Stonk Charity. Its trading fees go to a charity, for good.`
  return {
    doc: {
      name, symbol, description, image,
      ...(links.website ? { external_url: links.website } : {}),
      ...(Object.keys(links).length ? { extensions: links } : {}),
      ...links,
      properties: { category: 'image', files: [{ uri: image, type }], ...(Object.keys(links).length ? { links } : {}) },
    },
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('too large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}
/* no-store is the DEFAULT; a handler that set its own policy keeps it (writeHead replaces, it does not merge). */
const json = (res, status, body) => {
  const headers = { 'content-type': 'application/json' }
  if (!res.hasHeader('Cache-Control')) headers['cache-control'] = 'no-store'
  res.writeHead(status, headers)
  res.end(JSON.stringify(body))
}
const callerOf = (req) => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? 'unknown').split(',')[0].trim()

/* ── the launch list, cached ──────────────────────────────────────────────────────────────────────
   ⭐ One read serves every visitor: a 15 s cache, the in-flight read SHARED (a cold cache under
   launch traffic must not fan out into N identical RPC calls), and the last good answer served
   (marked stale) when a read fails. A failed read with nothing cached is an error, never []. */
const LAUNCH_TTL = 15_000
let launchCache = null
let pricingCache = null
const quotePriceCache = new Map()
const pricingByKey = new Map()
let pairsCache = null
let pairsInflight = null
let mainMarket = null
const RPC_METHODS = new Set([
  'getLatestBlockhash', 'sendTransaction', 'simulateTransaction', 'getSignatureStatuses', 'getAccountInfo',
  'getMultipleAccounts', 'getBalance', 'getBlockHeight', 'getSlot', 'getMinimumBalanceForRentExemption',
  'getTokenAccountBalance', 'getFeeForMessage', 'getRecentPrioritizationFees', 'getTransaction', 'isBlockhashValid', 'getEpochInfo',
])
let launchInflight = null
let platformStd = null
let solUsd = null
async function refreshLaunches() {
  if (!conn) throw new Error('no RPC configured')
  if (!platformStd || !solUsd || Date.now() - solUsd.at > 60_000) {
    try {
      const p = await fetchPricing()
      platformStd = p.platform.standard
      solUsd = { usd: p.prices.solUsd, at: Date.now() }
    } catch { /* keep the last */ }
  }
  const rows = await readLaunches(conn, platformStd ? { platform: platformStd } : {})
  // USD per whole quote unit, for every quote a launch uses (StonkFun's own price, cached 5 min)
  const quoteUsd = {}
  for (const m of [...new Set(rows.map((r) => r.quote.mint))]) {
    const hit = quotePriceCache.get(m)
    if (hit && Date.now() - hit.at < 300_000) { quoteUsd[m] = hit.usd; continue }
    const usd = await fetchPricing(m).then((p) => p.prices.quoteUsd ?? null).catch(() => hit?.usd ?? null)
    quotePriceCache.set(m, { usd, at: Date.now() })
    quoteUsd[m] = usd
  }
  launchCache = { rows, at: Date.now(), solUsd: solUsd?.usd ?? null, quoteUsd }
  return launchCache
}
export async function launches() {
  if (launchCache && Date.now() - launchCache.at < LAUNCH_TTL) return { ...launchCache, stale: false }
  if (!launchInflight) launchInflight = refreshLaunches().finally(() => { launchInflight = null })
  try {
    return { ...(await launchInflight), stale: false }
  } catch (e) {
    if (launchCache) return { ...launchCache, stale: true }
    throw e
  }
}

/* ── claiming ─────────────────────────────────────────────────────────────────────────────────── */
async function readTerms(mint) {
  const info = await conn.getAccountInfo(termsPda(mint), 'confirmed')
  return info ? decodeTerms(termsPda(mint), info.data) : null
}
/** The legs of `terms` that pay one of the session's accounts. ⛔ Provider AND id must match. */
function legsFor(session, terms) {
  const out = []
  terms.legs.forEach((l, i) => {
    if (l.kind !== 'x' && l.kind !== 'github') return
    const user = session?.users?.[l.kind]
    if (user && String(user.id) === l.id.toString()) out.push({ leg: i, kind: l.kind, owed: l.owed, paid: l.paid, user })
  })
  return out
}
const claimLocks = new Set()

/** Sends and waits for a POSITIVE answer. An RPC error is not "it failed". */
async function sendAndConfirm(tx) {
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 })
  const t0 = Date.now()
  while (Date.now() - t0 < 60_000) {
    const st = (await conn.getSignatureStatuses([sig]).catch(() => null))?.value?.[0]
    if (st?.err) return { sig, ok: false, err: st.err }
    if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') return { sig, ok: true }
    await new Promise((r) => setTimeout(r, 800))
  }
  return { sig, ok: null }
}

const server = createServer((req, res) => {
  void (async () => {
    const path = (req.url ?? '').split('?')[0]
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (path === '/api/site' && req.method === 'GET') return json(res, 200, { ...siteState(), config: PUBLIC_CONFIG })

    /* ⭐ The browser's RPC. The paid key never ships in the page: wallets send through here, and only
       the methods a visitor's own flow needs are forwarded (no getProgramAccounts, no history walks).
       ⚠ Rate limited per caller; sendTransaction more tightly than reads. */
    if (path === '/api/rpc' && req.method === 'POST') {
      if (!conn) return json(res, 503, { error: 'no RPC configured' })
      let raw
      try { raw = await readBody(req, 64 * 1024) } catch { return json(res, 413, { error: 'too large' }) }
      let call
      try { call = JSON.parse(raw.toString('utf8')) } catch { return json(res, 400, { error: 'Not JSON.' }) }
      if (Array.isArray(call)) return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'batches are not forwarded' } })
      if (!RPC_METHODS.has(call?.method)) return json(res, 403, { jsonrpc: '2.0', id: call?.id ?? null, error: { code: -32601, message: `${call?.method} is not forwarded` } })
      const who = callerOf(req)
      const heavy = call.method === 'sendTransaction' || call.method === 'simulateTransaction'
      if (rateLimited(`rpc${heavy ? 'tx' : ''}:${who}`, Date.now(), heavy ? 300 : 3000)) return json(res, 429, { jsonrpc: '2.0', id: call.id ?? null, error: { code: 429, message: 'too many requests' } })
      try {
        const up = await fetch(SOL_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: call.id ?? 1, method: call.method, params: call.params ?? [] }), signal: AbortSignal.timeout(20_000) })
        const text = await up.text()
        res.writeHead(up.status === 429 ? 429 : 200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        return res.end(text)
      } catch {
        return json(res, 502, { jsonrpc: '2.0', id: call.id ?? null, error: { code: -32000, message: 'the RPC did not answer' } })
      }
    }

    /* Our own token's USD market cap from StonkFun (used when it is not SOL paired), cached 30 s.
       404 until StonkFun adopts the pool (~2 min after launch): answered as null, never 0. */
    if (path === '/api/main-market' && req.method === 'GET') {
      const t = siteState().token
      if (!t) return json(res, 200, { marketCapUsd: null })
      try {
        if (!mainMarket || mainMarket.mint !== t.mint || Date.now() - mainMarket.at > 30_000) {
          const r = await fetchToken(t.mint)
          mainMarket = { mint: t.mint, at: Date.now(), cap: r?.token?.market?.marketCapUsd ?? null }
        }
      } catch { /* keep the last */ }
      res.setHeader('Cache-Control', 'public, max-age=15')
      return json(res, 200, { marketCapUsd: mainMarket?.mint === t.mint ? mainMarket.cap : null })
    }

    /* StonkFun's pricing for any quote and curve ('standard' or 'thick' = the $20K start), cached 30 s. */
    if (path === '/api/pricing' && req.method === 'GET') {
      const quote = url.searchParams.get('quote') || 'So11111111111111111111111111111111111111112'
      const curve = url.searchParams.get('curve') === 'thick' ? 'thick' : 'standard'
      if (!isMint(quote)) return json(res, 400, { error: 'bad quote' })
      const key = `${quote}:${curve}`
      const hit = pricingByKey.get(key)
      try {
        if (!hit || Date.now() - hit.at > 30_000) pricingByKey.set(key, { at: Date.now(), data: await (curve === 'thick' ? fetchThickraise(quote) : fetchPricing(quote)) })
        if (pricingByKey.size > 2000) pricingByKey.clear()
        res.setHeader('Cache-Control', 'public, max-age=15')
        return json(res, 200, { ok: true, curve, pricing: pricingByKey.get(key).data })
      } catch {
        if (hit) return json(res, 200, { ok: true, stale: true, curve, pricing: hit.data })
        return json(res, 503, { ok: false, error: 'StonkFun did not answer for that pair' })
      }
    }

    /* Every quote a launch can pair with, and how the charity's share of it reaches donate.gg
       ('native' SOL, 'direct' as the token itself, 'convert' to SOL first). Cached 10 min; the
       classification reads each mint off the chain (lib/quotes.ts). */
    if (path === '/api/pairs' && req.method === 'GET') {
      try {
        if (!pairsCache || Date.now() - pairsCache.at > 600_000) {
          if (!pairsInflight) pairsInflight = (async () => {
            const pairs = await fetchPairs()
            const keys = pairs.map((p) => new PublicKey(p.mint))
            const infos = []
            for (let i = 0; i < keys.length; i += 100) infos.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 100), 'confirmed')))
            const out = []
            pairs.forEach((p, i) => {
              const info = infos[i]
              if (!info) return
              out.push({ mint: p.mint, symbol: p.symbol, name: p.name ?? p.symbol, category: p.category, logo: p.logoUrl ? (/^https:\/\//.test(p.logoUrl) ? p.logoUrl : p.logoUrl.startsWith('/') ? `https://stonkfun.xyz${p.logoUrl}` : null) : null, decimals: info.data.readUInt8(44), program: info.owner.toBase58(), route: quoteRoute(keys[i], info) })
            })
            pairsCache = { at: Date.now(), pairs: out }
          })().finally(() => { pairsInflight = null })
          await pairsInflight
        }
        res.setHeader('Cache-Control', 'public, max-age=300')
        return json(res, 200, { ok: true, pairs: pairsCache.pairs })
      } catch {
        if (pairsCache) return json(res, 200, { ok: true, stale: true, pairs: pairsCache.pairs })
        return json(res, 503, { ok: false, error: 'the pair list could not be read' })
      }
    }

    /* Everything the signed-in accounts are owed, across every launch (from the cached list). */
    if (path === '/api/claimable' && req.method === 'GET') {
      const session = sessionOf(req)
      if (!session) return json(res, 401, { error: 'sign in first' })
      try {
        const l = await launches()
        const out = []
        for (const row of l.rows) {
          row.legs.forEach((leg, i) => {
            if (leg.kind !== 'x' && leg.kind !== 'github') return
            const user = session.users?.[leg.kind]
            if (user && String(user.id) === leg.id) out.push({ mint: row.mint, name: row.name, symbol: row.symbol, uri: row.uri, leg: i, kind: leg.kind, bps: leg.bps, handle: user.handle, owed: leg.owed, paid: leg.paid, quote: row.quote, quoteUsd: l.quoteUsd?.[row.quote.mint] ?? null })
          })
        }
        return json(res, 200, { ok: true, stale: l.stale, claimable: out, claiming: claimingOn })
      } catch {
        return json(res, 503, { ok: false, error: 'the chain did not answer' })
      }
    }

    if ((path === '/api/metadata' || path === '/api/logo') && req.method === 'POST' && !siteState().launchOpen) return json(res, 403, CLOSED)

    if (path === '/api/logo' && req.method === 'GET') return json(res, 200, { service: 'charity-logo', upload: true, maxBytes: MAX_BYTES })

    if (path === '/api/logo' && req.method === 'POST') {
      if (rateLimited(callerOf(req))) return json(res, 429, { error: 'Too many uploads from here in the last hour.' })
      let body
      try { body = await readBody(req, MAX_BYTES + 1024) } catch { return json(res, 413, { error: `That is larger than the ${MAX_BYTES / 1024 / 1024} MB limit.` }) }
      const out = await storeLogo(body)
      if (!out.ok) return json(res, out.status, { error: out.error })
      return json(res, 200, { url: out.url, bytes: out.bytes })
    }

    if (path === '/api/metadata' && req.method === 'POST') {
      if (rateLimited(callerOf(req))) return json(res, 429, { error: 'Too many uploads from here in the last hour.' })
      let raw
      try { raw = await readBody(req, 16 * 1024) } catch { return json(res, 413, { error: 'That is larger than the 16 KB limit.' }) }
      let meta
      try { meta = JSON.parse(raw.toString('utf8')) } catch { return json(res, 400, { error: 'Not JSON.' }) }
      const out = metadataDoc(meta)
      if (out.error) return json(res, 400, { error: out.error })
      const body = Buffer.from(JSON.stringify(out.doc))
      const name = `${createHash('sha256').update(body).digest('hex').slice(0, 32)}.json`
      const url2 = `${PUBLIC_BASE}/${name}`
      try { storeFile(name, body, { dir: DIR }) } catch (err) { return json(res, 500, { error: `could not store the metadata: ${err?.message ?? err}` }) }
      const check = await servesExactly(url2, body)
      if (!check.ok) return json(res, 502, { error: `Stored, but ${url2} does not serve it (${check.why}).` })
      return json(res, 200, { url: url2 })
    }

    if (path === '/api/launches' && req.method === 'GET') {
      try {
        const l = await launches()
        res.setHeader('Cache-Control', 'public, max-age=10')
        return json(res, 200, { ok: true, stale: l.stale, at: l.at, solUsd: l.solUsd, quoteUsd: l.quoteUsd ?? {}, launches: l.rows })
      } catch (e) {
        return json(res, 503, { ok: false, error: 'the chain did not answer', launches: [] })
      }
    }

    /* Donations and burns: written by the keeper's indexers from OUR program's events (chain
       sourced: amount, charity and launch all come from the Donated / Burned event). Unreadable
       is `ok: false`, never an empty register. */
    if (path === '/api/donations' || path === '/api/burns') {
      try {
        const doc = JSON.parse(await readFile(path === '/api/donations' ? DONATIONS : BURNS, 'utf8'))
        if (!Array.isArray(doc?.rows)) throw new Error('no rows')
        res.setHeader('Cache-Control', 'public, max-age=60')
        return json(res, 200, { ok: true, complete: doc.complete !== false, at: doc.at ?? null, rows: doc.rows })
      } catch {
        return json(res, 200, { ok: false, complete: false, at: null, rows: [] })
      }
    }

    /* 200 while money moves, 503 once something is stopping it; written by the health timer. */
    if (path === '/api/status') {
      try {
        const st = JSON.parse(await readFile(STATUS, 'utf8'))
        const age = Date.now() - Date.parse(st.at)
        if (!Number.isFinite(age) || age > 20 * 60 * 1000) return json(res, 200, { level: 'unknown', detail: 'the health check has not reported recently', at: st.at ?? null })
        return json(res, st.code ?? 200, st)
      } catch {
        return json(res, 200, { level: 'unknown', detail: 'no health report yet' })
      }
    }

    /* ══ identity ══ */
    if (path === '/api/me') {
      const session = sessionOf(req)
      return json(res, 200, {
        users: Object.values(session?.users ?? {}),
        providers: [...providers.values()].map((p) => ({ name: p.name, label: p.label })),
        claiming: claimingOn,
        stub: [...providers.values()].some((p) => p.isStub === true),
      })
    }

    if (path.startsWith('/api/auth/start/')) {
      const name = path.slice('/api/auth/start/'.length)
      if (!isProvider(name) || !providers.has(name)) return json(res, 404, { error: 'no such sign in method' })
      sweepOld(pending, 10 * 60 * 1000)
      if (pending.size > MAX_PENDING) return json(res, 503, { error: 'too many sign ins in flight' })
      const back = url.searchParams.get('back')
      const { url: to, state, verifier } = providers.get(name).begin(redirectFor(name))
      pending.set(state, { verifier, back: back && /^\/[a-zA-Z0-9/_-]{0,120}$/.test(back) ? back : '/claim', createdAt: Date.now() })
      setCookie(res, 'charity_state', state, 600)
      res.writeHead(302, { location: to })
      return res.end()
    }

    if (path.startsWith('/api/auth/callback/')) {
      const name = path.slice('/api/auth/callback/'.length)
      if (!isProvider(name) || !providers.has(name)) return json(res, 404, { error: 'no such sign in method' })
      const code = url.searchParams.get('code')
      const state = url.searchParams.get('state')
      const cookieState = readCookie(req, 'charity_state')
      /* ⚠⚠ The state must match BOTH what we issued and what this browser was given. */
      if (!code || !state || !cookieState || !sameState(state, cookieState) || !pending.has(state)) return json(res, 400, { error: 'that sign in did not come from here' })
      const { verifier, back } = pending.get(state)
      pending.delete(state)
      const user = await providers.get(name).complete(code, verifier, redirectFor(name))
      sweepOld(sessions, SESSION_TTL_MS)
      if (sessions.size > MAX_SESSIONS) return json(res, 503, { error: 'too many sessions' })
      /* ⛔⛔ Added to the existing session, never replacing it. */
      const existing = sessionOf(req)
      const token = readCookie(req, 'charity_session') && existing ? readCookie(req, 'charity_session') : randomBytes(32).toString('hex')
      sessions.set(token, { users: { ...(existing?.users ?? {}), [user.provider]: user }, createdAt: existing?.createdAt ?? Date.now() })
      setCookie(res, 'charity_session', token, 7 * 24 * 3600)
      setCookie(res, 'charity_state', '', 0)
      res.writeHead(302, { location: back })
      return res.end()
    }

    if (path === '/api/auth/signout' && req.method === 'POST') {
      const token = readCookie(req, 'charity_session')
      const which = url.searchParams.get('provider')
      const session = token ? sessions.get(token) : null
      if (session && isProvider(which) && session.users[which]) {
        delete session.users[which]
        if (Object.keys(session.users).length > 0) return json(res, 200, { ok: true })
      }
      if (token) sessions.delete(token)
      setCookie(res, 'charity_session', '', 0)
      return json(res, 200, { ok: true })
    }

    /* A typed handle → the numeric id the launch form writes on chain (a handle can be re-registered,
       an id cannot). 🔴 Rate limited: X lookups spend the operator's prepaid balance. */
    if (path === '/api/handle') {
      const handle = url.searchParams.get('handle')
      const name = url.searchParams.get('provider')
      if (!handle) return json(res, 400, { error: 'no handle' })
      if (!isProvider(name) || !providers.has(name)) return json(res, 400, { error: 'no such provider' })
      if (rateLimited(`handle:${callerOf(req)}`, Date.now(), 120)) return json(res, 429, { error: 'that is a lot of lookups. Try again in a little while.' })
      try {
        return json(res, 200, { user: await providers.get(name).lookup(handle) })
      } catch (err) {
        if (err instanceof Error && err.message === 'X_CREDITS_DEPLETED') return json(res, 503, { error: 'handle lookup is unavailable right now. Try GitHub, or try again later.' })
        throw err
      }
    }

    /* A numeric id → whoever holds it now, for display on a token page. */
    if (path === '/api/account') {
      const name = url.searchParams.get('provider')
      const id = String(url.searchParams.get('id') ?? '')
      if (!isProvider(name)) return json(res, 400, { error: 'no such provider' })
      if (!/^[0-9]{1,20}$/.test(id)) return json(res, 400, { error: 'not an account id' })
      if (rateLimited(`account:${callerOf(req)}`, Date.now(), 240)) return json(res, 429, { error: 'too many lookups' })
      try {
        const user = name === 'github' ? await handleForGithubId(id) : process.env.TWITTERAPI_IO_KEY ? await handleForXId(process.env.TWITTERAPI_IO_KEY, id) : null
        res.setHeader('Cache-Control', 'public, max-age=3600')
        return json(res, 200, { user })
      } catch (err) {
        if (err instanceof Error && err.message === 'X_CREDITS_DEPLETED') return json(res, 200, { user: null })
        throw err
      }
    }

    /* What the signed-in accounts are owed on one launch. Facts about public accounts. */
    if (path === '/api/claim' && req.method === 'GET') {
      if (!claimingOn) return json(res, 503, { error: 'claiming is not configured on this deployment' })
      const session = sessionOf(req)
      if (!session) return json(res, 401, { error: 'sign in first' })
      const mint = String(url.searchParams.get('mint') ?? '')
      if (!isMint(mint)) return json(res, 400, { error: 'mint is required' })
      const terms = await readTerms(new PublicKey(mint))
      if (!terms) return json(res, 404, { error: 'not a Stonk Charity launch' })
      const mine = legsFor(session, terms)
      return json(res, 200, { legs: mine.map((l) => ({ leg: l.leg, kind: l.kind, handle: l.user.handle, owed: l.owed.toString(), paid: l.paid.toString() })) })
    }

    /* ⛔⛔ The one write a session can cause. Ownership is decided HERE: the session's account id
       must equal the leg's id read from the chain this instant. The wallet is the visitor's choice;
       the amount is whatever the chain says is owed, all of it. */
    if (path === '/api/claim' && req.method === 'POST') {
      if (!claimingOn) return json(res, 503, { error: 'claiming is not configured on this deployment' })
      const session = sessionOf(req)
      if (!session) return json(res, 401, { error: 'sign in first' })
      let body
      try { body = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}') } catch { return json(res, 400, { error: 'Not JSON.' }) }
      const mint = String(body.mint ?? '')
      const leg = Number(body.leg)
      let wallet
      try { wallet = new PublicKey(String(body.wallet ?? '')) } catch { return json(res, 400, { error: 'That is not a Solana address.' }) }
      if (!isMint(mint) || !Number.isInteger(leg) || leg < 0 || leg > 4) return json(res, 400, { error: 'mint and leg are required' })
      /* A program address cannot sign to spend it again; a wallet is on the curve. */
      if (!PublicKey.isOnCurve(wallet.toBytes())) return json(res, 400, { error: 'Use an ordinary wallet address, not a program address.' })
      if (rateLimited(`claim:${callerOf(req)}`, Date.now(), 30)) return json(res, 429, { error: 'too many claims from here' })
      const lockKey = `${mint}:${leg}`
      if (claimLocks.has(lockKey)) return json(res, 409, { error: 'a claim for that share is already being sent' })
      claimLocks.add(lockKey)
      try {
        const terms = await readTerms(new PublicKey(mint))
        if (!terms) return json(res, 404, { error: 'not a Stonk Charity launch' })
        const mine = legsFor(session, terms).find((l) => l.leg === leg)
        if (!mine) return json(res, 403, { error: 'that share does not pay any of your accounts' })
        if (mine.owed === 0n) return json(res, 400, { error: 'there is nothing to claim right now' })
        const native = isNative(terms.quote)
        if (native) {
          const rentMin = BigInt(await conn.getMinimumBalanceForRentExemption(0))
          const have = BigInt(await conn.getBalance(wallet, 'confirmed'))
          if (have + mine.owed < rentMin) return json(res, 400, { error: `That wallet is empty and the amount is below Solana's minimum balance. Use a wallet that holds some SOL.` })
        }
        const mintKey = new PublicKey(mint)
        const claimIxs = native
          ? [claimAccountIx({ claimsSigner: claimsSigner.publicKey, mint: mintKey, leg, recipient: wallet })]
          : [
              // the recipient's token account for the pair's quote, created if missing (the claims signer pays its rent)
              createAssociatedTokenAccountIdempotentInstruction(claimsSigner.publicKey, getAssociatedTokenAddressSync(terms.quote.mint, wallet, false, terms.quote.program), wallet, terms.quote.mint, terms.quote.program),
              claimAccountTokenIx({ claimsSigner: claimsSigner.publicKey, mint: mintKey, leg, recipient: wallet, quote: terms.quote }),
            ]
        const { blockhash } = await conn.getLatestBlockhash('confirmed')
        const msg = new TransactionMessage({
          payerKey: claimsSigner.publicKey,
          recentBlockhash: blockhash,
          instructions: [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 80_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }),
            ...claimIxs,
          ],
        }).compileToV0Message()
        const tx = new VersionedTransaction(msg)
        tx.sign([claimsSigner])
        const out = await sendAndConfirm(tx)
        if (out.ok === false) return json(res, 502, { error: 'the claim was refused on chain', tx: out.sig })
        return json(res, 200, { tx: out.sig, confirmed: out.ok === true, amount: mine.owed.toString(), wallet: wallet.toBase58() })
      } finally {
        claimLocks.delete(lockKey)
      }
    }

    /* Local development only: Caddy serves /logos in production. Refused on an https origin. */
    if (path.startsWith('/logos/') && req.method === 'GET' && process.env.LOGO_SERVE_LOCAL === '1' && !PUBLIC_URL.startsWith('https://')) {
      const name = path.slice('/logos/'.length)
      if (!/^[0-9a-f]{32}\.(png|jpg|gif|webp|avif|json)$/.test(name)) return json(res, 404, { error: 'not found' })
      try {
        const body = await readFile(join(DIR, name))
        const ext = name.split('.').pop()
        res.writeHead(200, { 'content-type': ext === 'json' ? 'application/json' : SIGNATURES.find((x) => x.ext === ext)?.type ?? 'application/octet-stream' })
        return res.end(body)
      } catch { return json(res, 404, { error: 'not found' }) }
    }

    if (path === '/api/health') return json(res, 200, { ok: true })
    return json(res, 404, { error: 'not found' })
  })().catch((err) => json(res, 500, { error: String(err?.message ?? err) }))
})

if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, '127.0.0.1', () => console.log(`stonk charity api on 127.0.0.1:${PORT} -> ${DIR}`))
}
export { server, legsFor, LEG }
