/**
 * Paste into the browser console on any page of this site (ported from Montra Charity).
 *
 * ⚠⚠ MEASURES rather than screenshotting: a low-contrast label in a screenshot looks fine, which is
 * the whole problem. Walks every text node, resolves the first opaque background behind it, and
 * reports anything under WCAG AA (4.5:1, or 3:1 for large text). The fallback ground is the LIGHT
 * paper (#f5f8f8), not black.
 *
 * ⛔ It cannot see gradients or images behind text; none are used for text here.
 */
;(() => {
  const lum = (r, g, b) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
  }
  const parse = (s) => {
    const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/)
    return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null
  }
  const bgOf = (el) => {
    let n = el
    while (n && n !== document.documentElement) {
      const c = parse(getComputedStyle(n).backgroundColor)
      if (c && c.a > 0.5) return c
      n = n.parentElement
    }
    return { r: 245, g: 248, b: 248, a: 1 }
  }
  const out = []
  for (const el of document.querySelectorAll('body *')) {
    const txt = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('')
    if (txt.length < 2) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none') continue
    const fg = parse(cs.color)
    if (!fg) continue
    const bg = bgOf(el)
    const L1 = lum(fg.r, fg.g, fg.b), L2 = lum(bg.r, bg.g, bg.b)
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)
    const size = parseFloat(cs.fontSize)
    const large = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700)
    const need = large ? 3 : 4.5
    /* ⚠ A disabled control is exempt from AA by WCAG, and is drawn at reduced opacity on purpose. */
    if (el.closest(':disabled, [aria-disabled="true"]')) continue
    if (ratio < need) out.push({ text: txt.slice(0, 40), ratio: +ratio.toFixed(2), need, size, cls: el.className?.toString?.() ?? '' })
  }
  console.table(out)
  return out.length === 0 ? 'PASS: every measured pairing clears AA' : `${out.length} FAIL`
})()
