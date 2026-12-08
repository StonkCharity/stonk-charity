import { Connection, PublicKey } from '@solana/web3.js'
import { unpackMint, getExtensionTypes, ExtensionType, getDefaultAccountState, getTransferHook, getPermanentDelegate, getTransferFeeConfig } from '@solana/spl-token'
const c = new Connection(process.env.SOL_RPC, 'confirmed')
const pairs = (await (await fetch('https://stonkfun.xyz/api/public/v1/pairs?launchLabReady=true&launchable=true')).json()).data.pairs
const pick = {}
for (const p of pairs) if (['xstock', 'prestock', 'backpack', 'tessera', 'basket', 'leverage', 'currency'].includes(p.category) && !pick[p.category]) pick[p.category] = p
for (const p of Object.values(pick)) {
  const a = await c.getAccountInfo(new PublicKey(p.mint))
  const m = unpackMint(new PublicKey(p.mint), a, a.owner)
  const ext = getExtensionTypes(m.tlvData).map((e) => ExtensionType[e])
  const das = getDefaultAccountState(m)
  const hook = getTransferHook(m)
  const pd = getPermanentDelegate(m)
  const tf = getTransferFeeConfig(m)
  console.log(`${p.category.padEnd(9)} ${p.symbol.padEnd(8)} prog=${a.owner.toBase58().slice(0, 6)} mintAuth=${!!m.mintAuthority} freeze=${!!m.freezeAuthority} defaultState=${das ? ['Uninit', 'Initialized', 'Frozen'][das.state] : '-'} hook=${hook?.programId && !hook.programId.equals(PublicKey.default) ? hook.programId.toBase58().slice(0, 8) : '-'} permDelegate=${pd ? 'yes' : '-'} fee=${tf ? tf.newerTransferFee.transferFeeBasisPoints : '-'} ext=[${ext.join(',')}]`)
}
