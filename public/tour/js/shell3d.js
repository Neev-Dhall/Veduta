/* The fabric of the flat for the 3D walk, built from the plan's cells: walls as unbroken surfaces (no joins between
   blocks), floors laid in the material the plan or photos show, moulded skirting, and doorways with a wall above
   and a frame round them. Everything has UVs in metres for the scanned surfaces (surfaces.js). */
(function () {
  const T = window.Tour;
  const INDOOR = (v) => v === 2 || v === 3 || v === 4 || v === 6 || v === 7;

  // quads -> one geometry. q: { p: [4 corners, anticlockwise from the front], n: [normal], uv: [4 pairs] }
  function geometry(THREE, quads) {
    const pos = new Float32Array(quads.length * 12), nor = new Float32Array(quads.length * 12), uv = new Float32Array(quads.length * 8), idx = new Uint32Array(quads.length * 6);
    quads.forEach((q, i) => {
      for (let k = 0; k < 4; k++) { pos.set(q.p[k], (i * 4 + k) * 3); nor.set(q.n[k] && q.n[k].length ? q.n[k] : q.n, (i * 4 + k) * 3); uv.set(q.uv[k], (i * 4 + k) * 2); }
      idx.set([0, 1, 2, 0, 2, 3].map((v) => v + i * 4), i * 6);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.BufferAttribute(nor, 3)); g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeBoundingSphere(); return g;
  }

  // a box as six faces, UVs in metres
  const boxQuads = (list, x0, x1, y0, y1, z0, z1) => {
    const f = (p, n, uv) => list.push({ p, n, uv });
    f([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
    f([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], [[x1, y0], [x0, y0], [x0, y1], [x1, y1]]);
    f([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], [[z1, y0], [z0, y0], [z0, y1], [z1, y1]]);
    f([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], [[z0, y0], [z1, y0], [z1, y1], [z0, y1]]);
    f([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], [[x0, z1], [x1, z1], [x1, z0], [x0, z0]]);
    f([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]);
  };
  // same six-face box rotated in the XZ plane around (cx, cz) by angle a (proper Y-axis rotation: det = +1)
  const rotBoxQuads = (list, cx, cz, a, x0, x1, y0, y1, z0, z1) => {
    const c = Math.cos(a), s = Math.sin(a);
    const P = (x, y, z) => [cx + x * c - z * s, y, cz + x * s + z * c];
    const N = (x, y, z) => [x * c - z * s, y, x * s + z * c];
    const f = (pts, n, uv) => list.push({ p: pts.map((q) => P(q[0], q[1], q[2])), n: N(n[0], n[1], n[2]), uv });
    f([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
    f([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], [[x1, y0], [x0, y0], [x0, y1], [x1, y1]]);
    f([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], [[z1, y0], [z0, y0], [z0, y1], [z1, y1]]);
    f([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], [[z0, y0], [z1, y0], [z1, y1], [z0, y1]]);
    f([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], [[x0, z1], [x1, z1], [x1, z0], [x0, z0]]);
    f([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]);
  };
  // a moulding along a wall: prof is [out from the wall, height] pairs from the bottom up. The wall runs along x (or z)
  // from a to e at line c, facing n (+1 or -1), all in metres
  const moulding = (list, alongX, c, a, e, n, prof) => {
    const P3 = (t, y, off) => (alongX ? [t, y, c + n * off] : [c + n * off, y, t]), flip = alongX ? n > 0 : n < 0, [l, r] = flip ? [a, e] : [e, a];
    for (let i = 0; i < prof.length - 1; i++) {
      const [d0, y0] = prof[i], [d1, y1] = prof[i + 1], ln = Math.hypot(y1 - y0, d0 - d1) || 1, up = (d0 - d1) / ln, out = (y1 - y0) / ln;
      list.push({ p: [P3(l, y0, d0), P3(r, y0, d0), P3(r, y1, d1), P3(l, y1, d1)], n: alongX ? [0, up, n * out] : [n * out, up, 0], uv: [[l, y0], [r, y0], [r, y1], [l, y1]] });
    }
  };
  const corniceProfile = (H) => [[0.004, H - 0.115], [0.022, H - 0.112], [0.022, H - 0.098], [0.034, H - 0.075], [0.058, H - 0.045], [0.088, H - 0.028], [0.088, H - 0.012], [0.1, H - 0.012], [0.1, H]];

  // doorways: door-width gaps in a wall. Returns [{x0, x1, z0, z1, along: "x"|"z"}] in cells (z1, x1 exclusive)
  // outer: doorways on to a terrace count too
  function doorways(G, GW, GH, cs, skip, outer) {
    const at = (x, z) => (x < 0 || z < 0 || x >= GW || z >= GH ? 0 : G[z * GW + x]);
    const lo = Math.max(2, Math.round(0.6 / cs)), hi = Math.round(1.75 / cs), deep = Math.round(0.5 / cs), out = [];
    const scan = (alongX) => {
      const A = alongX ? GW : GH, B = alongX ? GH : GW, get = alongX ? (a, b) => at(a, b) : (a, b) => at(b, a);
      const open = [];   // gaps carried on from the row before
      for (let b = 0; b <= B; b++) {
        const row = [];
        if (b < B) for (let a = 1; a < A; a++) {
          const ok = (v) => INDOOR(v) || (outer && v === 5); if (!ok(get(a, b)) || get(a - 1, b) !== 1) continue;
          let e = a; while (e < A && ok(get(e, b))) e++;
          if (get(e, b) === 1 && e - a >= lo && e - a <= hi) row.push([a, e]);
          a = e;
        }
        for (let i = open.length - 1; i >= 0; i--) {
          const o = open[i], m = row.find((r) => Math.abs(r[0] - o.a) <= 1 && Math.abs(r[1] - o.e) <= 1 && !r.used);
          if (m) { m.used = true; o.b1 = b + 1; o.a = Math.max(o.a, m[0]); o.e = Math.min(o.e, m[1]); o.A = Math.min(o.A, m[0]); o.E = Math.max(o.E, m[1]); } else { open.splice(i, 1); if (o.b1 - o.b0 <= deep && o.b1 - o.b0 >= 1 && o.e - o.a >= lo) out.push(Object.assign({ w0: o.A, w1: o.E }, alongX ? { x0: o.a, x1: o.e, z0: o.b0, z1: o.b1, along: "x" } : { x0: o.b0, x1: o.b1, z0: o.a, z1: o.e, along: "z" })); }
        }
        row.filter((r) => !r.used).forEach((r) => open.push({ a: r[0], e: r[1], A: r[0], E: r[1], b0: b, b1: b + 1 }));
      }
    };
    scan(true); scan(false);
    // floor must carry on on both sides, and a door isn't a shower, a cupboard end or a gap beside a window
    return out.filter((d) => {
      const mx = (d.x0 + d.x1) >> 1, mz = (d.z0 + d.z1) >> 1, far = Math.max(2, Math.round(0.35 / cs));
      const a = d.along === "x" ? at(mx, d.z0 - far) : at(d.x0 - far, mz), b = d.along === "x" ? at(mx, d.z1 - 1 + far) : at(d.x1 - 1 + far, mz);
      return ((INDOOR(a) && INDOOR(b)) || (outer && ((INDOOR(a) && b === 5) || (a === 5 && INDOOR(b))))) && !(skip && skip(d));
    });
  }

  T.Shell3D = {
    doorways, geometry, boxQuads, moulding, corniceProfile,
    build(o) {
      const { THREE, G, GW, GH, cs, H, M, P, s, surfaces, hdr, punched, taken } = o;
      const at = (x, z) => (x < 0 || z < 0 || x >= GW || z >= GH ? 0 : G[z * GW + x]);
      const lin = (hex) => new THREE.Color(hex).convertSRGBToLinear();
      const group = new THREE.Group();
      const std = (opts) => new THREE.MeshStandardMaterial(opts);

      // ---- walls ----
      const L = P.look || null, quads = [], skirt = [], crown = [], CROWN = L && L.ceiling === "cornice" ? corniceProfile(H) : null;
      const SK = punched ? 0.12 : 0.14, prof = [[0.016, 0], [0.016, SK - 0.03], [0.011, SK - 0.016], [0.005, SK - 0.006], [0, SK]];
      // a run of wall facing (nx, nz): from a to e (cells) along the wall, at line `c`
      const run = (alongX, c, a, e, nx, nz, indoor) => {
        const P3 = (t, y, off) => (alongX ? [t, y, c * cs + nz * off] : [c * cs + nx * off, y, t]);
        const x0 = a * cs, x1 = e * cs, flip = alongX ? nz > 0 : nx < 0;   // which way round the corners go
        const [l, r] = flip ? [x0, x1] : [x1, x0];
        quads.push({ p: [P3(l, 0, 0), P3(r, 0, 0), P3(r, H, 0), P3(l, H, 0)], n: [nx, 0, nz], uv: [[l, 0], [r, 0], [r, H], [l, H]] });
        if (CROWN && indoor) moulding(crown, alongX, c * cs, x0 - 0.0, x1 + 0.0, alongX ? nz : nx, CROWN);
        if (!indoor || e - a < 2) return;
        // skirting: carried round outside corners so the mouldings meet
        const g0 = alongX ? at(a - 1, nz > 0 ? c : c - 1) : at(nx > 0 ? c : c - 1, a - 1), g1 = alongX ? at(e, nz > 0 ? c : c - 1) : at(nx > 0 ? c : c - 1, e);
        const s0 = x0 - (g0 !== 1 ? 0.016 : 0), s1 = x1 + (g1 !== 1 ? 0.016 : 0), [sl, sr] = flip ? [s0, s1] : [s1, s0];
        for (let i = 0; i < prof.length - 1; i++) {
          const [d0, y0] = prof[i], [d1, y1] = prof[i + 1], ln = Math.hypot(y1 - y0, d0 - d1), up = (d0 - d1) / ln, outw = (y1 - y0) / ln;
          skirt.push({ p: [P3(sl, y0, d0), P3(sr, y0, d0), P3(sr, y1, d1), P3(sl, y1, d1)], n: [nx * outw, up, nz * outw], uv: [[sl, y0], [sr, y0], [sr, y1], [sl, y1]] });
        }
      };
      for (let z = 0; z <= GH; z++) for (const nz of [-1, 1]) {   // faces looking up and down the plan
        let a = -1, ind = false;
        for (let x = 0; x <= GW; x++) {
          const wall = x < GW && (nz > 0 ? at(x, z - 1) === 1 && at(x, z) !== 1 : at(x, z) === 1 && at(x, z - 1) !== 1), v = wall ? INDOOR(nz > 0 ? at(x, z) : at(x, z - 1)) : false;
          if (a >= 0 && (!wall || v !== ind)) { run(true, z, a, x, 0, nz, ind); a = -1; }
          if (wall && a < 0) { a = x; ind = v; }
        }
      }
      for (let x = 0; x <= GW; x++) for (const nx of [-1, 1]) {
        let a = -1, ind = false;
        for (let z = 0; z <= GH; z++) {
          const wall = z < GH && (nx > 0 ? at(x - 1, z) === 1 && at(x, z) !== 1 : at(x, z) === 1 && at(x - 1, z) !== 1), v = wall ? INDOOR(nx > 0 ? at(x, z) : at(x - 1, z)) : false;
          if (a >= 0 && (!wall || v !== ind)) { run(false, x, a, z, nx, 0, ind); a = -1; }
          if (wall && a < 0) { a = z; ind = v; }
        }
      }
      const wallMat = std({ envMapIntensity: 0.5 });
      surfaces.apply(wallMat, "plaster", { color: o.wallColour || "#ece7de" });
      const wallMesh = new THREE.Mesh(geometry(THREE, quads), wallMat);
      wallMesh.name = "walls"; wallMesh.receiveShadow = true; wallMesh.castShadow = true; wallMat.shadowSide = THREE.DoubleSide;
      group.add(wallMesh);
      const pale = L ? !L.trimDark : punched, trimHex = L ? L.trim : punched ? "#f1eee8" : "#2b211b";
      const skMat = std({ color: lin(trimHex), roughness: pale ? 0.42 : 0.5, envMapIntensity: pale ? 0.8 : 0.45 });
      const sk = new THREE.Mesh(geometry(THREE, skirt), skMat); sk.receiveShadow = true; sk.userData.noGI = true; group.add(sk);
      const crownMat = std({ color: lin("#f4f1ea"), roughness: 0.9, envMapIntensity: 0.35 });

      // ---- doorways: wall above, lining, architraves, and ajar internal door leaves ----
      const HEAD = Math.min(2.1, H - 0.2), doors = doorways(G, GW, GH, cs, null, !!L), lintels = [], over = new Map(), frame = [], leaf = [], hardware = [], doorBlocked = new Uint8Array(GW * GH);
      const roomAt = (cx, cz) => T.roomAtPoint(P, (cx + 0.5) * M.cell, (cz + 0.5) * M.cell);
      const proud = (cx, cz) => { const r = roomAt(cx, cz); return r && r.wallColor ? 0.004 : 0; };   // painted walls have a skin 4 mm out (decorate.js); stay level with it
      const colourAt = (cx, cz) => { const r = roomAt(cx, cz); return (r && r.wallColor) || o.wallColour || "#ece7de"; };
      const privacy = (r) => !r ? 0 : r.type === "bathroom" ? 30 : (r.type === "wardrobe" || r.type === "utility") ? 25 : (r.type === "bedroom" || r.type === "study") ? 20 : r.type === "kitchen" ? 10 : r.type === "hall" ? 0 : 5;
      const indoorAtM = (x, z) => INDOOR(at(Math.floor(x / cs), Math.floor(z / cs)));
      const roomSize = (r) => {
        if (!r || !r.outline || !r.outline.length) return { area: 0, min: 0 };
        const xs = r.outline.map((p) => p[0] * s), zs = r.outline.map((p) => p[1] * s);
        const rw = Math.max(...xs) - Math.min(...xs), rd = Math.max(...zs) - Math.min(...zs);
        return { area: rw * rd, min: Math.min(rw, rd) };
      };
      const sizeOf = T.Interior && T.Interior.sizeOf;
      const furnRects = sizeOf ? (P.furnishing || []).map((f) => {
        if (f.type === "shower") return null;
        const fd = sizeOf(f); if (!fd) return null;
        const turned = (((Math.round((f.rot || 0) / 90) * 90) % 180) + 180) % 180 === 90;
        const hw = (turned ? fd[1] : fd[0]) / 2, hd = (turned ? fd[0] : fd[1]) / 2;
        return [f.x * s - hw, f.y * s - hd, f.x * s + hw, f.y * s + hd];
      }).filter(Boolean) : [];
      const hitsFurn = (px, pz) => furnRects.some((r) => px >= r[0] - 0.04 && px <= r[2] + 0.04 && pz >= r[1] - 0.04 && pz <= r[3] + 0.04);
      const leafCells = (hx, hz, ang, leafW) => {
        const c = Math.cos(ang), sn = Math.sin(ang), out = new Set();
        for (let t = 0.12; t <= 1.0; t += 0.05) for (const off of [-0.03, 0, 0.03]) {
          const cx = Math.floor((hx + t * leafW * c - off * sn) / cs), cz = Math.floor((hz + t * leafW * sn + off * c) / cs);
          if (cx >= 0 && cz >= 0 && cx < GW && cz < GH) out.add(cz * GW + cx);
        }
        return out;
      };
      // Would a leaf there cut off floor you could walk to before? The body is the one in walk3d.js: 0.22 m round, tested at nine points.
      // Which cells those points land in only changes at a few places across a cell, so one spot between each pair stands for them all.
      const BODY = [[0, 0], ...Array.from({ length: 8 }, (_, a) => [Math.cos((a * Math.PI) / 4) * 0.22, Math.sin((a * Math.PI) / 4) * 0.22])];
      const turns = [...new Set(BODY.map(([b]) => +((((-b / cs) % 1) + 1) % 1).toFixed(6)))].sort((a, b) => a - b), K = turns.length, FW = GW * K, FH = GH * K;
      const spots = turns.map((v, i) => (i + 1 < K ? (v + turns[i + 1]) / 2 : ((v + 1 + turns[0]) / 2) % 1)).sort((a, b) => a - b);
      const stepX = spots.map((f) => BODY.map(([b]) => Math.floor(f + b / cs))), stepZ = spots.map((f) => BODY.map(([, b]) => Math.floor(f + b / cs)));
      const solid = Uint8Array.from({ length: GW * GH }, (_, i) => (at(i % GW, Math.floor(i / GW)) < 2 || (taken && taken[i]) ? 1 : 0));
      const fits = (i, wall) => {   // wall 1: a body fits there now; 2: with the leaf being tried as well
        const x = i % FW, z = (i - x) / FW, cx = Math.floor(x / K), cz = Math.floor(z / K), dx = stepX[x % K], dz = stepZ[z % K];
        for (let b = 0; b < 9; b++) { const u = cx + dx[b], v = cz + dz[b]; if (u < 0 || v < 0 || u >= GW || v >= GH) return false; const k = solid[v * GW + u]; if (k && k <= wall) return false; }
        return true;
      };
      const sides = (i) => [i - 1, i + 1, i - FW, i + FW];   // a body never fits at the edge of the plan, so these are always on it
      const SLIVER = (0.1 * K * K) / (cs * cs);   // floor smaller than this behind a door doesn't matter
      let mark = null, last = 0;
      // seeds: floor round the edge of what a leaf takes. Grown outwards together until they all meet, or one runs out of floor
      const parted = (seeds, slivers) => {
        mark = mark || new Int32Array(FW * FH);
        const from = last, parts = new Map(), up = new Map();
        const root = (n) => { while (up.has(n)) n = up.get(n); return n; };
        for (const i of seeds) { mark[i] = ++last; parts.set(last, { at: i, todo: [i], next: 0, size: 1 }); }
        for (;;) {
          for (const [n, p] of parts) if (p.next >= p.todo.length && p.size < SLIVER) { slivers.push(p.at); parts.delete(n); }
          const all = [...parts.values()];
          if (!all.length || (all.length < 2 && all[0].size >= SLIVER)) return false;
          const big = all.filter((p) => p.size >= SLIVER).length;
          if (big > 1 && all.some((p) => p.next >= p.todo.length)) return true;
          for (let n of [...parts.keys()]) {
            let p = parts.get(n); if (!p) continue;
            for (let c = 0; c < 256 && p.next < p.todo.length; c++) {
              const i = p.todo[p.next++];
              for (let e = 0; e < 4; e++) {
                const q = e === 0 ? i - 1 : e === 1 ? i + 1 : e === 2 ? i - FW : i + FW;
                if (mark[q] <= from) { if (fits(q, 2)) { mark[q] = n; p.todo.push(q); p.size++; } continue; }
                if (mark[q] === n) continue;
                const m = root(mark[q]); if (m === n) continue;
                const o = parts.get(m), swap = p.todo.length < o.todo.length, keep = swap ? o : p, gone = swap ? p : o;
                for (let t = gone.next; t < gone.todo.length; t++) keep.todo.push(gone.todo[t]);
                keep.size += gone.size; parts.delete(swap ? n : m); up.set(swap ? n : m, swap ? m : n);
                if (swap) { n = m; p = o; }
              }
            }
          }
        }
      };
      const cutsOff = (cells) => {
        const lost = new Set(), was = [...cells].filter((c) => !solid[c]);
        for (const c of was) for (let z = 0; z < K; z++) for (let x = 0; x < K; x++) for (let b = 0; b < 9; b++) {
          const cx = (c % GW) - stepX[x][b], cz = Math.floor(c / GW) - stepZ[z][b];
          if (cx < 0 || cz < 0 || cx >= GW || cz >= GH) continue;
          const i = (cz * K + z) * FW + cx * K + x; if (!lost.has(i) && fits(i, 1)) lost.add(i);
        }
        was.forEach((c) => { solid[c] = 2; });
        let cut = false;
        while (lost.size && !cut) {   // one stretch of taken floor at a time: what touched it was joined through it
          const todo = [lost.values().next().value], seeds = new Set(); lost.delete(todo[0]);
          while (todo.length && !cut) {
            while (todo.length) for (const q of sides(todo.pop())) { if (lost.delete(q)) todo.push(q); else if (fits(q, 2)) seeds.add(q); }
            const slivers = []; cut = parted(seeds, slivers);
            for (const at of slivers) {   // a sliver can be the link to more taken floor
              const seen = new Set([at]);
              for (const i of seen) { seeds.delete(i); for (const q of sides(i)) { if (lost.delete(q)) todo.push(q); else if (fits(q, 2)) seen.add(q); } }
            }
          }
        }
        was.forEach((c) => { solid[c] = 0; });
        return cut;
      };
      const addDoorLeaf = (d, x0, x1, z0, z1, LI) => {
        const w = d.along === "x" ? x1 - x0 : z1 - z0;
        if (w < 0.62 || w > 1.18) return;
        const leafW = w - 2 * LI - 0.01, leafH = HEAD - LI - 0.008;
        if (leafW < 0.52 || leafH < 1.6) return;
        const ra = d.along === "x" ? roomAt((d.x0 + d.x1) >> 1, d.z1 + 1) : roomAt(d.x1 + 1, (d.z0 + d.z1) >> 1);
        const rb = d.along === "x" ? roomAt((d.x0 + d.x1) >> 1, d.z0 - 2) : roomAt(d.x0 - 2, (d.z0 + d.z1) >> 1);
        if ((ra && ra.type === "terrace") || (rb && rb.type === "terrace")) return;
        // open-plan wide passage between living/dining/kitchen stays open without a door leaf
        const pub = (r) => r && (r.type === "living" || r.type === "dining" || r.type === "kitchen");
        if (pub(ra) && pub(rb) && w > 1.02) return;
        // pick the swing: ~88° open so the leaf tucks near the return wall, swings out of tight rooms, and avoids furniture/viewpoints
        const OPEN = 88 * Math.PI / 180;
        let best = null;
        for (const side of [1, -1]) for (const end of [0, 1]) {
          let hx, hz, ang, wallCheckX, wallCheckZ;
          if (d.along === "x") {
            hx = end === 0 ? x0 + LI + 0.02 : x1 - LI - 0.02;
            hz = side > 0 ? z1 - 0.018 : z0 + 0.018;
            ang = end === 0 ? (side > 0 ? OPEN : -OPEN) : (side > 0 ? Math.PI - OPEN : -Math.PI + OPEN);
            wallCheckX = end === 0 ? x0 - 0.25 : x1 + 0.25; wallCheckZ = hz + side * 0.2;
          } else {
            hx = side > 0 ? x1 - 0.018 : x0 + 0.018;
            hz = end === 0 ? z0 + LI + 0.02 : z1 - LI - 0.02;
            ang = end === 0 ? (side > 0 ? Math.PI / 2 - OPEN : Math.PI / 2 + OPEN) : (side > 0 ? -Math.PI / 2 + OPEN : -Math.PI / 2 - OPEN);
            wallCheckX = hx + side * 0.2; wallCheckZ = end === 0 ? z0 - 0.25 : z1 + 0.25;
          }
          const room = side > 0 ? ra : rb, other = side > 0 ? rb : ra;
          const sz = roomSize(room), osz = roomSize(other);
          const mainLiving = (r) => r && (r.type === "kitchen" || r.type === "living" || r.type === "dining");
          if (sz.area > 0 && (sz.min < 1.35 || (sz.area < 4.0 && mainLiving(other)))) continue;
          const otherTight = osz.area > 0 && (osz.area < 4.0 || osz.min < 1.35);
          if (mainLiving(room) && otherTight) continue;   // don't swing a tiny WC/utility door outward into a kitchen or living room
          const c = Math.cos(ang), sn = Math.sin(ang);
          let clear = true;
          for (const t of [0.18, 0.45, 0.72, 1.02]) for (const off of [-0.06, 0, 0.06]) {
            const px = hx + (t * leafW) * c - off * sn, pz = hz + (t * leafW) * sn + off * c;
            if (!indoorAtM(px, pz) || hitsFurn(px, pz)) { clear = false; break; }
          }
          if (!clear) continue;
          const tight = sz.area > 0 && (sz.area < 6.5 || sz.min < 2.1);
          const mx = hx + 0.55 * leafW * c, mz = hz + 0.55 * leafW * sn, tx = hx + leafW * c, tz = hz + leafW * sn;
          const nearView = ((room && room.views) || []).some((v) => Math.hypot(v.x * s - mx, v.y * s - mz) < 0.75 || Math.hypot(v.x * s - tx, v.y * s - tz) < 0.75);
          let sc = privacy(room) + (!indoorAtM(wallCheckX, wallCheckZ) ? 10 : 0) - (nearView ? 18 : 0);
          if (tight && osz.area > sz.area * 1.25 && osz.min >= 1.5 && !mainLiving(other)) sc -= 35;
          if (best && sc <= best.sc) continue;
          const cells = leafCells(hx, hz, ang, leafW);
          if (!cutsOff(cells)) best = { hx, hz, ang, sc, cells };
        }
        if (!best) return;
        const { hx, hz, ang } = best, S = Math.min(0.11, leafW * 0.16), T2 = 0.02, P2 = 0.011;
        best.cells.forEach((i) => { doorBlocked[i] = solid[i] = 1; });
        // recessed 2-panel door leaf
        rotBoxQuads(leaf, hx, hz, ang, 0, leafW, 0.008, leafH, -P2, P2);
        rotBoxQuads(leaf, hx, hz, ang, 0, S, 0.008, leafH, -T2, T2);
        rotBoxQuads(leaf, hx, hz, ang, leafW - S, leafW, 0.008, leafH, -T2, T2);
        rotBoxQuads(leaf, hx, hz, ang, S, leafW - S, 0.008, 0.22, -T2, T2);
        rotBoxQuads(leaf, hx, hz, ang, S, leafW - S, 0.84, 1.02, -T2, T2);
        rotBoxQuads(leaf, hx, hz, ang, S, leafW - S, leafH - 0.12, leafH, -T2, T2);
        // lever handle on both sides at 0.99 m
        const lx = leafW - 0.065;
        rotBoxQuads(hardware, hx, hz, ang, lx - 0.02, lx + 0.02, 0.92, 1.07, -0.026, 0.026);
        rotBoxQuads(hardware, hx, hz, ang, lx - 0.01, lx + 0.01, 0.982, 1.006, -0.048, 0.048);
        rotBoxQuads(hardware, hx, hz, ang, lx - 0.11, lx + 0.01, 0.986, 1.004, -0.056, -0.042);
        rotBoxQuads(hardware, hx, hz, ang, lx - 0.11, lx + 0.01, 0.986, 1.004, 0.042, 0.056);
      };
      doors.forEach((d) => {
        const x0 = d.x0 * cs, x1 = d.x1 * cs, z0 = d.z0 * cs, z1 = d.z1 * cs, AR = 0.07, TH = 0.018, LI = 0.028;
        if (CROWN) { const h = d.along === "x"; [[h ? z1 : x1, 1], [h ? z0 : x0, -1]].forEach(([c, n]) => moulding(crown, h, c, d.w0 * cs, d.w1 * cs, n, CROWN)); }
        lintels.push(d.along === "x" ? { x0: d.w0 * cs, x1: d.w1 * cs, z0, z1, y: HEAD } : { x0, x1, z0: d.w0 * cs, z1: d.w1 * cs, y: HEAD });
        const face = (hex, q) => { if (!over.has(hex)) over.set(hex, []); over.get(hex).push(q); };
        if (d.along === "x") {
          const X0 = d.w0 * cs, X1 = d.w1 * cs, mx = (d.x0 + d.x1) >> 1, za = z1 + proud(mx, d.z1 + 1), zb = z0 - proud(mx, d.z0 - 2);
          face(colourAt(mx, d.z1 + 1), { p: [[X0, HEAD, za], [X1, HEAD, za], [X1, H, za], [X0, H, za]], n: [0, 0, 1], uv: [[X0, HEAD], [X1, HEAD], [X1, H], [X0, H]] });
          face(colourAt(mx, d.z0 - 2), { p: [[X1, HEAD, zb], [X0, HEAD, zb], [X0, H, zb], [X1, H, zb]], n: [0, 0, -1], uv: [[X1, HEAD], [X0, HEAD], [X0, H], [X1, H]] });
          boxQuads(frame, x0, x0 + LI, 0, HEAD, z0 - 0.002, z1 + 0.002); boxQuads(frame, x1 - LI, x1, 0, HEAD, z0 - 0.002, z1 + 0.002); boxQuads(frame, x0, x1, HEAD - LI, HEAD, z0 - 0.002, z1 + 0.002);
          [[z1, z1 + TH], [z0 - TH, z0]].forEach(([a, b]) => { boxQuads(frame, x0 - AR + 0.012, x0 + 0.012, 0, HEAD + AR - 0.012, a, b); boxQuads(frame, x1 - 0.012, x1 + AR - 0.012, 0, HEAD + AR - 0.012, a, b); boxQuads(frame, x0 + 0.012, x1 - 0.012, HEAD - 0.012, HEAD + AR - 0.012, a, b); });
        } else {
          const Z0 = d.w0 * cs, Z1 = d.w1 * cs, mz = (d.z0 + d.z1) >> 1, xa = x1 + proud(d.x1 + 1, mz), xb = x0 - proud(d.x0 - 2, mz);
          face(colourAt(d.x1 + 1, mz), { p: [[xa, HEAD, Z1], [xa, HEAD, Z0], [xa, H, Z0], [xa, H, Z1]], n: [1, 0, 0], uv: [[Z1, HEAD], [Z0, HEAD], [Z0, H], [Z1, H]] });
          face(colourAt(d.x0 - 2, mz), { p: [[xb, HEAD, Z0], [xb, HEAD, Z1], [xb, H, Z1], [xb, H, Z0]], n: [-1, 0, 0], uv: [[Z0, HEAD], [Z1, HEAD], [Z1, H], [Z0, H]] });
          boxQuads(frame, x0 - 0.002, x1 + 0.002, 0, HEAD, z0, z0 + LI); boxQuads(frame, x0 - 0.002, x1 + 0.002, 0, HEAD, z1 - LI, z1); boxQuads(frame, x0 - 0.002, x1 + 0.002, HEAD - LI, HEAD, z0, z1);
          [[x1, x1 + TH], [x0 - TH, x0]].forEach(([a, b]) => { boxQuads(frame, a, b, 0, HEAD + AR - 0.012, z0 - AR + 0.012, z0 + 0.012); boxQuads(frame, a, b, 0, HEAD + AR - 0.012, z1 - 0.012, z1 + AR - 0.012); boxQuads(frame, a, b, HEAD - 0.012, HEAD + AR - 0.012, z0 + 0.012, z1 - 0.012); });
        }
        addDoorLeaf(d, x0, x1, z0, z1, LI);
      });
      over.forEach((qs, hex) => { const m = std({ envMapIntensity: 0.5, shadowSide: THREE.DoubleSide }); surfaces.apply(m, "plaster", { color: hex }); const me = new THREE.Mesh(geometry(THREE, qs), m); me.receiveShadow = me.castShadow = true; me.userData.noGI = true; group.add(me); });
      if (frame.length) {
        const m = std({ envMapIntensity: 0.8 });
        if (pale) { m.color = lin(trimHex); m.roughness = 0.4; } else surfaces.apply(m, "timber-dark", { color: L ? T.Look.mix(L.trim, "#ffffff", 0.06) : "#3a2a21", rough: 0.36 });
        const me = new THREE.Mesh(geometry(THREE, frame), m); me.receiveShadow = me.castShadow = true; me.userData.noGI = true; group.add(me);
      }
      if (leaf.length) {
        const m = std({ envMapIntensity: 0.8 });
        const leafHex = L ? (pale ? T.Look.mix(L.wood || "#423122", trimHex, 0.18) : T.Look.mix(L.trim, "#000000", 0.08)) : "#3d2c21";
        surfaces.apply(m, "timber-dark", { color: leafHex, rough: 0.42 });
        const me = new THREE.Mesh(geometry(THREE, leaf), m); me.receiveShadow = me.castShadow = true; me.userData.noGI = true; me.name = "door-leaves"; group.add(me);
      }
      if (hardware.length) {
        const m = std({ color: lin(L && L.metal === "chrome" ? "#cfd3d8" : "#c7a35a"), metalness: 0.88, roughness: 0.26, envMapIntensity: 1.2 });
        const me = new THREE.Mesh(geometry(THREE, hardware), m); me.castShadow = true; me.userData.noGI = true; me.name = "door-hardware"; group.add(me);
      }

      if (crown.length) { const me = new THREE.Mesh(geometry(THREE, crown), crownMat); me.receiveShadow = true; me.userData.noGI = true; me.name = "cornice"; group.add(me); }

      // ---- floors: one surface per material ----
      const oak = P.oakFloor || (L ? L.oak : punched ? "oak-boards" : "oak-herringbone"), seenFloor = (L && L.floorColor) || {}, wants = { 2: seenFloor.oak, 7: seenFloor["dark-oak"], 4: seenFloor.stone, 6: seenFloor.tile };
      const KIND = { 2: [oak, oak === "oak-herringbone" ? Math.PI / 4 : 0], 3: ["carpet", 0], 4: ["travertine", 0], 5: ["paving", 0], 6: ["porcelain", 0], 7: ["walnut-boards", 0] };
      const long = GW >= GH ? 0 : Math.PI / 2, seen = new Uint8Array(GW * GH), byKind = {};
      for (let z = 0; z < GH; z++) for (let x = 0; x < GW; x++) {
        const v = G[z * GW + x]; if (v < 2 || seen[z * GW + x]) continue;
        let w = 1; while (x + w < GW && G[z * GW + x + w] === v && !seen[z * GW + x + w]) w++;
        let d = 1; grow: while (z + d < GH) { for (let i = 0; i < w; i++) if (G[(z + d) * GW + x + i] !== v || seen[(z + d) * GW + x + i]) break grow; d++; }
        for (let b = 0; b < d; b++) seen.fill(1, (z + b) * GW + x, (z + b) * GW + x + w);
        (byKind[v] ||= []).push([x, z, w, d]);
      }
      // thresholds under windows: carry the nearest floor in under the glass
      M.glass.forEach(([x, y, w, d]) => { const v = [at(x + (w >> 1), y - 1), at(x + (w >> 1), y + d), at(x - 1, y + (d >> 1)), at(x + w, y + (d >> 1))].find((q) => q >= 2); if (v) (byKind[v] ||= []).push([x, y, w, d]); });
      const e = 0.004;
      Object.entries(byKind).forEach(([v, rects]) => {
        const [name, turn] = KIND[v] || KIND[2], a = turn + (/boards/.test(name) ? long : 0), c = Math.cos(a), sn = Math.sin(a), uv = (x, z) => [x * c + z * sn, -x * sn + z * c];
        const qs = rects.map(([x, z, w, d]) => { const x0 = x * cs - e, x1 = (x + w) * cs + e, z0 = z * cs - e, z1 = (z + d) * cs + e; return { p: [[x0, 0, z1], [x1, 0, z1], [x1, 0, z0], [x0, 0, z0]], n: [0, 1, 0], uv: [uv(x0, z1), uv(x1, z1), uv(x1, z0), uv(x0, z0)] }; });
        const m = std({ envMapIntensity: 1 });
        surfaces.apply(m, name, { color: name === "carpet" ? (seenFloor.carpet && T.Look.lum(seenFloor.carpet) > 0.25 ? T.Look.mix(seenFloor.carpet, "#e6e0d6", 0.45) : "#d8d0c4") : undefined, toward: wants[v] });
        const me = new THREE.Mesh(geometry(THREE, qs), m); me.receiveShadow = true; me.name = "floor-" + name; me.userData.noGI = true; group.add(me);
      });

      return { group, wallMesh, crownMat, skMat, CROWN, doors, lintels, doorBlocked, skirtingHeight: SK, door: HEAD };
    },
  };
})();
