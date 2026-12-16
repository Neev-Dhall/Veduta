/* Camera-like rendering for the 3D walk: the scene is drawn in linear HDR, then gets screen-space ambient
   occlusion, bloom, filmic tone mapping with a light grade, vignette, grain and SMAA. Each room also gets a
   reflection probe (a cube map taken where you stand), so glossy floors, glass and metal reflect the room
   they are in, and its light colours the room's fill light.

   Quality: ?quality=high|medium|low in the address. Without it, "high" on WebGL 2 with float render targets,
   "medium" (no ambient occlusion) on touch devices, "low" (the plain renderer) otherwise. On high, if frames
   get slow, ambient occlusion is switched off and then the resolution lowered. */
(function () {
  const T = window.Tour;

  const QUAD_VS = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

  const AO_FS = `
    #include <packing>
    uniform sampler2D tDepth; uniform mat4 proj; uniform mat4 projInv; uniform vec2 texel;
    uniform vec3 kernel[KERNEL]; uniform float radius; uniform float near; uniform float far;
    varying vec2 vUv;
    vec3 viewPos(vec2 uv) {
      float d = texture2D(tDepth, uv).x;
      vec4 v = projInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
      return v.xyz / v.w;
    }
    void main() {
      float d = texture2D(tDepth, vUv).x;
      if (d >= 0.9999) { gl_FragColor = vec4(1.0); return; }
      vec3 p = viewPos(vUv);
      // normal from the neighbour on whichever side is nearer in depth (keeps edges clean)
      vec3 pr = viewPos(vUv + vec2(texel.x, 0.0)), pl = viewPos(vUv - vec2(texel.x, 0.0));
      vec3 pu = viewPos(vUv + vec2(0.0, texel.y)), pd = viewPos(vUv - vec2(0.0, texel.y));
      vec3 dx = abs(pr.z - p.z) < abs(p.z - pl.z) ? pr - p : p - pl;
      vec3 dy = abs(pu.z - p.z) < abs(p.z - pd.z) ? pu - p : p - pd;
      vec3 n = normalize(cross(dx, dy));
      // 16 rotations tiled over 4x4 pixels; the 4x4 blur that follows averages them all, leaving no pattern
      vec2 cell = mod(floor(gl_FragCoord.xy), 4.0);
      float a = (dot(cell, vec2(1.0, 4.0)) + 0.5) * 0.39269908;
      vec3 rnd = vec3(cos(a), sin(a), 0.0);
      vec3 t = normalize(rnd - n * dot(rnd, n)), b = cross(n, t);
      mat3 tbn = mat3(t, b, n);
      float occ = 0.0;
      for (int i = 0; i < KERNEL; i++) {
        vec3 s = p + tbn * kernel[i] * radius;
        vec4 c = proj * vec4(s, 1.0);
        vec2 suv = c.xy / c.w * 0.5 + 0.5;
        if (suv.x < 0.0 || suv.y < 0.0 || suv.x > 1.0 || suv.y > 1.0) continue;
        float sz = viewPos(suv).z;
        float range = smoothstep(0.0, 1.0, radius / abs(p.z - sz));
        occ += (sz >= s.z + 0.025 + 0.004 * abs(p.z) ? 1.0 : 0.0) * range;
      }
      float ao = 1.0 - occ / float(KERNEL);
      gl_FragColor = vec4(vec3(ao), 1.0);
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
        float w = 1.0 / (1e-3 + abs(lin(uv) - z0) * 12.0 / z0);
        sum += texture2D(tAO, uv).r * w; wsum += w;
      }
      gl_FragColor = vec4(vec3(sum / wsum), 1.0);
    }`;

  const COMPOSE_FS = `
    uniform sampler2D tColor; uniform sampler2D tAO; uniform float strength; varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tColor, vUv);
      float ao = texture2D(tAO, vUv).r;
      gl_FragColor = vec4(c.rgb * mix(1.0, ao, strength), 1.0);
    }`;

  // log luminance of the frame, for metering (encoded into 8 bits: log2 from -10 to +4)
  const METER_FS = `
    uniform sampler2D tHDR; uniform vec2 texel; varying vec2 vUv;
    float lum(vec2 uv) { return max(dot(texture2D(tHDR, uv).rgb, vec3(0.2126, 0.7152, 0.0722)), 1e-4); }
    void main() {
      float l = 0.0;
      for (int i = 0; i < 4; i++) l += log2(lum(vUv + texel * (vec2(float(i / 2), float(i - (i / 2) * 2)) - 0.5) * 0.5));
      gl_FragColor = vec4(clamp((l * 0.25 + 10.0) / 14.0, 0.0, 1.0), 0.0, 0.0, 1.0);
    }`;

  const GRADE_FS = `
    uniform sampler2D tDiffuse; uniform float exposure; uniform float time; uniform vec2 resolution;
    uniform float vignette; uniform float grain; uniform float sharpness; uniform float saturation;
    varying vec2 vUv;
    vec3 RRTAndODTFit(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
    vec3 aces(vec3 color) {
      const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      color *= exposure / 0.6;
      color = outM * RRTAndODTFit(inM * color);
      return clamp(color, 0.0, 1.0);
    }
    vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(0.41666)) - 0.055, step(0.0031308, c)); }
    float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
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
      col = aces(col + clamp((col - avg) * sharpness, -limit, limit));
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, saturation);
      // split toning: slightly warm highlights, slightly cool shadows
      col *= mix(vec3(0.985, 0.995, 1.02), vec3(1.02, 1.0, 0.97), smoothstep(0.1, 0.8, l));
      col = toSRGB(clamp(col, 0.0, 1.0));
      // gentle S-curve
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.18);
      float asp = resolution.x / resolution.y;
      float v = 1.0 - smoothstep(0.2, 0.95, length(dir * vec2(asp, 1.0)) * 0.9);
      col *= mix(1.0, v, vignette);
      float g = hash(vUv * resolution + fract(time * 7.13) * 491.0) - 0.5;
      col += g * grain * (1.0 - 0.6 * l);
      gl_FragColor = vec4(col, 1.0);
    }`;

  function kernel(n) {
    const out = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) {
      let x, y, z, l;
      do { x = rnd() * 2 - 1; y = rnd() * 2 - 1; z = rnd(); l = Math.hypot(x, y, z); } while (l > 1 || l < 0.1 || z < 0.15);
      let s = i / n; s = 0.1 + 0.9 * s * s;
      out.push(x / l * s, y / l * s, z / l * s);
    }
    return out;
  }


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
    const ok = m.isMeshStandardMaterial && !m.bumpMap && !m.normalMap && !m.transparent && !m.isMeshPhysicalMaterial
      && m.metalness < 0.5 && m.roughness > 0.3 && !(m.emissiveIntensity > 0.2 && m.emissive && m.emissive.getHex());
    m.userData.detail = ok;
    if (!ok) return;
    const amt = Math.min(1, (m.roughness - 0.3) / 0.6);
    const prev = m.onBeforeCompile;
    m.onBeforeCompile = (sh, r) => {
      if (prev) prev(sh, r);
      sh.uniforms.uDetail = { value: amt };
      sh.vertexShader = "varying vec3 vDetailW;\n" + sh.vertexShader.replace(DETAIL_VS[0], DETAIL_VS[1]);
      sh.fragmentShader = DETAIL_NOISE + "\n" + sh.fragmentShader
        .replace("#include <map_fragment>", `#include <map_fragment>
          float dBroad = dNoise(vDetailW * 1.7) * 0.6 + dNoise(vDetailW * 4.3) * 0.4;
          float dPx = length(fwidth(vDetailW));   // metres per pixel: fade detail the screen can't resolve
          float dFine = mix(0.5, dNoise(vDetailW * 60.0), 1.0 - smoothstep(0.004, 0.012, dPx));
          diffuseColor.rgb *= 1.0 + ((dBroad - 0.5) * 0.09 + (dFine - 0.5) * 0.05) * uDetail;`)
        .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
          roughnessFactor = clamp(roughnessFactor * (1.0 + (dBroad - 0.5) * 0.25 * uDetail), 0.04, 1.0);`)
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
      const exposure = renderer.toneMappingExposure * 1.2;   // ambient occlusion takes light out; give it back

      const hf = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
      const sceneRT = new THREE.WebGLRenderTarget(1, 1, Object.assign({ depthBuffer: true }, hf));
      sceneRT.depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
      sceneRT.depthTexture.format = THREE.DepthFormat;
      const hdrRT = new THREE.WebGLRenderTarget(1, 1, Object.assign({ depthBuffer: false }, hf));
      const ldrRT = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
      const aoRT = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
      const aoBlurRT = aoRT.clone();

      const N = 14;
      const aoMat = new THREE.ShaderMaterial({
        defines: { KERNEL: N },
        uniforms: {
          tDepth: { value: sceneRT.depthTexture }, proj: { value: new THREE.Matrix4() }, projInv: { value: new THREE.Matrix4() },
          texel: { value: new THREE.Vector2() }, radius: { value: 0.32 }, near: { value: camera.near }, far: { value: camera.far },
          kernel: { value: (() => { const k = kernel(N), v = []; for (let i = 0; i < N; i++) v.push(new THREE.Vector3(k[i * 3], k[i * 3 + 1], k[i * 3 + 2])); return v; })() },
        },
        vertexShader: QUAD_VS, fragmentShader: AO_FS, depthWrite: false, depthTest: false,
      });
      const blurMat = new THREE.ShaderMaterial({
        uniforms: { tAO: { value: aoRT.texture }, tDepth: { value: sceneRT.depthTexture }, texel: { value: new THREE.Vector2() }, near: { value: camera.near }, far: { value: camera.far } },
        vertexShader: QUAD_VS, fragmentShader: BLUR_FS, depthWrite: false, depthTest: false,
      });
      const composeMat = new THREE.ShaderMaterial({
        uniforms: { tColor: { value: sceneRT.texture }, tAO: { value: aoBlurRT.texture }, strength: { value: 0.8 } },
        vertexShader: QUAD_VS, fragmentShader: COMPOSE_FS, depthWrite: false, depthTest: false,
      });
      const gradeMat = new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: hdrRT.texture }, exposure: { value: exposure }, time: { value: 0 }, resolution: { value: new THREE.Vector2(1, 1) },
          vignette: { value: 0.16 }, grain: { value: 0.009 }, sharpness: { value: 0.48 }, saturation: { value: 1.04 },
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
      const KEY = 0.28, EV_LO = 0.6, EV_HI = 1.6;   // mid-grey the meter aims for; how far it may push either way
      let adapt = 1, meterTarget = 1, lastT = null, meterN = 0, meterLog = null;
      const meter = (hdr, t) => {
        if (!(meterN++ % 4)) {
          meterMat.uniforms.tHDR.value = hdr.texture;
          pass(meterMat, meterRT);
          renderer.readRenderTargetPixels(meterRT, 0, 0, MW, MH, meterPx);
          let acc = 0;
          for (let i = 0; i < MW * MH; i++) acc += ((meterPx[i * 4] / 255) * 14 - 10) * meterW[i];
          meterLog = acc / meterSum;
          meterTarget = Math.min(EV_HI, Math.max(EV_LO, KEY / Math.pow(2, meterLog)));
        }
        const dt = lastT === null ? 10 : Math.min(1, Math.max(0, t - lastT));
        lastT = t;
        adapt += (meterTarget - adapt) * (1 - Math.exp(-dt * (meterTarget < adapt ? 2.5 : 1.4)));
        gradeMat.uniforms.exposure.value = exposure * (autoExposure ? adapt : 1);
      };
      api.meter = () => ({ log2: meterLog, target: meterTarget, adapt });
      const quad = new THREE.FullScreenQuad(aoMat);
      const bloom = new THREE.UnrealBloomPass(new THREE.Vector2(256, 256), 0.29, 0.42, 1.6);
      const smaa = new THREE.SMAAPass(1, 1);
      smaa.renderToScreen = true;

      let ao = tier === "high", w = 1, h = 1;
      const autoExposure = params.get("ae") !== "0";
      const pass = (mat, target) => { quad.material = mat; renderer.setRenderTarget(target); quad.render(renderer); };

      api.setAO = (on) => { ao = on; };
      api.grade = gradeMat.uniforms; api.bloom = bloom; api.aoUniforms = composeMat.uniforms;
      api.setSize = (cw, ch) => {
        const pr = renderer.getPixelRatio();
        w = Math.max(1, Math.round(cw * pr)); h = Math.max(1, Math.round(ch * pr));
        sceneRT.setSize(w, h); hdrRT.setSize(w, h); ldrRT.setSize(w, h);
        aoRT.setSize(w, h); aoBlurRT.setSize(w, h);
        aoMat.uniforms.texel.value.set(1 / w, 1 / h);
        blurMat.uniforms.texel.value.set(1 / w, 1 / h);
        gradeMat.uniforms.resolution.value.set(w, h);
        bloom.setSize(w, h); smaa.setSize(w, h);
      };
      api.render = (time = performance.now() / 1000) => {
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
        meter(hdr, time);
        bloom.render(renderer, null, hdr, 0, false);
        gradeMat.uniforms.tDiffuse.value = hdr.texture;
        gradeMat.uniforms.time.value = reduceMotion ? 0 : time;
        pass(gradeMat, ldrRT);
        smaa.render(renderer, null, ldrRT);
        renderer.setRenderTarget(null);
      };

      // ---- Reflection probe: the room as seen from where you stand, for reflections and fill light ----
      const cubeRT = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, generateMipmaps: false });
      const cubeCam = new THREE.CubeCamera(0.05, 400, cubeRT);
      const pmrem = new THREE.PMREMGenerator(renderer);
      let probeTex = null;
      // the probe sees the room's real (bright, window-lit) light, which a studio map underplays, so it is
      // weighted down to keep floors and lacquer from looking milky
      const ENV_K = 0.45;
      api.probe = (pos, passes = 1) => {
        api.detail(scene);
        scene.traverse((o) => [].concat(o.material || []).forEach((m) => {
          if (m.envMapIntensity === undefined) return;
          if (m.userData.envBase === undefined) m.userData.envBase = m.envMapIntensity;
          m.envMapIntensity = m.userData.envBase * ENV_K;
        }));
        cubeCam.position.copy(pos);
        for (let i = 0; i < passes; i++) {
          cubeCam.update(renderer, scene);
          const next = pmrem.fromCubemap(cubeRT.texture).texture;
          scene.environment = next;
          if (probeTex) probeTex.dispose();
          probeTex = next;
        }
      };

      api.detail = params.get("detail") === "0" ? () => {} : (root) => root.traverse((o) => { if (o.isMesh) [].concat(o.material || []).forEach(addDetail); });

      api.dispose = () => {
        [sceneRT, hdrRT, ldrRT, aoRT, aoBlurRT, cubeRT, meterRT].forEach((rt) => rt.dispose());
        sceneRT.depthTexture.dispose();
        [aoMat, blurMat, composeMat, gradeMat, meterMat].forEach((m) => m.dispose());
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
