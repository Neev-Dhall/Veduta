/* What you see out of the windows when there is no Street View (and what Street View is projected onto when there is):
   the buildings that really stand around the property, at their real heights, from building.js, with streets, parks
   and trees; or, without an address, a plausible street of terraced houses.

   Everything is placed around the flat at the height of its floor, so a seventh-floor flat looks over the roofs and
   a ground-floor one looks at the houses opposite. */
(function () {
  const T = window.Tour;
  const hash = (a, b) => { let h = (a * 374761393 + b * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
  const area = (p) => { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] - p[i][0]) * (p[j][1] + p[i][1]); return a / 2; };

  // ---- facades: four bays by four storeys, repeating; each window drawn slightly differently ----
  const BAY = 2.9;
  const STYLES = {
    stucco: { wall: "#e9e3d6", mortar: null, trim: "#f6f2e8", frame: "#f3f1ec", win: [0.42, 0.62], sash: true, cornice: true },
    stock: { wall: "#a98e6a", mortar: "#cbb994", trim: "#e8e0cf", frame: "#f1eee6", win: [0.40, 0.60], sash: true, arch: "#b5653f" },
    red: { wall: "#96543d", mortar: "#c3a58d", trim: "#e6ddca", frame: "#f1eee6", win: [0.42, 0.60], sash: true },
    stone: { wall: "#d6cdb8", mortar: "#beb49e", trim: "#e4dccb", frame: "#4b4d4c", win: [0.48, 0.66], sash: false, cornice: true, blocks: true },
    modern: { wall: "#b3a48e", mortar: "#c9bda9", trim: "#8b8175", frame: "#3b3d3f", win: [0.62, 0.72], sash: false },
    glass: { wall: "#77828a", mortar: null, trim: "#5d666d", frame: "#4d565d", win: [0.94, 0.80], sash: false },
  };
  const FACADE_CACHE = new Map();
  function facade(name, S) {
    const key = name + ":" + S;
    if (FACADE_CACHE.has(key)) return FACADE_CACHE.get(key);
    const s = STYLES[name], c = document.createElement("canvas"); c.width = c.height = S; const g = c.getContext("2d"), n = 4, w = S / n, seed = name.length * 31 + name.charCodeAt(0);
    g.fillStyle = s.wall; g.fillRect(0, 0, S, S);
    const im = g.getImageData(0, 0, S, S), d = im.data;
    // brick courses (75 mm) or stone blocks, with each brick its own shade
    const course = s.blocks ? 0.33 : 0.075, len = s.blocks ? 0.7 : 0.225, pxm = S / (n * BAY), pym = S / (n * 3.1), mor = s.mortar ? [1, 3, 5].map((i) => parseInt(s.mortar.substr(i, 2), 16)) : null;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const o = (y * S + x) * 4; let k = 1 + (hash(x, y) - 0.5) * 0.06;
      if (mor) {
        const v = y / pym / course, row = Math.floor(v), u = x / pxm / len + (row % 2) * 0.5, fx = u % 1, fy = v % 1;
        k *= (s.blocks ? 0.95 : 0.84) + (s.blocks ? 0.1 : 0.32) * hash(Math.floor(u) + seed, row);
        if (fy < (s.blocks ? 0.03 : 0.16) || fx < (s.blocks ? 0.015 : 0.05)) { d[o] = mor[0]; d[o + 1] = mor[1]; d[o + 2] = mor[2]; k = 0.94; }
      }
      k *= 0.96 + 0.05 * Math.sin(x * 0.013 + Math.sin(y * 0.02) * 2) ;   // weathering
      d[o] *= k; d[o + 1] *= k; d[o + 2] *= k;
    }
    g.putImageData(im, 0, 0);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const ww = s.win[0] * w, wh = s.win[1] * w, x = i * w + (w - ww) / 2, y = j * w + w * 0.17, r = hash(i + seed, j * 7), q = hash(i * 5, j + seed);
      if (s.trim && name !== "glass") { g.fillStyle = "rgba(0,0,0,.22)"; g.fillRect(x - w * 0.01, y + wh, ww + w * 0.05, w * 0.035); g.fillStyle = s.trim; g.fillRect(x - w * 0.025, y + wh - w * 0.004, ww + w * 0.05, w * 0.026); if (s.sash && !s.arch) { g.fillRect(x - w * 0.028, y - w * 0.035, ww + w * 0.056, w * 0.035); g.fillRect(x - w * 0.028, y, w * 0.028, wh); g.fillRect(x + ww, y, w * 0.028, wh); } }
      if (s.arch) { g.fillStyle = s.arch; g.fillRect(x - w * 0.02, y - w * 0.05, ww + w * 0.04, w * 0.05); }
      g.fillStyle = "#23262a"; g.fillRect(x, y, ww, wh);   // reveal
      const gx = x + w * 0.012, gy = y + w * 0.018, gw = ww - w * 0.024, gh = wh - w * 0.026;
      // glass: sky reflected at the top, dim room below, sometimes a blind or curtains
      const gr = g.createLinearGradient(0, gy, gw * 0.3, gy + gh); const gl = name === "glass"; gr.addColorStop(0, r > 0.5 ? "#b9cbd9" : gl ? "#a5b8c6" : "#8b9dac"); gr.addColorStop(0.45, gl ? "#8ea2b1" : r > 0.3 ? "#5f6f7c" : "#46525c"); gr.addColorStop(1, gl ? "#6b7c89" : "#2b3239"); g.fillStyle = gr; g.fillRect(gx, gy, gw, gh);
      if (q > 0.62) { g.fillStyle = `rgba(238,232,220,${0.55 + r * 0.3})`; g.fillRect(gx, gy, gw, gh * (0.18 + 0.5 * r)); }
      else if (q > 0.36) { g.fillStyle = `rgba(226,216,200,${0.35 + r * 0.3})`; g.fillRect(gx, gy, gw * 0.2, gh); g.fillRect(gx + gw * 0.8, gy, gw * 0.2, gh); }
      if (r > 0.9) { g.fillStyle = "rgba(255,214,150,.5)"; g.fillRect(gx, gy + gh * 0.35, gw, gh * 0.65); }
      g.fillStyle = s.frame; const f = Math.max(1, w * 0.014);
      g.fillRect(x, y, ww, f * 1.4); g.fillRect(x, y + wh - f * 1.6, ww, f * 1.6); g.fillRect(x, y, f * 1.4, wh); g.fillRect(x + ww - f * 1.4, y, f * 1.4, wh);
      if (s.sash) { g.fillRect(x, y + wh * 0.48, ww, f * 1.7); g.fillRect(x + ww / 2 - f * 0.4, y, f * 0.8, wh); } else { g.fillRect(x + ww / 2 - f / 2, y, f, wh); if (name === "glass") g.fillRect(x, y + wh * 0.8, ww, f); }
      g.fillStyle = "rgba(0,0,0,.28)"; g.fillRect(x + f, y + f, ww - 2 * f, w * 0.02);   // shade under the head
    }
    if (s.cornice) for (let j = 0; j < n; j += 2) { g.fillStyle = "rgba(255,255,255,.35)"; g.fillRect(0, j * w, S, w * 0.03); g.fillStyle = "rgba(0,0,0,.18)"; g.fillRect(0, j * w + w * 0.03, S, w * 0.012); }
    FACADE_CACHE.set(key, c);
    return c;
  }
  const styleOf = (b, k) => {
    const m = `${b.mat} ${b.kind}`;
    if (/glass/.test(m) || (/office|commercial/.test(b.kind || "") && b.h > 26 && k > 0.45)) return "glass";
    if (/brick/.test(b.mat || "")) return k > 0.5 ? "red" : "stock";
    if (/house|terrace|semi|detached/.test(b.kind || "")) return k < 0.55 ? "stock" : k < 0.8 ? "red" : "stucco";
    if (b.h > 30) return k < 0.45 ? "modern" : k < 0.75 ? "stone" : "glass";
    return k < 0.3 ? "stucco" : k < 0.52 ? "stone" : k < 0.74 ? "stock" : k < 0.9 ? "red" : "modern";
  };

  // a street of terraced houses for flats with no address: fronts opposite and alongside, gardens and more houses behind
  function invented(W, D, elev) {
    const out = { buildings: [], greens: [], water: [], roads: [], trees: [] }, tall = Math.max(2, Math.min(9, Math.round(elev / 3.1) + 1));
    const row = (z0, dir, x0, n, kind) => { let x = x0; for (let i = 0; i < n; i++) { const w = 5.4 + hash(i, Math.round(z0)) * 1.4, d = 9 + hash(i, 3) * 1.5, st = kind === "flats" ? tall + (hash(i, 9) > 0.6 ? 1 : 0) : hash(Math.floor(i / 4), Math.round(z0) + 2) > 0.5 ? 3 : 2; if (i % 9 === 8) { x += 4; continue; } out.buildings.push({ p: [[x, z0], [x + w, z0], [x + w, z0 + dir * d], [x, z0 + dir * d]], h: st * 3.1 + 1.2, n: st, kind: kind === "flats" ? "apartments" : "terrace", low: 0, block: Math.floor(i / 9) + Math.round(z0) }); x += w; } };
    const fr = D / 2 + 17, bk = -D / 2 - 26;   // fronts across the street; backs across the gardens (metres north of the flat)
    row(fr, 1, -95, 34, elev > 14 ? "flats" : "terrace"); row(fr + 34, 1, -110, 36, "terrace"); row(fr + 62, 1, -120, 40, "terrace");
    row(bk, -1, -95, 34, "terrace"); row(bk - 34, -1, -110, 38, "terrace"); row(bk - 70, -1, -120, 40, "terrace");
    for (const sd of [-1, 1]) for (let i = 0; i < 7; i++) { const w = 6, x = sd < 0 ? -W / 2 - 1.5 - (i + 1) * w : W / 2 + 1.5 + i * w; if (elev < 14 || i > 1) out.buildings.push({ p: [[x, D / 2 - 0.5], [x + w, D / 2 - 0.5], [x + w, D / 2 - 10], [x, D / 2 - 10]], h: 3 * 3.1 + 1.2, n: 3, kind: "terrace", low: 0, block: sd }); }
    out.roads.push({ p: [[-260, D / 2 + 9], [260, D / 2 + 9]], w: 7 }, { p: [[-260, fr + 30], [260, fr + 30]], w: 6 });
    out.greens.push({ p: [[-130, -D / 2 - 2], [130, -D / 2 - 2], [130, bk + 1], [-130, bk + 1]], trees: true });
    for (let i = -8; i <= 8; i++) out.trees.push([i * 11 + hash(i + 20, 1) * 3, D / 2 + 13.2]);
    return out;
  }

  T.Outside = {
    invented,
    // o: { THREE, scene, W, D, elev (floor height above the street), north, data (building.js info), hdr, time, still }
    build(o) {
      const { THREE, W, D, elev, hdr, coarse } = o;
      const lin = (hex) => new THREE.Color(hex).convertSRGBToLinear();
      const real = !!(o.data && o.data.buildings && o.data.buildings.length), data = real ? o.data : invented(W, D, elev);
      const group = new THREE.Group(), GY = -Math.max(0.15, elev);
      const N = ((real ? o.north : 0) * Math.PI) / 180, cN = Math.cos(N), sN = Math.sin(N);
      const at = ([e, n]) => [W / 2 + e * cN - n * sN, D / 2 - e * sN - n * cN];   // metres east, north -> the walk's x, z
      const clear = Math.hypot(W, D) / 2;
      const own = (p) => {   // would this one stand in the flat itself?
        const lo = [1e9, 1e9], hi = [-1e9, -1e9]; p.forEach(([x, z]) => { lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], z); hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], z); });
        return hi[0] > 0.8 && lo[0] < W - 0.8 && hi[1] > 0.8 && lo[1] < D - 0.8;
      };

      // ---- walls and roofs, merged per facade ----
      const sets = {}, roofs = { pos: [], nor: [], col: [], uv: [] }, stacks = [], pots = [];
      const put = (S, tri) => { for (const [p, n, u, c] of tri) { S.pos.push(...p); S.nor.push(...n); S.uv.push(...u); S.col.push(...c); } };
      const list = data.buildings.map((b, i) => ({ b, p: b.p.map(at), i })).filter((q) => q.p.length >= 3 && !own(q.p));
      for (const { b, p, i } of list) {
        const k = b.block !== undefined ? hash(b.block, 41) : hash(Math.round(b.p[0][0] * 3) + 7, Math.round(b.p[0][1] * 3)), name = styleOf(b, k), S = (sets[name] ||= { pos: [], nor: [], col: [], uv: [] });
        const sign = area(p) > 0 ? 1 : -1, y0 = GY + (b.low || 0), A = Math.abs(area(p)), shade = 0.86 + hash(i, 5) * 0.2, tint = [shade * (0.98 + hash(i, 6) * 0.05), shade, shade * (0.95 + hash(i, 7) * 0.07)];
        const small = A < 260 && b.h < 15, pitched = small && /house|terrace|semi|detached|bungalow/.test(b.kind || "") && p.length <= 8 && hash(i, 8) > (real ? 0.35 : 0.15);
        const rise = pitched ? Math.min(2.6, b.h * 0.28) : 0, wallH = b.h - (b.low || 0) - rise, st = Math.max(1, b.n ? Math.round((wallH / 3.1 + b.n) / 2) : Math.round(wallH / 3.1));
        for (let a = 0; a < p.length; a++) {
          const q = p[a], r = p[(a + 1) % p.length], dx = r[0] - q[0], dz = r[1] - q[1], l = Math.hypot(dx, dz); if (l < 0.15) continue;
          const nx = (dz / l) * sign, nz = (-dx / l) * sign, bays = Math.max(l < 1.6 ? 0.02 : 1, Math.round(l / BAY)), u0 = Math.floor(hash(i, a) * 4) / 4, v0 = Math.floor(hash(a, i) * 4) / 4, u1 = u0 + bays / 4, v1 = v0 + st / 4;
          const c0 = tint.map((v) => v * 0.82), A0 = [q[0], y0, q[1]], B0 = [r[0], y0, r[1]], C0 = [r[0], y0 + wallH, r[1]], D0 = [q[0], y0 + wallH, q[1]], nn = [nx, 0, nz];
          const f = sign > 0 ? [[A0, u0, v0, c0], [B0, u1, v0, c0], [C0, u1, v1, tint], [A0, u0, v0, c0], [C0, u1, v1, tint], [D0, u0, v1, tint]] : [[B0, u1, v0, c0], [A0, u0, v0, c0], [D0, u0, v1, tint], [B0, u1, v0, c0], [D0, u0, v1, tint], [C0, u1, v1, tint]];
          put(S, f.map(([v, u, w, c]) => [v, nn, [u, w], c]));
        }
        const slate = k < 0.6 ? [0.10, 0.105, 0.115] : [0.16, 0.085, 0.06], lead = [0.17 + hash(i, 12) * 0.12, 0.17 + hash(i, 12) * 0.12, 0.165 + hash(i, 12) * 0.11], top = y0 + wallH;
        if (pitched) {   // ridge along the longer way, ends hipped or gabled
          let L = 0, ang = 0; p.forEach((q, a) => { const r = p[(a + 1) % p.length], l = Math.hypot(r[0] - q[0], r[1] - q[1]); if (l > L) { L = l; ang = Math.atan2(r[1] - q[1], r[0] - q[0]); } });
          const ux = Math.cos(ang), uz = Math.sin(ang), pr = p.map(([x, z]) => [x * ux + z * uz, -x * uz + z * ux]), a0 = Math.min(...pr.map((v) => v[0])), a1 = Math.max(...pr.map((v) => v[0])), b0 = Math.min(...pr.map((v) => v[1])), b1 = Math.max(...pr.map((v) => v[1]));
          const along = b.block !== undefined || a1 - a0 >= b1 - b0, W3 = (s, t, y) => [s * ux - t * uz, y, s * uz + t * ux], over = 0.25, party = b.block !== undefined;
          const [s0, s1, t0, t1, mk] = along && !party ? [a0, a1, b0 - over, b1 + over, (s, t, y) => W3(s, t, y)] : [b0, b1, a0 - (party ? 0 : over), a1 + (party ? 0 : over), (s, t, y) => W3(t, s, y)];
          const run = party ? [[a0, a1], [b0 - over, b1 + over]] : null, P0 = run ? (s, t, y) => W3(s, t, y) : mk, [e0, e1, f0, f1] = run ? [run[0][0], run[0][1], run[1][0], run[1][1]] : [s0, s1, t0, t1], mid = (f0 + f1) / 2, hip = party ? 0 : hash(i, 14) > 0.5 ? (f1 - f0) * 0.4 : 0, R0 = P0(e0 + hip, mid, top + rise), R1 = P0(e1 - hip, mid, top + rise), c00 = P0(e0, f0, top), c10 = P0(e1, f0, top), c11 = P0(e1, f1, top), c01 = P0(e0, f1, top);
          const tri = (a, b2, c) => { const v1 = new THREE.Vector3(...b2).sub(new THREE.Vector3(...a)), v2 = new THREE.Vector3(...c).sub(new THREE.Vector3(...a)), n = v1.cross(v2).normalize(); if (n.y < 0) { n.negate(); [b2, c] = [c, b2]; } put(roofs, [a, b2, c].map((v) => [v, [n.x, n.y, n.z], [v[0], v[2]], slate])); };
          tri(c00, c10, R1); tri(c00, R1, R0); tri(c01, R0, R1); tri(c01, R1, c11); tri(c00, R0, c01); tri(c10, c11, R1);
        } else {
          let faces = []; try { faces = THREE.ShapeUtils.triangulateShape(p.map(([x, z]) => new THREE.Vector2(x, z)), []); } catch (e) { /* an odd outline: no roof */ }
          for (const f of faces) { const v = f.map((q) => [p[q][0], top - 0.35, p[q][1]]), cr = (v[1][0] - v[0][0]) * (v[2][2] - v[0][2]) - (v[1][2] - v[0][2]) * (v[2][0] - v[0][0]); if (cr > 0) v.reverse(); put(roofs, v.map((q) => [q, [0, 1, 0], [q[0], q[2]], lead])); }
          // plant and lift housings on bigger roofs
          if (A > 350 && b.h > 14) { const c = p.reduce((s, v) => [s[0] + v[0] / p.length, s[1] + v[1] / p.length], [0, 0]), w = Math.min(9, Math.sqrt(A) * 0.3); stacks.push([c[0], top + 0.9, c[1], w, 2.4, w * 0.7, 0, -0.26]); }
        }
        if (small && A > 34 && b.h > 5.5) {   // a chimney on the party wall, with its pots
          const q = p[0], r = p[1], c = p.reduce((s, v) => [s[0] + v[0] / p.length, s[1] + v[1] / p.length], [0, 0]), l = Math.hypot(r[0] - q[0], r[1] - q[1]) || 1, x = c[0] + (q[0] - c[0]) * 0.55, z = c[1] + (q[1] - c[1]) * 0.35, a = Math.atan2(r[1] - q[1], r[0] - q[0]);
          stacks.push([x, top + rise * 0.6 + 0.75, z, 0.55, 1.9 + rise * 0.5, 1.5, -a, 0.3]);
          for (let t = 0; t < 4; t++) pots.push([x + Math.sin(-a) * (t - 1.5) * 0.33, top + rise * 0.85 + 1.9, z + Math.cos(-a) * (t - 1.5) * 0.33]);
        }
      }
      const mesh = (S, mat) => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(S.pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(S.nor, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(S.uv, 2)); g.setAttribute("color", new THREE.Float32BufferAttribute(S.col, 3)); const m = new THREE.Mesh(g, mat); m.userData.solid = true; group.add(m); return m; };
      const aniso = 8, outMat = (opts) => { const m = new THREE.MeshLambertMaterial(opts); m.userData.outside = true; return m; };
      Object.entries(sets).forEach(([name, S]) => { const t = new THREE.CanvasTexture(facade(name, 512)); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.encoding = THREE.sRGBEncoding; t.anisotropy = aniso; mesh(S, outMat({ map: t, vertexColors: true })); });
      if (roofs.pos.length) mesh(roofs, outMat({ vertexColors: true, side: THREE.DoubleSide }));
      const m4 = new THREE.Matrix4(), qt = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
      if (stacks.length) { const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), outMat({ color: 0xffffff }), stacks.length), c = new THREE.Color(); stacks.forEach(([x, y, z, w, h, d, a, k], i) => { m4.compose(new THREE.Vector3(x, y, z), qt.setFromAxisAngle(up, a), new THREE.Vector3(w, h, d)); im.setMatrixAt(i, m4); im.setColorAt(i, k < 0 ? c.setRGB(-k, -k, -k * 0.98) : c.setRGB(k * 1.05, k * 0.85, k * 0.66)); }); group.add(im); }
      if (pots.length) { const im = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.13, 0.5, 7), outMat({ color: lin("#a8644a") }), pots.length); pots.forEach((v, i) => { m4.makeTranslation(...v); im.setMatrixAt(i, m4); }); group.add(im); }

      // ---- ground: a painted map of streets, pavements, gardens and parks ----
      const lines = data.roads.filter((r) => r.p.length > 1);
      const paint = (SPAN, S, fine) => {
      const gKey = `g:${W.toFixed(1)}:${D.toFixed(1)}:${SPAN}:${S}:${fine ? 1 : 0}:${list.length}:${real ? 1 : 0}:${o.north || 0}`;
      let cv = FACADE_CACHE.get(gKey);
      if (cv) { const gt = new THREE.CanvasTexture(cv); gt.encoding = THREE.sRGBEncoding; gt.anisotropy = 16; return gt; }
      cv = document.createElement("canvas"); cv.width = cv.height = S; const g = cv.getContext("2d"), px = ([x, z]) => [((x - W / 2) / SPAN + 0.5) * S, ((z - D / 2) / SPAN + 0.5) * S], k = S / SPAN;
      g.fillStyle = "#7d8069"; g.fillRect(0, 0, S, S);
      const path = (p) => { g.beginPath(); p.forEach((q, i) => (i ? g.lineTo(...px(q)) : g.moveTo(...px(q)))); };
      list.forEach(({ p }) => { path(p); g.closePath(); g.fillStyle = "#8f8b82"; g.strokeStyle = "#8f8b82"; g.lineWidth = 5 * k; g.lineJoin = "round"; g.stroke(); g.fill(); });
      data.greens.forEach((q) => { path(q.p.map(at)); g.closePath(); g.fillStyle = "#66774a"; g.fill(); });
      data.water.forEach((p) => { path(p.map(at)); g.closePath(); g.fillStyle = "#5e7078"; g.fill(); });
      g.lineCap = "round"; g.lineJoin = "round";
      lines.forEach((r) => { path(r.p.map(at)); g.strokeStyle = r.foot ? "#a29a8a" : "#a5a199"; g.lineWidth = (r.foot ? r.w : r.w + 4.6) * k; g.stroke(); });
      lines.filter((r) => !r.foot).forEach((r) => { path(r.p.map(at)); g.strokeStyle = "#55565a"; g.lineWidth = r.w * k; g.stroke(); });
      lines.filter((r) => !r.foot && r.w >= 6.5).forEach((r) => { path(r.p.map(at)); g.strokeStyle = "rgba(235,232,222,.75)"; g.lineWidth = Math.max(0.8, 0.14 * k); g.setLineDash([2.4 * k, 3.6 * k]); g.stroke(); g.setLineDash([]); });
      const im = g.getImageData(0, 0, S, S), d = im.data;
      if (!fine) for (let i = 0; i < S * S; i++) { const v = 1 + (hash(i, 9) - 0.5) * 0.14; d[i * 4] *= v; d[i * 4 + 1] *= v; d[i * 4 + 2] *= v; }
      else {
        // close to the flat a pixel is a few centimetres: grass is mottled and mown unevenly, tarmac is worn along the
        // wheel tracks and speckled with aggregate, pavements are laid in slabs
        const soft = (x, y, n) => { const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), a = hash(xi, yi + n), b = hash(xi + 1, yi + n), c = hash(xi, yi + 1 + n), e = hash(xi + 1, yi + 1 + n); return a + (b - a) * u + (c - a) * v + (a - b - c + e) * u * v; };
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
          const i = (y * S + x) * 4, r = d[i], gr = d[i + 1], b = d[i + 2], mx = x / k, my = y / k, grain = hash(x, y + 7) - 0.5; let v = 1, w = 0;
          if (gr > r + 6 && gr > b + 14) { v = 0.78 + 0.3 * soft(mx / 2.3, my / 2.3, 11) + 0.2 * soft(mx / 0.45, my / 0.45, 23) + grain * 0.3; w = (soft(mx / 5.1, my / 5.1, 37) - 0.5) * 22; }   // grass (and the garden ground beside it)
          else if (r < 105 && Math.abs(r - b) < 14) v = 0.9 + 0.14 * soft(mx / 3.4, my / 3.4, 41) + 0.08 * soft(mx / 0.6, my / 0.6, 43) + grain * (hash(x, y + 19) > 0.93 ? 0.5 : 0.16);   // tarmac
          else if (r > 190) v = 0.94 + grain * 0.1;   // road markings, worn
          else { const sx = (mx / 0.6) % 1, sy = (my / 0.6 + (Math.floor(mx / 0.6) % 2) * 0.5) % 1; v = (sx < 0.03 || sy < 0.03 ? 0.8 : 0.93 + 0.1 * hash(Math.floor(mx / 0.6) + 3, Math.floor(my / 0.6 + (Math.floor(mx / 0.6) % 2) * 0.5))) + 0.06 * soft(mx / 1.7, my / 1.7, 47) + grain * 0.08; }   // paving
          const f = Math.min(1, Math.min(x, y, S - 1 - x, S - 1 - y) / (S * 0.12)); v = 1 + (v - 1) * f; w *= f;   // fades out at the edge, where the coarse map takes over
          d[i] = Math.min(255, r * v + w); d[i + 1] = Math.min(255, gr * v); d[i + 2] = Math.min(255, b * v - w * 0.5);
        }
      }
      g.putImageData(im, 0, 0);
      if (FACADE_CACHE.size > 24) FACADE_CACHE.clear();
      FACADE_CACHE.set(gKey, cv);
      const gt = new THREE.CanvasTexture(cv); gt.encoding = THREE.sRGBEncoding; gt.anisotropy = 16; return gt;
      };
      const SPAN = 640, ground = new THREE.Mesh(new THREE.PlaneGeometry(SPAN, SPAN), outMat({ map: paint(SPAN, coarse ? 512 : 1024, false) })); ground.rotation.x = -Math.PI / 2; ground.position.set(W / 2, GY, D / 2); ground.userData.solid = true; group.add(ground);
      // the same map again at a few centimetres a pixel, for the ground right under the windows
      const NEAR = 48, close = new THREE.Mesh(new THREE.PlaneGeometry(NEAR, NEAR), outMat({ map: paint(NEAR, coarse ? 512 : 768, true), polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); close.rotation.x = -Math.PI / 2; close.position.set(W / 2, GY + 0.01, D / 2); close.userData.solid = true; group.add(close);
      const far = new THREE.Mesh(new THREE.RingGeometry(SPAN * 0.49, 2600, 48), outMat({ color: lin("#7f8275") })); far.rotation.x = -Math.PI / 2; far.position.set(W / 2, GY - 0.4, D / 2); group.add(far);
      // cars along the kerbs (only within visible street range; clean low-poly silhouettes keep draw cost tiny)
      const cars = []; lines.filter((r) => !r.foot && r.w >= 5.5).forEach((r, ri) => { const p = r.p.map(at); for (let a = 0; a + 1 < p.length; a++) { const dx = p[a + 1][0] - p[a][0], dz = p[a + 1][1] - p[a][1], l = Math.hypot(dx, dz); for (let t = 4; t < l - 4 && cars.length < 140; t += 5.6) for (const sd of [-1, 1]) { const cx = p[a][0] + (dx * t) / l - (dz / l) * sd * (r.w / 2 - 1), cz = p[a][1] + (dz * t) / l + (dx / l) * sd * (r.w / 2 - 1); if (Math.hypot(cx - W / 2, cz - D / 2) < 110 && hash(ri * 31 + a, Math.round(t) * sd) > 0.5) cars.push([cx, cz, Math.atan2(dz, dx), hash(ri + a, Math.round(t * 3) + sd)]); } } });
      if (cars.length) {
        const body = (geo, y, mat, hex) => { const m = new THREE.InstancedMesh(geo, mat, cars.length), c = new THREE.Color(); cars.forEach(([x, z, a, k2], i) => { m4.compose(new THREE.Vector3(x, GY + y, z), qt.setFromAxisAngle(up, -a), new THREE.Vector3(1, 1, 1)); m.setMatrixAt(i, m4); m.setColorAt(i, c.set(hex || ["#d9dadb", "#1e2023", "#6d7378", "#2c4668", "#7c2421", "#b9bcbe"][Math.floor(k2 * 6)]).convertSRGBToLinear()); }); m.userData.car = true; group.add(m); };
        const paint = outMat({ color: 0xffffff }), glass = outMat({ color: 0xffffff }); glass.userData.glass = true;
        const profile = (pts, wide) => { const s = new THREE.Shape(); pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y))); s.closePath(); const g = new THREE.ExtrudeGeometry(s, { depth: wide, bevelEnabled: false, steps: 1 }); g.translate(0, 0, -wide / 2); return g; };
        body(profile([[-2.05, 0.26], [-2.08, 0.62], [-1.92, 0.84], [-1.2, 0.92], [0.95, 0.9], [1.75, 0.76], [2.04, 0.58], [2.06, 0.26]], 1.72), 0, paint);
        body(profile([[-1.68, 0.9], [-1.18, 1.38], [0.12, 1.4], [0.9, 0.9]], 1.48), 0, glass, "#20262c");
        const wheel = new THREE.CylinderGeometry(0.31, 0.31, 1.74, 8); wheel.rotateX(Math.PI / 2); const back = wheel.clone(); wheel.translate(1.32, 0.31, 0); back.translate(-1.32, 0.31, 0);
        body(wheel, 0, glass, "#17181a"); body(back, 0, glass, "#17181a");
      }

      // ---- trees: mapped ones, and planting through parks and gardens ----
      const spots = data.trees.map((t) => [...at(t), 0]);
      data.greens.filter((q) => q.trees).forEach((q, qi) => { const p = q.p.map(at), lo = [1e9, 1e9], hi = [-1e9, -1e9]; p.forEach(([x, z]) => { lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], z); hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], z); }); const n = Math.min(260, Math.abs(area(p)) / (real ? 95 : 70)); const isIn = (x, z) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if (p[i][1] > z !== p[j][1] > z && x < ((p[j][0] - p[i][0]) * (z - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; }; for (let i = 0; i < n * 1.6; i++) { const x = lo[0] + (hi[0] - lo[0]) * hash(i, qi + 51), z = lo[1] + (hi[1] - lo[1]) * hash(i, qi + 52); if (isIn(x, z)) spots.push([x, z, 1]); } });
      const trees = spots.filter(([x, z]) => Math.hypot(x - W / 2, z - D / 2) > clear + 3).slice(0, coarse ? 260 : 700);
      if (trees.length && o.foliage) {
        const crown = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), o.foliage, trees.length * 6), trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.13, 0.24, 1, 7), outMat({ color: lin("#5a4d40") }), trees.length), c = new THREE.Color(), t2 = new THREE.Matrix4(); let n = 0;
        trees.forEach(([x, z, park], i) => {
          const r = (park ? 3 : 2.4) + hash(i, 13) * 2.4, ty = r * 1.05 + 1.6; c.setHSL(0.2 + hash(i, 15) * 0.08, 0.13 + hash(i, 17) * 0.1, 0.33 + hash(i, 16) * 0.12).convertSRGBToLinear().multiplyScalar(1.6);   // lit from the sky all round
          // three upright cards and one laid over the top make the mass of the crown; two smaller boughs off to the sides break
          // its outline, so no two trees share a silhouette and none reads as a flat-topped drum
          for (let j = 0; j < 6; j++) { const bough = j > 3, q = bough ? 0.5 + hash(i, 21 + j) * 0.2 : 0.9 + hash(i, 21 + j) * 0.2, ang = hash(i, 27 + j) * Math.PI * 2, off = bough ? r * (0.45 + hash(i, 33 + j) * 0.2) : r * 0.08 * hash(i, 33 + j);
            m4.makeRotationY((j + hash(i, 18)) * Math.PI / 4); m4.multiply(t2.makeRotationX(j === 3 ? -1.1 : 0.12)); m4.scale(new THREE.Vector3(r * q, r * q * (0.85 + hash(i, 14) * 0.35), 1));
            m4.setPosition(x + Math.cos(ang) * off, GY + ty + (j === 3 ? r * 0.25 : bough ? r * (hash(i, 39 + j) - 0.45) * 0.9 : 0), z + Math.sin(ang) * off); crown.setMatrixAt(n, m4);
            crown.setColorAt(n++, bough ? c.clone().multiplyScalar(0.88 + hash(i, 45 + j) * 0.24) : c); }
          m4.makeScale(1, ty, 1); m4.setPosition(x, GY + ty / 2, z); trunk.setMatrixAt(i, m4);
        });
        crown.userData.trees = crown.userData.solid = true; trunk.userData.trees = trunk.userData.solid = true; group.add(crown, trunk);
      }

      // ---- the city beyond: low rooftops to the horizon, a few towers, softened by distance ----
      const blocks = (n, seed, style, rep, make) => {
        const tx = new THREE.CanvasTexture(facade(style, 256)); tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.repeat.set(...rep); tx.encoding = THREE.sRGBEncoding; tx.anisotropy = 4;
        const side = outMat({ map: tx }), roof = outMat({ color: lin("#77756f") }), im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), [side, side, roof, roof, side, side], n), c = new THREE.Color();
        for (let i = 0; i < n; i++) { const [w, h, d, near, spread] = make(i), a = hash(i, seed) * Math.PI * 2, dist = near + Math.pow(hash(i, seed + 1), 1.3) * spread; m4.compose(new THREE.Vector3(W / 2 + Math.cos(a) * dist, GY + h / 2, D / 2 + Math.sin(a) * dist), qt.setFromAxisAngle(up, Math.round(hash(i, seed + 2) * 4) * 0.785 + 0.2), new THREE.Vector3(w, h, d)); im.setMatrixAt(i, m4); const v = 0.72 + hash(i, seed + 3) * 0.4; im.setColorAt(i, c.setRGB(v * 1.02, v, v * (0.92 + hash(i, seed + 4) * 0.1))); }
        group.add(im);
      };
      const low = (s) => (i) => [22 + hash(i, s) * 34, 8 + hash(i, s + 1) * 12, 14 + hash(i, s + 2) * 14, SPAN * 0.47, 1300];
      blocks(coarse ? 90 : 240, 71, "stock", [3, 1], low(72)); blocks(coarse ? 90 : 240, 81, "stucco", [3, 1.25], low(82)); blocks(coarse ? 60 : 160, 91, "red", [3, 1], low(92));
      blocks(16, 101, "modern", [2, 4.5], (i) => [18 + hash(i, 102) * 10, 42 + hash(i, 103) * 40, 18 + hash(i, 104) * 8, 420, 1300]);
      if (o.uni) group.traverse((m) => { if (m.isMesh) [].concat(m.material).forEach((q) => q.userData.outside && T.Outlook.dress(q, o.uni)); });
      group.traverse((m) => { if (m.isMesh) { m.raycast = () => {}; m.frustumCulled = !m.isInstancedMesh; m.userData.noGI = true; } });
      // for Street View without map data: nothing but the ground and a ring of picture 45 m out
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(clear + 45, clear + 45, 400, 64, 1, true), new THREE.MeshLambertMaterial({ side: THREE.BackSide })); ring.position.set(W / 2, GY + 199, D / 2); ring.visible = false; ring.raycast = () => {};
      if (o.uni) T.Outlook.dress(ring.material, o.uni);
      group.add(ring);
      const bare = (on) => { if (real) return; group.children.forEach((m) => { m.visible = m === ring ? on : m === ground || m === close || m === far ? true : !on; }); };
      return { group, ground: GY, real, at, bare, count: list.length, dispose() { group.traverse((m) => { if (m.isMesh) { m.geometry.dispose(); [].concat(m.material).forEach((q) => { if (q === o.foliage) return; if (q.map) q.map.dispose(); q.dispose(); }); } }); } };
    },
  };
})();
