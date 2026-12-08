/**
 * THE LAUNCH GATE. Launching from the site stays closed until Stonk Charity's own token exists.
 * This watcher recognises that launch and writes MAIN_TOKEN_FILE; the API reads it on every request
 * and the site polls it every 3 s, so the CA, the token's card and open launching all appear within
 * seconds, no restart, no deploy, nobody has to say anything.
 *
 * ⛔⛔ Recognised by its SIGNER, never by its ticker alone (a copycat CHARITY launched 3 s before
 * Montra Charity's own, 8 Dec 2026). The launch must be a LaunchLab create whose transaction the
 * operator's wallet SIGNED (any signer slot: in 4 of 12 real StonkFun launches the creator was not the
 * fee payer), and whose on-chain symbol is MAIN_SYMBOL. Any pair (most StonkFun launches are not SOL
 * paired): the pool is read from the create itself. Launches before the watcher was armed are ignored.
 *
 * ⭐ FAST: the gate is written the moment the create is recognised; the image is copied into our
 * own store AFTER that and the record updated, so a slow image host can never hold the gate shut.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { PublicKey, type Connection } from '@solana/web3.js'
import { unpackMint } from '@solana/spl-token'
import { LAUNCHLAB_PROGRAM, decodePool } from '../../lib/launchlab.ts'
import { metadataFromMint } from '../../lib/read.ts'

/** LaunchLab create instructions (SDK anchorDataBuf): InitializeWithToken2022 is what StonkFun uses (12/12, 8 Dec). */
const CREATE_DISCS = new Set(['25be7ede2c9aab11', 'afaf6d1f0d989bed', '4399af27da102620'])

export type MainToken = {
  mint: string
  creator: string
  name: string
  symbol: string
  uri: string
  image: string
  pool: string
  quoteMint: string
  tx: string
  slot: number
  at: string
  seenAt: string
}

export async function findMainLaunch(conn: Connection, wallet: PublicKey, symbol: string, since: string | null): Promise<{ found: MainToken | null; newest: string | null }> {
  const sigs = await conn.getSignaturesForAddress(wallet, { until: since ?? undefined, limit: 100 }, 'confirmed')
  const newest = sigs[0]?.signature ?? since
  for (const s of [...sigs].reverse()) {
    if (s.err) continue
    const t = await conn.getTransaction(s.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 1 })
    if (!t) continue
    const keys = t.transaction.message.getAccountKeys({ accountKeysFromLookups: t.meta?.loadedAddresses })
    // ⛔ the wallet must SIGN, not merely be mentioned
    const nSigners = t.transaction.message.header.numRequiredSignatures
    let signed = false
    for (let k = 0; k < nSigners; k++) if (keys.get(k)?.equals(wallet)) signed = true
    if (!signed) continue
    for (const ix of t.transaction.message.compiledInstructions) {
      if (!keys.get(ix.programIdIndex)?.equals(LAUNCHLAB_PROGRAM)) continue
      if (!CREATE_DISCS.has(Buffer.from(ix.data.subarray(0, 8)).toString('hex'))) continue
      const poolKey = keys.get(ix.accountKeyIndexes[5])
      const mint = keys.get(ix.accountKeyIndexes[6])
      if (!poolKey || !mint) continue
      const [pi, mi] = await conn.getMultipleAccountsInfo([poolKey, mint], 'confirmed')
      if (!pi || !mi || !pi.owner.equals(LAUNCHLAB_PROGRAM)) continue
      const view = decodePool(poolKey, pi.data as Buffer)
      if (!view.mintA.equals(mint)) continue
      const md = metadataFromMint(unpackMint(mint, mi, mi.owner).tlvData)
      if (!md || md.symbol.trim().toUpperCase() !== symbol.trim().toUpperCase()) continue
      return {
        found: {
          mint: mint.toBase58(),
          creator: view.creator.toBase58(),
          name: md.name,
          symbol: md.symbol,
          uri: md.uri,
          image: '',
          pool: poolKey.toBase58(),
          quoteMint: view.mintB.toBase58(),
          tx: s.signature,
          slot: s.slot,
          at: new Date((s.blockTime ?? Date.now() / 1000) * 1000).toISOString(),
          seenAt: new Date().toISOString(),
        },
        newest,
      }
    }
  }
  return { found: null, newest }
}

const atomic = (file: string, doc: unknown) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(doc, null, 2))
  renameSync(`${file}.tmp`, file)
}

/** Written ONCE: a second launch can never replace our token. */
export function writeMainToken(file: string, t: MainToken) {
  if (existsSync(file)) return false
  atomic(file, t)
  return true
}

/** The only later change allowed: the image field of the SAME mint. */
export function setMainImage(file: string, mint: string, image: string) {
  const cur = JSON.parse(readFileSync(file, 'utf8')) as MainToken
  if (cur.mint !== mint) return false
  atomic(file, { ...cur, image })
  return true
}
