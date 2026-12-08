/**
 * The Stonk Charity program (v2: any quote token), client side: addresses, instruction encoders,
 * account decoders. Hand-written from the IDL (discriminators and account lists asserted in
 * test/charity.test.mjs against program/target/idl/stonk_charity.json).
 *
 * Amounts in Terms are in the launch's QUOTE units (lamports on a SOL pair). A SOL pair is quote
 * mint = WSOL and is paid in NATIVE SOL; any other pair is paid in the quote token into the vault's ATA.
 */
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'
import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { Buffer } from 'buffer'

export const PROGRAM_ID = new PublicKey('3zqVpo17RKhMYV5y1g5TncTKxoQHJBApNrjMa5ofB2qh')
export const RELAY_PROGRAM = new PublicKey('RLAYHr9TRFcKB2ubYQhspcnXiaGpaVzNQvHytt47RZu')
export const CPMM_PROGRAM = new PublicKey('CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C')
export const JUPITER_PROGRAM = new PublicKey('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
export const WSOL = NATIVE_MINT
export const BPS = 10_000

export const LEG = { wallet: 1, x: 2, github: 3, burn: 4 } as const
export type LegKind = keyof typeof LEG
export const LEG_NAME: Record<number, LegKind> = { 1: 'wallet', 2: 'x', 3: 'github', 4: 'burn' }
export const MAX_LEGS = 5
export const MIN_CHARITY_BPS = 5000
/** donate sources */
export const SRC = { native: 0, quote: 1, converted: 2 } as const

export type Leg = { kind: LegKind; bps: number; wallet?: PublicKey; id?: bigint }
export type Quote = { mint: PublicKey; program: PublicKey }
export const SOL_QUOTE: Quote = { mint: NATIVE_MINT, program: TOKEN_PROGRAM_ID }
export const isNative = (q: Quote | PublicKey) => ('mint' in q ? q.mint : q).equals(NATIVE_MINT)

const DISC = {
  initialize: [175, 175, 109, 31, 13, 152, 155, 237],
  set_roles: [119, 86, 129, 161, 55, 23, 250, 12],
  set_admin: [251, 163, 0, 52, 91, 194, 187, 92],
  register: [211, 124, 67, 15, 211, 194, 178, 240],
  split: [124, 189, 27, 43, 216, 40, 147, 66],
  donate: [121, 186, 218, 211, 73, 70, 196, 180],
  convert: [122, 80, 212, 208, 92, 200, 34, 161],
  pay_wallet: [224, 149, 34, 114, 207, 176, 192, 159],
  pay_wallet_token: [79, 132, 219, 181, 189, 142, 106, 228],
  claim_account: [239, 241, 170, 110, 54, 209, 54, 93],
  claim_account_token: [23, 12, 118, 221, 202, 255, 56, 88],
  burn: [116, 110, 29, 56, 107, 219, 42, 93],
} as const
export const ACCOUNT_DISC = { Config: [155, 12, 170, 224, 30, 250, 204, 130], Terms: [223, 24, 40, 223, 249, 219, 14, 97] } as const
export const EVENT_DISC = {
  Registered: [11, 222, 10, 72, 160, 110, 165, 227],
  Booked: [203, 145, 71, 218, 227, 124, 149, 158],
  Donated: [12, 83, 251, 183, 39, 211, 125, 44],
  Converted: [48, 254, 146, 135, 50, 134, 136, 167],
  LegPaid: [73, 113, 23, 50, 248, 174, 152, 222],
  Burned: [207, 37, 251, 154, 239, 229, 14, 67],
} as const
export const INSTRUCTION_DISC = DISC

// ------------------------------------------------------------------ addresses

const enc = (s: string) => Buffer.from(s)
export const configPda = (program = PROGRAM_ID) => PublicKey.findProgramAddressSync([enc('config')], program)[0]
export const termsPda = (mint: PublicKey, program = PROGRAM_ID) => PublicKey.findProgramAddressSync([enc('terms'), mint.toBuffer()], program)[0]
/** ⭐ The launch's pool `creator`. StonkFun forwards the creator's share here (SOL natively; tokens to its ATA). */
export const vaultPda = (mint: PublicKey, program = PROGRAM_ID) => PublicKey.findProgramAddressSync([enc('vault'), mint.toBuffer()], program)[0]
export const vaultAta = (vault: PublicKey, mint: PublicKey, program: PublicKey) => getAssociatedTokenAddressSync(mint, vault, true, program)
export const vaultWsol = (vault: PublicKey) => vaultAta(vault, NATIVE_MINT, TOKEN_PROGRAM_ID)
/** The vault's account in quote units: its WSOL ATA on a SOL pair (used only when wrapping), else its quote ATA. */
export const vaultQuote = (vault: PublicKey, q: Quote) => vaultAta(vault, q.mint, isNative(q) ? TOKEN_PROGRAM_ID : q.program)

/** donate.gg relay accounts for a (config id, mint) donation. Seeds from the relay's on-chain IDL. */
export function relayAccounts(configId: PublicKey, mint: PublicKey = NATIVE_MINT, tokenProgram: PublicKey = TOKEN_PROGRAM_ID) {
  const p = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, RELAY_PROGRAM)[0]
  const epochTracker = p([enc('epoch_tracker_v1'), configId.toBuffer(), mint.toBuffer()])
  const debouncer = p([enc('debouncer_v1'), configId.toBuffer(), mint.toBuffer()])
  return {
    epochTracker,
    debouncer,
    debouncerTokenAccount: getAssociatedTokenAddressSync(mint, debouncer, true, tokenProgram),
    mintWhitelist: p([enc('mint_whitelist_v1')]),
    eventAuthority: p([enc('__event_authority')]),
  }
}

