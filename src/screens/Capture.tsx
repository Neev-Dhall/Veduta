import { useEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import QRCode from 'qrcode'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { cutout, trim } from '../lib/cutout'
import { readFrames, sampleClip, type CaptureMode } from '../lib/videoCapture'
import { panorama } from '../lib/panorama'
import './capture.css'

const api = import.meta.env.DEV ? '' : (import.meta.env.VITE_CAPTURE_API || import.meta.env.VITE_API_URL || '/api')
const endpoint = `${api.replace(/\/$/, '')}/captures`
type Pair = { ticket: string; reader: string; ttl: number; mode?: CaptureMode }
type Dimensions = { w: number; d: number; h: number }
type CapturedObject = {
  source: 'photo' | 'orbit' | 'model'
  src?: string
  views?: string[]
  name: string
  estimate: Dimensions
}
const MAX_MODEL_BYTES = 25 * 1024 * 1024
const tellTour = (type: string, data = {}) => parent.postMessage({ type, ...data }, location.origin)
const guide = {
  photo: 'Photograph it straight on against a plain, contrasting background. Leave a little space around every edge.',
  orbit: 'Walk clockwise around the object once in 10–20 seconds. Keep it centred and level against a plain contrasting background. Move evenly and finish where you started.',
  room: 'Stand in the centre and turn slowly to the right once in 15–30 seconds. Hold the phone upright and level at 1×. Keep the lens in one place and finish where you started.',
}

function Picker({ onPick, video }: { onPick: (photo: File) => void; video: boolean }) {
  return <>
    {(video ? ['Record video', 'Choose a video'] : ['Take a photo', 'Choose a photo']).map((label, i) =>
      <label key={label} className={i ? 'cap-button' : 'cap-button primary'}>
        {label}
        <input type="file" accept={video ? 'video/*' : 'image/*'} capture={i ? undefined : 'environment'} onChange={e => {
          const file = e.target.files?.[0]
          if (file) onPick(file)
          e.target.value = ''
        }} />
      </label>)}
  </>
}

function useClip(mode: CaptureMode) {
  const [progress, setProgress] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  async function prepare(file: File) {
    if (mode === 'photo') return file
    const abort = new AbortController()
    controller.current = abort
    setProgress('Opening clip…')
    try {
      const result = await sampleClip(file, mode, abort.signal,
        n => setProgress(`Preparing view ${n} of ${mode === 'room' ? 16 : 8}…`))
      abort.signal.throwIfAborted()
      return result
    } finally { setProgress('') }
  }
  return { prepare, progress }
}

async function validateGlb(file: Blob, name: string) {
  if (!name.toLowerCase().endsWith('.glb')) throw new Error('Choose a .glb file.')
  if (file.size > MAX_MODEL_BYTES) throw new Error('Choose a GLB up to 25 MiB.')
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength < 12) throw new Error('This is not a valid GLB file.')
  const header = new DataView(bytes)
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 ||
      header.getUint32(8, true) !== bytes.byteLength) throw new Error('This is not a valid GLB 2 file.')
  let offset = 12
  let gltfJson: { buffers?: { uri?: unknown }[]; images?: { uri?: unknown }[] } | undefined
  while (offset + 8 <= bytes.byteLength) {
    const length = header.getUint32(offset, true)
    const type = header.getUint32(offset + 4, true)
    offset += 8
    if (offset + length > bytes.byteLength) throw new Error('This is not a valid GLB 2 file.')
    if (type === 0x4e4f534a) {
      try { gltfJson = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, offset, length))) }
      catch { throw new Error('This is not a valid GLB 2 file.') }
      break
    }
    offset += length
  }
  if (!gltfJson) throw new Error('This is not a valid GLB 2 file.')
  const external = [...(gltfJson.buffers || []), ...(gltfJson.images || [])]
    .some(resource => resource.uri !== undefined && (typeof resource.uri !== 'string' || !resource.uri.startsWith('data:')))
  if (external) throw new Error('This GLB links to outside files. Export it as a single self-contained GLB.')
  return bytes
}

