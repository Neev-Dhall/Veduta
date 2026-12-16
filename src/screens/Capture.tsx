import { useEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import QRCode from 'qrcode'
import { cutout, trim } from '../lib/cutout'
import './capture.css'

const api = import.meta.env.DEV ? '' : (import.meta.env.VITE_CAPTURE_API || import.meta.env.VITE_API_URL || '/api')
const endpoint = `${api.replace(/\/$/, '')}/captures`
type Pair = { ticket: string; reader: string; ttl: number }
const tellTour = (type: string, data = {}) => parent.postMessage({ type, ...data }, location.origin)

function PhotoPicker({ onPick }: { onPick: (photo: File) => void }) {
  return <>
    {['Take a photo', 'Choose a photo'].map((label, i) =>
      <label key={label} className={i ? 'cap-button' : 'cap-button primary'}>
        {label}
        <input type="file" accept="image/*" capture={i ? undefined : 'environment'} onChange={e => {
          const file = e.target.files?.[0]
          if (file) onPick(file)
          e.target.value = ''
        }} />
      </label>)}
  </>
}

function Phone({ ticket }: { ticket: string }) {
  const [photo, setPhoto] = useState<File>()
  const [preview, setPreview] = useState('')
  const [status, setStatus] = useState<'ready' | 'sending' | 'sent'>('ready')
  const [error, setError] = useState('')
  useEffect(() => () => URL.revokeObjectURL(preview), [preview])
  async function send() {
    if (!photo) return
    setStatus('sending'); setError('')
    try {
      const form = new FormData()
      form.append('ticket', ticket); form.append('photo', photo)
      const response = await fetch(`${endpoint}/photo`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000) })
      if (!response.ok) {
        const detail = (await response.json().catch(() => ({}))).detail
        setError(typeof detail === 'string' ? detail : 'Could not send the photo. Scan a new code.')
        setStatus('ready')
        return
      }
      setStatus('sent')
    } catch {
      setError('Check your connection and try sending again.'); setStatus('ready')
    }
  }
  if (status === 'sent') return <><h1>Photo sent</h1><p>Return to the tour to clean up the background and place your object. Scan a new code to send another.</p></>
  if (!/^\d+\.[\w-]{32}$/.test(ticket)) return <><h1>Link your tour</h1><p>Choose Add object in the walk-through, then scan the QR code.</p></>
  return <>
    <h1>{photo ? 'Ready to send?' : 'Capture an object'}</h1>
    {photo ? <>
      <img className="cap-preview" src={preview} alt={photo.name} />
      <button className="cap-button primary" disabled={status === 'sending'} onClick={send}>
        {status === 'sending' ? 'Sending…' : 'Send to tour'}
      </button>
      <button className="cap-button" disabled={status === 'sending'} onClick={() => { setPhoto(undefined); setPreview(''); setError('') }}>Retake</button>
    </> : <>
      <p>Photograph it straight on against a plain, contrasting background. Leave a little space around every edge.</p>
      <PhotoPicker onPick={file => {
        if (file.size > 12 * 1024 * 1024) { setError('Choose a photo smaller than 12 MB.'); return }
        setPhoto(file); setPreview(URL.createObjectURL(file)); setError('')
      }} />
    </>}
    {error && <p role="alert">{error}</p>}
    <small>Send only to a tour you trust. The receiving browser can save your photo.</small>
  </>
}

