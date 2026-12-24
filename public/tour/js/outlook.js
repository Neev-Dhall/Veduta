/* The view out of the windows in the 3D walk, from Google Street View, seen from the flat's real height.
   Street View is photographed about 2.5 m above the road. Hung round the flat as a backdrop it would put every flat
   at street level, so instead the photographs are projected, from the spot they were taken, onto the streets and
   buildings around the property (outside.js, with real outlines and heights from building.js). Looking out from the
   seventh floor you then look down on the street and across at upper storeys, with the right parallax as you walk.
   Whatever the camera couldn't see from the road (roofs, backs of buildings) keeps its drawn surface. If the map
   data isn't available the photographs go onto the ground and a ring 45 m away, which still gets the height right.

   Where it looks, in order: property.outlook {lat, lng} or {address}, then property.location {lat, lng},
   then property.streetAddress (geocoded). property.north is the compass bearing of "up" on the floor plan
   in degrees; without it the plan is squared up with the building's outline.

   Needs the Maps key (config.js, or VITE_GOOGLE_MAPS_KEY on the Veduta website) with the Maps JavaScript API,
   Street View Static API and Geocoding API enabled. With no key, no coverage, or any failure, the drawn
   buildings stay. Google's terms need the imagery credited, so a "Google Street View" note shows while it's used. */
