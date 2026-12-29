/* Veduta embed. The Veduta website opens the tour in a frame (tour/index.html?embed=1) and sends the
   project once the tour says hello:
     { projectId, title, address, planImage (URL or null), planIsImage,
       plan: { width, depth, rooms: [{ id, name, x, y, width, depth }] }   // metres, origin top-left
       photos: { roomId: [{ id, url, name }] }, panoramas: { roomId: url }, modelUrl, mapsKey, startRoom }
   The tour builds a walkable flat from it: walls traced from the plan image when that lines up with the
   room sizes, otherwise drawn from the room rectangles with doorways and windows. Starter furniture by
   room type; "Furnish from photos" asks the website, which asks Veduta's backend (POST /api/furnish).
   MASt3R room scans from the build's .glb are placed in the walk when there is one. */
(function () {
  const T = window.Tour;
  T.isEmbed = new URLSearchParams(location.search).has("embed");
  // (outside the website nothing here runs by itself: it builds a home when asked to, through T.openHome)

  // ---- talking to the website (same origin only) ----
  const origin = location.origin;
  const post = (msg) => window.parent.postMessage(msg, origin);
  const pending = new Map();
  let seq = 0, gotProject = null;
  window.addEventListener("message", (e) => {
    if (e.origin !== origin || e.source !== window.parent || !e.data || typeof e.data !== "object") return;
    const m = e.data;
    if (m.type === "veduta:project" && gotProject) gotProject(m.project);
    if (m.type === "veduta:reply" && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      if (m.error) p.reject(m.error); else p.resolve(m.result);
    }
  });
  T.embedRequest = (type, data, ms = 180000) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    post(Object.assign({ type, id }, data));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject({ message: "The website didn’t answer." }); } }, ms);
  });
  T.waitForVeduta = () => new Promise((resolve) => { gotProject = resolve; post({ type: "veduta:hello" }); });

  // ---- rooms ----
  const TYPES = [
    [/garage|car ?port|workshop/i, "garage"],
    [/studio|bedsit/i, "living"], [/conservatory|orangery|garden room|sun ?room/i, "living"],
    [/bed|nursery|guest|box ?room/i, "bedroom"], [/bath|shower|wc|toilet|cloak|en.?suite|powder/i, "bathroom"],
    [/kitchen/i, "kitchen"], [/dining/i, "dining"], [/living|reception|lounge|sitting|family|drawing|snug|tv|media/i, "living"],
    [/study|office|library/i, "study"], [/hall|landing|corridor|entrance|lobby|foyer|stair/i, "hall"],
    [/wardrobe|dressing|closet/i, "wardrobe"], [/utility|laundry|boot/i, "utility"],
    [/(shed\b|\bstore|storage|outbuilding|\bbarn|garden (annexe?s?\b|cabin|lodge|stables?|summer ?house))(?!\s+garden\s*$|((?!\b(under|below|beneath|behind|beside|by|near|next|off|on|at|to|with)\b)[^(])*(terrace|balcony|patio|deck))/i, "other"],   // (a "garden shed" has walls, and so has a "store under deck"; a "garden shed patio" doesn't)
    [/terrace|balcony|garden|patio|deck|roof/i, "terrace"],
  ];
  const cleanName = (name) => {
    const full = String(name || ""), stripped = full.replace(/\([^)]*\)|\[[^\]]*\]/g, "").trim();
    return stripped || full;
  };
  const typeOf = (name) => { const clean = cleanName(name); for (const [re, t] of TYPES) if (re.test(clean)) return t; return "other"; };
  // the other uses an open-plan room's name gives it ("Kitchen / living", "Studio" = living and sleeping)
  const usesOf = (name, type) => {
    if (!["living", "dining", "kitchen", "bedroom", "study"].includes(type)) return [];   // "Family bathroom" is a bathroom
    const clean = cleanName(name), all = TYPES.filter(([re]) => re.test(clean)).map(([, t]) => t);
    if (/studio|bedsit/i.test(clean)) all.push("bedroom");
    return [...new Set(all)].filter((t) => t !== type && ["living", "dining", "kitchen", "bedroom", "study"].includes(t));
  };
  const FLOOR = { bedroom: 3, bathroom: 4, garage: 6, kitchen: 6, utility: 6, wardrobe: 7, terrace: 5 };

  // walls from the room rectangles: shared edges get a doorway, outside edges get windows
  function syntheticModel(plan, rooms) {
    const mpp = 0.04, CELL = 2, cm = mpp * CELL, margin = Math.round(1 / mpp);
    const W = Math.ceil(plan.width / mpp) + 2 * margin, H = Math.ceil(plan.depth / mpp) + 2 * margin;
    const GW = Math.floor(W / CELL), GH = Math.floor(H / CELL), g = new Uint8Array(GW * GH);
    const c = (m, off) => Math.round((m / mpp + off) / CELL);
    const boxes = rooms.map((r) => ({ r, x0: c(r.src.x, margin), y0: c(r.src.y, margin), x1: c(r.src.x + r.src.width, margin), y1: c(r.src.y + r.src.depth, margin) }));
    const set = (x, y, v) => { if (x >= 0 && y >= 0 && x < GW && y < GH) g[y * GW + x] = v; };
    // Rooms read off a drawing are estimates and often run a little into each other. Left like that, each room's
    // walls cut across its neighbour and leave slivers nobody can reach, so the room that loses the smaller share
    // of its floor is cut back to the other's edge. A room drawn inside another (a cupboard in a hall) is left alone.
    const least = Math.round(0.9 / cm), size = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);
    for (let pass = 0, moved = true; moved && pass < 4; pass++) {
      moved = false;
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j], ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
        if (ox <= 1 || oy <= 1 || ox * oy > 0.6 * Math.min(size(a), size(b))) continue;
        const cuts = [];
        for (const [u, v] of [[a, b], [b, a]]) for (const [lo, hi, o] of ox <= oy ? [["x0", "x1", ox]] : [["y0", "y1", oy]]) {   // across the shallower way in
          const side = u[lo] + u[hi] < v[lo] + v[hi] ? hi : lo, to = side === hi ? v[lo] : v[hi];   // the side of u that faces v
          const gone = Math.max(o, side === hi ? u[hi] - to : to - u[lo]), left = u[hi] - u[lo] - gone;   // everything past the neighbour's edge goes, not just the overlap
          if (left >= least && (side === hi ? v[lo] > u[lo] : v[hi] < u[hi])) cuts.push({ u, side, to, loss: gone / (u[hi] - u[lo]) });
        }
        const cut = cuts.sort((p, q) => p.loss - q.loss)[0];
        if (cut) { cut.u[cut.side] = cut.to; moved = true; }
      }
    }
    // floors, biggest first so rooms drawn inside others stay visible
    [...boxes].sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0)).forEach((b) => {
      for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) set(x, y, FLOOR[b.r.type] || 2);
    });
    // walls: a 2-cell border inside each indoor room (terraces stay open)
    boxes.forEach((b) => {
      if (b.r.type === "terrace") return;
      for (let x = b.x0; x < b.x1; x++) { set(x, b.y0, 1); set(x, b.y1 - 1, 1); }
      for (let y = b.y0; y < b.y1; y++) { set(b.x0, y, 1); set(b.x1 - 1, y, 1); }
    });
    boxes.forEach((b) => { b.r.px = [b.x0 * CELL, b.y0 * CELL, b.x1 * CELL, b.y1 * CELL]; b.r.area = (b.x1 - b.x0) * (b.y1 - b.y0); });
    const toPx = (x, y) => [margin + x / mpp, margin + y / mpp];
    const fixRects = fixtureRects(plan, rooms, toPx, null, mpp);
    const doorCells = Math.round(0.9 / cm), winCells = Math.round(1.3 / cm), fullDoor = (doorCells >> 1) * 2, slimDoor = Math.max(2 * Math.ceil(0.25 / cm) + 1, Math.round(0.72 / cm));
    const floorOf = (b) => FLOOR[b.r.type] || 2;
    const pickDoor = (horiz, wallCell, edgeLo, edgeHi, mid, ra, rb) => {
      const search = (len) => {
        let best = null;
        const wallPx = (wallCell + 0.5) * CELL;
        for (let s0 = edgeLo + 1; s0 + len <= edgeHi - 1; s0++) {
          const { blocked, hard, soft } = doorFixtureHit(horiz, wallPx, wallPx, s0 * CELL, (s0 + len) * CELL, ra, rb, fixRects, mpp);
          const d = Math.abs(s0 + len / 2 - mid);
          if (!best || blocked < best.blocked || (blocked === best.blocked && (hard < best.hard - 1e-6 || (Math.abs(hard - best.hard) <= 1e-6 && (soft < best.soft - 1e-6 || (Math.abs(soft - best.soft) <= 1e-6 && d < best.d)))))) {
            best = { s0, len, blocked, hard, soft, d };
          }
        }
        return best || { s0: mid - (len >> 1), len, blocked: 0, hard: 0, soft: 0, d: 0 };
      };
      const full = search(fullDoor);
      if (!full.blocked || slimDoor >= fullDoor) return full;
      const slim = search(slimDoor);
      return (slim.blocked < full.blocked || (slim.blocked === full.blocked && slim.hard < full.hard * 0.8)) ? slim : full;
    };
    // doorways: avoid turning bathrooms, WCs, cupboards and bedrooms into multi-door pass-throughs
    const isHall = (r) => r.type === "hall" || /\b(hall|hallway|landing|corridor|entry|foyer|vestibule)\b/i.test(r.name || "");
    const isEnsuite = (r) => /en.?suite/i.test(r.name || "");
    const isSingleDoor = (r) => r.type === "bathroom" || r.type === "wardrobe" || r.type === "utility" || /\b(wc|toilet|cloak|store|pantry|larder|dressing)\b/i.test(r.name || "");
    const isPublic = (r) => isHall(r) || r.type === "living" || r.type === "kitchen" || r.type === "dining" || r.type === "terrace";
    const edges = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (storey(a.r) !== storey(b.r)) continue;   // upstairs drawn beside downstairs: no door between them
      const vert = Math.abs(a.x1 - b.x0) <= 1 || Math.abs(b.x1 - a.x0) <= 1;
      const horiz = Math.abs(a.y1 - b.y0) <= 1 || Math.abs(b.y1 - a.y0) <= 1;
      if (vert) {
        const lo = Math.max(a.y0, b.y0) + 2, hi = Math.min(a.y1, b.y1) - 2;
        if (hi - lo < doorCells + 2) continue;
        const mid = Math.round((lo + hi) / 2), xa = a.x1 <= b.x0 + 1 ? a.x1 - 1 : a.x0, xb = a.x1 <= b.x0 + 1 ? b.x0 : b.x1 - 1;
        const pick = pickDoor(false, (xa + xb) / 2, Math.max(a.y0, b.y0), Math.min(a.y1, b.y1), mid, a.r, b.r);
        edges.push({ i, j, a, b, span: hi - lo, blocked: pick.blocked, cut: () => { for (let y = pick.s0; y < pick.s0 + pick.len; y++) { set(xa, y, floorOf(a)); set(xb, y, floorOf(b)); } } });
      } else if (horiz) {
        const lo = Math.max(a.x0, b.x0) + 2, hi = Math.min(a.x1, b.x1) - 2;
        if (hi - lo < doorCells + 2) continue;
        const mid = Math.round((lo + hi) / 2), ya = a.y1 <= b.y0 + 1 ? a.y1 - 1 : a.y0, yb = a.y1 <= b.y0 + 1 ? b.y0 : b.y1 - 1;
        const pick = pickDoor(true, (ya + yb) / 2, Math.max(a.x0, b.x0), Math.min(a.x1, b.x1), mid, a.r, b.r);
        edges.push({ i, j, a, b, span: hi - lo, blocked: pick.blocked, cut: () => { for (let x = pick.s0; x < pick.s0 + pick.len; x++) { set(x, ya, floorOf(a)); set(x, yb, floorOf(b)); } } });
      }
    }
    const chosen = new Set();
    // 1. Public-to-public and hall-to-bedroom links (never bedroom-to-bedroom directly)
    edges.forEach((e, idx) => {
      const ra = e.a.r, rb = e.b.r;
      if (isSingleDoor(ra) || isSingleDoor(rb)) return;
      if (ra.type === "bedroom" && rb.type === "bedroom") return;
      if (isPublic(ra) && isPublic(rb)) { chosen.add(idx); return; }
      if (isHall(ra) || isHall(rb)) { chosen.add(idx); return; }
    });
    // 2. Bedrooms without a hall link connect to one adjacent public room (living/kitchen/dining)
    boxes.forEach((b, idx) => {
      if (b.r.type !== "bedroom") return;
      const hasLink = [...chosen].some((k) => edges[k].i === idx || edges[k].j === idx);
      if (hasLink) return;
      const cands = edges.map((e, k) => ({ e, k, other: e.i === idx ? e.b.r : e.j === idx ? e.a.r : null })).filter((x) => x.other && isPublic(x.other) && x.other.type !== "terrace");
      cands.sort((x, y) => x.e.blocked - y.e.blocked || y.e.span - x.e.span);
      if (cands[0]) chosen.add(cands[0].k);
    });
    // 3. Single-door rooms (bathrooms, WCs, wardrobes, utilities) get ONE best doorway
    boxes.forEach((b, idx) => {
      if (!isSingleDoor(b.r)) return;
      const already = [...chosen].some((k) => edges[k].i === idx || edges[k].j === idx);
      if (already) return;
      const cands = edges.map((e, k) => ({ e, k, other: e.i === idx ? e.b.r : e.j === idx ? e.a.r : null })).filter((x) => x.other && x.other.type !== "terrace");
      const score = (other) => {
        if (isEnsuite(b.r) || b.r.type === "wardrobe" || /dressing/i.test(b.r.name || "")) return other.type === "bedroom" ? 30 : isHall(other) ? 20 : 5;
        if (b.r.type === "bathroom") return isHall(other) ? 40 : isPublic(other) ? 25 : other.type === "bedroom" ? 15 : 5;
        return isHall(other) ? 35 : other.type === "kitchen" ? 30 : isPublic(other) ? 20 : 5;
      };
      cands.sort((x, y) => x.e.blocked - y.e.blocked || score(y.other) - score(x.other) || y.e.span - x.e.span);
      if (cands[0]) chosen.add(cands[0].k);
    });
    chosen.forEach((k) => edges[k].cut());
    // windows on outside walls: wall cells with outside directly beyond them
    const outsideBeyond = (x, y, dx, dy) => { const nx = x + dx, ny = y + dy; return nx < 0 || ny < 0 || nx >= GW || ny >= GH || g[ny * GW + nx] === 0; };
    boxes.forEach((b) => {
      if (["terrace", "bathroom", "garage", "wardrobe"].includes(b.r.type)) return;
      const runs = [
        { n: b.x1 - b.x0, at: (k) => [b.x0 + k, b.y0], d: [0, -1] }, { n: b.x1 - b.x0, at: (k) => [b.x0 + k, b.y1 - 1], d: [0, 1] },
        { n: b.y1 - b.y0, at: (k) => [b.x0, b.y0 + k], d: [-1, 0] }, { n: b.y1 - b.y0, at: (k) => [b.x1 - 1, b.y0 + k], d: [1, 0] },
      ];
      // windows centred on each stretch of outside wall: one per 3.2 m or so, never more than half the wall
      for (const run of runs) {
        let k = 4;
        while (k < run.n - 4) {
          const isOut = (j) => { const [x, y] = run.at(j); return outsideBeyond(x, y, run.d[0], run.d[1]); };
          if (!isOut(k)) { k++; continue; }
          let e = k; while (e < run.n - 4 && isOut(e)) e++;
          const L = e - k;
          if (L >= winCells + 4) {
            const n = Math.max(1, Math.min(Math.floor((L * cm) / 3.2), Math.floor(L / (winCells * 2))));
            for (let i = 0; i < n; i++) {
              const mid = k + Math.round((L * (i + 0.5)) / n), s0 = mid - (winCells >> 1);
              for (let t = 0; t < winCells; t++) { const [x, y] = run.at(s0 + t); set(x, y, 0); }
            }
          }
          k = e;
        }
      }
    });
    return { tr: { w: GW * CELL, h: GH * CELL, GW, GH, CELL, g, synthetic: true }, mpp, origin: [margin * mpp, margin * mpp], toPx };
  }

  // ---- walls traced from the plan image, lined up with the rooms the AI measured ----
  // The AI's rooms (metres) and the traced drawing (pixels) never line up exactly: the AI's positions are
  // estimates, and screenshots carry borders, labels and dimension lines. So: find the scale and offset that
  // put the most room edges on traced walls, then snap each room edge to the nearest wall line. If the rooms
  // still don't sit on the walls, the trace isn't trusted and the walls are drawn from the rooms instead,
  // because walls through the middle of rooms and glass round the edges are worse than clean, simple walls.
  const TRACE_MIN = 0.55;   // share of room-edge length that must lie on traced walls

  // distance, in cells, from every cell to the nearest wall or edge of the building (capped). The building's
  // edge counts because windows, glazing and terraces are drawn with thin lines, not solid walls.
  function wallDistance(tr) {
    const { GW, GH, CELL, g } = tr;
    const CAP = 12, dist = new Uint8Array(GW * GH).fill(CAP), queue = [];
    const edgeOfBuilding = (i) => {
      if (g[i] !== 0) return false;
      const x = i % GW, y = (i / GW) | 0;
      return (x > 0 && g[i - 1] >= 2) || (x < GW - 1 && g[i + 1] >= 2) || (y > 0 && g[i - GW] >= 2) || (y < GH - 1 && g[i + GW] >= 2);
    };
    for (let i = 0; i < g.length; i++) if (g[i] === 1 || edgeOfBuilding(i)) { dist[i] = 0; queue.push(i); }
    if (!queue.length) return null;
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q], d = dist[i] + 1;
      if (d >= CAP) continue;
      const x = i % GW, y = (i / GW) | 0;
      if (x > 0 && dist[i - 1] > d) { dist[i - 1] = d; queue.push(i - 1); }
      if (x < GW - 1 && dist[i + 1] > d) { dist[i + 1] = d; queue.push(i + 1); }
      if (y > 0 && dist[i - GW] > d) { dist[i - GW] = d; queue.push(i - GW); }
      if (y < GH - 1 && dist[i + GW] > d) { dist[i + GW] = d; queue.push(i + GW); }
    }
    return (px, py) => { const cx = Math.floor(px / CELL), cy = Math.floor(py / CELL); return cx < 0 || cy < 0 || cx >= GW || cy >= GH ? CAP : dist[cy * GW + cx]; };
  }

  const { enclosedSpaces } = window.VedutaTrace;

  const areaOf = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const iou = (a, b) => { const i = areaOf([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]); return i / (areaOf(a) + areaOf(b) - i || 1); };

  // From rooms roughly placed on the drawing (r.px), finish the fit: each room takes the enclosed space it
  // clearly matches, then every edge snaps to the nearest wall line. Returns the share of edge length on walls.
  function finishFit(tr, rooms, mpp, near) {
    const { CELL } = tr;
    // 1. enclosed spaces. A room takes every walled space that lies mostly inside its box (a bathroom whose
    //    shower is partitioned off is two spaces, one room), smaller rooms choosing first so an en suite inside a
    //    bedroom's box keeps its own space. A box that's only roughly right also takes the space under its middle.
    const E = enclosedSpaces(tr, mpp), claimed = new Set();
    let matched = 0;
    rooms.map((r, i) => i).sort((p, q) => areaOf(rooms[p].px) - areaOf(rooms[q].px)).forEach((ri) => {
      const r = rooms[ri];
      if (r.type === "terrace") return;
      const [x0, y0, x1, y1] = r.px, grow = 0.3 / mpp, tally = new Map(), totals = new Map();
      for (let y = Math.max(0, Math.floor((y0 - grow) / CELL)); y < Math.min(E.GH, Math.ceil((y1 + grow) / CELL)); y++)
        for (let x = Math.max(0, Math.floor((x0 - grow) / CELL)); x < Math.min(E.GW, Math.ceil((x1 + grow) / CELL)); x++) {
          const l = E.lab[y * E.GW + x]; if (l >= 0) tally.set(l, (tally.get(l) || 0) + 1);
        }
      tally.forEach((_, l) => totals.set(l, E.spaces[l].n));
      const mx = Math.floor((x0 + x1) / 2 / CELL), my = Math.floor((y0 + y1) / 2 / CELL);
      const atMiddle = mx >= 0 && my >= 0 && mx < E.GW && my < E.GH ? E.lab[my * E.GW + mx] : -1;
      const take = [...tally.keys()].filter((l) => !claimed.has(l) && (tally.get(l) / totals.get(l) >= 0.7 || l === atMiddle));
      if (!take.length) return;
      const u = take.reduce((b, l) => { const p = E.spaces[l].px; return [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[2]), Math.max(b[3], p[3])]; }, [Infinity, Infinity, -Infinity, -Infinity]);
      const ratio = areaOf(u) / (areaOf(r.px) || 1);
      if (ratio > 1.8 || ratio < 0.4) return;   // open-plan, or a space that isn't this room
      // each side may move in a good way, but only a little way out (see below)
      const w = x1 - x0, h = y1 - y0, outW = Math.max(0.5 / mpp, 0.2 * w), outH = Math.max(0.5 / mpp, 0.2 * h);
      if (x0 - u[0] > outW || u[2] - x1 > outW || y0 - u[1] > outH || u[3] - y1 > outH) return;
      if (u[0] - x0 > 0.45 * w || x1 - u[2] > 0.45 * w || u[1] - y0 > 0.45 * h || y1 - u[3] > 0.45 * h) return;
      if (iou(r.px, u) < 0.45 && atMiddle < 0) return;
      // Give up part of the box only to something real: another room's space, a wall, or the outside. Plain
      // floor nothing else claims (a shower recess too narrow to count as a space of its own) stays this room's.
      const others = rooms.filter((o) => o !== r);
      const inOther = (px, py) => others.some((o) => px >= o.px[0] && px < o.px[2] && py >= o.px[1] && py < o.px[3]);
      const gives = (sx0, sy0, sx1, sy1) => {
        let n = 0, real = 0;
        for (let y = Math.max(0, Math.floor(sy0 / CELL)); y < Math.min(E.GH, Math.ceil(sy1 / CELL)); y++)
          for (let x = Math.max(0, Math.floor(sx0 / CELL)); x < Math.min(E.GW, Math.ceil(sx1 / CELL)); x++) {
            const i = y * E.GW + x; n++;
            if (tr.g[i] < 2 || (E.lab[i] >= 0 && claimed.has(E.lab[i])) || inOther((x + 0.5) * CELL, (y + 0.5) * CELL)) real++;
          }
        return n === 0 || real / n >= 0.6;
      };
      if (u[0] > x0 && !gives(x0, u[1], u[0], u[3])) u[0] = x0;
      if (u[2] < x1 && !gives(u[2], u[1], x1, u[3])) u[2] = x1;
      if (u[1] > y0 && !gives(u[0], y0, u[2], u[1])) u[1] = y0;
      if (u[3] < y1 && !gives(u[0], u[3], u[2], y1)) u[3] = y1;
      take.forEach((l) => claimed.add(l));
      r.px = u; matched++;
    });
    // 2. snap each edge to the wall line nearest it
    const lineScore = (horiz, at, from, to) => {
      const n = Math.max(2, Math.round(Math.abs(to - from) / CELL)); let hit = 0;
      for (let k = 0; k <= n; k++) { const t = from + ((to - from) * k) / n; if ((horiz ? near(t, at) : near(at, t)) <= 1) hit++; }
      return hit / (n + 1);
    };
    const minPx = 1 / mpp, reach = 0.45 / mpp;
    let total = 0, onWall = 0;
    rooms.forEach((r) => {
      let [rx0, ry0, rx1, ry1] = r.px;
      const snap = (horiz, at, from, to, lo, hi) => {
        let bestAt = at, bestS = lineScore(horiz, at, from, to);
        const base = bestS;
        for (let d = -reach; d <= reach; d += CELL / 2) {
          const a = at + d; if (a < lo || a > hi) continue;
          const s = lineScore(horiz, a, from, to);
          if (s > bestS + 1e-9 || (Math.abs(s - bestS) < 1e-9 && Math.abs(d) < Math.abs(bestAt - at))) { bestS = s; bestAt = a; }
        }
        return bestS >= base + 0.15 ? [bestAt, bestS] : [at, base];
      };
      const sides = [];
      let s;
      [ry0, s] = snap(true, ry0, rx0, rx1, -Infinity, ry1 - minPx); sides.push([s, rx1 - rx0]);
      [ry1, s] = snap(true, ry1, rx0, rx1, ry0 + minPx, Infinity); sides.push([s, rx1 - rx0]);
      [rx0, s] = snap(false, rx0, ry0, ry1, -Infinity, rx1 - minPx); sides.push([s, ry1 - ry0]);
      [rx1, s] = snap(false, rx1, ry0, ry1, rx0 + minPx, Infinity); sides.push([s, ry1 - ry0]);
      sides.forEach(([sc, len]) => { onWall += sc * len; total += len; });
      r.px = [rx0, ry0, rx1, ry1];
      r.area = (rx1 - rx0) * (ry1 - ry0);
    });
    return { quality: total ? onWall / total : 0, matched };
  }

  // Rooms with boxes from the vision model: put them straight on the drawing; the scale comes from their
  // sizes in metres over their sizes on the drawing.
  function alignFromBoxes(tr, plan, rooms) {
    const near = wallDistance(tr);
    if (!near) return null;
    const W = tr.w, H = tr.h, ratios = [];   // the boxes are fractions of the image, which the trace keeps the shape of
    rooms.forEach((r) => {
      const [bx0, by0, bx1, by1] = r.src.box;
      r.px = [bx0 * W, by0 * H, bx1 * W, by1 * H];
      if (r.px[2] - r.px[0] > 4) ratios.push(r.src.width / (r.px[2] - r.px[0]));
      if (r.px[3] - r.px[1] > 4) ratios.push(r.src.depth / (r.px[3] - r.px[1]));
    });
    if (!ratios.length) return null;
    ratios.sort((a, b) => a - b);
    const mpp = ratios[ratios.length >> 1];
    const offs = rooms.map((r) => [r.px[0] - r.src.x / mpp, r.px[1] - r.src.y / mpp]);
    const med = (k) => offs.map((o) => o[k]).sort((a, b) => a - b)[offs.length >> 1];
    const fit = finishFit(tr, rooms, mpp, near);
    return { mpp, ox: med(0), oy: med(1), quality: fit.quality, matched: fit.matched, how: "boxes" };
  }

  // Rooms in metres only: search for the scale and offset that put the most room edges on traced walls.
  function alignToTrace(tr, plan, rooms) {
    const { GW, GH, CELL, g } = tr;
    const near = wallDistance(tr);
    if (!near) return null;
    // points along every room edge, in metres
    const samples = (step) => {
      const out = [];
      rooms.forEach((r) => {
        const { x, y, width: w, depth: d } = r.src;
        [[x, y, x + w, y], [x, y + d, x + w, y + d], [x, y, x, y + d], [x + w, y, x + w, y + d]].forEach(([ax, ay, bx, by]) => {
          const n = Math.max(2, Math.round(Math.hypot(bx - ax, by - ay) / step));
          for (let k = 0; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
        });
      });
      return out;
    };
    const fine = samples(0.12), coarse = samples(0.4);
    const score = (pts, mpp, ox, oy, tol) => { let hit = 0; for (const [mx, my] of pts) if (near(ox + mx / mpp, oy + my / mpp) <= tol) hit++; return hit / pts.length; };
    // first guess: the building's outline matched to the plan's size
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) if (g[y * GW + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 < 0) return null;
    const bw = (x1 - x0 + 1) * CELL, bh = (y1 - y0 + 1) * CELL;
    const guess = (plan.width / bw + plan.depth / bh) / 2;
    let best = { s: 0 };
    const scales = (m, lo, hi, step) => { const out = []; for (let k = lo; k <= hi + 1e-9; k += step) out.push(m * k); return out; };
    const search = (mpps, cxPx, cyPx, range, stepM, pts, tol) => {
      for (const mpp of mpps) {
        const step = stepM / mpp, R = range / mpp;
        const bx = cxPx - plan.width / 2 / mpp, by = cyPx - plan.depth / 2 / mpp;
        for (let dx = -R; dx <= R + 1e-6; dx += step) for (let dy = -R; dy <= R + 1e-6; dy += step) {
          const s = score(pts, mpp, bx + dx, by + dy, tol);
          if (s > best.s) best = { s, mpp, ox: bx + dx, oy: by + dy };
        }
      }
    };
    const cx = ((x0 + x1 + 1) / 2) * CELL, cy = ((y0 + y1 + 1) / 2) * CELL;
    search(scales(guess, 0.85, 1.15, 0.025), cx, cy, 1.5, 0.25, coarse, 2);
    if (best.s < 0.5) search(scales(guess, 0.5, 1.6, 0.05), cx, cy, Math.max(plan.width, plan.depth) * 0.6, 0.5, coarse, 3);
    if (!best.mpp) return null;
    const b0 = best;
    best = { s: 0 };
    for (const mpp of scales(b0.mpp, 0.97, 1.03, 0.005)) {
      const cxp = b0.ox + plan.width / 2 / b0.mpp, cyp = b0.oy + plan.depth / 2 / b0.mpp;
      const bx = cxp - plan.width / 2 / mpp, by = cyp - plan.depth / 2 / mpp, R = 0.3 / mpp;
      for (let dx = -R; dx <= R + 1e-6; dx += CELL) for (let dy = -R; dy <= R + 1e-6; dy += CELL) {
        const s = score(fine, mpp, bx + dx, by + dy, 1);
        if (s > best.s) best = { s, mpp, ox: bx + dx, oy: by + dy };
      }
    }
    const { mpp, ox, oy } = best;
    rooms.forEach((r) => { r.px = [ox + r.src.x / mpp, oy + r.src.y / mpp, ox + (r.src.x + r.src.width) / mpp, oy + (r.src.y + r.src.depth) / mpp]; });
    const fit = finishFit(tr, rooms, mpp, near);
    return { mpp, ox, oy, quality: fit.quality, matched: fit.matched, fit: best.s, how: "search" };
  }

  async function tracedModel(url, plan, rooms) {
    const U = T.uploadsInternals;
    const img = await T.loadImage(url);
    const tr = await U.tracePlan(img);
    const copy = () => rooms.map((r) => Object.assign({}, r, { src: Object.assign({}, r.src) }));
    // boxes from the vision model first; the metre-only search if they fit worse (or there aren't any)
    let a = null, placed = null;
    if (rooms.length && rooms.every((r) => Array.isArray(r.src.box))) { const rs = copy(); a = alignFromBoxes(tr, plan, rs); placed = rs; }
    if (!a || a.quality < TRACE_MIN) {
      const rs = copy(), b = alignToTrace(tr, plan, rs);
      if (b && (!a || b.quality > a.quality)) { a = b; placed = rs; }
    }
    if (!a || a.quality < TRACE_MIN) {
      console.info(`Floor plan: walls drawn from the rooms (the traced drawing matched ${a ? Math.round(a.quality * 100) : 0}% of room edges)`);
      return null;
    }
    rooms.forEach((r, i) => { r.px = placed[i].px; r.area = placed[i].area; });
    pruneStrayWalls(tr, rooms, a.mpp);
    const added = addUnnamedSpaces(tr, rooms, a.mpp);
    if (added) console.info(`Floor plan: ${added} unlabelled space${added > 1 ? "s" : ""} (a hall or lobby) added as rooms`);
    console.info(`Floor plan: traced walls used (${Math.round(a.quality * 100)}% of room edges on walls; ${a.matched} of ${rooms.length} rooms matched to walled spaces; placed by ${a.how})`);
    return { tr, mpp: a.mpp, origin: [a.ox * a.mpp, a.oy * a.mpp], image: true, quality: a.quality, fromBox: (b) => [b[0] * tr.w, b[1] * tr.h, b[2] * tr.w, b[3] * tr.h] };
  }

  // Walls only matter round rooms: anything "wall" more than half a metre from every room is a scale bar,
  // a logo, a key or a neighbour's outline, and would stand in the view out of the windows.
  function pruneStrayWalls(tr, rooms, mpp) {
    const { GW, GH, CELL, g } = tr, pad = 0.5 / mpp;
    const keep = new Uint8Array(GW * GH);
    rooms.forEach((r) => {
      const x0 = Math.max(0, Math.floor((r.px[0] - pad) / CELL)), y0 = Math.max(0, Math.floor((r.px[1] - pad) / CELL));
      const x1 = Math.min(GW - 1, Math.ceil((r.px[2] + pad) / CELL)), y1 = Math.min(GH - 1, Math.ceil((r.px[3] + pad) / CELL));
      for (let y = y0; y <= y1; y++) keep.fill(1, y * GW + x0, y * GW + x1 + 1);
    });
    for (let i = 0; i < g.length; i++) if (g[i] === 1 && !keep[i]) g[i] = 0;
    // Likewise "indoor" patches that belong to no room and touch no room's floor: a compass ring, a key or a
    // logo's outline encloses white paper, which the tracing reads as indoors. Unlabelled corridors and
    // cupboards do touch rooms (through their doorways), so they stay.
    const inRoom = new Uint8Array(GW * GH);
    rooms.forEach((r) => {
      for (let y = Math.max(0, Math.floor(r.px[1] / CELL)); y < Math.min(GH, Math.ceil(r.px[3] / CELL)); y++)
        inRoom.fill(1, y * GW + Math.max(0, Math.floor(r.px[0] / CELL)), y * GW + Math.min(GW, Math.ceil(r.px[2] / CELL)));
    });
    const seen = new Uint8Array(GW * GH), st = [];
    for (let s = 0; s < g.length; s++) {
      if (seen[s] || g[s] < 2 || inRoom[s]) continue;
      const cells = []; let touches = false;
      seen[s] = 1; st.push(s);
      while (st.length) {
        const i = st.pop(), x = i % GW; cells.push(i);
        for (const j of [x > 0 ? i - 1 : -1, x < GW - 1 ? i + 1 : -1, i - GW, i + GW]) {
          if (j < 0 || j >= g.length || g[j] < 2) continue;
          if (inRoom[j]) { touches = true; continue; }
          if (!seen[j]) { seen[j] = 1; st.push(j); }
        }
      }
      if (!touches) for (const i of cells) g[i] = 0;
    }
  }

  // Every room must be reachable on foot. A doorway only exists where the drawing leaves a gap, and plans
  // often don't (the door is drawn shut, a label sits in the opening, the tracing closes a narrow gap). So:
  // walk outwards from the hall, and for each room that can't be reached, cut a doorway (0.85 m) through the
  // wall it shares with a room that can, preferring the hall, at a spot with clear floor on both sides.
  // Which storey a room is on. A sheet with several floors is still built as one level, side by side, but
  // nothing joins a room to one on another floor.
  const storey = (r) => (r.src && Number.isInteger(r.src.floor) ? r.src.floor : 0);
  // Estimated built footprints of plan fixtures, in plan pixels, so generated doorways avoid them.
  function fixtureRects(plan, rooms, toPx, fromBox, mpp) {
    const out = new Map();
    for (const f of (plan && plan.fixtures) || []) {
      let px = null;
      if (fromBox && Array.isArray(f.box)) px = fromBox(f.box);
      else if (toPx && [f.x, f.y, f.width, f.depth].every(Number.isFinite)) { const a = toPx(f.x, f.y), b = toPx(f.x + f.width, f.y + f.depth); px = [a[0], a[1], b[0], b[1]]; }
      if (!px) continue;
      const cx = (px[0] + px[2]) / 2, cy = (px[1] + px[3]) / 2;
      const inside = (r) => r.px && cx >= r.px[0] && cx <= r.px[2] && cy >= r.px[1] && cy <= r.px[3];
      let room = rooms.find((r) => r.id === f.room);
      if (!room || !inside(room)) room = rooms.filter(inside).sort((a, b) => a.area - b.area)[0];
      if (!room) continue;
      const w = (px[2] - px[0]) * mpp, d = (px[3] - px[1]) * mpp;
      if (!(w > 0.15 && d > 0.15)) continue;
      const [rx0, ry0, rx1, ry1] = room.px;
      const dists = [["up", (px[1] - ry0) * mpp], ["down", (ry1 - px[3]) * mpp], ["left", (px[0] - rx0) * mpp], ["right", (rx1 - px[2]) * mpp]].sort((a, b) => a[1] - b[1]);
      const long = w >= d ? ["up", "down"] : ["left", "right"], rect = Math.abs(w - d) > 0.02;
      let side = dists[0][0];
      if (["kitchen_run", "wardrobe", "bath", "sofa", "basin"].includes(f.type) && rect) { const s = dists.find(([k, v]) => long.includes(k) && v <= 0.35); if (s) side = s[0]; }
      else if (f.type === "wc" && rect) { const s = dists.find(([k, v]) => !long.includes(k) && v <= dists[0][1] + 0.06); if (s) side = s[0]; }
      const along = side === "up" || side === "down" ? w : d, deep = side === "up" || side === "down" ? d : w;
      let dims = null, turned = side === "left" || side === "right";
      switch (f.type) {
        case "kitchen_run": dims = [Math.max(0.6, along), 0.62]; break;
        case "island": dims = [w, d]; turned = false; break;
        case "bath": dims = [Math.min(2, Math.max(1.4, along)), Math.min(0.9, Math.max(0.65, deep))]; break;
        case "shower": dims = [Math.max(0.7, along), Math.max(0.7, deep)]; break;
        case "wc": dims = [0.6, 0.72]; break;   // the panel behind it is wider than the pan
        case "basin": dims = [Math.min(1.6, Math.max(0.5, along)), 0.55]; break;
        case "bed": dims = [Math.min(2, Math.max(0.9, along)) + 0.16, Math.min(2.3, Math.max(1.8, deep)) + 0.1]; break;
        case "wardrobe": dims = [Math.max(0.6, along), 0.62]; break;
        case "sofa": dims = [Math.min(3.6, Math.max(1.4, along)), 0.95]; break;
        case "table": dims = [Math.max(0.8, Math.max(w, d)), Math.max(0.7, Math.min(1.2, Math.min(w, d)))]; turned = w < d; break;
      }
      if (!dims) continue;
      const hw = (turned ? dims[1] : dims[0]) / mpp / 2, hd = (turned ? dims[0] : dims[1]) / mpp / 2;
      const list = out.get(room.id) || [];
      list.push(Object.assign([cx - hw, cy - hd, cx + hw, cy + hd], { walkIn: f.type === "shower" }));
      out.set(room.id, list);
    }
    return out;
  }

  // The floor of a room a person can stand on clear of its walls and fixtures, split into the parts they can walk about in.
  function standingFloor(r, list, mpp) {
    const step = 0.06 / mpp, body = 0.22 / mpp, wall = body + 0.08 / mpp, [x0, y0, x1, y1] = r.px;
    const nx = Math.floor((x1 - x0) / step), ny = Math.floor((y1 - y0) / step), part = new Int32Array(nx * ny), size = [0];
    const clear = (x, y) => !list.some((f) => !f.walkIn && Math.hypot(Math.max(f[0] - x, 0, x - f[2]), Math.max(f[1] - y, 0, y - f[3])) < body);   // (you can walk into a shower)
    let all = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * step, y = y0 + (j + 0.5) * step;
      if (x >= x0 + wall && x <= x1 - wall && y >= y0 + wall && y <= y1 - wall && clear(x, y)) { part[j * nx + i] = -1; all++; }
    }
    for (let k = 0; k < part.length; k++) {
      if (part[k] !== -1) continue;
      const n = size.push(0) - 1, st = [k]; part[k] = n;
      while (st.length) {
        const q = st.pop(), i = q % nx; size[n]++;
        for (const m of [i > 0 ? q - 1 : -1, i < nx - 1 ? q + 1 : -1, q - nx, q + nx]) if (part[m] === -1) { part[m] = n; st.push(m); }
      }
    }
    return { step, body, wall, nx, ny, part, size, all, clear };
  }

  // Whether fixtures leave someone stuck just inside a doorway: the floor they can walk to from it is only a small
  // part of the room's.
  function stuckInside(horiz, edge, s0, s1, r, floor) {
    const { step, body, wall, nx, ny, part, size, all, clear } = floor, [x0, y0] = r.px, [a0, q0, na, nq] = horiz ? [x0, y0, nx, ny] : [y0, x0, ny, nx];
    const open = new Set(), st = [], met = new Set(), cell = (a, q) => (horiz ? q * nx + a : a * nx + q);
    for (let a = Math.max(0, Math.floor((s0 + body - a0) / step - 0.5)); a < na && a0 + (a + 0.5) * step <= s1 - body; a++) {
      const u = a0 + (a + 0.5) * step;
      if (u < s0 + body) continue;
      for (let q = Math.max(0, Math.floor((edge - wall - q0) / step - 0.5)); q < nq && q0 + (q + 0.5) * step < edge + wall; q++) {
        const v = q0 + (q + 0.5) * step, inward = Math.abs(v - edge);
        if (inward >= wall || !(horiz ? clear(u, v) : clear(v, u))) continue;
        open.add(cell(a, q));
        if (inward < step) st.push(cell(a, q));
      }
    }
    const seen = new Set(st);
    while (st.length) {
      const k = st.pop(), i = k % nx;
      for (const n of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx]) {
        if (part[n] > 0) met.add(part[n]);
        else if (open.has(n) && !seen.has(n)) { seen.add(n); st.push(n); }
      }
    }
    return seen.size + [...met].reduce((sum, n) => sum + size[n], 0) < (all + open.size) * 0.35;
  }

  // How far plan fixtures get in the way of a doorway from s0 to s1 along a wall, or of a passage between two
  // rooms' walls (near and far; the same line when they share one).
  function doorFixtureHit(horiz, near, far, s0Px, s1Px, ra, rb, fixRects, mpp) {
    if (!fixRects || !fixRects.size) return { blocked: 0, hard: 0, soft: 0 };
    const pad = 0.15 / mpp, wide = 0.5 / mpp;
    let clash = 0, stuck = 0, hard = 0, soft = 0;
    for (const r of [ra, rb]) {
      const list = r && fixRects.get(r.id);
      if (!list) continue;
      const areaM2 = (r.px[2] - r.px[0]) * (r.px[3] - r.px[1]) * mpp * mpp;
      const tight = (areaM2 < 5.5 ? 0.24 : 0.5) / mpp;
      for (const f of list) {
        const [fa0, fa1] = horiz ? [f[0], f[2]] : [f[1], f[3]];
        const [fp0, fp1] = horiz ? [f[1], f[3]] : [f[0], f[2]];
        const oa = Math.min(fa1, s1Px + pad) - Math.max(fa0, s0Px - pad);
        if (oa <= 0) continue;
        const op = Math.min(fp1, far + tight) - Math.max(fp0, near - tight);
        if (op > 0) { clash = 1; hard += oa * op; }
        const ow = Math.min(fp1, far + wide) - Math.max(fp0, near - wide);
        if (ow > 0) soft += oa * ow;
      }
      const lo = horiz ? r.px[1] : r.px[0], hi = horiz ? r.px[3] : r.px[2], edge = Math.abs(lo - far) < Math.abs(hi - near) ? lo : hi, by = 0.9 / mpp;
      if (list.some((f) => (horiz ? f[1] < edge + by && f[3] > edge - by && f[0] < s1Px + by && f[2] > s0Px - by : f[0] < edge + by && f[2] > edge - by && f[1] < s1Px + by && f[3] > s0Px - by)) && stuckInside(horiz, edge, s0Px, s1Px, r, list.floor || (list.floor = standingFloor(r, list, mpp)))) stuck = 2;
    }
    return { blocked: clash + stuck, hard, soft };   // blocked: 1 a fixture in the doorway, 2 or more nowhere to go beyond it
  }

  function ensureConnected(tr, rooms, mpp, fixRects) {
    const { GW, GH, CELL, g } = tr, cm = CELL * mpp, rad = Math.max(1, Math.ceil(0.25 / cm));
    if (rooms.length < 2) return 0;
    const owner = new Int16Array(GW * GH).fill(-1);
    rooms.map((r, i) => i).sort((a, b) => rooms[b].area - rooms[a].area).forEach((i) => {
      const [x0, y0, x1, y1] = rooms[i].px;
      for (let y = Math.max(0, Math.floor(y0 / CELL)); y < Math.min(GH, Math.ceil(y1 / CELL)); y++)
        for (let x = Math.max(0, Math.floor(x0 / CELL)); x < Math.min(GW, Math.ceil(x1 / CELL)); x++) owner[y * GW + x] = i;
    });
    const glazed = new Set();   // windows beside a path laid outside: they stay, but nobody walks through them
    const floor = (i) => g[i] !== 1 && (g[i] >= 2 || (owner[i] >= 0 && !glazed.has(i)));
    const doorWay = new Set();   // cells up the middle of the doorways cut: a person fits, but the square check below can be too coarse to see it
    const walkable = () => {   // floor with room for a person
      const ok = new Uint8Array(GW * GH);
      for (let y = rad; y < GH - rad; y++) for (let x = rad; x < GW - rad; x++) {
        let f = floor(y * GW + x) ? 1 : 0;
        for (let dy = -rad; dy <= rad && f; dy++) for (let dx = -rad; dx <= rad; dx++) if (!floor((y + dy) * GW + x + dx)) { f = 0; break; }
        ok[y * GW + x] = f;
      }
      doorWay.forEach((k) => { ok[k] = 1; });
      return ok;
    };
    // each storey is walked from its own hall or landing (or its biggest room). A hall with next to no floor a person
    // can stand on (a lobby a metre square, nearly all walls) doesn't count: nothing on its floor could be joined to it.
    const startOf = new Map(), stand = rooms.map(() => 0);
    walkable().forEach((v, k) => { if (v && owner[k] >= 0) stand[owner[k]] += cm * cm; });
    rooms.forEach((r, i) => { const k = storey(r), b = startOf.get(k), hall = (q) => rooms[q].type === "hall" && stand[q] >= 0.2; if (b === undefined || (hall(b) ? false : hall(i) || r.area > rooms[b].area)) startOf.set(k, i); });
    // Pieces of floor you can walk about on, and the main one in each room: badly measured rooms can have a stray wall
    // across them, and reaching the sliver on this side of it isn't reaching the room.
    const pieces = (ok) => {
      const id = new Int32Array(GW * GH), main = rooms.map(() => 0), share = rooms.map(() => new Map()), all = rooms.map(() => 0); let n = 0;
      for (let k = 0; k < id.length; k++) {
        if (!ok[k] || id[k]) continue;
        id[k] = ++n; const st = [k];
        while (st.length) { const i = st.pop(), o = owner[i]; if (o >= 0) { share[o].set(n, (share[o].get(n) || 0) + 1); all[o]++; } for (const j of [i - 1, i + 1, i - GW, i + GW]) if (ok[j] && !id[j]) { id[j] = n; st.push(j); } }
      }
      share.forEach((m, i) => { let most = 0; for (const [k, v] of m) if (v > most) { most = v; main[i] = k; } });
      return { id, main, got: rooms.map((r, i) => { const start = startOf.get(storey(r)); return settled.has(i) || i === start || (all[i] > 0 && (share[i].get(main[start]) || 0) >= all[i] * 0.35); }) };
    };
    const gapMax = 0.7 / mpp, nearMax = 1.5 / mpp, farMax = 3 / mpp, doorPx = 0.85 / mpp, slimPx = 0.6 / mpp, inPx = 0.45 / mpp;
    const settled = new Set();   // rooms already joined up around an earlier start on their storey
    const tried = new Set();   // a doorway that didn't get there (something else is in the way) isn't cut twice in the same spot
    let cut = 0;
    // A garage, annexe or shed drawn apart from the house has no room to be joined through: a paved path is laid over
    // the open ground between it and the nearest ground-floor room of another building, straight where they face
    // each other and round a corner where they don't. The doorways at each end are then cut like any other.
    const APART = /garage|car ?port|annexe?|shed|barn|outbuilding|workshop|stable|summer ?house|garden (room|office|studio)|cabin|lodge/i;
    const outside = (main) => {
      const on0 = rooms.map((r, i) => i).filter((i) => storey(rooms[i]) === 0 && rooms[i].type !== "terrace" && main[i]);
      const size = new Map(); on0.forEach((i) => size.set(main[i], (size.get(main[i]) || 0) + 1));
      const house = [...size].sort((p, q) => q[1] - p[1])[0];
      if (!house || size.size < 2) return false;
      // (a piece that's mostly ordinary rooms is part of the house, measured too far from the rest of it)
      const apart = new Set([...size.keys()].filter((m) => m !== house[0] && on0.filter((i) => main[i] === m && !rooms[i].pathed && APART.test(rooms[i].name)).length * 2 >= size.get(m)));
      const box = (r) => [Math.floor(r.px[0] / CELL), Math.floor(r.px[1] / CELL), Math.ceil(r.px[2] / CELL), Math.ceil(r.px[3] / CELL)];
      const W = Math.max(2 * rad + 2, Math.round(1.5 / cm)), least = Math.max(2 * rad + 2, Math.ceil(slimPx / CELL) + 2), pairs = [];
      for (const vi of on0) if (apart.has(main[vi])) for (const ui of on0) if (main[ui] === house[0] || (rooms[ui].pathed && main[ui] !== main[vi])) {
        const [ux0, uy0, ux1, uy1] = box(rooms[ui]), [vx0, vy0, vx1, vy1] = box(rooms[vi]);
        const dx = Math.max(vx0 - ux1, ux0 - vx1), dy = Math.max(vy0 - uy1, uy0 - vy1), ox = Math.min(ux1, vx1) - Math.max(ux0, vx0), oy = Math.min(uy1, vy1) - Math.max(uy0, vy0);
        const far = Math.max(dx, 0) + Math.max(dy, 0); if (far < 1 || far * cm > 40) continue;
        const w = Math.min(W, ux1 - ux0, uy1 - uy0, vx1 - vx0, vy1 - vy0); if (w < least) continue;
        const add = (...legs) => pairs.push({ far, vi, legs, ends: [box(rooms[ui]), box(rooms[vi])] });
        if (dx > 0 && oy >= least) { const k = Math.min(w, oy), y = Math.max(uy0, vy0) + ((oy - k) >> 1); add([Math.min(ux1, vx1), y, Math.max(ux0, vx0), y + k]); }
        else if (dy > 0 && ox >= least) { const k = Math.min(w, ox), x = Math.max(ux0, vx0) + ((ox - k) >> 1); add([x, Math.min(uy1, vy1), x + k, Math.max(uy0, vy0)]); }
        // round a corner: out of one building's side, then up or down to the other (or along its edge, where they barely overlap)
        else for (const [[ax0, ay0, ax1, ay1], [bx0, by0, bx1, by1]] of [[box(rooms[ui]), box(rooms[vi])], [box(rooms[vi]), box(rooms[ui])]]) {
          const right = bx0 + bx1 > ax0 + ax1, below = by0 + by1 > ay0 + ay1, x = right ? Math.max(bx0, ax1) : Math.min(bx1, ax0) - w, y = below ? Math.min(ay1, by0) - w : Math.max(ay0, by1);
          if (x < bx0 || x + w > bx1 || y < ay0 || y + w > ay1) continue;
          add(...[right ? [ax1, y, x + w, y + w] : [x, y, ax0, y + w], below ? [x, y + w, x + w, by0] : [x, by1, x + w, y]].filter(([, y0, , y1]) => y1 > y0));
        }
      }
      // open ground, but for the walls of the two buildings themselves (a closed front door's stands just outside its hall): they stay, and the doorway is cut through them
      const skin = Math.ceil(0.35 / cm), byWall = (ends, x, y) => ends.some(([x0, y0, x1, y1]) => x >= x0 - skin && x < x1 + skin && y >= y0 - skin && y < y1 + skin);
      const open = ([x0, y0, x1, y1], ends) => { if (x0 < rad || y0 < rad || x1 > GW - rad || y1 > GH - rad || x1 <= x0 || y1 <= y0) return false; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (owner[y * GW + x] >= 0 || (g[y * GW + x] !== 0 && !(g[y * GW + x] === 1 && byWall(ends, x, y)))) return false; return true; };
      const lay = pairs.sort((p, q) => p.far - q.far).find((p) => p.legs.every((leg) => open(leg, p.ends)));
      if (!lay) return false;
      // (the outbuilding may have been taken as its storey's start, or settled as a group of its own: the house is the start now)
      const inHouse = on0.filter((i) => main[i] === house[0]), hall = (i) => rooms[i].type === "hall" && stand[i] >= 0.2;
      on0.forEach((i) => { if (main[i] === main[lay.vi]) { rooms[i].pathed = true; settled.delete(i); } });
      if (main[startOf.get(0)] !== house[0]) startOf.set(0, inHouse.sort((p, q) => hall(q) - hall(p) || rooms[q].area - rooms[p].area)[0]);
      for (const [x0, y0, x1, y1] of lay.legs) {
        const k = rooms.filter((r) => r.path).length + 1, pid = `path-${k}`, px = [x0 * CELL, y0 * CELL, x1 * CELL, y1 * CELL];
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { if (!g[y * GW + x]) g[y * GW + x] = FLOOR.terrace; owner[y * GW + x] = rooms.length; }
        // (a window in a wall here would pass for a way through, and no doorway would be cut)
        for (let y = Math.max(0, y0 - skin); y < Math.min(GH, y1 + skin); y++) for (let x = Math.max(0, x0 - skin); x < Math.min(GW, x1 + skin); x++) { const i = y * GW + x; if (g[i] === 0 && owner[i] >= 0 && owner[i] < rooms.length && !rooms[owner[i]].path) glazed.add(i); }
        rooms.push({ id: pid, name: k === 1 ? "Path" : `Path ${k}`, type: "terrace", auto: true, path: true, px, area: (px[2] - px[0]) * (px[3] - px[1]),
          src: { id: pid, name: "Path", x: 0, y: 0, width: (x1 - x0) * cm, depth: (y1 - y0) * cm, floor: 0 } });
        stand.push(1);
      }
      return true;
    };
    for (let round = 0; round < rooms.length * 2; round++) {
      const { id, main, got } = pieces(walkable());
      if (got.every((v) => v)) { if (outside(main)) continue; break; }
      // how far in from the shared wall the room's own floor starts (null: not within 1.2 m)
      const reach = (horiz, p, from, dir, room) => { for (let d = inPx; d <= 1.2 / mpp; d += CELL) { const q = from + dir * d, cx = Math.floor((horiz ? p : q) / CELL), cy = Math.floor((horiz ? q : p) / CELL); if (cx < 0 || cy < 0 || cx >= GW || cy >= GH) return null; if (main[room] && id[cy * GW + cx] === main[room]) return d; } return null; };
      let best = null;
      rooms.forEach((u, ui) => {
        if (got[ui]) return;
        rooms.forEach((v, vi) => {
          if (!got[vi] || storey(u) !== storey(v)) return;
          const [ux0, uy0, ux1, uy1] = u.px, [vx0, vy0, vx1, vy1] = v.px;
          // side by side (a wall running up the plan between them), or one above the other
          const tries = [
            { horiz: false, gap: Math.max(vx0 - ux1, ux0 - vx1), lo: Math.max(uy0, vy0), hi: Math.min(uy1, vy1), a: ux1 <= vx0 + gapMax && ux1 < vx1 ? Math.min(ux1, vx0) : Math.min(vx1, ux0), b: ux1 <= vx0 + gapMax && ux1 < vx1 ? Math.max(ux1, vx0) : Math.max(vx1, ux0) },
            { horiz: true, gap: Math.max(vy0 - uy1, uy0 - vy1), lo: Math.max(ux0, vx0), hi: Math.min(ux1, vx1), a: uy1 <= vy0 + gapMax && uy1 < vy1 ? Math.min(uy1, vy0) : Math.min(vy1, uy0), b: uy1 <= vy0 + gapMax && uy1 < vy1 ? Math.max(uy1, vy0) : Math.max(vy1, uy0) },
          ];
          for (const t of tries) {
            if (t.gap > farMax || t.gap < -gapMax || t.hi - t.lo < slimPx + 2 * CELL) continue;
            // (a porch or a cupboard can share less wall than a full doorway: it gets a slimmer one, when nothing wider is on offer)
            const dw = Math.min(doorPx, t.hi - t.lo - 2 * CELL);
            // along the shared wall, the spot nearest its middle with clear floor a step into each room
            const mid = (t.lo + t.hi) / 2, half = (t.hi - t.lo - dw) / 2;
            const first = (t.horiz ? uy0 + uy1 < vy0 + vy1 : ux0 + ux1 < vx0 + vx1) ? [ui, vi] : [vi, ui];   // the room on the near side, and the far one
            // a passage across open space mustn't run through a room on another storey (storeys are drawn side by side)
            const through = (spot) => {
              if (t.gap > 0) for (let q = t.a; q <= t.b; q += CELL) for (let w = spot - dw / 2; w <= spot + dw / 2; w += CELL) {
                const cx = Math.floor((t.horiz ? w : q) / CELL), cy = Math.floor((t.horiz ? q : w) / CELL), o = cx < 0 || cy < 0 || cx >= GW || cy >= GH ? -1 : owner[cy * GW + cx];
                if (o >= 0 && storey(rooms[o]) !== storey(u)) return true;
              }
              return false;
            };
            let at = null, deep = [inPx, inPx], atHit = null;
            for (let d = 0; d <= half; d += CELL) for (const s of d ? [d, -d] : [0]) {
              const p = mid + s, da = reach(t.horiz, p, t.a, -1, first[0]), db = reach(t.horiz, p, t.b, 1, first[1]);
              if (da === null || db === null || through(p)) continue;
              const hit = doorFixtureHit(t.horiz, t.a, t.b, p - dw / 2, p + dw / 2, u, v, fixRects, mpp);
              const better = at === null
                || hit.blocked < atHit.blocked
                || (hit.blocked === atHit.blocked && (hit.hard < atHit.hard - 1e-6 || (Math.abs(hit.hard - atHit.hard) <= 1e-6 && da + db < deep[0] + deep[1] - CELL)));
              if (better) { at = p; deep = [da, db]; atHit = hit; }
            }
            // a passage (up to 3 m: an unlabelled hall or stairs between them) where the rooms were measured too far apart, but only if there's nothing nearer, and one over 1.5 m only as a last resort; and people
            // expect to walk through a hall or a living room rather than someone's bedroom or bathroom
            const score = (v.type === "hall" ? 1000 : v.type === "bathroom" ? -400 : v.type === "bedroom" && u.type !== "bathroom" ? -300 : 0) + (at !== null ? 500 : 0) + (t.hi - t.lo) * mpp - Math.abs(t.gap) * mpp - (t.gap > gapMax ? 150 : 0) - (t.gap > nearMax ? 2000 : 0) - (dw < doorPx ? 100 : 0) - (atHit && atHit.blocked ? 250 : 0);
            const spot = at !== null ? at : mid, key = `${ui} ${vi} ${t.horiz} ${Math.round(spot / CELL)}`;
            if (through(spot)) continue;
            if (!tried.has(key) && (!best || score > best.score)) best = { score, t, deep, at: spot, key, dw, clear: at !== null };
          }
        });
      });
      if (!best) {
        // Nothing left touches what's been reached. The rooms still out may be a group of their own (an annexe, or the
        // house itself when the start was a garden drawn apart from it): join them to each other from their own start.
        const out = rooms.map((r, i) => i).filter((i) => !got[i]), on = (k) => out.filter((i) => storey(rooms[i]) === k);
        const first = out.find((i) => on(storey(rooms[i])).length > 1);   // a single room on its own stays as it is (the plan button still jumps there)
        if (first === undefined) { if (outside(main)) continue; break; }
        const k = storey(rooms[first]), next = on(k).sort((p, q) => (rooms[q].type === "hall" && stand[q] >= 0.2) - (rooms[p].type === "hall" && stand[p] >= 0.2) || rooms[q].area - rooms[p].area)[0];
        got.forEach((v, i) => { if (v && storey(rooms[i]) === k) settled.add(i); });
        startOf.set(k, next);
        continue;
      }
      tried.add(best.key);
      const { t, at, deep, dw } = best, a = t.a - deep[0], b = t.b + deep[1];
      const s0 = at - dw / 2, s1 = at + dw / 2 - 0.01;   // ending on a cell's edge mustn't open the next cell: that can be the outside wall
      const [x0, x1, y0, y1] = t.horiz ? [s0, s1, a, b] : [a, b, s0, s1];
      for (let y = Math.max(0, Math.floor(y0 / CELL)); y <= Math.min(GH - 1, Math.floor(y1 / CELL)); y++)
        for (let x = Math.max(0, Math.floor(x0 / CELL)); x <= Math.min(GW - 1, Math.floor(x1 / CELL)); x++) g[y * GW + x] = 2;
      if (best.clear) for (let q = Math.floor(a / CELL); q <= Math.floor(b / CELL); q++) doorWay.add(t.horiz ? q * GW + Math.floor(at / CELL) : Math.floor(at / CELL) * GW + q);
      if (t.gap > 0) {   // walls down both sides of it where it crosses open space
        const k = Math.max(2, Math.round(0.1 / cm)), at2 = (x, y) => { const i = y * GW + x; if (x >= 0 && y >= 0 && x < GW && y < GH && g[i] === 0 && owner[i] < 0) g[i] = 1; };
        const [cx0, cx1, cy0, cy1] = [x0, x1, y0, y1].map((v) => Math.floor(v / CELL));
        for (let d = 1; d <= k; d++) if (t.horiz) for (let y = Math.floor(t.a / CELL); y <= t.b / CELL; y++) { at2(cx0 - d, y); at2(cx1 + d, y); } else for (let x = Math.floor(t.a / CELL); x <= t.b / CELL; x++) { at2(x, cy0 - d); at2(x, cy1 + d); }
      }
      cut++;
    }
    return cut;
  }

  // Typical furniture for a room, turned to suit it. The stock layout assumes the room's top wall is the one
  // to furnish against, which puts baths across doorways and mirrors over windows. So the layout is tried
  // facing each of the four walls, and the one that keeps pieces out of doorways, off window walls (tall pieces
  // and bedheads) and on the floor is used.
  const FOOTPRINT = { bed: 1.2, sofa: 1.2, table: 1.2, island: 1.1, counter: 1.0, wardrobe: 0.9, bath: 0.9, bookcase: 0.9, sideboard: 0.9, tv: 0.9, shelving: 0.9, vanity: 0.8, desk: 0.8 };
  const AGAINST_A_WALL = new Set(["wardrobe", "vanity", "bookcase", "shelving", "tv", "bed", "counter", "sideboard"]);
  function starterThatFits(U, r, tr, mpp) {
    const [x0, y0, x1, y1] = r.px, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = x1 - x0, h = y1 - y0;
    const { GW, GH, CELL, g } = tr, m = (v) => v / mpp;
    const cell = (px, py) => { const gx = Math.floor(px / CELL), gy = Math.floor(py / CELL); return gx < 0 || gy < 0 || gx >= GW || gy >= GH ? 0 : g[gy * GW + gx]; };
    // what each point of the room's edge is: wall, a doorway (floor carries on beyond), or a window
    const doors = [], wins = [];
    const look = (px, py, nx, ny) => {
      for (let d = -0.3; d <= 0.3; d += 0.06) if (cell(px + nx * m(d), py + ny * m(d)) === 1) return;
      (cell(px + nx * m(0.5), py + ny * m(0.5)) >= 2 ? doors : wins).push([px, py]);
    };
    for (let x = x0 + m(0.2); x <= x1 - m(0.2); x += CELL) { look(x, y0, 0, -1); look(x, y1, 0, 1); }
    for (let y = y0 + m(0.2); y <= y1 - m(0.2); y += CELL) { look(x0, y, -1, 0); look(x1, y, 1, 0); }
    const nearAny = (pts, it, reach) => pts.some((p) => Math.hypot(p[0] - it.x, p[1] - it.y) < reach);
    let best = null;
    for (const turn of [0, 90, 180, 270]) {
      const sw = turn % 180 ? h : w, sh = turn % 180 ? w : h, a = (turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
      const items = U.starter(Object.assign({}, r, { px: [cx - sw / 2, cy - sh / 2, cx + sw / 2, cy + sh / 2] }), r.type, mpp).map((it) => {
        const dx = it.x - cx, dy = it.y - cy;
        return Object.assign({}, it, { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c, rot: ((((it.rot || 0) - turn) % 360) + 360) % 360 });
      });
      let penalty = 0;
      for (const it of items) {
        if (it.type === "rug") continue;
        const reach = m(FOOTPRINT[it.type] || 0.6);
        if (cell(it.x, it.y) < 2) penalty += 20;
        if (nearAny(doors, it, reach + m(0.35))) penalty += 10;
        if (AGAINST_A_WALL.has(it.type) && nearAny(wins, it, reach)) penalty += it.type === "bed" ? 2 : 5;
      }
      if (!best || penalty < best.penalty) best = { penalty, items };
    }
    return best.items;
  }

  // Indoor spaces the plan encloses but no room covers: an entrance lobby, a corridor, a landing. Plans often
  // leave them unlabelled, and without a room they'd be lost (or worse, read as outdoors). Each becomes a hall.
  function addUnnamedSpaces(tr, rooms, mpp) {
    const { GW, GH, CELL, g } = tr, cellM = CELL * mpp, covered = new Uint8Array(GW * GH);
    rooms.forEach((r) => {
      for (let y = Math.max(0, Math.floor(r.px[1] / CELL)); y < Math.min(GH, Math.ceil(r.px[3] / CELL)); y++)
        covered.fill(1, y * GW + Math.max(0, Math.floor(r.px[0] / CELL)), y * GW + Math.min(GW, Math.ceil(r.px[2] / CELL)));
    });
    // indoor floor no room covers, in connected patches
    const seen = new Uint8Array(GW * GH), st = [];
    let added = 0;
    for (let s = 0; s < g.length; s++) {
      if (seen[s] || g[s] < 2 || covered[s]) continue;
      let n = 0, x0 = GW, y0 = GH, x1 = -1, y1 = -1;
      seen[s] = 1; st.push(s);
      while (st.length) {
        const i = st.pop(), x = i % GW, y = (i / GW) | 0;
        n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const j of [x > 0 ? i - 1 : -1, x < GW - 1 ? i + 1 : -1, i - GW, i + GW]) if (j >= 0 && j < g.length && !seen[j] && g[j] >= 2 && !covered[j]) { seen[j] = 1; st.push(j); }
      }
      const w = (x1 - x0 + 1) * cellM, d = (y1 - y0 + 1) * cellM, area = n * cellM * cellM;
      // a room-sized patch, at least corridor width (0.9 m), that mostly fills its outline: not a sliver left
      // between two rooms' boxes
      if (area < 1.2 || Math.min(w, d) < 0.9 || area / (w * d) < 0.55) continue;
      const k = rooms.filter((r) => r.auto).length + 1, id = `hall-${k}`;
      const px = [x0 * CELL, y0 * CELL, (x1 + 1) * CELL, (y1 + 1) * CELL];
      // on a sheet with several floors it belongs to the storey of the labelled room nearest to it
      const gap = (r) => Math.max(0, r.px[0] - px[2], px[0] - r.px[2]) + Math.max(0, r.px[1] - px[3], px[1] - r.px[3]);
      const by = rooms.filter((r) => !r.auto && r.src && Number.isInteger(r.src.floor)).sort((p, q) => gap(p) - gap(q))[0];
      rooms.push({ id, name: k === 1 ? "Hall" : `Hall ${k}`, type: "hall", auto: true, px, area: (px[2] - px[0]) * (px[3] - px[1]),
        src: { id, name: "Hall", x: 0, y: 0, width: w, depth: d, ...(by ? { floor: by.src.floor } : {}) } });
      added++;
    }
    return added;
  }

  // A hall's door-sized opening to the outside is its front door, not a window: close it with wall. (Halls have
  // no windows on most plans; the door leaf drawn swinging outwards would otherwise show as diagonal glass.)
  function closeFrontDoors(tr, rooms, mpp) {
    const { GW, GH, CELL, g } = tr, cm = CELL * mpp, maxRun = Math.round(1.6 / cm), depth = Math.max(2, Math.round(0.25 / cm));
    let closed = 0;
    rooms.filter((r) => r.type === "hall").forEach((r) => {
      const x0 = Math.floor(r.px[0] / CELL), y0 = Math.floor(r.px[1] / CELL), x1 = Math.ceil(r.px[2] / CELL) - 1, y1 = Math.ceil(r.px[3] / CELL) - 1;
      const at = (x, y) => (x < 0 || y < 0 || x >= GW || y >= GH ? 0 : g[y * GW + x]);
      const sides = [
        { n: x1 - x0 + 1, cell: (k, d) => [x0 + k, y0 - 1 - d] }, { n: x1 - x0 + 1, cell: (k, d) => [x0 + k, y1 + 1 + d] },
        { n: y1 - y0 + 1, cell: (k, d) => [x0 - 1 - d, y0 + k] }, { n: y1 - y0 + 1, cell: (k, d) => [x1 + 1 + d, y0 + k] },
      ];
      for (const s of sides) {
        // runs along this side where what's just beyond the room is outside
        let k = 0;
        while (k < s.n) {
          // an opening: outside just beyond the room's edge, and no wall on the edge itself (a hall box drawn
          // over its wall has wall there, and that's not a door)
          const open = (j) => {
            for (let d = -2; d < 0; d++) { const [x, y] = s.cell(j, d); if (at(x, y) === 1) return false; }
            for (let d = 0; d < 2; d++) { const [x, y] = s.cell(j, d); if (at(x, y) === 0) return true; }
            return false;
          };
          if (!open(k)) { k++; continue; }
          let e = k; while (e < s.n && open(e)) e++;
          if (e - k <= maxRun) {
            for (let j = Math.max(0, k - 1); j < Math.min(s.n, e + 1); j++) for (let d = 0; d < depth; d++) {
              const [x, y] = s.cell(j, d);
              if (x >= 0 && y >= 0 && x < GW && y < GH && g[y * GW + x] !== 1) g[y * GW + x] = 1;
            }
            closed++;
          }
          k = e;
        }
      }
      // and anything outside inside the hall itself (between a drawn door leaf and the wall) is hall floor
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (at(x, y) === 0) g[y * GW + x] = 2;
    });
    return closed;
  }

  // ---- furniture that fits ----
  // Size of each kind of piece on the floor, in metres: [along its back, front to back].
  const dimsOf = (it) => {
    const o = it, n = (v, d) => (typeof v === "number" && v > 0 ? v : d);
    switch (it.type) {
      case "sofa": return [n(o.len, 2.4), 0.95];
      case "armchair": return [0.85, 0.85];
      case "ottoman": return [n(o.w, 1), n(o.d, 0.8)];
      case "coffeeRound": case "roundShelf": { const r = n(o.r, 0.5); return [r * 2, r * 2]; }
      case "coffee": return [n(o.w, 1.1), n(o.d, 0.6)];
      case "sideboard": return [n(o.len, 2), 0.5];
      case "sideTable": return [0.46, 0.46];
      case "tv": return [n(o.len, 2.1), 0.45];
      case "shelving": return [n(o.len, 2.4), 0.4];
      case "bookcase": return [n(o.len, 2.2), 0.38];
      case "table": return [n(o.w, 2), n(o.d, 1) + ((o.chairs ?? 3) > 0 ? 1.1 : 0)];
      case "roundTable": { const r = n(o.r, 0.5); return [r * 2 + 0.9, r * 2 + 0.9]; }
      case "chair": return [0.5, 0.5];
      case "island": return [n(o.w, 1.3), n(o.d, 2.4)];
      case "counter": return [n(o.len, 3), 0.62];
      case "bed": return [n(o.w, 1.8) + 0.16, n(o.l, 2.1) + 0.1];
      case "nightstand": return [0.5, 0.42];
      case "bench": return [n(o.len, 1.5), 0.45];
      case "dresser": return [n(o.len, 1.4), 0.5];
      case "wardrobe": return [n(o.len, 2), 0.62];
      case "desk": return [n(o.w, 1.6), 1.25];
      case "console": return [n(o.len, 1.6), 0.4];
      case "bath": return [n(o.len, 1.7), n(o.w, 0.8)];
      case "vanity": return [n(o.len, 1.4), n(o.d, 0.55)];
      case "wc": return [0.42, n(o.d, 0.72)];
      case "shower": return [n(o.w, 0.9), n(o.d, 0.9)];
      case "floorLamp": case "plant": return [0.45, 0.45];
      case "lounger": return [0.7, 2];
      case "planter": return [n(o.len, 2), 0.45];
      case "hottub": return [n(o.w, 2.2), n(o.w, 2.2)];
      default: return null;   // rugs, pictures: anywhere
    }
  };
  // which plan fixture stands for which pieces
  const COVERS = { kitchen_run: ["counter"], island: ["island"], bath: ["bath"], shower: ["shower", "bath"], wc: ["wc"], basin: ["vanity"], bed: ["bed"], wardrobe: ["wardrobe"], sofa: ["sofa"], table: ["table", "roundTable"] };

  // A fixture drawn on the plan, built where it's drawn: its back to the nearest wall, its size from the drawing.
  function fixtureItem(f, px, room, grid) {
    const [x0, y0, x1, y1] = px, mpp = grid.mpp, w = (x1 - x0) * mpp, d = (y1 - y0) * mpp, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    if (!(w > 0.15 && d > 0.15)) return null;
    const isWall = (x, y) => grid.at(x, y) < 2;
    const backing = (side) => {   // how much wall is right behind this side, and how close (starts at the edge so thin partition walls aren't stepped over)
      let hits = 0, dist = 0;
      for (let k = 0; k < 5; k++) {
        const t = 0.15 + (k / 4) * 0.7;
        for (const reach of [-0.04, 0, 0.04, 0.08, 0.14, 0.22, 0.32]) {
          const p = reach / mpp;
          const [x, y] = side === "up" ? [x0 + (x1 - x0) * t, y0 - p] : side === "down" ? [x0 + (x1 - x0) * t, y1 + p] : side === "left" ? [x0 - p, y0 + (y1 - y0) * t] : [x1 + p, y0 + (y1 - y0) * t];
          if (isWall(x, y)) { hits++; dist += Math.max(0, reach); break; }
        }
      }
      return { hits, dist: hits ? dist / hits : Infinity };
    };
    const sides = ["up", "down", "left", "right"].map((s) => ({ s, ...backing(s) })).sort((a, b) => (b.hits >= 2) - (a.hits >= 2) || (Math.abs(a.dist - b.dist) > 0.06 ? a.dist - b.dist : b.hits - a.hits));
    // long, thin pieces (worktops, wardrobes, baths, sofas, basins) have their back along a long side
    const long = w >= d ? ["up", "down"] : ["left", "right"], rect = Math.abs(w - d) > 0.02;
    let side = sides[0].s;
    const edgeDists = room && room.px ? [["up", (y0 - room.px[1]) * mpp], ["down", (room.px[3] - y1) * mpp], ["left", (x0 - room.px[0]) * mpp], ["right", (room.px[2] - x1) * mpp]].sort((a, b) => a[1] - b[1]) : null;
    if (edgeDists && (sides[0].hits < 2 || (edgeDists[0][1] <= 0.08 && sides[0].dist > edgeDists[0][1] + 0.12))) {
      // doorway directly behind the fixture (no wall cells left): fall back to the nearest room edge
      side = edgeDists[0][0];
      if (["kitchen_run", "wardrobe", "bath", "sofa", "basin"].includes(f.type) && rect) { const s = edgeDists.find(([k, v]) => long.includes(k) && v <= 0.35); if (s) side = s[0]; }
      else if (f.type === "wc" && rect) { const s = edgeDists.find(([k, v]) => !long.includes(k) && v <= edgeDists[0][1] + 0.06); if (s) side = s[0]; }
    } else if (["kitchen_run", "wardrobe", "bath", "sofa", "basin"].includes(f.type) && rect) {
      const s = sides.find((o) => long.includes(o.s) && o.hits >= 2);
      if (s) side = s.s;
    } else if (f.type === "wc" && rect) {
      const s = sides.find((o) => !long.includes(o.s) && o.hits >= 2 && o.dist <= sides[0].dist + 0.06);
      if (s) side = s.s;
    }
    const ROT = { up: 0, down: 180, left: 90, right: 270 };
    const along = side === "up" || side === "down" ? w : d, deep = side === "up" || side === "down" ? d : w;
    const base = { room: room.id, x: Math.round(cx * 10) / 10, y: Math.round(cy * 10) / 10, rot: ROT[side], fromPlan: true };
    const r2 = (v) => Math.round(v * 100) / 100;
    switch (f.type) {
      case "kitchen_run": return Object.assign(base, { type: "counter", len: r2(Math.max(0.6, along)) });
      case "island": return Object.assign(base, { type: "island", rot: 0, w: r2(w), d: r2(d) });
      case "bath": return Object.assign(base, { type: "bath", len: r2(Math.min(2, Math.max(1.4, along))), w: r2(Math.min(0.9, Math.max(0.65, deep))) });
      case "shower": return Object.assign(base, { type: "shower", w: r2(Math.max(0.7, along)), d: r2(Math.max(0.7, deep)) });
      case "wc": return Object.assign(base, { type: "wc" });
      case "basin": return Object.assign(base, { type: "vanity", len: r2(Math.min(1.6, Math.max(0.5, along))), basins: along > 1.2 ? 2 : 1 });
      case "bed": return Object.assign(base, { type: "bed", w: r2(Math.min(2, Math.max(0.9, along))), l: r2(Math.min(2.3, Math.max(1.8, deep))) });
      case "wardrobe": return Object.assign(base, { type: "wardrobe", len: r2(Math.max(0.6, along)) });
      case "sofa": return Object.assign(base, { type: "sofa", len: r2(Math.min(3.6, Math.max(1.4, along))) });
      case "table": { const lw = Math.max(w, d), sw = Math.min(w, d); return Object.assign(base, { type: "table", rot: w >= d ? 0 : 90, w: r2(Math.max(0.8, lw)), d: r2(Math.max(0.7, Math.min(1.2, sw))), chairs: Math.max(0, Math.min(4, Math.floor(lw / 0.65))) }); }
    }
    return null;
  }

  const footprint = (it, m, x = it.x, y = it.y, rot = it.rot) => {
    const [a, b] = dimsOf(it), turned = (((rot || 0) % 180) + 180) % 180 === 90, hw = m(turned ? b : a) / 2, hd = m(turned ? a : b) / 2;
    return [x - hw, y - hd, x + hw, y + hd];
  };

  // The plan's fixtures, as pieces, room by room.
  function planFixtures(plan, rooms, built, grid) {
    const out = {};
    for (const f of plan.fixtures || []) {
      let px = null;
      if (built.fromBox && Array.isArray(f.box)) px = built.fromBox(f.box);
      else if (built.toPx && [f.x, f.y, f.width, f.depth].every(Number.isFinite)) { const a = built.toPx(f.x, f.y), b = built.toPx(f.x + f.width, f.y + f.depth); px = [a[0], a[1], b[0], b[1]]; }
      if (!px) continue;
      const cx = (px[0] + px[2]) / 2, cy = (px[1] + px[3]) / 2;
      // its room: the one the plan says, or else the smallest room it's in
      let room = rooms.find((r) => r.id === f.room);
      const inside = (r) => cx >= r.px[0] && cx <= r.px[2] && cy >= r.px[1] && cy <= r.px[3];
      if (!room || !inside(room)) room = rooms.filter(inside).sort((a, b) => a.area - b.area)[0];
      if (!room) continue;
      const it = fixtureItem(f, px, room, grid);
      if (it) (out[room.id] = out[room.id] || []).push({ it, px });
    }
    // drawn clear of each other, but built at a usable size they overlap: settle() finds the smaller one another spot
    const m = (v) => v / grid.mpp, over = (a, b, by) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > by && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > by;
    for (const id of Object.keys(out)) {
      const kept = [], size = ({ r }) => (r[2] - r[0]) * (r[3] - r[1]);
      for (const f of out[id]) f.r = footprint(f.it, m);
      for (const f of out[id].slice().sort((a, b) => size(b) - size(a))) {
        if (kept.some((k) => over(f.r, k.r, m(0.05)) && !over(f.px, k.px, m(0.02)))) f.it.crowded = true; else kept.push(f);
      }
      out[id] = out[id].map((f) => f.it);
    }
    return out;
  }

  // A grid to check placements against: the built model's (1 wall, 0 outside, 2+ floor), in plan pixels.
  function gridOf(model) {
    const g = T.decodeGrid(model.grid), GW = model.grid.w, GH = model.grid.h, C = model.cell;
    return { mpp: model.metresPerPx, cell: C, at: (x, y) => { const cx = Math.floor(x / C), cy = Math.floor(y / C); return cx < 0 || cy < 0 || cx >= GW || cy >= GH ? 0 : g[cy * GW + cx]; } };
  }

  // Put a room's pieces where they fit: on floor, inside the room, clear of each other and of its doorways.
  // The plan's own fixtures are fixed; anything else that doesn't fit where it was put is moved to the nearest
  // spot that does (turning it if need be), or left out if nowhere does.
  function settle(items, room, grid, basinByWindow) {
    const mpp = grid.mpp, m = (v) => v / mpp, [rx0, ry0, rx1, ry1] = room.px;
    // doorways: points on the room's edge with floor carrying on beyond the wall
    const doors = [];
    const probe = (px, py, nx, ny) => {
      for (let d = -0.3; d <= 0.3; d += 0.06) if (grid.at(px + nx * m(d), py + ny * m(d)) === 1) return;
      if (grid.at(px + nx * m(0.5), py + ny * m(0.5)) >= 2 && grid.at(px - nx * m(0.5), py - ny * m(0.5)) >= 2) doors.push([px, py, nx, ny]);
    };
    const step = m(0.1);
    for (let x = rx0 + m(0.2); x <= rx1 - m(0.2); x += step) { probe(x, ry0, 0, -1); probe(x, ry1, 0, 1); }
    for (let y = ry0 + m(0.2); y <= ry1 - m(0.2); y += step) { probe(rx0, y, -1, 0); probe(rx1, y, 1, 0); }
    const rectOf = (it, x, y, rot) => footprint(it, m, x, y, rot);
    const placed = [], solidPlaced = [], NON_SOLID = new Set(["shower"]), tight = (rx1 - rx0) * (ry1 - ry0) * mpp * mpp < 5.5 ? 0.24 : 0.5;   // a box room has to make do with less space inside its door
    // cluster doorway probes into distinct doorways, keeping each doorway's span for walkability BFS
    const doorSeeds = [];
    for (const [dx, dy, nx, ny] of doors) {
      const prev = doorSeeds.find((s) => s.nx === nx && s.ny === ny && Math.hypot(s.x - dx, s.y - dy) < m(0.55));
      if (prev) { prev.sx += dx; prev.sy += dy; prev.n++; prev.x = prev.sx / prev.n; prev.y = prev.sy / prev.n; prev.pts.push([dx, dy]); }
      else doorSeeds.push({ x: dx, y: dy, sx: dx, sy: dy, n: 1, nx, ny, pts: [[dx, dy]] });
    }
    // coarse walkability grid (0.14 m step, finer where the way past a fixture is only just wide enough; player radius R = 0.22 m matching walk3d.js)
    const wstep = Math.min(rx1 - rx0, ry1 - ry0) * mpp < 1.3 ? 0.07 : 0.14, WSTEP = m(wstep), WR = m(0.22), wCols = Math.max(2, Math.ceil((rx1 - rx0) / WSTEP)), wRows = Math.max(2, Math.ceil((ry1 - ry0) / WSTEP));
    const baseWalk = new Uint8Array(wCols * wRows);
    const cellFree = (cx, cy) => {
      const x = rx0 + (cx + 0.5) * WSTEP, y = ry0 + (cy + 0.5) * WSTEP;
      if (grid.at(x, y) < 2) return false;
      return grid.at(x + WR, y) >= 2 && grid.at(x - WR, y) >= 2 && grid.at(x, y + WR) >= 2 && grid.at(x, y - WR) >= 2;
    };
    let baseCount = 0;
    for (let j = 0; j < wRows; j++) for (let i = 0; i < wCols; i++) if (cellFree(i, j)) { baseWalk[j * wCols + i] = 1; baseCount++; }
    const doorCells = doorSeeds.map((s) => {
      // walkable cells just inside any part of the doorway's width
      const cells = new Set();
      for (const [px, py] of s.pts) {
        let best = -1, bd = Infinity;
        const tx = px - s.nx * m(0.3), ty = py - s.ny * m(0.3);
        for (let j = 0; j < wRows; j++) for (let i = 0; i < wCols; i++) if (baseWalk[j * wCols + i]) {
          const d = Math.hypot(rx0 + (i + 0.5) * WSTEP - tx, ry0 + (j + 0.5) * WSTEP - ty);
          if (d < bd) { bd = d; best = j * wCols + i; }
        }
        if (best >= 0) cells.add(best);
      }
      return [...cells];
    }).filter((c) => c.length);
    const minReach = Math.min(Math.round(0.55 / (wstep * wstep)), Math.max(4, Math.floor(baseCount * 0.15)));
    const bfsVisited = new Uint8Array(wCols * wRows), bfsQueue = new Int32Array(wCols * wRows);
    const keepsWalkable = (cand, type) => {
      if ((cand && NON_SOLID.has(type)) || !doorCells.length || baseCount < 8) return true;
      const under = (idx, rects) => {
        if (!baseWalk[idx]) return true;
        const x = rx0 + ((idx % wCols) + 0.5) * WSTEP, y = ry0 + (Math.floor(idx / wCols) + 0.5) * WSTEP;
        for (const p of rects) if (x >= p[0] - WR && x <= p[2] + WR && y >= p[1] - WR && y <= p[3] + WR) return true;
        return false;
      };
      // a doorway already completely under fixed fixtures can't be kept clear by refusing the next piece
      const active = cand ? doorCells.map((cs) => cs.filter((sc) => !under(sc, solidPlaced))).filter((cs) => cs.length) : doorCells;
      if (!active.length) return true;
      const rects = cand ? solidPlaced.concat([cand]) : solidPlaced;
      const blocked = (idx) => under(idx, rects);
      const open = active.map((cs) => cs.filter((sc) => !blocked(sc)));
      if (open.some((cs) => !cs.length)) return false;
      bfsVisited.fill(0);
      let head = 0, tail = 0;
      for (const sc of open[0]) { bfsVisited[sc] = 1; bfsQueue[tail++] = sc; }
      while (head < tail) {
        const u = bfsQueue[head++], ux = u % wCols, uy = (u - ux) / wCols;
        if (ux > 0 && !bfsVisited[u - 1] && !blocked(u - 1)) { bfsVisited[u - 1] = 1; bfsQueue[tail++] = u - 1; }
        if (ux + 1 < wCols && !bfsVisited[u + 1] && !blocked(u + 1)) { bfsVisited[u + 1] = 1; bfsQueue[tail++] = u + 1; }
        if (uy > 0 && !bfsVisited[u - wCols] && !blocked(u - wCols)) { bfsVisited[u - wCols] = 1; bfsQueue[tail++] = u - wCols; }
        if (uy + 1 < wRows && !bfsVisited[u + wCols] && !blocked(u + wCols)) { bfsVisited[u + wCols] = 1; bfsQueue[tail++] = u + wCols; }
      }
      for (const cs of open) if (!cs.some((sc) => bfsVisited[sc])) return false;
      return tail >= minReach;
    };
    const fits = (r, own, sure) => {
      const inset = m(sure ? 0.08 : 0.04);
      if (r[0] < rx0 - m(0.1) || r[1] < ry0 - m(0.1) || r[2] > rx1 + m(0.1) || r[3] > ry1 + m(0.1)) return false;
      for (let y = r[1] + inset; y <= r[3] - inset; y += m(0.08)) for (let x = r[0] + inset; x <= r[2] - inset; x += m(0.08)) if (grid.at(x, y) < 2) return false;
      for (const p of placed) if (p !== own && r[0] < p[2] - m(0.05) && p[0] < r[2] - m(0.05) && r[1] < p[3] - m(0.05) && p[1] < r[3] - m(0.05)) return false;
      // the way in stays clear: nothing across a doorway or in the clearance inside it, though a unit can stand
      // beside the frame (small rooms with doors on several walls would have no wall left otherwise)
      if (!sure) for (const [dx, dy, nx] of doors) {   // (sure: worked out against the doors already)
        const ex = Math.max(r[0] - dx, 0, dx - r[2]), ey = Math.max(r[1] - dy, 0, dy - r[3]);
        if ((nx ? ey : ex) < m(0.15) && (nx ? ex : ey) < m(tight)) return false;
      }
      for (const w of waiting) if (r[0] < w[2] - m(0.05) && w[0] < r[2] - m(0.05) && r[1] < w[3] - m(0.05) && w[1] < r[3] - m(0.05)) return false;
      if (roomy) for (const c of keepClear) if (r[0] < c[2] && c[0] < r[2] && r[1] < c[3] && c[1] < r[3]) return false;
      return true;
    };
    // the space you stand in to use a fitted unit (open a wardrobe, cook, wash) stays clear: 0.6 m in front of it
    const keepClear = [];
    let waiting = [];   // where crowded fixtures still to be placed are drawn: they go back there if nothing else fits
    let roomy = true;   // (given up for a crowded fixture, WC or basin that fits no other way)
    const FITTED = new Set(["wardrobe", "counter", "vanity", "wc", "bath", "shower", "island", "dresser"]);
    const frontZone = (it) => {
      const [x0, y0, x1, y1] = rectOf(it, it.x, it.y, it.rot), c = m(tight < 0.5 ? 0.28 : 0.6), rot = ((((it.rot || 0) % 360) + 360) % 360);
      return rot === 0 ? [x0, y1, x1, y1 + c] : rot === 180 ? [x0, y0 - c, x1, y0] : rot === 90 ? [x1, y0, x1 + c, y1] : [x0 - c, y0, x0, y1];
    };
    const reserveFront = (it, r) => { if (FITTED.has(it.type)) keepClear.push(it.type === "island" ? [r[0] - m(0.5), r[1] - m(0.5), r[2] + m(0.5), r[3] + m(0.5)] : frontZone(it)); };
    const out = [];
    const fixed = items.filter((it) => it.fromPlan && !it.crowded), loose = items.filter((it) => !it.fromPlan || it.crowded);
    for (const it of fixed) {
      const r = dimsOf(it) && rectOf(it, it.x, it.y, it.rot);
      if (r) { placed.push(r); if (!NON_SOLID.has(it.type)) solidPlaced.push(r); }
      if (r) reserveFront(it, r);
      out.push(it);
    }
    // biggest first: they're the hardest to fit; keep essential bathroom fittings (WC, then basin) ahead of optional ones
    const size = (it) => { const d = dimsOf(it); return d ? d[0] * d[1] : 0; };
    const prio = (it) => (it.type === "wc" ? 2 : it.type === "vanity" ? 1 : 0);
    loose.sort((a, b) => !!b.crowded - !!a.crowded || prio(b) - prio(a) || size(b) - size(a));
    // is there wall right behind this piece (its back is the side away from its front)?
    let behindWindow = 0, keptMirror = false;
    const probeBack = (r, rot, t) => {
      const [x0, y0, x1, y1] = r;
      // walk out from the piece's back: the first thing that isn't floor is the wall, or the glass of a window
      // (walls can be thinner than the 12 cm probed, so outside beyond a solid wall isn't a window)
      let v = 2;
      for (let d = 0.02; d <= 0.14 && v >= 2; d += 0.03) {
        const b = m(d), [x, y] = rot === 0 ? [x0 + (x1 - x0) * t, y0 - b] : rot === 180 ? [x0 + (x1 - x0) * t, y1 + b] : rot === 90 ? [x0 - b, y0 + (y1 - y0) * t] : [x1 + b, y0 + (y1 - y0) * t];
        v = grid.at(x, y);
      }
      return v;
    };
    const backed = (r, rot, underSill) => {
      const n = 6;
      let hits = 0;
      behindWindow = 0;
      for (let k = 1; k < n; k++) {
        const v = probeBack(r, rot, k / n);
        if (v === 1 || (underSill && v === 0)) hits++;   // solid wall (or, for worktops, a window above): not a doorway
        if (v === 0) behindWindow++;
      }
      if (!behindWindow && (probeBack(r, rot, 0) === 0 || probeBack(r, rot, 1) === 0)) behindWindow = 1;
      return hits >= (n - 1) * 0.6;
    };
    const WALL_ONLY = new Set(["bookcase", "shelving", "sideboard", "tv", "dresser", "console", "wardrobe", "vanity", "wc", "counter", "nightstand"]);
    const WALL_FIRST = new Set(["bed", "sofa", "desk", "bath"]);
    // fitted runs (worktops, wardrobes, shelving) come in modules: a shorter run where the full one won't go
    const SHORTENS = { counter: 0.6, desk: 0.9, wardrobe: 1.0, bookcase: 0.8, shelving: 0.8, sideboard: 0.9, console: 0.8, vanity: 0.6, planter: 0.8 };
    for (const [i, it0] of loose.entries()) {
      waiting = loose.slice(i + 1).filter((it) => it.crowded).map((it) => rectOf(it, it.x, it.y, it.rot));
      if (!dimsOf(it0)) { out.push(it0); continue; }   // rugs and pictures go where they were put
      const prop = it0.type === "desk" ? "w" : "len", baseLen = it0[prop];
      const lens = [baseLen];
      if (SHORTENS[it0.type]) {
        const minL = SHORTENS[it0.type], start = baseLen || dimsOf(it0)[0];
        for (let l = start - 0.3; l >= minL; l -= 0.3) lens.push(Math.round(l * 100) / 100);
        if ((lens[lens.length - 1] || start) > minL + 0.01) lens.push(minL);
      }
      let spot = null, winSpot = null, winIt = null, it = it0;
      if (it.sure) { const r = rectOf(it, it.x, it.y, it.rot); if (fits(r, null, true) && keepsWalkable(r, it.type)) spot = { x: it.x, y: it.y, rot: it.rot || 0, r }; }
      if (!spot) for (const [len, clear] of [true, false].slice(0, it0.crowded || prio(it0) ? 2 : 1).flatMap((c) => lens.map((l) => [l, c]))) {
      if (!clear && winSpot) break;   // (by the window, with room to stand, comes first)
      roomy = clear;
      it = len === baseLen ? it0 : Object.assign({}, it0, { [prop]: len });
      const rots = [it.rot || 0, (it.rot || 0) + 180, (it.rot || 0) + 90, (it.rot || 0) + 270].map((v) => ((v % 360) + 360) % 360);
      const needWall = WALL_ONLY.has(it.type) || WALL_FIRST.has(it.type);
      for (const wantWall of needWall ? (WALL_ONLY.has(it.type) ? [true] : [true, false]) : [false]) {
        search: for (let rad = 0; rad <= 2.2; rad += 0.1) {
          const n = rad ? Math.max(8, Math.round(rad * 24)) : 1;
          for (const rot of rad ? rots : [rots[0]]) for (let k = 0; k < n; k++) {
            const a = (k / n) * Math.PI * 2, x = it.x + Math.cos(a) * m(rad), y = it.y + Math.sin(a) * m(rad), r = rectOf(it, x, y, rot);
            if (fits(r) && (!wantWall || backed(r, rot, it.type === "counter" || it.type === "desk")) && keepsWalkable(r, it.type)) {
              const win = wantWall && behindWindow > 0;
              if (it.type === "vanity" && win && !basinByWindow) { if (!winSpot) { winSpot = { x, y, rot, r, win: true }; winIt = it; } continue; }
              spot = { x, y, rot, r, win };
              break search;
            }
          }
        }
        if (spot) break;
      }
      if (spot) break;
      }
      roomy = true;
      if (!spot && winSpot) { spot = winSpot; it = winIt; }
      else if (winSpot) keptMirror = true;
      if (!spot && it0.crowded) { it = it0; spot = { x: it.x, y: it.y, rot: it.rot, r: rectOf(it, it.x, it.y, it.rot) }; }   // (the plan has it: better touching than gone)
      if (!spot) continue;   // nowhere it fits: better left out than standing in a wall or a doorway
      placed.push(spot.r);
      if (it0.crowded) reserveFront(Object.assign({}, it, { x: spot.x, y: spot.y, rot: spot.rot }), spot.r);
      if (!NON_SOLID.has(it.type)) solidPlaced.push(spot.r);
      out.push(Object.assign({}, it, { x: Math.round(spot.x * 10) / 10, y: Math.round(spot.y * 10) / 10, rot: spot.rot }, spot.win ? (it.type === "vanity" ? { mirror: false } : { upper: false }) : {}));   // no wall cupboards or mirrors over a window
    }
    // a bath or shower matters more than the basin's mirror: if moving the basin off a window cost one, put it by the window
    const washes = (list) => list.filter((it) => it.type === "bath" || it.type === "shower").length;
    if (keptMirror && washes(out) < washes(items)) {
      const alt = settle(items, room, grid, true);
      if (washes(alt) > washes(out) && alt.some((it) => it.type === "vanity")) return alt;
    }
    return out;
  }

  // Turn seating to face what it's for. The photo reading gives only four rough directions and often gets
  // them wrong, so: a chair faces its nearest table; an armchair faces its coffee table, or else the other
  // seating (so a pair face each other), or else the middle of the room; a sofa faces its coffee table.
  // (rot: 0 faces down the plan, 90 right, 180 up, 270 left; plan pixels.)
  const TABLES_FOR = {
    chair: ["table", "roundTable", "desk", "island", "coffee", "coffeeRound"],
    armchair: ["coffee", "coffeeRound", "ottoman", "table", "roundTable"],
    sofa: ["coffee", "coffeeRound", "ottoman"],
  };
  const SEATS = ["sofa", "armchair", "chair", "bench"];
  function faceSeats(items, room, mpp) {
    const m = (v) => v / mpp, [x0, y0, x1, y1] = room.px, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const nearest = (it, types, reach) => {
      let best = null, bd = m(reach);
      for (const o of items) {
        if (o === it || !types.includes(o.type)) continue;
        const d = Math.hypot(o.x - it.x, o.y - it.y);
        if (d < bd && d > 1) { bd = d; best = o; }
      }
      return best;
    };
    const towards = (it, tx, ty, step) => {
      const deg = (Math.atan2(tx - it.x, ty - it.y) * 180) / Math.PI;
      return ((Math.round(deg / step) * step) % 360 + 360) % 360;
    };
    for (const it of items) {
      if (it.fromPlan || !TABLES_FOR[it.type]) continue;
      if (it.type === "sofa") {   // only when it has a coffee table to face, and square to the room
        const t = nearest(it, TABLES_FOR.sofa, 2.5);
        if (t) it.rot = towards(it, t.x, t.y, 90);
        continue;
      }
      const t = nearest(it, TABLES_FOR[it.type], it.type === "chair" ? 2.2 : 2.5)
        || nearest(it, SEATS, it.type === "chair" ? 4 : 4.5);
      it.rot = t ? towards(it, t.x, t.y, 5) : towards(it, cx, cy, 5);
    }
    return items;
  }

  // An open-plan room big enough for more than one use is split along its length into zones (kitchen at one
  // end, sitting or sleeping at the other), each furnished as a room of that kind; otherwise one stock layout.
  function openPlanStarter(U, r, tr, mpp) {
    const [x0, y0, x1, y1] = r.px, W = (x1 - x0) * mpp, D = (y1 - y0) * mpp;
    const zones = [r.type, ...(r.uses || [])];
    if (zones.length < 2 || W * D < 18 || Math.max(W, D) < 5) return starterThatFits(U, r, tr, mpp);
    const n = Math.min(zones.length, 3, Math.max(2, Math.floor(Math.max(W, D) / 3.2)));
    const along = W >= D, start = along ? x0 : y0, len = along ? x1 - x0 : y1 - y0;
    return zones.slice(0, n).flatMap((type, i) => {
      const a = start + (len * i) / n, b = start + (len * (i + 1)) / n;
      return starterThatFits(U, Object.assign({}, r, { type, px: along ? [a, y0, b, y1] : [x0, a, x1, b] }), tr, mpp);
    });
  }

  // A room's furniture: the plan's fixtures, plus the given pieces (from the photos, or typical ones) that the
  // fixtures don't already stand for, all settled so they fit and with the seating facing the right way.
  function furnishRoom(room, fixtures, pieces, grid) {
    const covered = new Set((fixtures || []).flatMap((f) => COVERS[Object.keys(COVERS).find((k) => fixtureType(f) === k)] || []));
    const keep = pieces.filter((it) => !covered.has(it.type)).map((it) => Object.assign({}, it));
    const all = faceSeats((fixtures || []).concat(keep), room, grid.mpp);
    return faceSeats(settle(all, room, grid), room, grid.mpp);   // again, as settling may have moved things
  }
  const fixtureType = (it) => ({ counter: "kitchen_run", island: "island", bath: "bath", shower: "shower", wc: "wc", vanity: "basin", bed: "bed", wardrobe: "wardrobe", sofa: "sofa", table: "table" })[it.type];

  const rooms_px = (P, room) => { const b = boxOf(room); return { id: room.id, px: b }; };

  // ---- fitting out ----
  // The same finishing for every home, however its plan arrived: daylight in every living space, a look read from its
  // photos (or a designed one), furniture laid out room by room, and pictures on the walls left empty.
  T.Interior.sizeOf = dimsOf;
  const homeOf = (rooms, look) => ({
    has: { dining: rooms.some((r) => r.type === "dining"), wardrobe: rooms.some((r) => r.type === "wardrobe") },
    carpet: (r) => ((look.rooms[r.id] || {}).floorClass || FLOOR[r.type] || 2) === 3,
  });
  // rooms: { id, name, type, uses, px }; keep: pieces already known for a room (from its photos), by room id
  function furnishHome(rooms, model, look, fixtures, keep = {}) {
    const grid = gridOf(model), home = homeOf(rooms, look), out = [];
    for (const r of rooms) {
      if (keep[r.id]) { out.push(...keep[r.id]); continue; }
      const fit = (room) => furnishRoom(room, fixtures && fixtures[r.id], T.Interior.layout(room, grid, look, home), grid);
      let got = fit(r);
      // a box room too tight for a bed becomes a small study, not a bedside table on its own
      if (r.type === "bedroom" && !got.some((it) => it.type === "bed")) got = fit(Object.assign({}, r, { type: "study", uses: [] }));
      out.push(...got);
    }
    const bare = rooms.filter((r) => !(keep[r.id] && keep[r.id].some((it) => it.type === "art")));
    const fake = { model };
    return out.concat(T.Interior.hang(fake, bare, grid, look, out));
  }
  async function readPhotos(rooms, urlsOf) {   // colours measured from each room's photos, here on the device
    const measured = {}, one = async (r) => { const u = urlsOf(r); if (u.length) measured[r.id] = await T.Look.read(u).catch(() => null); };
    await Promise.race([Promise.all(rooms.map(one)), new Promise((ok) => setTimeout(ok, 8000))]); return measured;
  }

  // indoor floor area of the built flat, in square metres (terraces not included)
  function floorArea(model) {
    const g = T.decodeGrid(model.grid), cellM = model.cell * model.metresPerPx;
    let n = 0; for (let i = 0; i < g.length; i++) if (g[i] >= 2 && g[i] !== 5) n++;
    return n * cellM * cellM;
  }
  T.vedutaInternals = { furnishHome, furnishRoom, readPhotos, gridOf, typeOf, usesOf, closeFrontDoors, ensureConnected, addUnnamedSpaces, alignToTrace, alignFromBoxes, tracedModel, enclosedSpaces, wallDistance, finishFit, syntheticModel: (...a) => syntheticModel(...a), autoViews: (...a) => autoViews(...a) };

  T.fromVeduta = async function (project) {
    const U = T.uploadsInternals;
    autoStarted = false; T.vedutaFixtures = null;
    T.embedConfig = { mapsKey: project.mapsKey || "", apiUrl: project.apiUrl || "", projectId: project.projectId, localOnly: project.localOnly };
    const plan = project.plan;
    const rooms = plan.rooms.map((src) => { const type = typeOf(src.name); return { id: src.id, name: src.name, type, uses: usesOf(src.name, type), src }; });
    let built = null;
    if (project.planImage && project.planIsImage) { try { built = await tracedModel(project.planImage, plan, rooms); } catch { built = null; } }
    if (!built) built = syntheticModel(plan, rooms);
    const frontDoors = closeFrontDoors(built.tr, rooms, built.mpp);
    if (frontDoors) console.info(`Floor plan: ${frontDoors} front door${frontDoors > 1 ? "s" : ""} closed (not shown as windows)`);
    const doorsCut = ensureConnected(built.tr, rooms, built.mpp, fixtureRects(plan, rooms, built.toPx, built.fromBox, built.mpp));
    if (doorsCut) console.info(`Floor plan: ${doorsCut} doorway${doorsCut > 1 ? "s" : ""} added so every room can be reached`);
    const windowsCut = T.Interior.ensureWindows(built.tr, rooms, built.mpp);
    if (windowsCut) console.info(`Floor plan: ${windowsCut} window${windowsCut > 1 ? "s" : ""} added where the drawing shows none`);
    const model = U.buildModel(built.tr, rooms, built.mpp);
    model.windows = "punched";   // ordinary windows (wall below the sill and above the head), not floor-to-ceiling glass
    const grid = gridOf(model);
    const fixtures = planFixtures(plan, rooms, built, grid);
    T.vedutaFixtures = fixtures;   // the photo furnishing keeps these too
    const near = (a, b) => !(a.px[2] + 8 < b.px[0] || b.px[2] + 8 < a.px[0] || a.px[3] + 8 < b.px[1] || b.px[3] + 8 < a.px[1]);
    const measured = await readPhotos(rooms, (r) => ((project.photos || {})[r.id] || []).map((p) => p.url));
    const look = T.Look.make({ seed: (project.address || "") + project.projectId, rooms, measured });
    look.measured = measured;
    const photos = project.photos || {}, panos = project.panoramas || {};
    const scanned = (id) => project.modelUrl && (photos[id] || []).length > 0;
    const outRooms = rooms.map((r) => {
      const [x0, y0, x1, y1] = r.px.map((v) => Math.round(v));
      const big = r.src.width > 3.5 && r.src.depth > 3.5;
      // photos become 3D photos when the backend can make depth maps (GET /depth/{project}/{photo}.png)
      const far = Math.max(5, Math.hypot(r.src.width, r.src.depth) * 1.25);
      const media = (photos[r.id] || []).map((p) => Object.assign({ type: "photo", src: p.url, name: p.name },
        project.depthBase ? { depth: `${project.depthBase}/${encodeURIComponent(p.id)}.png`, depthRange: [1.3, far], hfov: 70, depthAuto: true } : {}));
      if (panos[r.id]) media.push({ type: "pano", src: panos[r.id], label: "AI-generated 360° view" });
      return {
        id: r.id, name: r.name, floor: "plan", type: r.type, uses: r.uses,
        ...(r.src && Number.isInteger(r.src.floor) ? { storey: r.src.floor } : {}),   // as the plan gave it; building.js sets the home on the ground from it
        outline: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], media,
        links: rooms.filter((o) => o !== r && near(r, o) && storey(o) === storey(r)).map((o) => ({ to: o.id })),
        big,
        scanned: scanned(r.id) || undefined,
      };
    });
    const pick = (types) => rooms.filter((r) => types.includes(r.type)).sort((a, b) => b.area - a.area)[0];
    const entry = (pick(["hall"]) || pick(["living"]) || rooms[0]).id;
    const start = (project.startRoom && rooms.find((r) => r.id === project.startRoom)) ? project.startRoom : (pick(["living"]) || rooms[0]).id;
    const area = rooms.filter((r) => r.type !== "terrace").reduce((s, r) => s + r.src.width * r.src.depth, 0);
    T.vedutaScan = project.modelUrl ? { url: project.modelUrl, origin: built.origin } : null;
    const property = {
      id: project.projectId || "veduta",
      address: project.title || "Your property",
      subtitle: `${rooms.length} rooms, about ${Math.round(floorArea(model) || area)} sq m`,
      streetAddress: project.address || "",
      location: {},
      north: Number.isFinite(plan.north) ? plan.north : undefined,   // from the plan's north arrow, if it has one
      exteriorPhoto: "",
      startView: "walk",
      entryRoom: entry, startRoom: start,
      floors: [{ id: "plan", name: plan.level || "Floor plan", plan: built.image ? project.planImage : null, planSize: { w: built.tr.w, h: built.tr.h } }],
      rooms: outRooms, model, look,
      furnishing: furnishHome(rooms, model, look, fixtures),
    };
    T.vedutaRooms = rooms.map((r) => ({ id: r.id, name: r.name, type: r.type, uses: r.uses, px: r.px }));   // for refitting once the photos have been read
    try { autoViews(property); } catch (e) { console.warn("Viewpoints couldn’t be worked out", e); }
    return property;
  };

  // ---- viewpoints, worked out from the walls and windows ----
  // Each room gets up to four: from the doorway, from the window, looking outside, and from the far corner,
  // the same kind of buttons the sample flat has hand-placed. Positions are plan pixels; deg 0 looks up the plan.
  const boxOf = (r) => { const xs = r.outline.map((p) => p[0]), ys = r.outline.map((p) => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
  function autoViews(P) {
    const M = P.model;
    if (!M || !M.grid) return;
    const G = T.decodeGrid(M.grid), GW = M.grid.w, GH = M.grid.h, C = M.cell, mpp = M.metresPerPx, m = (v) => v / mpp;
    const cellAt = (x, y) => { const cx = Math.floor(x / C), cy = Math.floor(y / C); return cx < 0 || cy < 0 || cx >= GW || cy >= GH ? 0 : G[cy * GW + cx]; };
    const isFloor = (x, y) => cellAt(x, y) >= 2;
    const facing = (fx, fy, tx, ty) => Math.round((Math.atan2(-(tx - fx), -(ty - fy)) * 180) / Math.PI);
    for (const r of P.rooms) {
      if (r.views && r.views.length) continue;
      const [x0, y0, x1, y1] = boxOf(r), W = (x1 - x0) * mpp, D = (y1 - y0) * mpp;
      if (W < 0.6 || D < 0.6) continue;
      const pad = m(Math.min(0.3, Math.min(W, D) * 0.28));
      const clear = (x, y) => isFloor(x, y) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => isFloor(x + a * pad, y + b * pad));
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, views = [];
      // a clear place to stand near (x, y), in this room: nudged towards its middle until it's off the walls
      // (in a narrow room, a point a metre in from one wall can be through the other, in the next room)
      const mine = (x, y) => !r.outline || T.roomAtPoint(P, x, y) === r;
      const spot = (x, y) => { for (let k = 0; k <= 15; k++) { const t = k * 0.06, px = x + (cx - x) * t, py = y + (cy - y) * t; if (clear(px, py) && mine(px, py)) return [px, py]; } return null; };
      const add = (label, at, look, pitch) => { if (at) views.push({ label, x: Math.round(at[0]), y: Math.round(at[1]), deg: look(at), pitch }); };
      // can you see from a to b without a wall in the way?
      const sees = (a, b) => { const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (C / 2))); for (let k = 0; k <= n; k++) if (!isFloor(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n)) return false; return true; };
      // the room's middle, or the nearest floor to it (an L-shaped room's middle can be in a wall)
      let mid = [cx, cy];
      if (!clear(cx, cy)) for (let r = C; r < Math.min(x1 - x0, y1 - y0) / 2 && !clear(mid[0], mid[1]); r += C)
        for (let a = 0; a < 16; a++) { const px = cx + Math.cos((a * Math.PI) / 8) * r, py = cy + Math.sin((a * Math.PI) / 8) * r; if (clear(px, py)) { mid = [px, py]; break; } }

      // doorways: places where the floor runs straight through the room's edge
      const sides = [{ n: [0, -1], ax: "x", e: y0 }, { n: [0, 1], ax: "x", e: y1 }, { n: [-1, 0], ax: "y", e: x0 }, { n: [1, 0], ax: "y", e: x1 }];
      const doors = [];
      for (const s of sides) {
        const lo = s.ax === "x" ? x0 : y0, hi = s.ax === "x" ? x1 : y1;
        const margin = Math.min(m(0.25), (hi - lo) * 0.15);
        const reach = m(Math.min(0.45, (s.ax === "x" ? D : W) * 0.4));
        let run = 0;
        for (let t = lo + margin; t <= hi - margin + C; t += C) {
          let open = t <= hi - margin;
          for (let d = -reach; d <= reach && open; d += C / 2) {
            const px = s.ax === "x" ? t : s.e + s.n[0] * d, py = s.ax === "x" ? s.e + s.n[1] * d : t;
            if (!isFloor(px, py)) open = false;
          }
          if (open) run += C;
          else { if (run >= m(0.6)) doors.push({ len: run, mid: t - run / 2 - C / 2, s }); run = 0; }
        }
      }
      doors.sort((a, b) => b.len - a.len);
      // the first doorway you can stand just inside and see the room from
      let door = null;
      for (const d of doors) {
        const { s, mid: t } = d;
        // in a small room you stand just inside and look straight in: its middle is too close to aim at
        const small = Math.min(W, D) < 3, span = s.ax === "x" ? D : W, wide = s.ax === "x" ? W : D;
        // ...unless that's across its narrow side (a corridor entered from the side): then down its length, the longer way
        const across = wide >= span * 1.4;
        const inset = m(Math.min(0.9, !across && span < 1.5 ? span * 0.2 : span / 2));
        const at = spot(s.ax === "x" ? t : s.e - s.n[0] * inset, s.ax === "x" ? s.e - s.n[1] * inset : t);
        const look = !small ? (p) => facing(p[0], p[1], mid[0], mid[1])
          : !across ? (p) => facing(p[0], p[1], p[0] - s.n[0], p[1] - s.n[1])
          : s.ax === "x" ? (p) => facing(p[0], p[1], p[0] - x0 > x1 - p[0] ? x0 : x1, p[1])
          : (p) => facing(p[0], p[1], p[0], p[1] - y0 > y1 - p[1] ? y0 : y1);
        const pitch = !small ? undefined : !across && span < 1.3 ? -26 : -10;
        if (at && sees(at, mid)) { door = d; add("From the doorway", at, look, pitch); break; }
      }
      // a small room's first view is the one that takes in most of what's in it: just inside the door can be too
      // close to the basin or the bed, or face across the room's narrow side, so its corners are tried too
      if (Math.min(W, D) < 3) {
        const items = (P.furnishing || []).filter((f) => f.room === r.id && !["rug", "print", "mirror"].includes(f.type));
        const minDist = Math.min(0.6, Math.min(W, D) * 0.35);
        const tiny = Math.max(W, D) < 1.5;
        const reach = (v, throughDoors) => {
          const a = (v.deg * Math.PI) / 180, fx = -Math.sin(a), fy = -Math.cos(a);
          let t = 0;
          for (; t < 5; t += 0.1) { const px = v.x + fx * m(t), py = v.y + fy * m(t); if (!isFloor(px, py) || (!throughDoors && !mine(px, py))) break; }
          return t;
        };
        const score = (v) => {
          const a = (v.deg * Math.PI) / 180, fx = -Math.sin(a), fy = -Math.cos(a);
          let n = 0;
          for (const it of items) {
            const dx = it.x - v.x, dy = it.y - v.y, dist = Math.hypot(dx, dy) * mpp;
            if (dist < minDist) continue;
            const align = ((dx * fx + dy * fy) * mpp) / dist;
            if (align < Math.cos((38 * Math.PI) / 180)) continue;
            n += (dist >= 1 ? 1 : 0.5) * (0.7 + 0.3 * align);   // in frame, centered, and far enough off to be seen whole
          }
          // unfurnished tiny vestibules open onto the home through their doorway rather than staring at a blank wall 0.5 m away
          const openBonus = !items.length && tiny ? Math.min(reach(v, true), 4) * 0.15 : 0;
          return n + Math.min(reach(v, false), 4) * 0.05 + openBonus;
        };
        let best = views[0] ? { v: views[0], n: score(views[0]) } : null;
        const cInX = m(Math.min(0.45, W * 0.32)), cInY = m(Math.min(0.45, D * 0.32));
        for (const [kx, ky] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
          const at = spot(kx + Math.sign(cx - kx) * cInX, ky + Math.sign(cy - ky) * cInY);
          if (!at) continue;
          const far = [x0 + x1 - kx, y0 + y1 - ky], v = { label: "From the corner", x: Math.round(at[0]), y: Math.round(at[1]), deg: facing(at[0], at[1], far[0], far[1]), pitch: Math.min(W, D) < 1.3 && items.length ? -22 : -10 };
          const n = score(v);
          if (sees(at, mid) && (!best || n > best.n)) best = { v, n };
          if (!items.length && tiny && door) {
            const dPt = door.s.ax === "x" ? [door.mid, door.s.e] : [door.s.e, door.mid];
            const vd = { label: "From the corner", x: Math.round(at[0]), y: Math.round(at[1]), deg: facing(at[0], at[1], dPt[0], dPt[1]), pitch: -10 };
            const nd = score(vd);
            if (sees(at, mid) && (!best || nd > best.n)) best = { v: vd, n: nd };
          }
        }
        if (best && best.v !== views[0]) views.unshift(best.v);
      }

      // windows: the longest run of glass on this room's edge
      const glass = (M.glass || []).map(([gx, gy, gw, gh]) => ({ x: (gx + gw / 2) * C, y: (gy + gh / 2) * C, len: Math.max(gw, gh) * C * mpp }))
        .filter((g) => g.len >= 0.5 && g.x > x0 - m(0.4) && g.x < x1 + m(0.4) && g.y > y0 - m(0.4) && g.y < y1 + m(0.4))
        .sort((a, b) => b.len - a.len);
      const win = glass[0];
      if (win) {
        const dist = [[win.y - y0, [0, -1]], [y1 - win.y, [0, 1]], [win.x - x0, [-1, 0]], [x1 - win.x, [1, 0]]].sort((a, b) => a[0] - b[0]);
        const n = dist[0][1];   // outward, towards the window
        const TALL = new Set(["wardrobe", "bookcase", "shelving"]);
        const solid = (P.furnishing || []).filter((f) => f.room === r.id && dimsOf(f));
        const tall = solid.filter((f) => TALL.has(f.type));
        const focal = [];
        for (const f of solid) {
          if (TALL.has(f.type)) continue;
          // a long kitchen run with o.tall has a 1.2 m eye-height fridge/oven tower at one end (furnish2.js)
          if (f.type === "counter" && f.tall && (f.len || 3) > 2.9) {
            const rad = ((f.rot || 0) * Math.PI) / 180, dir = f.tallAt || 1, ox = m(dir * ((f.len || 3) / 2 - 0.6)), wx = m(-0.6 * dir);
            tall.push({ type: "wardrobe", x: f.x + Math.cos(rad) * ox, y: f.y - Math.sin(rad) * ox, rot: f.rot, len: 1.2 });
            focal.push(Object.assign({}, f, { x: f.x + Math.cos(rad) * wx, y: f.y - Math.sin(rad) * wx }));
          } else focal.push(f);
        }
        const inPiece = (px, py, list, padPx) => {
          for (const it of list) {
            const d = dimsOf(it), rad = ((it.rot || 0) * Math.PI) / 180, ca = Math.cos(rad), sa = Math.sin(rad);
            const dx = px - it.x, dy = py - it.y;
            if (Math.abs(dx * ca - dy * sa) <= m(d[0]) / 2 + padPx && Math.abs(dx * sa + dy * ca) <= m(d[1]) / 2 + padPx) return true;
          }
          return false;
        };
        // Pick a clear spot along the window wall and an inward angle that avoids staring straight into a close tall wardrobe/bookcase
        const span = n[0] ? W : D, edge = n[0] < 0 ? x0 : n[0] > 0 ? x1 : n[1] < 0 ? y0 : y1;
        const alo = n[0] ? y0 : x0, ahi = n[0] ? y1 : x1, wAlong = n[0] ? win.y : win.x;
        const padAlong = Math.min(m(0.4), (ahi - alo) * 0.25);
        const clampAlong = (v) => Math.max(alo + padAlong, Math.min(ahi - padAlong, v));
        const depths = [Math.min(0.55, span * 0.22), Math.min(0.85, span * 0.32), Math.min(1.0, span * 0.42)];
        const alongs = [wAlong, wAlong - m(0.6), wAlong + m(0.6), wAlong - m(1.2), wAlong + m(1.2), alo + m(0.45), ahi - m(0.45)].map(clampAlong);
        const freeSpots = [], wallSpots = [];
        for (const dp of depths) for (const al of alongs) {
          const at = spot(n[0] ? edge - n[0] * m(dp) : al, n[0] ? al : edge - n[1] * m(dp));
          if (!at || !sees(at, mid)) continue;
          if (!inPiece(at[0], at[1], solid, m(0.24))) freeSpots.push(at);
          else wallSpots.push(at);
        }
        const candidates = freeSpots.length ? freeSpots : wallSpots;
        const scoreWin = (at, deg) => {
          const a = (deg * Math.PI) / 180, fx = -Math.sin(a), fy = -Math.cos(a);
          let sc = 0;
          for (let off = -24; off <= 24; off += 6) {
            const ra = a + (off * Math.PI) / 180, rfx = -Math.sin(ra), rfy = -Math.cos(ra), cw = 1.4 - Math.abs(off) / 30;
            let hit = false;
            for (let d = 0.15; d <= 4.2; d += 0.15) {
              const px = at[0] + rfx * m(d), py = at[1] + rfy * m(d);
              if (!isFloor(px, py) || !mine(px, py)) {
                if (d < 1.3) sc -= (1.3 - d) * 1.4 * cw;
                sc += Math.min(d, 3.6) * 0.22 * cw;
                hit = true; break;
              }
              if (tall.length && inPiece(px, py, tall, m(0.05))) {
                if (d < 2.8) sc -= (2.8 - d) * 2.4 * cw;
                sc += Math.min(d, 3.6) * 0.1 * cw;
                hit = true; break;
              }
            }
            if (!hit) sc += 3.6 * 0.22 * cw;
          }
          for (const it of focal) {
            const dx = it.x - at[0], dy = it.y - at[1], d = Math.hypot(dx, dy) * mpp;
            if (d < 0.65) continue;
            const align = ((dx * fx + dy * fy) * mpp) / d;
            if (align < Math.cos((34 * Math.PI) / 180)) continue;
            if (!sees(at, [it.x, it.y])) continue;
            if (tall.length && [0.33, 0.55, 0.78].some((t) => inPiece(at[0] + dx * t, at[1] + dy * t, tall, m(0.04)))) continue;
            sc += (d >= 1.0 ? 1.6 : 0.8) * (0.6 + 0.4 * align);
          }
          const lat = Math.abs((n[0] ? at[1] : at[0]) - wAlong) * mpp;
          sc -= lat * 0.35;
          const md = Math.hypot(mid[0] - at[0], mid[1] - at[1]) * mpp;
          if (md > 0.2) sc += ((((mid[0] - at[0]) * fx + (mid[1] - at[1]) * fy) * mpp) / md) * 0.4;
          return sc;
        };
        let bestWin = null;
        for (const at of candidates) {
          const base = facing(at[0], at[1], mid[0], mid[1]);
          const degs = [base, base - 18, base + 18, base - 36, base + 36, base - 54, base + 54];
          for (const it of focal) degs.push(facing(at[0], at[1], it.x, it.y));
          for (const deg of degs) {
            const a = (deg * Math.PI) / 180, fx = -Math.sin(a), fy = -Math.cos(a);
            if (fx * -n[0] + fy * -n[1] <= 0.25) continue;   // always look inward from the window
            const sc = scoreWin(at, deg);
            if (!bestWin || sc > bestWin.sc) bestWin = { at, deg, sc };
          }
        }
        if (bestWin) add("From the window", bestWin.at, () => bestWin.deg);
        else {
          const from = spot(win.x - n[0] * m(1.0), win.y - n[1] * m(1.0));
          if (from && sees(from, mid)) add("From the window", from, (p) => facing(p[0], p[1], mid[0], mid[1]));
        }
        const out = spot(win.x - n[0] * m(0.7), win.y - n[1] * m(0.7));
        add("Looking outside", out, (p) => facing(p[0], p[1], p[0] + n[0], p[1] + n[1]), 0);
      }

      // the far corner of a bigger room, away from where you come in
      if (W >= 3 && D >= 3) {
        const ref = door ? [door.s.ax === "x" ? door.mid : door.s.e, door.s.ax === "x" ? door.s.e : door.mid] : win ? [win.x, win.y] : [x0, y0];
        const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].sort((a, b) => Math.hypot(b[0] - ref[0], b[1] - ref[1]) - Math.hypot(a[0] - ref[0], a[1] - ref[1]));
        for (const [kx, ky] of corners.slice(0, 2)) {
          const at = spot(kx + Math.sign(cx - kx) * m(0.8), ky + Math.sign(cy - ky) * m(0.8));
          if (at && sees(at, mid)) { add("From the far corner", at, (p) => facing(p[0], p[1], mid[0], mid[1])); break; }
        }
      }
      if (views.length) r.views = views;
    }
  }

  // ---- artwork: pictures cut out of the photos and hung on the walls ----
  async function artPieces(P, room, res) {
    const list = res && Array.isArray(res.art) ? res.art : [];
    if (!list.length || !P.model) return [];
    const photos = room.media.filter((x) => x.type === "photo");
    const M = P.model, G = T.decodeGrid(M.grid), GW = M.grid.w, GH = M.grid.h, C = M.cell, mpp = M.metresPerPx;
    const cellAt = (x, y) => { const cx = Math.floor(x / C), cy = Math.floor(y / C); return cx < 0 || cy < 0 || cx >= GW || cy >= GH ? -1 : G[cy * GW + cx]; };
    const [x0, y0, x1, y1] = boxOf(room), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const DIR = { up: [0, -1, 0], down: [0, 1, 180], left: [-1, 0, 90], right: [1, 0, 270] };   // [dx, dy, rot facing into the room]
    const placed = [], out = [];
    // the wall face along a line from the middle of the room; null if it's a window or open
    const wallFace = (wall, along) => {
      const [dx, dy] = DIR[wall];
      let x = dx ? cx : x0 + along * (x1 - x0), y = dy ? cy : y0 + along * (y1 - y0);
      const reach = 0.5 / mpp;   // stay in this room: don't follow a doorway into the next one
      for (let i = 0; i < 4000; i++) {
        if (x < x0 - reach || x > x1 + reach || y < y0 - reach || y > y1 + reach) return null;
        const v = cellAt(x + dx, y + dy);
        if (v === 1) {   // wall: hang on the face we reached
          const cxl = Math.floor((x + dx) / C), cyl = Math.floor((y + dy) / C);
          if (dx > 0) x = cxl * C; else if (dx < 0) x = (cxl + 1) * C;
          if (dy > 0) y = cyl * C; else if (dy < 0) y = (cyl + 1) * C;
          return [x, y];
        }
        if (v < 2) return null;   // glass, outside or off the plan
        x += dx; y += dy;
      }
      return null;
    };
    for (const a of list) {
      const ph = photos[(a.photo | 0) - 1];
      if (!ph || !DIR[a.wall] || !Array.isArray(a.box)) continue;
      let img;
      try { img = await T.loadImage(ph.src); } catch (e) { continue; }
      const IW = img.naturalWidth || img.width, IH = img.naturalHeight || img.height;
      let [bx0, by0, bx1, by1] = a.box.map(Number);
      const ix = (bx1 - bx0) * 0.03, iy = (by1 - by0) * 0.03;   // trim to just inside the frame
      bx0 += ix; bx1 -= ix; by0 += iy; by1 -= iy;
      const sw = (bx1 - bx0) * IW, sh = (by1 - by0) * IH;
      if (!(sw >= 24 && sh >= 24)) continue;
      const k = Math.min(1, 640 / Math.max(sw, sh)), c = document.createElement("canvas");
      c.width = Math.round(sw * k); c.height = Math.round(sh * k);
      c.getContext("2d").drawImage(img, bx0 * IW, by0 * IH, sw, sh, 0, 0, c.width, c.height);
      let src;
      try { src = c.toDataURL("image/jpeg", 0.88); } catch (e) { continue; }   // a photo from another site can't be read
      const r2 = (v) => Math.round(v * 100) / 100;
      const w = r2(Math.min(2.4, Math.max(0.25, a.w || 0.6))), h = r2(Math.min(2, Math.max(0.25, a.h || w * (sh / sw))));
      // where along the wall, kept off the corners, moved along if it would overlap another picture or meet a window
      // the wall it was seen on first; if that's all windows or full, the opposite wall, then the other two
      const OPP = { up: "down", down: "up", left: "right", right: "left" };
      const walls = [a.wall, OPP[a.wall]].concat(Object.keys(DIR).filter((k) => k !== a.wall && k !== OPP[a.wall]));
      let at = null, along = 0.12 + 0.76 * (Number(a.at) || 0.5), wall = a.wall;
      for (const wl of walls) {
        const span = (wl === "up" || wl === "down" ? x1 - x0 : y1 - y0) * mpp;
        for (const shift of [0, 0.05, -0.05, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2, 0.25, -0.25, 0.3, -0.3, 0.35, -0.35, 0.4, -0.4]) {
          const t = Math.min(0.9, Math.max(0.1, along + shift));
          const busy = placed.some((p) => p.wall === wl && Math.abs(p.t - t) * span < (p.w + w) / 2 + 0.15);
          const face = !busy && wallFace(wl, t);
          if (face) { at = face; along = t; wall = wl; break; }
        }
        if (at) break;
      }
      if (!at) continue;
      placed.push({ wall, t: along, w });
      const elev = Math.min((M.wallHeight || 2.7) - 0.15 - h / 2, Math.max(1.5, 0.85 + h / 2));
      out.push({ room: room.id, type: "art", x: Math.round(at[0] * 10) / 10, y: Math.round(at[1] * 10) / 10, rot: DIR[wall][2], src, w, h, elev, fromPhoto: true });
    }
    return out;
  }

  // ---- after each build of the tour: room scans, and "Furnish from photos" ----
  let scanScene = null, scanLoading = null;
  function loadScript(src) {
    return new Promise((resolve, reject) => { const s = document.createElement("script"); s.src = src; s.onload = resolve; s.onerror = reject; document.head.appendChild(s); });
  }
  // The raw MASt3R scans are rough (torn surfaces, stray fragments), so they're off unless asked for.
  let showScans = false;
  try { showScans = localStorage.getItem("tour-scans") === "on"; } catch (e) {}
  function addScanButton() {
    const style = document.querySelector(".view-walk .w3-style");
    if (!T.vedutaScan || !style || style.querySelector(".w3-scans")) return;
    const b = document.createElement("button");
    b.type = "button"; b.className = "w3-deco w3-scans";
    const label = () => { b.textContent = showScans ? "Hide 3D scan" : "Show 3D scan"; b.setAttribute("aria-pressed", String(showScans)); };
    label();
    b.addEventListener("click", () => {
      showScans = !showScans; label();
      try { localStorage.setItem("tour-scans", showScans ? "on" : "off"); } catch (e) {}
      const w3 = T.__w3;
      if (w3 && w3.scans) { w3.scans.visible = showScans; w3.renderer.shadowMap.needsUpdate = true; } else if (showScans) placeScans();
    });
    style.insertBefore(b, style.querySelector("p"));
  }
  async function placeScans() {
    const scan = T.vedutaScan, w3 = T.__w3;
    if (!scan || !w3 || !showScans) return;
    const THREE = w3.THREE;
    if (!scanLoading) scanLoading = (async () => {
      if (!THREE.GLTFLoader) await loadScript(new URL("vendor/GLTFLoader-r128.js", document.baseURI).href);
      const gltf = await new Promise((res, rej) => new THREE.GLTFLoader().load(scan.url, res, undefined, rej));
      // the .glb also holds plan floors and walls; the walk has its own, so keep only the scans
      const keep = [];
      gltf.scene.traverse((o) => { if (/^scan__/.test(o.name)) keep.push(o); });
      const group = new THREE.Group();
      keep.forEach((o) => { o.updateMatrixWorld(true); const c = o.clone(); c.applyMatrix4(o.parent ? o.parent.matrixWorld : new THREE.Matrix4()); group.add(c); });
      group.traverse((m) => { if (m.isMesh) { m.material.side = THREE.DoubleSide; m.castShadow = true; m.receiveShadow = true; } });
      return group;
    })().catch((e) => { console.warn("Room scans couldn’t load", e); return null; });
    scanScene = await scanLoading;
    if (!scanScene || T.__w3 !== w3) return;
    const g = scanScene.clone();
    g.position.set(scan.origin[0], 0, scan.origin[1]);
    w3.scene.add(g);
    w3.scans = g;
    w3.renderer.shadowMap.needsUpdate = true;
  }

  // the message after furnishing outlives the rebuild that applies the furniture
  let lastNote = "", noteTimer = 0;
  function showNote() {
    const walk = document.querySelector(".view-walk");
    if (!walk || T.embedConfig.localOnly) return;
    let n = walk.querySelector(".w3-furnish-note");
    if (!n) {
      n = document.createElement("p"); n.className = "w3-furnish-note"; n.setAttribute("role", "status"); n.setAttribute("aria-live", "polite");
      walk.appendChild(n);
    }
    if (n.textContent !== lastNote) n.textContent = lastNote;
  }
  // progress stays up until the next message; a result (done) clears itself once there has been time to read it
  // (counted from when it is painted: the rebuild before it can hold up drawing for seconds)
  const NOTE_MS = 12000;
  function say(text, done = false) {
    clearTimeout(noteTimer);
    lastNote = text; showNote();
    if (!done) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (lastNote !== text) return;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => say(""), NOTE_MS);
    }));
  }
  function addFurnishButton() {
    if (T.embedConfig.localOnly) return;
    const P = T.P, walk = document.querySelector(".view-walk"), style = walk && walk.querySelector(".w3-style");
    if (!P || !style || style.querySelector(".w3-furnish")) return;
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "w3-deco w3-furnish"; btn.textContent = "Furnish from photos";
    style.insertBefore(btn, style.querySelector("p"));
    let roomId = null;
    const update = (id) => {
      roomId = id;
      const room = T.roomById(T.P, id);
      const n = room ? room.media.filter((m) => m.type === "photo").length : 0;
      btn.hidden = !n; btn.textContent = "Furnish from photos";
    };
    T.on("tour:room", ({ roomId: id }) => update(id));
    btn.addEventListener("click", async () => {
      const room = T.roomById(T.P, roomId);
      if (!room) return;
      btn.disabled = true; btn.textContent = "Looking at the photos…"; say("");
      try {
        const res = await T.embedRequest("veduta:furnish", { roomId: room.id });
        const out = T.uploadsInternals.toFurnishing(T.P, room, res);
        const art = await artPieces(T.P, room, res);
        out.furnishing = furnishRoom(rooms_px(T.P, room), (T.vedutaFixtures || {})[room.id], out.furnishing, gridOf(T.P.model)).concat(art);
        const next = JSON.parse(JSON.stringify(T.state || { rooms: {} }));
        next.rooms = next.rooms || {};
        next.rooms[room.id] = Object.assign({}, next.rooms[room.id], { furnishing: out.furnishing.length ? out.furnishing : undefined, floorClass: out.floorClass, wallColor: out.wallColor || undefined });
        await T.applyState(next, room.id);
        say(out.count ? `Furnished from the photos: ${out.count} pieces${art.length ? ` and ${art.length} picture${art.length > 1 ? "s" : ""}` : ""}, placed approximately.` : "No furniture recognised in the photos.", true);
      } catch (e) {
        btn.disabled = false; btn.textContent = "Furnish from photos";
        say((e && e.message) || "Couldn’t analyse the photos just now. Try again.", true);
      }
    });
    if (T.P) update(location.hash.replace(/^#(room|photos)-/, "") || T.P.startRoom);
  }
  // ---- furnish every photographed room when the walk first opens ----
  // One pass per opening (the backend keeps each room's answer, so later openings are quick). Rooms with a
  // 3D scan keep the scan; a layout the visitor arranged themselves is never replaced.
  let autoStarted = false, here = { pos: null, room: null };
  T.on("tour:position", (p) => (here.pos = p), { persistent: true });
  T.on("tour:room", ({ roomId }) => (here.room = roomId), { persistent: true });
  const arranging = () => !!document.querySelector(".view-walk .is-arranging, .view-walk.is-arranging, .object-dialog[open]");
  const arrangedByHand = () => Array.isArray(T.state && T.state.layout);
  const SOFT = new Set(["rug", "floorLamp", "sideTable", "plant", "towels"]);
  // what the vision model said about a room's finishes, with the floor and paint alongside
  const styleOf = (res) => Object.assign({}, res.style || {}, { floor: res.floor, walls: res.walls, accents: (res.items || []).filter((it) => ["sofa", "armchair", "sideboard", "ottoman", "bed", "rug"].includes(it.type)).map((it) => it.color).filter(T.Look.hex).slice(0, 5) });
  async function autoFurnish() {
    if (autoStarted || !T.P || T.embedConfig.localOnly) return;
    autoStarted = true;
    if (arrangedByHand()) return;
    const patched = (T.state && T.state.rooms) || {};
    const todo = T.P.rooms.filter((r) => !(patched[r.id] && patched[r.id].furnishing) && r.media.some((m) => m.type === "photo"));
    if (!todo.length) return;
    let next = 0, finished = 0;
    const results = {};
    say(`Furnishing ${todo.length} room${todo.length > 1 ? "s" : ""} from your photos…`);
    const worker = async () => {
      while (next < todo.length) {
        const r = todo[next++];
        try { results[r.id] = await T.embedRequest("veduta:furnish", { roomId: r.id }); } catch (e) { /* that room keeps its typical furniture */ }
        finished++;
        if (finished < todo.length) say(`Furnishing from your photos: ${finished} of ${todo.length} rooms…`);
      }
    };
    await Promise.all([worker(), worker()]);   // two at a time, gentle on the AI's rate limits
    while (arranging()) await new Promise((r) => setTimeout(r, 1000));   // don't rebuild under someone arranging
    if (arrangedByHand()) { say(""); return; }
    const P = T.P, U = T.uploadsInternals;
    const state = JSON.parse(JSON.stringify(T.state || { rooms: {} }));
    state.rooms = state.rooms || {};
    let rooms = 0, pieces = 0, pictures = 0;
    const look = T.Look.make({ seed: (T.P.streetAddress || "") + T.embedConfig.projectId, scheme: null, rooms: T.vedutaRooms, measured: (T.P.look && T.P.look.measured) || {}, said: Object.fromEntries(todo.map((r) => [r.id, results[r.id] && styleOf(results[r.id])])) });
    look.measured = (T.P.look && T.P.look.measured) || {};
    for (const r of todo) {
      const room = T.roomById(P, r.id), res = results[r.id];
      if (!room || !res) continue;
      const out = U.toFurnishing(P, room, res);
      const art = await artPieces(P, room, res);
      if (!out.count && !art.length && !out.floorClass && !out.wallColor) continue;
      const patch = {};
      if (out.count || art.length) {
        const fx = (T.vedutaFixtures || {})[room.id] || [];
        // the lamps, rug, side tables and plants a photo reading usually leaves out, where the room has none of its own
        const own = T.vedutaRooms.find((q) => q.id === room.id), has = new Set(out.furnishing.map((it) => it.type)), grid = gridOf(P.model);
        const soft = out.count && own ? T.Interior.layout(own, grid, look, homeOf(T.vedutaRooms, look)).filter((it) => SOFT.has(it.type) && !has.has(it.type) && !(it.type === "rug" && look.rooms[room.id].floorClass === 3)).map((it) => Object.assign(it, { added: true })) : [];
        const settled = furnishRoom(rooms_px(P, room), fx, out.furnishing.concat(soft), grid);
        patch.furnishing = settled.concat(art);
        out.count = settled.filter((it) => !it.fromPlan && !it.added).length;   // what actually fitted
      }
      pictures += art.length;
      if (out.floorClass) patch.floorClass = out.floorClass;
      if (out.wallColor) patch.wallColor = out.wallColor;
      state.rooms[r.id] = Object.assign({}, state.rooms[r.id], patch);
      rooms++; pieces += out.count;
    }
    if (!rooms) { say("Couldn’t read the furniture in your photos, so the rooms show typical furniture.", true); return; }
    // rooms without photos are laid out again in the home's look, and every room's empty walls get their pictures
    state.look = look;
    const keep = Object.fromEntries(Object.entries(state.rooms).filter(([, p]) => p.furnishing).map(([id, p]) => [id, p.furnishing]));
    const all = furnishHome(T.vedutaRooms, P.model, look, T.vedutaFixtures, keep);
    T.vedutaRooms.forEach((r) => { state.rooms[r.id] = Object.assign({}, state.rooms[r.id], { furnishing: all.filter((it) => it.room === r.id) }); });
    while (arranging()) await new Promise((r) => setTimeout(r, 1000));
    if (arrangedByHand()) { say(""); return; }
    const pos = here.pos;
    await T.applyState(state, here.room || P.startRoom);
    if (pos && T.walkTo) T.walkTo(pos.x, pos.y, (pos.heading * 180) / Math.PI);   // stay where you were standing
    say(`Placed ${pieces} pieces${pictures ? ` and ${pictures} picture${pictures > 1 ? "s" : ""}` : ""} from your photos, approximately. Move them with Arrange furniture.`, true);
  }
  T.on("tour:built", () => { if (!T.embedConfig) return; showNote(); setTimeout(() => { addFurnishButton(); addScanButton(); showNote(); placeScans(); autoFurnish(); }, 0); }, { persistent: true });
})();
