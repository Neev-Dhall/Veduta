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
  T.loadPhotoObjects = async (fp) => {
    const db = await open();
    const saved = await new Promise((resolve, reject) => {
      const req = db.transaction("layouts").objectStore("layouts").get(fp);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!saved) return null;
    await Promise.all(saved.images.map(async ([id, src]) => assets.set(id, await T.loadImage(src))));
    return saved.items;
  };
  T.storePhotoObjects = async (fp, items) => {
    const db = await open();
    const ids = new Set(items.map((it) => it.asset));
    const images = Array.from(ids, (id) => [id, assets.get(id).src]);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("layouts", "readwrite");
      const layouts = tx.objectStore("layouts");
      if (items.length) layouts.put({ items, images }, fp);
      else layouts.delete(fp);
      tx.oncomplete = () => resolve("local");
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
    const image = assets.get(item.asset);
    group.scale.set(item.h * image.width / image.height, item.h, item.depth);
    group.position.y = item.h / 2;
    const shadow = group.parent?.children[1];
    if (shadow) {
      shadow.visible = !item.elev;
      shadow.scale.set(group.scale.x + 0.18, item.depth + 0.18, 1);
      shadow.rotation.z = group.rotation.y;
    }
  };

  T.captureObject = (root, place) => {
    const dialog = document.createElement("dialog");
    dialog.className = "object-dialog";
    dialog.setAttribute("aria-label", "Add an object from a photo");
    const frame = document.createElement("iframe");
    frame.title = "Object studio";
    frame.src = "/capture?pair";
    dialog.appendChild(frame);
    root.appendChild(dialog);
    dialog.showModal();
    frame.focus();
    async function handle(e) {
      if (e.origin !== location.origin || e.source !== frame.contentWindow || !dialog.open) return;
      const msg = e.data;
      if (msg?.type === "veduta:cancel-capture") { dialog.close(); return; }
      if (msg?.type !== "veduta:object" || !/^data:image\/(webp|png);base64,/.test(msg.src)) return;
      const image = await T.loadImage(msg.src);
      if (!dialog.open || !dialog.isConnected) return;
      const asset = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
      assets.set(asset, image);
      const h = Math.max(0.05, Math.min(1, 1.2 * image.height / image.width));
      dialog.close();
      place({ asset, name: msg.name, h, depth: Math.max(0.03, Math.min(h, h * image.width / image.height) * 0.5) });
    }
    window.addEventListener("message", handle);
    dialog.addEventListener("close", () => {
      window.removeEventListener("message", handle);
      dialog.remove();
    });
    dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  };
})();