async function inspectGlb(file: Blob, name: string): Promise<{ bytes: ArrayBuffer; estimate: Dimensions }> {
  const bytes = await validateGlb(file, name)
  const gltf = await new GLTFLoader().parseAsync(bytes, '')
  gltf.scene.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(gltf.scene)
  const size = box.getSize(new THREE.Vector3())
  if (![size.x, size.y, size.z].every(n => Number.isFinite(n) && n > 0))
    throw new Error('Could not measure the model. Choose a different GLB.')
  return { bytes, estimate: { w: size.x, d: size.z, h: size.y } }
}

function toModelUrl(bytes: ArrayBuffer) {
  const data = new Uint8Array(bytes)
  let binary = ''
  for (let i = 0; i < data.length; i += 0x8000)
    binary += String.fromCharCode(...data.subarray(i, Math.min(i + 0x8000, data.length)))
  return `data:model/gltf-binary;base64,${btoa(binary)}`
}

function Phone({ ticket, mode }: { ticket: string; mode: CaptureMode }) {
  const video = mode === 'orbit' || mode === 'room'
  const { prepare, progress } = useClip(mode)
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
      form.append('ticket', ticket); form.append('mode', mode)
      form.append('photo', await prepare(photo), video ? 'views.jpg' : photo.name)
      const response = await fetch(`${endpoint}/photo`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000) })
      if (!response.ok) {
        const detail = (await response.json().catch(() => ({}))).detail
        setError(typeof detail === 'string' ? detail : 'Could not send the photo. Scan a new code.')
        setStatus('ready')
        return
      }
      setStatus('sent')
    } catch (e) {
      setError(e instanceof Error && !(e instanceof TypeError) ? e.message : 'Check your connection and try sending again.')
      setStatus('ready')
    }
  }
  if (status === 'sent') return <><h1>{mode === 'model' ? 'Model sent' : video ? 'Views sent' : 'Photo sent'}</h1><p>Return to the tour to {mode === 'room' ? 'preview and save the room panorama.' : mode === 'model' ? 'measure and place your scan.' : 'clean up the background and place your object.'} Scan a new code to send another.</p></>
  if (!/^\d+\.[\w-]{32}$/.test(ticket)) return <><h1>Link your tour</h1><p>Choose Scan furniture in the walk-through, then scan the QR code.</p></>
  return <>
    <h1>{photo ? 'Ready to send?' : mode === 'room' ? 'Film your room' : mode === 'orbit' ? 'Orbit your object' : mode === 'model' ? 'Choose a 3D scan' : 'Capture an object'}</h1>
    {photo ? <>
      {mode === 'model' ? <p>{photo.name}</p> : video ? <video className="cap-preview" src={preview} playsInline controls muted /> : <img className="cap-preview" src={preview} alt={photo.name} />}
      <button className="cap-button primary" disabled={status === 'sending'} onClick={send}>
        {progress || (status === 'sending' ? 'Sending…' : 'Send to tour')}
      </button>
      <button className="cap-button" disabled={status === 'sending'} onClick={() => { setPhoto(undefined); setPreview(''); setError('') }}>Retake</button>
    </> : <>
      {mode !== 'model' && <p>{guide[mode]}</p>}
      {mode === 'model' ?
        <label className="cap-button primary">Choose a GLB file
          <input type="file" accept=".glb,model/gltf-binary" onChange={async e => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            try { await validateGlb(file, file.name); setPhoto(file); setError('') }
            catch (err) { setError(err instanceof Error ? err.message : 'Choose a valid GLB file.') }
          }} />
        </label> :
        <Picker video={video} onPick={file => {
          if (!video && file.size > 12 * 1024 * 1024) { setError('Choose a photo smaller than 12 MB.'); return }
          setPhoto(file); setPreview(URL.createObjectURL(file)); setError('')
        }} />}
    </>}
    {error && <p role="alert">{error}</p>}
    <small>Send only to a tour you trust. {video ? 'Only still frames are sent, not your video or audio.' : mode === 'model' ? 'The receiving browser can save your GLB.' : 'The receiving browser can save your photo.'}</small>
  </>
}

