const circle = Math.PI * 2
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x))

// Match the overlapping centre strips around the expected turn. Search on small
// luminance profiles so calibration also works on the same-device phone path.
function spacing(frames: HTMLCanvasElement[], focal: number) {
  const step = circle / frames.length
  const profiles = frames.map(frame => {
    const c = document.createElement('canvas')
    c.width = 160
    c.height = 32
    const g = c.getContext('2d')!
    g.drawImage(frame, 0, 0, 160, 32)
    const { data } = g.getImageData(0, 0, 160, 32)
    return Float32Array.from({ length: 160 * 32 }, (_, k) =>
      (data[k * 4] + 2 * data[k * 4 + 1] + data[k * 4 + 2]) / 4)
  })
  const scale = focal * 160 / frames[0].width
  const gaps = profiles.map((a, i) => {
    const b = profiles[(i + 1) % profiles.length]
    let best = Infinity, gap = step
    for (let j = -16; j <= 16; j++) {
      const angle = step * (1 + j / 40)
      const shift = Math.round(2 * scale * Math.tan(angle / 2))
      if (shift > 148) continue
      let diff = 0, n = 0
      for (let x = Math.max(shift, 80 + Math.floor(shift / 2) - 20); x < Math.min(160, 100 + Math.floor(shift / 2)); x++) {
        for (let y = 5; y < 27; y++) {
          const k = y * 160 + x
          diff += Math.min(60, Math.abs(a[k] - b[k - shift]))
          n++
        }
      }
      const score = diff / n + Math.abs(j) * 0.18
      if (score < best) { best = score; gap = angle }
    }
    return gap
  })
  const total = gaps.reduce((a, b) => a + b, 0)
  return gaps.map(g => g * circle / total)
}

// Project only the captured band onto a sphere. Don't stretch floor or ceiling
// pixels into the missing poles. Feather neighbouring views at the seams.
export function panorama(frames: HTMLCanvasElement[], lens: number) {
  const { width: w, height: h } = frames[0]
  const focal = Math.max(w, h) / (2 * Math.tan(lens * Math.PI / 360))
  const gaps = spacing(frames, focal)
  const halfWidth = Math.atan(w / (2 * focal))
  const maxGap = Math.max(...gaps)
  const band = 2 * Math.atan(h * Math.cos(maxGap / 2 + 0.03) / (2 * focal))
  const canvas = document.createElement('canvas')
  const width = canvas.width = 4096
  const height = canvas.height = Math.round(width * band / circle)
  const ctx = canvas.getContext('2d')!
  const pixels = frames.map(frame => frame.getContext('2d')!.getImageData(0, 0, w, h).data)
  const out = ctx.createImageData(width, height)
  const slopes = Float32Array.from({ length: height }, (_, y) => Math.tan((y / height - 0.5) * band))
  let i = 0, start = 0
  for (let x = 0; x < width; x++) {
    const yaw = circle * x / width
    while (i < frames.length - 1 && yaw >= start + gaps[i]) start += gaps[i++]
    const a = yaw - start, b = a - gaps[i]
    const fade = clamp(halfWidth - gaps[i] / 2, 0.001, 0.035)
    const blend = clamp(0.5 + (a + b) / (4 * fade), 0, 1)
    const left = pixels[i], right = pixels[(i + 1) % frames.length]
    const u = clamp(Math.round(w / 2 + focal * Math.tan(a)), 0, w - 1)
    const v = clamp(Math.round(w / 2 + focal * Math.tan(b)), 0, w - 1)
    const f1 = focal / Math.cos(a), f2 = focal / Math.cos(b)
    for (let y = 0; y < height; y++) {
      const k = 4 * (y * width + x)
      const l = 4 * (clamp(Math.round(h / 2 + f1 * slopes[y]), 0, h - 1) * w + u)
      const r = 4 * (clamp(Math.round(h / 2 + f2 * slopes[y]), 0, h - 1) * w + v)
      for (let ch = 0; ch < 3; ch++) out.data[k + ch] = left[l + ch] * (1 - blend) + right[r + ch] * blend
      out.data[k + 3] = 255
    }
  }
  ctx.putImageData(out, 0, 0)
  return { src: canvas.toDataURL('image/jpeg', 0.94), band, gap: maxGap > 2 * halfWidth }
}