/** A donate.gg config id is 32 bytes: the EVM `0x…` bytes32 and the Solana base58 are the same bytes. */
export function configIdKey(id: string): PublicKey {
  if (/^0x[0-9a-fA-F]{64}$/.test(id)) return new PublicKey(Buffer.from(id.slice(2), 'hex'))
  return new PublicKey(id)
}
export const configIdHex = (k: PublicKey) => '0x' + Buffer.from(k.toBytes()).toString('hex')

// ------------------------------------------------------------------ encoding

const u8 = (n: number) => Buffer.from([n])
const u16 = (n: number) => {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(n)
  return b
}
const u64 = (n: bigint) => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(n)
  return b
}
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
const ix = (name: keyof typeof DISC, keys: TransactionInstruction['keys'], ...data: Buffer[]) =>
  new TransactionInstruction({ programId: PROGRAM_ID, keys, data: Buffer.concat([Buffer.from(DISC[name]), ...data]) })
const w = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true })
const r = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: false })

/** Problems with a split, in words. Empty = the program will accept it. Mirrors `register`'s checks. */
export function splitProblems(charityBps: number, legs: Leg[], minCharityBps = MIN_CHARITY_BPS): string[] {
  const out: string[] = []
  if (!Number.isInteger(charityBps) || charityBps < minCharityBps || charityBps > BPS) out.push(`The charity share must be ${minCharityBps / 100}% to 100%.`)
  if (legs.length > MAX_LEGS) out.push(`At most ${MAX_LEGS} other recipients.`)
  let sum = 0
  legs.forEach((l, i) => {
    if (!Number.isInteger(l.bps) || l.bps <= 0) out.push(`Recipient ${i + 1} needs a share above 0%.`)
    sum += l.bps
    if (l.kind === 'wallet' && !l.wallet) out.push(`Recipient ${i + 1} needs a wallet.`)
    if ((l.kind === 'x' || l.kind === 'github') && !(l.id && l.id > 0n)) out.push(`Recipient ${i + 1} needs an account.`)
    for (const p of legs.slice(0, i)) {
      if (p.kind === l.kind && (l.kind === 'burn' || (p.wallet && l.wallet && p.wallet.equals(l.wallet)) || (p.id !== undefined && p.id === l.id))) out.push(`Recipient ${i + 1} repeats an earlier one.`)
    }
  })
  if (charityBps + sum !== BPS) out.push('The shares must add up to 100%.')
  return [...new Set(out)]
}

export function registerIx(o: { payer: PublicKey; mint: PublicKey; configId: PublicKey; charityBps: number; legs: Leg[]; quoteMint?: PublicKey }): TransactionInstruction {
  const legs = Buffer.concat(
    o.legs.map((l) => Buffer.concat([u8(LEG[l.kind]), u16(l.bps), (l.kind === 'wallet' ? l.wallet! : PublicKey.default).toBuffer(), u64(l.kind === 'x' || l.kind === 'github' ? l.id! : 0n)])),
  )
  return ix(
    'register',
    [w(o.payer, true), r(o.mint, true), r(configPda()), w(termsPda(o.mint)), w(vaultPda(o.mint)), r(o.quoteMint ?? NATIVE_MINT), r(SystemProgram.programId)],
    o.configId.toBuffer(),
    u16(o.charityBps),
    u32(o.legs.length),
    legs,
  )
}