function Pairing({ receive, mode }: { receive: (b: Blob) => void; mode: CaptureMode }) {
  const video = mode === 'orbit' || mode === 'room'
  const model = mode === 'model'
  const { prepare, progress } = useClip(mode)
  const [fileError, setFileError] = useState('')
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
        if (!r.ok || !(model ? r.headers.get('content-type')?.includes('model/gltf-binary') ||
          r.headers.get('content-type')?.includes('octet-stream') : r.headers.get('content-type')?.startsWith('image/'))) throw Error()
        const photo = await r.blob()
        if (!signal.aborted) {
          const name = r.headers.get('x-capture-name') || 'scan.glb'
          receive(model ? new File([photo], name, { type: 'model/gltf-binary' }) : photo)
          stop()
        }
      } catch {
        if (signal.aborted) return
        if (++failures < 3) { timer = window.setTimeout(poll, 3000); return }
        setError('Lost connection to the tour. Try a new code.'); stop()
      }
    }
    async function start() {
      try {
        const r = await post(mode === 'photo' ? '' : `?mode=${mode}`)
        if (!r.ok) throw Error()
        const data: Pair = await r.json()
        if (signal.aborted) return
        pair = data
        if (mode !== 'photo' && data.mode !== mode) throw Error()
        const end = Date.now() + data.ttl * 1000
        const url = new URL('/capture', location.origin)
        if (mode !== 'photo') url.searchParams.set('mode', mode)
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
        if (!signal.aborted) { setError(`Phone transfer is unavailable. Check the capture server or choose a ${model ? 'GLB' : video ? 'video' : 'photo'} here.`); stop() }
      }
    }
    const launch = window.setTimeout(start, 0)
    window.addEventListener('pagehide', stop)
    return () => { clearTimeout(launch); window.removeEventListener('pagehide', stop); stop() }
  }, [attempt, receive, mode, video, model])
  return <>
    {video && <p>{guide[mode as 'orbit' | 'room']}</p>}
    {model && <p>Choose a GLB exported in metres. It stays on this device and is sent only to the paired tour.</p>}
    {error ? <>
      <p role="alert">{error}</p>
      <button className="cap-button" onClick={() => { setError(''); setQr(''); setCopied(false); setAttempt(a => a + 1) }}>New code</button>
    </> : qr ? <>
      <p>Scan with your phone’s camera. Keep this window open.</p>
      <img className="cap-qr" src={qr} alt={model ? 'Scan to send a GLB model' : video ? 'Scan to record a video' : 'Scan to photograph an object'} />
      <div className="cap-line">
        <small>One {model ? 'GLB model' : video ? 'video' : 'photo'} · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} left</small>
        <button onClick={async () => {
          try { await navigator.clipboard.writeText(link); setCopied(true) }
          catch { window.prompt('Copy the phone link', link) }
        }}>{copied ? 'Copied' : 'Copy link'}</button>
      </div>
      {['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(location.hostname) &&
        <small role="alert">This address only works on this computer. Open the tour at its network URL before scanning from your phone.</small>}
    </> : <p role="status">Preparing a private link…</p>}
    <label className="cap-button">{progress || `Choose a ${model ? 'GLB' : video ? 'video' : 'photo'} on this device`}
      <input type="file" disabled={!!progress} accept={model ? '.glb,model/gltf-binary' : video ? 'video/*' : 'image/*'} onChange={async e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (!file) return
        setFileError('')
        try {
          if (model) await validateGlb(file, file.name)
          receive(await prepare(file))
        }
        catch (e) { setFileError(e instanceof Error ? e.message : 'Cannot open clip.') }
      }} />
    </label>
    {fileError && <p role="alert">{fileError}</p>}
    <small>Saved in this browser, not shared with other viewers.</small>
  </>
}

