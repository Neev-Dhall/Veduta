/* Walking from one place in the flat to another, for "go to this room" and the viewpoint buttons.
   T.Route.find  a way through the doorways and round the furniture, kept away from walls and smoothed
   T.Route.trip  the walk along it: turn to face the way, set off, slow for corners, arrive looking the right way */
(function () {
  const T = window.Tour;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const ease = (k) => { k = Math.max(0, Math.min(1, k)); return k * k * (3 - 2 * k); };

  // kind(i, j): what a plan cell is: 0 wall or nothing, 1 floor under furniture, 2 clear floor
  function find({ gw, gh, cell, kind, from, to }) {
    for (const k of cell < 0.07 ? [2, 1] : [1]) { const p = search(gw, gh, cell, kind, from, to, k); if (p) return p; }
    return null;
  }

  function search(gw, gh, cell, kind, from, to, k) {
    const w = Math.ceil(gw / k), h = Math.ceil(gh / k), g = cell * k, n = w * h, far = 1e9;
    const type = new Uint8Array(n), wall = new Float32Array(n), stuff = new Float32Array(n);   // metres to the nearest wall, and to the nearest furniture
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      let t = 2;
      for (let b = 0; b < k && t; b++) for (let a = 0; a < k && t; a++) { const x = i * k + a, y = j * k + b; t = Math.min(t, x < gw && y < gh ? kind(x, y) : 0); }
      type[j * w + i] = t; wall[j * w + i] = t ? far : 0; stuff[j * w + i] = t === 1 ? 0 : far;
    }
    const near = (q, m, d) => { if (wall[m] + d < wall[q]) wall[q] = wall[m] + d; if (stuff[m] + d < stuff[q]) stuff[q] = stuff[m] + d; }, o = g, d = g * Math.SQRT2;
    for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) { const q = j * w + i; near(q, q - 1, o); near(q, q - w, o); near(q, q - w - 1, d); near(q, q - w + 1, d); }
    for (let j = h - 2; j > 0; j--) for (let i = w - 2; i > 0; i--) { const q = j * w + i; near(q, q + 1, o); near(q, q + w, o); near(q, q + w + 1, d); near(q, q + w - 1, d); }

    const at = (p) => Math.max(0, Math.min(h - 1, Math.floor(p.z / g))) * w + Math.max(0, Math.min(w - 1, Math.floor(p.x / g)));
    const stand = (p) => {   // the nearest floor to a point that may touch a wall
      const c = at(p); if (type[c]) return c;
      let best = -1, bd = far; const r = Math.ceil(0.6 / g), ci = c % w, cj = Math.floor(c / w);
      for (let j = Math.max(0, cj - r); j <= Math.min(h - 1, cj + r); j++) for (let i = Math.max(0, ci - r); i <= Math.min(w - 1, ci + r); i++) {
        const e = Math.hypot(i - ci, j - cj); if (type[j * w + i] && e < bd) { bd = e; best = j * w + i; }
      }
      return best;
    };
    const a = stand(from), b = stand(to); if (a < 0 || b < 0) return null;
    // walking through furniture is a last resort; walls get a wide berth, furniture less (at eye height you look over most of it)
    const cost = (q) => (wall[q] < 0.2 ? 9 : wall[q] < 0.35 ? 3 : wall[q] < 0.6 ? 1.3 : 1) + (type[q] === 1 ? 15 : stuff[q] < 0.2 ? 0.8 : 0);
    const dist = new Float32Array(n).fill(far), prev = new Int32Array(n).fill(-1), done = new Uint8Array(n), bi = b % w, bj = Math.floor(b / w);
    const heap = [], key = []; let size = 0;
    const push = (q, f) => { let i = size++; while (i) { const p = (i - 1) >> 1; if (key[p] <= f) break; heap[i] = heap[p]; key[i] = key[p]; i = p; } heap[i] = q; key[i] = f; };
    const pop = () => { const top = heap[0], q = heap[--size], f = key[size]; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= size) break; if (c + 1 < size && key[c + 1] < key[c]) c++; if (key[c] >= f) break; heap[i] = heap[c]; key[i] = key[c]; i = c; } heap[i] = q; key[i] = f; return top; };
    const guess = (q) => { const x = Math.abs((q % w) - bi), y = Math.abs(Math.floor(q / w) - bj); return (Math.max(x, y) + 0.4142 * Math.min(x, y)) * g; };
    dist[a] = 0; push(a, guess(a));
    while (size) {
      const q = pop(); if (q === b) break; if (done[q]) continue; done[q] = 1;
      const i = q % w, j = Math.floor(q / w);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if ((!di && !dj) || i + di < 0 || j + dj < 0 || i + di >= w || j + dj >= h) continue;
        const m = q + dj * w + di; if (done[m] || !type[m] || (di && dj && (!type[q + di] || !type[q + dj * w]))) continue;
        const c = dist[q] + (di && dj ? d : o) * cost(m); if (c < dist[m]) { dist[m] = c; prev[m] = q; push(m, c + guess(m)); }
      }
    }
    if (a !== b && prev[b] < 0) return null;

    let pts = []; for (let q = b; q >= 0; q = prev[q]) pts.push({ x: ((q % w) + 0.5) * g, z: (Math.floor(q / w) + 0.5) * g });
    pts.reverse(); pts[0] = { x: from.x, z: from.z }; if (pts.length < 2) pts.push(null); pts[pts.length - 1] = { x: to.x, z: to.z };
    // take the corners out of it, never moving closer to anything than a shoulder's width (or than it already was)
    const least = pts.map((p) => Math.min(wall[at(p)], 0.35)), under = pts.map((p) => type[at(p)]);
    for (let pass = 0; pass < 160; pass++) for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i], m = { x: p.x + ((pts[i - 1].x + pts[i + 1].x) / 2 - p.x) * 0.8, z: p.z + ((pts[i - 1].z + pts[i + 1].z) / 2 - p.z) * 0.8 }, q = at(m);
      const clear = (e) => { const steps = Math.max(8, Math.ceil(Math.hypot(e.x - m.x, e.z - m.z) / (g * 0.1))); for (let c = 1; c < steps; c++) if (!type[at({ x: m.x + ((e.x - m.x) * c) / steps, z: m.z + ((e.z - m.z) * c) / steps })]) return false; return true; };
      if (type[q] >= under[i] && wall[q] >= least[i] && clear(pts[i - 1]) && clear(pts[i + 1])) pts[i] = m;
    }
    return pts;
  }

  // start and end: { yaw, pitch }. step(seconds) gives where you are now: { x, z, yaw, pitch, done }
  function trip(pts, start, end) {
    const len = [0]; for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    const L = len[len.length - 1]; let seg = 0;
    const point = (s, hint) => { let i = hint; s = Math.max(0, Math.min(L, s)); while (i < len.length - 2 && len[i + 1] < s) i++; const t = (s - len[i]) / Math.max(1e-6, len[i + 1] - len[i]); return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, z: pts[i].z + (pts[i + 1].z - pts[i].z) * t, i }; };
    const facing = L > 2.5;   // for a step or two, just drift across while turning
    const top = Math.max(1.2, Math.min(6.5, L / 1.8)), acc = top / 0.5, turnIn = Math.min(2.6, L * 0.45);
    let s = 0, v = 0, yaw = start.yaw, spin = 0, pitch = start.pitch, tilt = 0, time = 0;
    const move = (dt) => {
      const rem = L - s, here = point(s, seg); seg = here.i;
      const w = facing ? ease(1 - rem / turnIn) : 1; let want = end.yaw, off = 0;
      if (w < 1) { const p = point(s + 0.6 + v * 0.3, seg), dir = Math.atan2(here.x - p.x, here.z - p.z); off = wrap(dir - yaw); want = dir + wrap(end.yaw - dir) * w; }
      const e = wrap(want - yaw), k = 6;
      spin += (k * k * e - 2 * k * spin) * dt; spin = Math.max(-2.9, Math.min(2.9, spin)); yaw += spin * dt;
      const pe = (w < 1 ? -0.04 + (end.pitch + 0.04) * w : end.pitch) - pitch; tilt += (16 * pe - 8 * tilt) * dt; pitch += tilt * dt;
      const along = 0.08 + 0.92 * Math.pow(Math.max(0, Math.cos(off * (1 - w))), 2);   // turn first, then go; ease off round corners
      const goal = Math.min(top * along, Math.sqrt(2 * acc * 0.55 * Math.max(0, rem)) + 0.03);
      v += Math.max(-acc * 3 * dt, Math.min(acc * dt, goal - v)); s = Math.min(L, s + v * dt); time += dt;
      return L - s < 0.004 && Math.abs(wrap(end.yaw - yaw)) < 0.004 && Math.abs(spin) < 0.02;
    };
    return {
      length: L, get time() { return time; },
      step(dt) {
        let done = false; for (let t = Math.min(dt, 0.25); t > 0 && !done; t -= 1 / 120) done = move(Math.min(t, 1 / 120));
        if (time > 14) done = true;
        const p = done ? pts[pts.length - 1] : point(s, seg);
        return { x: p.x, z: p.z, yaw: done ? end.yaw : yaw, pitch: done ? end.pitch : pitch, speed: v, done };
      },
    };
  }
  T.Route = { find, trip };
})();
