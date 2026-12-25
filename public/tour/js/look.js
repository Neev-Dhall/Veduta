/* The look of a home: wall, floor, joinery, metal and cloth colours that belong together, so any flat gets the care
   the sample flat got by hand. It starts from one of a few designed schemes, then takes what the photos show:
     measured  colours read from the pixels here on the device (T.Look.read), so it works with no AI at all
     described what the vision model says it saw (style from /furnish), which wins where both have an answer
   Rooms with no photos follow the rest of the home: the same joinery, the same kind of floor, walls that match. */
(function () {
  const T = window.Tour;
  const HEX = /^#[0-9a-f]{6}$/i, hex = (v) => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : null);
  const rgb = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const toHex = (c) => "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
  const mix = (a, b, k) => { const p = rgb(a), q = rgb(b); return toHex(p.map((v, i) => v + (q[i] - v) * k)); };
  const lum = (h) => { const [r, g, b] = rgb(h); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116), un = (v) => { v /= 255; return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92; };
  const lab = (r, g, b) => { r = un(r); g = un(g); b = un(b); const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089); return [116 * y - 16, 500 * (x - y), 200 * (y - z)]; };

  // floors: plan cell class -> what it is laid with
  const FLOOR_CLASS = { oak: 2, "dark-oak": 7, carpet: 3, stone: 4, tile: 6 };

  const SCHEMES = {
    classic: {
      walls: { any: "#ece7de", bedroom: "#e7e1d7", kitchen: "#efece6", study: "#e3ddd2" }, trim: "#2b211b", trimDark: true, frame: "#4b3a2c", wood: "#3d2c21", tableWood: "#a47d58", metal: "#b08d57", tap: "#d8d8d8",
      sofa: "#e3dccf", cushions: ["#8a7560", "#d8cdbd", "#5a4a3c"], chair: "#d6cbbb", chairCushion: "#2c3550", accent: "#1f6b78", lacquer: "#1d4f86", rug: "#e6e0d6", rugLine: "rgba(150,138,120,0.55)", headboard: "#b7aa94", bedAccent: "#6b5038", throw: "#cbbfa8", curtain: "#cdbfa9",
      cabinet: "#efebe5", island: "#2d333c", worktop: "marble", seat: "#d9cfbf", bedside: "#15100d", oak: "oak-herringbone", tile: "travertine", art: ["#1f6b78", "#8a7560", "#c9a55a", "#2c3550", "#e3dccf"], ceiling: "tray",
    },
    sage: {
      walls: { any: "#e6e4d9", bedroom: "#ccd3c5", kitchen: "#ebe9e1", study: "#b9c2b0" }, trim: "#f3f0e9", frame: "#f3f0e9", wood: "#80603f", tableWood: "#b18a62", metal: "#b08d57", tap: "#b9995f",
      sofa: "#d9d2c3", cushions: ["#7d8f78", "#b8744a", "#eae3d5"], chair: "#8a9a84", chairCushion: "#e6dccb", accent: "#a8623d", lacquer: "#6f8270", rug: "#e4dccd", rugLine: "rgba(125,143,120,0.5)", headboard: "#8f9d87", bedAccent: "#a8623d", throw: "#d3c1a2", curtain: "#dbd3c2",
      cabinet: "#7c8b78", island: "#6a7867", worktop: "marble", seat: "#d8cdb9", bedside: "#8a6846", oak: "oak-boards", tile: "porcelain", art: ["#7d8f78", "#b8744a", "#e0c9a4", "#445244", "#ded5c3"], ceiling: "cornice",
    },
    ink: {
      walls: { any: "#e2ded6", bedroom: "#c6c5c1", kitchen: "#e8e5df", study: "#3f4a55" }, trim: "#f1eee8", frame: "#23262a", wood: "#33261d", tableWood: "#8b6442", metal: "#2f2f31", tap: "#2f2f31",
      sofa: "#59616d", cushions: ["#b98a5a", "#d9d2c6", "#2f3b4c"], chair: "#a4714a", chairCushion: "#e2dacb", accent: "#b98a5a", lacquer: "#2f3b4c", rug: "#d8d2c7", rugLine: "rgba(70,76,86,0.45)", headboard: "#5f6874", bedAccent: "#b98a5a", throw: "#8d8f92", curtain: "#b7b0a4",
      cabinet: "#2f3a47", island: "#e9e6df", worktop: "marble", seat: "#a4714a", bedside: "#2a211a", oak: "oak-boards", tile: "porcelain", art: ["#2f3b4c", "#b98a5a", "#8d8f92", "#1d1f22", "#e2dacb"], ceiling: "tray",
    },
    coast: {
      walls: { any: "#ecebe5", bedroom: "#cfd9df", kitchen: "#f0efea", study: "#dfe3e2" }, trim: "#f5f3ee", frame: "#f5f3ee", wood: "#a27d57", tableWood: "#bd9a72", metal: "#c3c6c9", tap: "#d8d8d8",
      sofa: "#8fa3b4", cushions: ["#ece6da", "#3f5f7d", "#d8b98f"], chair: "#e4ddcf", chairCushion: "#3f5f7d", accent: "#3f5f7d", lacquer: "#e9e7e1", rug: "#e7e2d7", rugLine: "rgba(80,110,140,0.4)", headboard: "#7a91a5", bedAccent: "#d8b98f", throw: "#c9d2d8", curtain: "#e3ddd1",
      cabinet: "#e8eaea", island: "#7d92a3", worktop: "marble", seat: "#cfd6da", bedside: "#a9855e", oak: "oak-boards", tile: "porcelain", art: ["#3f5f7d", "#8fa3b4", "#d8b98f", "#24384a", "#ece6da"], ceiling: "cornice",
    },
  };
  const NAMES = Object.keys(SCHEMES);
  const seedOf = (text) => { let h = 2166136261; for (const c of String(text || "home")) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };

  // ---- reading colours from a photo's own pixels ----
  // Photos of rooms are taken much the same way: floor along the bottom, walls either side at eye height, ceiling on
  // top. The ceiling is nearly always white, so its colour says how the light and camera tinted everything.
  function measure(im) {
    const w = 120, h = Math.max(60, Math.min(160, Math.round((w * (im.naturalHeight || im.height)) / (im.naturalWidth || im.width)))), c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(im, 0, 0, w, h); const d = g.getImageData(0, 0, w, h).data, n = w * h;
    let top = []; for (let y = 0; y < h * 0.2; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; top.push([d[i], d[i + 1], d[i + 2]]); }
    const l0 = (p) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]; top = top.filter((p) => l0(p) < 250).sort((a, b) => l0(b) - l0(a)).slice(0, Math.max(20, top.length >> 1));
    const mean = [0, 1, 2].map((k) => top.reduce((s, p) => s + p[k], 0) / Math.max(1, top.length)), m = l0(mean), spread = Math.max(...mean) - Math.min(...mean);
    const white = m > 120 && spread < 60, gain = white ? mean.map((v) => Math.pow((m * 1.0) / Math.max(20, v), 0.75)) : [1, 1, 1], lift = white ? Math.min(1.35, Math.max(0.9, 236 / m)) : 1;
    const px = new Float32Array(n * 3), rgbs = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const q = [0, 1, 2].map((k) => Math.min(255, d[i * 4 + k] * gain[k] * lift)); rgbs.set(q, i * 3); px.set(lab(...q), i * 3); }
    // group the pixels by colour
    const K = 9, cen = []; for (let k = 0; k < K; k++) { const i = Math.floor(((k + 0.5) / K) * n + (k * 37) % w) % n; cen.push([px[i * 3], px[i * 3 + 1], px[i * 3 + 2]]); }
    const who = new Uint8Array(n);
    for (let it = 0; it < 9; it++) {
      const s = cen.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < n; i++) { let b = 0, bd = 1e9; for (let k = 0; k < K; k++) { const e = (px[i * 3] - cen[k][0]) * 0.7, u = px[i * 3 + 1] - cen[k][1], v = px[i * 3 + 2] - cen[k][2], q = e * e + u * u * 1.6 + v * v * 1.6; if (q < bd) { bd = q; b = k; } } who[i] = b; const t = s[b]; t[0] += px[i * 3]; t[1] += px[i * 3 + 1]; t[2] += px[i * 3 + 2]; t[3]++; }
      s.forEach((t, k) => { if (t[3]) cen[k] = [t[0] / t[3], t[1] / t[3], t[2] / t[3]]; });
    }
    const zone = (inside) => { const t = Array.from({ length: K }, () => [0, 0, 0, 0]); let all = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (!inside(x / w, y / h)) continue; const i = y * w + x, q = t[who[i]]; q[0] += rgbs[i * 3]; q[1] += rgbs[i * 3 + 1]; q[2] += rgbs[i * 3 + 2]; q[3]++; all++; } return t.map((q, k) => ({ k, share: q[3] / all, rgb: q[3] ? [q[0] / q[3], q[1] / q[3], q[2] / q[3]] : null, lab: cen[k] })).filter((q) => q.share > 0.012).sort((a, b) => b.share - a.share); };
    const chroma = (q) => Math.hypot(q.lab[1], q.lab[2]);
    const low = zone((x, y) => y > 0.78 && x > 0.08 && x < 0.92), mid = zone((x, y) => y > 0.2 && y < 0.6), body = zone((x, y) => y > 0.4 && y < 0.95);
    // timber is orange-brown, and lies along the bottom; otherwise the biggest pale or grey patch there
    const timber = low.filter((q) => q.lab[2] > 9 && q.lab[1] > 0 && q.lab[2] > q.lab[1] * 1.1 && q.lab[0] < 78), timberShare = timber.reduce((s, q) => s + q.share, 0);
    const floorQ = timberShare > 0.28 ? timber : low.slice(0, 1), fs = floorQ.reduce((s, q) => s + q.share, 0) || 1;
    const floorRgb = floorQ.length ? [0, 1, 2].map((k) => floorQ.reduce((s, q) => s + q.rgb[k] * q.share, 0) / fs) : null;
    // paint is the big plain patch at eye height, and usually the palest: curtains and joinery are darker, windows burn out
    const wallQ = mid.filter((q) => q.share > 0.12 && q.lab[0] > 34 && q.lab[0] < 97 && chroma(q) < 34).sort((a, b) => b.share * Math.pow(b.lab[0] / 80, 1.6) - a.share * Math.pow(a.lab[0] / 80, 1.6))[0] || null;
    const strong = body.filter((q) => chroma(q) > 15 && q.share > 0.015 && !(timberShare > 0.28 && timber.some((t) => t.k === q.k))).sort((a, b) => chroma(b) * Math.sqrt(b.share) - chroma(a) * Math.sqrt(a.share)).slice(0, 3);
    return { floor: floorRgb && { hex: toHex(floorRgb), lab: lab(...floorRgb), timber: timberShare > 0.28, sure: fs }, wall: wallQ && { hex: toHex(wallQ.rgb), share: wallQ.share }, accents: strong.map((q) => toHex(q.rgb)), busy: body.length };
  }

  // several photos of one room -> one answer
  async function read(urls) {
    const seen = [];
    for (const u of urls.slice(0, 6)) { try { const m = measure(await T.loadImage(u)); if (m.busy > 2) seen.push(m); } catch (e) { /* a photo that can't be opened says nothing */ } }
    if (!seen.length) return null;
    const med = (list) => { const s = list.map(rgb); const far = (c) => s.reduce((t, q) => t + Math.hypot(c[0] - q[0], c[1] - q[1], c[2] - q[2]), 0); return toHex(s.sort((a, b) => far(a) - far(b))[0]); };   // the one the others agree with most
    const walls = seen.filter((m) => m.wall && m.wall.share > 0.15).map((m) => m.wall.hex), floors = seen.filter((m) => m.floor && m.floor.sure > 0.25 && m.floor.lab[2] > -1.5).map((m) => m.floor);   // bluish means a terrace, a pool or the sky
    const wood = floors.filter((q) => q.timber), pick = wood.length * 2 >= floors.length && wood.length ? wood : floors.filter((q) => !q.timber);
    const out = { walls: walls.length ? med(walls) : null, accents: [...new Set(seen.flatMap((m) => m.accents))].slice(0, 4) };
    if (pick.length) { const h = med(pick.map((q) => q.hex)), L = lab(...rgb(h)); if (pick === wood) out.floorColor = h; out.votes = pick.length; out.floor = pick === wood ? (L[0] < 36 ? "dark-oak" : "oak") : L[0] > 58 && Math.hypot(L[1], L[2]) < 16 ? "pale" : "stone"; }
    return out;
  }

  // paint colour from a photo is dimmed and tinted by the light in the room: bring it back towards the tin
  const asPaint = (h) => { if (!h) return null; const L = lum(h), c = rgb(h), k = L < 0.35 ? 1.08 : L < 0.62 ? 1.14 : 1.08, g = c.reduce((a, b) => a + b, 0) / 3, cool = c[2] > c[0], sat = L > 0.7 ? (cool ? 0.12 : 0.55) : 0.85;   // daylight turns white paint blue in photos; hardly anyone paints a wall that pale a blue
     return toHex(c.map((v, i) => Math.min(244, (g + (v - g) * sat) * k * (L > 0.7 ? [1.008, 1, cool ? 0.965 : 0.985][i] : 1)))); };

  // ---- the whole home ----
  // rooms: [{ id, type }]; photos: { roomId: measured }, said: { roomId: style from the vision model }
  function make({ seed, scheme, rooms = [], measured = {}, said = {} }) {
    const styles = Object.values(said).filter(Boolean), vote = (key, ok) => { const t = {}; styles.forEach((s) => { const v = ok(s[key]); if (v) t[v] = (t[v] || 0) + 1; }); return Object.entries(t).sort((a, b) => b[1] - a[1]).map(([v]) => v)[0] || null; };
    const word = (...list) => (v) => (list.includes(v) ? v : null);
    // furniture colours the vision model named say most about the scheme; colours measured from pixels fill in
    const named = styles.flatMap((s) => s.accents || []).filter(hex), accents = named.length > 1 ? named : named.concat(Object.values(measured).filter(Boolean).flatMap((m) => m.accents || []));
    // the scheme nearest to what the photos show; with nothing to go on, one picked by the property itself
    let name = NAMES.includes(scheme) ? scheme : null;
    if (!name && accents.length) { const d = (a, b) => { const p = lab(...rgb(a)), q = lab(...rgb(b)); return Math.hypot((p[0] - q[0]) * 0.4, p[1] - q[1], p[2] - q[2]); }; name = NAMES.map((n) => [n, accents.reduce((s, a) => s + Math.min(...[SCHEMES[n].accent, SCHEMES[n].sofa, SCHEMES[n].headboard, SCHEMES[n].lacquer, ...SCHEMES[n].cushions].map((c) => d(a, c))), 0)]).sort((a, b) => a[1] - b[1])[0][0]; }
    if (!name) name = NAMES[seedOf(seed) % NAMES.length];
    const L = JSON.parse(JSON.stringify(SCHEMES[name])); L.name = name; L.seed = seedOf(seed);
    const trim = vote("trim", hex), frame = vote("window_frame", hex), metal = vote("metal", word("brass", "chrome", "black", "nickel")), wood = vote("wood", hex), ceiling = vote("ceiling", word("flat", "tray", "cornice", "beams"));
    if (trim) { L.trim = trim; L.trimDark = lum(trim) < 0.35; }
    if (frame) L.frame = frame;
    if (metal) { L.metal = { brass: "#b08d57", chrome: "#cfd1d3", black: "#2b2b2d", nickel: "#a8a49c" }[metal]; L.tap = metal === "brass" ? "#b9995f" : L.metal; }
    if (wood) { L.wood = wood; L.tableWood = lum(wood) < 0.3 ? mix(wood, "#b98d62", 0.6) : wood; }
    if (ceiling) L.ceiling = ceiling;
    const pattern = vote("floor_pattern", word("boards", "herringbone")); if (pattern) L.oak = pattern === "herringbone" ? "oak-herringbone" : "oak-boards";
    const units = vote("cabinet_color", hex), island = vote("island_color", hex), tiles = vote("tiles", word("travertine", "marble", "porcelain", "metro", "none")), tileColor = vote("tile_color", hex), cloth = vote("curtain_color", hex);
    if (units) { L.cabinet = units; L.island = island || units; } else if (island) L.island = island;
    if (tiles && tiles !== "none") L.tile = tiles === "travertine" ? "travertine" : "porcelain"; if (tiles === "metro" || tiles === "marble") L.tileColor = tileColor || "#eeece7"; else if (tileColor) L.tileColor = tileColor;
    const worktop = vote("worktop_color", hex); if (worktop) L.worktop = worktop;
    if (cloth) L.curtain = cloth;
    // room by room
    L.rooms = {};
    const house = { floorColor: {} };
    rooms.forEach((r) => {
      const m = measured[r.id], s = said[r.id] || {}, o = (L.rooms[r.id] = {});
      o.wall = hex(s.walls) || (m && asPaint(m.walls)) || null;
      if (m && r.type === "bathroom" && m.floor) m.floor = null;   // a bathroom photo rarely shows enough floor to tell
      const fl = FLOOR_CLASS[s.floor] ? s.floor : m && m.floor ? (/oak/.test(m.floor) ? m.floor : r.type === "bedroom" ? "carpet" : ["kitchen", "utility"].includes(r.type) && !(r.uses || []).length ? "tile" : m.floor === "pale" && m.votes > 1 ? "carpet" : null) : null;   // a rug or a white table can pass for a pale floor, so other rooms need two photos to agree
      if (fl) { o.floor = fl; o.floorClass = FLOOR_CLASS[fl]; const c = hex(s.floor_color) || (m && m.floorColor); if (c) house.floorColor[fl] ||= c; }
      ["curtains", "curtain_color", "window_type", "ceiling", "tiles", "tile_color", "cabinet_color", "island_color", "worktop_color", "accent"].forEach((k) => { if (s[k] != null) o[k] = s[k]; });
    });
    const known = Object.values(L.rooms).filter((o) => o.wall && lum(o.wall) > 0.55).map((o) => o.wall);
    L.houseWall = known.length ? known.sort((a, b) => lum(a) - lum(b))[known.length >> 1] : null;   // rooms with no photos take the home's usual pale wall
    const dry = rooms.filter((r) => ["living", "hall", "dining", "study"].includes(r.type) && L.rooms[r.id].floor && !["stone", "tile"].includes(L.rooms[r.id].floor)).map((r) => L.rooms[r.id].floor);
    L.houseFloor = dry.length ? dry.sort((a, b) => dry.filter((v) => v === b).length - dry.filter((v) => v === a).length)[0] : null;
    L.floorColor = house.floorColor;
    return L;
  }
  const wallOf = (L, room) => { const o = (L.rooms || {})[room.id] || {}; return o.wall || (room.type !== "bedroom" && room.type !== "study" && L.houseWall) || L.walls[room.type] || L.walls.any; };

  T.Look = { SCHEMES, make, read, measure, wallOf, lum, mix, hex, seedOf, FLOOR_CLASS };
})();