function DimensionsStep({ object, onCancel }: { object: CapturedObject; onCancel: () => void }) {
  const initial = (value: number) => Math.max(1, Math.min(500, Math.round(value * 100) || 1))
  const estimate = { w: initial(object.estimate.w), d: initial(object.estimate.d), h: initial(object.estimate.h) }
  const [values, setValues] = useState(estimate)
  const [status, setStatus] = useState('')
  useEffect(() => {
    function message(e: MessageEvent) {
      if (e.origin === location.origin && e.source === parent && e.data?.type === 'veduta:no-fit')
        setStatus("This piece doesn't fit here. Try a bigger room or check its size.")
    }
    window.addEventListener('message', message)
    return () => window.removeEventListener('message', message)
  }, [])
  return <>
    <h1>Enter measured size</h1>
    {object.source === 'model' && <p>{object.name} · estimated bounding size {estimate.w} × {estimate.d} × {estimate.h} cm</p>}
    <p>Enter the real width, depth and height. Each measurement must be 1–500 cm.</p>
    {status && <p role="status">{status}</p>}
    <form onSubmit={e => {
      e.preventDefault()
      const form = e.currentTarget
      if (!form.reportValidity()) return
      tellTour('veduta:object', {
        source: object.source, src: object.src, views: object.views, name: object.name,
        size: { w: values.w / 100, d: values.d / 100, h: values.h / 100 },
      })
    }}>
      {(['w', 'd', 'h'] as const).map((key, i) => {
        const label = ['Width', 'Depth', 'Height'][i]
        return <label className="cap-line" key={key}>{label} (cm)
          <input aria-label={`${label} (cm)`} name={key} type="number" min="1" max="500" step="1" required
            value={values[key]} onChange={e => setValues(prev => ({ ...prev, [key]: Number(e.target.value) }))} />
        </label>
      })}
      <div className="cap-line">
        <button type="button" onClick={onCancel}>{object.source === 'model' ? 'Choose another file' : 'Edit capture'}</button>
        <button className="cap-button primary" type="submit">Place in room</button>
      </div>
    </form>
  </>
}

function ModelStage({ file, onReady, reset }: { file: Blob; onReady: (object: CapturedObject) => void; reset: () => void }) {
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('Measuring GLB…')
  useEffect(() => {
    let active = true
    void inspectGlb(file, file instanceof File ? file.name : 'scan.glb').then(({ bytes, estimate }) => {
      if (!active) return
      onReady({
        source: 'model', src: toModelUrl(bytes),
        name: file instanceof File ? file.name.slice(0, 40) : 'Scanned model', estimate,
      })
    }).catch(e => {
      if (active) { setError(e instanceof Error ? e.message : 'Could not read this GLB.'); setProgress('') }
    })
    return () => { active = false }
  }, [file, onReady])
  return <>
    <h1>{error ? 'Could not read the scan' : progress}</h1>
    {error && <p role="alert">{error}</p>}
    <button className="cap-button" onClick={reset}>Choose another file</button>
  </>
}

type ReviewProps = { photo: Blob; reset: () => void }

function SavedRoom({ replace }: { replace: () => void }) {
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    function message(e: MessageEvent) {
      if (e.origin === location.origin && e.source === parent && e.data?.type === 'veduta:save-error') setError(true)
    }
    window.addEventListener('message', message)
    return () => window.removeEventListener('message', message)
  }, [])
  return <>
    <button className="cap-button primary" onClick={() => tellTour('veduta:view')}>View panorama</button>
    <button className="cap-button" onClick={replace}>Record a replacement</button>
    {confirm ? <>
      <p>Remove this panorama from this browser? The editable walk-through won’t change.</p>
      <div className="cap-line">
        <button onClick={() => setConfirm(false)}>Cancel</button>
        <button onClick={() => tellTour('veduta:remove')}>Confirm removal</button>
      </div>
    </> : <button onClick={() => setConfirm(true)}>Remove panorama</button>}
    {error && <p role="alert">Could not remove this view. Check browser storage.</p>}
  </>
}

