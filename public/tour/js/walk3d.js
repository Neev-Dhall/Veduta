/* 3D walk-through built from the floor plan model (walls, floor types, glass) in property.model.
   Emits tour:room {roomId, source:"walk"} as you walk between rooms and tour:position for the plan marker.
   Listens for tour:room from elsewhere (plan clicks, buttons) and moves you there. */
(function () {
  const T = window.Tour;
  const INDOOR = new Set([2, 3, 4, 6, 7]);

  function decode(grid) {
    const out = new Uint8Array(grid.w * grid.h);
    let i = 0;
    for (const tok of grid.rle.split(".")) {
      const n = tok.length > 1 ? parseInt(tok.slice(1), 10) : 1;
      out.fill(+tok[0], i, i + n);
      i += n;
    }
    return out;
  }
  function hash(a, b) {
    let h = (a * 374761393 + b * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }
  function inPoly(x, y, pts) {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }

  T.Walk3D = {
    mount(root, P) {
      root.classList.add("w3");
      const gen = T.gen, alive = () => T.alive(gen);
      const M = P.model;
      if (!M || !window.THREE) {
        root.innerHTML = `<div class="w3-missing"><h2>The 3D view couldn’t start</h2>
          <p>${!M ? "This property has no 3D model yet." : "The 3D library didn’t load. Check your internet connection and reload."} The photo tour still works: choose Photos above.</p></div>`;
        return;
      }
      const THREE = window.THREE;
      const s = M.metresPerPx, cs = M.cell * s, H = M.wallHeight;
      const GW = M.grid.w, GH = M.grid.h, G = decode(M.grid);
      const coarse = window.matchMedia("(pointer: coarse)").matches;
      const cellAt = (x, z) => {
        const cx = Math.floor(x / cs), cz = Math.floor(z / cs);
        return cx < 0 || cz < 0 || cx >= GW || cz >= GH ? 0 : G[cz * GW + cx];
      };

      root.innerHTML = `
        <canvas class="w3-canvas" tabindex="0" aria-label="3D model of the flat. Drag to look around, use W A S D or the arrow keys to move."></canvas>

        <div class="w3-help">
          <p>${coarse ? "Drag to look around. Use the circle to walk, or double-tap the floor to go there." : "Click and drag to look around. Walk with W A S D or the arrow keys, or double-click the floor to go there."}</p>
          <button type="button">Got it</button>
        </div>
        <div class="w3-joy" aria-hidden="true"><span class="w3-knob"></span></div>
        <div class="w3-style">
          <button type="button" class="w3-furn" aria-pressed="true">Furniture on</button>
          <p>Furniture and finishes are an impression based on the listing photos.</p>
        </div>
        <div class="w3-dock">
          <p class="w3-room" aria-live="polite"></p>
          <div class="w3-views" aria-label="Viewpoints in this room"></div>
          <div class="w3-photos"><p class="w3-photos-title"></p><div class="w3-thumbs"></div></div>
        </div>
        <div class="w3-light" hidden role="dialog" aria-label="Room photo">
          <img alt="">
          <button type="button" class="w3-light-prev" aria-label="Previous photo">‹</button>
          <button type="button" class="w3-light-next" aria-label="Next photo">›</button>
          <button type="button" class="w3-light-close">Back to 3D</button>
        </div>`;
      const canvas = root.querySelector(".w3-canvas");
      const roomLabel = root.querySelector(".w3-room");
      const viewsEl = root.querySelector(".w3-views");
      const help = root.querySelector(".w3-help");
      const joy = root.querySelector(".w3-joy"), knob = root.querySelector(".w3-knob");
      const photosTitle = root.querySelector(".w3-photos-title"), thumbs = root.querySelector(".w3-thumbs");
      const light = root.querySelector(".w3-light"), lightImg = light.querySelector("img");
      help.querySelector("button").addEventListener("click", () => help.classList.add("is-gone"));

      // ---- Scene ----
      const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
      renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.shadowMap.autoUpdate = false;   // nothing moves, so shadows are drawn once
      renderer.shadowMap.needsUpdate = true;
      const lin = (hex) => new THREE.Color(hex).convertSRGBToLinear();
      const scene = new THREE.Scene();
      scene.background = lin("#cddbe4");
      const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 3000);
      camera.rotation.order = "YXZ";
      const FX = T.Realism ? T.Realism.create({ THREE, renderer, scene, camera }) : null;
      const still = FX ? FX.reduceMotion : window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const baked = !!(FX && FX.hdr && T.GI && T.GI.supported(renderer));   // light worked out for this flat (gi.js), not a constant ambient
      const settle = () => { if (FX && FX.reset) FX.reset(); };              // the picture has changed: start averaging afresh
      const surfaces = T.Surfaces.create({ THREE, renderer, onLoad: () => { settle(); if (FX && FX.hdr) probeDue = performance.now() + 50; } });
      T.surf = surfaces;
      const fxTime = { value: 0 };   // seconds, for everything that moves (clouds, curtains, dust)

      const W = GW * cs, D = GH * cs;
      // soft studio-style reflections for glossy surfaces (lacquer, brass, glass, marble)
      (function environment() {
        const env = new THREE.Scene();
        const shell = new THREE.Mesh(new THREE.BoxGeometry(20, 8, 20), new THREE.MeshBasicMaterial({ color: lin("#9a958e"), side: THREE.BackSide }));
        env.add(shell);
        const panel = (w, h, x, y, z, ry, k) => {
          const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k * 0.95) }));
          m.position.set(x, y, z); m.rotation.y = ry; env.add(m);
        };
        panel(14, 4, 0, 1, -9.9, 0, 5); panel(14, 4, -9.9, 1, 0, Math.PI / 2, 3);
        const top = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.1, 1.9) }));
        top.rotation.x = Math.PI / 2; top.position.y = 3.9; env.add(top);
        const pm = new THREE.PMREMGenerator(renderer);
        scene.environment = pm.fromScene(env, 0.04).texture;
        pm.dispose();
      })();
      // (with baked light only the surroundings outside use this: open shade under a bright sky)
      scene.add(baked ? new THREE.HemisphereLight(lin("#e3ebf4"), lin("#b9b0a2"), 1.25) : new THREE.HemisphereLight(lin("#f6f1ea"), lin("#b3a797"), 0.42));
      // late-afternoon sun, low enough to come in through the windows: from the south-west (north-west south of
      // the equator), turned to match the plan using property.north (the compass bearing of "up" on the plan)
      const sun = new THREE.DirectionalLight(lin("#ffe6c4"), 3.3);
      const sunBearing = (P.location && P.location.lat < 0 ? 298.4 : 241.6) - (Number.isFinite(P.north) ? P.north : 0);
      const sunA = (sunBearing * Math.PI) / 180;
      sun.position.set(W / 2 + Math.sin(sunA) * 27.3, 15, D / 2 - Math.cos(sunA) * 27.3);
      sun.target.position.set(W / 2, 0, D / 2);
      sun.castShadow = true;
      sun.shadow.mapSize.set(4096, 4096);
      const sc = sun.shadow.camera, ext = Math.hypot(W, D) * 0.56; sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.near = Math.max(1, 30 - ext); sc.far = 36 + ext;
      sun.shadow.bias = -0.00012; sun.shadow.normalBias = 0.012; sun.shadow.radius = 4;
      scene.add(sun, sun.target, new THREE.AmbientLight(lin("#ffffff"), 0.08));
      const anis = renderer.capabilities.getMaxAnisotropy();

      // Walls, floors, skirting and doorways (shell3d.js). The flat plane underneath is only for picking a spot to walk to.
      const punched = M.windows === "punched", SILL = 0.9, HEAD = Math.min(2.1, H - 0.3);
      const built = T.buildFurniture && P.furnishing ? T.buildFurniture(THREE, P, { s, cs, GW, GH, H, aniso: anis, baked }) : null;
      const shell = T.Shell3D.build({ THREE, G, GW, GH, cs, H, M, P, s, surfaces, hdr: !!(FX && FX.hdr), punched, taken: built && built.blocked });
      scene.add(shell.group);
      const wallMesh = shell.wallMesh;
      const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshBasicMaterial({ visible: false }));
      floorMesh.rotation.x = -Math.PI / 2; floorMesh.position.set(W / 2, 0, D / 2); floorMesh.name = "floor";
      scene.add(floorMesh);

      // Ceiling over indoor areas only (terraces stay open to the sky)
      (function ceiling() {
        const K = 2, cw = GW * K, ch = GH * K;
        const c = document.createElement("canvas");
        c.width = cw; c.height = ch;
        const ctx = c.getContext("2d");
        const img = ctx.createImageData(cw, ch);
        for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
          const i = ((y / K) | 0) * GW + ((x / K) | 0), o = (y * cw + x) * 4;
          const v = INDOOR.has(G[i]) || G[i] === 1 ? 255 : 0;
          const a = 1;
          img.data[o] = 246 * a; img.data[o + 1] = 243 * a; img.data[o + 2] = 236 * a; img.data[o + 3] = v;
        }
        ctx.putImageData(img, 0, 0);
        const tex = new THREE.CanvasTexture(c);
        tex.flipY = false; tex.encoding = THREE.sRGBEncoding;
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(W, D), FX && FX.hdr
          ? new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.5, roughness: 0.96, envMapIntensity: baked ? 0.3 : 1.4 })   // lit by the room's bounce light
          : new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5 }));
        mesh.rotation.x = Math.PI / 2;
        mesh.position.set(W / 2, H, D / 2);
        mesh.castShadow = true; mesh.receiveShadow = true;
        mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: tex, alphaTest: 0.5 });
        scene.add(mesh);
        // the slab above it: unseen, but it keeps the sun from creeping in along the tops of the walls
        const slab = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }));
        slab.rotation.copy(mesh.rotation); slab.position.set(W / 2, H + 0.14, D / 2); slab.castShadow = true; slab.customDepthMaterial = mesh.customDepthMaterial; slab.raycast = () => {};
        scene.add(slab);
      })();

      // Walls, skirting, glass, railings as instanced boxes
      const box = new THREE.BoxGeometry(1, 1, 1);
      const cylGeoSmall = new THREE.CylinderGeometry(0.038, 0.038, 0.008, 24);
      const m4 = new THREE.Matrix4();
      function instanced(rects, material, height, y0, grow) {
        const mesh = new THREE.InstancedMesh(box, material, rects.length);
        rects.forEach(([x, y, w, h], i) => {
          m4.makeScale(w * cs + grow, height, h * cs + grow);
          m4.setPosition((x + w / 2) * cs, y0 + height / 2, (y + h / 2) * cs);
          mesh.setMatrixAt(i, m4);
        });
        scene.add(mesh);
        return mesh;
      }
      const glassMat = new THREE.MeshPhysicalMaterial({ color: lin("#dfeaec"), roughness: 0.02, metalness: 0, transparent: true, opacity: 0.075, depthWrite: false, envMapIntensity: 1.4 });
      // model.windows "punched": ordinary windows with wall below the sill and above the head (uploaded flats);
      // otherwise floor-to-ceiling glazing with a transom bar, as in the sample flat
      const openings = punched ? T.Openings.build({ THREE, scene, P, M, G, GW, GH, cs, H, s, surfaces, shell, glassMat, lin, still }) : null;
      if (!punched) {
        instanced(M.glass, glassMat, H, 0, 0);
        instanced(M.glass, new THREE.MeshStandardMaterial({ color: lin("#4b3a2c"), metalness: 0.7, roughness: 0.4 }), 0.05, 1.05, 0.01);
      }
      instanced(M.railing, glassMat, 1.1, 0, 0);
      instanced(M.railing, new THREE.MeshStandardMaterial({ color: lin("#5f5d58"), metalness: 0.8, roughness: 0.35 }), 0.05, 1.1, 0.02);

      // ---- Finishes, styled after the listing photos ----
      const finishes = new THREE.Group();
      scene.add(finishes);
      const bronze = new THREE.MeshStandardMaterial({ color: lin("#4a3a2c"), metalness: 0.75, roughness: 0.38, envMapIntensity: 0.9 });
      const curtainMat = surfaces.apply(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, envMapIntensity: 0.3 }), "linen", { color: "#cdbfa9" });
      // a slow draught: the hem moves more than the top
      if (!still) curtainMat.onBeforeCompile = (sh) => {
        sh.uniforms.uTime = fxTime;
        sh.vertexShader = "uniform float uTime;\n" + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
          float hem = 1.0 - clamp(position.y / ${H.toFixed(2)}, 0.0, 1.0);
          float ph = modelMatrix[3].x * 1.7 + modelMatrix[3].z * 2.3;
          transformed.z += hem * hem * (sin(uTime * 0.8 + ph + position.x * 9.0) * 0.022 + sin(uTime * 1.9 + ph * 2.0) * 0.008);`);
      };
      // pleated curtain panel: a plane folded into soft waves
      // hung cloth: pinched into even pleats at the top, opening into deeper, less regular folds towards the floor
      const CW = 0.5, pleats = [0, 1, 2].map((v) => {
        const nu = coarse ? 56 : 84, nv = coarse ? 6 : 10, L = H - 0.1, g = new THREE.PlaneGeometry(CW, L, nu, nv), p = g.attributes.position, uv = g.attributes.uv;
        for (let i = 0; i < p.count; i++) {
          const x = p.getX(i), y = p.getY(i) + L / 2, q = 1 - y / L, a = (x / CW) * Math.PI * 2;
          const deep = 0.026 + 0.03 * Math.pow(Math.max(0, q), 0.6), wander = Math.sin(a * 1.3 + v * 2.1 + q * 1.4) * 0.5 * q;
          const z = Math.sin(a * 6 + wander * 2.2) * deep + Math.sin(a * 2.4 + v * 1.7) * 0.014 * q + Math.sin(a * 12 + v) * 0.004;
          p.setXYZ(i, x + Math.cos(a * 6 + wander * 2.2) * 0.012 * q, y + 0.015, z);
          uv.setXY(i, x * 2.1 + v, y);   // the cloth is about twice as wide as it hangs
        }
        g.computeVertexNormals(); return g;
      });
      const addBox = (parent, material, w, h, d, x, y, z) => {
        const m = new THREE.Mesh(box, material); m.scale.set(w, h, d); m.position.set(x, y + h / 2, z); parent.add(m); return m;
      };
      const isIndoor = (cx, cz) => cx >= 0 && cz >= 0 && cx < GW && cz < GH && INDOOR.has(G[cz * GW + cx]);
      if (openings) openings.dress({ finishes, pleats, curtainMat, coarse, isIndoor, fxTime });
      // window frames, mullions and curtains along each glazed opening
      if (!punched) M.glass.forEach(([x, y, w, h]) => {
        const horiz = w >= h, len = (horiz ? w : h) * cs;
        if (len < 0.35) return;
        const cx = (x + w / 2) * cs, cz = (y + h / 2) * cs;
        const along = (t) => (horiz ? [x * cs + t, cz] : [cx, y * cs + t]);
        let side = 0;
        if (horiz) side = isIndoor(x + (w >> 1), y - 1) ? -1 : isIndoor(x + (w >> 1), y + h) ? 1 : 0;
        else side = isIndoor(x - 1, y + (h >> 1)) ? -1 : isIndoor(x + w, y + (h >> 1)) ? 1 : 0;
        addBox(finishes, bronze, horiz ? len : 0.07, 0.09, horiz ? 0.07 : len, cx, H - 0.09, cz);
        const n = Math.max(1, Math.round(len / 1.1));
        for (let i = 0; i <= n; i++) {
          const [px, pz] = along((i * len) / n);
          addBox(finishes, bronze, 0.06, H, 0.06, px, 0, pz);
        }
        if (!side || len < 0.6) return;
        [0.1, len - 0.1].forEach((t) => {
          const [px, pz] = along(t);
          const off = side * 0.17;
          const c = new THREE.Mesh(pleats[Math.floor(hash(Math.round(px * 50), Math.round(pz * 50)) * 3) % 3], curtainMat);
          c.position.set(horiz ? px : px + off, 0, horiz ? pz + off : pz);
          c.rotation.y = horiz ? 0 : Math.PI / 2;
          c.castShadow = true; c.receiveShadow = true;
          finishes.add(c);
        });
      });
      // ---- Sunbeams and dust where the sun comes in through the glass ----
      const beams = (function () {
        if (!FX || !FX.hdr || !M.glass.length) return null;
        const L = sun.position.clone().sub(sun.target.position).normalize();   // towards the sun
        const LEN = 6, V = THREE.Vector3;
        const bp = [], bt = [], bu = [], mp = [], mt = [], mph = [];
        const quad = (a, b, ta, tb) => {   // a face from edge a (at the glass) swept along the light to edge b
          const a2 = a.map((p) => p.clone().addScaledVector(L, -LEN));
          [[a[0], 0, 0], [a[1], 0, 1], [a2[1], 1, 1], [a[0], 0, 0], [a2[1], 1, 1], [a2[0], 1, 0]].forEach(([p, t, u]) => {
            const q = p.isVector3 ? p : p; bp.push(q.x, q.y, q.z); bt.push(t); bu.push(u);
          });
        };
        M.glass.forEach(([x, y, w, h, sill, head]) => {
          const horiz = w >= h, len = (horiz ? w : h) * cs;
          if (len < 0.35) return;
          let side = 0;
          if (horiz) side = isIndoor(x + (w >> 1), y - 1) ? -1 : isIndoor(x + (w >> 1), y + h) ? 1 : 0;
          else side = isIndoor(x - 1, y + (h >> 1)) ? -1 : isIndoor(x + w, y + (h >> 1)) ? 1 : 0;
          if (!side) return;
          const nIn = horiz ? new V(0, 0, side) : new V(side, 0, 0);
          if (-L.dot(nIn) < 0.12) return;   // the sun isn't on this side
          const y0 = sill != null ? sill + 0.05 : punched ? SILL + 0.05 : 0.05, y1 = head != null ? head - 0.05 : punched ? HEAD - 0.05 : H - 0.12;
          const cx = (x + w / 2) * cs, cz = (y + h / 2) * cs;
          const at = (t, yy) => (horiz ? new V(x * cs + t, yy, cz) : new V(cx, yy, y * cs + t));
          const n = punched ? (len > 1.4 ? 2 : 1) : Math.max(1, Math.round(len / 1.1));
          for (let i = 0; i < n; i++) {
            const t0 = (i * len) / n + 0.05, t1 = ((i + 1) * len) / n - 0.05;
            const a = at(t0, y0), b = at(t1, y0), c = at(t1, y1), d = at(t0, y1);
            quad([a, b]); quad([d, c]); quad([a, d]); quad([b, c]);
            // dust in the beam: only where it is indoors and above the floor
            const count = Math.min(90, Math.round((t1 - t0) * (y1 - y0) * 14));
            for (let k = 0; k < count; k++) {
              const r1 = hash(k, i * 31 + x * 7 + y), r2 = hash(k + 99, i * 17 + y * 5 + x), r3 = hash(k + 7, i + x + y * 3);
              const p = at(t0 + (t1 - t0) * r1, y0 + (y1 - y0) * r2).addScaledVector(L, -LEN * 0.7 * r3);
              if (p.y < 0.1 || p.y > H - 0.1 || !INDOOR.has(cellAt(p.x, p.z))) continue;
              mp.push(p.x, p.y, p.z); mt.push(r3); mph.push(hash(k, 5 + i));
            }
          }
        });
        if (!bp.length) return null;
        const uni = { uTime: fxTime, uK: { value: 1 } };
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(bp, 3));
        g.setAttribute("aT", new THREE.Float32BufferAttribute(bt, 1));
        g.setAttribute("aU", new THREE.Float32BufferAttribute(bu, 1));
        const beamMat = new THREE.ShaderMaterial({
          uniforms: Object.assign({ uCol: { value: lin("#ffd9a8").multiplyScalar(0.05) } }, uni),
          vertexShader: `attribute float aT; attribute float aU; varying float vT; varying float vU; varying vec3 vW;
            void main() { vT = aT; vU = aU; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
          fragmentShader: `uniform vec3 uCol; uniform float uTime; uniform float uK; varying float vT; varying float vU; varying vec3 vW;
            void main() {
              float edge = smoothstep(0.0, 0.3, vU) * smoothstep(1.0, 0.7, vU);
              float along = smoothstep(0.0, 0.06, vT) * pow(1.0 - vT, 1.8);
              float drift = 0.75 + 0.25 * sin(vW.x * 3.1 + vW.y * 2.3 + vW.z * 2.7 + uTime * 0.35);
              gl_FragColor = vec4(uCol * edge * along * drift * uK, 1.0);
            }`,
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(g, beamMat);
        mesh.frustumCulled = false; mesh.renderOrder = 2;
        mesh.raycast = () => {};   // light, not a surface: never blocks picking or Reimagine's furniture list
        scene.add(mesh);
        let dust = null;
        if (mp.length) {
          const dg = new THREE.BufferGeometry();
          dg.setAttribute("position", new THREE.Float32BufferAttribute(mp, 3));
          dg.setAttribute("aT", new THREE.Float32BufferAttribute(mt, 1));
          dg.setAttribute("aPh", new THREE.Float32BufferAttribute(mph, 1));
          dust = new THREE.Points(dg, new THREE.ShaderMaterial({
            uniforms: Object.assign({ uScale: { value: 300 } }, uni),
            vertexShader: `attribute float aT; attribute float aPh; uniform float uTime; uniform float uScale; varying float vA;
              void main() {
                vec3 p = position + vec3(sin(uTime * 0.13 + aPh * 40.0), sin(uTime * 0.09 + aPh * 70.0), cos(uTime * 0.11 + aPh * 23.0)) * 0.09;
                vec4 mv = modelViewMatrix * vec4(p, 1.0);
                gl_PointSize = clamp(uScale * (0.006 + 0.006 * aPh) / -mv.z, 1.0, 6.0);
                vA = (1.0 - aT) * (0.55 + 0.45 * sin(uTime * (0.6 + aPh) + aPh * 30.0));
                gl_Position = projectionMatrix * mv;
              }`,
            fragmentShader: `uniform float uK; varying float vA;
              void main() { vec2 d = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.1, length(d)); gl_FragColor = vec4(vec3(1.4, 1.25, 1.05) * a * vA * uK, 1.0); }`,
            transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
          }));
          dust.frustumCulled = false; dust.renderOrder = 3;
          dust.raycast = () => {};
          scene.add(dust);
        }
        return { uni, mesh, dust, dustMat: dust && dust.material };
      })();

      // travertine lining on bathroom walls
      const lining = [], wetRoom = (x, z) => { const r = T.roomAtPoint(P, (x + 0.5) * M.cell, (z + 0.5) * M.cell); return !!r && r.type === "bathroom" && r.tiles !== "none"; };
      for (let z = 1; z < GH - 1; z++) for (let x = 1; x < GW - 1; x++) {
        if (P.look ? G[z * GW + x] < 2 || G[z * GW + x] === 5 || !wetRoom(x, z) : G[z * GW + x] !== 4) continue;
        if (G[z * GW + x - 1] === 1 || G[z * GW + x + 1] === 1 || G[(z - 1) * GW + x] === 1 || G[(z + 1) * GW + x] === 1) lining.push([x, z]);
      }
      if (lining.length) {
        const on = new Set(lining.map(([x, z]) => z * GW + x)), pos = [], nor = [], uv = [], idx = [], T0 = 0.02;
        const at = (x, z) => G[z * GW + x];
        const face = (a, b, nx, nz) => {   // a, b: left and right foot of the slab, seen from the room
          const q = pos.length / 3, l = Math.hypot(b[0] - a[0], b[1] - a[1]), u0 = nx ? a[1] * -nx : a[0] * nz;
          pos.push(a[0], 0, a[1], b[0], 0, b[1], b[0], H, b[1], a[0], H, a[1]); for (let k = 0; k < 4; k++) nor.push(nx, 0, nz);
          uv.push(u0, 0, u0 + l, 0, u0 + l, H, u0, H); idx.push(q, q + 1, q + 2, q, q + 2, q + 3);
        };
        const sweep = (alongX, side) => {   // runs of stone floor cells with wall on one side
          for (let b = 1; b < (alongX ? GH : GW) - 1; b++) { let s0 = -1; const n = alongX ? GW : GH; for (let a = 1; a <= n; a++) {
            const x = alongX ? a : b, z = alongX ? b : a, ok = a < n && on.has(z * GW + x) && (alongX ? at(x, z + side) === 1 : at(x + side, z) === 1);
            if (ok && s0 < 0) s0 = a;
            if (!ok && s0 >= 0) {
              const c = ((side < 0 ? b : b + 1) * cs) - side * T0, p0 = s0 * cs, p1 = a * cs, n1 = -side;
              if (alongX) face(...(n1 > 0 ? [[p0, c], [p1, c]] : [[p1, c], [p0, c]]), 0, n1); else face(...(n1 > 0 ? [[c, p1], [c, p0]] : [[c, p0], [c, p1]]), n1, 0);
              s0 = -1;
            }
          } }
        };
        sweep(true, -1); sweep(true, 1); sweep(false, -1); sweep(false, 1);
        const lg = new THREE.BufferGeometry(); lg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); lg.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); lg.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); lg.setIndex(idx);
        const lm = new THREE.Mesh(lg, surfaces.apply(new THREE.MeshStandardMaterial({ envMapIntensity: 1 }), P.look ? P.look.tile : "travertine", { toward: P.look && P.look.tileColor }));
        lm.receiveShadow = true;
        finishes.add(lm);
      }
      // coffered ceilings with warm cove lighting, downlights, and a warm light in each room
      const lamps = [];   // every fitting, for the light bake: position, colour and strength, reach, beam
      const warm = (k) => ({ r: k, g: 0.66 * k, b: 0.36 * k });
      const cove = new THREE.MeshStandardMaterial({ color: lin("#fff2d8"), emissive: lin(baked ? "#ffc27a" : "#f3c98a"), emissiveIntensity: baked ? 2.1 : 1.35 });
      const soffit = new THREE.MeshStandardMaterial({ color: lin("#f3f1ec"), roughness: 0.95, envMapIntensity: 0.3 });
      const downlight = new THREE.MeshBasicMaterial({ color: baked ? new THREE.Color(7, 5.9, 4.4) : new THREE.Color(3, 2.85, 2.6) });
      const trim = new THREE.MeshStandardMaterial({ color: lin("#f4f2ee"), roughness: 0.35 }), trimGeo = new THREE.TorusGeometry(0.043, 0.007, 8, 28);
      const gradTex = (radial) => {
        const c = document.createElement("canvas"); c.width = c.height = 128; const g = c.getContext("2d");
        const grd = radial ? g.createRadialGradient(64, 64, 2, 64, 64, 64) : g.createLinearGradient(0, 0, 0, 128);
        grd.addColorStop(0, "rgba(255,255,255,1)"); grd.addColorStop(radial ? 0.25 : 0.15, "rgba(255,255,255,0.55)"); grd.addColorStop(1, "rgba(255,255,255,0)");
        g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
        return new THREE.CanvasTexture(c);
      };
      const washMat = FX && FX.hdr
        ? new THREE.MeshBasicMaterial({ map: gradTex(false), color: lin("#ffcf8f").multiplyScalar(0.32), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
        : new THREE.MeshBasicMaterial({ map: gradTex(false), color: lin("#ffe9c4").multiplyScalar(1.7), transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
      const haloMat = FX && FX.hdr
        ? new THREE.MeshBasicMaterial({ map: gradTex(true), color: lin("#ffe2b8").multiplyScalar(0.07), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
        : new THREE.MeshBasicMaterial({ map: gradTex(true), color: lin("#ffedd0").multiplyScalar(1.65), transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide });
      const halos = [];
      // glowing strip on the ceiling running inward from a cove: a = edge direction angle, (x, z) its centre
      const wash = (len, x, z, a) => {
        if (baked) {   // the strip as a row of small sources, shining up and in across the ceiling
          const n = Math.max(1, Math.round(len / 0.33)), k = (0.9 * len) / n / 0.33, ux = Math.cos(a), uz = -Math.sin(a), ix = -Math.sin(a), iz = -Math.cos(a);
          for (let i = 0; i < n; i++) { const t = ((i + 0.5) / n - 0.5) * len; lamps.push(Object.assign(warm(k), { x: x + ux * t + ix * 0.05, y: H - 0.14, z: z + uz * t + iz * 0.05, reach: 3.6, pow: 1, cove: true, ax: ix * 0.8, ay: 0.6, az: iz * 0.8 })); }
          return;
        }
        const g = new THREE.Group(); g.position.set(x, H - 0.004, z); g.rotation.y = a;
        const m = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.75), washMat);
        m.rotation.x = Math.PI / 2; m.position.z = -0.375; g.add(m); finishes.add(g);
      };
      P.rooms.forEach((room) => {
        if (room.floor !== (P.rooms[0] || {}).floor || /terrace/.test(room.id)) return;
        const xs = room.outline.map((p) => p[0] * s), zs = room.outline.map((p) => p[1] * s);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, rw = x1 - x0, rd = z1 - z0;
        let inset = 0;
        if (room.ceiling === "tray" && rw > 2.5 && rd > 2.5) {
          inset = 0.55; const t = 0.2;
          addBox(finishes, soffit, rw, t, inset, cx, H - t, z0 + inset / 2);
          addBox(finishes, soffit, rw, t, inset, cx, H - t, z1 - inset / 2);
          addBox(finishes, soffit, inset, t, rd - 2 * inset, x0 + inset / 2, H - t, cz);
          addBox(finishes, soffit, inset, t, rd - 2 * inset, x1 - inset / 2, H - t, cz);
          addBox(finishes, cove, rw - 2 * inset, 0.03, 0.03, cx, H - 0.05, z0 + inset);
          addBox(finishes, cove, rw - 2 * inset, 0.03, 0.03, cx, H - 0.05, z1 - inset);
          addBox(finishes, cove, 0.03, 0.03, rd - 2 * inset, x0 + inset, H - 0.05, cz);
          addBox(finishes, cove, 0.03, 0.03, rd - 2 * inset, x1 - inset, H - 0.05, cz);
          wash(rw - 2 * inset, cx, z1 - inset, 0);
          wash(rw - 2 * inset, cx, z0 + inset, Math.PI);
          wash(rd - 2 * inset, x0 + inset, cz, -Math.PI / 2);
          wash(rd - 2 * inset, x1 - inset, cz, Math.PI / 2);
        }
        // an older home's rooms have a light hung in the middle, and fewer set into the ceiling
        const hung = P.look && P.look.ceiling === "cornice" && ["living", "bedroom", "study"].includes(room.type) && rw > 2.4 && rd > 2.4;
        if (hung && inPoly(cx / s, cz / s, room.outline) && cellAt(cx, cz) >= 2) {
          const rose = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.23, 0.028, 48), soffit); rose.position.set(cx, H - 0.014, cz); rose.userData.noGI = true; finishes.add(rose);
          addBox(finishes, bronze, 0.008, 0.26, 0.008, cx, H - 0.28, cz);
          const sh = new THREE.Mesh(new THREE.CylinderGeometry(0.165, 0.21, 0.21, 56, 1, true), new THREE.MeshStandardMaterial({ color: lin("#f4ead9"), emissive: lin("#ffdcae"), emissiveIntensity: 0.95, roughness: 0.9, side: THREE.DoubleSide })); sh.position.set(cx, H - 0.38, cz); finishes.add(sh);
          lamps.push({ x: cx, y: H - 0.38, z: cz, r: 1.9, g: 1.5, b: 1.05, reach: 6 });
        }
        const step = hung ? 2.6 : 1.6;
        for (let x = x0 + step / 2; x < x1; x += step)
          for (let z = z0 + step / 2; z < z1; z += step) {
            if (!inPoly(x / s, z / s, room.outline) || cellAt(x, z) < 2) continue;
            if (hung && Math.hypot(x - cx, z - cz) < 0.6) continue;
            const inTray = inset && (x - x0 < inset || x1 - x < inset || z - z0 < inset || z1 - z < inset);
            const d = new THREE.Mesh(cylGeoSmall, downlight);
            d.position.set(x, inTray ? H - 0.205 : H - 0.006, z);
            finishes.add(d);
            const ring = new THREE.Mesh(trimGeo, trim); ring.rotation.x = Math.PI / 2; ring.position.set(x, inTray ? H - 0.203 : H - 0.003, z); ring.userData.noGI = true; finishes.add(ring);
            if (baked) lamps.push({ x, y: (inTray ? H - 0.2 : H) - 0.05, z, r: 1.25, g: 1.08, b: 0.86, reach: 4.6, pow: 2.2, ax: 0, ay: -1, az: 0 });
            else halos.push([x, inTray ? H - 0.207 : H - 0.008, z]);
          }
      });

      if (halos.length) {
        const hm = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.42, 0.42), haloMat, halos.length);
        halos.forEach(([x, y, z], i) => { m4.makeRotationX(Math.PI / 2); m4.setPosition(x, y, z); hm.setMatrixAt(i, m4); });
        finishes.add(hm);
      }

      // ---- Furniture ----
      // F holds the furniture now in the scene; Arrange swaps in a live, movable copy while you rearrange
      const F = { group: null, blocked: null };
      if (built) {
        F.group = built.group; F.blocked = built.blocked; F.lamps = built.lamps;
        scene.add(F.group);
      }

      // ---- Light: worked out for this flat, its windows, fittings and furniture ----
      const sunDir = sun.position.clone().sub(sun.target.position).normalize(), SUN = 3.3;
      const gi = baked ? T.GI.create({
        THREE, G, GW, GH, cs, H, M, P, s, sunDir, sunCol: [sun.color.r * SUN, sun.color.g * SUN, sun.color.b * SUN],
        sky: { horizon: [5.0, 5.35, 5.8], zenith: [3.0, 3.7, 4.9], ground: [1.0, 1.05, 0.9] },
        coarse, punched, SILL, HEAD, alive, lintels: shell.lintels,
      }) : null;
      if (gi) {
        FX.gi = gi;
        gi.onUpdate = (m) => { settle(); FX.detail(scene); if (m.pass === 0 || m.done || m.pass === 3) probeDue = performance.now() + 30; };
        gi.bake([finishes, F.group], lamps.concat(F.lamps || []));
      }
      const rebake = () => { if (gi) gi.bake([finishes, F.group], lamps.concat((F.group && F.group.visible && F.lamps) || [])); settle(); };

      // Surroundings: the real buildings round the property once building.js has looked them up; until then, or with no
      // address, a street of terraces. The floor the flat is on sets how far above the street it all sits.
      const uni = T.Outlook.uniforms(THREE);
      const sky = new THREE.Mesh(new THREE.SphereGeometry(380, 32, 16), new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: Object.assign({ top: { value: lin("#6f98c6") }, mid: { value: lin("#bcd2e4") }, hor: { value: lin("#efe3cf") }, uTime: fxTime, gain: { value: FX && FX.hdr ? 1.75 : 1 } }, uni),
        vertexShader: "varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
        // drifting clouds (value-noise fbm projected onto a sky dome)
        fragmentShader: T.Outlook.PARS + `uniform vec3 top; uniform vec3 mid; uniform vec3 hor; uniform float uTime; uniform float gain; varying vec3 vP;
          float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + 1.0), f.x), f.y); }
          float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * n2(p); p = p * 2.03 + 1.7; a *= 0.5; } return v; }
          void main() {
            float h = vP.y;
            vec3 c = h > 0.0 ? mix(mid, top, pow(clamp(h * 1.6, 0.0, 1.0), 0.7)) : hor;
            c = mix(hor, c, smoothstep(-0.02, 0.18, h));
            if (h > 0.0) {
              vec2 uv = vP.xz / (h + 0.12) * 1.3 + vec2(uTime * 0.010, uTime * 0.004);
              float d = fbm(uv), cl = smoothstep(0.48, 0.78, d) * smoothstep(0.0, 0.15, h);
              vec3 cloud = mix(vec3(0.80, 0.80, 0.82), vec3(1.05, 1.02, 0.98), smoothstep(0.5, 0.9, fbm(uv + vec2(0.07, 0.11))));
              c = mix(c, cloud, cl * 0.9);
            }
            c *= gain;
            if (svOn * svSky > 0.0 && svBlind < 0.5) c = mix(c, svLook(vP), svOn * (1.0 - step(0.0005, textureCube(svNear, vP).r)) * smoothstep(-0.02, 0.03, h));   // the photograph's own sky
            gl_FragColor = vec4(c, 1.0);
          }`,
      }));
      sky.position.set(W / 2, 0, D / 2); sky.renderOrder = -1;
      scene.add(sky);
      scene.background = null;
      // outside is several stops brighter than the room, so (as in a photo) the view out is bright and hazy
      scene.fog = FX && FX.hdr ? new THREE.Fog(lin("#cfdbe6").multiplyScalar(1.45), 90, 1700) : new THREE.Fog(lin("#e6ddd0"), 60, 330);
      // A shared crown with gaps between twigs and dappled light across leaf clusters.
      const foliage = (() => {
        const c = document.createElement("canvas"); c.width = c.height = 512;
        const g = c.getContext("2d");
        for (let i = 0; i < 240; i++) {
          const a = hash(i, 31) * Math.PI * 2, d = 190 * Math.sqrt(hash(i, 32));
          const x = 256 + d * Math.cos(a), y = 256 + d * Math.sin(a);
          g.strokeStyle = "#534834"; g.lineWidth = 1 + hash(i, 33) * 3;
          g.beginPath(); g.moveTo(256, 400); g.quadraticCurveTo(x, y + 70, x, y); g.stroke();
        }
        for (let i = 0; i < 240; i++) {
          const a = hash(i, 31) * Math.PI * 2, d = 190 * Math.sqrt(hash(i, 32));
          const x = 256 + d * Math.cos(a), y = 256 + d * Math.sin(a);
          const r = 25 + hash(i, 34) * 30;
          const light = 186 - y * 0.22 + hash(i, 35) * 46;
          for (let j = 0; j < 150; j++) {
            const t = hash(i, j + 40) * Math.PI * 2, b = Math.sqrt(hash(i, j + 210));
            const dy = Math.sin(t) * b, l = light - dy * 48 + hash(i, j + 400) * 40;
            g.fillStyle = `rgb(${l},${l},${l * 0.88})`;
            g.beginPath();
            g.ellipse(x + Math.cos(t) * b * r, y + dy * r, 3 + hash(i, j) * 5, 3, t, 0, Math.PI * 2);
            g.fill();
          }
        }
        const map = new THREE.CanvasTexture(c); map.encoding = THREE.sRGBEncoding;
        return new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide, alphaTest: 0.42 });
      })();
      let outside = null, outlook = null, placeInfo = null;
      function setOutside(info) {
        placeInfo = info;
        const north = Number.isFinite(P.north) ? P.north : info.square || 0;
        const next = T.Outside.build({ THREE, W, D, elev: info.elevation, north, data: info.found ? info : null, hdr: !!(FX && FX.hdr), coarse, foliage, uni });
        if (outside) { scene.remove(outside.group); outside.dispose(); }
        outside = next; scene.add(outside.group);
        if (outlook) outlook.placed(info, outside, north);
        renderer.shadowMap.needsUpdate = true; settle(); if (FX && FX.hdr) probeDue = performance.now() + 120;
        if (placeChip) placeChip(info);
      }
      let placeChip = null;

      // ---- Movement and collision ----
      const R = 0.22;
      const doorBlock = (i, j) => (shell.doorBlocked && i >= 0 && j >= 0 && i < GW && j < GH ? shell.doorBlocked[j * GW + i] : 0);
      const open = (x, z) => {
        if (cellAt(x, z) < 2) return false;
        const cx = Math.floor(x / cs), cz = Math.floor(z / cs);
        if (doorBlock(cx, cz)) return false;
        if (F.blocked && F.group && F.group.visible && F.blocked[cz * GW + cx]) return false;
        return true;
      };
      const free = (x, z) => {
        if (!open(x, z)) return false;
        for (let a = 0; a < 8; a++) if (!open(x + Math.cos((a * Math.PI) / 4) * R, z + Math.sin((a * Math.PI) / 4) * R)) return false;
        return true;
      };
      const pos = { x: W / 2, z: D / 2 };
      let yaw = 0, pitch = 0, target = null;
      let viewYaw = 0, viewPitch = 0, stride = 0, gait = 0;   // what the camera shows: eased towards yaw/pitch
      const vel = { x: 0, z: 0 };
      const keys = new Set();
      let joyVec = { x: 0, y: 0 };

      function moveBy(dx, dz) {
        if (free(pos.x + dx, pos.z + dz)) { pos.x += dx; pos.z += dz; return true; }
        let moved = false;
        if (free(pos.x + dx, pos.z)) { pos.x += dx; moved = true; }
        if (free(pos.x, pos.z + dz)) { pos.z += dz; moved = true; }
        return moved;
      }
      function rayLength(x, z, ang) {
        const dx = -Math.sin(ang), dz = -Math.cos(ang);
        let t = 0;
        while (t < 12 && cellAt(x + dx * t, z + dz * t) >= 2) t += 0.1;
        return t;
      }
      // Going somewhere: walk there through the doorways. Where there's no way on foot (another floor, a room with no
      // door drawn), or motion is turned off on the device, the picture dips to dark and comes back there instead.
      const veil = document.createElement("div"); veil.className = "w3-veil"; root.append(veil);
      let shownFrom = 0, cutToken = 0, skippedAt = 0;
      function place(to) { glide = target = null; vel.x = vel.z = 0; pos.x = to.x; pos.z = to.z; yaw = to.yaw; pitch = to.pitch; }
      function cut(to) {
        const my = ++cutToken; glide = target = null; veil.classList.add("is-on");
        setTimeout(() => { if (my !== cutToken || !alive()) return; place(to); viewYaw = yaw; viewPitch = pitch; requestAnimationFrame(() => requestAnimationFrame(() => veil.classList.remove("is-on"))); }, 200);
      }
      const piece = (i, j) => (F.blocked && F.group && F.group.visible ? F.blocked[j * GW + i] : 0);   // furniture there: 1 low, 2 tall
      const findWay = (from, to) => {
        const go = (solid) => T.Route.find({ gw: GW, gh: GH, cell: cs, from, to, kind: (i, j) => (G[j * GW + i] < 2 || doorBlock(i, j) || piece(i, j) >= solid ? 0 : piece(i, j) ? 1 : 2) });
        return go(2) || go(3);   // through a wardrobe only if there's no other way
      };
      function travel(to) {
        if (!visible() || !shownFrom || performance.now() - shownFrom < 400) return place(to);   // nobody is looking yet
        if (still) return cut(to);
        const way = findWay(pos, to);
        if (!way) return cut(to);
        dismissHelp();
        cutToken++; veil.classList.remove("is-on"); target = null; vel.x = vel.z = 0;
        glide = T.Route.trip(way, { yaw, pitch }, to); glide.to = to;
      }
      let pressed = null;
      canvas.addEventListener("pointerdown", (e) => { pressed = glide ? [e.clientX, e.clientY] : null; });
      canvas.addEventListener("click", (e) => { if (glide && pressed && Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) < 12) { skippedAt = performance.now(); cut(glide.to); } });   // tap to skip the walk

      // Where to stand to take a room in: arrive at its first viewpoint, unless that shows much less of the room than
      // another spot would (some are in an entrance passage or face a wardrobe). Then stand at the spot that shows the most.
      const best = new Map();
      function lookout(room) {
        const known = best.get(room.id); if (known && known.blocked === F.blocked) return known;
        const xs = room.outline.map((p) => p[0] * s), zs = room.outline.map((p) => p[1] * s), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
        const w = Math.ceil((x1 - x0) / 0.15) + 1, inside = new Int8Array(w * (Math.ceil((z1 - z0) / 0.15) + 1)).fill(-1), RAYS = 36, near = P.look ? 12 : 9, lift = P.look ? 180 : 0, cook = room.type === "kitchen";   // (lift: so the best spot in a tiny room still scores above nothing)
        const within = (x, z) => { if (x < x0 || x > x1 || z < z0 || z > z1) return 0; const q = Math.floor((z - z0) / 0.15) * w + Math.floor((x - x0) / 0.15); if (inside[q] < 0) inside[q] = T.roomAtPoint(P, x / s, z / s) === room ? 1 : 0; return inside[q]; };
        const fan = (x, z) => Array.from({ length: RAYS }, (_, a) => {   // what each direction shows: the room's floor, and more for its furniture
          const dx = -Math.sin((a / RAYS) * 2 * Math.PI) * 0.15, dz = -Math.cos((a / RAYS) * 2 * Math.PI) * 0.15; let sum = 0;
          for (let k = 1; k < 90; k++) {
            const px = x + dx * k, pz = z + dz * k, ci = Math.floor(px / cs), cj = Math.floor(pz / cs), p = piece(ci, cj), db = doorBlock(ci, cj);
            if (db) { if (k < near) sum -= (near - k) * (P.look ? 16 : 11); break; }   // an ajar door leaf blocks the view, never counts as furniture
            if (cellAt(px, pz) < 2 || p === 2) { if (P.look && p === 2 && cook && k > 5 && within(px, pz)) sum += 170; else if (k < near) sum -= (near - k) * (P.look ? (p === 2 && !cook ? 16 : 11) : 8); else if (cellAt(px, pz) === 0) sum += 70; else if (p === 2 && within(px, pz)) sum += room.type === "kitchen" ? 170 : 40; break; }   // a wall or a wardrobe right beside you spoils the picture
            if (P.look && !within(px, pz) && !within(px + dx * 2, pz + dz * 2)) { if (k < near) sum -= (near - k) * 11; break; }   // out through a doorway: that's the next room's picture
            if (within(px, pz)) sum += Math.min(k, 14) * (p === 1 && k > 5 ? 3 : 1);
          }
          return Math.min(sum, 460) + lift;   // so a wide view beats a long thin one down a passage
        });
        const sees = (f, a) => { let v = 0; for (let k = -4; k <= 4; k++) v += f[(a + k + RAYS) % RAYS] * (k === -4 || k === 4 ? (P.look ? 0.6 : 0) : 1); return v; };
        const wet = P.look ? P.furnishing.filter((q) => q.room === room.id && q.type === "shower") : [];
        const top = { blocked: F.blocked, score: 0, x: 0, z: 0, yaw: 0 }, step = Math.max(0.15, Math.min(0.35, Math.min(x1 - x0, z1 - z0) / 4), Math.sqrt(((x1 - x0) * (z1 - z0)) / 140));
        for (let z = z0 + step / 2; z < z1; z += step) for (let x = x0 + step / 2; x < x1; x += step) {
          if (!free(x, z) || !within(x, z) || wet.some((q) => Math.abs(q.x * s - x) < 0.6 && Math.abs(q.y * s - z) < 0.6)) continue;   // (not from inside the shower)
          const f = fan(x, z); for (let a = 0; a < RAYS; a++) { const v = sees(f, a); if (v > top.score) Object.assign(top, { score: v, x, z, yaw: (a / RAYS) * 2 * Math.PI }); }
        }
        const floor = lift * 8.2;
        top.rate = (x, z, yaw) => (top.score > floor ? (sees(fan(x, z), ((Math.round((yaw / (2 * Math.PI)) * RAYS) % RAYS) + RAYS) % RAYS) - floor) / (top.score - floor) : 1);
        best.set(room.id, top); return top;
      }
      function enter(room, walk) {
        const v = (room.views || []).find((v) => T.roomAtPoint(P, v.x, v.y) === room), top = lookout(room);
        const spot = v && standAt(v.x, v.y, v.deg, v.pitch != null ? v.pitch : -4), to = spot && (!top.score || top.rate(spot.x, spot.z, spot.yaw) > (P.look ? 0.8 : 0.6)) ? spot : top.score ? { x: top.x, z: top.z, yaw: top.yaw, pitch: -0.07 } : null;
        if (!to) return goToRoom(room, walk);
        if (walk) travel(to); else place(to);
        currentRoom = room.id; showRoom(room);
      }
      function goToRoom(room, walk) {
        let [cx, cy] = room.outline.reduce((a, p) => [a[0] + p[0] / room.outline.length, a[1] + p[1] / room.outline.length], [0, 0]);
        let best = null;
        for (let r = 0; r < 120 && !best; r += 2) {
          for (let a = 0; a < 16 && !best; a++) {
            const x = cx + Math.cos((a * Math.PI) / 8) * r, y = cy + Math.sin((a * Math.PI) / 8) * r;
            if (free(x * s, y * s) && T.roomAtPoint(P, x, y) === room) best = [x * s, y * s];
            if (r === 0) break;
          }
        }
        if (!best) {
          // The centre can belong to an enclosed room, and a narrow space may
          // fit the camera but not the usual walking clearance.
          const xs = room.outline.map(p => p[0]), ys = room.outline.map(p => p[1]);
          const left = Math.max(0, Math.floor(Math.min(...xs) / M.cell));
          const top = Math.max(0, Math.floor(Math.min(...ys) / M.cell));
          const right = Math.min(GW, Math.ceil(Math.max(...xs) / M.cell));
          const bottom = Math.min(GH, Math.ceil(Math.max(...ys) / M.cell));
          let penalty = Infinity;
          for (let j = top; j < bottom; j++) for (let i = left; i < right; i++) {
            if (G[j * GW + i] < 2) continue;
            const x = (i + 0.5) * cs, z = (j + 0.5) * cs;
            const d = Math.hypot(x - cx * s, z - cy * s);
            if (d >= penalty || T.roomAtPoint(P, x / s, z / s) !== room) continue;
            const score = d + (free(x, z) ? 0 : open(x, z) ? W + D : 2 * (W + D));
            if (score < penalty) { best = [x, z]; penalty = score; }
          }
        }
        if (!best) return;
        let bestA = 0, bestL = -1;
        for (let a = 0; a < 24; a++) {
          const ang = (a * Math.PI) / 12, dx = -Math.sin(ang), dz = -Math.cos(ang);
          let inRoom = 0;
          while (inRoom < 12 && cellAt(best[0] + dx * inRoom, best[1] + dz * inRoom) >= 2 && T.roomAtPoint(P, (best[0] + dx * inRoom) / s, (best[1] + dz * inRoom) / s) === room) inRoom += 0.1;
          const l = inRoom * 10 + rayLength(best[0], best[1], ang);
          if (l > bestL) { bestL = l; bestA = ang; }
        }
        const to = { x: best[0], z: best[1], yaw: bestA, pitch: -0.05 };
        if (walk) travel(to); else place(to);
        currentRoom = room.id;
        showRoom(room);
      }

      // look: the view follows the mouse (touch: drag); near the left/right edge it keeps turning
      const drag = null;
      let lookMoved = 0;
      let gate = { look: () => false, busy: () => false };   // Arrange replaces this while it is on
      const looker = T.attachLook(canvas, (dy, dp) => {
        if (glide || gate.look()) return;
        yaw += dy; pitch = Math.max(-1.1, Math.min(1.1, pitch + dp));
      }, { onMove: (m) => { lookMoved += m; if (lookMoved > 400) dismissHelp(); } });
      canvas.addEventListener("pointerdown", () => canvas.focus({ preventScroll: true }));
      // one-line rows of buttons and photos scroll sideways with a plain mouse wheel
      root.querySelectorAll(".w3-views, .w3-style, .w3-thumbs").forEach((row) => row.addEventListener("wheel", (e) => {
        if (row.scrollWidth <= row.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || e.ctrlKey) return;
        e.preventDefault(); row.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      }, { passive: false }));
      canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        fovZoom = Math.max(40 - roomFov, Math.min(90 - roomFov, fovZoom + e.deltaY * 0.03));
      }, { passive: false });

      // double-click / double-tap the floor to walk there
      const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
      canvas.addEventListener("dblclick", (e) => {
        if (gate.busy(e) || performance.now() - skippedAt < 600) return;
        const r = canvas.getBoundingClientRect();
        ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        ray.setFromCamera(ndc, camera);
        const hit = ray.intersectObject(floorMesh)[0];
        if (hit && cellAt(hit.point.x, hit.point.z) >= 2) { target = { x: hit.point.x, z: hit.point.z }; dismissHelp(); }
      });

      // keyboard
      const typing = (el) => el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
      window.addEventListener("keydown", (e) => {
        if (!alive() || !visible() || typing(document.activeElement) || !light.hidden) return;
        const k = e.key.toLowerCase();
        if (["w", "a", "s", "d", "q", "e", "arrowup", "arrowdown", "arrowleft", "arrowright", "shift"].includes(k)) {
          keys.add(k); target = null; dismissHelp();
          if (k.startsWith("arrow")) e.preventDefault();
        }
      });
      window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));
      window.addEventListener("blur", () => keys.clear());

      // touch joystick
      let joyId = null;
      joy.addEventListener("pointerdown", (e) => { joyId = e.pointerId; joy.setPointerCapture(e.pointerId); joyMove(e); dismissHelp(); target = null; });
      joy.addEventListener("pointermove", (e) => e.pointerId === joyId && joyMove(e));
      const joyEnd = () => { joyId = null; joyVec = { x: 0, y: 0 }; knob.style.transform = ""; };
      joy.addEventListener("pointerup", joyEnd);
      joy.addEventListener("pointercancel", joyEnd);
      function joyMove(e) {
        const r = joy.getBoundingClientRect(), rad = r.width / 2;
        let x = (e.clientX - r.left - rad) / rad, y = (e.clientY - r.top - rad) / rad;
        const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; }
        joyVec = { x, y };
        knob.style.transform = `translate(${x * rad * 0.6}px, ${y * rad * 0.6}px)`;
      }

      const furnBtn = root.querySelector(".w3-furn");
      const roomVideo = document.createElement("button");
      roomVideo.className = "pill-btn w3-room-video";
      roomVideo.type = "button";
      roomVideo.textContent = "Room video";
      roomVideo.hidden = true;
      furnBtn.before(roomVideo);
      roomVideo.addEventListener("click", () => {
        const room = roomAt() || T.roomById(P, currentRoom);
        if (room) T.captureObject(root, null, room);
      });
      T.on("tour:sweep", ({ room }) => { if (room.id === currentRoom) showRoom(room); });
      if (!F.group) root.querySelector(".w3-style").hidden = true;
      furnBtn.addEventListener("click", () => {
        F.group.visible = !F.group.visible;
        furnBtn.setAttribute("aria-pressed", String(F.group.visible));
        furnBtn.textContent = F.group.visible ? "Furniture on" : "Furniture off";
        renderer.shadowMap.needsUpdate = true;
        rebake();
        if (F.group.visible && !free(pos.x, pos.z)) { const r = roomAt(); if (r) goToRoom(r); }
      });
      // step out of a piece that has just been put where you are standing
      function unstick() {
        if (free(pos.x, pos.z)) return;
        const here = roomAt();
        for (let r = 0.1; r < 3; r += 0.1)
          for (let a = 0; a < 16; a++) {
            const x = pos.x + Math.cos((a * Math.PI) / 8) * r, z = pos.z + Math.sin((a * Math.PI) / 8) * r;
            if (free(x, z) && (!here || T.roomAtPoint(P, x / s, z / s) === here)) { pos.x = x; pos.z = z; target = null; return; }
          }
      }
      let helpTimer = setTimeout(dismissHelp, 12000);
      function dismissHelp() { help.classList.add("is-gone"); clearTimeout(helpTimer); }

      // ---- Room tracking, HUD, photos ----
      let currentRoom = null, photoList = [], photoIdx = 0, probeDue = 0, probes = 0;
      // field of view: wider in small rooms (as a property photographer would shoot a box room or WC), plus wheel zoom
      let roomFov = 70, fovZoom = 0;
      const fovFor = (room) => {
        const xs = room.outline.map((p) => p[0]), ys = room.outline.map((p) => p[1]);
        const d = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * s;
        return d < 2.4 ? 84 : d < 3.4 ? 78 : d < 4.2 ? 74 : 70;
      };
      function roomAt() {
        const x = pos.x / s, y = pos.z / s;
        return T.roomAtPoint(P, x, y);
      }
      let showToken = 0;
      async function showRoom(room) {
        const my = ++showToken;
        roomVideo.hidden = !room || location.protocol === "file:";
        roomVideo.textContent = room?.media.some(m => m.sweep) ? "Room 360°" : "Room video";
        if (room && FX && FX.hdr) probeDue = performance.now() + 300;   // new room: retake the reflections
        if (room) roomFov = fovFor(room);
        roomLabel.textContent = room ? room.name : "";
        roomLabel.hidden = !room;
        viewsEl.replaceChildren(...((room && room.views) || []).map((v) => {
          const b = document.createElement("button");
          b.type = "button"; b.textContent = v.label;
          b.addEventListener("click", () => { dismissHelp(); T.walkTo(v.x, v.y, v.deg, v.pitch != null ? v.pitch : -4, true); });
          return b;
        }));
        thumbs.replaceChildren();
        photoList = [];
        if (!room) { photosTitle.textContent = ""; root.querySelector(".w3-photos").hidden = true; return; }
        root.querySelector(".w3-photos").hidden = false;
        const results = await Promise.all(room.media.map((_, i) => T.mediaImage(P, room, i)));
        if (currentRoom !== room.id) return;
        if (my !== showToken) return;   // a later call (arriving in another room) owns the strip now
        thumbs.replaceChildren();
        const real = results.map((r, i) => ({ r, i })).filter(({ r }) => !r.placeholder)
          .sort((a, b) => Number(!!room.media[b.i].sweep) - Number(!!room.media[a.i].sweep));
        photoList = real.map(({ r }) => r.image.src);
        const in3d = real.some(({ i }) => room.media[i].depth || room.media[i].type === "fused");
        photosTitle.textContent = photoList.length ? (in3d ? "Photos of this room, in 3D" : "Photos of this room") : "No photos of this room yet";
        photoList.forEach((src, i) => {
          const b = document.createElement("button");
          b.type = "button";
          const isVideo = room.media[real[i].i].type === "video";
          b.setAttribute("aria-label", isVideo ? `Play the ${room.media[real[i].i].label || "video"} of the ${room.name.toLowerCase()}`
            : `Open photo ${i + 1} of the ${room.name.toLowerCase()} in 3D`);
          if (isVideo) b.classList.add("is-video");
          if (room.media[real[i].i].sweep) {
            b.classList.add("is-sweep");
            b.setAttribute("aria-label", "View saved room panorama");
          }
          const im = document.createElement("img"); im.src = src; im.alt = "";
          b.appendChild(im);
          b.addEventListener("click", () => T.emit("tour:photo", { roomId: room.id, index: real[i].i }));
          thumbs.appendChild(b);
        });
      }
      function openLight(i) {
        photoIdx = (i + photoList.length) % photoList.length;
        lightImg.src = photoList[photoIdx];
        light.querySelector(".w3-light-prev").hidden = light.querySelector(".w3-light-next").hidden = photoList.length < 2;
        light.hidden = false;
        light.querySelector(".w3-light-close").focus();
      }
      light.querySelector(".w3-light-prev").addEventListener("click", () => openLight(photoIdx - 1));
      light.querySelector(".w3-light-next").addEventListener("click", () => openLight(photoIdx + 1));
      light.querySelector(".w3-light-close").addEventListener("click", () => { light.hidden = true; canvas.focus({ preventScroll: true }); });
      light.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { light.hidden = true; canvas.focus({ preventScroll: true }); }
        if (e.key === "ArrowLeft") openLight(photoIdx - 1);
        if (e.key === "ArrowRight") openLight(photoIdx + 1);
      });

      // ---- Loop ----
      const visible = () => !root.closest("[hidden]");
      let reducedResolution = false;
      function resize() {
        const w = Math.max(1, root.clientWidth), h = Math.max(1, root.clientHeight);
        const cap = FX?.tier === "high" ? 2 : 1.5;
        const ratio = reducedResolution ? 1 : Math.min(window.devicePixelRatio || 1, cap, Math.max(1, Math.sqrt(4000000 / (w * h))));
        if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
        renderer.setSize(w, h, false);
        if (FX) FX.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
      window.addEventListener("resize", () => alive() && resize());
      let last = performance.now(), lastTrack = 0, lastPos = "", restAt = performance.now(), swayT = 0, sunMoved = false;
      const fovNow = () => Math.max(40, Math.min(90, roomFov + fovZoom));
      // the sun is a disc (and thin cloud spreads it), so shadows soften with distance from what casts them: while the
      // view is held, each averaged frame lights the scene from a different point on that disc
      const sunHome = sun.position.clone(), sunR = sun.position.distanceTo(sun.target.position) * 0.011;
      function softSun(i) {
        if (coarse || i >= (FX.maxHeld || 0)) return;
        if (i <= 0) { if (sunMoved) { sun.position.copy(sunHome); sunMoved = false; renderer.shadowMap.needsUpdate = true; } if (i < 0) return; }
        const r = Math.sqrt(FX.halton(i + 1, 7)) * sunR, a = FX.halton(i + 1, 11) * Math.PI * 2, side = new THREE.Vector3(-sunDir.z, 0, sunDir.x).normalize(), up = new THREE.Vector3().crossVectors(sunDir, side);
        sun.position.copy(sunHome).addScaledVector(side, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r); sunMoved = true; renderer.shadowMap.needsUpdate = true;
      }
      // reflections are taken where you stand, and remember the room's walls so they line up as you walk about
      function takeProbe() {
        const r = roomAt(), pad = 0.02;
        if (gi && r) {
          const xs = r.outline.map((p) => p[0] * s), zs = r.outline.map((p) => p[1] * s);
          gi.setProbe(camera.position, new THREE.Vector3(Math.min(...xs) - pad, 0, Math.min(...zs) - pad), new THREE.Vector3(Math.max(...xs) + pad, H, Math.max(...zs) + pad));
        }
        FX.probe(camera.position, probes++ ? 1 : 2);
      }
      // a finished still of the current view: n averaged frames (Reimagine, and tools/checks)
      function photo(n = 24) {
        if (!FX || !FX.hdr) { renderer.render(scene, camera); return; }
        FX.reset(); let guard = 0;
        while (FX.held() < n && guard++ < n + 40) { softSun(FX.held()); FX.render(performance.now() / 1000 + guard, true); }
      }
      function frame(now) {
        if (!alive()) { if (gi) gi.dispose(); surfaces.dispose(); if (outlook) outlook.dispose(); if (outside) outside.dispose(); if (FX) FX.dispose(); renderer.dispose(); renderer.forceContextLoss(); return; }   // browsers allow only so many 3D views at once: give this one back now
        requestAnimationFrame(frame);
        const real = Math.max(0, Math.min(0.12, (now - last) / 1000)), dt = Math.max(0, Math.min(0.05, (now - last) / 1000));   // the first rAF time can be before `last`
        last = now;
        if (!visible()) { shownFrom = 0; return; }
        if (!shownFrom) shownFrom = now;
        if (root.querySelector(".object-dialog[open]")) return;
        if (glide) {
          if (keys.size || drag || joyVec.x || joyVec.y) glide = null;
          else {
            const g = glide.step(real);
            pos.x = g.x; pos.z = g.z; yaw = g.yaw; pitch = g.pitch;
            if (g.done) { glide = null; if (probeDue) probeDue = now + 120; }
          }
        }
        const run = keys.has("shift") ? 2 : 1;
        let fwd = 0, side = 0, turn = 0;
        if (keys.has("w") || keys.has("arrowup")) fwd += 1;
        if (keys.has("s") || keys.has("arrowdown")) fwd -= 1;
        if (keys.has("d")) side += 1;
        if (keys.has("a")) side -= 1;
        if (keys.has("arrowleft") || keys.has("q")) turn += 1;
        if (keys.has("arrowright") || keys.has("e")) turn -= 1;
        fwd -= joyVec.y; side += joyVec.x;
        yaw += turn * 1.7 * dt + (glide || gate.look() ? 0 : looker.edge() * 1.5 * dt);
        const speed = 1.7 * run * dt;
        const px0 = pos.x, pz0 = pos.z;
        // walking speeds up and slows down over a fraction of a second instead of starting and stopping dead
        let wantX = 0, wantZ = 0;
        if (fwd || side) {
          const sx = -Math.sin(yaw), sz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
          const l = Math.max(1, Math.hypot(fwd, side));
          wantX = ((sx * fwd + rx * side) / l) * 1.7 * run; wantZ = ((sz * fwd + rz * side) / l) * 1.7 * run;
        }
        const kv = still || glide ? 1 : 1 - Math.exp(-dt * 9);
        vel.x += (wantX - vel.x) * kv; vel.z += (wantZ - vel.z) * kv;
        if (Math.hypot(vel.x, vel.z) > 0.02) {
          if (!moveBy(vel.x * dt, vel.z * dt)) vel.x = vel.z = 0;
        } else if (target) {
          const dx = target.x - pos.x, dz = target.z - pos.z, dist = Math.hypot(dx, dz);
          if (dist < 0.08 || !moveBy((dx / dist) * Math.min(dist, speed * 1.4), (dz / dist) * Math.min(dist, speed * 1.4))) target = null;
        }
        // a step every 0.7 m: the eye rises and falls a little and rolls with each step; standing, it breathes
        const t = now / 1000, moved = Math.hypot(pos.x - px0, pos.z - pz0);
        stride += moved;
        gait += ((glide ? 0 : Math.min(1, moved / Math.max(dt, 1e-3) / 1.7)) - gait) * (1 - Math.exp(-dt * 6));
        const ph = (stride * Math.PI) / 0.7;
        // Nothing pressed, nothing moving: hold the view still and let the picture settle (FX.render averages frames)
        const active = fwd || side || turn || glide || target || keys.size || joyVec.x || joyVec.y || moved > 1e-5 || Math.hypot(vel.x, vel.z) > 0.01 || Math.abs(Math.atan2(Math.sin(yaw - viewYaw), Math.cos(yaw - viewYaw))) > 4e-4 || Math.abs(pitch - viewPitch) > 4e-4 || Math.abs(camera.fov - fovNow()) > 0.02 || gate.look() || /is-(arranging|decorating)/.test(root.className);
        if (active || !FX || !FX.hdr) restAt = now;
        const resting = FX && FX.hdr && now - restAt > 350;
        if (!resting) swayT += dt;
        const bobY = still ? 0 : gait * (Math.abs(Math.sin(ph)) - 0.64) * 0.03 + Math.sin(swayT * 1.3) * 0.003;
        const roll = still ? 0 : gait * Math.sin(ph) * 0.0045;
        let dYaw = Math.atan2(Math.sin(yaw - viewYaw), Math.cos(yaw - viewYaw));
        const kl = still || glide || Math.abs(dYaw) > 1.2 ? 1 : 1 - Math.exp(-dt * 16);
        viewYaw += dYaw * kl; viewPitch += (pitch - viewPitch) * kl;
        camera.position.set(pos.x, 1.6 + bobY, pos.z);
        camera.rotation.set(viewPitch + (still ? 0 : Math.sin(swayT * 0.83) * 0.0016), viewYaw, roll);
        const fovWant = fovNow();
        if (Math.abs(camera.fov - fovWant) > 0.01) { camera.fov += (fovWant - camera.fov) * (still ? 1 : 1 - Math.exp(-dt * (glide ? 1.5 : 4))); camera.updateProjectionMatrix(); }
        // clouds passing the sun
        if (!still && !resting) fxTime.value = swayT;
        if (!still && !resting) {
          const cloud = 0.97 + 0.03 * Math.sin(swayT * 0.07) * Math.sin(swayT * 0.031 + 1.3);
          sun.intensity = SUN * cloud;
          if (beams) beams.uni.uK.value = Math.pow(cloud, 3);
        }
        if (beams && beams.dustMat) beams.dustMat.uniforms.uScale.value = renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
        if (FX) { if (resting) softSun(FX.held()); else if (sunMoved) softSun(-1); FX.render(t, resting); if (!resting) FX.update(dt, () => { reducedResolution = true; resize(); }); } else renderer.render(scene, camera);
        if (probeDue && now >= probeDue && FX && !glide) { probeDue = 0; takeProbe(); }

        if (now - lastTrack > 150) {
          lastTrack = now;
          const r = roomAt();
          const id = r ? r.id : null;
          if (id !== currentRoom && !glide && !veil.classList.contains("is-on")) {   // rooms passed on the way don't count
            currentRoom = id;
            showRoom(r);
            if (r) T.emit("tour:room", { roomId: r.id, source: "walk" });
          }
          const key = `${pos.x.toFixed(2)},${pos.z.toFixed(2)},${yaw.toFixed(2)}`;
          if (key !== lastPos) { lastPos = key; T.emit("tour:position", { x: pos.x / s, y: pos.z / s, heading: yaw }); }
        }
      }

      T.on("tour:room", ({ roomId, source }) => {
        if (source === "walk") return;
        const r = T.roomById(P, roomId);
        if (r) enter(r, true);
      });
      // stand at a spot on the plan (pixels) facing a direction (degrees, 0 = up the plan)
      let glide = null;
      T.__w3 = {
        renderer, scene, camera, THREE, fx: FX, get furniture() { return F.group; },
        get blocked() { return F.blocked; }, s, cs, GW, GH,
        render: () => (FX ? FX.render(performance.now() / 1000) : renderer.render(scene, camera)),
        photo, gi, shell, settle, rebake, sun, findWay, cellAt, free, lookout, get trip() { return glide; }, get at() { return { x: pos.x, z: pos.z, yaw }; }, get outside() { return outside; }, get place() { return placeInfo; },
        refreshProbe: () => { rebake(); if (FX && FX.hdr) probeDue = performance.now() + 100; },
      };
      // the real view out of the windows from Google Street View, when there's a key; the drawn scenery otherwise
      outlook = T.Outlook.attach({ THREE, renderer, root, P, alive, uni, onChange: () => { settle(); if (FX && FX.hdr) probeDue = performance.now() + 60; } });
      // how high up the flat is, how that's known, and a way to correct it
      placeChip = (() => {
        const el = document.createElement("div"); el.className = "w3-height"; el.setAttribute("role", "group"); el.setAttribute("aria-label", "Floor the flat is on");
        el.innerHTML = `<button type="button" class="w3-floor-down" aria-label="One floor down">−</button><span aria-live="polite"></span><button type="button" class="w3-floor-up" aria-label="One floor up">+</button>`;
        const line = el.querySelector("span"), note = document.createElement("p"); note.className = "w3-height-note";
        const credit = document.createElement("p"); credit.className = "w3-map-credit"; credit.hidden = true;
        const step = (d) => placeInfo && T.Building.setFloor(P, Math.max(-1, Math.min(60, placeInfo.floor + d))).then((i) => alive() && setOutside(i));
        el.querySelector(".w3-floor-down").addEventListener("click", () => step(-1)); el.querySelector(".w3-floor-up").addEventListener("click", () => step(1));
        const style = root.querySelector(".w3-style"); if (style) style.append(el, note);
        const dock = root.querySelector(".w3-dock"); if (dock) dock.append(credit);
        return (i) => {
          line.textContent = `${i.floorName} · ${Math.max(0, Math.round(i.eye))} m up`;
          el.title = T.Building.describe(i);
          note.textContent = i.found ? `Building about ${Math.round(i.heightNow)} m tall.` : "";
          note.hidden = !note.textContent;
          credit.textContent = i.found ? `Map © OpenStreetMap contributors${i.basis === "surveyed" ? "; height: Environment Agency survey" : ""}` : "";
          credit.hidden = !credit.textContent;
        };
      })();
      setOutside(T.Building.place(P, { found: false, buildings: [] }));
      T.Building.lookup(P).then((info) => { if (alive() && (info.found || info.buildings.length)) setOutside(Object.assign(info, { found: info.found || info.buildings.length > 0 })); });
      if (T.Decorate) T.Decorate.attach({ root, THREE, scene, camera, renderer, canvas, wallMesh, M, G, GW, GH, cs, H, s, P, alive });
      if (T.Arrange && F.group) gate = T.Arrange.attach({
        root, THREE, scene, camera, renderer, canvas, wallMesh, F, P, s, cs, GW, GH, aniso: anis, alive, visible: () => visible(),
        cellAt, inPoly, unstick, roomAt: () => roomAt(), view: () => ({ x: pos.x, z: pos.z, yaw }),
        lookAt(x, y, z) {
          glide = target = null;
          yaw = Math.atan2(pos.x - x, pos.z - z);
          pitch = Math.max(-1.1, Math.min(1.1, Math.atan2(y - 1.6, Math.hypot(pos.x - x, pos.z - z))));
        },
      }) || gate;
      if (T.Designer && F.group) T.Designer.attach({ root, renderer, scene, camera, canvas, P, alive, THREE, furniture: () => F.group, roomAt: () => roomAt() });
      function standAt(x, y, deg, pitchDeg) {
        const to = { x: x * s, z: y * s, yaw: (deg * Math.PI) / 180, pitch: (pitchDeg * Math.PI) / 180 };
        // Viewpoints are worked out before the room is furnished, so one can land in furniture or right behind
        // a wardrobe. Stand where you're clear and can see at least a couple of metres ahead, as near as possible.
        const ahead = (x, z) => { const dx = -Math.sin(to.yaw), dz = -Math.cos(to.yaw); let t = 0; while (t < 3 && cellAt(x + dx * t, z + dz * t) >= 2 && piece(Math.floor((x + dx * t) / cs), Math.floor((z + dz * t) / cs)) < 2) t += 0.1; return t; };
        const want = Math.min(2.2, ahead(to.x, to.z) + (free(to.x, to.z) ? 0 : 3));
        if (!free(to.x, to.z) || ahead(to.x, to.z) < Math.min(2.2, want)) {
          let bestSpot = null, bestScore = -Infinity;
          const home = T.roomAtPoint(P, x, y);
          // (a viewpoint can itself be a little way inside a wall: then only what lies past the wall counts)
          const reachable = (nx, nz) => { const l = Math.hypot(nx - to.x, nz - to.z), n = Math.ceil(l / 0.05), from = cellAt(to.x, to.z) < 2 ? Math.ceil((n * 0.4) / l) : 0; for (let k = from; k <= n; k++) if (cellAt(to.x + ((nx - to.x) * k) / n, to.z + ((nz - to.z) * k) / n) < 2) return false; return true; };
          for (const fit of [free, open]) {
            for (let r = 0.1; r < 1.6; r += 0.1) for (let a = 0; a < 16; a++) {
              const nx = to.x + Math.cos((a * Math.PI) / 8) * r, nz = to.z + Math.sin((a * Math.PI) / 8) * r;
              if (!fit(nx, nz) || !reachable(nx, nz) || (home && T.roomAtPoint(P, nx / s, nz / s) !== home)) continue;
              const sc = Math.min(ahead(nx, nz), 2.5) - r * 0.8;   // a clear view, without moving far
              if (sc > bestScore) { bestScore = sc; bestSpot = [nx, nz]; }
            }
            if (bestSpot) break;
          }
          if (bestSpot && (!free(to.x, to.z) || bestScore > ahead(to.x, to.z))) { to.x = bestSpot[0]; to.z = bestSpot[1]; }
        }
        return to;
      }
      T.walkTo = (x, y, deg = 0, pitchDeg = -4, smooth = false) => { const to = standAt(x, y, deg, pitchDeg); if (smooth) travel(to); else place(to); };
      T.on("tour:mode", ({ mode }) => { if (mode === "walk") { resize(); canvas.focus({ preventScroll: true }); } });
      resize();
      enter(T.roomById(P, P.startRoom || P.entryRoom) || P.rooms[0], false);
      requestAnimationFrame(frame);
    },
  };
})();
