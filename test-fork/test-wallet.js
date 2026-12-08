/**
 * A Wallet Standard test wallet for driving the REAL site against a LOCAL FORK in a real browser.
 * Paste/execute in the page. The key is generated in the page by WebCrypto (Ed25519, not
 * extractable) and never leaves it. ⛔ Fork use only: the site's RPC must be the local fork.
 * Exposes window.__forkWallet = { address, signed: [...] }.
 */
;(async () => {
  if (window.__forkWallet) return window.__forkWallet.address
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  const b58 = (bytes) => {
    let n = 0n
    for (const b of bytes) n = n * 256n + BigInt(b)
    let s = ''
    while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n }
    for (const b of bytes) { if (b === 0) s = '1' + s; else break }
    return s
  }
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))
  const address = b58(pub)
  const cu16 = (b, o) => { let v = 0, s = 0, i = 0; for (;;) { const x = b[o + i]; v |= (x & 0x7f) << s; i++; if (!(x & 0x80)) break; s += 7 } return [v, i] }
  const signed = []
  async function sign(tx) {
    const b = new Uint8Array(tx)
    const [nSig, l1] = cu16(b, 0)
    const msgStart = l1 + 64 * nSig
    let o = msgStart
    if (b[o] & 0x80) o += 1 // versioned message prefix
    const nReq = b[o]
    o += 3
    const [nKeys, l2] = cu16(b, o)
    o += l2
    let idx = -1
    for (let k = 0; k < Math.min(nKeys, nReq); k++) {
      if (b.subarray(o + 32 * k, o + 32 * k + 32).every((x, j) => x === pub[j])) idx = k
    }
    if (idx < 0) throw new Error('this transaction does not ask the test wallet to sign')
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, kp.privateKey, b.subarray(msgStart)))
    b.set(sig, l1 + 64 * idx)
    signed.push({ at: Date.now(), bytes: b.length })
    return b
  }
  const account = { address, publicKey: pub, chains: ['solana:mainnet'], features: ['solana:signTransaction'] }
  let accounts = []
  const listeners = []
  const icon = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="8" fill="#b8860b"/><text x="16" y="21" font-size="14" text-anchor="middle" fill="#fff">F</text></svg>')
  const wallet = {
    version: '1.0.0',
    name: 'Fork Test Wallet',
    icon,
    chains: ['solana:mainnet'],
    get accounts() { return accounts },
    features: {
      'standard:connect': { version: '1.0.0', connect: async () => { accounts = [account]; listeners.forEach((f) => f({ accounts })); return { accounts } } },
      'standard:disconnect': { version: '1.0.0', disconnect: async () => { accounts = []; listeners.forEach((f) => f({ accounts })) } },
      'standard:events': { version: '1.0.0', on: (ev, f) => { if (ev === 'change') listeners.push(f); return () => {} } },
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0],
        signTransaction: async (...inputs) => Promise.all(inputs.map(async (i) => ({ signedTransaction: await sign(i.transaction) }))),
      },
    },
  }
  window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: ({ register }) => register(wallet) }))
  window.__forkWallet = { address, signed }
  return address
})()