function RoomPreview({ photo, reset }: ReviewProps) {
  const [lens, setLens] = useState(68)
  const [reverse, setReverse] = useState(false)
  const [result, setResult] = useState<ReturnType<typeof panorama>>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    function message(e: MessageEvent) {
      if (e.origin === location.origin && e.source === parent && e.data?.type === 'veduta:save-error') {
        setSaving(false); setError('Cannot save this view. Check available browser storage.')
      }
    }
    window.addEventListener('message', message)
    return () => window.removeEventListener('message', message)
  }, [])
  useEffect(() => {
    let active = true
    const timer = setTimeout(async () => {
      try {
        const frames = await readFrames(photo, 'room')
        if (active) setResult(panorama(reverse ? frames.reverse() : frames, lens))
      } catch { if (active) setError('Cannot stitch these frames. Try another clip.') }
    }, 150)
    return () => { active = false; clearTimeout(timer) }
  }, [photo, lens, reverse])
  return <>
    <h1>Check the sweep</h1>
    <p>Scroll across the preview. If edges repeat, adjust the lens or reverse the turn. For jumps, try a steadier sweep.</p>
    {result ? <div className="cap-strip" tabIndex={0}><img src={result.src} alt="Stitched room panorama" /></div>
      : !error && <p role="status">Stitching 16 views…</p>}
    <label className="cap-line">Lens {lens}°<input type="range" min="50" max="100" value={lens}
      onChange={e => { setLens(+e.target.value); setResult(undefined) }} /></label>
    <button aria-pressed={reverse} onClick={() => { setReverse(!reverse); setResult(undefined) }}>Reverse turn</button>
    {result?.gap && <small>Some views don’t overlap. Increase the lens angle or retake without zoom.</small>}
    <small>One fixed viewpoint, separate from the editable 3D model. Saving replaces this room’s previous sweep.</small>
    {error && <p role="alert">{error}</p>}
    <div className="cap-line">
      <button onClick={reset}>New clip</button>
      <button disabled={!result || saving} className="cap-button primary" onClick={() => {
        setSaving(true); tellTour('veduta:panorama', result)
      }}>{saving ? 'Saving…' : 'Save room view'}</button>
    </div>
  </>
}

