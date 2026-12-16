/* Photo objects: keep image data out of the undo stack and the tour's shared database.
   The photo pieces and their images are one atomic browser-local record. */
(function () {
  const T = window.Tour;
  const assets = new Map();
  let database;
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
  const loadAsset = src => Array.isArray(src) ? Promise.all(src.map(url => T.loadImage(url))) : T.loadImage(src);
  T.loadPhotoObjects = async (fp) => {
    const saved = await T.loadCapture(fp);
    if (!saved) return null;
    await Promise.all(saved.images.map(async ([id, src]) => assets.set(id, await loadAsset(src))));
    return saved.items;
  };
  function imagesFor(items) {
    const ids = new Set(items.map(it => it.asset));
    return Array.from(ids, id => {
      const asset = assets.get(id);
      return [id, Array.isArray(asset) ? asset.map(img => img.src) : asset.src];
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
    const image = assets.get(item.asset);
    if (!image) return false;
    if (Array.isArray(image)) {
      T.orbitMesh(THREE, group, image, aniso);
      T.sizePhoto(group, item);
      return !item.elev;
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
    return !item.elev;
  };
  T.sizePhoto = (group, item) => {
    const asset = assets.get(item.asset);
    const image = Array.isArray(asset) ? asset[0] : asset;
    group.scale.set(item.h * image.width / image.height, item.h, item.depth);
    group.position.y = item.h / 2;
    const shadow = group.parent?.children[1];
    if (shadow) {
      shadow.visible = !item.elev;
      shadow.scale.set(group.scale.x + 0.18, item.depth + 0.18, 1);
      shadow.rotation.z = group.rotation.y;
    }
  };

  T.captureObject = (root, place, room = null) => {
    const dialog = document.createElement("dialog");
    dialog.className = "object-dialog";
    dialog.setAttribute("aria-label", room ? "Capture room panorama" : "Add an object");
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
      const valid = src => /^data:image\/(webp|png);base64,/.test(src);
      if (msg?.type !== "veduta:object" || !valid(msg.src)) return;
      if (msg.views && !(Array.isArray(msg.views) && msg.views.length === 8 && msg.views.every(valid))) return;
      const images = await loadAsset(msg.views || msg.src);
      const image = msg.views ? images[0] : images;
      if (!dialog.open || !dialog.isConnected) return;
      const asset = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
      assets.set(asset, images);
      const h = Math.max(0.05, Math.min(1, 1.2 * image.height / image.width));
      dialog.close();
      const depth = msg.views ? h * images[2].width / images[2].height : Math.min(h, h * image.width / image.height) * 0.5;
      place({ asset, name: msg.name, h, depth: Math.max(0.03, Math.min(1.5, depth)) });
    }
    window.addEventListener("message", handle);
    dialog.addEventListener("close", () => {
      window.removeEventListener("message", handle);
      dialog.remove();
    });
    dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  };
})();
