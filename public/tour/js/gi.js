/* Real light for the 3D walk. Turns the flat into voxels, has gi-worker.js work out how daylight, the sun's bounce,
   downlights, coves and lamps spread through the rooms, and lets every material read the result. It replaces the
   constant ambient light: rooms are bright by the windows and fall away from them, floors warm the walls beside
   them, and there is shade under tables and behind sofas.

   Needs WebGL 2 and workers; without them (or with ?gi=0) the walk keeps its simple ambient light. */
(function () {
  const T = window.Tour;
  const here = (document.currentScript && document.currentScript.src) || "";

  const PARS = `
    precision highp sampler3D;
    uniform sampler3D giTex; uniform vec3 giOrg; uniform vec3 giStep; uniform vec3 giDim; uniform vec3 giMax; uniform float giOn;
    uniform vec3 giProbe; uniform vec3 giBoxLo; uniform vec3 giBoxHi; uniform float giRef;
    varying vec3 vGiW;
    vec3 giFace(vec3 c, float f) { return texture(giTex, vec3((c.x + 0.5) / giDim.x, (c.z + 0.5) / giDim.z, (c.y + 0.5 + f * giDim.y) / (giDim.y * 6.0))).rgb; }
    vec3 giCoord(vec3 p) { return clamp((p - giOrg) / giStep, vec3(0.0), giDim - 1.0); }
    // light arriving at a surface facing n; ng is the flat geometry's normal, used to step off the surface
    vec3 giLight(vec3 p, vec3 n, vec3 ng) {
      vec3 c = giCoord(p + ng * giStep.x * 0.55), k = n * n;
      return k.x * giFace(c, n.x > 0.0 ? 0.0 : 1.0) + k.y * giFace(c, n.y > 0.0 ? 2.0 : 3.0) + k.z * giFace(c, n.z > 0.0 ? 4.0 : 5.0);
    }
    float giInside(vec3 p) { return giOn * step(-0.4, min(p.x, p.z)) * step(p.x, giMax.x + 0.4) * step(p.z, giMax.z + 0.4) * step(-0.6, p.y) * step(p.y, giMax.y + 0.4); }`;

  // reflections: the room's own cube map, corrected for where you stand in the room, dimmed where the light is dim
  const SPEC = `
    vec3 giReflect(vec3 p, vec3 r) {
      vec3 a = (giBoxHi - p) / r, b = (giBoxLo - p) / r, m = max(a, b);
      float t = min(min(m.x, m.y), m.z);
      bool inside = all(greaterThan(p, giBoxLo - 0.05)) && all(lessThan(p, giBoxHi + 0.05));
      return inside ? normalize(p + r * t - giProbe) : r;
    }
    vec3 giRadiance(vec3 viewDir, vec3 normal, float rough, float dim) {
      vec3 r = reflect(-viewDir, normal);
      r = normalize(mix(r, normal, rough * rough));
      r = giReflect(vGiW, inverseTransformDirection(r, viewMatrix));
      return textureCubeUV(envMap, r, rough).rgb * envMapIntensity * dim;
    }`;

  const MAPS = `#include <lights_fragment_maps>
    #if defined( RE_IndirectDiffuse )
    {
      float giK = giInside(vGiW);
      if (giK > 0.0) {
        vec3 giNg = normalize(cross(dFdx(vGiW), dFdy(vGiW)));
        vec3 giN = inverseTransformDirection(geometry.normal, viewMatrix);
        if (dot(giNg, giN) < 0.0) giNg = -giNg;
        vec3 giE = giLight(vGiW, giN, giNg);
        irradiance = vec3(0.0); iblIrradiance = giE;
        #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV ) && defined( RE_IndirectSpecular )
          vec3 giR = inverseTransformDirection(reflect(-geometry.viewDir, geometry.normal), viewMatrix);
          float giL = dot(giLight(vGiW, giR, giNg) + giE, vec3(0.1063, 0.3576, 0.0361));
          float giDimR = clamp(giL / max(giRef, 1e-3), 0.05, 1.5);
          radiance = giRadiance(geometry.viewDir, geometry.normal, material.specularRoughness, giDimR);
          #ifdef CLEARCOAT
            clearcoatRadiance = giRadiance(geometry.viewDir, geometry.clearcoatNormal, material.clearcoatRoughness, giDimR);
          #endif
        #endif
      }
    }
    #endif`;

  const half2 = (h) => { const e = (h >> 10) & 31, m = h & 1023; return e ? Math.pow(2, e - 15) * (1 + m / 1024) : m / 16777216; };

  // Finished light is kept on this device (the last few flats), so coming back to one is instant
  const store = () => new Promise((ok, no) => { const r = indexedDB.open("tour-light", 1); r.onupgradeneeded = () => r.result.createObjectStore("v"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const VERSION = 5;
  function keyOf(o) {
    let a = 2166136261, b = 5381;
    const eat = (v) => { a = Math.imul(a ^ v, 16777619); b = (Math.imul(b, 33) + v) | 0; };
    for (const m of [o.mat, o.floorMat, o.ceil, o.glass, o.valid]) for (let i = 0; i < m.length; i++) eat(m[i]);
    const text = JSON.stringify([VERSION, o.nx, o.ny, o.nz, +o.h.toFixed(5), o.step, o.levels, Array.from(o.pal, (v) => +v.toFixed(3)), o.portals, o.lights, o.sun.map((v) => +v.toFixed(3)), o.sunCol, o.sky]);
    for (let i = 0; i < text.length; i++) eat(text.charCodeAt(i));
    return (a >>> 0).toString(36) + (b >>> 0).toString(36);
  }
  async function recall(key) {
    try { const d = await store(); return await new Promise((ok) => { const r = d.transaction("v").objectStore("v").get(key); r.onsuccess = () => { d.close(); ok(r.result ? r.result.volume : null); }; r.onerror = () => ok(null); }); } catch (e) { return null; }
  }
  async function remember(key, volume) {
    try {
      const d = await store(), s = d.transaction("v", "readwrite").objectStore("v");
      s.put({ at: Date.now(), volume }, key);
      const r = s.getAllKeys(); r.onsuccess = () => { if (r.result.length < 5) return; const old = []; s.openCursor().onsuccess = (e) => { const c = e.target.result; if (c) { old.push([c.value.at, c.key]); c.continue(); } else old.sort((x, y) => x[0] - y[0]).slice(0, old.length - 4).forEach(([, k]) => s.delete(k)); }; };
      s.transaction.oncomplete = () => d.close();
    } catch (e) { /* private window or full: it is worked out again next time */ }
  }

  T.GI = {
    supported: (renderer) => renderer.capabilities.isWebGL2 && typeof Worker !== "undefined" && location.protocol !== "file:" && new URLSearchParams(location.search).get("gi") !== "0",

    create(o) {
      const { THREE, G, GW, GH, cs, H, M, P, s, sunDir, sunCol, sky, coarse, punched, SILL, HEAD, alive } = o;
      const uni = {
        giTex: { value: null }, giOrg: { value: new THREE.Vector3() }, giStep: { value: new THREE.Vector3(1, 1, 1) }, giDim: { value: new THREE.Vector3(1, 1, 1) },
        giMax: { value: new THREE.Vector3(GW * cs, H, GH * cs) }, giOn: { value: 0 }, giProbe: { value: new THREE.Vector3() },
        giBoxLo: { value: new THREE.Vector3(-1e3, -1e3, -1e3) }, giBoxHi: { value: new THREE.Vector3(1e3, 1e3, 1e3) }, giRef: { value: 1 },
      };
      const empty = new THREE.DataTexture3D(new Uint16Array(4), 1, 1, 1);
      empty.format = THREE.RGBAFormat; empty.type = THREE.HalfFloatType; empty.needsUpdate = true;
      uni.giTex.value = empty;

      // ---- materials ----
      function patch(m) {
        if (!m || !m.isMeshStandardMaterial || m.userData.gi !== undefined) return;
        m.userData.gi = true;
        const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey ? m.customProgramCacheKey() : "";
        m.onBeforeCompile = (sh, r) => {
          if (prev) prev.call(m, sh, r);
          Object.assign(sh.uniforms, uni);
          sh.vertexShader = "varying vec3 vGiW;\n" + sh.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
            { vec4 giP = vec4(transformed, 1.0);
              #ifdef USE_INSTANCING
                giP = instanceMatrix * giP;
              #endif
              vGiW = (modelMatrix * giP).xyz; }`);
          sh.fragmentShader = sh.fragmentShader
            .replace("#include <common>", "#include <common>\n" + PARS)
            .replace("#include <envmap_physical_pars_fragment>", `#include <envmap_physical_pars_fragment>
              #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
              ${SPEC}
              #endif`)
            .replace("#include <lights_fragment_maps>", MAPS);
        };
        // programs are shared by this key: two materials whose hooks differ must never share one
        m.customProgramCacheKey = () => "gi|" + prevKey;
        m.needsUpdate = true;
      }

      // ---- the flat as voxels ----
      // voxels are the plan's own cells (or a few of them), so walls fall exactly on them
      const k = Math.max(1, Math.round(0.075 / cs)), h = cs * k;
      let x0 = GW, x1 = 0, z0 = GH, z1 = 0;
      for (let z = 0; z < GH; z++) for (let x = 0; x < GW; x++) if (G[z * GW + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
      x0 = Math.max(0, x0 - k); z0 = Math.max(0, z0 - k); x1 = Math.min(GW - 1, x1 + k); z1 = Math.min(GH - 1, z1 + k);
      const nx = Math.max(1, Math.ceil((x1 - x0 + 1) / k)), nz = Math.max(1, Math.ceil((z1 - z0 + 1) / k)), ny = Math.max(8, Math.round(H / 0.08)), hy = H / ny;
      const ox = x0 * cs, oz = z0 * cs;
      const INDOOR = (v) => v === 2 || v === 3 || v === 4 || v === 6 || v === 7;
      const pal = new Float32Array(256 * 3); let nPal = 1;
      const palKey = new Map();
      const colour = (r, g, b) => {
        const q = (v) => Math.max(0, Math.min(15, Math.round(Math.sqrt(Math.max(0, v)) * 15))), key = (q(r) << 8) | (q(g) << 4) | q(b);
        if (palKey.has(key)) return palKey.get(key);
        if (nPal >= 254) return 1;
        const i = nPal++; pal[i * 3] = Math.min(0.88, r); pal[i * 3 + 1] = Math.min(0.88, g); pal[i * 3 + 2] = Math.min(0.88, b); palKey.set(key, i); return i;
      };
      const lin = (hex) => new THREE.Color(hex).convertSRGBToLinear();
      const wallHex = lin(o.wallColour || "#ece7de"), WALL = colour(wallHex.r, wallHex.g, wallHex.b);
      pal[255 * 3] = 0.82; pal[255 * 3 + 1] = 0.81; pal[255 * 3 + 2] = 0.79;   // ceilings
      const floorOf = { 2: "#bf9c74", 3: "#d2cabd", 4: "#e6dac5", 5: "#929290", 6: "#d4d0c8", 7: "#60463a" };
      const floorPal = {}; Object.keys(floorOf).forEach((c) => { const v = lin((o.floorColours && o.floorColours[c]) || floorOf[c]); floorPal[c] = colour(v.r, v.g, v.b); });
      const base = new Uint8Array(nx * ny * nz), floorMat = new Uint8Array(nx * nz), ceil = new Uint8Array(nx * nz), glass = new Uint8Array(nx * nz), valid = new Uint8Array(nx * nz);
      const glassCells = new Uint8Array(GW * GH), sillAt = new Float32Array(GW * GH), headAt = new Float32Array(GW * GH);   // each window has its own sill and head
      M.glass.forEach(([x, y, w, d, sill = punched ? SILL : 0, head = punched ? HEAD : H]) => { for (let b = y; b < y + d; b++) for (let a = x; a < x + w; a++) if (a >= 0 && b >= 0 && a < GW && b < GH && G[b * GW + a] !== 1) { const q = b * GW + a; glassCells[q] = 1; sillAt[q] = sill; headAt[q] = head; } });
      const roomWall = new Map();   // a wall throws back the colour its room is painted
      const wallAt = (gx, gz) => {
        for (const [dx, dz] of [[-k, 0], [k, 0], [0, -k], [0, k]]) {
          const a = gx + dx, b = gz + dz; if (a < 0 || b < 0 || a >= GW || b >= GH || !INDOOR(G[b * GW + a])) continue;
          const r = T.roomAtPoint(P, (a + 0.5) * M.cell, (b + 0.5) * M.cell), hex = r && r.wallColor; if (!hex) return WALL;
          if (!roomWall.has(hex)) { const v = lin(hex); roomWall.set(hex, colour(v.r, v.g, v.b)); }
          return roomWall.get(hex);
        }
        return WALL;
      };
      for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
        let wall = 0, gl = 0, cls = 0, cnt = 0, lo = 0, hi = H;
        for (let b = 0; b < k; b++) for (let a = 0; a < k; a++) {
          const gx = x0 + x * k + a, gz = z0 + z * k + b; if (gx >= GW || gz >= GH) continue;
          const v = G[gz * GW + gx]; cnt++;
          if (v === 1) wall++; else if (glassCells[gz * GW + gx]) { gl++; lo = sillAt[gz * GW + gx]; hi = headAt[gz * GW + gx]; } else if (v > 1) cls = v;
        }
        const c = z * nx + x;
        if (wall * 2 >= cnt) { const wc = wallAt(x0 + x * k, z0 + z * k); for (let y = 0; y < ny; y++) base[(y * nz + z) * nx + x] = wc; ceil[c] = 1; continue; }
        if (gl) { glass[c] = 1; floorMat[c] = WALL; ceil[c] = 1; if (punched) { const wc = wallAt(x0 + x * k, z0 + z * k); for (let y = 0; y < ny; y++) { const yy = (y + 0.5) * hy; if (yy < lo || yy > hi) base[(y * nz + z) * nx + x] = wc; } } continue; }
        if (cls) { valid[c] = 1; floorMat[c] = floorPal[cls]; ceil[c] = INDOOR(cls) ? 1 : 0; }
      }
      (o.lintels || []).forEach((l) => {   // wall over doorways
        for (let z = Math.floor((l.z0 - oz) / h); z <= Math.floor((l.z1 - oz - 1e-3) / h); z++) for (let x = Math.floor((l.x0 - ox) / h); x <= Math.floor((l.x1 - ox - 1e-3) / h); x++)
          if (x >= 0 && z >= 0 && x < nx && z < nz) for (let y = Math.round(l.y / hy); y < ny; y++) base[(y * nz + z) * nx + x] = WALL;
      });

      // windows as sources of daylight: glass with indoors on one side and outdoors (or a terrace) on the other
      const portals = [];
      M.glass.forEach(([x, y, w, d, sill, head]) => {
        const horiz = w >= d, len = (horiz ? w : d) * cs;
        if (len < 0.15) return;
        const at = (a, b) => (a < 0 || b < 0 || a >= GW || b >= GH ? 0 : G[b * GW + a]);
        const side = (sd) => { let i = 0, out = 0; const n = 5; for (let q = 0; q < n; q++) { const f = (q + 0.5) / n; let v = 0; for (let e = 1; e <= 4 && !v; e++) v = horiz ? at(x + Math.floor(w * f), sd < 0 ? y - e : y + d - 1 + e) : at(sd < 0 ? x - e : x + w - 1 + e, y + Math.floor(d * f)); if (INDOOR(v)) i++; else if (v !== 1) out++; } return { i, out }; };
        const a = side(-1), b = side(1), sd = a.i > b.i && b.out ? -1 : b.i > a.i && a.out ? 1 : 0;
        if (!sd) return;
        const y0 = sill != null ? sill + 0.05 : punched ? SILL + 0.05 : 0.05, y1 = head != null ? head - 0.05 : punched ? HEAD - 0.05 : H - 0.1;
        const pl = horiz ? { x: x * cs, z: (sd < 0 ? y : y + d) * cs, ux: 1, uz: 0, nx: 0, nz: sd } : { x: (sd < 0 ? x : x + w) * cs, z: y * cs, ux: 0, uz: 1, nx: sd, nz: 0 };
        portals.push(Object.assign(pl, { x: pl.x - ox, z: pl.z - oz, y: y0, ht: y1 - y0, len }));
      });

      const meanCache = new Map();
      const meanOf = (m) => {   // a material's average colour, for the light it throws back
        if (m.userData.albedo) return m.userData.albedo;
        if (meanCache.has(m)) return meanCache.get(m);
        let k3 = [1, 1, 1];
        const im = m.map && m.map.image;
        if (im && im.width) try {
          const c = document.createElement("canvas"); c.width = c.height = 1; const g = c.getContext("2d"); g.drawImage(im, 0, 0, 1, 1);
          const d = g.getImageData(0, 0, 1, 1).data; k3 = [0, 1, 2].map((i) => Math.pow(d[i] / 255, m.map.encoding === THREE.sRGBEncoding ? 2.2 : 1));
        } catch (e) { /* another site's picture */ }
        const c = m.color || { r: 0.5, g: 0.5, b: 0.5 }, dark = m.metalness > 0.5 ? 0.6 : 1;
        const v = [c.r * k3[0] * dark, c.g * k3[1] * dark, c.b * k3[2] * dark]; meanCache.set(m, v); return v;
      };
      // furniture, soffits and curtains: a voxel counts as solid once enough surface passes through it
      function solids(groups) {
        const area = new Float32Array(nx * ny * nz), who = new Uint8Array(nx * ny * nz), need = 0.45 * h * h;
        const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), im = new THREE.Matrix4(), mw = new THREE.Matrix4();
        const put = (x, y, z, a, p) => { const i = Math.floor((x - ox) / h), j = Math.floor(y / hy), l = Math.floor((z - oz) / h); if (i < 0 || j < 0 || l < 0 || i >= nx || j >= ny || l >= nz) return; const q = (j * nz + l) * nx + i; area[q] += a; who[q] = p; };
        groups.forEach((g) => g && g.visible && (g.updateMatrixWorld(true), g.traverse((m) => {
          const mat = m.material;
          if (!m.isMesh || !m.visible || !mat || Array.isArray(mat) || mat.transparent || mat.isMeshBasicMaterial || mat.isShaderMaterial || (mat.emissiveIntensity > 0.5 && mat.emissive && mat.emissive.getHex()) || m.userData.noGI) return;
          const [r, gg, b] = meanOf(mat), p = colour(r, gg, b), pos = m.geometry.attributes.position, idx = m.geometry.index, n = idx ? idx.count : pos.count;
          const copies = m.isInstancedMesh ? m.count : 1;
          for (let c = 0; c < copies; c++) {
            mw.copy(m.matrixWorld); if (m.isInstancedMesh) { m.getMatrixAt(c, im); mw.multiply(im); }
            for (let t = 0; t + 2 < n; t += 3) {
              A.fromBufferAttribute(pos, idx ? idx.getX(t) : t).applyMatrix4(mw); B.fromBufferAttribute(pos, idx ? idx.getX(t + 1) : t + 1).applyMatrix4(mw); C.fromBufferAttribute(pos, idx ? idx.getX(t + 2) : t + 2).applyMatrix4(mw);
              B.sub(A); C.sub(A);
              const cr = Math.hypot(B.y * C.z - B.z * C.y, B.z * C.x - B.x * C.z, B.x * C.y - B.y * C.x) / 2;
              if (!(cr > 1e-9)) continue;
              const e = Math.max(B.length(), C.length()), u = Math.min(60, Math.max(1, Math.ceil(e / (h * 0.5)))), a = cr / (u * u);
              for (let i = 0; i < u; i++) for (let j = 0; j < u - i; j++) {
                const f = (i + 1 / 3) / u, q = (j + 1 / 3) / u; put(A.x + B.x * f + C.x * q, A.y + B.y * f + C.y * q, A.z + B.z * f + C.z * q, a, p);
                if (j < u - i - 1) { const f2 = (i + 2 / 3) / u, q2 = (j + 2 / 3) / u; put(A.x + B.x * f2 + C.x * q2, A.y + B.y * f2 + C.y * q2, A.z + B.z * f2 + C.z * q2, a, p); }
              }
            }
          }
        })));
        const vox = base.slice();
        for (let q = 0; q < vox.length; q++) if (!vox[q] && area[q] > need) vox[q] = who[q];
        return vox;
      }

      let tex = null, cpu = null, waiting = null, crew = [], turn = 0;
      const show = (m, pass, done, ms) => {
        const [px, py, pz] = m.dims;
        if (!tex || tex.image.width !== px || tex.image.height !== pz || tex.image.depth !== py * 6) {
          if (tex) tex.dispose();
          tex = new THREE.DataTexture3D(m.data, px, pz, py * 6);
          tex.format = THREE.RGBAFormat; tex.type = THREE.HalfFloatType; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.unpackAlignment = 8;
        } else tex.image.data = m.data;
        tex.needsUpdate = true; cpu = m;
        uni.giTex.value = tex; uni.giDim.value.set(px, py, pz); uni.giStep.value.fromArray(m.step); uni.giOrg.value.set(m.org[0] + ox, m.org[1], m.org[2] + oz); uni.giOn.value = 1;
        api.ready = true; api.stats = { points: m.points, ms, pass, done, dims: m.dims };
        if (api.onUpdate) api.onUpdate({ pass, done });
      };
      const url = () => new URL("gi-worker.js" + (here.includes("?") ? "?" + here.split("?")[1] : ""), here || location.href);
      const stop = () => { crew.forEach((c) => c.w.terminate()); crew = []; };
      // one bake: the points are shared between a few workers, and after each step everyone gets everyone's results
      async function run(input) {
        const mine = ++turn, t0 = performance.now(), check = () => { if (mine !== turn || !alive()) { if (mine === turn) stop(); throw new Error("stopped"); } };
        stop();
        const key = keyOf(input), saved = await recall(key); check();
        if (saved) { show(saved, PLAN.length, true, performance.now() - t0); return; }
        const n = Math.max(1, Math.min(coarse ? 2 : 4, (navigator.hardwareConcurrency || 2) - 1));
        crew = Array.from({ length: n }, () => {
          const w = new Worker(url()), c = { w, ask: (m, move) => new Promise((ok, no) => { w.onmessage = ({ data }) => ok(data); w.onerror = (e) => no(new Error(e.message || "worker error")); w.postMessage(m, move || []); }) };
          return c;
        });
        const [first] = await Promise.all(crew.map((c) => c.ask(Object.assign({ type: "start" }, input)))); check();
        const N = first.points, ranges = crew.map((_, i) => [Math.floor((N * i) / n), Math.floor((N * (i + 1)) / n)]);
        const step = async (m, kind) => {
          const parts = await Promise.all(crew.map((c, i) => c.ask(Object.assign({ from: ranges[i][0], to: ranges[i][1] }, m)))); check();
          await Promise.all(crew.map((c) => c.ask({ type: "merge", kind, parts: parts.map(({ from, part }) => ({ from, part })) }))); check();
        };
        await step({ type: "direct" }, "direct");
        show(await crew[0].ask({ type: "volume" }), 0, false, performance.now() - t0);
        for (let p = 1; p <= PLAN.length; p++) {
          const [rays, weight] = PLAN[p - 1];
          await step({ type: "bounce", seed: p, rays, weight }, "bounce");
          const done = p === PLAN.length;
          if (p === 1 || p === 3 || done) { const v = await crew[0].ask({ type: "volume" }); check(); show(v, p, done, performance.now() - t0); if (done) remember(key, v); }
        }
        stop();
      }
      // [rays per point, weight against the passes before]: three quick passes each add a bounce, then finer ones are averaged
      const PLAN = coarse ? [[32, 1], [32, 1], [48, 1], [64, 0.6]] : [[48, 1], [48, 1], [64, 1], [96, 0.6], [128, 0.45]];
      const api = {
        uniforms: uni, patch, ready: false, onUpdate: null,
        portals: portals.length,
        // groups: what blocks light; lights: [{x, y, z, r, g, b (candela-like), reach, pow, ax, ay, az}] in the walk's metres
        bake(groups, lights) {
          clearTimeout(waiting);
          waiting = setTimeout(() => {
            if (!alive()) return;
            const cap = coarse ? 45000 : 140000;
            let cells = 0; for (let c = 0; c < valid.length; c++) cells += valid[c];
            const levels = Math.max(6, Math.round(H / (coarse ? 0.3 : 0.2)));
            let step = Math.max(1, Math.round(0.15 / h)); while ((cells / (step * step)) * levels > cap) step++;
            const input = {
              nx, ny, nz, h, hy, mat: solids(groups), pal: pal.slice(), floorMat, ceil, glass, valid, portals, step, levels,
              sun: [sunDir.x, sunDir.y, sunDir.z], sunCol, sky,
              lights: lights.map((l) => Object.assign({ pow: 0, ax: 0, ay: -1, az: 0, reach: 4 }, l, { x: l.x - ox, z: l.z - oz, max: Math.max(l.r, l.g, l.b) })),
            };
            if (window.__giDebug) window.__giInput = Object.assign({ ox, oz }, input);
            run(input).catch((e) => e.message !== "stopped" && console.info("3D walk: light baking stopped (" + e.message + ")"));
          }, 60);
        },
        // average light at a point (for reflections taken there)
        at(p) {
          if (!cpu) return 1;
          const [px, py, pz] = cpu.dims, i = Math.max(0, Math.min(px - 1, Math.round((p.x - uni.giOrg.value.x) / cpu.step[0]))), j = Math.max(0, Math.min(py - 1, Math.round((p.y - uni.giOrg.value.y) / cpu.step[1]))), l = Math.max(0, Math.min(pz - 1, Math.round((p.z - uni.giOrg.value.z) / cpu.step[2])));
          let sum = 0; for (let f = 0; f < 6; f++) { const d = (f * px * py * pz + (j * pz + l) * px + i) * 4; sum += 0.2126 * half2(cpu.data[d]) + 0.7152 * half2(cpu.data[d + 1]) + 0.0722 * half2(cpu.data[d + 2]); }
          return sum / 6;
        },
        // where the reflection cube was taken, and the room around it
        setProbe(pos, lo, hi) { uni.giProbe.value.copy(pos); uni.giBoxLo.value.copy(lo); uni.giBoxHi.value.copy(hi); uni.giRef.value = Math.max(0.02, api.at(pos)); },
        dispose() { clearTimeout(waiting); turn++; stop(); if (tex) tex.dispose(); empty.dispose(); },
      };
      return api;
    },
  };
})();
