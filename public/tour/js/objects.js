/* Photo objects: keep image data out of the undo stack and the tour's shared database.
   The photo pieces and their images are one atomic browser-local record. */
(function () {
  const T = window.Tour;
  const assets = new Map();
  const assetSources = new Map();
  let database;
  let loaderScript;
  function open() {
    if (!database) database = new Promise((resolve, reject) => {
      const req = indexedDB.open("veduta-layouts", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("layouts");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return database;
  }
  T.loadCapture = async (fp) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const req = db.transaction("layouts").objectStore("layouts").get(fp);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  };
  T.storeCapture = async (fp, value) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("layouts", "readwrite");
      const layouts = tx.objectStore("layouts");
      if (value) layouts.put(value, fp);
      else layouts.delete(fp);
      tx.oncomplete = () => resolve("local");
      tx.onabort = () => reject(tx.error);
    });
  };
  T.storeSweep = async (fp, roomId, sweep) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      // Same-plan tabs must read and merge inside one serialized write transaction.
      const tx = db.transaction("layouts", "readwrite");
      const layouts = tx.objectStore("layouts");
      const req = layouts.get(fp);
      let sweeps;
      req.onsuccess = () => {
        sweeps = (req.result || []).filter(([id]) => id !== roomId);
        if (sweep) sweeps.push([roomId, sweep]);
        if (sweeps.length) layouts.put(sweeps, fp);
        else layouts.delete(fp);
      };
      tx.oncomplete = () => resolve(sweeps);
      tx.onabort = () => reject(tx.error);
    });
  };
  const loadModel = async (src) => {
    const THREE = window.THREE;
    if (!THREE.GLTFLoader) await (loaderScript = loaderScript || new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = new URL("vendor/GLTFLoader-r128.js", document.baseURI).href;
        script.onload = resolve; script.onerror = reject; document.head.appendChild(script);
      }));
    const bytes = await (await fetch(src)).arrayBuffer();
    const view = new DataView(bytes);
    if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.byteLength)
      throw new Error("This is not a valid GLB 2 file.");
    let offset = 12, gltfJson = null;
    while (offset + 8 <= bytes.byteLength) {
      const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
      offset += 8;
      if (offset + length > bytes.byteLength) throw new Error("This is not a valid GLB 2 file.");
      if (type === 0x4e4f534a) {
        try { gltfJson = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, offset, length))); }
        catch { throw new Error("This is not a valid GLB 2 file."); }
        break;
      }
      offset += length;
    }
    if (!gltfJson) throw new Error("This is not a valid GLB 2 file.");
    if ([...(gltfJson.buffers || []), ...(gltfJson.images || [])].some((resource) =>
      resource.uri !== undefined && (typeof resource.uri !== "string" || !resource.uri.startsWith("data:"))))
      throw new Error("This GLB links to outside files. Export it as a single self-contained GLB.");
    return new Promise((resolve, reject) => new THREE.GLTFLoader().parse(bytes, "", resolve, reject))
      .then((gltf) => gltf.scene);
  };
  const loadAsset = src => Array.isArray(src) ? Promise.all(src.map(url => T.loadImage(url))) :
    /^data:model\/gltf-binary;base64,/.test(src) ? loadModel(src) : T.loadImage(src);
  T.loadPhotoObjects = async (fp) => {
    const saved = await T.loadCapture(fp);
    if (!saved) return null;
    const failed = new Set();
    await Promise.all(saved.images.map(async ([id, src]) => {
      try {
        assets.set(id, await loadAsset(src));
        assetSources.set(id, src);
      } catch (error) {
        assets.delete(id);
        assetSources.delete(id);
        failed.add(id);
        console.warn("Could not load saved capture asset", id, error);
      }
    }));
    return saved.items.filter((item) => !failed.has(item.asset));
  };
  function imagesFor(items) {
    const ids = new Set(items.map(it => it.asset));
    return Array.from(ids, id => {
      const asset = assets.get(id);
      const src = assetSources.get(id);
      return [id, src || (Array.isArray(asset) ? asset.map(img => img.src) : asset.src)];
    });
  }
  T.storePhotoObjects = async (fp, items, committed) => {
    // An explicit listing reset or undo replaces the whole record.
    if (!committed) return T.storeCapture(fp, items.length ? { items, images: imagesFor(items) } : null);
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("layouts", "readwrite");
      const layouts = tx.objectStore("layouts");
      const req = layouts.get(fp);
      req.onsuccess = () => {
        // Earlier writes have settled now. Duplicates share an asset, so
        // merge only groups changed in this tab since its last good write.
        const changed = new Set(items.map(it => it.asset));
        for (const it of committed) changed.add(it.asset);
        const group = (list, id) => JSON.stringify(list.filter(it => it.asset === id));
        for (const id of changed) if (group(committed, id) === group(items, id)) changed.delete(id);
        if (!changed.size) return;
        const edits = items.filter(it => changed.has(it.asset));
        const saved = req.result || { items: [], images: [] };
        const merged = saved.items.filter(it => !changed.has(it.asset)).concat(edits);
        if (merged.length) layouts.put({
          items: merged, images: saved.images.filter(([id]) => !changed.has(id)).concat(imagesFor(edits)),
        }, fp);
        else layouts.delete(fp);
      };
      tx.oncomplete = () => {
        committed.splice(0, committed.length, ...items);
        resolve("local");
      };
      tx.onabort = () => reject(tx.error);
    });
  };

  // The distance to the nearest transparent pixel determines the thickness. Two
  // mirrored surfaces meet at the outline, preserving holes and narrow legs.
  function relief(THREE, image) {
    const c = document.createElement("canvas");
    const scale = 96 / Math.max(image.width, image.height);
    const w = c.width = Math.max(4, Math.round(image.width * scale));
    const h = c.height = Math.max(4, Math.round(image.height * scale));
    const ctx = c.getContext("2d");
    ctx.drawImage(image, 0, 0, w, h);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const dist = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (rgba[i * 4 + 3] >= 128) dist[i] = Math.min(dist[i - w] + 1, dist[i - 1] + 1, dist[i - w - 1] + 1.414, dist[i - w + 1] + 1.414);
    }
    let max = 1;
    for (let i = dist.length - w - 2; i >= w + 1; i--) {
      dist[i] = Math.min(dist[i], dist[i + w] + 1, dist[i + 1] + 1, dist[i + w + 1] + 1.414, dist[i + w - 1] + 1.414);
      max = Math.max(max, dist[i]);
    }
    const g = new THREE.PlaneGeometry(1, 1, w - 1, h - 1);
    for (let i = 0; i < dist.length; i++) {
      const d = Math.min(1, dist[i] / (0.8 * max));
      g.attributes.position.setZ(i, 0.5 * Math.sqrt(d * (2 - d)));
    }
    g.computeVertexNormals();
    g.userData.mask = { rgba, w, h };
    return g;
  }

  T.photoPiece = (THREE, group, item, aniso) => {
    const asset = assets.get(item.asset);
    if (!asset) return false;
    if (item.source === "model") {
      const model = asset.clone(true);
      model.userData.noBatch = true;
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
      if (!(size.x > 0 && size.y > 0 && size.z > 0)) return false;
      model.position.set(-center.x, -box.min.y, -center.z);
      const normalized = new THREE.Group();
      normalized.scale.set(1 / size.x, 1 / size.y, 1 / size.z);
      normalized.add(model);
      const sized = new THREE.Group();
      sized.add(normalized);
      group.add(sized);
      group.userData.modelSize = sized;
      T.sizePhoto(group, item);
      return true;
    }
    const image = asset;
    if (Array.isArray(image)) {
      T.orbitMesh(THREE, group, image, aniso);
      T.sizePhoto(group, item);
      return true;
    }
    const map = new THREE.Texture(image);
    map.encoding = THREE.sRGBEncoding; map.anisotropy = aniso; map.needsUpdate = true;
    const material = new THREE.MeshStandardMaterial({
      map, alphaTest: 0.45, roughness: 0.78, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.12,
    });
    material.userData.detail = false;
    const front = relief(THREE, image);
    const back = front.clone().scale(1, 1, -1);
    back.userData.mask = front.userData.mask;
    // The merged walk-through meshes bake transforms, so reverse the reflected winding here.
    const ix = back.index.array;
    for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i + 1]] = [ix[i + 1], ix[i]];
    for (const shape of [front, back]) group.add(new THREE.Mesh(shape, material));
    T.sizePhoto(group, item);
    return true;
  };
  T.photoWidth = (item) => {
    const asset = assets.get(item.asset);
    const image = Array.isArray(asset) ? asset[0] : asset;
    return item.w || item.h * (image && image.width / image.height || 1);
  };
  T.sizePhoto = (group, item) => {
    const width = T.photoWidth(item);
    if (item.source === "model") {
      group.scale.set(1, 1, 1);
      group.position.y = 0;
      group.userData.modelSize.scale.set(width, item.h, item.depth);
    } else {
      group.scale.set(width, item.h, item.depth);
      group.position.y = item.h / 2;
    }
    const shadow = group.parent?.children[1];
    if (shadow) {
      shadow.visible = !item.elev;
      shadow.scale.set(width + 0.18, item.depth + 0.18, 1);
      shadow.rotation.z = group.rotation.y;
    }
  };

  T.captureObject = (root, place, room = null) => {
    const dialog = document.createElement("dialog");
    dialog.className = "object-dialog";
    dialog.setAttribute("aria-label", room ? "Capture room panorama" : "Scan furniture");
    const frame = document.createElement("iframe");
    frame.title = room ? "Room studio" : "Object studio";
    const saved = room?.media.findIndex(m => m.sweep);
    frame.src = "/capture?pair" + (room ? `&mode=room&room=${encodeURIComponent(room.name)}${saved >= 0 ? "&saved" : ""}` : "");
    dialog.appendChild(frame);
    root.appendChild(dialog);
    dialog.showModal();
    frame.focus();
    async function handle(e) {
      if (e.origin !== location.origin || e.source !== frame.contentWindow || !dialog.open) return;
      const msg = e.data;
      if (msg?.type === "veduta:cancel-capture") { dialog.close(); return; }
      if (room) {
        if (msg?.type === "veduta:view" && saved >= 0) {
          dialog.close();
          T.emit("tour:photo", { roomId: room.id, index: saved });
          return;
        }
        const remove = msg?.type === "veduta:remove" && saved >= 0;
        if (!remove && !(msg?.type === "veduta:panorama" && /^data:image\/jpeg;base64,/.test(msg.src) && msg.band > 0 && msg.band < Math.PI)) return;
        try {
          await T.saveSweep(room, remove ? null : { type: "pano", sweep: true, src: msg.src, band: msg.band, startX: 0 });
          dialog.close();
          if (!remove) T.emit("tour:photo", { roomId: room.id, index: room.media.length - 1 });
        } catch { frame.contentWindow?.postMessage({ type: "veduta:save-error" }, location.origin); }
        return;
      }
      const valid = src => typeof src === "string" && /^data:image\/(webp|png);base64,/.test(src);
      const model = msg?.source === "model";
      if (msg?.type !== "veduta:object") return;
      if (model ? typeof msg.src !== "string" || !/^data:model\/gltf-binary;base64,/.test(msg.src) || msg.src.length > 36 * 1024 * 1024 : !valid(msg.src)) return;
      if (msg.views && !(msg.source === "orbit" && Array.isArray(msg.views) && msg.views.length === 8 && msg.views.every(valid))) return;
      if (!model && !msg.views && msg.source !== "photo") return;
      if (!msg.size || !["w", "d", "h"].every(key => Number.isFinite(msg.size[key]))) return;
      let images;
      try { images = await loadAsset(msg.views || msg.src); } catch { return; }
      if (!dialog.open || !dialog.isConnected) return;
      const asset = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
      assets.set(asset, images);
      assetSources.set(asset, msg.views || msg.src);
      const size = Object.fromEntries(["w", "d", "h"].map(key => [key, Math.max(0.01, Math.min(5, msg.size[key]))]));
      const placed = place({ asset, name: typeof msg.name === "string" ? msg.name.slice(0, 40) : "Scanned furniture",
        source: msg.source, w: size.w, depth: size.d, h: size.h, elev: 0 });
      if (placed === false) {
        frame.contentWindow?.postMessage({ type: "veduta:no-fit" }, location.origin);
        return;
      }
      dialog.close();
    }
    window.addEventListener("message", handle);
    dialog.addEventListener("close", () => {
      window.removeEventListener("message", handle);
      dialog.remove();
    });
    dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  };
})();
