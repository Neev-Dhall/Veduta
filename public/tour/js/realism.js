/* Camera-like rendering for the 3D walk: the scene is drawn in linear HDR, then gets screen-space ambient
   occlusion, bloom, a photographic tone curve with a light grade, vignette, grain and SMAA. While you stand still it
   keeps drawing the same view from slightly different points and averages them (up to 64 frames): edges become clean,
   the sun's shadows get their real soft edge and the shading loses its last noise, as in a photograph. Each room also gets a
   reflection probe (a cube map taken where you stand), so glossy floors, glass and metal reflect the room
   they are in, and its light colours the room's fill light.

   Quality: ?quality=high|medium|low in the address. Without it, "high" on WebGL 2 with float render targets,
   "medium" (no ambient occlusion) on touch devices, "low" (the plain renderer) otherwise. On high, if frames
   get slow, ambient occlusion is switched off and then the resolution lowered. */
(function () {
  const T = window.Tour;

  const QUAD_VS = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

  // How much of the hemisphere above each point is open, from the highest thing in each direction on screen
  // (horizon-based). Two radii: contact (skirting, cushions, legs) and broad (under tables, behind sofas).
  const AO_FS = `
    #include <packing>
    uniform sampler2D tDepth; uniform mat4 proj; uniform mat4 projInv; uniform vec2 texel; uniform float radius; uniform float near; uniform float far; uniform float phase;
    varying vec2 vUv;
    vec3 viewPos(vec2 uv) {
      vec4 v = projInv * vec4(uv * 2.0 - 1.0, texture2D(tDepth, uv).x * 2.0 - 1.0, 1.0);
      return v.xyz / v.w;
    }
    void main() {
      float d = texture2D(tDepth, vUv).x;
      if (d >= 0.9999) { gl_FragColor = vec4(1.0); return; }
      vec3 p = viewPos(vUv);
      vec3 pr = viewPos(vUv + vec2(texel.x, 0.0)), pl = viewPos(vUv - vec2(texel.x, 0.0));
      vec3 pu = viewPos(vUv + vec2(0.0, texel.y)), pd = viewPos(vUv - vec2(0.0, texel.y));
      vec3 dx = abs(pr.z - p.z) < abs(p.z - pl.z) ? pr - p : p - pl;
      vec3 dy = abs(pu.z - p.z) < abs(p.z - pd.z) ? pu - p : p - pd;
      vec3 n = normalize(cross(dx, dy)), v = normalize(-p);
      vec2 cell = mod(floor(gl_FragCoord.xy), 4.0);
      float a0 = (dot(cell, vec2(1.0, 4.0)) + 0.5) / 16.0 + phase, st = fract(dot(cell, vec2(0.62, 0.31)) + phase * 7.0);
      float scale = proj[1][1] * 0.5 / -p.z;   // screen heights per metre here
      float vis = 0.0;
      for (int s = 0; s < SLICES; s++) {
        float a = (float(s) + fract(a0)) * 3.14159265 / float(SLICES);
        vec2 dir = vec2(cos(a), sin(a));
        vec3 sd = vec3(dir, 0.0), pn = normalize(cross(sd, v)), ortho = normalize(sd - v * dot(sd, v)), nP = n - pn * dot(n, pn);
        float nl = max(length(nP), 1e-4), g = sign(dot(ortho, nP)) * acos(clamp(dot(nP, v) / nl, -1.0, 1.0));
        float h[2]; h[0] = -1.0; h[1] = -1.0;
        for (int k = 0; k < 2; k++) {
          float sg = k == 0 ? -1.0 : 1.0;
          for (int i = 0; i < STEPS; i++) {
            float q = (float(i) + st) / float(STEPS); q = q * q + 0.012;
            vec2 uv = vUv + sg * dir * vec2(texel.x / texel.y, 1.0) * q * min(radius * scale, 0.35);
            if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) break;
            vec3 w = viewPos(uv) - p; float l = length(w);
            float c = dot(w, v) / max(l, 1e-4), fall = clamp(1.0 - (l * l) / (radius * radius), 0.0, 1.0);
            c = mix(-1.0, c, l < 0.004 ? 0.0 : sqrt(fall));
            if (k == 0) h[0] = max(h[0], c); else h[1] = max(h[1], c);
          }
        }
        float h0 = -acos(clamp(h[0], -1.0, 1.0)), h1 = acos(clamp(h[1], -1.0, 1.0));
        h0 = g + max(h0 - g, -1.5707963); h1 = g + min(h1 - g, 1.5707963);
        vis += nl * 0.25 * ((-cos(2.0 * h0 - g) + cos(g) + 2.0 * h0 * sin(g)) + (-cos(2.0 * h1 - g) + cos(g) + 2.0 * h1 * sin(g)));
      }
      gl_FragColor = vec4(vec3(clamp(vis / float(SLICES), 0.0, 1.0)), 1.0);
    }`;

  // depth-aware blur, so occlusion doesn't bleed across edges
  const BLUR_FS = `
    #include <packing>
    uniform sampler2D tAO; uniform sampler2D tDepth; uniform vec2 texel; uniform float near; uniform float far;
    varying vec2 vUv;
    float lin(vec2 uv) { return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, near, far); }
    void main() {
      float z0 = lin(vUv), sum = 0.0, wsum = 0.0;
      for (int x = -2; x <= 1; x++) for (int y = -2; y <= 1; y++) {
        vec2 uv = vUv + vec2(float(x), float(y)) * texel;
        float w = 1.001 - smoothstep(0.02, 0.06, abs(lin(uv) - z0) / z0);   // even weights on a sloping surface, none across an edge
        sum += texture2D(tAO, uv).r * w; wsum += w;
      }
      gl_FragColor = vec4(vec3(sum / wsum), 1.0);
    }`;

  const COMPOSE_FS = `
    uniform sampler2D tColor; uniform sampler2D tAO; uniform float strength; varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tColor, vUv);
      float ao = texture2D(tAO, vUv).r;
      // light bounces around in a corner too, so pale surfaces darken less than dark ones and keep their colour
      vec3 al = clamp(c.rgb / (0.35 + dot(c.rgb, vec3(0.333))) * 0.75, 0.0, 0.9);
      vec3 a = 2.0404 * al - 0.3324, b = -4.7951 * al + 0.6417, k = 2.7552 * al + 0.6903;
      vec3 multi = max(vec3(ao), ((ao * a + b) * ao + k) * ao);
      float lit = smoothstep(0.9, 2.6, dot(c.rgb, vec3(0.333)));   // direct sun fills corners in
      gl_FragColor = vec4(c.rgb * mix(vec3(1.0), multi, strength * (1.0 - 0.7 * lit)), 1.0);
    }`;

  // log luminance of the frame, for metering (encoded into 8 bits: log2 from -10 to +4)
  const METER_FS = `
    uniform sampler2D tHDR; uniform vec2 texel; varying vec2 vUv;
    float lum(vec2 uv) { return max(dot(texture2D(tHDR, uv).rgb, vec3(0.2126, 0.7152, 0.0722)), 1e-4); }
    void main() {
      float l = 0.0; vec3 c = vec3(0.0);
      for (int i = 0; i < 4; i++) { vec2 uv = vUv + texel * (vec2(float(i / 2), float(i - (i / 2) * 2)) - 0.5) * 0.5; l += log2(lum(uv)); vec3 q = max(texture2D(tHDR, uv).rgb, vec3(1e-4)); c += q / (q.r + q.g + q.b); }
      gl_FragColor = vec4(clamp((l * 0.25 + 10.0) / 14.0, 0.0, 1.0), c.r * 0.25, c.b * 0.25, 1.0);   // brightness, and the share of red and blue
    }`;

  const GRADE_FS = `
    uniform sampler2D tDiffuse; uniform float exposure; uniform vec2 resolution;
    uniform float vignette; uniform float sharpness; uniform float saturation; uniform vec2 look; uniform vec3 wb;
    varying vec2 vUv;
    // The tone curve, fitted to the sample flat's own listing photographs (their spread from deep shadow to bright
    // ceiling): contrast about mid-grey, then a long soft shoulder, so windows and lamps roll off instead of clipping.
    float tone(float x) { x = 0.18 * pow(x / 0.18, look.x); return x < 0.31 ? x : 1.0 - 0.4761 / (x + 0.38); }
    vec3 film(vec3 c) {
      const vec3 W = vec3(0.2126, 0.7152, 0.0722);
      c = max(c * wb * exposure, vec3(1e-6));
      float l = dot(c, W);
      // half by channel, as film does, and half by brightness, which keeps paint and fabric their own colour
      vec3 o = mix(vec3(tone(c.r), tone(c.g), tone(c.b)), c * (tone(l) / l), 0.55);
      float m = dot(o, W), top = max(max(o.r, o.g), o.b);
      o = m + (o - m) * look.y;
      if (top > 1.0) o = m + (o - m) * clamp((1.0 - m) / max(top - m, 1e-4), 0.0, 1.0);   // very bright colours go towards white
      return clamp(o, 0.0, 1.0);
    }
    vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(0.41666)) - 0.055, step(0.0031308, c)); }
    void main() {
      vec2 dir = vUv - 0.5;
      // Restore fine contrast before AA, limiting the overshoot at bright openings.
      vec2 px = 1.0 / resolution;
      vec3 col = texture2D(tDiffuse, vUv).rgb;
      vec3 avg = (texture2D(tDiffuse, vUv + vec2(px.x, 0.)).rgb
                + texture2D(tDiffuse, vUv - vec2(px.x, 0.)).rgb
                + texture2D(tDiffuse, vUv + vec2(0., px.y)).rgb
                + texture2D(tDiffuse, vUv - vec2(0., px.y)).rgb) * 0.25;
      vec3 limit = col * 0.12;
      col = film(col + clamp((col - avg) * sharpness, -limit, limit));
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, saturation);
      // split toning: slightly warm highlights, slightly cool shadows
      col *= mix(vec3(0.99, 0.997, 1.012), vec3(1.008, 1.0, 0.988), smoothstep(0.1, 0.8, l));
      col = toSRGB(clamp(col, 0.0, 1.0));
      float asp = resolution.x / resolution.y;
      float v = 1.0 - smoothstep(0.2, 0.95, length(dir * vec2(asp, 1.0)) * 0.9);
      col *= mix(1.0, v, vignette);
      gl_FragColor = vec4(col, 1.0);
    }`;

  // running average of the frames drawn since you stopped moving
  const ACC_FS = `
    uniform sampler2D tNew; uniform sampler2D tOld; uniform float k; varying vec2 vUv;
    void main() { gl_FragColor = vec4(mix(texture2D(tOld, vUv).rgb, texture2D(tNew, vUv).rgb, k), 1.0); }`;
  // film grain goes on last, so averaging doesn't remove it; it also hides banding on plain walls
  const OUT_FS = `
    uniform sampler2D tIn; uniform float time; uniform vec2 resolution; uniform float grain; varying vec2 vUv;
    float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    void main() {
      vec3 c = texture2D(tIn, vUv).rgb; vec2 q = vUv * resolution + fract(time * 7.13) * 491.0;
      float g = hash(q) + hash(q + 17.3) - 1.0, l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      gl_FragColor = vec4(c + g * grain * (1.0 - 0.6 * l), 1.0);
    }`;

  // Surface detail for materials that have none: world-space noise that varies colour, sheen and relief a
  // little, so painted walls, fabric and timber stop reading as perfectly flat CG surfaces.
  const DETAIL_VS = [
    "#include <project_vertex>",
    `#include <project_vertex>
    vec4 dW = vec4(transformed, 1.0);
    #ifdef USE_INSTANCING
      dW = instanceMatrix * dW;
    #endif
    vDetailW = (modelMatrix * dW).xyz;`,
  ];
  const DETAIL_NOISE = `
    varying vec3 vDetailW; uniform float uDetail;
    float dHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    float dNoise(vec3 x) {
      vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(mix(dHash(i), dHash(i + vec3(1, 0, 0)), f.x), mix(dHash(i + vec3(0, 1, 0)), dHash(i + vec3(1, 1, 0)), f.x), f.y),
                 mix(mix(dHash(i + vec3(0, 0, 1)), dHash(i + vec3(1, 0, 1)), f.x), mix(dHash(i + vec3(0, 1, 1)), dHash(i + 1.0), f.x), f.y), f.z);
    }`;
  function addDetail(m) {
    if (m.userData.detail !== undefined) return;
    // scanned surfaces (surfaces.js) bring their own weave and grain, but one picture repeated across a room is
    // perfectly even: those get only the broad, room-scale variation, which also hides the repeat
    const scan = !!m.userData.surface;
    const ok = m.isMeshStandardMaterial && (scan || (!m.bumpMap && !m.normalMap)) && !m.transparent && !m.isMeshPhysicalMaterial
      && m.metalness < 0.5 && (scan || m.roughness > 0.3) && !(m.emissiveIntensity > 0.2 && m.emissive && m.emissive.getHex());
    m.userData.detail = ok;
    if (!ok) return;
    const amt = scan ? 1 : Math.min(1, (m.roughness - 0.3) / 0.6);
    const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey ? m.customProgramCacheKey() : "";
    m.onBeforeCompile = (sh, r) => {
      if (prev) prev(sh, r);
      sh.uniforms.uDetail = { value: amt };
      sh.vertexShader = "varying vec3 vDetailW;\n" + sh.vertexShader.replace(DETAIL_VS[0], DETAIL_VS[1]);
      sh.fragmentShader = DETAIL_NOISE + "\n" + sh.fragmentShader
        .replace("#include <map_fragment>", `#include <map_fragment>
          float dBroad = dNoise(vDetailW * 1.7) * 0.6 + dNoise(vDetailW * 4.3) * 0.4;
          float dPx = length(fwidth(vDetailW));   // metres per pixel: fade detail the screen can't resolve
          float dFine = mix(0.5, dNoise(vDetailW * 60.0), 1.0 - smoothstep(0.004, 0.012, dPx));
          float dWide = dNoise(vDetailW * 0.55 + 7.3);   // metres across: uneven fading, wear and cleaning
          diffuseColor.rgb *= 1.0 + ((dBroad - 0.5) * ${scan ? "0.08" : "0.035"} + (dWide - 0.5) * ${scan ? "0.1" : "0.03"} + (dFine - 0.5) * ${scan ? "0.0" : "0.03"}) * uDetail;`)
        .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
          roughnessFactor = clamp(roughnessFactor * (1.0 + ((dBroad - 0.5) * 0.25 + (dWide - 0.5) * 0.2) * uDetail), 0.04, 1.0);`);
      if (!scan) sh.fragmentShader = sh.fragmentShader
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
          {
            float dHgt = (dNoise(vDetailW * 140.0) + dNoise(vDetailW * 330.0) * 0.5) * 0.0007 * uDetail * (1.0 - smoothstep(0.0015, 0.005, dPx));
            vec3 dSx = dFdx(-vViewPosition), dSy = dFdy(-vViewPosition);
            vec3 dR1 = cross(dSy, normal), dR2 = cross(normal, dSx);
            float dDet = dot(dSx, dR1);
            vec3 dGrad = sign(dDet) * (dFdx(dHgt) * dR1 + dFdy(dHgt) * dR2);
            normal = normalize(abs(dDet) * normal - dGrad);
          }`);
    };
    m.customProgramCacheKey = () => (scan ? "detailS|" : "detail|") + prevKey;   // materials with different hooks must not share a program
    m.needsUpdate = true;
  }

  T.Realism = {
    create({ THREE, renderer, scene, camera }) {
      const gl = renderer.getContext();
      const params = new URLSearchParams(location.search);
      const coarse = window.matchMedia("(pointer: coarse)").matches;
      const floatOK = renderer.capabilities.isWebGL2 && !!gl.getExtension("EXT_color_buffer_float");
      const libsOK = !!(THREE.UnrealBloomPass && THREE.SMAAPass && THREE.FullScreenQuad);
      let tier = params.get("quality");
      if (!/^(high|medium|low)$/.test(tier || "")) tier = !floatOK || !libsOK ? "low" : coarse ? "medium" : "high";
      if (tier !== "low" && (!floatOK || !libsOK)) tier = "low";
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const api = {
        tier, reduceMotion, hdr: tier !== "low",
        render() { renderer.render(scene, camera); },
        setSize() {},
        probe() {},
        update() {},
        dispose() {},
        detail() {},
      };
      if (tier === "low") return api;

      renderer.toneMapping = THREE.NoToneMapping;   // tone mapping happens in the grade pass, after bloom
      const exposure = renderer.toneMappingExposure * 1.24;   // where the tone curve puts mid-grey

      const hf = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
      const sceneRT = new THREE.WebGLRenderTarget(1, 1, Object.assign({ depthBuffer: true }, hf));
      sceneRT.depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
      sceneRT.depthTexture.format = THREE.DepthFormat;
      const hdrRT = new THREE.WebGLRenderTarget(1, 1, Object.assign({ depthBuffer: false }, hf));
      const ldrRT = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
      const aoRT = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
      const aoBlurRT = aoRT.clone();

      const aoMat = new THREE.ShaderMaterial({
        defines: { SLICES: 2, STEPS: 5 },
        uniforms: {
          tDepth: { value: sceneRT.depthTexture }, proj: { value: new THREE.Matrix4() }, projInv: { value: new THREE.Matrix4() },
          texel: { value: new THREE.Vector2() }, radius: { value: 0.55 }, near: { value: camera.near }, far: { value: camera.far }, phase: { value: 0 },
        },
        vertexShader: QUAD_VS, fragmentShader: AO_FS, depthWrite: false, depthTest: false,
      });
      const blurMat = new THREE.ShaderMaterial({
        uniforms: { tAO: { value: aoRT.texture }, tDepth: { value: sceneRT.depthTexture }, texel: { value: new THREE.Vector2() }, near: { value: camera.near }, far: { value: camera.far } },
        vertexShader: QUAD_VS, fragmentShader: BLUR_FS, depthWrite: false, depthTest: false,
      });
      const composeMat = new THREE.ShaderMaterial({
        uniforms: { tColor: { value: sceneRT.texture }, tAO: { value: aoBlurRT.texture }, strength: { value: 0.85 } },
        vertexShader: QUAD_VS, fragmentShader: COMPOSE_FS, depthWrite: false, depthTest: false,
      });
      const gradeMat = new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: hdrRT.texture }, exposure: { value: exposure }, resolution: { value: new THREE.Vector2(1, 1) },
          vignette: { value: 0.14 }, sharpness: { value: 0.35 }, saturation: { value: 1.0 }, look: { value: new THREE.Vector2(1.53, 0.96) }, wb: { value: new THREE.Vector3(1, 1, 1) },
        },
        vertexShader: QUAD_VS, fragmentShader: GRADE_FS, depthWrite: false, depthTest: false,
      });
      // Auto exposure, like a camera's centre-weighted meter: a dim box room is brightened, a sunlit room or a
      // view out of the window stopped down, and the change eases in over about a second, as eyes adjust.
      const MW = 32, MH = 20, meterRT = new THREE.WebGLRenderTarget(MW, MH, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
      const meterMat = new THREE.ShaderMaterial({ uniforms: { tHDR: { value: null }, texel: { value: new THREE.Vector2(1 / MW, 1 / MH) } }, vertexShader: QUAD_VS, fragmentShader: METER_FS, depthWrite: false, depthTest: false });
      const meterPx = new Uint8Array(MW * MH * 4), meterW = new Float32Array(MW * MH);
      let meterSum = 0;
      for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
        const dx = (x + 0.5) / MW - 0.5, dy = (y + 0.5) / MH - 0.5, k = Math.max(0.15, 1 - 2.2 * (dx * dx + dy * dy));
        meterW[y * MW + x] = k; meterSum += k;
      }
      const KEY = 0.265, EV_LO = 0.35, EV_HI = 3.2;   // mid-grey the meter aims for; how far it may push either way
      const BASE = 1.53, RANGE = 3.0; let contrast = BASE, contrastWant = BASE, meterRange = 0;
      let adapt = 1, meterTarget = 1, lastT = null, meterN = 0, meterLog = null;
      // white balance, also as a camera does it: a room lit by warm lamps is corrected most of the way to neutral
      const wbNow = new THREE.Vector3(1, 1, 1), wbWant = new THREE.Vector3(1, 1, 1), WB = 0.58;
      const meter = (hdr, t) => {
        if (!(meterN++ % 4)) {
          meterMat.uniforms.tHDR.value = hdr.texture;
          pass(meterMat, meterRT);
          renderer.readRenderTargetPixels(meterRT, 0, 0, MW, MH, meterPx);
          let acc = 0, wr = 0, wb = 0, wn = 0; const seen = [];
          for (let i = 0; i < MW * MH; i++) {
            const L = (meterPx[i * 4] / 255) * 14 - 10; acc += L * meterW[i]; seen.push(L);
            const r = meterPx[i * 4 + 1] / 255, bl = meterPx[i * 4 + 2] / 255, near = Math.max(0, 1 - Math.hypot(r - 0.38, bl - 0.28) * 3.4) * Math.min(1.5, Math.max(0, L - (meterLog === null ? -3 : meterLog) + 0.3)) * (L < 1.6 ? 1 : 0);   // judged on pale surfaces, not the floor, strong colours or the windows
            wr += r * near; wb += bl * near; wn += near;
          }
          if (wn > 20) {
            const r = wr / wn, bl = wb / wn, g = 1 - r - bl, k = (v) => Math.min(1.6, Math.max(0.65, Math.pow(g / Math.max(v, 0.05), WB)));
            wbWant.set(k(r), 1, k(bl)); wbWant.multiplyScalar(1 / (0.2126 * wbWant.x + 0.7152 + 0.0722 * wbWant.z));
          }
          meterLog = acc / meterSum;
          // contrast, set as a photographer would at the desk: a room of pale walls and furniture has little range of its own,
          // so it gets more, until its shadows sit where they do in listing photographs
          seen.sort((a, b) => a - b); const range = seen[Math.floor(seen.length * 0.55)] - seen[Math.floor(seen.length * 0.1)];
          contrastWant = Math.min(2.2, Math.max(1.5, RANGE / Math.max(0.6, range)));
          // turning the contrast up must not make the middle brighter: aim lower so it lands in the same place
          const mid = 0.18 * Math.pow((0.18 * Math.pow(KEY / 0.18, BASE)) / 0.18, 1 / contrastWant); meterRange = range;
          meterTarget = Math.min(EV_HI, Math.max(EV_LO, mid / Math.pow(2, meterLog)));
        }
        const dt = lastT === null ? 10 : Math.min(1, Math.max(0, t - lastT));
        lastT = t;
        adapt += (meterTarget - adapt) * (1 - Math.exp(-dt * (meterTarget < adapt ? 2.5 : 1.4)));
        gradeMat.uniforms.exposure.value = exposure * (autoExposure ? adapt : 1);
        contrast += (contrastWant - contrast) * (lastT === null ? 1 : 1 - Math.exp(-dt * 1.6)); gradeMat.uniforms.look.value.x = autoExposure ? contrast : BASE;
        wbNow.lerp(wbWant, lastT === null ? 1 : 1 - Math.exp(-dt * 1.6)); gradeMat.uniforms.wb.value.copy(autoExposure ? wbNow : ONE);
      };
      api.meter = () => ({ log2: meterLog, target: meterTarget, adapt, range: meterRange, contrast });
      const quad = new THREE.FullScreenQuad(aoMat);
      const bloom = new THREE.UnrealBloomPass(new THREE.Vector2(256, 256), 0.16, 0.5, 1.8);
      const smaa = new THREE.SMAAPass(1, 1);
      const flt = { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false };
      let accA = new THREE.WebGLRenderTarget(1, 1, flt), accB = accA.clone();
      const aaRT = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
      const accMat = new THREE.ShaderMaterial({ uniforms: { tNew: { value: ldrRT.texture }, tOld: { value: null }, k: { value: 1 } }, vertexShader: QUAD_VS, fragmentShader: ACC_FS, depthWrite: false, depthTest: false });
      const outMat = new THREE.ShaderMaterial({ uniforms: { tIn: { value: aaRT.texture }, time: { value: 0 }, resolution: { value: new THREE.Vector2(1, 1) }, grain: { value: 0.011 } }, vertexShader: QUAD_VS, fragmentShader: OUT_FS, depthWrite: false, depthTest: false });

      let ao = tier === "high", w = 1, h = 1;
      const autoExposure = params.get("ae") !== "0", ONE = new THREE.Vector3(1, 1, 1);
      const pass = (mat, target) => { quad.material = mat; renderer.setRenderTarget(target); quad.render(renderer); };

      api.setAO = (on) => { ao = on; };
      api.grade = gradeMat.uniforms; api.bloom = bloom; api.aoUniforms = composeMat.uniforms;
      api.setSize = (cw, ch) => {
        const pr = renderer.getPixelRatio();
        w = Math.max(1, Math.round(cw * pr)); h = Math.max(1, Math.round(ch * pr));
        sceneRT.setSize(w, h); hdrRT.setSize(w, h); ldrRT.setSize(w, h); aaRT.setSize(w, h); accA.setSize(w, h); accB.setSize(w, h); held = 0;
        aoRT.setSize(w, h); aoBlurRT.setSize(w, h);
        aoMat.uniforms.texel.value.set(1 / w, 1 / h);
        blurMat.uniforms.texel.value.set(1 / w, 1 / h);
        gradeMat.uniforms.resolution.value.set(w, h); outMat.uniforms.resolution.value.set(w, h);
        bloom.setSize(w, h); smaa.setSize(w, h);
      };
      // still: how many frames this same view has been held for (0 while anything moves). Offsets follow a
      // low-discrepancy sequence, so any number of frames is evenly spread over the pixel.
      const MAX = coarse ? 24 : 64;
      let held = 0;
      api.held = () => held; api.reset = () => { held = 0; }; api.maxHeld = MAX;
      const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
      api.halton = halton;
      api.render = (time = performance.now() / 1000, still = false) => {
        if (!still) held = 0;
        if (!(still && held >= MAX)) {
          const n = held + 1;
          if (still) camera.setViewOffset(w, h, halton(n, 2) - 0.5, halton(n, 3) - 0.5, w, h);
          aoMat.uniforms.phase.value = still ? halton(n, 5) : 0;
          renderer.setRenderTarget(sceneRT);
          renderer.render(scene, camera);
          let hdr = sceneRT;
          if (ao) {
            aoMat.uniforms.proj.value.copy(camera.projectionMatrix);
            aoMat.uniforms.projInv.value.copy(camera.projectionMatrixInverse);
            pass(aoMat, aoRT);
            pass(blurMat, aoBlurRT);
            pass(composeMat, hdrRT);
            hdr = hdrRT;
          }
          if (still) camera.clearViewOffset();
          // the meter settles before frames are averaged, then holds, as a camera locks its exposure
          const steady = Math.abs(meterTarget - adapt) < 0.02 * adapt && meterLog !== null;
          if (!(still && held)) meter(hdr, time);
          bloom.render(renderer, null, hdr, 0, false);
          gradeMat.uniforms.tDiffuse.value = hdr.texture;
          pass(gradeMat, ldrRT);
          if (still && steady) {
            accMat.uniforms.tOld.value = accA.texture; accMat.uniforms.k.value = 1 / n;
            pass(accMat, accB); [accA, accB] = [accB, accA]; held = n;
          }
          if (held < 6) smaa.render(renderer, aaRT, ldrRT);   // until enough frames are in, the usual edge smoothing
        }
        outMat.uniforms.tIn.value = held < 6 ? aaRT.texture : accA.texture;
        outMat.uniforms.time.value = reduceMotion || held ? 0 : time;
        pass(outMat, null);
        renderer.setRenderTarget(null);
      };

      // ---- Reflection probe: the room as seen from where you stand, for reflections and fill light ----
      const cubeRT = new THREE.WebGLCubeRenderTarget(coarse ? 128 : 256, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, generateMipmaps: false });
      const cubeCam = new THREE.CubeCamera(0.05, 400, cubeRT);
      const pmrem = new THREE.PMREMGenerator(renderer);
      let probeTex = null;
      // the probe sees the room's real (bright, window-lit) light, which a studio map underplays, so it is
      // weighted down to keep floors and lacquer from looking milky
      const ENV_K = () => (api.gi && api.gi.ready ? 1 : 0.45);   // (with baked light the balance is already right)
      api.probe = (pos, passes = 1) => {
        api.detail(scene);
        scene.traverse((o) => [].concat(o.material || []).forEach((m) => {
          if (m.envMapIntensity === undefined) return;
          if (m.userData.envBase === undefined) m.userData.envBase = m.envMapIntensity;
          m.envMapIntensity = m.userData.envBase * ENV_K();
        }));
        cubeCam.position.copy(pos);
        for (let i = 0; i < passes; i++) {
          cubeCam.update(renderer, scene);
          const next = pmrem.fromCubemap(cubeRT.texture).texture;
          scene.environment = next;
          if (probeTex) probeTex.dispose();
          probeTex = next;
        }
        held = 0;
      };

      api.detail = params.get("detail") === "0" ? () => {} : (root) => root.traverse((o) => { if (o.isMesh) [].concat(o.material || []).forEach((m) => { addDetail(m); if (api.gi) api.gi.patch(m); }); });

      api.dispose = () => {
        [sceneRT, hdrRT, ldrRT, aoRT, aoBlurRT, cubeRT, meterRT, accA, accB, aaRT].forEach((rt) => rt.dispose());
        sceneRT.depthTexture.dispose();
        [aoMat, blurMat, composeMat, gradeMat, meterMat, accMat, outMat].forEach((m) => m.dispose());
        quad.dispose(); bloom.dispose(); pmrem.dispose();
        [smaa.edgesRT, smaa.weightsRT, smaa.areaTexture, smaa.searchTexture].forEach((x) => x.dispose());
        if (probeTex) probeTex.dispose();
      };

      // ---- Adaptive quality: drop ambient occlusion, then resolution, if frames are slow ----
      let acc = 0, frames = 0, step = 0;
      api.update = (dt, onResize) => {
        if (params.get("quality")) return;
        acc += dt; frames++;
        if (acc < 2.5) return;
        const ms = (acc / frames) * 1000;
        acc = 0; frames = 0;
        if (ms < 26 || step > 1) return;
        if (step === 0 && ao) { ao = false; console.info("3D walk: frames are slow, ambient occlusion off"); }
        else if (renderer.getPixelRatio() > 1) { renderer.setPixelRatio(1); if (onResize) onResize(); console.info("3D walk: frames are slow, resolution lowered"); step = 2; return; }
        step++;
      };
      return api;
    },
  };
})();
