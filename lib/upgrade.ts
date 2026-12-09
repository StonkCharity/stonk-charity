/**
 * The program upgrade, signed by the operator's wallet (the upgrade authority) on the admin page.
 *
 * ⛔ The page re-reads the BUFFER from the chain and refuses to build the transaction unless its
 * bytes hash to the build that was reviewed and fork-tested (EXPECTED_SHA256, set at release), the
 * buffer's authority is the program's upgrade authority, and the signer is that authority. So the
 * operator can only ever sign exactly what was tested.
 */
import { PublicKey, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, TransactionInstruction, type Connection } from '@solana/web3.js'
import { PROGRAM_ID } from './charity.ts'

export const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
export const programDataAddress = PublicKey.findProgramAddressSync([PROGRAM_ID.toBuffer()], LOADER)[0]

/** UpgradeableLoaderState::Buffer = [u32 1][Option<Pubkey> authority][elf…] (37-byte header). */
export function parseBuffer(data: Uint8Array): { authority: PublicKey | null; elf: Uint8Array } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (data.length < 37 || view.getUint32(0, true) !== 1) throw new Error('not an upgradeable-loader buffer')
  return { authority: data[4] === 1 ? new PublicKey(data.subarray(5, 37)) : null, elf: data.subarray(37) }
}
/** ProgramData = [u32 3][u64 slot][Option<Pubkey> authority][elf…] (45-byte header). */
export function parseProgramData(data: Uint8Array): { authority: PublicKey | null } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (data.length < 45 || view.getUint32(0, true) !== 3) throw new Error('not a programdata account')
  return { authority: data[12] === 1 ? new PublicKey(data.subarray(13, 45)) : null }
}

/** SHA-256 hex (WebCrypto: node and the browser). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes.slice())
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export type UpgradeCheck = { ok: boolean; problems: string[]; bufferSha: string | null; authority: string | null; bufferAuthority: string | null }

/**
 * ⚠ Hashes EXACTLY the reviewed build's length (an ELF may legitimately end in zero bytes, so
 * trimming would be wrong) and requires any space beyond it to be zero.
 */
export async function checkUpgrade(conn: Connection, o: { buffer: PublicKey; expectedSha256: string; expectedLength: number; signer: PublicKey | null }): Promise<UpgradeCheck> {
  const problems: string[] = []
  const [b, pd] = await conn.getMultipleAccountsInfo([o.buffer, programDataAddress], 'confirmed')
  if (!b) return { ok: false, problems: ['The buffer does not exist.'], bufferSha: null, authority: null, bufferAuthority: null }
  if (!pd) return { ok: false, problems: ['The program data account is unreadable.'], bufferSha: null, authority: null, bufferAuthority: null }
  if (!b.owner.equals(LOADER)) problems.push('The buffer is not owned by the upgradeable loader.')
  const buf = parseBuffer(b.data)
  const prog = parseProgramData(pd.data)
  if (buf.elf.length < o.expectedLength) problems.push(`The buffer holds ${buf.elf.length} bytes, the build has ${o.expectedLength}.`)
  if (buf.elf.subarray(o.expectedLength).some((x) => x !== 0)) problems.push('The buffer holds extra bytes beyond the build.')
  const sha = await sha256Hex(buf.elf.subarray(0, o.expectedLength))
  if (sha !== o.expectedSha256) problems.push(`The buffer's bytes are not the reviewed build (sha256 ${sha.slice(0, 12)}…, expected ${o.expectedSha256.slice(0, 12)}…).`)
  if (!prog.authority) problems.push('The program is frozen: it has no upgrade authority.')
  if (!buf.authority || !prog.authority || !buf.authority.equals(prog.authority)) problems.push("The buffer's authority is not the program's upgrade authority.")
  if (o.signer && prog.authority && !o.signer.equals(prog.authority)) problems.push(`Connect the upgrade authority (${prog.authority.toBase58()}).`)
  return { ok: problems.length === 0, problems, bufferSha: sha, authority: prog.authority?.toBase58() ?? null, bufferAuthority: buf.authority?.toBase58() ?? null }
}

/** BPF upgradeable loader `Upgrade`: the buffer's lamports go to `spill` (the signer, by default). */
export function upgradeIx(o: { buffer: PublicKey; authority: PublicKey; spill?: PublicKey }): TransactionInstruction {
  const data = new Uint8Array(4)
  new DataView(data.buffer).setUint32(0, 3, true)
  return new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: programDataAddress, isSigner: false, isWritable: true },
      { pubkey: PROGRAM_ID, isSigner: false, isWritable: true },
      { pubkey: o.buffer, isSigner: false, isWritable: true },
      { pubkey: o.spill ?? o.authority, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: o.authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from(data),
  })
}

/**
 * Close the program for good (loader instruction 5, Close): the program-data account's rent goes to
 * `recipient`, and the program can never run or be redeployed at this address again.
 */
export function closeProgramIx(o: { authority: PublicKey; recipient: PublicKey }): TransactionInstruction {
  const data = new Uint8Array(4)
  new DataView(data.buffer).setUint32(0, 5, true)
  return new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: programDataAddress, isSigner: false, isWritable: true },
      { pubkey: o.recipient, isSigner: false, isWritable: true },
      { pubkey: o.authority, isSigner: true, isWritable: false },
      { pubkey: PROGRAM_ID, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(data),
  })
}
