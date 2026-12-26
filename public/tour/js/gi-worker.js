/* Light baking for the 3D walk, off the main thread (started by gi.js).
   The flat arrives as voxels (walls, soffits, furniture, each with its colour). For a grid of points in the air this
   works out how much light arrives from each of six directions (an "ambient cube"):
     direct:   daylight through every window (sampled across the glass), downlights, coves and lamps, with shadows
     indirect: light bouncing off walls, floors and furniture, picking up their colour; each pass adds a bounce and
               is averaged with the ones before, so the picture settles over a few seconds
   Sunlight that lands directly on a surface is drawn by the renderer's own sun; here it is only a source of bounces.
   Several of these share a bake: each takes a range of the points and gi.js passes their results round between steps.
     start { ...the flat }          -> ready { points }
     direct { from, to }            -> part { D for those points }
     bounce { from, to, seed, ... } -> part { I for those points }
     merge { kind, parts }          -> (keeps everyone's results)
     volume { }                     -> volume { data (half floats, RGBA), dims ... } */
"use strict";

let job = null;
self.onmessage = ({ data: m }) => {
  if (m.type === "start") { job = bake(m); self.postMessage({ type: "ready", points: job.points }); }
  else if (m.type === "direct") { const part = job.direct(m.from, m.to); self.postMessage({ type: "part", from: m.from, part }, [part.buffer]); }
  else if (m.type === "bounce") { const part = job.bounce(m.from, m.to, m.seed, m.weight, m.rays); self.postMessage({ type: "part", from: m.from, part }, [part.buffer]); }
  else if (m.type === "merge") { job.merge(m.kind, m.parts); self.postMessage({ type: "merged" }); }
  else if (m.type === "volume") { const v = job.volume(); self.postMessage(v, [v.data.buffer]); }
};

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
function half(v) {
  f32[0] = v; const x = u32[0];
  let e = ((x >> 23) & 255) - 112;
  if (e <= 0) return 0;
  if (e > 30) return 0x7bff;
  return (e << 10) | ((x >> 13) & 1023);
}

