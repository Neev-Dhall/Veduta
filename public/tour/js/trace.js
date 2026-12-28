/* Shared by the upload editor and the standalone walk-through. */
(function () {
  function components(mask, W, H, diag) {
    const lab = new Int32Array(W * H).fill(-1), sizes = [];
    const st = [];
    for (let s = 0; s < W * H; s++) {
      if (!mask[s] || lab[s] >= 0) continue;
      const id = sizes.length; let n = 0; lab[s] = id; st.push(s);
      while (st.length) {
        const i = st.pop(); n++;
        const x = i % W, y = (i / W) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue; if (!diag && dx && dy) continue;
          const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx; if (mask[j] && lab[j] < 0) { lab[j] = id; st.push(j); }
        }
      }
      sizes.push(n);
    }
    return { lab, sizes };
  }

  // ---- floor plan: trace walls and indoor space from the drawing ----
  async function tracePlan(img) {
    const scale = Math.min(1, 1400 / img.naturalWidth, 2200 / img.naturalHeight);
    const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data, N = w * h;
    const dark = new Uint8Array(N), line = new Uint8Array(N), tint = new Uint8Array(N);
    // The page isn't always white: brochure plans are printed on grey or cream paper, often with coloured rooms.
    // Sample the border so a room fill cannot be mistaken for the paper.
    let pr = 255, pg = 255, pb = 255;
    {
      const bins = new Uint32Array(4096);
      const add = (i) => { const j = i * 4; bins[((px[j] >> 4) << 8) | ((px[j + 1] >> 4) << 4) | (px[j + 2] >> 4)]++; };
      for (let x = 0; x < w; x++) { add(x); add((h - 1) * w + x); }
      for (let y = 1; y < h - 1; y++) { add(y * w); add(y * w + w - 1); }
      let top = 0; for (let k = 1; k < 4096; k++) if (bins[k] > bins[top]) top = k;
      let n = 0, sr = 0, sg = 0, sb = 0;
      const count = (i) => { const j = i * 4; if ((((px[j] >> 4) << 8) | ((px[j + 1] >> 4) << 4) | (px[j + 2] >> 4)) === top) { n++; sr += px[j]; sg += px[j + 1]; sb += px[j + 2]; } };
      for (let x = 0; x < w; x++) { count(x); count((h - 1) * w + x); }
      for (let y = 1; y < h - 1; y++) { count(y * w); count(y * w + w - 1); }
      if (n) { pr = sr / n; pg = sg / n; pb = sb / n; }
    }
    // (white or near-white paper is left exactly as drawn; paper too dark to tell ink from is as well)
    const paper = Math.min(pr, pg, pb) < 236 && pr + pg + pb > 380;
    for (let i = 0; i < N; i++) {
      let r = px[i * 4], g2 = px[i * 4 + 1], b = px[i * 4 + 2], s = r + g2 + b;
      // (grey or black ink dark enough to be a wall on white paper is one on any paper; coloured shading is not)
      const raw = Math.max(r, g2, b) - Math.min(r, g2, b) <= 24 ? s : 765;
      if (paper) {
        const fr = Math.min(1, r / pr), fg = Math.min(1, g2 / pg), fb = Math.min(1, b / pb);
        r = fr * 255; g2 = fg * 255; b = fb * 255;
        s = (r + g2 + b + 765 * Math.min(fr, fg, fb)) / 2;
      }
      dark[i] = Math.min(s, raw) < 330 ? 1 : 0; line[i] = s < 600 ? 1 : 0;
      // coloured room fills (many plans tint rooms) count as indoors
      tint[i] = s >= 600 && s < 742 && Math.max(r, g2, b) - Math.min(r, g2, b) > 10 ? 1 : 0;
    }
    // walls: dark areas at least 3 px thick (an opening removes text, door swings and window lines)
    const er = new Uint8Array(N), wall = new Uint8Array(N);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      let ok = 1; for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1; dx++) if (!dark[(y + dy) * w + x + dx]) { ok = 0; break; }
      er[y * w + x] = ok;
    }
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      let on = 0; for (let dy = -1; dy <= 1 && !on; dy++) for (let dx = -1; dx <= 1; dx++) if (er[(y + dy) * w + x + dx]) { on = 1; break; }
      wall[y * w + x] = on;
    }
    // Walls are the thickest strokes on a plan and all about the same thickness; room labels, dimension lines,
    // door leaves, baths, beds, kitchen units and compasses are drawn thinner. So: measure how thick the ink is
    // at every dark pixel (the shorter of its horizontal and vertical runs), take the thickness most of the ink
    // has as the wall thickness, and keep only strokes at least 40% of that. Without this, every bold label
    // and fixture is extruded into a floor-to-ceiling wall.
    // First, big filled blocks out of the way (a title bar, a filled key or logo): anything mostly solid and
    // fatter than 3.5% of the drawing. Lettering on a title bar slices it into bands that pass for long, thick
    // strokes, so they must go before the wall thickness is worked out.
    // (a pier between two windows can be a chunky block too, so only really fat blocks count here; the
    // wall-thickness rule below deals with the rest)
    const tooThick = Math.max(40, Math.min(w, h) * 0.06);
    {
      const pc = components(wall, w, h, true), n = pc.sizes.length;
      const ax0 = new Int32Array(n).fill(w), ay0 = new Int32Array(n).fill(h), ax1 = new Int32Array(n).fill(-1), ay1 = new Int32Array(n).fill(-1);
      for (let i = 0; i < N; i++) { if (!wall[i]) continue; const k = pc.lab[i], x = i % w, y = (i / w) | 0; if (x < ax0[k]) ax0[k] = x; if (x > ax1[k]) ax1[k] = x; if (y < ay0[k]) ay0[k] = y; if (y > ay1[k]) ay1[k] = y; }
      const block = (k) => { const bw = ax1[k] - ax0[k] + 1, bh = ay1[k] - ay0[k] + 1; return Math.min(bw, bh) > tooThick && pc.sizes[k] / (bw * bh) > 0.5; };
      for (let i = 0; i < N; i++) if (wall[i] && block(pc.lab[i])) wall[i] = 0;
    }
    const thick = new Uint16Array(N), long = new Uint16Array(N);
    const measure = () => {
      thick.fill(0); long.fill(0);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; ) {
        if (!wall[y * w + x]) { x++; continue; }
        let e = x; while (e < w && wall[y * w + e]) e++;
        const len = Math.min(65535, e - x);
        for (let k = x; k < e; k++) { thick[y * w + k] = len; long[y * w + k] = len; }
        x = e;
      }
      for (let x = 0; x < w; x++) for (let y = 0; y < h; ) {
        if (!wall[y * w + x]) { y++; continue; }
        let e = y; while (e < h && wall[e * w + x]) e++;
        const len = Math.min(65535, e - y);
        for (let k = y; k < e; k++) { const i = k * w + x; if (len < thick[i]) thick[i] = len; if (len > long[i]) long[i] = len; }
        y = e;
      }
    };
    measure();
    // Which thickness is "wall": the one the long straight strokes have. Each pixel votes with the length of
    // the stroke it's on, so walls (metres long) outvote labels (short strokes), fixtures and solid columns.
    // (Bands thicker than 3.5% of the drawing aren't walls at any sensible scale: a title bar, a filled key.
    // And one stroke's vote is capped, so a single very long line can't decide it alone.)
    const hist = new Float64Array(128);
    for (let i = 0; i < N; i++) if (wall[i] && thick[i] <= tooThick && long[i] >= thick[i] * 3) hist[Math.min(127, thick[i])] += Math.min(long[i], thick[i] * 30);
    if (!hist.some((v) => v > 0)) for (let i = 0; i < N; i++) if (wall[i]) hist[Math.min(127, thick[i])]++;   // nothing stroke-like: go by ink
    let wallPx = 3, bestInk = -1;
    for (let t = 3; t < 127; t++) { const ink = hist[t - 1] + hist[t] + hist[t + 1]; if (ink > bestInk) { bestInk = ink; wallPx = t; } }
    const minThick = Math.max(3, Math.round(wallPx * 0.4));
    for (let i = 0; i < N; i++) if (wall[i] && thick[i] < minThick) wall[i] = 0;

    const wc = components(wall, w, h, true);
    // drop specks, and solid blocks that aren't walls: a screenshot's toolbar, logos, filled arrows and keys.
    // Walls are lines, so a wall network fills only a small part of its bounding box.
    const nComp = wc.sizes.length, bx0 = new Int32Array(nComp).fill(w), by0 = new Int32Array(nComp).fill(h), bx1 = new Int32Array(nComp).fill(-1), by1 = new Int32Array(nComp).fill(-1);
    for (let i = 0; i < N; i++) {
      if (!wall[i]) continue;
      const k = wc.lab[i], x = i % w, y = (i / w) | 0;
      if (x < bx0[k]) bx0[k] = x; if (x > bx1[k]) bx1[k] = x; if (y < by0[k]) by0[k] = y; if (y > by1[k]) by1[k] = y;
    }
    // (big ones only: pillars and thick wall blocks are solid too, but small)
    // A piece is a solid block, not wall, if it's filled in and much fatter than a wall: a toolbar, a logo, a
    // headboard, a table. A straight run of wall is filled in too but only one wall thick; a column built into
    // a wall is part of the wall's piece, so it stays.
    // ...but a pier between two windows, or a chimney breast, is solid too, and it sits on the building's outline
    // (in line with the outer walls), where furniture never does: blocks on the outline stay.
    let ox0 = w, oy0 = h, ox1 = -1, oy1 = -1;
    for (let k = 0; k < nComp; k++) {
      const bw = bx1[k] - bx0[k] + 1, bh = by1[k] - by0[k] + 1;
      if (wc.sizes[k] < 60 || Math.max(bw, bh) < wallPx * 6) continue;   // walls long enough to outline the building
      if (wc.sizes[k] / (bw * bh) > 0.5 && Math.min(bw, bh) > wallPx * 1.7) continue;
      ox0 = Math.min(ox0, bx0[k]); oy0 = Math.min(oy0, by0[k]); ox1 = Math.max(ox1, bx1[k]); oy1 = Math.max(oy1, by1[k]);
    }
    // (in line with them: a pier's outer face is flush with the outer wall; a headboard is set in from it)
    const onOutline = (k) => ox1 >= 0 && (bx0[k] - ox0 < wallPx * 0.75 || ox1 - bx1[k] < wallPx * 0.75 || by0[k] - oy0 < wallPx * 0.75 || oy1 - by1[k] < wallPx * 0.75);
    const solid = (k) => {
      const bw = bx1[k] - bx0[k] + 1, bh = by1[k] - by0[k] + 1, lo = Math.min(bw, bh), hi = Math.max(bw, bh);
      return wc.sizes[k] / (bw * bh) > 0.5 && lo > wallPx * 1.4 && (hi / lo < 6 || lo > wallPx * 4) && !(onOutline(k) && lo < wallPx * 6);
    };
    // windows and doors cut the walls into separate pieces, so every decent length of wall (about a metre) is
    // kept; anything shorter standing on its own is a letter, a symbol or a blob, not a wall
    // ...and so is a piece standing on its own that's thinner than the walls (two fixture lines side by side)
    measure();   // again, now the thin strokes are gone (where they met a piece, its runs looked long)
    const thickSum = new Float64Array(nComp);
    for (let i = 0; i < N; i++) if (wall[i]) thickSum[wc.lab[i]] += thick[i];
    // (short is fine on the building's outline: a pier between two windows is short and belongs there)
    const stray = (k) => (Math.max(bx1[k] - bx0[k], by1[k] - by0[k]) + 1 < wallPx * 4 && !onOutline(k)) || (thickSum[k] / wc.sizes[k] < wallPx * 0.7 && Math.max(bx1[k] - bx0[k], by1[k] - by0[k]) + 1 < wallPx * 8);
    for (let i = 0; i < N; i++) if (wall[i] && (wc.sizes[wc.lab[i]] < 60 || solid(wc.lab[i]) || stray(wc.lab[i]))) wall[i] = 0;
    // Smooth the walls' outlines: anti-aliased edges trace as little steps, and every step would become a sliver
    // of wall in 3D (thin vertical streaks). Fill notches, then shave bumps, a couple of pixels deep.
    {
      const rad = Math.max(1, Math.min(3, Math.round(wallPx * 0.12)));
      const morph = (src, grow) => {   // square dilate (grow) or erode
        const tmp = new Uint8Array(N), out = new Uint8Array(N);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          let v = grow ? 0 : 1;
          for (let k = -rad; k <= rad; k++) { const xx = x + k; const s = xx < 0 || xx >= w ? 0 : src[y * w + xx]; if (grow ? s : !s) { v = grow ? 1 : 0; break; } }
          tmp[y * w + x] = v;
        }
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          let v = grow ? 0 : 1;
          for (let k = -rad; k <= rad; k++) { const yy = y + k; const s = yy < 0 || yy >= h ? 0 : tmp[yy * w + x]; if (grow ? s : !s) { v = grow ? 1 : 0; break; } }
          out[y * w + x] = v;
        }
        return out;
      };
      const closed = morph(morph(wall, true), false), opened = morph(morph(closed, false), true);
      wall.set(opened);
    }
    // the drawing itself: the box round the walls that are left (anything beyond it, such as a screenshot's
    // border, captions or page furniture, is outside)
    let cx0 = w, cy0 = h, cx1 = -1, cy1 = -1;
    for (let i = 0; i < N; i++) if (wall[i]) { const x = i % w, y = (i / w) | 0; if (x < cx0) cx0 = x; if (x > cx1) cx1 = x; if (y < cy0) cy0 = y; if (y > cy1) cy1 = y; }
    const pad = 6;
    if (cx1 < 0) { cx0 = 0; cy0 = 0; cx1 = w - 1; cy1 = h - 1; }
    cx0 = Math.max(0, cx0 - pad); cy0 = Math.max(0, cy0 - pad); cx1 = Math.min(w - 1, cx1 + pad); cy1 = Math.min(h - 1, cy1 + pad);
    // outside: everything beyond that box, and everything reachable from its edge without crossing a line
    const outside = new Uint8Array(N), st = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < cx0 || x > cx1 || y < cy0 || y > cy1) outside[y * w + x] = 1;
    const seed = (i) => { if (!line[i] && !outside[i]) { outside[i] = 1; st.push(i); } };
    for (let x = cx0; x <= cx1; x++) { seed(cy0 * w + x); seed(cy1 * w + x); }
    for (let y = cy0; y <= cy1; y++) { seed(y * w + cx0); seed(y * w + cx1); }
    // and from anywhere beyond the walls' outer bounds: a frame line round the drawing must not shut the margin
    // in (nothing out there can be indoors)
    for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) if (x < cx0 + pad || x > cx1 - pad || y < cy0 + pad || y > cy1 - pad) seed(y * w + x);
    while (st.length) {
      const i = st.pop(), x = i % w, y = (i / w) | 0;
      if (x > cx0) seed(i - 1); if (x < cx1) seed(i + 1); if (y > cy0) seed(i - w); if (y < cy1) seed(i + w);
    }
    // ...but not in through the front door. An open doorway in the outer wall would let "outside" flood the hall or
    // lobby behind it. So the outside is shrunk by about half a doorway (which cuts it off at any door-sized
    // gap), only the part still joined to the edge of the drawing is kept, and that's grown back.
    {
      const R = Math.max(3, Math.min(Math.round(wallPx * 2.5), Math.round(Math.min(w, h) * 0.04)));
      const dist = new Int32Array(N).fill(1 << 30), q = [];
      for (let i = 0; i < N; i++) if (!outside[i]) { dist[i] = 0; q.push(i); }
      for (let qi = 0; qi < q.length; qi++) {   // distance from the nearest not-outside pixel (city blocks)
        const i = q[qi], x = i % w, d = dist[i] + 1;
        if (d > R + 1) continue;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < N && dist[j] > d) { dist[j] = d; q.push(j); }
      }
      // (everything on or beyond the edge of the drawing counts as wide-open outside, however close the
      // building comes to it: plans are often cropped tight)
      const core = new Uint8Array(N), st2 = [];
      for (let i = 0; i < N; i++) {
        const x = i % w, y = (i / w) | 0;
        if (outside[i] && (x <= cx0 || x >= cx1 || y <= cy0 || y >= cy1 || x === 0 || y === 0 || x === w - 1 || y === h - 1)) { core[i] = 1; st2.push(i); }
      }
      while (st2.length) {
        const i = st2.pop(), x = i % w;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < N && !core[j] && outside[j] && dist[j] > R) { core[j] = 1; st2.push(j); }
      }
      // grow the edge-joined part back out by R, through outside pixels only
      const back = new Int32Array(N).fill(-1), q2 = [];
      for (let i = 0; i < N; i++) if (core[i]) { back[i] = 0; q2.push(i); }
      for (let qi = 0; qi < q2.length; qi++) {
        const i = q2[qi], x = i % w, d = back[i] + 1;
        if (d > R) continue;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < N && back[j] < 0 && outside[j]) { back[j] = d; q2.push(j); }
      }
      // whatever the flood reached only through a doorway is indoors after all
      const shut = new Uint8Array(N);
      for (let i = 0; i < N; i++) if (outside[i] && back[i] < 0) { outside[i] = 0; shut[i] = 1; }
      // ...unless it's the strip of paper between two drawings. A sheet often shows each storey side by side, a
      // doorway's width apart or less, and that strip must not become a corridor from one storey to the next.
      // Each storey is its own piece of ink (walls, windows and door leaves all touch), so a strip that has one
      // drawing on one side and a different drawing on another is between drawings, not inside one.
      const ink = components(line, w, h, true), walls = new Uint32Array(ink.sizes.length);
      for (let i = 0; i < N; i++) if (wall[i] && line[i]) walls[ink.lab[i]]++;
      let most = 0; for (const n of walls) if (n > most) most = n;
      const drawing = (i) => (line[i] && walls[ink.lab[i]] > most * 0.2 ? ink.lab[i] : -1);
      if (walls.filter((n) => n > most * 0.2).length > 1) {
        // the drawing each pixel sees first looking left, right, up and down
        const see = [new Int32Array(N), new Int32Array(N), new Int32Array(N), new Int32Array(N)];
        for (let y = 0; y < h; y++) {
          let last = -1; for (let x = 0; x < w; x++) { const i = y * w + x, d = drawing(i); if (d >= 0) last = d; see[0][i] = last; }
          last = -1; for (let x = w - 1; x >= 0; x--) { const i = y * w + x, d = drawing(i); if (d >= 0) last = d; see[1][i] = last; }
        }
        for (let x = 0; x < w; x++) {
          let last = -1; for (let y = 0; y < h; y++) { const i = y * w + x, d = drawing(i); if (d >= 0) last = d; see[2][i] = last; }
          last = -1; for (let y = h - 1; y >= 0; y--) { const i = y * w + x, d = drawing(i); if (d >= 0) last = d; see[3][i] = last; }
        }
        // (the strip is no wider than the doorways just closed, or the flood would have run down it, though it
        // may turn corners between staggered storeys; a room whose own outline is in several pieces, broken by
        // open archways, is wider than that both ways)
        const sc = components(shut, w, h, false), between = new Uint32Array(sc.sizes.length);
        const x0 = new Int32Array(sc.sizes.length).fill(w), x1 = new Int32Array(sc.sizes.length), y0 = new Int32Array(sc.sizes.length).fill(h), y1 = new Int32Array(sc.sizes.length);
        for (let i = 0; i < N; i++) {
          if (!shut[i]) continue;
          const k = sc.lab[i], x = i % w, y = (i / w) | 0;
          if (x < x0[k]) x0[k] = x; if (x > x1[k]) x1[k] = x; if (y < y0[k]) y0[k] = y; if (y > y1[k]) y1[k] = y;
          let first = -1, mixed = 0;
          for (const s of see) { const d = s[i]; if (d < 0) continue; if (first < 0) first = d; else if (d !== first) mixed = 1; }
          between[sc.lab[i]] += mixed;
        }
        for (let i = 0; i < N; i++) {
          const k = sc.lab[i];
          if (shut[i] && between[k] > sc.sizes[k] * 0.5 && (Math.min(x1[k] - x0[k], y1[k] - y0[k]) <= R * 2 + 2 || sc.sizes[k] <= (R + 1) * (x1[k] - x0[k] + y1[k] - y0[k]))) outside[i] = 1;
        }
      }
    }
    // 2 px cells: 1 wall, 2 indoor floor, 0 outside
    const CELL = 2, GW = Math.floor(w / CELL), GH = Math.floor(h / CELL), g = new Uint8Array(GW * GH);
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      let nw = 0, nin = 0;
      for (let dy = 0; dy < CELL; dy++) for (let dx = 0; dx < CELL; dx++) {
        const i = (y * CELL + dy) * w + x * CELL + dx;
        if (wall[i]) nw++; else if (!outside[i] || tint[i]) nin++;
      }
      g[y * GW + x] = nw >= 2 ? 1 : nin >= 2 ? 2 : 0;
    }
    // keep only the building: the largest connected block of walls and floor, and any other block of a similar
    // size (another storey drawn beside it), but not keys, logos or outbuildings
    const bc = components(g.map((v) => (v >= 1 ? 1 : 0)), GW, GH, true);
    let big = 0; bc.sizes.forEach((s, k) => { if (s > bc.sizes[big]) big = k; });
    for (let i = 0; i < g.length; i++) if (g[i] && bc.sizes[bc.lab[i]] < bc.sizes[big] * 0.25) g[i] = 0;
    return { w, h, scale, GW, GH, CELL, g, canvas: c, wallPx };
  }

  // The spaces the walls enclose, with doorways closed off: walls are thickened by about half a doorway, so a
  // room's openings seal and each room becomes its own patch of floor. Bathrooms, en suites and WCs are small,
  // fully walled spaces, which is exactly what this finds well (and what a rough box round them gets wrong).
  // (reach: how far the walls are thickened, in metres; a little more when the scale is only an estimate)
  function enclosedSpaces(tr, mpp, reach = 0.5) {
    const { GW, GH, CELL, g } = tr;
    const k = Math.max(1, Math.min(40, Math.round(reach / (CELL * mpp))));
    const sealed = new Uint8Array(GW * GH);
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      if (g[y * GW + x] !== 1) continue;
      for (let dy = -k; dy <= k; dy++) for (let dx = -k; dx <= k; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < GW && ny < GH && dx * dx + dy * dy <= k * k) sealed[ny * GW + nx] = 1;
      }
    }
    const lab = new Int32Array(GW * GH).fill(-1), spaces = [], st = [];
    for (let s = 0; s < GW * GH; s++) {
      if (lab[s] >= 0 || sealed[s] || g[s] < 2) continue;
      const id = spaces.length, sp = { x0: GW, y0: GH, x1: -1, y1: -1, n: 0 };
      lab[s] = id; st.push(s);
      while (st.length) {
        const i = st.pop(), x = i % GW, y = (i / GW) | 0;
        sp.n++; if (x < sp.x0) sp.x0 = x; if (x > sp.x1) sp.x1 = x; if (y < sp.y0) sp.y0 = y; if (y > sp.y1) sp.y1 = y;
        for (const j of [x > 0 ? i - 1 : -1, x < GW - 1 ? i + 1 : -1, y > 0 ? i - GW : -1, y < GH - 1 ? i + GW : -1])
          if (j >= 0 && lab[j] < 0 && !sealed[j] && g[j] >= 2) { lab[j] = id; st.push(j); }
      }
      spaces.push(sp);
    }
    // grow each space back out to its walls: side by side, only as far as the floor goes (at most the
    // thickening), because a side bounded by a window or open edge was never trimmed in the first place
    const floorAt = (x, y) => x >= 0 && y >= 0 && x < GW && y < GH && g[y * GW + x] >= 2;
    // for each side: along every row (or column) of the space, where its floor ends on that side, plus how much
    // further the floor goes (at most the thickening); the side sits at the median of those, so a doorway's
    // bulge or a notch doesn't drag it
    const sideAt = (sp, dx, dy) => {
      const vals = [];
      if (dx) for (let y = sp.y0; y <= sp.y1; y++) {
        let x = -1;
        if (dx < 0) { for (let i = sp.x0; i <= sp.x1; i++) if (lab[y * GW + i] === sp.id) { x = i; break; } }
        else { for (let i = sp.x1; i >= sp.x0; i--) if (lab[y * GW + i] === sp.id) { x = i; break; } }
        if (x < 0) continue;
        let n = 0; while (n < k && floorAt(x + dx * (n + 1), y)) n++;
        vals.push(dx < 0 ? x - n : x + 1 + n);
      } else for (let x = sp.x0; x <= sp.x1; x++) {
        let y = -1;
        if (dy < 0) { for (let i = sp.y0; i <= sp.y1; i++) if (lab[i * GW + x] === sp.id) { y = i; break; } }
        else { for (let i = sp.y1; i >= sp.y0; i--) if (lab[i * GW + x] === sp.id) { y = i; break; } }
        if (y < 0) continue;
        let n = 0; while (n < k && floorAt(x, y + dy * (n + 1))) n++;
        vals.push(dy < 0 ? y - n : y + 1 + n);
      }
      vals.sort((p, q) => p - q);
      return vals[vals.length >> 1];
    };
    spaces.forEach((sp, id) => {
      sp.id = id;
      sp.px = [sideAt(sp, -1, 0) * CELL, sideAt(sp, 0, -1) * CELL, sideAt(sp, 1, 0) * CELL, sideAt(sp, 0, 1) * CELL];
    });
    return { lab, spaces, GW, GH, CELL };
  }
  window.VedutaTrace = { components, tracePlan, enclosedSpaces };
})();
