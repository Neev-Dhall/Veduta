/* Finishing any flat to the standard of the sample one. Everything here is worked out from the plan (and the look,
   look.js), so it does for a new floor plan what was done by hand for the sample:
     windows   every living space with an outside wall gets daylight, and each window its sill, height and dressing
     layout    furniture arranged as a designer would: beds against a solid wall, sofas facing a focal wall,
               kitchens in runs along the walls, lamps, rugs, side tables and plants, all clear of doors
     art       prints and mirrors on the walls left empty
   Lengths are metres in here; pieces come out in plan pixels like the rest of the tour's furniture. */
(function () {
  const T = window.Tour;
  const INDOOR = (v) => v >= 2 && v !== 5;
  const DAYLIT = { living: 1, bedroom: 1, dining: 1, kitchen: 1, study: 1, other: 1, bathroom: 0.4, garage: 0.3, hall: 0.3, utility: 0.4 };

  // ---- windows ----
  // Outside walls of each room, as runs in cells: { side, line, from, to, depth }. depth: cells of wall to go through.
  function outsideRuns(tr, r, mpp) {
    const { GW, GH, CELL, g } = tr, cm = CELL * mpp, at = (x, y) => (x < 0 || y < 0 || x >= GW || y >= GH ? 0 : g[y * GW + x]);
    if (!tr.open) {   // the open air: empty cells joined to the edge of the drawing (not a gap inside the building)
      const o = (tr.open = new Uint8Array(GW * GH)), st = []; const add = (x, y) => { if (x >= 0 && y >= 0 && x < GW && y < GH && !o[y * GW + x] && g[y * GW + x] === 0) { o[y * GW + x] = 1; st.push(x, y); } };
      for (let x = 0; x < GW; x++) { add(x, 0); add(x, GH - 1); } for (let y = 0; y < GH; y++) { add(0, y); add(GW - 1, y); }
      while (st.length) { const y = st.pop(), x = st.pop(); add(x + 1, y); add(x - 1, y); add(x, y + 1); add(x, y - 1); }
    }
    const airy = (x, y) => x < 0 || y < 0 || x >= GW || y >= GH || tr.open[y * GW + x] || at(x, y) === 5;
    const x0 = Math.round(r.px[0] / CELL), y0 = Math.round(r.px[1] / CELL), x1 = Math.round(r.px[2] / CELL), y1 = Math.round(r.px[3] / CELL), reach = Math.ceil(0.75 / cm), back = Math.ceil(0.3 / cm);
    const sides = [
      { side: 0, n: x1 - x0, cell: (k, d) => [x0 + k, y0 - 1 - d], nx: 0, ny: -1 }, { side: 1, n: y1 - y0, cell: (k, d) => [x1 + d, y0 + k], nx: 1, ny: 0 },
      { side: 2, n: x1 - x0, cell: (k, d) => [x0 + k, y1 + d], nx: 0, ny: 1 }, { side: 3, n: y1 - y0, cell: (k, d) => [x0 - 1 - d, y0 + k], nx: -1, ny: 0 },
    ];
    const runs = [], glazed = [], openings = [];
    for (const s of sides) {
      const look = (k) => {   // walk outwards from inside the room: floor, then wall, then the open air
        let d = -back; while (d < reach && INDOOR(at(...s.cell(k, d)))) d++;
        const first = d; let wall = 0; while (d < reach && at(...s.cell(k, d)) === 1) { d++; wall++; }
        const [x, y] = s.cell(k, d); return airy(x, y) && !INDOOR(at(x, y)) ? { wall, first } : null;
      };
      let run = null, opening = null; const m = Math.ceil(0.25 / cm);
      const saveOpening = () => {
        if (!opening) return;
        const [x, y] = s.cell(opening.from, opening.first);
        openings.push({
          roomId: r.id, roomName: r.name, roomType: r.type, wallSide: s.side,
          rect: s.side % 2 ? [x, y, 1, opening.to - opening.from] : [x, y, opening.to - opening.from, 1],
        });
        opening = null;
      };
      for (let k = m; k <= s.n - m; k++) {
        const q = k < s.n - m ? look(k) : null;
        if (q && !q.wall) {
          glazed.push(s.side);
          if (opening && opening.to === k && Math.abs(q.first - opening.first) <= 1) { opening.to = k + 1; opening.first = Math.min(opening.first, q.first); }
          else { saveOpening(); opening = { s, from: k, to: k + 1, first: q.first }; }
        } else saveOpening();
        if (q && q.wall && run && Math.abs(q.first - run.first) <= 1) { run.to = k + 1; run.wall = Math.max(run.wall, q.wall); run.first = Math.min(run.first, q.first); }
        else { if (run) runs.push(run); run = q && q.wall ? { s, side: s.side, from: k, to: k + 1, wall: q.wall, first: q.first } : null; }
      }
      saveOpening();
    }
    return { runs: runs.filter((q) => (q.to - q.from) * cm >= 0.8), glazed: glazed.length * cm, openings };
  }

  // Plans often leave windows out, or draw them in a way the tracing reads as wall. A living space with an outside
  // wall and no window gets one or two, about as large as building regulations expect for its floor.
  function ensureWindows(tr, rooms, mpp) {
    const cm = tr.CELL * mpp; let made = 0; tr.open = null; tr.exteriorOpenings = [];
    const xs = rooms.flatMap((r) => [r.px[0], r.px[2]]), ys = rooms.flatMap((r) => [r.px[1], r.px[3]]), W = Math.max(...xs) - Math.min(...xs), D = Math.max(...ys) - Math.min(...ys);
    const slim = W * mpp < 7 && D > W * 1.7 ? "x" : D * mpp < 7 && W > D * 1.7 ? "y" : null;   // a terraced house: the long sides are shared with the neighbours
    for (const r of rooms) {
      const want = DAYLIT[r.type], { runs, glazed, openings } = outsideRuns(tr, r, mpp);
      if (!tr.synthetic && !["hall", "terrace"].includes(r.type)) tr.exteriorOpenings.push(...openings);
      if (!want || r.type === "terrace" || r.type === "garage") continue;
      const area = (r.px[2] - r.px[0]) * (r.px[3] - r.px[1]) * mpp * mpp;
      if (glazed >= 0.7 || !runs.length) continue;
      const score = (q) => (q.to - q.from) * cm * (slim && (slim === "x") === (q.side % 2 === 1) ? 0.25 : 1);
      runs.sort((a, b) => score(b) - score(a));
      let need = Math.max(want < 1 ? 0.6 : 1.1, (area * 0.16 * want) / 1.3), sides = 0; const used = new Set();
      for (const q of runs) {
        if (need < 0.5 || (sides && (want < 1 || (slim && score(q) < 1.5)))) break;
        if (used.has(q.side) && used.size) continue;
        const L = (q.to - q.from) * cm - 0.5, big = want < 1 ? 0.7 : 1.9, n = L > 4.4 && want === 1 ? Math.min(3, Math.floor(L / 2.2)) : 1, w = Math.min(big, Math.max(0.6, Math.min(L * (n > 1 ? 0.6 / n : 0.72), n > 1 ? 1.7 : Math.max(need, 1.2))));
        if (L < 0.6) continue;
        const wc = Math.round(w / cm);
        for (let i = 0; i < n; i++) {
          const mid = q.from + ((q.to - q.from) * (i + 0.5)) / n, a = Math.round(mid - wc / 2);
          for (let k = a; k < a + wc; k++) for (let d = q.first - 1; d <= q.first + q.wall + 1; d++) { const [x, y] = q.s.cell(k, d); if (x >= 0 && y >= 0 && x < tr.GW && y < tr.GH && tr.g[y * tr.GW + x] === 1) tr.g[y * tr.GW + x] = 0; }
          made++;
        }
        need -= w * n; sides++; used.add(q.side);
      }
    }
    tr.open = null; return made;
  }

  function windowDress(room, look, len) {
    const type = room ? room.type : "other", st = (room && look && look.rooms && look.rooms[room.id]) || {};
    const wet = type === "bathroom" || type === "utility";
    const said = st.curtains, cloth = !wet && type !== "kitchen" && type !== "hall" && len >= 0.55;
    return ["none", "curtains", "blinds", "shutters"].includes(said) ? said : cloth ? "curtains" : wet || type === "kitchen" ? "blinds" : "none";
  }
  // curtain panel + rod finial reach past each window jamb (matches openings.js)
  const curtainReach = (len) => 0.26 + 0.3 * Math.min(1.35, Math.max(0.62, len * 0.2 + 0.4));

  // The model's glass as whole windows: jagged pieces of one opening become one straight pane, each with the room it
  // lights, its sill and head, and how it's dressed. Everything that draws or lights a window reads these.
  function windows(P, look) {
    const M = P.model, G = T.decodeGrid(M.grid), GW = M.grid.w, GH = M.grid.h, cs = M.cell * M.metresPerPx, H = M.wallHeight, at = (x, y) => (x < 0 || y < 0 || x >= GW || y >= GH ? 0 : G[y * GW + x]);
    const roomNear = (x, y) => {
      const exact = T.roomAtPoint(P, x, y); if (exact) return exact;
      let best = null, distance = Infinity;
      for (const room of P.rooms) {
        const points = room.outline || [], xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
        if (!xs.length || !ys.length) continue;
        const dx = Math.max(Math.min(...xs) - x, 0, x - Math.max(...xs)), dy = Math.max(Math.min(...ys) - y, 0, y - Math.max(...ys)), d = Math.hypot(dx, dy);
        if (d < distance) { best = room; distance = d; }
      }
      return distance <= 0.75 / M.metresPerPx ? best : null;
    };
    const mask = new Uint8Array(GW * GH), seen = new Uint8Array(GW * GH), out = [];
    M.glass.forEach(([x, y, w, h]) => { for (let b = y; b < y + h; b++) for (let a = x; a < x + w; a++) if (a >= 0 && b >= 0 && a < GW && b < GH) mask[b * GW + a] = 1; });
    for (let s = 0; s < mask.length; s++) {
      if (!mask[s] || seen[s]) continue; const st = [s], cells = []; seen[s] = 1;
      while (st.length) { const q = st.pop(), x = q % GW, y = (q / GW) | 0; cells.push([x, y]); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b; if (u < 0 || v < 0 || u >= GW || v >= GH) continue; const m = v * GW + u; if (mask[m] && !seen[m]) { seen[m] = 1; st.push(m); } } }
      const X0 = Math.min(...cells.map((c) => c[0])), X1 = Math.max(...cells.map((c) => c[0])) + 1, Y0 = Math.min(...cells.map((c) => c[1])), Y1 = Math.max(...cells.map((c) => c[1])) + 1, w = X1 - X0, h = Y1 - Y0;
      // straight: a pane along the line most of its cells are on
      const horiz = w >= h, thick = Math.min(w, h) * cs;
      if (thick <= 0.32 && Math.max(w, h) * cs >= 0.3) {
        const line = {}; cells.forEach((c) => { const k = horiz ? c[1] : c[0]; line[k] = (line[k] || 0) + 1; }); const k = +Object.entries(line).sort((a, b) => b[1] - a[1])[0][0], on = cells.filter((c) => (horiz ? c[1] : c[0]) === k).map((c) => (horiz ? c[0] : c[1])), a = Math.min(...on), b = Math.max(...on) + 1;
        out.push(horiz ? [a, k, b - a, 1] : [k, a, 1, b - a]);
      } else {   // round a corner or a bay: its straight stretches, as traced
        const own = new Set(cells.map((c) => c[1] * GW + c[0])); M.glass.forEach((r) => { if (own.has(r[1] * GW + r[0]) && Math.max(r[2], r[3]) * cs >= 0.2) out.push(r.slice(0, 4)); });
      }
    }
    const windows = out.map((r) => {
      const [x, y, w, h] = r, horiz = w >= h, len = Math.max(w, h) * cs, mx = x + (w >> 1), my = y + (h >> 1);
      let side = 0, room = null, onto = 0;
      for (const sd of [-1, 1]) for (let e = 1; e <= 5; e++) { const cx = horiz ? mx : sd < 0 ? x - e : x + w - 1 + e, cy = horiz ? (sd < 0 ? y - e : y + h - 1 + e) : my, v = at(cx, cy); if (INDOOR(v)) { let real = true; for (let g = 1; g <= Math.ceil(0.4 / cs) && real; g++) real = INDOOR(at(horiz ? cx : cx + sd * g, horiz ? cy + sd * g : cy)); if (!real) break;   // a sliver of stray floor outside the wall isn't a room
          if (!side) { side = sd; room = roomNear((cx + 0.5) * M.cell, (cy + 0.5) * M.cell); } break; } if (v === 5) { onto = sd; break; } if (v === 1) break; }
      // how deep the wall is here, from the wall either side of the opening
      let deep = 0; for (const e of [horiz ? x - 2 : y - 2, horiz ? x + w + 1 : y + h + 1]) { let d = 0; for (let q = 0; q < Math.ceil(0.5 / cs); q++) { const c = horiz ? at(e, side < 0 ? y + q : y + h - 1 - q) : at(side < 0 ? x + q : x + w - 1 - q, e); if (c !== 1) break; d++; } deep = Math.max(deep, d); }
      const type = room ? room.type : "other", st = (room && look.rooms && look.rooms[room.id]) || {}, wt = st.window_type;
      const style = windowStyle(type, st, len, look);
      const door = (onto && len >= 0.75) || wt === "full" || (wt == null && len > 2.6 && ["living", "dining", "kitchen", "bedroom"].includes(type) && look.trimDark);
      const head = Math.min(H - 0.22, door ? 2.25 : wt === "sash" ? 2.4 : 2.2), sill = door ? 0 : style.wet ? 1.15 : type === "kitchen" ? 1.08 : type === "bedroom" || type === "study" ? 0.78 : 0.6;
      return { rect: r, horiz, len, side, room: room ? room.id : null, deep: Math.max(1, deep) * cs, sill, head, door: !!door, dress: style.dress, cloth: style.color, sash: wt === "sash" || (wt == null && look.ceiling === "cornice" && !door) };
    }).filter((q) => q.side);
    const extras = (M.exteriorOpenings || []).map((opening) => {
      const room = P.rooms.find((r) => r.id === opening.roomId) || P.rooms.find((r) => r.name === opening.roomName);
      if (!room || ["hall", "terrace"].includes(room.type)) return null;
      const [x, y, w, h] = opening.rect, horiz = w >= h, len = Math.max(w, h) * cs, st = (look.rooms && look.rooms[room.id]) || {}, wt = st.window_type;
      const style = windowStyle(room.type, st, len, look), horizontalWall = opening.wallSide % 2 === 0;
      let onto = false;
      for (let k = 0; k < (horizontalWall ? w : h) && !onto; k++) {
        let left = false;
        for (let e = 0; e <= 8; e++) {
          const cx = opening.wallSide === 1 ? x + w - 1 + e : opening.wallSide === 3 ? x - e : x + k;
          const cy = opening.wallSide === 0 ? y - e : opening.wallSide === 2 ? y + h - 1 + e : y + k;
          const v = at(cx, cy);
          if (v === 5) { onto = true; break; }
          if (v === 1) break;
          if (INDOOR(v)) { if (left) break; continue; }
          left = true;
        }
      }
      const doorRoom = ["living", "dining", "kitchen"].includes(room.type);
      const door = onto || wt === "full" || (doorRoom && len >= 0.75 && wt !== "sash");
      const side = opening.wallSide === 0 || opening.wallSide === 3 ? 1 : -1;
      return {
        rect: opening.rect, horiz, len, side, room: room.id, deep: cs,
        sill: door ? 0 : style.wet ? 1.15 : room.type === "kitchen" ? 1.08 : room.type === "bedroom" || room.type === "study" ? 0.78 : 0.6,
        head: Math.min(H - 0.22, door ? 2.25 : 2.2), door, dress: style.dress, cloth: style.color, sash: wt === "sash",
      };
    }).filter((q) => q && !windows.some((window) => window.room === q.room && window.horiz === q.horiz && window.side === q.side &&
      Math.min(window.rect[0] + window.rect[2], q.rect[0] + q.rect[2]) > Math.max(window.rect[0], q.rect[0]) &&
      Math.min(window.rect[1] + window.rect[3], q.rect[1] + q.rect[3]) > Math.max(window.rect[1], q.rect[1])));
    return windows.concat(extras);
  }

  function windowStyle(type, st, len, look) {
    const wet = type === "bathroom" || type === "utility", cloth = !wet && type !== "kitchen" && type !== "hall" && len >= 0.55, said = st.curtains;
    return {
      wet,
      dress: ["none", "curtains", "blinds", "shutters"].includes(said) ? said : cloth ? "curtains" : wet || type === "kitchen" ? "blinds" : "none",
      color: T.Look.hex(st.curtain_color) || look.curtain,
    };
  }

  // ---- layouts ----
  // A room seen from inside: four walls (0 top, 1 right, 2 bottom, 3 left), what's along each, and how to stand things.
  function survey(room, grid) {
    const mpp = grid.mpp, [x0, y0, x1, y1] = room.px, W = (x1 - x0) * mpp, D = (y1 - y0) * mpp, at = (u, v) => grid.at(x0 + u / mpp, y0 + v / mpp);
    const walls = [0, 1, 2, 3].map((s) => {
      const len = s % 2 ? D : W, step = 0.05, what = [];
      for (let t = step / 2; t < len; t += step) {
        const p = (d) => (s === 0 ? [t, -d] : s === 1 ? [W + d, t] : s === 2 ? [t, D + d] : [-d, t]);
        let v = null; for (let d = -0.3; d <= 0.36 && v === null; d += 0.04) { const c = at(...p(d)); if (c === 1) v = "wall"; else if (c === 0) v = "window"; }
        what.push(v || (at(...p(0.45)) >= 2 ? "door" : "wall"));
      }
      const spans = (ok) => { const out = []; let a = -1; for (let i = 0; i <= what.length; i++) { const y = i < what.length && ok(what[i]); if (y && a < 0) a = i; if (!y && a >= 0) { out.push([a * step, i * step]); a = -1; } } return out; };
      return { s, len, doors: spans((v) => v === "door"), windows: spans((v) => v === "window").filter((q) => q[1] - q[0] > 0.25), solid: spans((v) => v === "wall").map(([a, b]) => [a + (a > 0.1 ? 0.12 : 0), b - (b < len - 0.1 ? 0.12 : 0)]).filter((q) => q[1] - q[0] > 0.3), clear: spans((v) => v !== "door").map(([a, b]) => [a + (a > 0.1 ? 0.12 : 0), b - (b < len - 0.1 ? 0.12 : 0)]) };
    });
    const longest = (list) => list.reduce((b, q) => (!b || q[1] - q[0] > b[1] - b[0] ? q : b), null), items = [], ROT = [0, 270, 180, 90];
    let walkGrid = null;
    const initWalk = () => {
      const WSTEP = Math.min(W, D) < 1.3 ? 0.07 : 0.14, WR = 0.22, wCols = Math.max(2, Math.ceil(W / WSTEP)), wRows = Math.max(2, Math.ceil(D / WSTEP));
      const baseWalk = new Uint8Array(wCols * wRows);
      let baseCount = 0;
      for (let j = 0; j < wRows; j++) for (let i = 0; i < wCols; i++) {
        const u = (i + 0.5) * WSTEP, v = (j + 0.5) * WSTEP;
        if (at(u, v) >= 2 && at(u + WR, v) >= 2 && at(u - WR, v) >= 2 && at(u, v + WR) >= 2 && at(u, v - WR) >= 2) { baseWalk[j * wCols + i] = 1; baseCount++; }
      }
      const doorCells = [];
      for (const w of walls) for (const [a, b] of w.doors) {
        if (b - a <= 0.35) continue;
        const cells = new Set();
        const n = Math.max(1, Math.round((b - a) / 0.1));
        for (let k = 0; k <= n; k++) {
          const t = a + ((b - a) * k) / n;
          const tu = w.s === 0 || w.s === 2 ? t : w.s === 1 ? W - 0.3 : 0.3;
          const tv = w.s === 1 || w.s === 3 ? t : w.s === 0 ? 0.3 : D - 0.3;
          let best = -1, bd = Infinity;
          for (let j = 0; j < wRows; j++) for (let i = 0; i < wCols; i++) if (baseWalk[j * wCols + i]) {
            const d = Math.hypot((i + 0.5) * WSTEP - tu, (j + 0.5) * WSTEP - tv);
            if (d < bd) { bd = d; best = j * wCols + i; }
          }
          if (best >= 0) cells.add(best);
        }
        if (cells.size) doorCells.push([...cells]);
      }
      const minReach = Math.min(Math.round(0.55 / (WSTEP * WSTEP)), Math.max(4, Math.floor(baseCount * 0.15)));
      return { WSTEP, WR, wCols, wRows, baseWalk, baseCount, doorCells, minReach, vis: new Uint8Array(wCols * wRows), q: new Int32Array(wCols * wRows) };
    };
    const api = {
      W, D, walls, items, area: W * D,
      walkable: (list) => {
        if (!walkGrid) walkGrid = initWalk();
        const { WSTEP, WR, wCols, wRows, baseWalk, baseCount, doorCells, minReach, vis, q } = walkGrid;
        if (!doorCells.length || baseCount < 8) return true;
        const rects = list.filter((p) => p && p.type !== "shower").map((p) => p.r);
        const blocked = (idx) => {
          if (!baseWalk[idx]) return true;
          const u = ((idx % wCols) + 0.5) * WSTEP, v = (Math.floor(idx / wCols) + 0.5) * WSTEP;
          for (const r of rects) if (u >= r[0] - WR && u <= r[2] + WR && v >= r[1] - WR && v <= r[3] + WR) return true;
          return false;
        };
        const open = doorCells.map((cs) => cs.filter((sc) => !blocked(sc)));
        if (open.some((cs) => !cs.length)) return false;
        vis.fill(0);
        let head = 0, tail = 0;
        for (const sc of open[0]) { vis[sc] = 1; q[tail++] = sc; }
        while (head < tail) {
          const u = q[head++], ux = u % wCols, uy = (u - ux) / wCols;
          if (ux > 0 && !vis[u - 1] && !blocked(u - 1)) { vis[u - 1] = 1; q[tail++] = u - 1; }
          if (ux + 1 < wCols && !vis[u + 1] && !blocked(u + 1)) { vis[u + 1] = 1; q[tail++] = u + 1; }
          if (uy > 0 && !vis[u - wCols] && !blocked(u - wCols)) { vis[u - wCols] = 1; q[tail++] = u - wCols; }
          if (uy + 1 < wRows && !vis[u + wCols] && !blocked(u + wCols)) { vis[u + wCols] = 1; q[tail++] = u + wCols; }
        }
        for (const cs of open) if (!cs.some((sc) => vis[sc])) return false;
        return tail >= minReach;
      },
      floor: (r) => { const nu = Math.ceil((r[2] - r[0]) / 0.07), nv = Math.ceil((r[3] - r[1]) / 0.07), i = 0.045; for (let b = 0; b <= nv; b++) for (let a = 0; a <= nu; a++) if (at(r[0] + i + ((r[2] - r[0] - 2 * i) * a) / nu, r[1] + i + ((r[3] - r[1] - 2 * i) * b) / nv) < 2) return false; return true; },
      // how far a wall stands into the room's outline (measured outlines are often a few centimetres out)
      proud: (s) => { for (let d = 0; d < 0.24; d += 0.02) { let bad = 0, n = 0; for (const [a, b] of walls[s].solid) for (let t = a + 0.05; t < b; t += 0.1) { const e = d + 0.03; if (t < 0.28 || t > walls[s].len - 0.28) continue; n++; if (at(...(s === 0 ? [t, e] : s === 1 ? [W - e, t] : s === 2 ? [t, D - e] : [e, t])) < 2) bad++; } if (bad <= n * 0.1) return d; } return 0; },
      // interior wall face distance inward from room.px edge s (in metres) across [t - w/2, t + w/2], or null if not a flat solid wall
      wallFace: (s, t, w = 0) => {
        const C = grid.cell, cs = (C || 1) * mpp, step = Math.min(0.015, cs * 0.4), maxIn = Math.min(0.45, (s % 2 ? W : D) * 0.45), minOut = -0.25;
        const n = w > 0.06 ? 5 : 1, ds = [];
        for (let i = 0; i < n; i++) {
          const u = n === 1 ? t : t - w / 2 + 0.02 + ((w - 0.04) * i) / (n - 1);
          const toPx = (d) => (s === 0 ? [x0 + u / mpp, y0 + d / mpp] : s === 1 ? [x1 - d / mpp, y0 + u / mpp] : s === 2 ? [x0 + u / mpp, y1 - d / mpp] : [x0 + d / mpp, y0 + u / mpp]);
          let d = maxIn;
          if (grid.at(...toPx(d)) < 2) return null;
          let hit = null;
          for (d -= step; d >= minOut; d -= step) {
            const [px, py] = toPx(d), c = grid.at(px, py);
            if (c === 1) {
              if (C) {
                const cx = Math.floor(px / C), cy = Math.floor(py / C);
                hit = s === 0 ? ((cy + 1) * C - y0) * mpp : s === 2 ? (y1 - cy * C) * mpp : s === 3 ? ((cx + 1) * C - x0) * mpp : (x1 - cx * C) * mpp;
              } else hit = d + step;
              break;
            }
            if (c < 2) return null;
          }
          if (hit === null) return null;
          ds.push(hit);
        }
        if (Math.max(...ds) - Math.min(...ds) > (C ? 0.01 : step * 1.5)) return null;
        return Math.max(...ds);
      },
      span: (s, kind = "solid") => longest(walls[s][kind]), across: (s) => (s % 2 ? W : D),
      // stand a piece with its back to wall s: t metres along it, d metres from the wall to the piece's middle
      put(type, s, t, d, o = {}) {
        const u = s === 0 || s === 2 ? t : s === 1 ? W - d : d, v = s === 1 || s === 3 ? t : s === 0 ? d : D - d, it = Object.assign({ room: room.id, type, x: x0 + u / mpp, y: y0 + v / mpp, rot: (ROT[s] + (o.turn || 0)) % 360 }, o); delete it.turn; items.push(it); return it;
      },
      at(type, u, v, rot, o = {}) { const it = Object.assign({ room: room.id, type, x: x0 + u / mpp, y: y0 + v / mpp, rot }, o); items.push(it); return it; },
      corners() { return [[0.42, 0.42], [W - 0.42, 0.42], [W - 0.42, D - 0.42], [0.42, D - 0.42]].map(([u, v], i) => ({ u, v, i })); },
      nearDoor(u, v, r) { return walls.some((w) => w.doors.some(([a, b]) => { const m = Math.max(a, Math.min(b, w.s % 2 ? v : u)), p = w.s === 0 ? [m, 0] : w.s === 1 ? [W, m] : w.s === 2 ? [m, D] : [0, m]; return Math.hypot(p[0] - u, p[1] - v) < r; })); },
      nearWindow(u, v, r) { return walls.some((w) => w.windows.some(([a, b]) => { const m = Math.max(a, Math.min(b, w.s % 2 ? v : u)), p = w.s === 0 ? [m, 0] : w.s === 1 ? [W, m] : w.s === 2 ? [m, D] : [0, m]; return Math.hypot(p[0] - u, p[1] - v) < r; })); },
      // free of the pieces already standing (centre distance is enough for the small things this is asked about)
      free(u, v, r) { return !items.some((it) => { if (it.type === "rug") return false; const q = T.Interior.sizeOf(it); if (!q) return false; const turned = Math.round((it.rot || 0) / 90) % 2, hw = (turned ? q[1] : q[0]) / 2, hd = (turned ? q[0] : q[1]) / 2, iu = (it.x - x0) * mpp, iv = (it.y - y0) * mpp; return Math.abs(iu - u) < hw + r && Math.abs(iv - v) < hd + r; }); },
    };
    return api;
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), mid = (q) => (q[0] + q[1]) / 2, size = (q) => (q ? q[1] - q[0] : 0);
  // the spot in a span nearest to t for something `w` wide
  const within = (q, t, w) => clamp(t, q[0] + w / 2, Math.max(q[0] + w / 2, q[1] - w / 2));

  // The basics a bathroom needs (a bath or shower, a basin, a WC), chosen together so that all of them fit: tried in
  // every place along the walls, clear of the doors and of the space needed to stand at each one. A room that's nearly
  // all doorways gets a second try right up to the door frames, then one where the bath may take the edge of a doorway
  // as long as 0.6 m of it stays open.
  function suite(S, wcOnly) {
    const want = wcOnly || S.area < 2.5 ? 2 : 3;
    let most = null;
    for (const [side, open] of [[0.17, 0], [0.02, 0], [0.02, 0.6]]) { const q = suiteOf(S, side, open, wcOnly); if (q && q.length >= want) return q; if (q && (!most || q.length > most.length)) most = q; }
    // no room for all three: a toilet and a basin come before a shower with nowhere to wash your hands
    if (most && most.length === 2 && !most.some((q) => q.type === "vanity")) for (const [side, open] of [[0.17, 0], [0.02, 0], [0.02, 0.6]]) { const q = suiteOf(S, side, open, true); if (q && q.length === 2) return q; }
    // a narrow room walked through end to end: a short-projection toilet leaves a way past where a full-size one can't
    if (S.area < 5.5 && !(most && most.length > 1)) for (const [side, open] of [[0.17, 0], [0.02, 0]]) { const q = suiteOf(S, side, open, true, SHORT_WC); if (q && q.length === 2) return q; if (q && !most) most = q; }
    // too narrow for even a short-projection toilet beside the walk-through: keep a slim basin rather than leaving the room bare
    if (!most && !wcOnly && S.area >= 1.9 && S.area < 5.5) for (const [side, open] of [[0.17, 0], [0.02, 0]]) { const q = suiteOf(S, side, open, true, 0); if (q) return q; }
    return most;
  }
  const SHORT_WC = 0.48;
  function suiteOf(S, side, open, wcOnly, wcDepth = 0.72) {
    const small = S.area < 5.5, door = small ? 0.27 : 0.53, stand = small ? 0.25 : 0.62, E = S.walls.map((w) => 0.02 + S.proud(w.s)), len = (s) => (s % 2 ? S.D : S.W);
    const rect = (s, t, w, d) => (s === 0 ? [t - w / 2, E[0], t + w / 2, E[0] + d] : s === 2 ? [t - w / 2, S.D - E[2] - d, t + w / 2, S.D - E[2]] : s === 1 ? [S.W - E[1] - d, t - w / 2, S.W - E[1], t + w / 2] : [E[3], t - w / 2, E[3] + d, t + w / 2]);
    const front = (s, r) => (s === 0 ? [r[0], r[3], r[2], r[3] + stand] : s === 2 ? [r[0], r[1] - stand, r[2], r[1]] : s === 1 ? [r[0] - stand, r[1], r[0], r[3]] : [r[2], r[1], r[2] + stand, r[3]]);
    const hit = (a, b) => a[0] < b[2] - 0.01 && b[0] < a[2] - 0.01 && a[1] < b[3] - 0.01 && b[1] < a[3] - 0.01;
    const ways = S.walls.flatMap((w) => w.doors.filter(([a, b]) => b - a > 0.35).map(([a, b]) => { a -= side; b += side; return w.s === 0 ? [a, -1, b, door] : w.s === 2 ? [a, S.D - door, b, S.D + 1] : w.s === 1 ? [S.W - door, a, S.W + 1, b] : [-1, a, door, b]; }));
    const inDoors = S.walls.flatMap((w) => w.doors.map(([a, b]) => { const m = (a + b) / 2; return w.s === 0 ? [m, 0] : w.s === 2 ? [m, S.D] : w.s === 1 ? [S.W, m] : [0, m]; }));
    const spots = (type, w, d, corner) => {
      const out = [];
      for (let s = 0; s < 4; s++) {
        const n = len(s), a = w / 2 + E[s % 2 ? 0 : 3], b = n - w / 2 - E[s % 2 ? 2 : 1]; if (b < a - 0.001 || S.across(s) < d + (small ? 0.25 : 0.45)) continue;
        const at = corner ? [a, b] : Array.from({ length: Math.floor((b - a) / 0.08) + 1 }, (_, i) => a + i * 0.08).concat(b);
        for (const t of at) {
          const r = rect(s, t, w, d), behind = S.walls[s].solid.reduce((k, q) => k + Math.max(0, Math.min(q[1], t + w / 2) - Math.max(q[0], t - w / 2)), 0);
          const across = ways.filter((q) => hit(r, q)), fine = !across.length || (open && corner && across.every((q) => { const tall = q[0] < 0 || q[2] > S.W, i = tall ? 1 : 0, left = Math.max(Math.min(r[i], q[i + 2]) - q[i], q[i + 2] - Math.max(r[i + 2], q[i])); return left >= open; }));
          if (behind < w * 0.7 || !fine || !S.floor(r)) continue;
          const onWin = type === "vanity" && S.walls[s].windows.some(([wa, wb]) => Math.min(wb + 0.06, t + w / 2) > Math.max(wa - 0.06, t - w / 2));
          const f = front(s, r), c = [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2]; out.push({ type, s, t, w, d, e: E[s], r, f, onWin, away: Math.min(2.5, ...inDoors.map((q) => Math.hypot(q[0] - c[0], q[1] - c[1]))), facing: S.walls[(s + 2) % 4].doors.some((q) => q[0] < t && q[1] > t) });
        }
      }
      return out;
    };
    const ok = (a, b) => !hit(a.r, b.r) && !hit(a.r, b.f) && !hit(a.f, b.r);
    const wet = wcOnly || S.area < 2.5 ? [] : [[1.7, 0.75, 0.9], [1.6, 0.7, 0.7], [1.5, 0.7, 0.5]].flatMap(([w, d, v]) => spots("bath", w, d, true).map((q) => Object.assign(q, { v: S.area < 3.1 ? 0.2 : v })))
      .concat([[0.9, 0.9, 0.55], [0.8, 0.8, 0.4]].flatMap(([w, d, v]) => spots("shower", w, d, true).map((q) => Object.assign(q, { v }))));
    const wcs = wcDepth ? spots("wc", 0.42, wcDepth) : [], basins = [S.area > 6.5 ? [1.3, 0.55] : null, S.area > 3.6 ? [0.9, 0.55] : null, [0.62, 0.55], [0.48, 0.55], small ? [0.62, 0.36] : null, small ? [0.44, 0.36] : null].filter(Boolean).flatMap(([w, d]) => spots("vanity", w, d));
    let best = null;
    const weigh = (list, q) => { if (best && q <= best.q) return; const items = list.filter(Boolean); if (!S.walkable(items)) return; best = { q, list: items }; };
    if (!wcDepth) {
      for (const b of basins) weigh([b], 1 + b.w * 0.8 + (b.facing ? 0.35 : 0) + b.away * 0.1 - (b.onWin ? 1.8 : 0));
      return best && best.list;
    }
    for (const w of wet.concat(null)) for (const c of wcs) {
      if (w && !ok(w, c)) continue;
      if (!S.walkable(w ? [w, c] : [c])) continue;
      const base = (w ? 3 + w.v + w.away * 0.2 : 0) + 2 - (c.facing ? 0.5 : 0) + c.away * 0.1;
      weigh([w, c], base);
      if (!best || best.q < base + 2 + 1.1 + 0.5 + 0.35) for (const b of basins) { if ((w && !ok(w, b)) || !ok(c, b)) continue; weigh([w, c, b], base + 2 + b.w * 0.8 + (b.facing ? 0.35 : 0) + (b.s === c.s ? 0.25 : 0) - (b.onWin ? 1.8 : 0)); }
    }
    return best && best.list;
  }

  const LAY = {
    living(S, L, home) {
      // the focal wall (television) and the sofa facing it, along whichever pair of walls works best
      let best = null;
      for (let s = 0; s < 4; s++) {
        const o = (s + 2) % 4, f = S.span(o), b = S.span(s, "clear"), gap = S.across(s), wide = s % 2 ? S.D : S.W; if (!f || !b) continue;
        const len = Math.min(2.7, Math.max(1.5, Math.min(wide - 1.0, size(b)))), t = within(b, within(f, wide / 2, 2.1), len), q = Math.min(2.2, size(f)) * 1.4 + Math.min(2.6, size(b)) - (gap < 2.9 ? 3 : 0) - Math.max(0, gap - 5.2) * 0.25 - Math.abs(t - mid(f)) * 0.8 - S.walls[s].windows.length * 0.2 - S.walls[o].windows.length * 1.2;
        if (!best || q > best.q) best = { q, s, o, f, b, gap, wide, len, t };
      }
      if (!best) return;
      const { s, o, f, gap, wide, len } = best, t = best.t, back = clamp(gap - 4.1, 0, 2.6), sofaD = back + 0.52 + (back ? 0 : 0.03), front = Math.min(gap - 1.1, sofaD + 0.47 + 0.42 + 0.35);
      const rugW = Math.min(wide - 0.6, len + 1.1), rugD = Math.min(gap - 0.9, 2.5);
      S.put("rug", s, t, front, { w: rugW, d: rugD, color: L.rug, line: L.rugLine });
      S.put("sofa", s, t, sofaD, { len, color: L.sofa, cushions: L.cushions });
      S.put(len > 2.2 ? "coffeeRound" : "coffee", s, t, front, len > 2.2 ? { r: 0.5 } : { w: 1.05, d: 0.6 });
      if (size(f) >= 1.7) S.put("tv", o, within(f, t, Math.min(2.1, size(f))), 0.1, { len: Math.min(2.1, size(f)), unit: true });
      // armchairs beside the table, turned in towards it
      const side = (k) => t + k * (len / 2 + 0.15);
      [-1, 1].forEach((k) => { const a = side(k) + k * 0.28; if (a < 0.55 || a > wide - 0.55 || gap < 3.3) return; const it = S.put("armchair", s, a, Math.min(gap - 0.8, front + 0.5), { color: L.chair, cushion: L.chairCushion }); it.rot = (it.rot + 180 + (s % 2 ? -1 : 1) * k * (s === 0 || s === 1 ? 1 : -1) * 62 + 720) % 360; });
      // a table with a lamp at one end of the sofa, a standing lamp at the other
      const ends = [-1, 1].map((k) => ({ k, a: t + k * (len / 2 + 0.32) })).filter((e) => e.a > 0.3 && e.a < wide - 0.3);
      if (ends[0]) S.put("sideTable", s, ends[0].a, sofaD - 0.15, {}); if (ends[1]) S.put("floorLamp", s, ends[1].a, sofaD - 0.2, {});
      // joinery on what's left of the walls
      const spare = [0, 1, 2, 3].filter((k) => k !== s && k !== o).map((k) => ({ k, q: S.span(k) })).filter((e) => size(e.q) > 1.2).sort((a, b) => size(b.q) - size(a.q));
      if (spare[0]) S.put(size(spare[0].q) > 1.9 && S.area > 18 ? "shelving" : "sideboard", spare[0].k, mid(spare[0].q), 0.24, { len: Math.min(2.2, size(spare[0].q) - 0.2), color: L.lacquer });
      if (spare[1]) S.put("sideboard", spare[1].k, mid(spare[1].q), 0.26, { len: Math.min(1.9, size(spare[1].q) - 0.2), color: L.lacquer });
      if (back > 1.3) S.put("console", s, t, sofaD - 0.72, { len: Math.min(1.6, len - 0.4), mirror: false });
      LAY.greenery(S, 1);
      // a long room has space for a table as well when the home has no dining room
      if (wide > len + 4.2 && !home.has.dining) { const u = t > wide / 2 ? 1.6 : wide - 1.6; S.put("table", s, u, gap / 2, { w: Math.min(1.8, gap - 1.6), d: 0.95, chairs: 2, pendants: 2, chairColor: L.seat, turn: 90 }); }
      if (S.area > 20) S.put("ottoman", s, t, Math.min(gap - 0.75, front + 1.0), { w: 0.75, d: 0.6, color: L.accent });
    },
    bedroom(S, L, home, room) {
      const small = Math.min(S.W, S.D) < 2.45 || S.area < 7.5, bw = small ? 0.95 : S.area < 11 ? 1.4 : S.area < 15 ? 1.6 : 1.85, bl = small ? clamp(Math.max(S.W, S.D) - 0.22, 1.72, 1.95) : 2.1; let best = null;
      for (let s = 0; s < 4; s++) for (const kind of ["solid", "clear"]) {
        const q = S.span(s, kind), wide = s % 2 ? S.D : S.W, gap = S.across(s); if (size(q) < bw + 0.12 || gap < bl + (small ? 0.18 : 0.55) || (gap < bl + 0.5 && wide < bw + 0.6)) continue;
        const t = within(q, wide / 2, Math.min(size(q), bw + (small ? 0.1 : 1.3))), o = (s + 2) % 4, v = Math.min(size(q), bw + 1.4) * 1.2 - Math.abs(t - wide / 2) * 1.3 + Math.min(2, gap - bl) * 0.7 + S.walls[o].windows.length * 0.25 - (kind === "clear" ? 1.6 : 0) + (S.walls[(s + 1) % 4].windows.length + S.walls[(s + 3) % 4].windows.length) * 0.5;
        if (!best || v > best.v) best = { v, s, q, t: small ? within(q, q[0] < 0.2 ? 0 : wide, bw + 0.1) : t, wide, gap };
      }
      if (!best) return;
      const { s, t, wide, gap } = best, c = L.headboard;
      if (!home.carpet(room)) S.put("rug", s, t, Math.min(gap - 0.8, bl + 0.05), { w: Math.min(wide - 0.4, bw + 1.2), d: 1.7, color: L.rug, line: L.rugLine });
      S.put("bed", s, t, bl / 2 + 0.09, { w: bw, l: bl, color: c, accent: L.bedAccent, throw: L.throw });
      [-1, 1].forEach((k) => { const a = t + k * (bw / 2 + 0.42); if (a > 0.32 && a < wide - 0.32) S.put("nightstand", s, a, 0.25, { color: L.bedside }); });
      if (gap - bl > 1.5 && !small) S.put("bench", s, t, bl + 0.42, { len: Math.min(1.4, bw), color: L.sofa });
      const spare = [0, 1, 2, 3].filter((k) => k !== s).map((k) => ({ k, q: S.span(k) })).filter((e) => size(e.q) > 0.95).sort((a, b) => size(b.q) - size(a.q));
      const w = spare.find((e) => (e.k === (s + 2) % 4 ? gap - bl : (e.k % 2 ? S.W : S.D) - (wide - Math.abs(t - (e.k === (s + 1) % 4 || e.k === 1 || e.k === 2 ? wide : 0)))) > -9);
      if (w && !home.has.wardrobe) S.put("wardrobe", w.k, w.q[0] < 0.2 ? w.q[0] + Math.min(2.4, size(w.q)) / 2 : w.q[1] - Math.min(2.4, size(w.q)) / 2, 0.33, { len: Math.min(small ? 1.2 : 2.4, size(w.q)) });
      const d = spare.filter((e) => e !== w || home.has.wardrobe)[0];
      if (d && S.area > 10) S.put("dresser", d.k, mid(d.q), 0.27, { len: Math.min(1.5, size(d.q) - 0.1), dressed: true });
      if (S.area > 15) { const e = S.corners().filter((q) => S.nearWindow(q.u, q.v, 1.6) && !S.nearDoor(q.u, q.v, 1.1) && S.free(q.u + (q.u < 1 ? 0.25 : -0.25), q.v + (q.v < 1 ? 0.25 : -0.25), 0.5))[0]; if (e) { const u = e.u + (e.u < 1 ? 0.25 : -0.25), v = e.v + (e.v < 1 ? 0.25 : -0.25); S.at("armchair", u, v, (Math.atan2(S.W / 2 - u, S.D / 2 - v) * 180) / Math.PI, { color: L.chair, cushion: L.chairCushion }); } }
      if (S.area > 12) LAY.greenery(S, 1);
    },
    kitchen(S, L, home) {
      // units along the longest wall without a doorway, turning the corner on to the next if there's room
      const run = [0, 1, 2, 3].map((k) => ({ k, q: S.span(k, "clear"), solid: size(S.span(k)) })).filter((e) => size(e.q) > 1.2).sort((a, b) => Math.min(4.2, size(b.q)) + b.solid * 0.5 - Math.min(4.2, size(a.q)) - a.solid * 0.5)[0]; if (!run) return;
      const { k, q } = run, gap = S.across(k), wide = k % 2 ? S.D : S.W, Lr = Math.min(4.4, size(q)), at0 = q[0] < 0.2, t = size(q) > Lr + 0.3 ? (at0 ? q[0] + Lr / 2 : q[1] - Lr / 2) : mid(q);
      const main = S.put("counter", k, t, 0.34, { len: Lr, hob: true, color: L.cabinet, tall: Lr > 3 });
      // the return: starts beyond the first run, on the side wall it touches
      for (const n of [(k + 1) % 4, (k + 3) % 4]) {
        const w = S.walls[n], high = (n === 1 || n === 3) ? (k === 0 ? 0 : S.D) : (k === 3 ? 0 : S.W), from = Math.abs(high) < 0.01 ? 0 : 1, sp = w.clear.find((p) => (from ? p[1] > high - 0.3 : p[0] < 0.3)), touches = from ? (n % 2 ? S.D : S.W) : 0; if (!sp || size(sp) < 2.1) continue;
        const near = (n === 1 && t + Lr / 2 > wide - 0.4) || (n === 3 && t - Lr / 2 < 0.4) || (n === 0 && t - Lr / 2 < 0.4) || (n === 2 && t + Lr / 2 > wide - 0.4); if (!near || (gap < 2.6 && size(sp) < 2.6)) continue;
        const l = Math.min(2.4, size(sp) - 0.72); if (l < 1.1) continue;
        S.put("counter", n, from ? touches - 0.7 - l / 2 : 0.7 + l / 2, 0.34, { len: l, hob: false, color: L.cabinet });
        main.tallAt = (n === 1 && k === 0) || (n === 3 && k === 2) || (n === 2 && k === 3) || (n === 0 && k === 1) ? -1 : 1;   // the tall unit goes at the end away from the corner
        break;
      }
      const room = gap - 0.7, eat = !home.has.dining;
      if (room >= 2.75 && Lr > 2.2 && S.area > 13) { const len = Math.min(2.4, Lr - 0.4, wide - 1.8); if (len >= 1.3) S.put("island", k, clamp(t, len / 2 + 0.8, wide - len / 2 - 0.8), 0.68 + 1.05 + 0.5, { w: 0.95, d: len, turn: 90, color: L.island, seat: L.seat, pendants: 2 }); if (eat && gap > 5.6) S.put("table", k, wide / 2, Math.min(gap - 1.2, 4.6), { w: Math.min(2, wide - 1.4), d: 0.95, chairs: 3, pendants: 0, chairColor: L.seat }); }
      else if (room >= 1.75 && wide > 1.9) S.put("table", k, clamp(t, 1.0, wide - 1.0), 0.7 + room / 2 + 0.05, { w: clamp(wide - 1.7, 1.1, 1.8), d: 0.8, chairs: wide > 3.4 ? 2 : 1, pendants: wide > 3 ? 2 : 1, chairColor: L.seat });
      if (S.area > 12) LAY.greenery(S, 1);
    },
    dining(S, L) {
      const along = S.W >= S.D, l = Math.max(S.W, S.D), g = Math.min(S.W, S.D), w = clamp(l - 1.9, 1.3, 2.4), n = w > 1.9 ? 3 : 2;
      S.at("rug", S.W / 2, S.D / 2, along ? 0 : 90, { w: Math.min(l - 0.6, w + 1.3), d: Math.min(g - 0.5, 2.5), color: L.rug, line: L.rugLine });
      S.at("table", S.W / 2, S.D / 2, along ? 0 : 90, { w, d: g > 3 ? 1.0 : 0.85, chairs: n, pendants: 2, chairColor: L.seat });
      const q = [0, 1, 2, 3].map((k) => ({ k, q: S.span(k) })).filter((e) => size(e.q) > 1.3).sort((a, b) => S.across(b.k) - S.across(a.k) || size(b.q) - size(a.q))[0];
      if (q && S.across(q.k) > 2.9) S.put("sideboard", q.k, mid(q.q), 0.25, { len: Math.min(2, size(q.q) - 0.2), color: L.lacquer });
      LAY.greenery(S, 1);
    },
    bathroom(S, L, _home, room) {
      const tile = ((L && L.rooms && room && L.rooms[room.id] && L.rooms[room.id].tiles) || (room && room.tiles)) === "none" ? 0 : 0.02;
      const wcOnly = /\b(wc|w\.c\.|toilet|cloak(?:room)?|powder|lavatory|loo)\b/i.test((room && room.name) || "") && !/bath|shower|en.?suite/i.test((room && room.name) || "");
      const set = suite(S, wcOnly);
      if (set && (set.length >= 2 || (set.length === 1 && !wcOnly && S.area >= 1.9))) {
        for (const q of set) S.put(q.type, q.s, q.t, q.d / 2 + q.e, Object.assign({ sure: true }, q.type === "bath" ? { len: q.w, w: q.d } : q.type === "shower" ? { w: q.w, d: q.d } : q.type === "vanity" ? Object.assign({ len: q.w, basins: q.w > 1.2 ? 2 : 1 }, q.d < 0.5 ? { d: q.d } : {}, q.onWin ? { mirror: false } : {}) : q.type === "wc" && q.d < 0.72 ? { d: q.d } : {}));
        // a towel rail on a bare stretch of wall
        const bare = [0, 1, 2, 3].flatMap((s) => S.walls[s].solid.flatMap(([a, b]) => { let from = a; const cuts = set.filter((q) => { const n = s === 0 ? q.r[1] < 0.4 : s === 2 ? q.r[3] > S.D - 0.4 : s === 1 ? q.r[2] > S.W - 0.4 : q.r[0] < 0.4; return n; }).map((q) => (s % 2 ? [q.r[1], q.r[3]] : [q.r[0], q.r[2]])).sort((x, y) => x[0] - y[0]), out = []; for (const c of cuts.concat([[b, b]])) { if (Math.min(c[0], b) - from > 0.7) out.push({ s, t: (from + Math.min(c[0], b)) / 2, l: Math.min(c[0], b) - from }); from = Math.max(from, c[1]); } return out; })).sort((x, y) => y.l - x.l)[0];
        if (bare && (S.area > 3 || set.length === 1)) { const d = S.wallFace(bare.s, bare.t, 0.5); if (d !== null) S.put("towels", bare.s, bare.t, d + tile, {}); }
        return;
      }
      // a cloakroom: the WC on the wall away from the door, and a small basin if there's a wall for it
      if (S.area < 1.9 || wcOnly) {
        const k = [0, 1, 2, 3].map((s) => ({ s, q: S.span(s, "clear"), d: S.walls[s].doors.length, o: S.walls[(s + 2) % 4].doors.length })).filter((e) => size(e.q) > 0.44).sort((a, b) => a.d - b.d || b.o - a.o || S.across(b.s) - S.across(a.s))[0]; if (!k) return;
        S.put("wc", k.s, mid(k.q), 0.37, { fromPlan: true });
        const n = [(k.s + 1) % 4, (k.s + 3) % 4].map((s) => ({ s, q: S.span(s) })).filter((e) => size(e.q) > 1.3 && S.across(e.s) > 1.0)[0]; if (n) S.put("vanity", n.s, k.s === 0 || k.s === 3 ? n.q[1] - 0.3 : n.q[0] + 0.3, 0.25, { len: 0.45, basins: 1 }); return;
      }
      const far = [0, 1, 2, 3].map((k) => ({ k, q: S.span(k, "clear"), d: S.walls[k].doors.length })).sort((a, b) => a.d - b.d || size(a.q) - size(b.q)); let tub = null;
      for (const e of far) { const l = size(e.q); if (l >= 1.55 && S.across(e.k) >= 1.75 && l <= 2.6) { tub = e; break; } }
      if (!tub) tub = far.find((e) => size(e.q) >= 1.6 && S.across(e.k) >= 1.75);
      if (tub) S.put("bath", tub.k, mid(tub.q), 0.47, { len: Math.min(1.7, size(tub.q) - 0.14), w: 0.72 });
      else { const c = S.corners().filter((q) => !S.nearDoor(q.u, q.v, 0.75))[0]; if (c && S.area > 2) S.at("shower", c.u < S.W / 2 ? 0.45 : S.W - 0.45, c.v < S.D / 2 ? 0.45 : S.D - 0.45, c.v < S.D / 2 ? 0 : 180, { w: 0.85, d: 0.85 }); }
      // a door on the next wall, right by the corner: keep off the end of this one
      const clearOf = (k, q) => {
        const len = k % 2 ? S.D : S.W, near = (w) => S.walls[w].doors.some(([a, b]) => (k === 1 || k === 2 ? b > S.walls[w].len - 0.65 : a < 0.65)), lo = k % 2 ? 0 : 3, hi = k % 2 ? 2 : 1;
        return [near(lo) ? Math.max(q[0], 0.28) : q[0], near(hi) ? Math.min(q[1], len - 0.28) : q[1]];
      };
      const rest = [0, 1, 2, 3].filter((k) => !tub || k !== tub.k).map((k) => { const back = tub && (k + 2) % 4 !== tub.k ? 0.95 : 0; let q = S.span(k); if (q && back) { const near = (k % 2 === 0 ? (tub.k === 3 ? 0 : 1) : tub.k === 0 ? 0 : 1), len = k % 2 ? S.D : S.W; q = near ? [q[0], Math.min(q[1], len - back)] : [Math.max(q[0], back), q[1]]; } return { k, q: q && clearOf(k, q) }; }).filter((e) => size(e.q) > 0.45).sort((a, b) => size(b.q) - size(a.q));
      if (rest[0]) { const q = rest[0].q, l = size(q), both = l > 1.5 || (l > 0.92 && !(rest[1] && size(rest[1].q) > 0.6)), v = Math.min(l > 2.3 ? 1.4 : 0.9, both ? (l > 1.5 ? l - 0.75 : l - 0.46) : l - 0.05); if (v >= 0.45) S.put("vanity", rest[0].k, both ? q[0] + v / 2 : mid(q), 0.27, { len: v, basins: v > 1.2 ? 2 : 1 }); const w = both ? { k: rest[0].k, t: q[1] - (l > 1.5 ? 0.36 : 0.21) } : rest[1] && { k: rest[1].k, t: mid(rest[1].q) }; if (w) S.put("wc", w.k, w.t, 0.37); }
      if (rest[1] && S.area > 4.5) { const d = S.wallFace(rest[1].k, mid(rest[1].q), 0.5); if (d !== null) S.put("towels", rest[1].k, mid(rest[1].q), d + tile, {}); }
    },
    hall(S, L) {
      const wide = Math.min(S.W, S.D), long = Math.max(S.W, S.D), along = S.W >= S.D;
      if (long > 2.2 && wide > 1.0) S.at("rug", S.W / 2, S.D / 2, along ? 0 : 90, { w: Math.min(long - 0.7, 3.6), d: Math.min(0.85, wide - 0.4), color: L.rug, line: L.rugLine });
      const q = [0, 1, 2, 3].map((k) => ({ k, q: S.span(k) })).filter((e) => size(e.q) > 1.0 && S.across(e.k) > 1.35).sort((a, b) => size(b.q) - size(a.q))[0];
      if (q) S.put("console", q.k, mid(q.q), 0.2, { len: clamp(size(q.q) - 0.2, 0.8, 1.5), lamp: true });
      if (S.area > 8) LAY.greenery(S, 1);
    },
    study(S, L) {
      const wall = [0, 1, 2, 3].map((k) => ({ k, q: S.span(k) })).filter((e) => size(e.q) > 1.1).sort((a, b) => size(b.q) - size(a.q));
      const k = wall[0] ? wall[0].k : 0, gap = S.across(k), wide = k % 2 ? S.D : S.W;
      if (wall[0] && gap > 2.6) {
        S.put("bookcase", wall[0].k, mid(wall[0].q), 0.19, { len: Math.min(2.8, size(wall[0].q) - 0.1) });
        if (S.area > 7) S.put("rug", k, wide / 2, gap / 2 + 0.2, { w: Math.min(wide - 0.7, 2.6), d: Math.min(gap - 0.9, 1.9), color: L.rug, line: L.rugLine });
        S.put("desk", k, wide / 2, clamp(gap * 0.5, 1.55, gap - 1.0), { w: clamp(wide - 1.4, 1.1, 1.6) });
      } else {
        const dw = [0, 1, 2, 3].map((s) => ({ s, q: S.span(s, "clear"), win: S.walls[s].windows.length > 0 })).filter((e) => size(e.q) >= 0.95 && S.across(e.s) >= 1.45).sort((a, b) => (b.win ? 1 : 0) - (a.win ? 1 : 0) || size(b.q) - size(a.q))[0];
        if (dw) S.put("desk", dw.s, mid(dw.q), 0.64, { w: clamp(size(dw.q) - (S.area < 5.5 ? 0.55 : 0.2), 0.9, 1.4) });
        else if (gap > 2.6) S.put("desk", k, wide / 2, clamp(gap * 0.5, 1.55, gap - 1.0), { w: clamp(wide - 1.4, 1.1, 1.6) });
        const bk = wall.find((e) => !dw || e.k !== dw.s);
        if (bk) S.put("bookcase", bk.k, mid(bk.q), 0.19, { len: Math.min(2.8, size(bk.q) - 0.1) });
        if (S.area > 7) S.put("rug", k, wide / 2, gap / 2 + 0.2, { w: Math.min(wide - 0.7, 2.6), d: Math.min(gap - 0.9, 1.9), color: L.rug, line: L.rugLine });
      }
      if (S.area > 11) { const c = S.corners().filter((q) => !S.nearDoor(q.u, q.v, 1.1) && S.free(q.u, q.v, 0.45))[0]; if (c) S.at("armchair", c.u + (c.u < 1 ? 0.15 : -0.15), c.v + (c.v < 1 ? 0.15 : -0.15), (Math.atan2(S.W / 2 - c.u, S.D / 2 - c.v) * 180) / Math.PI, { color: L.chair, cushion: L.chairCushion }); }
      LAY.greenery(S, 1);
    },
    wardrobe(S, L) {
      const w = [0, 1, 2, 3].map((k) => ({ k, q: S.span(k) })).filter((e) => size(e.q) > 0.9).sort((a, b) => size(b.q) - size(a.q));
      if (w[0]) S.put("wardrobe", w[0].k, mid(w[0].q), 0.33, { len: Math.min(3.6, size(w[0].q)) });
      const o = w.find((e) => e.k === (w[0].k + 2) % 4); if (o && S.across(o.k) > 2.2) S.put("dresser", o.k, mid(o.q), 0.27, { len: Math.min(1.5, size(o.q)), dressed: true });
      if (S.area > 6) S.at("ottoman", S.W / 2, S.D / 2, S.W >= S.D ? 0 : 90, { w: 0.9, d: 0.5, color: L.accent });
    },
    utility(S, L) {
      const w = [0, 1, 2, 3].map((k) => {
        const q = S.span(k, "clear"), lo = S.proud(k % 2 ? 0 : 3) + 0.02, hi = S.walls[k].len - S.proud(k % 2 ? 2 : 1) - 0.02;
        return { k, q: q && [Math.max(q[0], lo), Math.min(q[1], hi)], lo, hi };
      }).filter((e) => size(e.q) >= 0.6).sort((a, b) => size(b.q) - size(a.q))[0];
      if (!w) return;
      const span = size(w.q), len = Math.min(2.8, span < 0.85 ? Math.max(0.6, span - 0.08) : span);
      const t = w.q[0] <= w.lo + 0.05 && w.q[1] < w.hi - 0.05 ? w.q[0] + len / 2 : w.q[1] >= w.hi - 0.05 && w.q[0] > w.lo + 0.05 ? w.q[1] - len / 2 : mid(w.q);
      S.put("counter", w.k, t, 0.32 + S.proud(w.k), { len, color: L.cabinet });
    },
    terrace(S, L) {
      const long = Math.max(S.W, S.D), g = Math.min(S.W, S.D), along = S.W >= S.D, pt = (a, b) => (along ? [a, b] : [b, a]);
      if (g > 1.5) S.at("roundTable", ...pt(long > 5 ? 1.6 : long / 2, g / 2), 0, { r: g > 2.2 ? 0.5 : 0.35, chairs: g > 2.2 ? 4 : 2 });
      if (long > 5.4 && g > 2) [0, 1].forEach((i) => S.at("lounger", ...pt(long - 1.1 - i * 1.0, g / 2), along ? 180 : 90, {}));
      const e = [0, 1, 2, 3].filter((k) => S.across(k) === g).map((k) => k)[0]; if (g > 1.9 && e != null) S.put("planter", e, long / 2, 0.3, { len: Math.min(3.2, long - 1.4), w: 0.42 });
    },
    garage() {},
    other(S, L, home, room) { if (S.area > 9) LAY.living(S, L, { has: { dining: true } }, room); else if (S.area > 4) { const w = S.span(0) ? 0 : 2; const q = S.span(w); if (q) S.put("sideboard", w, mid(q), 0.26, { len: clamp(size(q) - 0.3, 0.8, 1.6), color: L.lacquer }); S.at("armchair", S.W * 0.5, S.D * 0.6, 180, { color: L.chair, cushion: L.chairCushion }); } },
    // a plant or two in corners by the light
    greenery(S, n) { S.corners().filter((q) => !S.nearDoor(q.u, q.v, 0.95) && S.free(q.u, q.v, 0.26)).sort((a, b) => (S.nearWindow(b.u, b.v, 1.5) ? 1 : 0) - (S.nearWindow(a.u, a.v, 1.5) ? 1 : 0)).slice(0, n).forEach((q) => S.at("plant", q.u, q.v, 0)); },
  };

  // one room's furniture; an open-plan space is split along its length and each part arranged as its own kind of room
  function layout(room, grid, look, home) {
    const parts = [], [x0, y0, x1, y1] = room.px, W = (x1 - x0) * grid.mpp, D = (y1 - y0) * grid.mpp, kinds = [room.type, ...(room.uses || [])];
    // a very large living space is furnished as several: a table, a second place to sit, a corner to work in
    const long = Math.max(W, D), room4 = Math.min(5, Math.floor(long / 4.3));
    if (["living", "kitchen", "dining"].includes(room.type) && W * D > 42 && Math.min(W, D) > 3) for (const extra of [kinds.includes("living") ? null : "living", kinds.includes("dining") || home.has.dining ? null : "dining", "study", "living"]) if (extra && kinds.length < room4) kinds.push(extra);
    if (kinds.length > 1 && W * D >= 18 && long >= 5) {
      const n = Math.min(kinds.length, W * D > 42 ? 5 : 3, Math.max(2, Math.floor(long / 3.2))), share = { living: 1.25, kitchen: 1, dining: 0.9, bedroom: 1, study: 0.8 }, use = kinds.slice(0, n), sum = use.reduce((s, k) => s + (share[k] || 1), 0); let a = 0;
      use.forEach((type) => { const b = a + (share[type] || 1) / sum; parts.push({ type, px: W >= D ? [x0 + (x1 - x0) * a, y0, x0 + (x1 - x0) * b, y1] : [x0, y0 + (y1 - y0) * a, x1, y0 + (y1 - y0) * b] }); a = b; });
    } else parts.push({ type: room.type, px: room.px });
    return parts.flatMap((p) => {
      const S = survey(Object.assign({}, room, p), grid); if (S.W < 0.8 || S.D < 0.8) return [];
      const h = parts.length > 1 ? Object.assign({}, home, { has: Object.assign({}, home.has, { dining: home.has.dining || parts.some((q) => q !== p && q.type === "dining") }) }) : home;
      (LAY[p.type] || LAY.other)(S, look, h, room); return S.items;
    });
  }

  // ---- pictures and mirrors on empty walls ----
  function hang(P, rooms, grid, look, items) {
    const out = [], TALL = new Set(["wardrobe", "shelving", "bookcase", "tv", "counter", "vanity", "shower", "bath"]), LOW = { sofa: 1, bed: 1, sideboard: 1, dresser: 1, bench: 1, counter: 0 }; let n = look.seed % 97;
    for (const room of rooms) {
      if (["terrace", "utility", "wardrobe", "garage", "bathroom"].includes(room.type)) continue;
      const S = survey(room, grid), own = items.filter((it) => it.room === room.id), [x0, y0] = room.px, m = grid.mpp; let hung = 0;
      const most = room.type === "hall" ? 4 : S.area > 22 ? 4 : S.area > 10 ? 3 : 2, faces = [];
      for (const w of S.walls) for (const [a, b] of w.solid) {
        // what stands against this stretch
        const near = own.map((it) => { const q = T.Interior.sizeOf(it); if (!q) return null; const turned = Math.round((it.rot || 0) / 90) % 2, hw = (turned ? q[1] : q[0]) / 2, hd = (turned ? q[0] : q[1]) / 2, u = (it.x - x0) * m, v = (it.y - y0) * m, off = (w.s === 0 ? v - hd : w.s === 2 ? S.D - v - hd : w.s === 1 ? S.W - u - hw : u - hw), t = w.s % 2 ? v : u, h = w.s % 2 ? hd : hw; return off < 0.4 ? { it, a: t - h, b: t + h } : null; }).filter(Boolean);
        let free = [[a, b]];
        w.windows.forEach(([wa, wb]) => { if (windowDress(room, look, wb - wa) !== "curtains") return; const r = curtainReach(wb - wa); free = free.flatMap(([c, d]) => [[c, Math.min(d, wa - r)], [Math.max(c, wb + r), d]].filter((e) => e[1] - e[0] > 0.55)); });
        near.filter((q) => TALL.has(q.it.type) || (q.it.type === "console" && q.it.mirror !== false)).forEach((q) => { free = free.flatMap(([c, d]) => [[c, Math.min(d, q.a - 0.12)], [Math.max(c, q.b + 0.12), d]].filter((e) => e[1] - e[0] > 0.55)); });
        free.forEach(([c, d]) => { const low = near.filter((q) => LOW[q.it.type] && q.b > c && q.a < d).sort((p, q) => q.b - q.a - (p.b - p.a))[0]; faces.push({ s: w.s, c, d, low, v: (low ? 3 : 0) + Math.min(3, d - c) }); });
      }
      faces.sort((p, q) => q.v - p.v);
      for (const e of faces) {
        if (hung >= most) break; const L = e.d - e.c; if (L < 0.7) continue;
        const span = e.low ? Math.min(L - 0.2, (e.low.b - e.low.a) * 0.72) : Math.min(L * 0.5, 1.5), mirror = !e.low ? false : ["dresser", "sideboard"].includes(e.low.it.type) && room.type !== "living" && !out.some((q) => q.room === room.id && q.type === "mirror"), pair = !mirror && span > 1.25 && (n + hung) % 2 === 0;
        const spots = pair ? [-1, 1] : [0], one = pair ? Math.min(0.62, span / 2 - 0.06) : clamp(span, 0.42, Math.min(1.25, L - 0.2, Math.max(0.5, S.across(e.s) * 0.36))), total = pair ? one * 2 + 0.14 : one;
        const at = e.low ? clamp((e.low.a + e.low.b) / 2, e.c + total / 2 + 0.06, Math.max(e.c + total / 2 + 0.06, e.d - total / 2 - 0.06)) : (e.c + e.d) / 2; if (total > L - 0.1) continue;
        if (e.low && Math.abs(at - (e.low.a + e.low.b) / 2) > (e.low.b - e.low.a) / 2) continue;   // nowhere near the piece it belongs over
        const facesAt = spots.map((k) => S.wallFace(e.s, at + k * (one / 2 + 0.07), one)); if (facesAt.some((d) => d === null)) continue;
        spots.forEach((k, i) => { const w = one, h = pair || w < 0.75 ? w * 1.32 : w * 0.72, t = at + k * (w / 2 + 0.07); S.items.length = 0; const it = S.put(mirror ? "mirror" : "print", e.s, t, facesAt[i], { w: +w.toFixed(2), h: +Math.min(1.05, h).toFixed(2), elev: e.low && e.low.it.type === "bed" ? 1.72 : e.low ? 1.6 : 1.52, seed: (n = (n * 31 + 17) % 9973), colours: look.art, frame: look.trimDark ? "#16120f" : look.wood }); out.push(it); });
        hung += 1;
      }
    }
    return out;
  }

  // ---- the whole of it ----
  T.Interior = {
    ensureWindows, windows, survey, layout, hang, LAY,
    // the last step before the flat is built in 3D (shell.js): each room's paint, floor and ceiling, and its windows
    finish(P) {
      const L = P.look, s = P.model.metresPerPx;
      L.tileMean = L.tileColor || { travertine: "#e6dac5", porcelain: "#d3cfc7" }[L.tile] || "#dedad2";
      for (const r of P.rooms) {
        const o = L.rooms[r.id] || {}, xs = r.outline.map((p) => p[0]), ys = r.outline.map((p) => p[1]), W = (Math.max(...xs) - Math.min(...xs)) * s, D = (Math.max(...ys) - Math.min(...ys)) * s;
        if (o.tiles === "none") r.tiles = "none";
        if (r.type !== "terrace" && !r.wallColor) r.wallColor = T.Look.wallOf(L, r);
        const open = r.type === "kitchen" && (r.uses || []).some((u) => u === "living" || u === "dining");   // one floor runs through an open-plan space
        const cls = r.type === "garage" ? 6 : o.floorClass || (open && (T.Look.FLOOR_CLASS[L.houseFloor] || 2)) || (["living", "hall", "dining", "study", "other"].includes(r.type) && L.houseFloor && T.Look.FLOOR_CLASS[L.houseFloor]);
        if (cls && r.type !== "terrace" && T.setRoomFloor) T.setRoomFloor(P, r, cls);
        const ceiling = o.ceiling || L.ceiling; r.ceiling = ceiling === "tray" && W > 3.3 && D > 3.3 && ["living", "bedroom", "dining"].includes(r.type) ? "tray" : undefined;
      }
      P.windows = windows(P, L);
      P.model = Object.assign({}, P.model, { windows: "punched", glass: P.windows.map((q) => [...q.rect, q.sill, q.head]) });
      return P;
    },
    sizeOf: () => null,   // set by veduta.js: the floor size of each kind of piece
  };
})();
