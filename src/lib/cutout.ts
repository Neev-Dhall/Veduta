// Remove only regions connected to the edges, so a light object can still have white details.
export function cutout(source: ImageData, tolerance: number) {
  const { width: w, height: h, data } = source
  const result = new ImageData(new Uint8ClampedArray(data), w, h)
  if (!tolerance) return result
  const queue = new Int32Array(w * h)
  const limit = 3 * tolerance ** 2
  function flood(seed: number) {
    let head = 0, tail = 0
    function visit(i: number) {
      const p = i * 4, s = seed * 4
      if (!result.data[p + 3]) return
      const d = (data[p] - data[s]) ** 2 + (data[p + 1] - data[s + 1]) ** 2 + (data[p + 2] - data[s + 2]) ** 2
      if (d > limit) return
      result.data[p + 3] = 0
      queue[tail++] = i
    }
    visit(seed)
    while (head < tail) {
      const i = queue[head++]
      if (i % w) visit(i - 1)
      if (i % w !== w - 1) visit(i + 1)
      if (i >= w) visit(i - w)
      if (i + w < w * h) visit(i + w)
    }
  }
  for (let i = 0; i <= 12; i++) {
    const x = Math.round((w - 1) * i / 12), y = Math.round((h - 1) * i / 12)
    flood(x); flood((h - 1) * w + x)
    flood(y * w); flood(y * w + w - 1)
  }
  return result
}

export function trim(canvas: HTMLCanvasElement) {
  const { width: w, height: h } = canvas
  const pixels = canvas.getContext('2d')!.getImageData(0, 0, w, h).data
  let left = w, right = 0, top = h, bottom = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (pixels[(y * w + x) * 4 + 3] < 128) continue
    left = Math.min(left, x); right = Math.max(right, x)
    top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  if (right - left < 6 || bottom - top < 6) return null
  const out = document.createElement('canvas')
  out.width = right - left + 1; out.height = bottom - top + 1
  out.getContext('2d')!.drawImage(canvas, -left, -top)
  return { src: out.toDataURL('image/webp', 0.93), aspect: out.width / out.height }
}