function Pairing({ receive }: { receive: (b: Blob) => void }) {
  const [attempt, setAttempt] = useState(0)
  const [qr, setQr] = useState('')
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const [seconds, setSeconds] = useState(0)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    const { signal } = abort
    let pair: Pair | undefined, timer = 0, countdown = 0, failures = 0
    const post = (path: string, close = false) => fetch(endpoint + path, {
      method: 'POST', body: pair && JSON.stringify(pair), headers: { 'Content-Type': 'application/json' },
      signal: close ? undefined : AbortSignal.any([signal, AbortSignal.timeout(20000)]), keepalive: close,
    })
    function stop() {
      abort.abort()
      clearTimeout(timer); clearInterval(countdown)
      if (pair) { void post('/close', true).catch(() => {}); pair = undefined }
    }
    async function poll() {
      try {
        const r = await post('/receive')
        if (signal.aborted) return
        if (r.status === 204) { failures = 0; timer = window.setTimeout(poll, 2000); return }
        if (r.status === 410) { setError('This code expired. Create a new one.'); stop(); return }
        if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) throw Error()
        const photo = await r.blob()
        if (!signal.aborted) { receive(photo); stop() }
      } catch {
        if (signal.aborted) return
        if (++failures < 3) { timer = window.setTimeout(poll, 3000); return }
        setError('Lost connection to the tour. Try a new code.'); stop()
      }
    }
    async function start() {
      try {
        const r = await post('')
        if (!r.ok) throw Error()
        const data: Pair = await r.json()
        if (signal.aborted) return
        pair = data
        const end = Date.now() + data.ttl * 1000
        const url = new URL('/capture', location.origin)
        url.hash = data.ticket
        const image = await QRCode.toDataURL(url.href, { width: 512, margin: 4, color: { dark: '#261e17' } })
        if (signal.aborted) return
        setQr(image); setLink(url.href); setSeconds(data.ttl)
        countdown = window.setInterval(() => {
          const left = Math.ceil((end - Date.now()) / 1000)
          if (left <= 0) { setError('This code expired. Create a new one.'); stop() }
          else setSeconds(left)
        }, 1000)
        void poll()
      } catch {
        if (!signal.aborted) { setError('Phone transfer is unavailable. Check the capture server or choose a photo here.'); stop() }
      }
    }
    const launch = window.setTimeout(start, 0)
    window.addEventListener('pagehide', stop)
    return () => { clearTimeout(launch); window.removeEventListener('pagehide', stop); stop() }
  }, [attempt, receive])
  return <>
    <h1>Add an object</h1>
    {error ? <>
      <p role="alert">{error}</p>
      <button className="cap-button" onClick={() => { setError(''); setQr(''); setCopied(false); setAttempt(a => a + 1) }}>New code</button>
    </> : qr ? <>
      <p>Scan with your phone’s camera. Keep this window open while you send the photo.</p>
      <img className="cap-qr" src={qr} alt="Scan to photograph an object" />
      <div className="cap-line">
        <small>One photo · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} left</small>
        <button onClick={async () => {
          try { await navigator.clipboard.writeText(link); setCopied(true) }
          catch { window.prompt('Copy the phone link', link) }
        }}>{copied ? 'Copied' : 'Copy link'}</button>
      </div>
      {['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(location.hostname) &&
        <small role="alert">This address only works on this computer. Open the tour at its network URL before scanning from your phone.</small>}
    </> : <p role="status">Preparing a private link…</p>}
    <label className="cap-button">Choose a photo on this device
      <input type="file" accept="image/*" onChange={e => {
        const file = e.target.files?.[0]
        if (file) receive(file)
      }} />
    </label>
    <small>Objects are saved in this browser, not shared with other viewers.</small>
  </>
}

