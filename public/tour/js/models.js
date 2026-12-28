/* Scanned models for the 3D walk (assets/models: dining chair, pendant, plants, books, vases), CC0 from Poly Haven.
   T.Models.load() fetches them once per page; furniture built afterwards uses them, and anything built before, or
   with the files missing, keeps its drawn version. */
(function () {
  const T = window.Tour;
  const NAMES = ["pendant", "plant-broad", "plant-tall", "plant-small", "vase-white", "vase-brass"];
  const lib = new Map();
  let loading = null;
  const script = (src) => new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => no(new Error(src)); document.head.appendChild(s); });
  T.Models = {
    get: (name) => lib.get(name) || null,
    load() {
      const THREE = window.THREE;
      if (loading) return loading;
      if (!THREE || location.protocol === "file:" || new URLSearchParams(location.search).get("models") === "0") return (loading = Promise.resolve());
      return (loading = (async () => {
        if (!THREE.GLTFLoader) await script(new URL("vendor/GLTFLoader-r128.js", document.baseURI).href);
        await Promise.all(NAMES.map((name) => new Promise((done) => {
          new THREE.GLTFLoader().load(new URL(`assets/models/${name}.glb`, document.baseURI).href, (gltf) => {
            const parts = [];
            gltf.scene.updateMatrixWorld(true);
            gltf.scene.traverse((m) => {
              if (!m.isMesh) return;
              const g = new THREE.BufferGeometry();
              for (const [k, n] of [["position", 3], ["normal", 3], ["uv", 2]]) {
                const a = m.geometry.attributes[k]; if (!a) continue;
                const out = new Float32Array(a.count * n);
                for (let i = 0; i < a.count; i++) { out[i * n] = a.getX(i); out[i * n + 1] = a.getY(i); if (n === 3) out[i * n + 2] = a.getZ(i); }
                g.setAttribute(k, new THREE.BufferAttribute(out, n));
              }
              g.setIndex(m.geometry.index ? Array.from(m.geometry.index.array) : [...Array(g.attributes.position.count).keys()]);
              g.applyMatrix4(m.matrixWorld);
              const src = m.material;
              parts.push({ name: src.name || "", geometry: g, material: () => {
                const c = src.clone(); c.envMapIntensity = 0.8;
                if (c.transparent || c.alphaTest > 0 || /leaves/.test(src.name)) { c.transparent = false; c.alphaTest = 0.45; c.side = THREE.DoubleSide; c.depthWrite = true; }
                return c;
              } });
            });
            lib.set(name, parts); done();
          }, undefined, () => { console.info(`3D walk: model ${name} unavailable`); done(); });
        })));
      })().catch((e) => console.info("3D walk: scanned models unavailable (" + e.message + ")")));
    },
  };
})();
