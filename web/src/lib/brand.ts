export const SITE_NAME = 'Stonk Charity'
export const SITE_URL = 'https://stonkcharity.xyz'
export const X_URL = 'https://x.com/stonkcharity'
export const X_HANDLE = 'stonkcharity'
export const GITHUB_URL = 'https://github.com/StonkCharity/stonk-charity'
export const GITHUB_HANDLE = 'StonkCharity'
export const TAGLINE = 'Launch a token on StonkFun and its trading fees go to a charity, for good.'

/**
 * The `website` a launch's metadata carries when the launcher typed none: the site root, the one URL
 * that is true for every launch. ⛔ Metadata on a StonkFun launch is fixed at creation.
 */
export const defaultWebsite = (typed: string): string => typed.trim() || SITE_URL

/** A typed X handle or link to the https link the metadata accepts, or '' for none. */
export function twitterLink(typed: string): string {
  const t = typed.trim()
  if (!t) return ''
  if (/^https:\/\//i.test(t)) return t
  const h = t.replace(/^@/, '').replace(/^(www\.)?(x|twitter)\.com\//i, '')
  return /^[A-Za-z0-9_]{1,15}$/.test(h) ? `https://x.com/${h}` : ''
}

/** A typed Telegram handle or link to an https link, or '' for none. */
export function telegramLink(typed: string): string {
  const t = typed.trim()
  if (!t) return ''
  if (/^https:\/\//i.test(t)) return t
  const h = t.replace(/^@/, '').replace(/^(t\.me|telegram\.me)\//i, '')
  return /^[A-Za-z0-9_]{4,32}$/.test(h) ? `https://t.me/${h}` : ''
}