function Editor({ photo, reset }: { photo: Blob; reset: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const original = useRef<ImageData | null>(null)
  const [tolerance, setTolerance] = useState(30)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [restore, setRestore] = useState(false)
  const [name, setName] = useState('')
  const [size, setSize] = useState(24)
  const previous = useRef<number[] | null>(null)
  function mask(value: number) {
    setTolerance(value)
    const source = original.current
    if (!source) return
    const ctx = ref.current!.getContext('2d')!
    ctx.putImageData(cutout(source, value), 0, 0)
    setError('')
  }
  useEffect(() => {
    const image = new Image()
    image.onload = () => {
      const canvas = ref.current!
      const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight))
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      original.current = ctx.getImageData(0, 0, canvas.width, canvas.height)
      mask(30); setReady(true)
    }
    image.onerror = () => setError('Could not open that photo. Try a JPG or PNG.')
    image.src = URL.createObjectURL(photo)
    return () => { image.onload = image.onerror = null; URL.revokeObjectURL(image.src) }
  }, [photo])
  function brush(e: PointerEvent<HTMLCanvasElement>) {
    const canvas = e.currentTarget, source = original.current
    if (!source || !canvas.hasPointerCapture(e.pointerId)) return
    const rect = canvas.getBoundingClientRect(), scale = canvas.width / rect.width
    const x = (e.clientX - rect.left) * scale, y = (e.clientY - rect.top) * scale
    const [px, py] = previous.current || [x, y], radius = size * scale / 2
    const ctx = canvas.getContext('2d')!
    const n = Math.ceil(Math.hypot(x - px, y - py) / (radius / 2)) || 1
    for (let j = 1; j <= n; j++) {
      const cx = Math.round(px + (x - px) * j / n), cy = Math.round(py + (y - py) * j / n)
      for (let dy = -Math.floor(radius); dy <= radius; dy++) {
        const r = Math.floor(Math.sqrt(radius ** 2 - dy ** 2))
        if (restore) ctx.putImageData(source, 0, 0, cx - r, cy + dy, r * 2 + 1, 1)
        else ctx.clearRect(cx - r, cy + dy, r * 2 + 1, 1)
      }
    }
    previous.current = [x, y]
  }
  function place() {
    const object = trim(ref.current!)
    if (!object) { setError('Nothing left to place. Reduce background removal or restore the object.'); return }
    tellTour('veduta:object', { ...object, name: name.trim() || 'Photo object' })
  }
  return <>
    <h1>Shape your object</h1>
    <p>Adjust the background first, then brush over the photo. Depth is estimated from the silhouette.</p>
    <canvas ref={ref} aria-label="Brush to edit the object silhouette" hidden={!ready}
      onPointerDown={e => { previous.current = null; e.currentTarget.setPointerCapture(e.pointerId); brush(e) }}
      onPointerMove={brush} />
    {ready && <>
      <label className="cap-line">Remove background<input type="range" min="0" max="100" value={tolerance} onChange={e => mask(+e.target.value)} /></label>
      <div className="cap-line">
        <button aria-pressed={!restore} onClick={() => setRestore(false)}>Erase</button>
        <button aria-pressed={restore} onClick={() => setRestore(true)}>Restore</button>
        <input type="range" aria-label="Brush size" min="6" max="80" value={size} onChange={e => setSize(+e.target.value)} />
        <button onClick={() => mask(0)}>Reset</button>
      </div>
      <input type="text" aria-label="Object name" maxLength={40} placeholder="Object name (optional)" value={name} onChange={e => setName(e.target.value)} />
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="cap-line">
      <button onClick={reset}>New photo</button>
      <button disabled={!ready} className="cap-button primary" onClick={place}>Place in room</button>
    </div>
  </>
}

export default function Capture() {
  const embedded = window !== parent && new URLSearchParams(location.search).has('pair')
  const [photo, setPhoto] = useState<Blob>()
  const close = () => tellTour('veduta:cancel-capture')
  return <main className={'capture' + (embedded ? ' paired' : '')} onKeyDown={e => { if (embedded && e.key === 'Escape') close() }}>
    <section>
      <div className="cap-line"><strong>VEDUTA &nbsp; / &nbsp; OBJECT STUDIO</strong>
        {embedded && <button aria-label="Close" onClick={close}>×</button>}
      </div>
      {!embedded ? <Phone ticket={location.hash.slice(1)} /> : photo ?
        <Editor photo={photo} reset={() => setPhoto(undefined)} /> : <Pairing receive={setPhoto} />}
    </section>
  </main>
}