function bake(o) {
  const { nx, ny, nz, h, hy, mat, pal, floorMat, ceil, glass, sun, sunCol, sky, portals, lights, step, levels, valid } = o;
  const H = ny * hy, CEIL = 255;

  // ---- rays through the voxels (Amanatides & Woo) ----
  let hitPal = 0, hitAxis = 0, hitX = 0, hitY = 0, hitZ = 0, hitCell = 0, throughGlass = false;
  // 1: hit a surface, 0: left the flat (or went out through a window when stopAtGlass)
  function trace(ox, oy, oz, dx, dy, dz, maxT, stopAtGlass) {
    let ix = Math.floor(ox / h), iy = Math.floor(oy / hy), iz = Math.floor(oz / h);
    const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
    const ax = Math.abs(dx) < 1e-7 ? 1e30 : h / Math.abs(dx), ay = Math.abs(dy) < 1e-7 ? 1e30 : hy / Math.abs(dy), az = Math.abs(dz) < 1e-7 ? 1e30 : h / Math.abs(dz);
    let tx = ax > 1e29 ? 1e30 : ((dx > 0 ? ix + 1 : ix) * h - ox) / dx, ty = ay > 1e29 ? 1e30 : ((dy > 0 ? iy + 1 : iy) * hy - oy) / dy, tz = az > 1e29 ? 1e30 : ((dz > 0 ? iz + 1 : iz) * h - oz) / dz;
    let t = 0, axis = 0;
    throughGlass = false;
    for (;;) {
      if (tx < ty) { if (tx < tz) { ix += sx; t = tx; tx += ax; axis = 0; } else { iz += sz; t = tz; tz += az; axis = 2; } }
      else if (ty < tz) { iy += sy; t = ty; ty += ay; axis = 1; } else { iz += sz; t = tz; tz += az; axis = 2; }
      if (t >= maxT) return 0;
      if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) return 0;
      const c = iz * nx + ix;
      if (iy < 0) { if (!floorMat[c]) return 0; hitPal = floorMat[c]; }
      else if (iy >= ny) { if (!ceil[c]) return 0; hitPal = CEIL; }
      else {
        const m = mat[(iy * nz + iz) * nx + ix];
        if (!m) { if (glass[c]) { throughGlass = true; if (stopAtGlass) return 0; } continue; }
        hitPal = m;
      }
      hitAxis = axis; hitX = ox + dx * t; hitY = oy + dy * t; hitZ = oz + dz * t; hitCell = (iy < 0 || iy >= ny) ? -1 - c : (iy * nz + iz) * nx + ix;
      return 1;
    }
  }
  // is there a straight line from a to b? Both ends are inside the flat, so this only has to step through voxels
  const layer = nx * nz;
  function clear(ox, oy, oz, bx, by, bz) {
    const dx = bx - ox, dy = by - oy, dz = bz - oz;
    let ix = Math.floor(ox / h), iy = Math.floor(oy / hy), iz = Math.floor(oz / h);
    const ex = Math.floor(bx / h), ey = Math.floor(by / hy), ez = Math.floor(bz / h);
    let n = Math.abs(ex - ix) + Math.abs(ey - iy) + Math.abs(ez - iz), at = (iy * nz + iz) * nx + ix;
    const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? layer : -layer, sz = dz > 0 ? nx : -nx;
    const ax = dx ? h / Math.abs(dx) : 1e30, ay = dy ? hy / Math.abs(dy) : 1e30, az = dz ? h / Math.abs(dz) : 1e30;
    let tx = dx ? ((dx > 0 ? ix + 1 : ix) * h - ox) / dx : 1e30, ty = dy ? ((dy > 0 ? iy + 1 : iy) * hy - oy) / dy : 1e30, tz = dz ? ((dz > 0 ? iz + 1 : iz) * h - oz) / dz : 1e30;
    while (n-- > 0) {
      if (tx < ty) { if (tx < tz) { at += sx; tx += ax; } else { at += sz; tz += az; } }
      else if (ty < tz) { at += sy; ty += ay; } else { at += sz; tz += az; }
      if (mat[at]) return false;
    }
    return true;
  }

  // Furniture arrives as hollow shells. A closed one (a wardrobe, a kitchen unit) holds pitch-dark air, which must not count
  // as air at all: it would be blended into the light on the walls beside it. So small sealed spaces are made solid.
  const sealed = (() => {
    const N = mat.length, seen = new Uint8Array(N), stack = new Int32Array(N), limit = 4 / (h * h * hy); let made = 0;   // 4 cubic metres
    for (let s = 0; s < N; s++) {
      if (seen[s] || mat[s] || !valid[s % layer]) continue;
      let top = 0, size = 0, open = false; const mine = []; stack[top++] = s; seen[s] = 1;
      while (top) {
        const c = stack[--top], x = c % nx, z = Math.floor(c / nx) % nz, y = Math.floor(c / layer); size++;
        if (size <= limit) mine.push(c);
        if (!valid[c % layer]) open = true;
        const go = (m) => { if (!seen[m] && !mat[m]) { seen[m] = 1; stack[top++] = m; } };
        if (x > 0) go(c - 1); if (x < nx - 1) go(c + 1); if (z > 0) go(c - nx); if (z < nz - 1) go(c + nx); if (y > 0) go(c - layer); if (y < ny - 1) go(c + layer);
      }
      if (size <= limit && !open) { for (const c of mine) mat[c] = 1; made += size; }
    }
    return made;
  })();

  // ---- the air points ----
  const px = Math.max(1, Math.floor(nx / step)), pz = Math.max(1, Math.floor(nz / step)), py = levels, off = Math.floor(step / 2) + 0.5;
  const total = px * py * pz, index = new Int32Array(total).fill(-1), posOf = (i, j, k) => [(i * step + off) * h, ((j + 0.5) * H) / py, (k * step + off) * h];
  let n = 0;
  for (let j = 0; j < py; j++) for (let k = 0; k < pz; k++) for (let i = 0; i < px; i++) {
    const x = i * step + Math.floor(step / 2), z = k * step + Math.floor(step / 2), y = Math.min(ny - 1, Math.floor(((j + 0.5) * ny) / py));
    if (valid[z * nx + x] && !mat[(y * nz + z) * nx + x]) index[(j * pz + k) * px + i] = n++;
  }
  const where = new Int32Array(n); for (let q = 0; q < total; q++) if (index[q] >= 0) where[index[q]] = q;
  const D = new Float32Array(n * 18), I = new Float32Array(n * 18), F = new Float32Array(total * 18);
  const add = (A, a, wx, wy, wz, r, g, b) => {   // light arriving along direction w (pointing at the source)
    let q = a + (wx > 0 ? 0 : 3), k = Math.abs(wx); A[q] += r * k; A[q + 1] += g * k; A[q + 2] += b * k;
    q = a + 6 + (wy > 0 ? 0 : 3); k = Math.abs(wy); A[q] += r * k; A[q + 1] += g * k; A[q + 2] += b * k;
    q = a + 12 + (wz > 0 ? 0 : 3); k = Math.abs(wz); A[q] += r * k; A[q + 1] += g * k; A[q + 2] += b * k;
  };
  const S = [0, 0, 0];
  const outside = (dy) => {   // what the sky, skyline or ground sends in from this height
    if (dy > 0) { const t = Math.min(1, dy * 1.7); for (let c = 0; c < 3; c++) S[c] = sky.horizon[c] + (sky.zenith[c] - sky.horizon[c]) * t; }
    else { const t = Math.min(1, -dy * 3); for (let c = 0; c < 3; c++) S[c] = sky.horizon[c] * 0.55 * (1 - t) + sky.ground[c] * t; }
  };

  // which windows each spot on the plan can see at all, judged against the walls (they run floor to ceiling): most
  // points see a handful, so this saves nearly all the work below
  const tall = new Uint8Array(nx * nz);
  for (let c = 0; c < nx * nz; c++) { let y = 0; while (y < ny && mat[y * nz * nx + c]) y++; tall[c] = y === ny ? 1 : 0; }
  const open2d = (ax, az, bx, bz) => {
    const dx = bx - ax, dz = bz - az, m = Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / (h * 0.7));
    for (let q = 1; q < m; q++) { const f = q / m, x = Math.floor((ax + dx * f) / h), z = Math.floor((az + dz * f) / h); if (x < 0 || z < 0 || x >= nx || z >= nz || tall[z * nx + x]) return false; }
    return true;
  };
  const seen = new Map();
  function windowsFrom(i, k) {
    const key = k * px + i; if (seen.has(key)) return seen.get(key);
    const x = (i * step + off) * h, z = (k * step + off) * h, out = [];
    for (const p of portals) {
      const inD = (x - p.x) * p.nx + (z - p.z) * p.nz; if (inD < 0.04) continue;
      const far = Math.hypot(p.x + (p.ux * p.len) / 2 - x, p.z + (p.uz * p.len) / 2 - z); if (far > 16) continue;
      const m = Math.max(3, Math.ceil(p.len / 0.25)); let ok = false;
      for (let q = 0; q <= m && !ok; q++) { const s = p.len * (0.02 + 0.96 * (q / m)); ok = open2d(x, z, p.x + p.ux * s + p.nx * 0.02, p.z + p.uz * s + p.nz * 0.02); }
      if (!ok) continue;
      const gap = far > 6 ? 0.6 : far > 2.5 ? 0.4 : 0.27;
      out.push({ p, su: Math.max(1, Math.round(p.len / gap)), sv: Math.max(2, Math.round(p.ht / gap)) });
    }
    seen.set(key, out); return out;
  }

  const lampsSeen = new Map();
  function lampsFrom(i, k) {   // likewise the fittings within reach
    const key = k * px + i; if (lampsSeen.has(key)) return lampsSeen.get(key);
    const x = (i * step + off) * h, z = (k * step + off) * h, out = lights.filter((l) => { const dx = l.x - x, dz = l.z - z; return dx * dx + dz * dz < l.reach * l.reach && open2d(x, z, l.x, l.z); });
    lampsSeen.set(key, out); return out;
  }

  // ---- direct light ----
  function direct(from, to) {
    D.fill(0, from * 18, to * 18);
    for (let id = from; id < to; id++) {
      const q0 = where[id], i = q0 % px, k = Math.floor(q0 / px) % pz, j = Math.floor(q0 / px / pz), a = id * 18, [x, y, z] = posOf(i, j, k);
      for (const { p, su, sv } of windowsFrom(i, k)) {
        // p: corner (x, y, z), along (ux, uz) for len metres, up for ht; (nx, nz) points into the room
        const dA = (p.len * p.ht) / (su * sv);
        for (let u = 0; u < su; u++) for (let v = 0; v < sv; v++) {
          const s = ((u + (v & 1 ? 0.25 : 0.75)) / su) * p.len, sx = p.x + p.ux * s + p.nx * 0.01, sy = p.y + ((v + (u & 1 ? 0.3 : 0.7)) / sv) * p.ht, sz = p.z + p.uz * s + p.nz * 0.01;
          let dx = sx - x, dy = sy - y, dz = sz - z; const r2 = dx * dx + dy * dy + dz * dz, r = Math.sqrt(r2);
          dx /= r; dy /= r; dz /= r;
          const cp = -(dx * p.nx + dz * p.nz);
          if (cp <= 0.02 || !clear(x, y, z, sx, sy, sz)) continue;
          outside(dy);
          const w = Math.min(0.8, (cp * dA) / r2) * 0.86;   // solid angle, times what the glass lets through
          add(D, a, dx, dy, dz, S[0] * w, S[1] * w, S[2] * w);
        }
      }
      for (const l of lampsFrom(i, k)) {
        // a cove shines across the ceiling just above it, so the top layer of points is measured at the ceiling itself
        const yy = l.cove && j === py - 1 ? H - 0.02 : y;
        let dx = l.x - x, dy = l.y - yy, dz = l.z - z; const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 > l.reach * l.reach) continue;
        const r = Math.sqrt(r2) || 1e-3; dx /= r; dy /= r; dz /= r;
        // how strongly it shines this way: a cosine power about its axis (0: all round)
        const c = l.pow ? Math.max(0, -(dx * l.ax + dy * l.ay + dz * l.az)) : 1;
        if (c < 0.02) continue;
        // the strip sits behind a lip: it lights the ceiling, and the walls only by what the ceiling throws back
        const lip = l.cove ? Math.max(0, Math.min(1, (yy - l.y + 0.16) / 0.12)) : 1; if (!lip) continue;
        const edge = 1 - Math.pow(r / l.reach, 4), k2 = lip * (l.pow ? Math.pow(c, l.pow) : 1) * edge * edge / Math.max(r2, l.cove ? 0.12 : 0.05);
        if (k2 * l.max < 0.004 || !clear(x, yy, z, l.x, l.y, l.z)) continue;
        add(D, a, dx, dy, dz, l.r * k2, l.g * k2, l.b * k2);
      }
    }
    return D.slice(from * 18, to * 18);
  }

  // ---- the full grid, with points inside walls and furniture filled from the side each direction faces ----
  const NB = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const known = new Uint8Array(total * 6), T2 = new Float32Array(total * 18);
  // evens out the grid's own pattern: each point mixed with its neighbours on the same level, never through a wall
  function soften(rounds) {
    for (let r = 0; r < rounds; r++) {
      T2.set(F);
      for (let q = 0; q < total; q++) {
        if (index[q] < 0) continue;
        const i = q % px, k = Math.floor(q / px) % pz, s = q * 18; let w = 2;
        const nb = [i > 0 && index[q - 1] >= 0 ? s - 18 : -1, i < px - 1 && index[q + 1] >= 0 ? s + 18 : -1, k > 0 && index[q - px] >= 0 ? s - px * 18 : -1, k < pz - 1 && index[q + px] >= 0 ? s + px * 18 : -1];
        for (const m of nb) if (m >= 0) w++;
        for (let c = 0; c < 18; c++) { let v = T2[s + c] * 2; for (const m of nb) if (m >= 0) v += T2[m + c]; F[s + c] = v / w; }
      }
    }
  }
  // Points caught in a narrow gap (beside or on top of a wardrobe, behind a mirror) are almost black, and the grid would
  // smear that over the wall and ceiling around the gap. They are lifted towards the open air next to them; the gap's own
  // darkness is drawn by the ambient occlusion. Gaps under furniture are left alone: that shade is right.
  const pocket = (() => {
    const out = [], air = (i, j, k) => i >= 0 && j >= 0 && k >= 0 && i < px && j < py && k < pz && index[(j * pz + k) * px + i] >= 0;
    const narrow = (i, j, k, x, y, z) => {   // at most two points of air between solid things on this axis
      let m = 1; for (let s = 1; s <= 2 && air(i + x * s, j + y * s, k + z * s); s++) m++;
      for (let s = 1; s <= 2 && air(i - x * s, j - y * s, k - z * s); s++) m++;
      return m <= 2;
    };
    for (let q = 0; q < total; q++) if (index[q] >= 0) { const i = q % px, k = Math.floor(q / px) % pz, j = Math.floor(q / px / pz); if (narrow(i, j, k, 1, 0, 0) || narrow(i, j, k, 0, 0, 1) || (j > py * 0.6 && narrow(i, j, k, 0, 1, 0))) out.push(q); }
    return out;
  })();
  const shut = new Uint8Array(total);
  function lift() {
    shut.fill(0); for (const q of pocket) shut[q] = 1;
    for (let round = 0; round < 4; round++) {
      const freed = [];
      for (const q of pocket) {
        if (!shut[q]) continue;
        const i = q % px, k = Math.floor(q / px) % pz, j = Math.floor(q / px / pz), nb = [];
        if (i > 0) nb.push(q - 1); if (i < px - 1) nb.push(q + 1); if (k > 0) nb.push(q - px); if (k < pz - 1) nb.push(q + px); if (j > 0) nb.push(q - px * pz); if (j < py - 1) nb.push(q + px * pz);
        const open = nb.filter((m) => index[m] >= 0 && !shut[m]); if (!open.length) continue;
        for (let c = 0; c < 18; c++) { let v = 0; for (const m of open) v += F[m * 18 + c]; F[q * 18 + c] = Math.max(F[q * 18 + c], (v / open.length) * 0.82); }
        freed.push(q);
      }
      for (const q of freed) shut[q] = 0;
      if (!freed.length) break;
    }
  }
  function fill() {
    known.fill(0); F.fill(0);
    for (let q = 0; q < total; q++) {
      const id = index[q]; if (id < 0) continue;
      for (let c = 0; c < 18; c++) F[q * 18 + c] = D[id * 18 + c] + I[id * 18 + c];
      for (let f = 0; f < 6; f++) known[q * 6 + f] = 1;
    }
    lift(); soften(2);
    for (let round = 0; round < 6; round++) {
      const set = [];
      for (let j = 0; j < py; j++) for (let k = 0; k < pz; k++) for (let i = 0; i < px; i++) {
        const q = (j * pz + k) * px + i;
        for (let f = 0; f < 6; f++) {
          if (known[q * 6 + f]) continue;
          const at = (d) => { const a = i + d[0], b = j + d[1], c = k + d[2]; if (a < 0 || b < 0 || c < 0 || a >= px || b >= py || c >= pz) return -1; const r = (b * pz + c) * px + a; return known[r * 6 + f] ? r : -1; };
          let r = at(NB[f]), cnt = 0, s0 = 0, s1 = 0, s2 = 0;   // first the point this direction looks out to: no light from the far side of a wall
          const take = (r) => { const p = r * 18 + f * 3; s0 += F[p]; s1 += F[p + 1]; s2 += F[p + 2]; cnt++; };
          if (r >= 0) take(r);
          else if (round) for (let g = 0; g < 6; g++) { if ((g ^ 1) === f) continue; r = at(NB[g]); if (r >= 0) take(r); }
          if (cnt) set.push(q * 18 + f * 3, s0 / cnt, s1 / cnt, s2 / cnt);
        }
      }
      for (let s = 0; s < set.length; s += 4) { const p = set[s]; F[p] = set[s + 1]; F[p + 1] = set[s + 2]; F[p + 2] = set[s + 3]; known[p / 3] = 1; }
      if (!set.length) break;
    }
  }
  function volume() {
    const data = new Uint16Array(px * pz * py * 6 * 4);
    for (let f = 0; f < 6; f++) for (let q = 0; q < total; q++) {
      const d = (f * total + q) * 4, s = q * 18 + f * 3;
      data[d] = half(F[s]); data[d + 1] = half(F[s + 1]); data[d + 2] = half(F[s + 2]); data[d + 3] = 0x3c00;
    }
    return { type: "volume", data, dims: [px, py, pz], org: [off * h, H / py / 2, off * h], step: [step * h, H / py, step * h], points: n };
  }

  // ---- bounces ----
  const lit = new Uint8Array(mat.length), litFlat = new Uint8Array(nx * nz * 2);
  function sunAt(x, y, z, ax, ay, az) {   // is this voxel's face in the sun? (worked out once per voxel and side)
    const flat = hitCell < 0, key = flat ? (-1 - hitCell) + (ay < 0 ? nx * nz : 0) : hitCell, A = flat ? litFlat : lit, sh = flat ? 0 : hitAxis * 2;
    const v = (A[key] >> sh) & 3;
    if (v) return v === 1;
    const keep = [hitPal, hitAxis, hitX, hitY, hitZ, hitCell, throughGlass];
    const yes = !trace(x + ax * 0.01, y + ay * 0.01, z + az * 0.01, sun[0], sun[1], sun[2], 1e9, false);
    [hitPal, hitAxis, hitX, hitY, hitZ, hitCell, throughGlass] = keep;
    A[key] |= (yes ? 1 : 2) << sh;
    return yes;
  }
  function bounce(from, to, seed, weight, rays) {
    const dirs = new Float32Array(rays * 3), g = Math.PI * (3 - Math.sqrt(5)), w = ((4 * Math.PI) / rays);
    // evenly spread directions, turned differently each pass; every point uses the same set, so there is no grain
    const s1 = seed * 0.754877666 % 1, s2 = seed * 0.569840291 % 1;
    for (let i = 0; i < rays; i++) { const y = 1 - (2 * (i + s1)) / rays, r = Math.sqrt(Math.max(0, 1 - y * y)), a = g * i + s2 * 6.2831853; dirs[i * 3] = Math.cos(a) * r; dirs[i * 3 + 1] = y; dirs[i * 3 + 2] = Math.sin(a) * r; }
    const acc = new Float32Array(18), cubeStep = step * h;
    for (let id = from; id < to; id++) {
      const q0 = where[id], [x, y, z] = posOf(q0 % px, Math.floor(q0 / px / pz), Math.floor(q0 / px) % pz);
      acc.fill(0);
      for (let d = 0; d < rays; d++) {
        const dx = dirs[d * 3], dy = dirs[d * 3 + 1], dz = dirs[d * 3 + 2];
        let r, gg, b;
        if (trace(x, y, z, dx, dy, dz, 1e9, true)) {
          const ax = hitAxis === 0 ? (dx > 0 ? -1 : 1) : 0, ay = hitAxis === 1 ? (dy > 0 ? -1 : 1) : 0, az = hitAxis === 2 ? (dz > 0 ? -1 : 1) : 0;
          const qx = Math.max(0, Math.min(px - 1, Math.round((hitX + ax * cubeStep * 0.5) / cubeStep - off / step)));
          const qz = Math.max(0, Math.min(pz - 1, Math.round((hitZ + az * cubeStep * 0.5) / cubeStep - off / step)));
          const qy = Math.max(0, Math.min(py - 1, Math.floor(((hitY + ay * 0.06) / H) * py)));
          const f = hitAxis * 2 + (ax + ay + az > 0 ? 0 : 1), s = ((qy * pz + qz) * px + qx) * 18 + f * 3, p = hitPal * 3;
          r = F[s] * 0.31831; gg = F[s + 1] * 0.31831; b = F[s + 2] * 0.31831;
          const cs = ax * sun[0] + ay * sun[1] + az * sun[2];
          if (cs > 0 && sunAt(hitX, hitY, hitZ, ax, ay, az)) { r += sunCol[0] * cs; gg += sunCol[1] * cs; b += sunCol[2] * cs; }
          r *= pal[p]; gg *= pal[p + 1]; b *= pal[p + 2];
        } else if (throughGlass) continue;   // daylight through windows is counted in the direct pass
        else { outside(dy); r = S[0]; gg = S[1]; b = S[2]; }
        add(acc, 0, dx, dy, dz, r * w, gg * w, b * w);
      }
      const a = id * 18;
      for (let c = 0; c < 18; c++) I[a + c] += (acc[c] - I[a + c]) * weight;
    }
    return I.slice(from * 18, to * 18);
  }
  function merge(kind, parts) { const A = kind === "direct" ? D : I; for (const { from, part } of parts) A.set(part, from * 18); fill(); }
  return { points: n, sealed, direct, bounce, merge, volume };
}