(function () {
  const T = window.Tour;
  const FACES = [[0, 0], [90, 0], [180, 0], [270, 0], [0, 90], [0, -90]];   // [heading, pitch]
  const CAMERA = 2.5;                                                         // metres above the road the car's camera sits

  // Street View's six pictures in one 3 x 2 sheet, looked up by direction (east, north, up) from where it was taken
  const PARS = `
    uniform sampler2D svSheet; uniform samplerCube svNear; uniform vec3 svFrom; uniform vec2 svTurn; uniform float svOn; uniform float svBlind; uniform float svSky; uniform float svGain;
    vec3 svLook(vec3 d) {
      vec3 w = vec3(d.x * svTurn.x - d.z * svTurn.y, -d.x * svTurn.y - d.z * svTurn.x, d.y), a = abs(w); vec2 uv; vec2 cell;
      if (a.z >= a.x && a.z >= a.y) { uv = w.z > 0.0 ? vec2(w.x, -w.y) / a.z : vec2(w.x, w.y) / a.z; cell = w.z > 0.0 ? vec2(1.0, 0.0) : vec2(2.0, 0.0); }
      else if (a.y >= a.x) { uv = vec2(w.y > 0.0 ? w.x : -w.x, w.z) / a.y; cell = w.y > 0.0 ? vec2(0.0, 1.0) : vec2(2.0, 1.0); }
      else { uv = vec2(w.x > 0.0 ? -w.y : w.y, w.z) / a.x; cell = w.x > 0.0 ? vec2(1.0, 1.0) : vec2(0.0, 0.0); }
      uv = clamp(uv * 0.5 + 0.5, 0.002, 0.998);
      vec3 c = texture2D(svSheet, (cell + uv) / vec2(3.0, 2.0)).rgb;
      return pow(c, vec3(2.2)) * svGain;
    }
    // 1 where the camera could see this point: nothing nearer in that direction, and facing it
    float svSees(vec3 p, vec3 n) {
      vec3 d = p - svFrom; float l = length(d);
      float open = 1.0 - smoothstep(1.02, 1.07, (l - 0.6) * textureCube(svNear, d).r);
      return svOn * mix(open * smoothstep(0.05, 0.14, dot(n, -d / l)), 1.0, svBlind);   // seen too edge-on, a pixel smears for metres
    }`;
  const CELLS = [[0, 1], [1, 1], [2, 1], [0, 0], [1, 0], [2, 0]];   // where FACES go in the sheet

  const readKey = () => {
    const cfg = window.TOUR_CONFIG || {};
    const k = ((T.embedConfig && T.embedConfig.mapsKey) || cfg.MAPS_API_KEY || cfg.googleMapsApiKey || "").trim();
    return k && !/^YOUR_|^REPLACE/i.test(k) ? k : null;
  };
  const whenExterior = () => new Promise((resolve) => {
    if (window.TourExterior) return resolve(window.TourExterior);
    let tries = 0;
    const t = setInterval(() => { if (window.TourExterior || ++tries > 100) { clearInterval(t); resolve(window.TourExterior || null); } }, 50);
  });
  const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]);
  const plain = (ll) => (ll ? (typeof ll.lat === "function" ? { lat: ll.lat(), lng: ll.lng() } : { lat: ll.lat, lng: ll.lng }) : null);
  const num = (v) => typeof v === "number" && isFinite(v);

  function geocode(libs, address) {
    return withTimeout(new Promise((resolve, reject) => {
      new libs.Geocoder().geocode({ address }, (res, status) => (status === "OK" && res && res[0] ? resolve(plain(res[0].geometry.location)) : reject(new Error("geocode-" + status))));
    }), 10000, "geocode-timeout");
  }
  function nearestPano(libs, location, radius) {
    const req = { location, radius };
    if (libs.StreetViewPreference) req.preference = libs.StreetViewPreference.NEAREST;
    if (libs.StreetViewSource) req.sources = [libs.StreetViewSource.OUTDOOR];
    return withTimeout(new Promise((resolve, reject) => {
      new libs.StreetViewService().getPanorama(req, (data, status) => {
        const ok = libs.StreetViewStatus ? libs.StreetViewStatus.OK : "OK";
        if (status === ok && data && data.location) resolve(data); else reject(new Error("no-coverage"));
      });
    }), 10000, "coverage-timeout");
  }
  async function locate(P, key) {
    const X = await whenExterior();
    if (!X || !X.loadMaps) throw new Error("maps-module-missing");
    const libs = await X.loadMaps(key);
    const o = P.outlook || {}, loc = P.location || {};
    let where = num(o.lat) && num(o.lng) ? { lat: o.lat, lng: o.lng } : num(loc.lat) && num(loc.lng) ? { lat: loc.lat, lng: loc.lng } : null;
    if (!where) {
      const address = o.address || P.streetAddress || "";
      if (!address || !libs.Geocoder) throw new Error("no-location");
      where = await geocode(libs, address);
    }
    for (const radius of [60, 200, 600]) {
      try {
        const d = await nearestPano(libs, where, radius);
        return { pano: d.location.pano, at: plain(d.location.latLng), of: where, date: d.imageDate || "" };
      } catch (e) { /* try further out */ }
    }
    throw new Error("no-coverage");
  }
  const faceUrl = (pano, heading, pitch, key) => "https://maps.googleapis.com/maps/api/streetview?" +
    new URLSearchParams({ size: "640x640", pano, heading: String(heading), pitch: String(pitch), fov: "90", return_error_code: "true", key });
  const loadImage = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";   // needed to use it as a texture
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image-failed"));
    img.src = src;
  });

  // one lookup and one set of pictures per page: the walk is rebuilt whenever furniture or plans change
  let cached = null, cachedFor = "";
  function fetchView(P, key) {
    const id = key + "|" + JSON.stringify([P.outlook || null, P.location || null, P.streetAddress || ""]);
    if (!cached || cachedFor !== id) {
      cachedFor = id;
      cached = locate(P, key).then(async (pano) => ({ pano, images: await Promise.all(FACES.map(([h, p]) => loadImage(faceUrl(pano.pano, h, p, key)))) }));
      cached.catch(() => { cached = null; cachedFor = ""; });
    }
    return cached;
  }

  T.Outlook = {
    async geocode(address) {
      const key = readKey(); if (!key) throw new Error("no-key");
      const X = await whenExterior(); if (!X || !X.loadMaps) throw new Error("maps-module-missing");
      const libs = await X.loadMaps(key); if (!libs.Geocoder) throw new Error("no-geocoder");
      return geocode(libs, address);
    },
    // shared by every surface outside (and the sky): switched on once the photographs are in
    uniforms(THREE) {
      const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1); blank.needsUpdate = true;
      return { svSheet: { value: blank }, svNear: { value: null }, svFrom: { value: new THREE.Vector3() }, svTurn: { value: new THREE.Vector2(1, 0) }, svOn: { value: 0 }, svBlind: { value: 0 }, svSky: { value: 0 }, svGain: { value: 1.55 } };
    },
    PARS,
    // lets a drawn outside surface show the photograph where the camera could see it
    dress(m, uni) {
      m.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, uni);
        sh.vertexShader = "varying vec3 vSvP; varying vec3 vSvN;\n" + sh.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
          { mat4 svM = modelMatrix;
            #ifdef USE_INSTANCING
              svM = modelMatrix * instanceMatrix;
            #endif
            vSvP = (svM * vec4(transformed, 1.0)).xyz; vSvN = mat3(svM) * objectNormal; }`);
        sh.fragmentShader = "varying vec3 vSvP; varying vec3 vSvN;\n" + PARS + "\n" + sh.fragmentShader.replace("gl_FragColor = vec4( outgoingLight, diffuseColor.a );", `
          if (svOn > 0.0) outgoingLight = mix(outgoingLight, svLook(vSvP - svFrom), svSees(vSvP, normalize(vSvN)));
          gl_FragColor = vec4( outgoingLight, diffuseColor.a );`);
      };
      m.customProgramCacheKey = () => "streetview";
      return m;
    },

    attach(o) {
      const { THREE, renderer, root, P, alive, uni, onChange } = o;
      const none = { placed() {}, dispose() {} };
      const key = readKey();
      if (!key || location.protocol === "file:") return none;
      let sheet = null, pano = null, where = null, useReal = true, near = null;
      try { useReal = localStorage.getItem("tour-outlook") !== "drawn"; } catch (e) {}

      // credit and a switch back to the drawn view
      const chip = document.createElement("div"); chip.className = "w3-outlook"; chip.hidden = true;
      const label = document.createElement("span");
      const btn = document.createElement("button"); btn.type = "button";
      chip.append(label, btn);
      const style = root.querySelector(".w3-style");
      if (style) style.appendChild(chip);
      function apply() {
        const real = !!sheet && !!where && useReal;
        uni.svOn.value = real ? 1 : 0;
        if (where) { where.outside.group.traverse((m) => { if (m.userData.trees || m.userData.car) m.visible = !(real && where.info.elevation < 4.5); }); where.outside.bare(real); }   // near the ground the photograph has its own
        label.textContent = real ? "Window view: Google Street View" : "Window view: drawn";
        btn.textContent = real ? "Use drawn view" : "Use Street View";
        if (onChange) onChange();
      }
      btn.addEventListener("click", () => {
        useReal = !useReal; apply();
        try { localStorage.setItem("tour-outlook", useReal ? "street" : "drawn"); } catch (e) {}
      });

      // work out what the camera could see: distances to the nearest surface all round it, kept as 1 / metres
      const DIST = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { from: { value: new THREE.Vector3() } },
        vertexShader: `varying vec3 vW; void main() { mat4 m = modelMatrix;
          #ifdef USE_INSTANCING
            m = modelMatrix * instanceMatrix;
          #endif
          vec4 w = m * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: "uniform vec3 from; varying vec3 vW; void main() { gl_FragColor = vec4(1.0 / max(0.1, distance(vW, from))); }" });
      function look() {
        if (!sheet || !where) return;
        const { info, outside } = where, ref = info.found || Number.isFinite(info.lat) ? info : pano.of;
        const kx = 111320 * Math.cos((ref.lat * Math.PI) / 180), e = (pano.at.lng - ref.lng) * kx, n = (pano.at.lat - ref.lat) * 110574, [x, z] = outside.at([e, n]);
        uni.svFrom.value.set(x, outside.ground + CAMERA, z);
        const N = (where.north * Math.PI) / 180; uni.svTurn.value.set(Math.cos(N), Math.sin(N));
        uni.svBlind.value = outside.real ? 0 : 1; uni.svSky.value = info.elevation < 4.5 ? 1 : 0;   // higher up, treetops and lamp posts in the photograph's sky would hang in mid-air
         uni.svSheet.value = sheet;
        if (near) near.dispose();
        near = new THREE.WebGLCubeRenderTarget(512, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
        const cam = new THREE.CubeCamera(0.2, 3000, near), stage = new THREE.Scene(), home = outside.group.parent, hidden = [];
        outside.group.traverse((m) => { if (m.isMesh && !m.userData.solid && m.visible) { hidden.push(m); m.visible = false; } });
        stage.add(outside.group); stage.overrideMaterial = DIST; DIST.uniforms.from.value.copy(uni.svFrom.value); cam.position.copy(uni.svFrom.value);
        const cc = renderer.getClearColor(new THREE.Color()).clone(), ca = renderer.getClearAlpha(), sh = renderer.shadowMap.needsUpdate, on = uni.svOn.value;
        uni.svOn.value = 0; renderer.setClearColor(0x000000, 0); cam.update(renderer, stage); renderer.setClearColor(cc, ca); renderer.shadowMap.needsUpdate = sh; uni.svOn.value = on;
        hidden.forEach((m) => (m.visible = true)); home.add(outside.group);
        uni.svNear.value = near.texture;
        chip.hidden = false;
        chip.title = "Street View panorama" + (pano.date ? ` from ${pano.date}` : "") + `, seen from about ${Math.round(info.eye)} m above the street. Imagery © Google.`;
        apply();
      }

      fetchView(P, key).then(({ pano: found, images }) => {
        if (!alive()) return;
        const S = images[0].naturalWidth || 640, cv = document.createElement("canvas"); cv.width = 3 * S; cv.height = 2 * S; const g = cv.getContext("2d");
        images.forEach((im, i) => g.drawImage(im, CELLS[i][0] * S, (1 - CELLS[i][1]) * S, S, S));
        sheet = new THREE.CanvasTexture(cv); sheet.anisotropy = 8; sheet.minFilter = THREE.LinearFilter; sheet.generateMipmaps = false;
        pano = found; look();
      }).catch((e) => console.info("Window view: keeping the drawn buildings (" + e.message + ")"));

      return {
        // the surroundings have been (re)built, or the floor has changed
        placed(info, outside, north) { where = { info, outside, north }; look(); if (!sheet) uni.svOn.value = 0; },
        dispose() { if (near) near.dispose(); if (sheet) sheet.dispose(); DIST.dispose(); },
      };
    },
  };
})();