function Editor({ photo, reset, orbit, onReady }: ReviewProps & { orbit: boolean; onReady: (object: CapturedObject) => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const original = useRef<ImageData | null>(null)
  const frames = useRef<HTMLCanvasElement[]>([])
  const edits = useRef<{ pixels: ImageData; tolerance: number }[]>([])
  const [index, setIndex] = useState(0)
  const [thumbs, setThumbs] = useState<string[]>([])
  const [reverse, setReverse] = useState(false)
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
  function show(i: number) {
    const source = frames.current[i], canvas = ref.current!
    canvas.width = source.width; canvas.height = source.height
    original.current = source.getContext('2d')!.getImageData(0, 0, source.width, source.height)
    const edit = edits.current[i]
    if (edit) {
      canvas.getContext('2d')!.putImageData(edit.pixels, 0, 0)
      setTolerance(edit.tolerance)
    } else mask(30)
    setIndex(i); setError('')
  }
  function keepEdit() {
    const canvas = ref.current!
    edits.current[index] = { pixels: canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height), tolerance }
  }
  useEffect(() => {
    let active = true
    readFrames(photo, orbit ? 'orbit' : 'photo').then(views => {
      if (!active) return
      frames.current = views
      if (orbit) setThumbs(views.map(c => c.toDataURL('image/jpeg', 0.6)))
      show(0); setReady(true)
    }).catch(() => { if (active) setError('Could not open that photo. Try a JPG or PNG.') })
    return () => { active = false }
  }, [photo, orbit])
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
  function place(single: boolean) {
    if (orbit && !single) {
      keepEdit()
      const views: string[] = [], aspects: number[] = []
      for (const [i, frame] of frames.current.entries()) {
        const c = document.createElement('canvas')
        c.width = frame.width; c.height = frame.height
        const pixels = edits.current[i]?.pixels ?? cutout(frame.getContext('2d')!.getImageData(0, 0, c.width, c.height), 30)
        c.getContext('2d')!.putImageData(pixels, 0, 0)
        const object = trim(c)
        if (!object) { show(i); setError(`View ${i + 1} is empty. Restore the object or use one view.`); return }
        views.push(object.src); aspects.push(object.aspect)
      }
      // Walking clockwise from the front sees the object's left side first.
      if (!reverse) views.splice(1, 7, ...views.slice(1).reverse())
      const h = Math.max(0.05, Math.min(1, 1.2 / aspects[0]))
      onReady({
        source: 'orbit', src: views[0], views, name: name.trim() || 'Video object',
        estimate: { w: h * aspects[0], d: Math.max(0.03, Math.min(1.5, Math.min(h, h * aspects[2]) * 0.5)), h },
      })
      return
    }
    const object = trim(ref.current!)
    if (!object) { setError('Nothing left to place. Reduce background removal or restore the object.'); return }
    const h = Math.max(0.05, Math.min(1, 1.2 / object.aspect))
    onReady({
      source: 'photo', src: object.src, name: name.trim() || 'Photo object',
      estimate: { w: h * object.aspect, d: Math.max(0.03, Math.min(1.5, Math.min(h, h * object.aspect) * 0.5)), h },
    })
  }
  return <>
    <h1>Shape your object</h1>
    <p>{orbit ? `View ${index + 1} of 8. Check the cutouts before building the shape. Best for solid objects.` : 'Adjust the background first, then brush over the photo. Depth is estimated from the silhouette.'}</p>
    {orbit && <div className="cap-frames">{thumbs.map((src, i) =>
      <button key={i} aria-pressed={index === i} onClick={() => { keepEdit(); show(i) }}>
        <img src={src} alt={`View ${i + 1}`} />
      </button>)}</div>}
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
      {orbit && <div className="cap-line">
        <button aria-pressed={reverse} onClick={() => setReverse(!reverse)}>Filmed anticlockwise</button>
        <button onClick={() => place(true)}>Use this view only</button>
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="cap-line">
      <button onClick={reset}>{orbit ? 'New clip' : 'New photo'}</button>
      <button disabled={!ready} className="cap-button primary" onClick={() => place(false)}>Place in room</button>
    </div>
  </>
}

export default function Capture() {
  const params = new URLSearchParams(location.search)
  const embedded = window !== parent && params.has('pair')
  const [mode, setMode] = useState<CaptureMode>(params.get('mode') === 'room' ? 'room' : params.get('mode') === 'orbit' ? 'orbit' : params.get('mode') === 'model' ? 'model' : 'photo')
  const [saved, setSaved] = useState(mode === 'room' && params.has('saved'))
  const [photo, setPhoto] = useState<Blob>()
  const [captured, setCaptured] = useState<CapturedObject>()
  const close = () => tellTour('veduta:cancel-capture')
  const reset = () => { setPhoto(undefined); setCaptured(undefined) }
  return <main className={'capture' + (embedded ? ' paired' : '')} onKeyDown={e => { if (embedded && e.key === 'Escape') close() }}>
    <section>
      <div className="cap-line"><strong>VEDUTA &nbsp; / &nbsp; {mode === 'room' ? 'ROOM' : 'OBJECT'} STUDIO</strong>
        {embedded && <button aria-label="Close" onClick={close}>×</button>}
      </div>
      {!embedded ? <Phone ticket={location.hash.slice(1)} mode={mode} /> :
        mode === 'room' && photo ? <RoomPreview photo={photo} reset={reset} /> :
        photo && mode !== 'model' ? <>
          <div hidden={!!captured}>
            <Editor photo={photo} reset={reset} orbit={mode === 'orbit'} onReady={setCaptured} />
          </div>
          {captured && <DimensionsStep object={captured} onCancel={() => setCaptured(undefined)} />}
        </> : captured ? <DimensionsStep object={captured} onCancel={captured.source === 'model' ? reset : () => setCaptured(undefined)} /> :
        photo ? <ModelStage file={photo} reset={reset} onReady={setCaptured} /> :
        <>
          <h1>{saved ? 'Room panorama' : mode === 'room' ? 'Capture room' : 'Scan furniture'}</h1>
          {mode === 'room' ? <strong>{params.get('room')}</strong> : <div className="cap-modes">
            <button aria-pressed={mode === 'photo'} onClick={() => setMode('photo')}>Single photo</button>
            <button aria-pressed={mode === 'orbit'} onClick={() => setMode('orbit')}>360° video</button>
            <button aria-pressed={mode === 'model'} onClick={() => setMode('model')}>3D scan file (GLB)</button>
          </div>}
          {saved ? <SavedRoom replace={() => setSaved(false)} /> : <Pairing key={mode} mode={mode} receive={setPhoto} />}
        </>}
    </section>
  </main>
}
