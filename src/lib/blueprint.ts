import type { Plan } from '../api/types'

export type Box = [number, number, number, number]
export type Mark = { name: string; box: Box }
type Grid = { w: number; h: number; wallPx: number }
type Tracer = {
  tracePlan: (image: HTMLImageElement) => Promise<Grid>
  enclosedSpaces: (grid: Grid, metresPerPixel: number, reach?: number) => { spaces: { px: Box; n: number }[] }
}
declare global {
  interface Window { VedutaTrace: Tracer }
}

export async function detectRooms(image: HTMLImageElement) {
  const tracer = window.VedutaTrace
  const grid = await tracer.tracePlan(image)
  // A wall thickness is only a scale estimate. The user can calibrate the full width.
  // (The tracer's wall thickness is that of the long outer walls, drawn about 0.3 m thick on agents' plans.)
  const scale = Math.max(6 / grid.w, Math.min(0.3 / grid.wallPx, 40 / Math.max(grid.w, grid.h)))
  const spaces = tracer.enclosedSpaces(grid, scale, 0.6).spaces
  const rooms: Mark[] = []
  for (const { px: [l, t, r, b], n } of spaces.sort((a, b) => b.n - a.n)) {
    if (n < 12 || Math.min(r - l, b - t) * scale < 0.6) continue
    rooms.push({ name: `Room ${rooms.length + 1}`, box: [l / grid.w, t / grid.h, r / grid.w, b / grid.h] })
  }
  const width = rooms.length ? bounds(rooms).width * grid.w * scale : 10
  return { rooms, metres: Math.max(1, Math.round(width * 10) / 10) }
}

// A repeat upload of the same drawing should recover its captures, but two
// unrelated drawings with matching dimensions must not share a layout.
export async function traceId(file: File, page: number) {
  if (!crypto.subtle) return 'local-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return `local-${page}-${Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')}`
}

function bounds(rooms: Mark[]) {
  const left = Math.min(...rooms.map(r => r.box[0]))
  const top = Math.min(...rooms.map(r => r.box[1]))
  const width = Math.max(...rooms.map(r => r.box[2])) - left
  const height = Math.max(...rooms.map(r => r.box[3])) - top
  return { left, top, width, height }
}

export function blueprint(rooms: Mark[], metres: number, imageAspect: number): Plan | null {
  if (!rooms.length || !(metres > 0 && metres <= 100 && imageAspect > 0)) return null
  const { left, top, width, height } = bounds(rooms)
  const sx = metres / width, sy = sx / imageAspect
  if (!(height * sy <= 100)) return null
  const plan = {
    width: metres, depth: height * sy,
    rooms: rooms.map(({ name, box: [l, t, r, b] }, i) => ({
      id: `room-${i + 1}`, name: name.trim() || `Room ${i + 1}`,
      x: (l - left) * sx, y: (t - top) * sy, width: (r - l) * sx, depth: (b - t) * sy,
    })),
  }
  return plan.rooms.every(r => r.width >= 0.5 && r.depth >= 0.5) ? plan : null
}

export async function pdfPreview(file: File, number: number, signal: AbortSignal) {
  const [pdf, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
  pdf.GlobalWorkerOptions.workerSrc = worker.default
  const data = await file.arrayBuffer()
  signal.throwIfAborted()
  const task = pdf.getDocument({ data, isEvalSupported: false })
  const cancel = () => { void task.destroy() }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const doc = await task.promise
    const page = await doc.getPage(number)
    const size = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: 1800 / Math.max(size.width, size.height) })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({ canvas, viewport }).promise
    return { src: canvas.toDataURL('image/png'), pages: doc.numPages }
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) await task.destroy()
  }
}
