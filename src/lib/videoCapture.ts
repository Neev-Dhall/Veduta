export type CaptureMode = 'photo' | 'orbit' | 'room' | 'model'

const videoError = 'Could not read this clip. Try an MP4 (H.264) or use a photo.'

function waitFor(video: HTMLVideoElement, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(fail, 15000)
    function cleanup() {
      clearTimeout(timeout)
      video.removeEventListener(event, done)
      video.removeEventListener('error', fail)
      signal.removeEventListener('abort', fail)
    }
    function done() { cleanup(); resolve() }
    function fail() { cleanup(); reject(new Error(videoError)) }
    video.addEventListener(event, done)
    video.addEventListener('error', fail)
    signal.addEventListener('abort', fail)
    if (signal.aborted) fail()
  })
}

// The receiver and phone use the same layout. Only the sampled frames leave the device.
export async function sampleClip(file: File, mode: CaptureMode, signal: AbortSignal, progress: (n: number) => void) {
  if (mode !== 'orbit' && mode !== 'room') return file
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  const url = URL.createObjectURL(file)
  try {
    const loaded = waitFor(video, 'loadedmetadata', signal)
    video.src = url
    video.load()
    await loaded
    const { duration, videoWidth: w, videoHeight: h } = video
    if (!Number.isFinite(duration) || duration < 3 || duration > 45) throw new Error('Use a 3–45 second clip showing one full turn.')
    const rows = mode === 'room' ? 4 : 2
    const scale = Math.min(1, (rows === 4 ? 960 : 768) / Math.max(w, h))
    const width = Math.round(w * scale), height = Math.round(h * scale)
    if (Math.min(width, height) < 64) throw new Error(videoError)
    const sheet = document.createElement('canvas')
    sheet.width = width * 4
    sheet.height = height * rows
    const ctx = sheet.getContext('2d')!
    for (let i = 0; i < 4 * rows; i++) {
      const ready = waitFor(video, 'seeked', signal)
      video.currentTime = Math.max(0.001, duration * i / (4 * rows))
      await ready
      ctx.drawImage(video, i % 4 * width, Math.floor(i / 4) * height, width, height)
      progress(i + 1)
    }
    const blob = await new Promise<Blob | null>(resolve => sheet.toBlob(resolve, 'image/jpeg', 0.94))
    if (!blob || blob.size > 12 * 1024 * 1024) throw new Error('Could not prepare frames. Try a lower-resolution clip.')
    return blob
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

export async function readFrames(blob: Blob, mode: CaptureMode) {
  const img = new Image()
  img.src = URL.createObjectURL(blob)
  try {
    await img.decode()
    const cols = mode === 'photo' ? 1 : 4
    const rows = mode === 'room' ? 4 : mode === 'orbit' ? 2 : 1
    const w = img.naturalWidth / cols, h = img.naturalHeight / rows
    const scale = Math.min(1, 1024 / Math.max(w, h))
    return Array.from({ length: rows * cols }, (_, i) => {
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(w * scale))
      c.height = Math.max(1, Math.round(h * scale))
      c.getContext('2d', { willReadFrequently: true })!.drawImage(img,
        i % cols * w, Math.floor(i / cols) * h, w, h, 0, 0, c.width, c.height)
      return c
    })
  } finally { URL.revokeObjectURL(img.src) }
}