/** Books new vault money (quote units) to the charity and the legs. Moves nothing. Permissionless. */
export const splitIx = (o: { mint: PublicKey; quote?: Quote }) => {
  const vault = vaultPda(o.mint)
  return ix('split', [w(termsPda(o.mint)), r(vault), r(vaultQuote(vault, o.quote ?? SOL_QUOTE))])
}

/**
 * Donates the charity's booked share through donate.gg. Permissionless; the payer pays fees/rent.
 * source: 'native' (SOL pair), 'quote' (the quote token as is), 'converted' (SOL from `convert`).
 */
export function donateIx(o: { payer: PublicKey; mint: PublicKey; configId: PublicKey; source?: keyof typeof SRC; quote?: Quote }): TransactionInstruction {
  const vault = vaultPda(o.mint)
  const source = o.source ?? 'native'
  const asset = source === 'quote' ? o.quote! : SOL_QUOTE
  const ra = relayAccounts(o.configId, asset.mint, asset.program)
  return ix(
    'donate',
    [
      w(o.payer, true),
      w(termsPda(o.mint)),
      w(vault),
      w(vaultAta(vault, asset.mint, asset.program)),
      w(asset.mint),
      w(ra.epochTracker),
      w(ra.debouncer),
      w(ra.debouncerTokenAccount),
      r(ra.mintWhitelist),
      r(ra.eventAuthority),
      r(RELAY_PROGRAM),
      r(asset.program),
      r(ASSOCIATED_TOKEN_PROGRAM_ID),
      r(SystemProgram.programId),
    ],
    u8(SRC[source]),
  )
}

/** split + donate, the usual SOL-pair pair (one transaction). */
export const distributeIxs = (o: { payer: PublicKey; mint: PublicKey; configId: PublicKey }) => [splitIx(o), donateIx(o)]

export const payWalletIx = (o: { mint: PublicKey; leg: number; recipient: PublicKey }) =>
  ix('pay_wallet', [w(termsPda(o.mint)), w(vaultPda(o.mint)), w(o.recipient), r(SystemProgram.programId)], u8(o.leg))

/** Token pairs: pays into the recipient's ATA of the quote (create it first, idempotent). */
export const payWalletTokenIx = (o: { mint: PublicKey; leg: number; recipient: PublicKey; quote: Quote }) => {
  const vault = vaultPda(o.mint)
  return ix('pay_wallet_token', [w(termsPda(o.mint)), r(vault), w(vaultQuote(vault, o.quote)), r(o.quote.mint), w(getAssociatedTokenAddressSync(o.quote.mint, o.recipient, true, o.quote.program)), r(o.quote.program)], u8(o.leg))
}

export const claimAccountIx = (o: { claimsSigner: PublicKey; mint: PublicKey; leg: number; recipient: PublicKey }) =>
  ix('claim_account', [r(o.claimsSigner, true), r(configPda()), w(termsPda(o.mint)), w(vaultPda(o.mint)), w(o.recipient), r(SystemProgram.programId)], u8(o.leg))

export const claimAccountTokenIx = (o: { claimsSigner: PublicKey; mint: PublicKey; leg: number; recipient: PublicKey; quote: Quote }) => {
  const vault = vaultPda(o.mint)
  return ix(
    'claim_account_token',
    [r(o.claimsSigner, true), r(configPda()), w(termsPda(o.mint)), r(vault), w(vaultQuote(vault, o.quote)), r(o.quote.mint), w(getAssociatedTokenAddressSync(o.quote.mint, o.recipient, true, o.quote.program)), r(o.quote.program)],
    u8(o.leg),
  )
}

/**
 * Keeper only. `swap` is the LaunchLab `buy_exact_in` / CPMM `swap_base_input` the vault signs; its
 * accounts ride as remaining accounts. The program pins the pool and computes the floor itself.
 * ⛔ amountIn may be at most 1% of the pool's quote side.
 */
export function burnIx(o: { keeper: PublicKey; mint: PublicKey; leg: number; amountIn: bigint; swap: TransactionInstruction; quote?: Quote }): TransactionInstruction {
  const q = o.quote ?? SOL_QUOTE
  const vault = vaultPda(o.mint)
  const qprog = isNative(q) ? TOKEN_PROGRAM_ID : q.program
  const keys = [
    w(o.keeper, true),
    r(configPda()),
    w(termsPda(o.mint)),
    w(vault),
    w(o.mint),
    w(getAssociatedTokenAddressSync(o.mint, vault, true, TOKEN_2022_PROGRAM_ID)),
    w(vaultQuote(vault, q)),
    r(q.mint),
    r(o.swap.programId),
    r(qprog),
    r(TOKEN_2022_PROGRAM_ID),
    r(SystemProgram.programId),
    ...o.swap.keys.map((k) => ({ pubkey: k.pubkey, isWritable: k.isWritable, isSigner: k.pubkey.equals(vault) ? false : k.isSigner })),
  ]
  return ix('burn', keys, u8(o.leg), u64(o.amountIn), u32(o.swap.data.length), Buffer.from(o.swap.data))
}

