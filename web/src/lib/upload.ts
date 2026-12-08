/**
 * Uploading a token image and its metadata JSON to Stonk Charity's own store.
 *
 * ⚠⚠ The probe reads the BODY, not the status: without an API, `/api/logo` is answered by the
 * front end's fallback with a 200 and the home page's HTML.
 */
export const LOGO_MAX_BYTES = 4 * 1024 * 1024

export async function logoUploadAvailable(): Promise<boolean> {
  try {
    const res = await fetch('/api/logo')
    if (!res.ok) return false
    const body = (await res.json().catch(() => null)) as { upload?: boolean } | null
    return body?.upload === true
  } catch {
    return false
  }
}

export async function uploadLogo(file: File): Promise<{ url: string; bytes: number }> {
  if (file.size > LOGO_MAX_BYTES) throw new Error(`that is larger than the ${LOGO_MAX_BYTES / 1024 / 1024} MB limit`)
  const res = await fetch('/api/logo', { method: 'POST', body: file })
  const body = (await res.json().catch(() => null)) as { url?: string; bytes?: number; error?: string } | null
  if (!res.ok || !body?.url) throw new Error(body?.error ?? `the upload failed (${res.status})`)
  return { url: body.url, bytes: body.bytes ?? file.size }
}

export type MetadataInput = {
  name: string
  symbol: string
  description?: string
  /** Must be a logo uploaded here. */
  image: string
  website?: string
  twitter?: string
  telegram?: string
}

/** The metadata JSON the mint's `uri` points at; stored beside the logos, content addressed. */
export async function uploadMetadata(meta: MetadataInput): Promise<string> {
  const clean = Object.fromEntries(Object.entries(meta).filter(([, v]) => typeof v === 'string' && v.trim()))
  const res = await fetch('/api/metadata', { method: 'POST', body: JSON.stringify(clean), headers: { 'content-type': 'application/json' } })
  const body = (await res.json().catch(() => null)) as { url?: string; error?: string } | null
  if (!res.ok || !body?.url) throw new Error(body?.error ?? `the metadata upload failed (${res.status})`)
  return body.url
}
