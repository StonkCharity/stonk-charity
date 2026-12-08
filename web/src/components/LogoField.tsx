import { useEffect, useRef, useState } from 'react'
import { logoUploadAvailable, uploadLogo, LOGO_MAX_BYTES } from '../lib/upload.ts'
import { TokenImage } from './TokenImage.tsx'

/**
 * The token image, uploaded to our own store (the metadata may only point at a logo stored here).
 * ⚠⚠ Every failure says nothing was uploaded and leaves the field empty: a token's metadata is fixed
 * at launch, so believing an image was accepted when it was not means a token with no picture.
 */
export function LogoField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const [available, setAvailable] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => { void logoUploadAvailable().then(setAvailable) }, [])

  async function take(file: File | undefined | null) {
    if (!file) return
    setBusy(true)
    setFailed(null)
    try {
      const { url } = await uploadLogo(file)
      onChange(url)
    } catch (e) {
      onChange('')
      setFailed(`${e instanceof Error ? e.message : 'The upload failed'}. Nothing was uploaded.`)
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  return (
    <div className="field">
      <label className="field__l">Token image</label>
      <div className="logorow">
        <TokenImage src={value || undefined} className="logorow__img" />
        <div style={{ flex: 1, minWidth: 0 }}>
          {available === false ? (
            <p className="field__err">Image upload is unavailable right now, so a launch cannot be made. Try again shortly.</p>
          ) : (
            <div className={`drop${over ? ' is-over' : ''}${busy ? ' is-busy' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setOver(true) }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files?.[0]) }}
              onClick={() => input.current?.click()}
              role="button" tabIndex={0} aria-label="Upload the token image"
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.current?.click() } }}>
              <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
                onChange={(e) => void take(e.target.files?.[0])} />
              {busy ? <span className="drop__t">Uploading</span>
                : value ? <><span className="drop__t">Image uploaded</span><span className="drop__s">Click or drop another to replace it</span></>
                : <><span className="drop__t">Drop an image, or click to choose</span><span className="drop__s">PNG, JPEG, GIF, WebP or AVIF, up to {LOGO_MAX_BYTES / 1024 / 1024} MB</span></>}
            </div>
          )}
          {failed ? <p className="field__err">{failed}</p> : error ? <p className="field__err">{error}</p> : null}
          {value && (
            <button type="button" className="btn btn--sm" style={{ marginTop: 10 }} onClick={() => { onChange(''); setFailed(null) }}>Remove image</button>
          )}
        </div>
      </div>
    </div>
  )
}
