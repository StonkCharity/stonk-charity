import { useEffect, useState, type MouseEvent } from 'react'

/**
 * Real paths, no hash.
 *
 * ⚠⚠ THIS ONLY WORKS BECAUSE THE WEB SERVER FALLS BACK TO index.html (`try_files {path} /index.html`).
 * Without it every link works in the app and every refresh or shared link is a 404.
 */
export type Route =
  | { name: 'home' }
  | { name: 'launch' }
  | { name: 'explore' }
  | { name: 'charities' }
  | { name: 'how' }
  | { name: 'mine' }
  | { name: 'claim' }
  | { name: 'token'; mint: string }
  | { name: 'admin-upgrade' }
  | { name: 'admin-close' }

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

export function parsePath(pathname: string): Route {
  const p = pathname.replace(/\/+$/, '') || '/'
  if (p === '/launch') return { name: 'launch' }
  if (p === '/explore') return { name: 'explore' }
  if (p === '/charities') return { name: 'charities' }
  if (p === '/how-it-works') return { name: 'how' }
  if (p === '/my-tokens') return { name: 'mine' }
  if (p === '/claim') return { name: 'claim' }
  if (p === '/admin/upgrade') return { name: 'admin-upgrade' }
  if (p === '/admin/close') return { name: 'admin-close' }
  if (p.startsWith('/token/')) {
    const a = p.slice('/token/'.length).split('/')[0] ?? ''
    /* ⚠ Validated here: a malformed mint in the URL is "no such token", not an RPC error. */
    if (BASE58.test(a)) return { name: 'token', mint: a }
  }
  return { name: 'home' }
}

export function navigate(to: string) {
  const [path, hash] = to.split('#')
  const target = path || location.pathname
  if (target !== location.pathname) {
    history.pushState({}, '', hash ? `${target}#${hash}` : target)
    window.dispatchEvent(new PopStateEvent('popstate'))
    if (hash) {
      /* ⚠ Scrolled AFTER the render: the section does not exist yet when the browser would jump. */
      requestAnimationFrame(() => {
        requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView({ block: 'start' }))
      })
    } else {
      window.scrollTo(0, 0)
    }
  } else if (hash) {
    document.getElementById(hash)?.scrollIntoView({ block: 'start' })
    history.replaceState({}, '', `${target}#${hash}`)
  }
}

/** ⚠ Modified clicks are left alone: that is how people open things in a new tab. */
export function onNavClick(to: string) {
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    navigate(to)
  }
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parsePath(location.pathname))
  useEffect(() => {
    const on = () => setRoute(parsePath(location.pathname))
    window.addEventListener('popstate', on)
    return () => window.removeEventListener('popstate', on)
  }, [])
  return route
}

export const tokenHref = (mint: string) => `/token/${mint}`
export const EXPLORE = '/explore'
export const CHARITIES_PAGE = '/charities'
export const LAUNCH = '/launch'
export const HOME = '/'
export const HOW = '/how-it-works'
export const MY_TOKENS = '/my-tokens'
export const CLAIM = '/claim'