/** Keeper only, token pairs: sell the charity's booked quote for SOL via Jupiter into the vault's WSOL ATA. */
export function convertIx(o: { keeper: PublicKey; mint: PublicKey; quote: Quote; amountIn: bigint; minOut: bigint; swap: TransactionInstruction }): TransactionInstruction {
  const vault = vaultPda(o.mint)
  const keys = [
    w(o.keeper, true),
    r(configPda()),
    w(termsPda(o.mint)),
    w(vault),
    r(o.quote.mint),
    w(vaultQuote(vault, o.quote)),
    w(vaultWsol(vault)),
    r(NATIVE_MINT),
    r(JUPITER_PROGRAM),
    r(TOKEN_PROGRAM_ID),
    r(SystemProgram.programId),
    ...o.swap.keys.map((k) => ({ pubkey: k.pubkey, isWritable: k.isWritable, isSigner: k.pubkey.equals(vault) ? false : k.isSigner })),
  ]
  return ix('convert', keys, u64(o.amountIn), u64(o.minOut), u32(o.swap.data.length), Buffer.from(o.swap.data))
}

export const initializeIx = (o: { payer: PublicKey; admin: PublicKey; keeper: PublicKey; claimsSigner: PublicKey; minCharityBps: number; programData: PublicKey }) =>
  ix('initialize', [w(o.payer, true), w(configPda()), r(PROGRAM_ID), r(o.programData), r(SystemProgram.programId)], o.admin.toBuffer(), o.keeper.toBuffer(), o.claimsSigner.toBuffer(), u16(o.minCharityBps))

export const setRolesIx = (o: { admin: PublicKey; keeper: PublicKey; claimsSigner: PublicKey }) =>
  ix('set_roles', [r(o.admin, true), w(configPda())], o.keeper.toBuffer(), o.claimsSigner.toBuffer())

// ------------------------------------------------------------------ decoding

export type Terms = {
  address: PublicKey
  mint: PublicKey
  creator: PublicKey
  configId: PublicKey
  quote: Quote
  charityBps: number
  legs: (Leg & { owed: bigint; paid: bigint })[]
  /** Lifetime donated in quote units. */
  donated: bigint
  /** Booked to the charity in quote units, not yet donated or converted. */
  charityOwed: bigint
  /** SOL (lamports) converted for the charity, not yet donated. */
  charitySolOwed: bigint
  /** Lifetime donated as converted SOL (lamports). */
  donatedSol: bigint
  floor: bigint
  registeredAt: number
}

const LEG_SIZE = 1 + 2 + 32 + 8
/** 8 + 32×5 + 2 + 1 + 5×43 + 5×8 + 5×8 + donated, charity_owed, charity_sol_owed, donated_sol, floor, registered_at (6×8) + 2 */
export const TERMS_SIZE = 8 + 160 + 3 + MAX_LEGS * LEG_SIZE + MAX_LEGS * 16 + 48 + 2

const same = (a: Uint8Array, b: readonly number[]) => a.length >= b.length && b.every((x, i) => a[i] === x)

