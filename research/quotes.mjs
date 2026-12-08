import { Connection, PublicKey } from '@solana/web3.js'
import { unpackMint, getExtensionTypes, ExtensionType, TOKEN_2022_PROGRAM_ID, getTransferFeeConfig } from '@solana/spl-token'
const c = new Connection(process.env.SOL_RPC, 'confirmed')
const WL = new Set(['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', 'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'])
const BAD = [ExtensionType.TransferHook, ExtensionType.PermanentDelegate, ExtensionType.MintCloseAuthority, ExtensionType.DefaultAccountState, ExtensionType.NonTransferable]
const pairs = (await (await fetch('https://stonkfun.xyz/api/public/v1/pairs?launchLabReady=true&launchable=true')).json()).data.pairs
const out = { direct: [], whitelisted: [], refused: [] }, why = {}
for (let i = 0; i < pairs.length; i += 100) {
  const chunk = pairs.slice(i, i + 100)
  const infos = await c.getMultipleAccountsInfo(chunk.map((p) => new PublicKey(p.mint)))
  chunk.forEach((p, k) => {
    const a = infos[k]; if (!a) return
    const m = unpackMint(new PublicKey(p.mint), a, a.owner)
    const label = `${p.symbol}(${p.category})`
    if (WL.has(p.mint)) return out.whitelisted.push(label)
    const reasons = []
    if (m.mintAuthority) reasons.push('mint authority')
    if (m.freezeAuthority) reasons.push('freeze authority')
    if (a.owner.equals(TOKEN_2022_PROGRAM_ID)) {
      const ext = getExtensionTypes(m.tlvData)
      for (const e of BAD) if (ext.includes(e)) reasons.push(ExtensionType[e])
      const tf = getTransferFeeConfig(m); if (tf && tf.newerTransferFee.transferFeeBasisPoints > 0) reasons.push('transfer fee')
    }
    if (reasons.length) { out.refused.push(label); for (const r of reasons) why[r] = (why[r] || 0) + 1 } else out.direct.push(label)
  })
}
console.log('launchable LaunchLab-ready quotes:', pairs.length)
console.log('relay takes directly (no authorities):', out.direct.length, out.direct.slice(0, 25).join(' '))
console.log('relay whitelist:', out.whitelisted.join(' '))
console.log('relay REFUSES:', out.refused.length, 'reasons', JSON.stringify(why))
const byCat = {}; for (const l of out.refused) { const cat = l.match(/\((.*)\)/)[1]; byCat[cat] = (byCat[cat] || 0) + 1 }
console.log('refused by category', JSON.stringify(byCat))
const okCat = {}; for (const l of out.direct) { const cat = l.match(/\((.*)\)/)[1]; okCat[cat] = (okCat[cat] || 0) + 1 }
console.log('direct by category', JSON.stringify(okCat))
