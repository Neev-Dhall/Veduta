/* Furnishing for the 3D walk, modelled after the listing photos.
   Each item in property.furnishing: { room, type, x, y (plan pixels, centre), rot (degrees: 0 faces down the plan,
   90 faces right), ...size and colour options }. Physically based materials, rounded upholstery, soft shadows.
   Returns { group, blocked } where blocked marks plan cells you can't walk through. */
(function () {
  const T = window.Tour;
  const PROC_CACHE = new Map();
  const GEO_CACHE = new Map();

  T.buildFurniture = function (THREE, P, opts) {
    const { s, cs, GW, GH, aniso = 4 } = opts;
    const group = new THREE.Group();
    const blocked = new Uint8Array(GW * GH);
    const lin = (hex) => new THREE.Color(hex).convertSRGBToLinear();
    const srgb = (tex) => { tex.encoding = THREE.sRGBEncoding; tex.anisotropy = aniso; return tex; };

    // ---- procedural textures ----
    const canvasTex = (w, h, draw, repeat) => {
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      draw(c.getContext("2d"), w, h);
      const t = new THREE.CanvasTexture(c);
      if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat); }
      return t;
    };
    const cachedCanvasTex = (key, w, h, draw, repeat) => {
      let c = PROC_CACHE.get(key);
      if (!c) { c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h); PROC_CACHE.set(key, c); }
      const t = new THREE.CanvasTexture(c);
      if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat); }
      return t;
    };
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const veined = (base, vein, n) => srgb(cachedCanvasTex(`v:${base}:${vein}:${n}`, 512, 512, (g, w, h) => {
      g.fillStyle = base; g.fillRect(0, 0, w, h);
      // soft clouding, then veins that wander, each drawn at every wrapped position so it repeats
      const at = (f) => { for (const dx of [-w, 0, w]) for (const dy of [-h, 0, h]) { g.save(); g.translate(dx, dy); f(); g.restore(); } };
      for (let i = 0; i < 20; i++) { const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 95, a = 0.03 + rnd() * 0.05; at(() => { const q = g.createRadialGradient(x, y, 0, x, y, r); q.addColorStop(0, `rgba(120,116,112,${a})`); q.addColorStop(1, "rgba(120,116,112,0)"); g.fillStyle = q; g.fillRect(x - r, y - r, 2 * r, 2 * r); }); }
      g.strokeStyle = vein; g.lineCap = "round";
      for (let i = 0; i < n; i++) {
        let x = rnd() * w, y = rnd() * h, dir = 0.5 + (rnd() - 0.5) * 0.7; const wd = 0.35 + rnd() * rnd() * 2.6, al = 0.08 + rnd() * 0.22, pts = [[x, y]];
        for (let k = 0; k < 32; k++) { dir += (rnd() - 0.5) * 0.5; dir += (0.5 - dir) * 0.08; x += Math.cos(dir) * 9; y += Math.sin(dir) * 9; pts.push([x, y]); }
        at(() => { for (let k = 1; k < pts.length; k++) { g.globalAlpha = al * Math.sin((k / pts.length) * Math.PI); g.lineWidth = wd * (0.6 + 0.4 * Math.sin(k * 0.7 + i)); g.beginPath(); g.moveTo(...pts[k - 1]); g.lineTo(...pts[k]); g.stroke(); } });
      }
      g.globalAlpha = 1;
    }, 0.8));
    let marbleTex = null;
    const marble = () => (marbleTex = marbleTex || veined("#efede8", "#77726d", 24));
    // a hand-tufted rug: loops carved into a dense pile (each has a lit and a shaded edge), with the pile's own grain
    const rugCircles = (base, line) => srgb(cachedCanvasTex(`r:${base}:${line}`, 512, 512, (g, w, h) => {
      g.fillStyle = base; g.fillRect(0, 0, w, h);
      for (let y = 0; y < 7; y++) for (let x = -1; x < 8; x++) {
        const cx = 40 + x * 72.5 + (y % 2) * 35, cy = 37.5 + y * 72.5, a = 0.4 + rnd() * 0.25;
        [[-1.5, "rgba(255,255,255,0.35)", 3.5], [1.5, "rgba(60,48,36,0.35)", 3.5], [0, line, 4.5]].forEach(([d, c, lw]) => { g.globalAlpha = a; g.strokeStyle = c; g.lineWidth = lw; g.beginPath(); g.ellipse(cx + d, cy + d, 31, 22, 0, 0, Math.PI * 2); g.stroke(); });
      }
      g.globalAlpha = 1;
      const im = g.getImageData(0, 0, w, h), d = im.data;
      for (let i = 0; i < w * h; i++) { const n = 1 + (rnd() - 0.5) * 0.2 + Math.sin(((i / w) | 0) * 0.042 + Math.sin((i % w) * 0.026) * 2) * 0.022; for (let c = 0; c < 3; c++) d[i * 4 + c] = Math.min(255, d[i * 4 + c] * n); }
      g.putImageData(im, 0, 0);
    }, 1));

    // ---- materials ----
    const cache = new Map();
    const M = (key, make) => (cache.has(key) ? cache.get(key) : (cache.set(key, make()), cache.get(key)));
    // scanned surfaces (surfaces.js), tinted to the colour asked for
    const SF = T.surf || { apply: (m, name, o) => { m.color = lin((o && o.color) || "#cccccc"); return m; } };
    const cloth = (name, hex, extra) => M(name + hex + (extra ? "d" : ""), () => SF.apply(new THREE.MeshStandardMaterial(Object.assign({ envMapIntensity: 0.5 }, extra)), name, { color: hex }));
    const fabric = (hex, rough) => cloth(rough && rough < 0.8 ? "velvet" : "linen", hex);
    const velvet = (hex) => cloth("velvet", hex), linen = (hex) => cloth("linen", hex);
    // the home's own woods and metals (look.js); the sample flat's are dark oak and brass
    const LK = Object.assign({ wood: "#3d2c21", tableWood: "#a47d58", metal: "#b08d57", tap: "#d8d8d8", cabinet: "#efebe5", island: "#3c3a37", seat: "#cfc4b2" }, P.look || {});
    const darkOak = LK.wood, midOak = LK.tableWood, darkWood = T.Look ? T.Look.lum(darkOak) < 0.3 : true, brassy = (r = 0.3) => metal(LK.metal, r);
    const wood = (hex, rough = 0.45) => M("wood" + hex + rough, () => SF.apply(new THREE.MeshStandardMaterial({ envMapIntensity: 0.9 }), hex === darkOak && darkWood ? "timber-dark" : "timber", { color: hex, rough }));
    const lacquer = (hex) => M("lac" + hex, () => new THREE.MeshPhysicalMaterial({ color: lin(hex), roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 0.8 }));
    const gloss = (hex) => M("gl" + hex, () => new THREE.MeshPhysicalMaterial({ color: lin(hex), roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1 }));
    const metal = (hex, rough = 0.3) => M("met" + hex + rough, () => new THREE.MeshStandardMaterial({ color: lin(hex), metalness: 1, roughness: rough, envMapIntensity: 1.1 }));
    const stone = (tex, rough = 0.25) => M("st" + rough, () => new THREE.MeshPhysicalMaterial({ map: tex(), roughness: rough, clearcoat: 0.35, clearcoatRoughness: 0.08, envMapIntensity: 1 }));
    const travertine = () => M("trav", () => SF.apply(new THREE.MeshStandardMaterial({ envMapIntensity: 1 }), "travertine"));
    const ceramic = () => M("cer", () => new THREE.MeshPhysicalMaterial({ color: lin("#f7f6f2"), roughness: 0.12, clearcoat: 0.8, envMapIntensity: 0.9 }));
    const matte = (hex, rough = 0.85) => M("mat" + hex + rough, () => new THREE.MeshStandardMaterial({ color: lin(hex), roughness: rough, envMapIntensity: 0.4 }));
    const glow = (hex, glowHex, k = 0.8) => M("glow" + hex + glowHex, () => new THREE.MeshStandardMaterial({ color: lin(hex), emissive: lin(glowHex), emissiveIntensity: k, roughness: 0.9, side: THREE.DoubleSide }));
    const mirror = () => M("mir", () => new THREE.MeshStandardMaterial({ color: lin("#dfe6e8"), metalness: 1, roughness: 0.03, envMapIntensity: 1.2 }));
    const water = () => M("water", () => new THREE.MeshStandardMaterial({ color: lin("#1f8f94"), roughness: 0.06, metalness: 0, envMapIntensity: 0.35, emissive: lin("#0b4a4c"), emissiveIntensity: 0.55 }));
    // a spray of small leaves on a card
    const spray = (hex) => M("spray" + hex, () => { const tx = srgb(canvasTex(128, 128, (g, w, h) => { g.clearRect(0, 0, w, h); for (let i = 0; i < 46; i++) { const a = rnd() * 6.3, r = Math.sqrt(rnd()) * 50, l = 150 + rnd() * 105; g.save(); g.translate(64 + Math.cos(a) * r, 64 + Math.sin(a) * r); g.rotate(rnd() * 6.3); g.fillStyle = `rgb(${l},${l},${l * 0.9})`; g.beginPath(); g.ellipse(0, 0, 9, 4.5, 0, 0, 6.3); g.fill(); g.restore(); } })); const m = new THREE.MeshStandardMaterial({ map: tx, color: lin(hex), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.75, envMapIntensity: 0.3 }); const c = lin(hex); m.userData.albedo = [c.r * 0.6, c.g * 0.6, c.b * 0.6]; return m; });
    const leaf = (hex) => M("leaf" + hex, () => new THREE.MeshStandardMaterial({ color: lin(hex), roughness: 0.8, envMapIntensity: 0.3 }));

    // ---- geometry ----
    const geoCache = GEO_CACHE;
    // UVs in metres from each vertex's place on its face; the longer side runs up the picture, the way timber grain does
    function metres(g) {
      const p = g.attributes.position, uv = g.attributes.uv, per = p.count / 6, b = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
      for (let i = 0; i < p.count; i++) [p.getX(i), p.getY(i), p.getZ(i)].forEach((q, k) => { b[k * 2] = Math.min(b[k * 2], q); b[k * 2 + 1] = Math.max(b[k * 2 + 1], q); });
      const len = [b[1] - b[0], b[3] - b[2], b[5] - b[4]], ax = [[2, 1], [2, 1], [0, 2], [0, 2], [0, 1], [0, 1]];
      const shift = (geoCache.size * 0.37) % 1;   // no two sizes show the same cut of the scan
      for (let i = 0; i < p.count; i++) { let [u, v] = ax[Math.min(5, Math.floor(i / per))]; if (len[u] > len[v]) [u, v] = [v, u]; const c = [p.getX(i), p.getY(i), p.getZ(i)]; uv.setXY(i, c[u] + shift, c[v] + shift * 0.7); }
      return g;
    }
    const wob = (x, y, z) => Math.sin(x * 1.7 + y * 2.3 + 1.1) * Math.sin(y * 1.9 - z * 1.3 + 0.4) + 0.5 * Math.sin(x * 3.9 - z * 3.1 + 2.0) * Math.sin(z * 4.3 + y * 2.7);
    // smooth normals across the joins between a shape's faces
    function smooth(g) {
      g.computeVertexNormals();
      const p = g.attributes.position, n = g.attributes.normal, sum = new Map(), key = (i) => `${Math.round(p.getX(i) * 2e4)},${Math.round(p.getY(i) * 2e4)},${Math.round(p.getZ(i) * 2e4)}`;
      for (let i = 0; i < p.count; i++) { const k = key(i), s = sum.get(k) || [0, 0, 0]; s[0] += n.getX(i); s[1] += n.getY(i); s[2] += n.getZ(i); sum.set(k, s); }
      for (let i = 0; i < p.count; i++) { const s = sum.get(key(i)), l = Math.hypot(...s), o0 = [n.getX(i), n.getY(i), n.getZ(i)], ok = l > 0.2, e = ok ? s : Math.hypot(...o0) > 0.5 ? o0 : [0, 1, 0], m = Math.hypot(...e); n.setXYZ(i, e[0] / m, e[1] / m, e[2] / m); }
      return g;
    }
    // how finely a soft shape is divided: by its size, and more coarsely on a phone
    const LITE = window.matchMedia("(pointer: coarse)").matches ? 0.65 : 1;
    const fine = (big) => Math.max(4, Math.round((big < 0.35 ? 5 : big < 0.75 ? 7 : big < 1.3 ? 9 : 11) * LITE));
    // upholstery: a rounded box that swells in the middle and creases a little
    function soft(w, h, d, r, o = {}) {
      const key = "soft" + [w, h, d, r, o.crown || 0, o.crease || 0, o.seed || 0, o.back ? 1 : 0].map((v) => v.toFixed(3)).join();
      if (geoCache.has(key)) return geoCache.get(key);
      const g = roundedBox(w, h, d, r, fine(Math.max(w, h, d))).clone(), p = g.attributes.position, n = g.attributes.normal, sd = (o.seed || 0) * 3.7, crown = o.crown || 0, cr = o.crease || 0;
      for (let i = 0; i < p.count; i++) {
        let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const u = Math.min(1, Math.abs(x) / (w / 2)), v = Math.min(1, Math.abs(z) / (d / 2)), t = Math.min(1, Math.abs(y) / (h / 2));
        if (o.back) z += Math.sign(z) * crown * (1 - u * u * u) * (1 - t * t * t) * v;   // a cushion standing up fills out front and back
        else y += Math.sign(y) * crown * (1 - u * u * u) * (1 - v * v * v) * t;
        if (!o.back) x += Math.sign(x) * crown * 0.45 * (1 - v * v) * (1 - t * t) * u; z += Math.sign(z) * crown * 0.45 * (1 - u * u) * (1 - t * t) * v;
        if (cr) { const f = 11, q = wob(x * f + sd, y * f, z * f * 0.8 + sd) * cr * (0.35 + 0.65 * Math.max(u, v)); x += n.getX(i) * q; y += n.getY(i) * q; z += n.getZ(i) * q; }
        p.setXYZ(i, x, y, z);
      }
      smooth(g); geoCache.set(key, g); return g;
    }
    // a scatter cushion: thick in the middle, thin at the seam, corners drawn out into points
    function cushionGeo(size, thick, seed) {
      const key = `cush${size},${thick},${seed}`; if (geoCache.has(key)) return geoCache.get(key);
      const N = Math.round(11 * LITE), pos = [], uv = [], idx = [], sd = seed * 5.1;
      for (const side of [1, -1]) for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
        const a = (i / N) * 2 - 1, b = (j / N) * 2 - 1, fill = Math.pow(Math.max(0, (1 - a * a * a * a) * (1 - b * b * b * b)), 0.55);
        const x = a * (1 - 0.075 * (1 - b * b) * Math.abs(a)) * size / 2, y = b * (1 - 0.075 * (1 - a * a) * Math.abs(b)) * size / 2, corner = Math.pow(Math.abs(a * b), 1.5);
        const crease = (Math.sin((a * Math.sign(b) - b * Math.sign(a)) * 16 + sd) * 0.006 * corner + wob(x * 14 + sd, y * 14, side) * 0.0045) * Math.min(1, fill * 2);
        pos.push(x, y + size / 2, side * (fill * thick / 2 + crease)); uv.push(x + seed * 0.31, y);
      }
      const M2 = (N + 1) * (N + 1);
      for (let s2 = 0; s2 < 2; s2++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const q = s2 * M2 + j * (N + 1) + i; if (s2) idx.push(q, q + N + 1, q + 1, q + 1, q + N + 1, q + N + 2); else idx.push(q, q + 1, q + N + 1, q + 1, q + N + 2, q + N + 1); }
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); smooth(g); geoCache.set(key, g); return g;
    }
    // piping: a thin cord round a cushion's edge at height y
    function piping(w, d, r, y, rad = 0.0045) {
      const key = `pipe${[w, d, r, y, rad].map((v) => v.toFixed(3))}`; if (geoCache.has(key)) return geoCache.get(key);
      const pts = []; [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]].forEach(([a, b, q]) => { for (let i = 0; i <= 5; i++) { const t = (q + i / 5) * Math.PI / 2; pts.push(new THREE.Vector3(a * (w / 2 - r) + Math.cos(t) * r, y, b * (d / 2 - r) + Math.sin(t) * r)); } });
      const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true, "catmullrom", 0.2), 64, rad, 6, true); geoCache.set(key, g); return g;
    }
    // bedding: a cover lying over a block and hanging down its sides and foot, with loft, creases and a rippled hem
    function drape(w, l, drop, foot, loft, seed) {
      const nu = Math.round(36 * LITE), nv = Math.round(32 * LITE), pos = [], uv = [], idx = [], ew = w / 2, r = 0.05;
      const fold = (t, half) => { const a = Math.abs(t), s2 = Math.sign(t); if (a <= half - r) return [t, 0]; const q = a - (half - r), arc = r * Math.PI / 2; if (q < arc) { const th = q / r; return [s2 * (half - r + Math.sin(th) * r), -(1 - Math.cos(th)) * r]; } return [s2 * half, -r - (q - arc)]; };
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
        const a = ((i / nu) * 2 - 1) * (ew + drop), b = (j / nv) * (l + (foot ? drop : 0)) - l / 2;
        const [x, dx] = fold(a, ew), [z0, dz] = foot && b > 0 ? fold(b, l / 2) : [b, 0], down = Math.min(dx, dz);
        const flat = Math.max(0, 1 + down / 0.05), hang = Math.min(1, -down / Math.max(0.05, drop)), run = dx < dz ? b : a;
        const puff = loft * (0.55 + 0.45 * Math.sin(b * 7.5 + seed) * Math.sin(a * 6.3 + seed * 2)) * Math.min(1, (ew - Math.min(ew, Math.abs(a))) * 9 + 0.35);
        const crease = wob(a * 7 + seed, b * 5, seed) * 0.008 + wob(a * 17, b * 13 + seed, 2) * 0.0035;
        const rip = hang * (Math.sin(run * 19 + seed) * 0.014 + Math.sin(run * 8.3 + seed * 3) * 0.012 + 0.012);
        pos.push(x + (dx <= dz && dx < 0 ? Math.sign(a) * rip : 0), down + flat * (puff + crease) + hang * Math.sin(a * 5 + b * 6) * 0.006, z0 + (dz < dx ? rip : 0)); uv.push(a, b);
      }
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const q = j * (nu + 1) + i; idx.push(q, q + nu + 1, q + 1, q + 1, q + nu + 1, q + nu + 2); }
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
    }
    function roundedBox(w, h, d, r, n = Math.min(w, h, d) < 0.05 ? 3 : 5) {
      r = Math.max(0.001, Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001));
      const key = [w, h, d, r, n].map((v) => v.toFixed(3)).join(",");
      if (geoCache.has(key)) return geoCache.get(key);
      const g = new THREE.BoxGeometry(1, 1, 1, n, n, n);
      const p = g.attributes.position, nr = g.attributes.normal;
      const half = [w / 2, h / 2, d / 2];
      const remap = (u, hf) => { const a = Math.abs(u) * 2, t = a <= 0.5 ? (a / 0.5) * (hf - r) : hf - r + ((a - 0.5) / 0.5) * r; return Math.sign(u) * t; };
      const v = new THREE.Vector3(), c = new THREE.Vector3(), nn = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.set(remap(p.getX(i), half[0]), remap(p.getY(i), half[1]), remap(p.getZ(i), half[2]));
        c.set(Math.max(-half[0] + r, Math.min(half[0] - r, v.x)), Math.max(-half[1] + r, Math.min(half[1] - r, v.y)), Math.max(-half[2] + r, Math.min(half[2] - r, v.z)));
        nn.subVectors(v, c);
        if (nn.lengthSq() < 1e-12) nn.set(nr.getX(i), nr.getY(i), nr.getZ(i)); else nn.normalize();
        v.copy(c).addScaledVector(nn, r);
        p.setXYZ(i, v.x, v.y, v.z); nr.setXYZ(i, nn.x, nn.y, nn.z);
      }
      metres(g);
      geoCache.set(key, g);
      return g;
    }
    const mesh = (parent, geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m; };
    // RB: rounded box sitting on y (bottom), centred on x/z
    const RB = (p, w, h, d, r, mat, x = 0, y = 0, z = 0) => mesh(p, roundedBox(w, h, d, r), mat, x, y + h / 2, z);
    const round = (g, r) => { const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv; for (let i = 0; i < p.count; i++) if (Math.abs(n.getY(i)) > 0.99) uv.setXY(i, p.getX(i), p.getZ(i)); else uv.setXY(i, uv.getX(i) * 2 * Math.PI * r, p.getY(i)); return g; };
    const CY = (p, rTop, rBot, h, mat, x = 0, y = 0, z = 0, seg = 20) => mesh(p, round(new THREE.CylinderGeometry(rTop, rBot, h, seg), Math.max(rTop, rBot)), mat, x, y + h / 2, z);
    // SB: soft upholstery sitting on y; o: { crown, crease, seed }
    const SB = (p, w, h, d, r, mat, x = 0, y = 0, z = 0, o = {}) => mesh(p, soft(w, h, d, r, o), mat, x, y + h / 2, z);
    // a scanned model (models.js), stood on y; false if the library isn't here
    const scan = (p, name, x = 0, y = 0, z = 0, k = 1, turn = 0, dress) => {
      const parts = T.Models && T.Models.get(name); if (!parts) return false;
      const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = turn; g.scale.set(...(Array.isArray(k) ? k : [k, k, k]));
      parts.forEach((q, i) => g.add(new THREE.Mesh(q.geometry, (dress && dress(q, i)) || M("scan" + name + i, () => q.material()))));
      p.add(g); return g;
    };
    // a lamp for the light bake: colour and strength, how far it reaches, and a beam (pow) along an axis if it has one
    const lamp = (p, x, y, z, k = 1, o = {}) => { (p.userData.lamps = p.userData.lamps || []).push(Object.assign({ x, y, z, r: 1.0 * k, g: 0.72 * k, b: 0.42 * k, reach: 4 }, o)); };
    const SP = (p, r, mat, x, y, z, sx = 1, sy = 1, sz = 1) => { const m = mesh(p, new THREE.SphereGeometry(r, 14, 10), mat, x, y, z); m.scale.set(sx, sy, sz); return m; };
    const leg = (p, x, z, h, mat, top = 0.022, bot = 0.016) => CY(p, top, bot, h, mat, x, 0, z, 12);
    const legs4 = (p, w, d, h, mat, inset = 0.07) => [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => leg(p, a * (w / 2 - inset), b * (d / 2 - inset), h, mat));

    let cushN = 0;
    const pillow = (p, x, y, z, hex, tilt = -0.28, size = 0.46) => {
      const m = mesh(p, cushionGeo(size, size * 0.36, cushN++ % 5), cushN % 3 ? velvet(hex) : linen(hex), x, y - 0.02, z);
      m.rotation.set(tilt, (rnd() - 0.5) * 0.35, (rnd() - 0.5) * 0.16);
      return m;
    };
    // a drum shade lit from inside: open top and bottom, brightest by the bulb
    const shadeMat = () => M("shade", () => new THREE.MeshStandardMaterial({ color: lin("#f3e8d6"), emissive: lin("#ffd9a6"), emissiveMap: srgb(canvasTex(8, 128, (g, w, h) => { const q = g.createLinearGradient(0, 0, 0, h); q.addColorStop(0, "#b9b0a2"); q.addColorStop(0.55, "#ffffff"); q.addColorStop(1, "#c9bfae"); g.fillStyle = q; g.fillRect(0, 0, w, h); })), emissiveIntensity: 1.5, roughness: 0.95, side: THREE.DoubleSide, envMapIntensity: 0.3 }));
    const shade = (p, rt, rb, h, x, y, z) => { mesh(p, new THREE.CylinderGeometry(rt, rb, h, 24, 1, true), shadeMat(), x, y + h / 2, z); lamp(p, x, y + h * 0.5, z, 0.55); };
    const lampTable = (p, x, z, y, base = "#5b4733") => {
      SP(p, 0.115, gloss(base), x, y + 0.125, z, 1, 1.08, 1);
      CY(p, 0.05, 0.06, 0.015, brassy(0.3), x, y, z, 24);
      CY(p, 0.012, 0.012, 0.16, brassy(0.3), x, y + 0.24, z, 12);
      shade(p, 0.165, 0.205, 0.25, x, y + 0.36, z);
    };
    // books standing in a row, or lying in a pile (returns the top)
    const BOOKS = ["#e6dfd1", "#2d4a6a", "#7d2f28", "#c9b89a", "#26282b", "#5c6b58", "#d9d2c6", "#8a4b2d", "#3b4a55"];
    const books = (p, n, x, y, z, seed = 0) => { let at = x - n * 0.014; for (let i = 0; i < n; i++) { const w = 0.018 + ((i * 7 + seed) % 5) * 0.005, h = 0.19 + ((i * 5 + seed) % 6) * 0.012, d = 0.14 + ((i * 3 + seed) % 4) * 0.01; RB(p, w, h, d, 0.0025, matte(BOOKS[(i * 4 + seed) % BOOKS.length], 0.62), at + w / 2, y, z); at += w + 0.0015; } };
    const pile = (p, n, x, y, z, seed = 0) => { for (let i = 0; i < n; i++) { const h = 0.022 + ((i * 3 + seed) % 3) * 0.008, w = 0.29 - i * 0.012, d = 0.22 - i * 0.008, tn = (((i * 5 + seed) % 7) - 3) * 0.05; RB(p, w, h, d, 0.003, matte(BOOKS[(i * 4 + seed) % BOOKS.length], 0.5), x, y, z).rotation.y = tn; RB(p, w - 0.008, h - 0.006, d - 0.004, 0.002, matte("#ece5d6", 0.9), x + 0.005, y + 0.003, z + 0.004).rotation.y = tn; y += h; } return y; };

    // lights hung in a row over a table or island: where(i) gives each one's [x, z]
    const hangLamps = (g, n, where) => {
      const bulb = glow("#fbf2df", "#ffd7a0", 1.5);
      for (let i = 0; i < n; i++) {
        const [x, z] = where(i);
        CY(g, 0.0025, 0.0025, Math.max(0.05, (opts.H || 2.7) - 2.3), matte("#222"), x, 2.3, z, 6);
        if (!scan(g, "pendant", x, 1.82, z, 0.62, 0, (q) => (/glass/.test(q.name) ? bulb : brassy(0.3)))) {
          CY(g, 0.004, 0.004, 0.62, matte("#222"), x, 2.1, z, 6); CY(g, 0.035, 0.035, 0.05, brassy(0.3), x, 2.07, z, 16); SP(g, 0.13, bulb, x, 1.95, z);
        }
        lamp(g, x, 1.95, z, 0.6);
      }
    };

    const B = {
      rug(g, o) {
        const w = o.w || 3, d = o.d || 2.4, th = 0.014, mt = new THREE.MeshStandardMaterial({ map: rugCircles(o.color || "#e8e2d7", o.line || "rgba(150,138,120,0.55)"), roughness: 1, envMapIntensity: 0.2 });
        mt.userData.albedo = (() => { const c = lin(o.color || "#e8e2d7"); return [c.r * 0.92, c.g * 0.92, c.b * 0.92]; })();
        const m = mesh(g, new THREE.PlaneGeometry(w, d), mt, 0, th, 0); m.rotation.x = -Math.PI / 2; m.receiveShadow = true;
        // the pile's thickness: a bound edge all round
        const edge = cloth("carpet", o.color || "#e8e2d7");
        [[w, 0.012, 0, d / 2 - 0.006], [w, 0.012, 0, -d / 2 + 0.006]].forEach(([a, b, x, z]) => RB(g, a, th, b, 0.005, edge, x, 0, z)); [[0.012, d, w / 2 - 0.006], [0.012, d, -w / 2 + 0.006]].forEach(([a, b, x]) => RB(g, a, th, b, 0.005, edge, x, 0, 0));
        return false;
      },
      sofa(g, o) {
        const L = o.len || 2.4, D = o.depth || 0.95, f = velvet(o.color || "#e6dfd2"), armW = 0.19, sd = Math.round(L * 10 + (o.x || 0));
        // plinth and frame
        RB(g, L - 0.03, 0.05, D - 0.06, 0.01, wood(darkOak), 0, 0.045, 0);
        legs4(g, L, D, 0.06, wood(darkOak), 0.09);
        SB(g, L - 0.02, 0.24, D - 0.02, 0.035, f, 0, 0.09, 0, { crown: 0.004, crease: 0.0012, seed: sd });
        SB(g, L - 2 * armW + 0.06, 0.6, 0.2, 0.07, f, 0, 0.13, -D / 2 + 0.11, { crown: 0.01, crease: 0.002, seed: sd + 1, back: true });
        [-1, 1].forEach((k) => { SB(g, armW, 0.52, D, 0.05, f, k * (L / 2 - armW / 2), 0.09, 0, { crown: 0.006, crease: 0.0018, seed: sd + 2 + k }); });
        // loose seat and back cushions, each a little different, with piped edges
        const n = Math.max(1, Math.round((L - 2 * armW) / 0.82)), cw = (L - 2 * armW) / n;
        for (let i = 0; i < n; i++) {
          const x = -L / 2 + armW + cw * (i + 0.5), sw = cw - 0.008, sdp = D - 0.27;
          SB(g, sw, 0.17, sdp, 0.055, f, x, 0.32, 0.12, { crown: 0.026, crease: 0.0035, seed: sd + i * 3 });
          [0.045, 0.128].forEach((y) => mesh(g, piping(sw + 0.004, sdp + 0.004, 0.055, 0), f, x, 0.32 + y, 0.12));
          const b = SB(g, cw - 0.015, 0.44, 0.2, 0.08, f, x, 0.475, -D / 2 + 0.285, { crown: 0.04, crease: 0.005, seed: sd + i * 5 + 1, back: true }); b.rotation.x = -0.2;
        }
        const acc = o.cushions || ["#8a7560", "#d8cdbd", "#5a4a3c"], k = Math.min(4, n + 1);
        for (let i = 0; i < k; i++) {
          const m = pillow(g, -L / 2 + armW + 0.27 + (i * (L - 2 * armW - 0.54)) / Math.max(1, k - 1), 0.51, -D / 2 + 0.47 + (i % 2) * 0.03, acc[i % acc.length], -0.36, 0.44 - (i % 2) * 0.05);
          m.rotation.y = (i / Math.max(1, k - 1) - 0.5) * -0.9; m.rotation.z = (rnd() - 0.5) * 0.22;
        }
      },
      armchair(g, o) {
        // tub chair: one thick upholstered shell wrapping round from arm to arm, lower at the front, over a loose seat
        const f = velvet(o.color || "#d7ccbb"), sd = Math.round((o.x || 0) + (o.y || 0)), key = "tub" + sd % 3;
        if (!geoCache.has(key)) {
          const nu = 56, prof = 18, pos = [], uv = [], idx = [], rO = 0.41, th = 0.105, y0 = 0.16;
          for (let i = 0; i <= nu; i++) {
            const t = (i / nu) * 2 - 1, a = t * Math.PI * 0.66, back = Math.pow(Math.cos(t * Math.PI / 2 * 0.96), 0.7), top = 0.58 + 0.25 * back;
            // superellipse plan, open at the front (+z)
            const sx = Math.sin(a), cz = -Math.cos(a), k = Math.pow(Math.pow(Math.abs(sx), 3) + Math.pow(Math.abs(cz), 3), -1 / 3);
            for (let j = 0; j <= prof; j++) {   // section: up the outside, over the rolled top, down the inside
              const q = j / prof; let r, y;
              if (q < 0.4) { r = rO + 0.012 * Math.sin(q / 0.4 * Math.PI); y = y0 + (top - th / 2 - y0) * (q / 0.4); }
              else if (q < 0.65) { const b = ((q - 0.4) / 0.25) * Math.PI; r = rO - th / 2 + Math.cos(b) * th / 2; y = top - th / 2 + Math.sin(b) * th / 2; }
              else { const b = (q - 0.65) / 0.35; r = rO - th - 0.012 * Math.sin(b * Math.PI); y = top - th / 2 - (top - th / 2 - 0.34) * b; }
              const w2 = wob(a * 4 + sd, y * 9, q * 3) * 0.003; r += w2;
              pos.push(sx * k * r, y, cz * k * r * 0.94 + 0.02); uv.push(a * rO, y + q * 0.2);
            }
          }
          for (let i = 0; i < nu; i++) for (let j = 0; j < prof; j++) { const q = i * (prof + 1) + j; idx.push(q, q + 1, q + prof + 1, q + 1, q + prof + 2, q + prof + 1); }
          // close the two arm fronts
          [0, nu].forEach((i) => { const c = pos.length / 3; let sx = 0, sy = 0, sz = 0; for (let j = 0; j <= prof; j++) { const q = (i * (prof + 1) + j) * 3; sx += pos[q]; sy += pos[q + 1]; sz += pos[q + 2]; } pos.push(sx / (prof + 1), sy / (prof + 1), sz / (prof + 1) + 0.012); uv.push(0, 0); for (let j = 0; j < prof; j++) { const q = i * (prof + 1) + j; if (i) idx.push(q, q + 1, c); else idx.push(q + 1, q, c); } });
          const s = new THREE.BufferGeometry(); s.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); s.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); s.setIndex(idx); s.computeVertexNormals(); geoCache.set(key, s);
        }
        mesh(g, geoCache.get(key), cloth("velvet", o.color || "#d7ccbb", { side: THREE.DoubleSide }), 0, 0, 0);
        SB(g, 0.7, 0.17, 0.66, 0.06, f, 0, 0.17, 0.05, { crown: 0.004, seed: sd });
        SB(g, 0.6, 0.14, 0.62, 0.06, f, 0, 0.32, 0.09, { crown: 0.028, crease: 0.003, seed: sd + 1 }); mesh(g, piping(0.604, 0.624, 0.06, 0), f, 0, 0.43, 0.09);
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => { const l = leg(g, a * 0.28, b * 0.26 + 0.02, 0.19, wood(darkOak), 0.02, 0.012); l.rotation.z = a * 0.1; l.rotation.x = -b * 0.1; });
        if (o.cushion) pillow(g, 0, 0.47, -0.13, o.cushion, -0.3, 0.38);
      },
      ottoman(g, o) {
        const w = o.w || 1, d = o.d || 0.8, f = velvet(o.color || "#1f6b78"), nx = Math.max(2, Math.round(w / 0.24)), nz = Math.max(2, Math.round(d / 0.24));
        RB(g, w - 0.04, 0.05, d - 0.04, 0.01, wood(darkOak), 0, 0.02, 0);
        SB(g, w, 0.25, d, 0.04, f, 0, 0.07, 0, { crown: 0.004, crease: 0.001 });
        // buttoned top: the cloth pulled down at each button, folds running between them
        const key = `tuft${w},${d}`;
        if (!geoCache.has(key)) {
          const c = roundedBox(w, 0.14, d, 0.055, 44).clone(), p = c.attributes.position, sx = (w - 0.12) / nx, sz = (d - 0.12) / nz;
          for (let i = 0; i < p.count; i++) {
            const x = p.getX(i), y = p.getY(i), z = p.getZ(i); if (y <= 0) continue;
            const u = (x + w / 2 - 0.06) / sx, v = (z + d / 2 - 0.06) / sz, du = u - Math.round(u), dv = v - Math.round(v), r = Math.hypot(du, dv), e = Math.min(1, (w / 2 - Math.abs(x)) * 14) * Math.min(1, (d / 2 - Math.abs(z)) * 14);
            const dimple = Math.exp(-r * r * 26) * 0.036, a = Math.abs(Math.abs(du) - Math.abs(dv)), fold = Math.exp(-a * a * 420) * 0.012 * (1 - Math.exp(-r * r * 20));
            p.setY(i, y + e * (0.024 - dimple - fold));
          }
          smooth(c); geoCache.set(key, c);
        }
        mesh(g, geoCache.get(key), f, 0, 0.375, 0);
        for (let i = 1; i < nx; i++) for (let j = 1; j < nz; j++) SP(g, 0.013, f, -w / 2 + 0.06 + (i * (w - 0.12)) / nx, 0.437, -d / 2 + 0.06 + (j * (d - 0.12)) / nz, 1, 0.55, 1);
      },
      sideboard(g, o) {
        const L = o.len || 2.2, lac = lacquer(o.color || "#1d4f86");
        RB(g, L, 0.7, 0.45, 0.012, lac, 0, 0.14, 0);
        [-1, 1].forEach((a) => [-1, 1].forEach((b) => RB(g, 0.06, 0.15, 0.06, 0.008, lac, a * (L / 2 - 0.05), 0, b * 0.18)));
        RB(g, L - 0.1, 0.03, 0.05, 0.01, lac, 0, 0.11, 0.2);
        const n = Math.max(2, Math.round(L / 0.55));
        for (let i = 1; i < n; i++) RB(g, 0.006, 0.62, 0.01, 0.002, matte(o.color ? "#1b1a19" : "#0c2a48"), -L / 2 + (i * L) / n, 0.18, 0.226);
        const brass = P.look ? brassy(0.28) : metal("#c49a4c", 0.28);
        for (let i = 0; i < n; i += 2) {
          const x = -L / 2 + ((i + 1) * L) / n;
          const disc = mesh(g, new THREE.CylinderGeometry(0.075, 0.075, 0.012, 40), brass, x, 0.5, 0.232); disc.rotation.x = Math.PI / 2;
          const ring = mesh(g, new THREE.TorusGeometry(0.075, 0.006, 8, 40), brass, x, 0.5, 0.24);
        }
        pile(g, 4, -L / 3, 0.84, 0, 2); pile(g, 3, L / 3, 0.84, 0, 5);
        scan(g, "vase-white", L * 0.02, 0.84, -0.03, 0.9);
      },
      coffeeRound(g, o) {
        const r = o.r || 0.55, gl = gloss("#1c1512");
        CY(g, r, r, 0.05, gl, 0, 0.38, 0, 48);
        CY(g, r * 0.9, r * 0.9, 0.025, gl, 0, 0.1, 0, 48);
        for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 2 + Math.PI / 4; RB(g, 0.05, 0.28, 0.05, 0.01, gl, Math.cos(a) * r * 0.82, 0.1, Math.sin(a) * r * 0.82); }
        const brass = metal("#c9a55a", 0.22);
        CY(g, 0.22, 0.22, 0.012, brass, 0, 0.43, 0, 48);
        mesh(g, new THREE.TorusGeometry(0.22, 0.01, 8, 48), brass, 0, 0.45, 0).rotation.x = Math.PI / 2;
        pile(g, 3, 0.05, 0.128, 0, 1);
        CY(g, 0.035, 0.03, 0.08, brass, 0.06, 0.443, 0.04, 28); CY(g, 0.045, 0.04, 0.055, brass, -0.05, 0.443, -0.05, 28);
      },
      coffee(g, o) {
        // rectangular coffee table: glossy top on a dark plinth, with a few books
        const w = o.w || 1.2, d = o.d || 0.6, gl = gloss("#1c1512");
        RB(g, w, 0.05, d, 0.012, gl, 0, 0.36, 0);
        RB(g, w - 0.12, 0.36, d - 0.12, 0.01, wood(darkOak, 0.45), 0, 0, 0);
        pile(g, 3, -w / 4, 0.41, 0, 3);
        scan(g, "plant-small", w / 4, 0.41, 0, 0.75);
      },
      roundShelf(g, o) {
        const wd = wood(darkOak, 0.45), r = 0.3, h = 0.62;
        CY(g, r, r, 0.03, wd, 0, h - 0.03, 0, 40); CY(g, r, r, 0.03, wd, 0, 0, 0, 40); CY(g, r, r, 0.025, wd, 0, h / 2, 0, 40);
        const sides = mesh(g, new THREE.CylinderGeometry(r, r, h, 40, 1, true, 0.5, Math.PI - 1), M("rsh", () => { const m = wd.clone(); m.side = THREE.DoubleSide; return m; }), 0, h / 2, 0);
        mesh(g, new THREE.CylinderGeometry(r, r, h, 40, 1, true, Math.PI + 0.5, Math.PI - 1), sides.material, 0, h / 2, 0);
        CY(g, 0.05, 0.05, h, wd, 0, 0, 0, 16);
        const cols = ["#1f1f1f", "#e8e1d3", "#3a3a3a", "#c94a3a", "#e8e1d3", "#2d4a6a"];
        for (let i = 0; i < 6; i++) { const a = -0.5 + i * 0.2; RB(g, 0.035, 0.24, 0.17, 0.003, matte(cols[i], 0.7), Math.sin(a) * 0.18, 0.04, Math.cos(a) * 0.18).rotation.y = a; }
        // marble disc sculpture on a black base
        RB(g, 0.16, 0.05, 0.1, 0.005, matte("#111111", 0.4), 0, h, 0);
        const disc = mesh(g, new THREE.TorusGeometry(0.1, 0.075, 20, 48), stone(marble, 0.3), 0, h + 0.2, 0);
        disc.scale.set(1, 1, 0.38);
      },
      // a small round table by a sofa or bed, with a lamp and a book or two
      sideTable(g, o) {
        const r = o.r || 0.23, br = brassy(0.3);
        CY(g, r, r, 0.022, o.top === "wood" ? wood(darkOak, 0.4) : stone(marble, 0.25), 0, 0.53, 0, 44); CY(g, 0.014, 0.014, 0.52, br, 0, 0.01, 0, 14); CY(g, r * 0.62, r * 0.66, 0.014, br, 0, 0, 0, 40);
        lampTable(g, 0, -0.03, 0.552, LK.bedside || "#5b4733");
      },
      mirror(g, o) {
        const w = o.w || 0.8, h = o.h || 1, y = o.elev || 1.55, br = brassy(0.3);
        RB(g, w, h, 0.03, 0.01, br, 0, y - h / 2, 0.015); RB(g, w - 0.06, h - 0.06, 0.008, 0.003, mirror(), 0, y - h / 2 + 0.03, 0.03); return false;
      },
      // an abstract print in the home's own colours, framed with a wide mount
      print(g, o) {
        const w = o.w || 0.6, h = o.h || 0.8, y = o.elev || 1.5, cols = o.colours || ["#2c3550", "#8a7560", "#c9a55a", "#e3dccf"], fr = 0.024;
        const pKey = `p:${o.seed || 0}:${w}:${h}:${cols.join(",")}`;
        const tex = M("print" + pKey, () => srgb(cachedCanvasTex(pKey, Math.round(360 * Math.min(1, w / h)), Math.round(360 * Math.min(1, h / w)), (c, W, Hh) => {
          let sd = ((o.seed || 1) * 7919) % 2147483647 || 1; const r = () => ((sd = (sd * 16807) % 2147483647) / 2147483647), pick = () => cols[Math.floor(r() * cols.length)], kind = Math.floor(r() * 5), u = Math.max(W, Hh) / 360;
          // ink and paint are never one flat value: each shape is laid a little heavier at one end than the other
          const tone = (hex, k) => { if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex; const n = parseInt(hex.slice(1), 16), f = (v) => Math.max(0, Math.min(255, Math.round(v * k))); return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`; };
          const wash = (hex) => { const a = r() * 6.28, gr = c.createLinearGradient(W / 2 - Math.cos(a) * W / 2, Hh / 2 - Math.sin(a) * Hh / 2, W / 2 + Math.cos(a) * W / 2, Hh / 2 + Math.sin(a) * Hh / 2); gr.addColorStop(0, tone(hex, 1.12)); gr.addColorStop(0.55, hex); gr.addColorStop(1, tone(hex, 0.84)); return gr; };
          c.fillStyle = "#f3efe6"; c.fillRect(0, 0, W, Hh); const mt = Math.min(W, Hh) * 0.13; c.save(); c.beginPath(); c.rect(mt, mt, W - 2 * mt, Hh - 2 * mt); c.clip(); c.fillStyle = "#ebe5d8"; c.fillRect(0, 0, W, Hh);
          if (kind === 0) for (let i = 0; i < 4; i++) { c.globalAlpha = 0.92; c.fillStyle = wash(pick()); let yy = Hh * (0.25 + i * 0.18); c.beginPath(); c.moveTo(0, Hh); c.lineTo(0, yy); const a = r() * 6, q = 0.05 + r() * 0.07; for (let x = 0; x <= W; x += 4) c.lineTo(x, yy + Math.sin(a + (x / W) * (3 + r() * 0.05 + i)) * Hh * q); c.lineTo(W, Hh); c.fill(); }
          else if (kind === 1) for (let i = 0; i < 5; i++) { c.globalAlpha = 0.85; c.fillStyle = wash(pick()); c.beginPath(); c.ellipse(W * (0.2 + r() * 0.6), Hh * (0.2 + r() * 0.6), W * (0.1 + r() * 0.22), Hh * (0.08 + r() * 0.2), r() * 3, 0, 7); c.fill(); }
          else if (kind === 2) { for (let i = 0; i < 3; i++) { c.globalAlpha = 0.9; c.fillStyle = wash(pick()); c.fillRect(W * (0.12 + r() * 0.35), Hh * (0.12 + i * 0.25), W * (0.3 + r() * 0.35), Hh * (0.16 + r() * 0.12)); } c.globalAlpha = 1; c.strokeStyle = "#2a2724"; c.lineWidth = 2 * u; c.beginPath(); c.arc(W * 0.6, Hh * 0.35, W * 0.17, 0, 7); c.stroke(); }
          else if (kind === 4) {   // a landscape: pale sky and ridge behind ridge, each nearer one darker, with haze lying in the valleys
            const sky = c.createLinearGradient(0, 0, 0, Hh); sky.addColorStop(0, "#dfe3e2"); sky.addColorStop(0.6, "#f1ebde"); c.fillStyle = sky; c.fillRect(0, 0, W, Hh);
            const base = cols.filter((h) => /^#[0-9a-f]{6}$/i.test(h)).concat("#3a4650").sort((a, b) => parseInt(b.slice(1, 3), 16) + parseInt(b.slice(3, 5), 16) - parseInt(a.slice(1, 3), 16) - parseInt(a.slice(3, 5), 16))[cols.length - 1];
            for (let i = 0; i < 6; i++) { const yy = Hh * (0.34 + i * 0.1), a = r() * 6, b = r() * 6, q = 0.03 + r() * 0.04, gr = c.createLinearGradient(0, yy - Hh * 0.08, 0, yy + Hh * 0.22); gr.addColorStop(0, base); gr.addColorStop(1, "#efe9dc");
              c.globalAlpha = 0.2 + i * 0.13; c.fillStyle = gr; c.beginPath(); c.moveTo(0, Hh); c.lineTo(0, yy); for (let x = 0; x <= W; x += 3) c.lineTo(x, yy + (Math.sin(a + (x / W) * (4 + i)) + 0.5 * Math.sin(b + (x / W) * (11 + i * 2))) * Hh * q); c.lineTo(W, Hh); c.fill(); }
          }
          else for (let i = 0; i < 60; i++) { c.globalAlpha = 0.16 + r() * 0.3; c.strokeStyle = pick(); c.lineWidth = (5 + r() * 26) * u; c.lineCap = "round"; const x = W * r(), yy = Hh * r(); c.beginPath(); c.moveTo(x, yy); c.quadraticCurveTo(x + (r() - 0.5) * W * 0.5, yy + (r() - 0.5) * Hh * 0.3, x + (r() - 0.5) * W * 0.8, yy + (r() - 0.4) * Hh * 0.5); c.stroke(); }
          // the drag of a brush or the tooth of the paper across everything printed
          for (let i = 0; i < 260; i++) { c.globalAlpha = 0.02 + r() * 0.025; c.strokeStyle = r() < 0.5 ? "#ffffff" : "#1c1a17"; c.lineWidth = (0.6 + r() * 1.6) * u; const x = W * r(), yy = Hh * r(), l = W * (0.05 + r() * 0.16), a = (r() - 0.5) * 0.5; c.beginPath(); c.moveTo(x, yy); c.lineTo(x + Math.cos(a) * l, yy + Math.sin(a) * l); c.stroke(); }
          c.globalAlpha = 1; c.restore();
          // the cut edge of the mount: a bright bevel, and the shadow it throws onto the print from above and the left
          const sh = c.createLinearGradient(0, mt, 0, mt + 7 * u); sh.addColorStop(0, "rgba(40,34,26,0.34)"); sh.addColorStop(1, "rgba(40,34,26,0)"); c.fillStyle = sh; c.fillRect(mt, mt, W - 2 * mt, 7 * u);
          const sl = c.createLinearGradient(mt, 0, mt + 5 * u, 0); sl.addColorStop(0, "rgba(40,34,26,0.24)"); sl.addColorStop(1, "rgba(40,34,26,0)"); c.fillStyle = sl; c.fillRect(mt, mt, 5 * u, Hh - 2 * mt);
          c.strokeStyle = "#fbf9f4"; c.lineWidth = 1.6 * u; c.strokeRect(mt - 0.8 * u, mt - 0.8 * u, W - 2 * mt + 1.6 * u, Hh - 2 * mt + 1.6 * u); c.strokeStyle = "rgba(60,52,42,0.28)"; c.lineWidth = 0.7 * u; c.strokeRect(mt - 1.8 * u, mt - 1.8 * u, W - 2 * mt + 3.6 * u, Hh - 2 * mt + 3.6 * u);
          const im = c.getImageData(0, 0, W, Hh), q = im.data; for (let i = 0; i < q.length; i += 4) { const e = 1 + (r() - 0.5) * 0.09; q[i] *= e; q[i + 1] *= e; q[i + 2] *= e; } c.putImageData(im, 0, 0);
        })));
        const fm = matte(o.frame || "#16120f", 0.45);
        RB(g, w, fr, 0.03, 0.004, fm, 0, y + h / 2 - fr, 0.015); RB(g, w, fr, 0.03, 0.004, fm, 0, y - h / 2, 0.015); RB(g, fr, h, 0.03, 0.004, fm, -w / 2 + fr / 2, y - h / 2, 0.015); RB(g, fr, h, 0.03, 0.004, fm, w / 2 - fr / 2, y - h / 2, 0.015);
        mesh(g, new THREE.PlaneGeometry(w - fr, h - fr), M("printm" + (o.seed || 0) + w + h, () => new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.55, clearcoat: 0.5, clearcoatRoughness: 0.06, envMapIntensity: 0.4 })), 0, y, 0.018); return false;
      },
      // heated rail with folded towels
      towels(g, o) {
        const br = metal(LK.tap, 0.15), w = 0.5; [-1, 1].forEach((k) => { RB(g, 0.025, 1.15, 0.025, 0.01, br, k * w / 2, 0.65, 0.05); [0.78, 1.64].forEach((y) => RB(g, 0.022, 0.022, 0.05, 0.004, br, k * w / 2, y, 0.025)); }); for (let i = 0; i < 6; i++) RB(g, w, 0.018, 0.018, 0.008, br, 0, 0.72 + i * 0.2, 0.05);
        SB(g, w - 0.08, 0.5, 0.05, 0.022, linen(o.color || "#f4f1ea"), 0, 1.12, 0.06, { crown: 0.006, crease: 0.004, seed: 4 }); SB(g, w - 0.16, 0.3, 0.045, 0.02, linen(o.accent || LK.accent || "#cbbfa8"), 0.02, 0.76, 0.065, { crown: 0.005, crease: 0.004, seed: 6 }); return false;
      },
      floorLamp(g) {
        const br = brassy(0.3);
        CY(g, 0.15, 0.16, 0.022, br, 0, 0, 0, 40); CY(g, 0.011, 0.011, 1.42, br, 0, 0.02, 0, 12); SP(g, 0.02, br, 0, 1.45, 0);
        shade(g, 0.19, 0.235, 0.3, 0, 1.38, 0);
      },
      table(g, o) {
        const w = o.w || 2.4, d = o.d || 1.0, wd = wood(midOak, 0.45);
        RB(g, w, 0.045, d, 0.012, wd, 0, 0.71, 0);
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => leg(g, a * (w / 2 - 0.12), b * (d / 2 - 0.12), 0.71, wd, 0.035, 0.025));
        const n = o.chairs != null ? o.chairs : Math.max(1, Math.floor(w / 0.7));
        for (let i = 0; i < n; i++) {
          const x = -w / 2 + ((i + 0.5) * w) / n;
          [-1, 1].forEach((sd) => { const c = new THREE.Group(); c.position.set(x, 0, sd * (d / 2 + 0.28)); c.rotation.y = sd > 0 ? Math.PI : 0; B.chair(c, o); g.add(c); });
        }
        if (o.pendants) hangLamps(g, o.pendants, (i) => [-w / 2 + ((i + 0.5) * w) / o.pendants, 0]);
        if (P.look && w > 1.2) { scan(g, "plant-small", 0, 0.755, 0, 0.7); [-1, 1].forEach((k) => CY(g, 0.028, 0.022, 0.012 + 0.05, brassy(0.25), k * 0.22, 0.755, 0, 20)); }
      },
      chair(g, o) {
        const hex = (o && o.chairColor) || "#d9cfbf", f = linen(hex), wd = wood(darkOak);
        // upholstered seat and a gently curved back at -z, so the chair faces +z like every other piece (rot 0 faces down the plan)
        SB(g, 0.47, 0.1, 0.47, 0.04, f, 0, 0.4, 0.01, { crown: 0.014, crease: 0.0015, seed: 3 }); mesh(g, piping(0.473, 0.473, 0.04, 0), f, 0, 0.475, 0.01);
        const key = "chairback"; if (!geoCache.has(key)) {
          const c = roundedBox(0.45, 0.56, 0.075, 0.034, 14).clone(), p = c.attributes.position;
          for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, p.getZ(i) * (1 + 0.25 * (1 - (x / 0.225) ** 2) * (1 - (y / 0.28) ** 2)) + x * x * 0.55 - Math.pow(Math.max(0, y / 0.28), 2) * 0.035); }
          smooth(c); geoCache.set(key, c);
        }
        const bk = mesh(g, geoCache.get(key), f, 0, 0.71, -0.215); bk.rotation.x = -0.1;
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => { const l = leg(g, a * 0.195, b * 0.195, 0.42, wd, 0.019, 0.012); if (b < 0) l.rotation.x = 0.07; });
      },
      roundTable(g, o) {
        const r = o.r || 0.5;
        CY(g, r, r, 0.03, stone(marble, 0.35), 0, 0.72, 0, 40); CY(g, 0.04, 0.04, 0.72, metal("#2f2f2d", 0.5), 0, 0, 0, 12); CY(g, 0.24, 0.26, 0.02, metal("#2f2f2d", 0.5));
        for (let i = 0; i < (o.chairs || 4); i++) {
          const a = (i / (o.chairs || 4)) * Math.PI * 2, c = new THREE.Group();
          c.position.set(Math.sin(a) * (r + 0.36), 0, Math.cos(a) * (r + 0.36)); c.rotation.y = a + Math.PI;
          B.chair(c, { chairColor: o.chairColor || "#59544c" }); g.add(c);
        }
      },
      bed(g, o) {
        const w = o.w || 1.8, l = o.l || 2.1, uph = velvet(o.color || "#b7aa94"), white = linen("#f6f4ef"), sheet = linen("#ffffff"), sd = Math.round(o.x || 0);
        SB(g, w + 0.02, 0.3, l, 0.035, uph, 0, 0.05, 0, { crown: 0.003, crease: 0.001, seed: sd });
        legs4(g, w, l, 0.05, wood(darkOak), 0.1);
        SB(g, w - 0.03, 0.26, l - 0.06, 0.07, sheet, 0, 0.35, 0.02, { crown: 0.006, crease: 0.001, seed: sd + 1 });
        // duvet over the lower three quarters, folded back at the top
        const dl = l * 0.7, dm = cloth("linen", "#fbfaf6", { side: THREE.DoubleSide });
        mesh(g, drape(w + 0.05, dl, 0.24, true, 0.05, sd), dm, 0, 0.625, l / 2 - dl / 2 - 0.02);
        SB(g, w + 0.05, 0.07, 0.34, 0.033, dm, 0, 0.632, l / 2 - dl - 0.0, { crown: 0.02, crease: 0.006, seed: sd + 4 });
        // upholstered headboard in upright panels
        const np = Math.max(3, Math.round(w / 0.42)), hw = w + 0.16;
        RB(g, hw, 1.2, 0.07, 0.03, uph, 0, 0.05, -l / 2 - 0.03);
        for (let i = 0; i < np; i++) SB(g, hw / np - 0.004, 0.78, 0.09, 0.034, uph, -hw / 2 + (hw * (i + 0.5)) / np, 0.5, -l / 2 + 0.02, { crown: 0.02, crease: 0.0012, seed: i, back: true });
        // two sleeping pillows a side, then scatter cushions
        [-1, 1].forEach((k) => {
          const a = SB(g, w / 2 - 0.1, 0.17, 0.46, 0.08, white, k * (w / 4), 0.6, -l / 2 + 0.33, { crown: 0.035, crease: 0.008, seed: sd + k + 2 }); a.rotation.x = -0.12;
          const b = SB(g, w / 2 - 0.12, 0.16, 0.45, 0.078, white, k * (w / 4), 0.72, -l / 2 + 0.27, { crown: 0.035, crease: 0.009, seed: sd + k + 6 }); b.rotation.x = 0.95;
        });
        [-0.34, 0, 0.34].forEach((x, i) => { const m = pillow(g, x, 0.665, -l / 2 + (i === 1 ? 0.64 : 0.55), i === 1 ? "#efeae1" : (o.accent || "#6b5038"), -0.5, i === 1 ? 0.36 : 0.44); if (i === 1) m.scale.x = 1.35; });
        // a throw across the foot
        mesh(g, drape(w + 0.13, 0.55, 0.3, false, 0.022, sd + 9), cloth("boucle", o.throw || "#cbbfa8", { side: THREE.DoubleSide }), 0, 0.7, l / 2 - 0.42);
      },
      nightstand(g, o) {
        const lac = gloss(o.color || "#15100d"), br = brassy(0.3);
        RB(g, 0.62, 0.5, 0.44, 0.01, lac, 0, 0.06, 0);
        legs4(g, 0.62, 0.44, 0.06, lac, 0.04);
        [0.2, 0.38].forEach((y) => RB(g, 0.32, 0.018, 0.02, 0.008, br, 0, 0.06 + y, 0.225));
        lampTable(g, 0, -0.04, 0.56);
      },
      bench(g, o) {
        const L = o.len || 1.5, cv = velvet(o.color || "#d8cdb9");
        SB(g, L, 0.13, 0.46, 0.045, cv, 0, 0.33, 0, { crown: 0.016, crease: 0.002, seed: 2 }); mesh(g, piping(L + 0.003, 0.463, 0.045, 0), cv, 0, 0.425, 0);
        [-1, 1].forEach((a) => [-1, 1].forEach((b) => { const l = leg(g, a * (L / 2 - 0.08), b * 0.16, 0.34, wood(darkOak), 0.02, 0.014); l.rotation.z = a * 0.1; }));
      },
      dresser(g, o) {
        const L = o.len || 1.4, wd = wood(darkOak, 0.4), br = brassy(0.3);
        RB(g, L, 0.78, 0.5, 0.01, wd, 0, 0.05, 0);
        legs4(g, L, 0.5, 0.05, wd, 0.05);
        [0.25, 0.5].forEach((y) => { RB(g, L - 0.04, 0.005, 0.01, 0.002, matte("#1a120c"), 0, 0.05 + y, 0.252); RB(g, 0.3, 0.018, 0.02, 0.008, br, 0, 0.05 + y + 0.12, 0.255); });
        if (o.dressed) { lampTable(g, -L / 2 + 0.24, 0, 0.83, LK.accent || "#5b4733"); pile(g, 3, L / 2 - 0.28, 0.83, 0.02, 4); scan(g, "vase-white", L / 2 - 0.62 > 0 ? L / 2 - 0.62 : 0.05, 0.83, -0.04, 0.62); }
      },
      wardrobe(g, o) {
        const L = o.len || 2, lac = lacquer("#ece6dc"), n = Math.round(L / 0.6);
        RB(g, L, 2.45, 0.62, 0.01, lac, 0, 0, 0);
        for (let i = 1; i < n; i++) RB(g, 0.005, 2.35, 0.01, 0.002, matte("#bdb4a6"), -L / 2 + (i * L) / n, 0.05, 0.312);
        for (let i = 0; i < n; i++) RB(g, 0.018, 0.5, 0.025, 0.008, brassy(0.3), -L / 2 + ((i + (i % 2 ? 0.1 : 0.9)) * L) / n, 0.95, 0.32);
      },
      bath(g, o) {
        const L = o.len || 1.7, W = o.w || 0.8, tr = travertine(), cer = ceramic(), wall = 0.07;
        [-1, 1].forEach((k) => { RB(g, L + 0.12, 0.52, 0.06, 0.004, tr, 0, 0, k * (W / 2 + 0.03)); RB(g, 0.06, 0.52, W + 0.12, 0.004, tr, k * (L / 2 + 0.03), 0, 0); RB(g, L + 0.12, 0.03, 0.075, 0.004, tr, 0, 0.5, k * (W / 2 + 0.024)); });
        RB(g, L, 0.06, wall, 0.03, cer, 0, 0.5, -W / 2 + wall / 2); RB(g, L, 0.06, wall, 0.03, cer, 0, 0.5, W / 2 - wall / 2);
        RB(g, wall, 0.06, W, 0.03, cer, -L / 2 + wall / 2, 0.5, 0); RB(g, wall, 0.06, W, 0.03, cer, L / 2 - wall / 2, 0.5, 0);
        // the tub itself: a smooth hollow with sloping ends
        { const nu = 40, nv = 14, pos = [], uv = [], idx = [], a0 = L / 2 - wall + 0.012, b0 = W / 2 - wall + 0.012;
          for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { const t = (i / nu) * Math.PI * 2, q = j / nv, sh = 1 - 0.32 * Math.pow(q, 1.6), c = Math.cos(t), s2 = Math.sin(t), e = 5 - 2 * q, k = Math.pow(Math.pow(Math.abs(c), e) + Math.pow(Math.abs(s2), e), -1 / e); const fl = Math.max(0, (q - 0.72) / 0.28); pos.push(c * k * a0 * (sh - 0.16 * q) * (1 - fl), 0.535 - 0.4 * Math.min(1, Math.pow(q / 0.72, 0.8)), s2 * k * b0 * sh * (1 - fl)); uv.push(i / nu, q); }
          for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const q = j * (nu + 1) + i; idx.push(q, q + 1, q + nu + 1, q + 1, q + nu + 2, q + nu + 1); }
          const tg = new THREE.BufferGeometry(); tg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); tg.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); tg.setIndex(idx); smooth(tg);
          mesh(g, tg, M("cer2", () => { const m = ceramic().clone(); m.side = THREE.DoubleSide; return m; }), 0, 0, 0); }
        const ch = metal(LK.tap, 0.12);
        CY(g, 0.02, 0.02, 0.18, ch, L / 2 - 0.25, 0.55, -W / 2 + 0.03, 12);
        const sp = CY(g, 0.016, 0.016, 0.16, ch, L / 2 - 0.25, 0.7, -W / 2 + 0.1, 12); sp.rotation.x = Math.PI / 2;
        RB(g, 0.32, 0.06, 0.2, 0.02, linen("#ffffff"), -L / 2 + 0.3, 0.56, -W / 2 + 0.16);
      },
      vanity(g, o) {
        const L = o.len || 1.6, D = o.d ? Math.max(0.32, o.d - 0.03) : 0.52, n = o.basins || 2, wd = wood(darkOak, 0.45), tr = travertine(), cer = ceramic();
        const bw = Math.min(0.44, L - 0.06), bd = Math.min(0.32, D - 0.14), back = -D / 2 + 0.06;
        RB(g, L, 0.45, D - 0.04, 0.01, wd, 0, 0.35, 0);
        RB(g, L + 0.04, 0.1, D, 0.01, tr, 0, 0.8, 0);
        for (let i = 0; i < n; i++) {
          const x = -L / 2 + ((i + 0.5) * L) / n;
          RB(g, bw, 0.012, bd, 0.03, cer, x, 0.9, 0.02);
          RB(g, Math.max(0.24, bw - 0.08), 0.01, Math.max(0.14, bd - 0.08), 0.02, matte("#d9d6cf", 0.4), x, 0.902, 0.02);
          const ch = metal(LK.tap, 0.12);
          CY(g, 0.016, 0.016, 0.2, ch, x, 0.9, back, 12);
          const sp = CY(g, 0.012, 0.012, Math.min(0.13, D * 0.26), ch, x, 1.08, back + 0.04, 12); sp.rotation.x = Math.PI / 2;
        }
        if (o.mirror !== false) {
          RB(g, L - 0.12, 0.8, 0.12, 0.01, wd, 0, 1.15, back);
          RB(g, L - 0.22, 0.72, 0.01, 0.002, mirror(), 0, 1.19, back + 0.063);
          [-1, 1].forEach((sd) => { RB(g, 0.035, 0.72, 0.02, 0.01, glow("#fff6e4", "#ffe6bd", 2.2), sd * (L / 2 - 0.09), 1.19, back + 0.07); lamp(g, sd * (L / 2 - 0.09), 1.55, back + 0.12, 0.55, { reach: 3.5 }); });
        }
      },
      // a walk-in shower: low white tray, a clear glass screen along its open side, a ceiling-height riser and head
      shower(g, o) {
        const W = o.w || 0.9, D = o.d || 0.9, cer = ceramic(), chrome = metal(LK.tap, 0.12);
        RB(g, W, 0.06, D, 0.02, cer, 0, 0, 0);
        const glass = M("sglass", () => new THREE.MeshPhysicalMaterial({ color: lin("#dfeaee"), roughness: 0.05, transparent: true, opacity: 0.22, depthWrite: false, envMapIntensity: 1 }));
        RB(g, W * 0.75, 1.95, 0.012, 0.004, glass, -W * 0.125, 0.06, D / 2 - 0.02);
        RB(g, 0.02, 1.95, 0.02, 0.005, chrome, W / 2 * 0.5 + 0.01, 0.06, D / 2 - 0.02);
        RB(g, 0.025, 1.5, 0.025, 0.01, chrome, 0, 0.7, -D / 2 + 0.05);
        CY(g, 0.11, 0.11, 0.012, chrome, 0, 2.15, -D / 2 + 0.2, 24);
        RB(g, 0.02, 0.02, 0.18, 0.005, chrome, 0, 2.16, -D / 2 + 0.1);
        CY(g, 0.035, 0.035, 0.004, metal("#111", 0.6), 0, 0.062, 0, 16);   // drain
        return false;   // you can walk into a shower
      },
      wc(g, o) {
        // a short-projection one (o.d) has a shallower bowl on a slim panel, its cistern in the wall
        const cer = ceramic(), D = o.d || 0.72, panel = D < 0.72 ? 0.08 : 0.18, face = -D / 2 + panel, bowl = D - panel + 0.01;
        RB(g, 0.38, 0.32, bowl, 0.12, cer, 0, 0.3, face - 0.045 + bowl / 2);
        RB(g, 0.36, 0.035, bowl - 0.09, 0.1, cer, 0, 0.62, face - 0.025 + bowl / 2);
        RB(g, 0.6, 1.0, panel, 0.01, travertine(), 0, 0, face - panel / 2);
        RB(g, 0.2, 0.1, 0.02, 0.01, metal(LK.tap, 0.15), 0, 0.92, face + 0.01);
      },
      tv(g, o) {
        const wd = wood(darkOak, 0.45);
        RB(g, 2.1, 1.3, 0.08, 0.01, wd, 0, 0.72, 0);
        RB(g, 1.62, 0.92, 0.035, 0.008, gloss("#07080a"), 0, 0.92, 0.055);
        RB(g, 1.3, 0.07, 0.07, 0.02, matte("#1b1b1b", 0.6), 0, 0.8, 0.07);
        if (o.unit) { const L = o.len || 2.1; RB(g, L, 0.34, 0.4, 0.008, wd, 0, 0.16, 0.16); RB(g, L - 0.2, 0.16, 0.3, 0.005, matte("#1a1613", 0.8), 0, 0, 0.14); const n = Math.max(2, Math.round(L / 0.7)); for (let i = 1; i < n; i++) RB(g, 0.004, 0.3, 0.006, 0.001, matte("#15100d"), -L / 2 + (i * L) / n, 0.18, 0.362); pile(g, 3, -L / 2 + 0.3, 0.5, 0.2, 7); scan(g, "vase-brass", L / 2 - 0.25, 0.5, 0.2, 0.5); return true; }
        return false;
      },
      shelving(g, o) {
        const L = o.len || 2.6, Hh = o.h || 2.45, Dd = o.depth || 0.42, wd = wood(darkOak, 0.45), wb = wood(midOak, 0.5);
        RB(g, L, Hh, 0.03, 0.005, wd, 0, 0, -Dd / 2 + 0.015);
        [-1, 1].forEach((sd) => RB(g, 0.045, Hh, Dd, 0.005, wd, sd * (L / 2 - 0.022), 0, 0));
        RB(g, L, 0.82, Dd, 0.005, wd, 0, 0, 0);
        for (let i = 1; i < 3; i++) RB(g, 0.005, 0.76, 0.01, 0.002, matte("#1a120c"), -L / 2 + (i * L) / 3, 0.03, Dd / 2 + 0.002);
        const k = 4;
        for (let i = 1; i <= k; i++) RB(g, L - 0.09, 0.035, Dd - 0.03, 0.004, wd, 0, 0.82 + (i * (Hh - 0.85)) / (k + 0.4), 0.01);
        RB(g, L - 0.09, Hh - 0.86, 0.01, 0.002, wb, 0, 0.84, -Dd / 2 + 0.035);
        for (let i = 0; i < k; i++) for (let j = 0; j < 3; j++) {
          const x = -L / 2 + ((j + 0.5) * L) / 3, y = 0.82 + (i * (Hh - 0.85)) / (k + 0.4) + 0.035, q = (i * 3 + j * 2) % 7;
          if (q === 0 || q === 3) books(g, 7 + (i % 3), x - 0.06, y, 0.02, i * 3 + j);
          else if (q === 1) { books(g, 5, x - 0.18, y, 0.02, i + j * 5); if (!scan(g, "vase-white", x + 0.12, y, 0.02, 0.62)) SP(g, 0.08, ceramic(), x + 0.12, y + 0.11, 0, 1, 1.4, 1); }
          else if (q === 2 || q === 6) { const top = pile(g, 3, x - 0.04, y, 0.02, i + j); CY(g, 0.05, 0.035, 0.05, brassy(0.3), x - 0.04, top, 0.02, 28); }
          else if (q === 4) { if (!scan(g, "plant-small", x, y, 0.02, 0.85)) CY(g, 0.12, 0.06, 0.06, matte("#3b2f27", 0.5), x, y, 0); }
          else { scan(g, "vase-brass", x, y, 0.02, 0.42) || CY(g, 0.12, 0.06, 0.06, matte("#3b2f27", 0.5), x, y, 0); }
        }
        // strips under the shelves, as fitted joinery usually has
        const strip = M("strip", () => new THREE.MeshStandardMaterial({ color: lin("#fff2dc"), emissive: lin("#ffd9a0"), emissiveIntensity: 1.6 }));
        if (Hh > 2.3) for (let i = 1; i <= k; i++) RB(g, L - 0.14, 0.006, 0.012, 0.002, strip, 0, 0.82 + (i * (Hh - 0.85)) / (k + 0.4) - 0.007, -Dd / 2 + 0.06);
      },
      bookcase(g, o) { B.shelving(g, { len: o.len || 2.2, h: 2.2, depth: 0.35 }); },
      desk(g, o) {
        const w = o.w || 1.6, wd = wood(darkOak, 0.4);
        RB(g, w, 0.04, 0.75, 0.01, wd, 0, 0.72, 0);
        [-1, 1].forEach((sd) => RB(g, 0.05, 0.72, 0.7, 0.01, wd, sd * (w / 2 - 0.03), 0, 0));
        RB(g, 0.45, 0.012, 0.3, 0.005, matte("#2a2a2a", 0.5), -0.2, 0.76, -0.05);
        lampTable(g, w / 2 - 0.25, -0.22, 0.76);
        const c = new THREE.Group(); c.position.set(0, 0, 0.6); c.rotation.y = Math.PI; B.chair(c, { chairColor: "#5a4a3c" }); g.add(c);
      },
      island(g, o) {
        const w = o.w || 1.3, d = o.d || 2.4;
        RB(g, w - 0.08, 0.86, d - 0.08, 0.01, lacquer(o.color || "#3c3a37"), 0, 0, 0);
        RB(g, w, 0.04, d, 0.008, LK.worktop && LK.worktop !== "marble" ? gloss(LK.worktop) : stone(marble, 0.2), 0, 0.86, 0);
        for (let i = 0; i < 3; i++) { const st = new THREE.Group(); st.position.set(w / 2 + 0.32, 0, -d / 3 + (i * d) / 3); st.rotation.y = -Math.PI / 2;
          if (o.color) SB(st, 0.38, 0.2, 0.05, 0.02, fabric(o.seat || "#cfc4b2", 0.8), 0, 0.78, -0.17, { crown: 0.008, crease: 0.001, seed: i });
          RB(st, 0.4, 0.06, 0.4, 0.03, fabric(o.seat || "#cfc4b2", 0.8), 0, 0.68, 0); CY(st, 0.02, 0.02, 0.68, brassy(0.3), 0, 0, 0, 10); CY(st, 0.18, 0.2, 0.015, brassy(0.3)); g.add(st); }
        if (o.pendants) { hangLamps(g, o.pendants, (i) => [0, -d / 2 + ((i + 0.5) * d) / o.pendants]); scan(g, "vase-white", 0, 0.9, -d * 0.3, 0.8); CY(g, 0.17, 0.09, 0.07, ceramic(), -0.05, 0.9, d * 0.28, 32); [[0, 0], [0.07, 0.04], [-0.06, 0.05], [0.01, -0.07]].forEach(([x, z], i) => SP(g, 0.038, matte(["#7d9a45", "#d8b24a", "#8fa850", "#d9a93c"][i], 0.5), x - 0.05, 0.97, d * 0.28 + z)); }
      },
      counter(g, o) {
        const D = o.depth || 0.65, lac = lacquer(o.color || "#efebe5"), line = matte(o.color ? T.Look.mix(o.color, "#000000", 0.35) : "#cfc8bd"), full = o.len || 3;
        // a tall unit at one end for the fridge and an oven at eye height, on a long enough run
        const tw = o.tall && full > 2.9 ? 1.2 : 0, L = full - tw;
        if (tw) {
          const top = Math.min(2.25, (opts.H || 2.7) - 0.25), t = new THREE.Group(); t.position.x = (o.tallAt || 1) * (full / 2 - tw / 2); g.add(t); RB(t, tw, top, D, 0.006, lac, 0, 0, 0);
          RB(t, 0.005, top - 0.08, 0.006, 0.001, line, 0, 0.05, D / 2 + 0.001); RB(t, 0.56, 0.46, 0.012, 0.006, gloss("#0b0b0c"), 0.3, 1.02, D / 2 + 0.002); RB(t, 0.46, 0.016, 0.03, 0.006, brassy(0.3), 0.3, 1.43, D / 2 + 0.022); RB(t, 0.018, 0.6, 0.028, 0.007, brassy(0.3), -0.06, 0.95, D / 2 + 0.018);
        }
        g = (() => { const q = new THREE.Group(); q.position.x = (-tw / 2) * (o.tallAt || 1); g.add(q); return q; })();
        RB(g, L, 0.82, D, 0.006, lac, 0, 0.06, 0);
        RB(g, L, 0.06, D - 0.06, 0.005, matte("#2a2724", 0.6), 0, 0, -0.03);
        const top = LK.worktop && LK.worktop !== "marble" ? gloss(LK.worktop) : stone(marble, 0.2);
        RB(g, L + 0.02, 0.035, D + 0.02, 0.006, top, 0, 0.88, 0);
        const upper = o.upper !== false;   // false under a window: no splashback or wall cupboards over the glass
        if (upper) { RB(g, L, 0.62, 0.01, 0.002, stone(marble, 0.25), 0, 0.915, -D / 2 + 0.005); RB(g, L, 0.72, 0.36, 0.006, lac, 0, 1.55, -D / 2 + 0.18); }
        const n = Math.round(L / 0.6);
        for (let i = 1; i < n; i++) { RB(g, 0.004, 0.78, 0.005, 0.001, line, -L / 2 + (i * L) / n, 0.08, D / 2 + 0.002); if (upper) RB(g, 0.004, 0.7, 0.005, 0.001, line, -L / 2 + (i * L) / n, 1.56, -D / 2 + 0.362); }
        if (P.look) {   // handles, a strip of light under the wall units, and a few things left out on the worktop
          for (let i = 0; i < n; i++) RB(g, 0.16, 0.012, 0.022, 0.005, brassy(0.3), -L / 2 + ((i + 0.5) * L) / n, 0.8, D / 2 + 0.012);
          if (upper) { RB(g, L - 0.1, 0.008, 0.02, 0.002, glow("#fff2dc", "#ffd9a0", 1.8), 0, 1.54, -D / 2 + 0.3); const q = Math.max(1, Math.round(L / 1.1)); for (let i = 0; i < q; i++) lamp(g, -L / 2 + ((i + 0.5) * L) / q, 1.48, -D / 2 + 0.28, 0.16, { reach: 1.6 }); }
          if (L > 1.6) { RB(g, 0.3, 0.42, 0.022, 0.008, wood(midOak, 0.5), -L / 2 + 0.36, 0.915, -D / 2 + 0.06).rotation.x = -0.12; CY(g, 0.055, 0.05, 0.16, ceramic(), -L / 2 + 0.62, 0.915, -D / 2 + 0.14, 24); scan(g, "plant-small", L / 2 - 0.22, 0.915, -D / 2 + 0.17, 0.62); }
        }
        if (o.hob) RB(g, 0.62, 0.006, 0.5, 0.01, gloss("#090909"), 0, 0.915, 0.02);
        if (o.sink !== false) { RB(g, 0.55, 0.004, 0.4, 0.02, metal("#bdbdbd", 0.25), o.hob ? L / 3 : 0, 0.917, 0.04); CY(g, 0.015, 0.015, 0.3, metal(LK.tap, 0.15), o.hob ? L / 3 : 0, 0.915, -0.22, 10); }
      },
      hottub(g, o) {
        const w = o.w || 2.2;
        RB(g, w, 0.9, w, 0.14, M("acr", () => new THREE.MeshPhysicalMaterial({ color: lin("#d9dad8"), roughness: 0.2, clearcoat: 1 })), 0, 0, 0);
        RB(g, w - 0.3, 0.02, w - 0.3, 0.08, water(), 0, 0.885, 0);
        RB(g, w + 0.04, 0.12, w + 0.04, 0.03, matte("#6c6c6a", 0.6), 0, 0, 0);
        return true;
      },
      planter(g, o) {
        const L = o.len || 3, W = o.w || 0.5;
        RB(g, L, 0.55, W, 0.01, metal("#5a4636", 0.6), 0, 0, 0);
        // clipped box hedge with lavender showing through: a dark core under a skin of small leaf sprays
        RB(g, L - 0.12, 0.3, W - 0.12, 0.08, matte("#26331c", 1), 0, 0.5, 0);
        const n = Math.round(L * 95), key = `hedge${L.toFixed(2)},${W.toFixed(2)}`;
        if (!geoCache.has(key)) {
          const make = (count, size, fy) => { const pos = [], nor = [], uv = [], idx = []; const e = new THREE.Euler(), q = new THREE.Quaternion(), v = new THREE.Vector3();
            for (let i = 0; i < count; i++) { const side = rnd(), x = (rnd() - 0.5) * (L - 0.06), top = side < 0.5, z = top ? (rnd() - 0.5) * (W - 0.06) : (side < 0.75 ? 1 : -1) * (W / 2 - 0.05), y = top ? fy + rnd() * 0.05 : 0.52 + rnd() * (fy - 0.52), s2 = size * (0.7 + rnd() * 0.6), o = pos.length / 3;
              e.set(rnd() * 6.3, rnd() * 6.3, rnd() * 6.3); q.setFromEuler(e); const nm = new THREE.Vector3(0, top ? 1 : 0.5, top ? z * 2 : Math.sign(z)).normalize();
              [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, c]) => { v.set(a * s2, c * s2, 0).applyQuaternion(q); pos.push(x + v.x, y + v.y, z + v.z); nor.push(nm.x, nm.y, nm.z); uv.push(a * 0.5 + 0.5, c * 0.5 + 0.5); }); idx.push(o, o + 1, o + 2, o, o + 2, o + 3); }
            const ge = new THREE.BufferGeometry(); ge.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); ge.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); ge.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); ge.setIndex(idx); return ge; };
          geoCache.set(key, [make(n * 4, 0.05, 0.82), make(Math.round(n * 0.5), 0.045, 0.94)]);
        }
        const [leaves, flowers] = geoCache.get(key);
        mesh(g, leaves, spray("#5d7a3c"), 0, 0, 0); mesh(g, flowers, spray("#7d72a8"), 0, 0, 0);
      },
      lounger(g) {
        const wd = wood(midOak, 0.6);
        RB(g, 0.7, 0.06, 1.95, 0.01, wd, 0, 0.28, 0); legs4(g, 0.7, 1.9, 0.28, wd, 0.06);
        RB(g, 0.66, 0.08, 1.3, 0.04, fabric("#ecebe6", 0.9), 0, 0.34, 0.3);
        const bk = RB(g, 0.66, 0.08, 0.7, 0.04, fabric("#ecebe6", 0.9), 0, 0.5, -0.62); bk.rotation.x = 0.7;
      },
      plant(g) {
        const big = rnd() > 0.5;   // scanned plant in a plain glazed pot
        if (scan(g, big ? "plant-broad" : "plant-tall", 0, 0, 0, big ? 1.25 : 1.05, rnd() * 6, (q) => (/pot$/.test(q.name) ? ceramic() : null))) return;
        CY(g, 0.2, 0.16, 0.42, ceramic());
        for (let k = 0; k < 9; k++) SP(g, 0.13 + rnd() * 0.08, leaf(["#4f7a3c", "#3f6431", "#6a9450"][k % 3]), (rnd() - 0.5) * 0.35, 0.65 + rnd() * 0.55, (rnd() - 0.5) * 0.35, 1, 1.2, 1);
      },
      console(g, o) {
        const L = o.len || 1.6, wd = wood(darkOak, 0.4);
        RB(g, L, 0.05, 0.38, 0.01, wd, 0, 0.78, 0);
        [-1, 1].forEach((sd) => RB(g, 0.05, 0.78, 0.34, 0.01, wd, sd * (L / 2 - 0.04), 0, 0));
        RB(g, L - 0.1, 0.03, 0.32, 0.008, wd, 0, 0.15, 0);
        if (o.mirror !== false) { const mw = Math.min(0.95, L - 0.15); RB(g, mw, 1.0, 0.03, 0.01, brassy(0.3), 0, 1.15, -0.17); RB(g, mw - 0.08, 0.92, 0.01, 0.003, mirror(), 0, 1.19, -0.152); }
        if (o.lamp) lampTable(g, -L / 2 + 0.2, 0, 0.83, LK.accent || "#5b4733"); pile(g, 3, 0, 0.18, 0, 6);
        SP(g, 0.1, ceramic(), L / 3, 0.97, 0, 1, 1.5, 1);
        return true;
      },
      photoObject(g, o) {
        return T.photoPiece(THREE, g, o, aniso);
      },
      art(g, o) {
        const w = o.w || 0.6, h = o.h || 0.75, y = o.elev || 1.5;
        RB(g, w + 0.06, h + 0.06, 0.035, 0.004, matte(o.frame || "#16120f", 0.5), 0, y - h / 2 - 0.03, 0.0175);
        const tex = new THREE.Texture(); tex.encoding = THREE.sRGBEncoding;
        const pic = mesh(g, new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, envMapIntensity: 0.3 }), 0, y, 0.036);
        T.loadImage(o.src).then((img) => { tex.image = img; tex.needsUpdate = true; }).catch(() => (pic.material.color = lin("#d8d2c6")));
        return false;
      },
    };

    // soft contact shadow under each solid piece
    const blob = canvasTex(128, 128, (g2, w, h) => {
      const grd = g2.createRadialGradient(64, 64, 8, 64, 64, 64);
      grd.addColorStop(0, "rgba(0,0,0,0.55)"); grd.addColorStop(0.6, "rgba(0,0,0,0.22)"); grd.addColorStop(1, "rgba(0,0,0,0)");
      g2.fillStyle = grd; g2.fillRect(0, 0, w, h);
    });
    const blobMat = new THREE.MeshBasicMaterial({ map: blob, transparent: true, depthWrite: false, opacity: opts.baked ? 0.2 : 0.55, toneMapped: false });

    // one node per item: node sits at the item's spot, its first child is the rotated piece, then its contact shadow
    function makeNode(it) {
      const make = B[it.type];
      if (!make) return null;
      const node = new THREE.Group(), g = new THREE.Group();
      const solid = make(g, it) !== false;
      const elev = it.elev && !["art", "print", "mirror"].includes(it.type) ? it.elev : 0;   // pictures place themselves up the wall
      g.rotation.y = ((it.rot || 0) * Math.PI) / 180;
      g.traverse((m) => {
        if (!m.isMesh) return;
        const em = m.material && m.material.emissive && m.material.emissiveIntensity > 0.5;
        m.castShadow = !em; m.receiveShadow = true;
      });
      node.add(g);
      node.userData = { item: it, solid };
      if (it.type === "photoObject" && g.children.length && (opts.live || solid)) {
        const sh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), blobMat);
        sh.rotation.order = "YXZ"; sh.rotation.x = -Math.PI / 2; sh.position.y = 0.004; sh.renderOrder = 1;
        node.add(sh);
        T.sizePhoto(g, it);
      } else if (solid) {
        node.updateMatrixWorld(true);
        const bb = new THREE.Box3().setFromObject(g);
        const sz = bb.getSize(new THREE.Vector3()), ctr = bb.getCenter(new THREE.Vector3());
        const sh = new THREE.Mesh(new THREE.PlaneGeometry(sz.x + 0.35, sz.z + 0.35), blobMat);
        sh.rotation.x = -Math.PI / 2; sh.position.set(ctr.x, 0.004 - elev, ctr.z); sh.renderOrder = 1;
        node.add(sh);
      }
      node.position.set(it.x * s, elev, it.y * s);
      return node;
    }
    // plan cells covered by solid pieces: 1 for something you see over, 2 for something tall like a wardrobe
    function blockedFrom(nodes) {
      const b = new Uint8Array(GW * GH), bb = new THREE.Box3();
      for (const node of nodes) {
        if (!node.userData.solid) continue;
        node.updateMatrixWorld(true);
        if (node.userData.item.type === "photoObject") {
          const item = node.userData.item, angle = ((item.rot || 0) * Math.PI) / 180;
          const c = Math.cos(angle), sn = Math.sin(angle), halfW = T.photoWidth(item) / 2, halfD = item.depth / 2;
          const extentX = halfW * Math.abs(c) + halfD * Math.abs(sn), extentZ = halfW * Math.abs(sn) + halfD * Math.abs(c);
          const x0 = Math.max(0, Math.floor((node.position.x - extentX) / cs));
          const x1 = Math.min(GW - 1, Math.floor((node.position.x + extentX) / cs));
          const z0 = Math.max(0, Math.floor((node.position.z - extentZ) / cs));
          const z1 = Math.min(GH - 1, Math.floor((node.position.z + extentZ) / cs));
          const blocked = item.h + (item.elev || 0) > 1 ? 2 : 1;
          for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
            const dx = (x + 0.5) * cs - node.position.x, dz = (z + 0.5) * cs - node.position.z;
            const overlaps =
              Math.abs(dx) <= halfW * Math.abs(c) + halfD * Math.abs(sn) + cs / 2 &&
              Math.abs(dz) <= halfW * Math.abs(sn) + halfD * Math.abs(c) + cs / 2 &&
              Math.abs(dx * c - dz * sn) <= halfW + cs / 2 * (Math.abs(c) + Math.abs(sn)) &&
              Math.abs(dx * sn + dz * c) <= halfD + cs / 2 * (Math.abs(c) + Math.abs(sn));
            if (overlaps) b[z * GW + x] = Math.max(b[z * GW + x], blocked);
          }
          continue;
        }
        bb.setFromObject(node.children[0]);
        const x0 = Math.floor(bb.min.x / cs), x1 = Math.floor(bb.max.x / cs), z0 = Math.floor(bb.min.z / cs), z1 = Math.floor(bb.max.z / cs);
        for (let z = Math.max(0, z0); z <= Math.min(GH - 1, z1); z++)
          for (let x = Math.max(0, x0); x <= Math.min(GW - 1, x1); x++) b[z * GW + x] = Math.max(b[z * GW + x], bb.max.y > 1.5 ? 2 : 1);
      }
      return b;
    }
    const nodes = [], lamps = [];
    const lampsOf = (node) => { node.updateMatrixWorld(true); node.traverse((n) => (n.userData.lamps || []).forEach((l) => { const v = new THREE.Vector3(l.x, l.y, l.z).applyMatrix4(n.matrixWorld); lamps.push(Object.assign({}, l, { x: v.x, y: v.y, z: v.z })); })); };
    for (const it of P.furnishing || []) {
      const node = makeNode(it);
      if (node) lampsOf(node);
      if (node) { group.add(node); nodes.push(node); }
    }
    blocked.set(blockedFrom(nodes));
    // live: keep every piece separate so it can be picked and moved (more draw calls, used while arranging)
    if (opts.live) return { group, blocked, lamps, nodes, makeNode, blockedFrom };
    // merge every part that shares a material into one mesh: same look, far fewer draw calls
    group.updateMatrixWorld(true);
    const noBatch = (m) => {
      for (let n = m; n && n !== group; n = n.parent) if (n.userData.noBatch) return true;
      return false;
    };
    const topLevel = (m) => {
      while (m.parent && m.parent !== group) m = m.parent;
      return m;
    };
    const passthrough = new Set();
    group.children.forEach((node) => node.traverse((m) => { if (m.isMesh && noBatch(m)) passthrough.add(node); }));
    const byMat = new Map();
    group.traverse((m) => {
      if (!m.isMesh || passthrough.has(topLevel(m))) return;
      const key = m.material.uuid + (m.castShadow ? "c" : "n");
      if (!byMat.has(key)) byMat.set(key, { mat: m.material, cast: m.castShadow, parts: [] });
      byMat.get(key).parts.push(m);
    });
    const merged = new THREE.Group();
    byMat.forEach(({ mat, cast, parts }) => {
      let nv = 0, ni = 0;
      const geos = parts.map((m) => {
        let g = m.geometry;
        if (!g.index) g = g.clone(), g.setIndex([...Array(g.attributes.position.count).keys()]);
        nv += g.attributes.position.count; ni += g.index.count;
        return { g, mw: m.matrixWorld };
      });
      const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
      const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
      const v = new THREE.Vector3(), nm = new THREE.Matrix3();
      let vo = 0, io = 0;
      for (const { g, mw } of geos) {
        nm.getNormalMatrix(mw);
        const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, I = g.index;
        for (let i = 0; i < P.count; i++) {
          const o3 = (vo + i) * 3;
          v.fromBufferAttribute(P, i).applyMatrix4(mw); pos[o3] = v.x; pos[o3 + 1] = v.y; pos[o3 + 2] = v.z;
          if (N) { v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nor[o3] = v.x; nor[o3 + 1] = v.y; nor[o3 + 2] = v.z; }
          if (U) { const o2 = (vo + i) * 2; uv[o2] = U.getX(i); uv[o2 + 1] = U.getY(i); }
        }
        for (let k = 0; k < I.count; k++) idx[io + k] = I.getX(k) + vo;
        vo += P.count; io += I.count;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      g.computeBoundingSphere();
      const mm = new THREE.Mesh(g, mat);
      mm.castShadow = cast; mm.receiveShadow = !mat.transparent;
      if (mat === blobMat) mm.renderOrder = 1;
      if (mat.alphaTest > 0 && mat.map) mm.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: mat.map, alphaTest: mat.alphaTest });
      merged.add(mm);
    });
    passthrough.forEach((node) => merged.add(node));
    return { group: merged, blocked, lamps };
  };
})();