export function decodeTerms(address: PublicKey, data: Buffer): Terms {
  if (!same(data, ACCOUNT_DISC.Terms)) throw new Error('not a Terms account')
  let o = 8
  const pk = () => {
    const k = new PublicKey(data.subarray(o, o + 32))
    o += 32
    return k
  }
  const mint = pk()
  const creator = pk()
  const configId = pk()
  const quote = { mint: pk(), program: pk() }
  const charityBps = data.readUInt16LE(o)
  o += 2
  const n = data[o]
  o += 1
  const raw: { kind: number; bps: number; wallet: PublicKey; id: bigint }[] = []
  for (let i = 0; i < MAX_LEGS; i++) {
    raw.push({ kind: data[o], bps: data.readUInt16LE(o + 1), wallet: new PublicKey(data.subarray(o + 3, o + 35)), id: data.readBigUInt64LE(o + 35) })
    o += LEG_SIZE
  }
  const owed: bigint[] = []
  for (let i = 0; i < MAX_LEGS; i++, o += 8) owed.push(data.readBigUInt64LE(o))
  const paid: bigint[] = []
  for (let i = 0; i < MAX_LEGS; i++, o += 8) paid.push(data.readBigUInt64LE(o))
  const donated = data.readBigUInt64LE(o)
  const charityOwed = data.readBigUInt64LE(o + 8)
  const charitySolOwed = data.readBigUInt64LE(o + 16)
  const donatedSol = data.readBigUInt64LE(o + 24)
  const floor = data.readBigUInt64LE(o + 32)
  const registeredAt = Number(data.readBigInt64LE(o + 40))
  const legs = raw.slice(0, n).map((l, i) => {
    const kind = LEG_NAME[l.kind]
    return { kind, bps: l.bps, ...(kind === 'wallet' ? { wallet: l.wallet } : {}), ...(kind === 'x' || kind === 'github' ? { id: l.id } : {}), owed: owed[i], paid: paid[i] }
  })
  return { address, mint, creator, configId, quote, charityBps, legs, donated, charityOwed, charitySolOwed, donatedSol, floor, registeredAt }
}

export type Config = { admin: PublicKey; keeper: PublicKey; claimsSigner: PublicKey; minCharityBps: number }
export function decodeConfig(data: Buffer): Config {
  if (!same(data, ACCOUNT_DISC.Config)) throw new Error('not the Config account')
  return { admin: new PublicKey(data.subarray(8, 40)), keeper: new PublicKey(data.subarray(40, 72)), claimsSigner: new PublicKey(data.subarray(72, 104)), minCharityBps: data.readUInt16LE(104) }
}

export type CharityEvent =
  | { name: 'Registered'; mint: PublicKey; creator: PublicKey; configId: PublicKey; charityBps: number; vault: PublicKey; quoteMint: PublicKey }
  | { name: 'Booked'; mint: PublicKey; toCharity: bigint; toLegs: bigint }
  | { name: 'Donated'; mint: PublicKey; configId: PublicKey; asset: PublicKey; amount: bigint; totalDonated: bigint }
  | { name: 'Converted'; mint: PublicKey; spent: bigint; got: bigint }
  | { name: 'LegPaid'; mint: PublicKey; leg: number; kind: number; to: PublicKey; amount: bigint }
  | { name: 'Burned'; mint: PublicKey; spent: bigint; burned: bigint }

/** Events from a transaction's log lines, emitted while OUR program is the innermost running program. */
export function parseEvents(logs: readonly string[]): CharityEvent[] {
  const out: CharityEvent[] = []
  const stack: string[] = []
  for (const line of logs) {
    const inv = /^Program (\w+) invoke \[\d+\]$/.exec(line)
    if (inv) {
      stack.push(inv[1])
      continue
    }
    if (/^Program (\w+) (success|failed)/.test(line)) {
      stack.pop()
      continue
    }
    if (stack.at(-1) !== PROGRAM_ID.toBase58() || !line.startsWith('Program data: ')) continue
    const d = Buffer.from(line.slice(14), 'base64')
    const pk = (o: number) => new PublicKey(d.subarray(o, o + 32))
    if (same(d, EVENT_DISC.Registered)) out.push({ name: 'Registered', mint: pk(8), creator: pk(40), configId: pk(72), charityBps: d.readUInt16LE(104), vault: pk(106), quoteMint: pk(138) })
    else if (same(d, EVENT_DISC.Booked)) out.push({ name: 'Booked', mint: pk(8), toCharity: d.readBigUInt64LE(40), toLegs: d.readBigUInt64LE(48) })
    else if (same(d, EVENT_DISC.Donated)) out.push({ name: 'Donated', mint: pk(8), configId: pk(40), asset: pk(72), amount: d.readBigUInt64LE(104), totalDonated: d.readBigUInt64LE(112) })
    else if (same(d, EVENT_DISC.Converted)) out.push({ name: 'Converted', mint: pk(8), spent: d.readBigUInt64LE(40), got: d.readBigUInt64LE(48) })
    else if (same(d, EVENT_DISC.LegPaid)) out.push({ name: 'LegPaid', mint: pk(8), leg: d[40], kind: d[41], to: pk(42), amount: d.readBigUInt64LE(74) })
    else if (same(d, EVENT_DISC.Burned)) out.push({ name: 'Burned', mint: pk(8), spent: d.readBigUInt64LE(40), burned: d.readBigUInt64LE(48) })
  }
  return out
}
