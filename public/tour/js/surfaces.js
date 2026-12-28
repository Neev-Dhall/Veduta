/* Scanned surfaces for the 3D walk: oak floors, stone, plaster, fabrics and timber, from Poly Haven's CC0 scans
   (assets/tex, built by tools/tour/build_textures.py; credits in assets/CREDITS.md).
   A material asks for a surface by name; it shows its plain colour until the pictures arrive, then gains them.
   Geometry using these has UVs in metres. */
(function () {
  const T = window.Tour;
  const DIR = new URL("assets/tex/", document.baseURI).href;
  // metres one picture covers; which maps it has; tint: stored neutral (average 0.7), coloured by the material
  const SURF = {
    "oak-herringbone": { size: 2.16, maps: "col nrm rgh", mean: "#bf9c74", rough: 1, bump: 0.8 },
    "oak-boards": { size: 2.4, maps: "col nrm rgh", mean: "#bc986f", rough: 1, bump: 0.8 },
    "walnut-boards": { size: 2.4, maps: "col nrm rgh", mean: "#5c4333", rough: 1, bump: 0.7 },
    travertine: { size: 2.4, maps: "col nrm rgh", mean: "#e6dac5", rough: 1, bump: 0.6 },
    porcelain: { size: 2.4, maps: "col nrm rgh", mean: "#d3cfc7", rough: 1, bump: 0.6 },
    paving: { size: 2.4, maps: "col nrm rgh", mean: "#8f8f8c", rough: 1, bump: 1 },
    linen: { size: 0.271, maps: "col nrm", tint: true, rough: 0.94, bump: 1.15 },
    velvet: { size: 0.284, maps: "col nrm", tint: true, rough: 0.78, bump: 0.8 },
    boucle: { size: 0.2, maps: "col nrm", tint: true, rough: 0.97, bump: 1.4 },
    carpet: { size: 0.27, maps: "col nrm", tint: true, rough: 1, bump: 1.5 },
    leather: { size: 0.4, maps: "col nrm", tint: true, rough: 0.52, bump: 0.7 },
    timber: { size: 0.5, maps: "col nrm", tint: true, rough: 0.5, bump: 0.35 },
    "timber-dark": { size: 0.9, maps: "col nrm", tint: true, rough: 0.42, bump: 0.3 },
    plaster: { size: 1.6, maps: "nrm", tint: true, rough: 0.93, bump: 0.65 },
  };
  const images = new Map();
  const picture = (name) => {
    if (!images.has(name)) images.set(name, new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error(name)); im.src = DIR + name + ".webp"; }));
    return images.get(name);
  };
  const FLAT = new URLSearchParams(location.search).get("surfaces") === "0";

  T.Surfaces = {
    SURF,
    // one set of textures per renderer (each rebuild of the walk makes a new one)
    create({ THREE, renderer, onLoad }) {
      const textures = new Map(), aniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());
      let pending = 0;
      const lin = (hex) => new THREE.Color(hex).convertSRGBToLinear();
      function texture(name, map, repeat) {
        const key = name + map + repeat.join();
        if (!textures.has(key)) textures.set(key, picture(`${name}-${map}`).then((im) => {
          const t = new THREE.Texture(im);
          t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); t.anisotropy = aniso;
          if (map === "col") t.encoding = THREE.sRGBEncoding;
          t.needsUpdate = true; return t;
        }));
        return textures.get(key);
      }
      const api = {
        // dress a material. opts: color (for tintable surfaces), scale, turn (radians), bump, rough
        apply(m, name, opts = {}) {
          const d = SURF[name]; if (!d) return m;
          const base = lin(opts.color || d.mean || "#cccccc");
          m.color.copy(base); m.roughness = opts.rough != null ? opts.rough : d.maps.includes("rgh") ? 0.5 : d.rough;
          m.userData.albedo = [base.r, base.g, base.b]; m.userData.surface = name;
          if (FLAT) return m;
          const size = d.size * (opts.scale || 1), rep = [1 / size, 1 / size], maps = d.maps.split(" ");
          pending++;
          Promise.all(maps.map((k) => texture(name, k, rep))).then((ts) => {
            maps.forEach((k, i) => {
              const t = ts[i];
              if (k === "col") { m.map = t; if (d.tint) m.color.copy(base).multiplyScalar(1 / 0.7); else if (opts.tint) m.color.copy(lin(opts.tint)); else if (opts.toward) {   // shade the scan towards a colour seen in the photos
                const a = lin(opts.toward), q = lin(d.mean), k = (x, y) => Math.pow(Math.min(1.5, Math.max(0.35, x / Math.max(0.01, y))), 0.7); m.color.setRGB(k(a.r, q.r), k(a.g, q.g), k(a.b, q.b));
              } else m.color.setRGB(1, 1, 1); }
              if (k === "nrm") { m.normalMap = t; const b = (opts.bump != null ? opts.bump : 1) * d.bump; m.normalScale.set(b, b); }
              if (k === "rgh") { m.roughnessMap = t; m.roughness = opts.rough != null ? opts.rough / 0.42 : 1; }
            });
            m.needsUpdate = true;
          }).catch(() => { /* keeps its plain colour */ }).finally(() => { if (!--pending && onLoad) onLoad(); });
          return m;
        },
        dispose() { textures.forEach((p) => p.then((t) => t.dispose(), () => {})); textures.clear(); },
      };
      return api;
    },
  };
})();
