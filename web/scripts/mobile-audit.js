/**
 * Paste into the console. Measures the real mobile layout at 390 and 320 px wide, on every page.
 *
 * ## ⛔⛔ WHY IT USES AN IFRAME
 * Resizing the window does NOT give a 390px viewport (the OS imposes a minimum), and every number
 * collected then is a desktop number. An iframe of that width genuinely drives the media queries.
 *
 * ⚠ It reports HIT AREAS under 44px, not painted size: a hairline range track looks right and is a
 * 4px target. And it reports any element poking past the viewport, which is horizontal scroll.
 */
;(async () => {
  const PAGES = ['/', '/launch', '/explore', '/charities', '/how-it-works', '/claim', '/my-tokens']
  const WIDTHS = [390, 320]
  const results = []
  for (const W of WIDTHS) {
    for (const path of PAGES) {
      document.querySelectorAll('#mharness').forEach((n) => n.remove())
      const f = document.createElement('iframe')
      f.id = 'mharness'; f.width = W; f.height = 844; f.src = location.origin + path
      f.style.cssText = 'position:fixed;left:-9999px;top:0;border:0'
      document.body.appendChild(f)
      await new Promise((r) => { f.onload = r; setTimeout(r, 5000) })
      await new Promise((r) => setTimeout(r, 1500))
      const d = f.contentDocument
      const vw = d.documentElement.clientWidth
      const overflowing = []
      for (const el of d.querySelectorAll('body *')) {
        const r = el.getBoundingClientRect()
        if (r.width === 0) continue
        if (el.closest('[hidden], .pick')) continue
        if (r.right > vw + 1 || r.left < -1) overflowing.push({ tag: el.tagName, cls: (el.className?.toString?.() || '').slice(0, 30), right: Math.round(r.right) })
      }
      const undersized = []
      for (const el of d.querySelectorAll('a,button,input,select,textarea')) {
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) continue
        if (r.height < 44) undersized.push({ tag: el.tagName, cls: (el.className?.toString?.() || '').slice(0, 26), h: Math.round(r.height), text: (el.textContent || '').trim().slice(0, 18) })
      }
      const hscroll = d.documentElement.scrollWidth > vw + 1
      results.push({ width: W, path, hscroll, overflowing: overflowing.length, undersized: undersized.length })
      if (overflowing.length) { console.log(`${W} ${path} overflow`); console.table(overflowing.slice(0, 20)) }
      if (undersized.length) { console.log(`${W} ${path} under 44px`); console.table(undersized.slice(0, 20)) }
      f.remove()
    }
  }
  console.table(results)
  const ok = results.every((r) => !r.hscroll && r.overflowing === 0 && r.undersized === 0)
  return ok ? 'PASS' : 'FAIL'
})()
