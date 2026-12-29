/* Shell: loads the property and any saved changes, mounts the views, switches between 3D walk,
   photos and street, and rebuilds everything when the flat changes (new plan or furniture). */
(async function () {
  const T = window.Tour;
  const $ = (s) => document.querySelector(s);
  let BASE;
  try {
    // inside the Veduta website the project comes from the page around the tour
    BASE = T.isEmbed ? await T.fromVeduta(await T.waitForVeduta()) : await T.loadProperty();
  } catch (e) {
    if (T.isEmbed) {
      $(".app-main").innerHTML = `<div class="fatal"><h2>The walk-through couldn’t be built</h2><p>Something in this project’s floor plan couldn’t be read. Close this and try the 3D view instead.</p></div>`;
      console.error(e);
      return;
    }
    $(".app-main").innerHTML = `<div class="fatal"><h2>The tour couldn’t load its data</h2>
      <p>Check that <code>property.js</code> is in the same folder as <code>index.html</code>, and that it starts with <code>window.PROPERTY_INLINE =</code>.</p></div>`;
    return;
  }
  const clone = (o) => JSON.parse(JSON.stringify(o));

  // ---- saved changes (made with Add photos), kept in the page's database ----
  // tour/state = { plan: null | {floors, rooms, model, furnishing, entryRoom, startRoom},
  //                rooms: { [roomId]: { furnishing: [...], photos: [{id, facing}], floorClass } } }
  const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
  let db = null, saved = null;
  if (!T.embedConfig?.localOnly && window.claude && window.claude.use) {
    db = await withTimeout(window.claude.use("db").catch(() => null), 6000);
    if (db) {
      const snap = await withTimeout(db.doc("tour/state").get().catch(() => null), 6000);
      if (snap && snap.exists) saved = snap.data();
    }
  }
  T.db = db;

  function originalItems(state) {
    const plan = state?.plan || BASE;
    let items = plan.furnishing || [];
    for (const [id, patch] of Object.entries(state?.rooms || {})) {
      if (Array.isArray(patch.furnishing) && plan.rooms.some(r => r.id === id)) {
        items = items.filter(f => f.room !== id || f.type === "art").concat(patch.furnishing);
      }
    }
    return items;
  }

  // apply saved changes on top of the original listing
  T.compose = function (state) {
    const P = clone(BASE);
    if (state && state.plan) {
      const pl = state.plan;
      P.floors = pl.floors; P.rooms = clone(pl.rooms); P.model = pl.model;
      P.entryRoom = pl.entryRoom; P.startRoom = pl.startRoom; P.look = pl.look; P.north = pl.north;
    }
    if (state && state.look) P.look = state.look;
    const patches = (state && state.rooms) || {};
    for (const id in patches) {
      const room = P.rooms.find((r) => r.id === id), pt = patches[id];
      if (!room) continue;
      (pt.photos || []).forEach((ph) => room.media.push({ type: "photo", src: "/_blob/" + ph.id, uploaded: true }));
      if (pt.floorClass && P.model && T.setRoomFloor) T.setRoomFloor(P, room, pt.floorClass);
      if (pt.wallColor) room.wallColor = pt.wallColor;
    }
    // furniture rearranged with Arrange furniture: the whole layout (pictures on the walls stay as they are)
    const original = originalItems(state);
    const arranged = Array.isArray(state?.layout) ? original.filter(f => f.type === "art").concat(state.layout) : original;
    P.furnishing = clone(arranged.concat(state?.photoObjects || []));
    for (const [id, sweep] of state?.sweeps || []) T.roomById(P, id)?.media.push(sweep);
    if (P.look && T.Interior) T.Interior.finish(P);   // everything but the hand-made sample flat
    if (P.look && T.vedutaInternals?.autoViews && (Object.values(patches).some((pt) => Array.isArray(pt.furnishing)) || Array.isArray(state?.layout))) {
      for (const r of P.rooms) r.views = undefined;
      try { T.vedutaInternals.autoViews(P); } catch (e) { console.warn("Viewpoints couldn’t be worked out", e); }
    }
    return P;
  };
  // which floor plan a layout saved on this device belongs to
  const layoutFp = (state) => {
    if (T.embedConfig?.localOnly) return BASE.id + ":" + JSON.stringify(BASE.rooms.map(r => [r.id, r.outline]));
    const m = (state && state.plan && state.plan.model) || BASE.model;
    return BASE.id + ":" + (m && m.grid ? m.grid.w + "x" + m.grid.h : "");
  };
  T.state = saved || { plan: null, rooms: {} };
  const photoKey = (state) => T.embedConfig?.localOnly ? layoutFp(state)
    : layoutFp(state) + ":" + JSON.stringify((state.plan || BASE).rooms.map(r => [r.id, r.outline]));
  const isPhoto = (item) => item.type === "photoObject";
  const sharedState = ({ photoObjects: _local, sweeps: _sweeps, ...state }) => state;
  const sweepKey = state => "sweeps:" + photoKey(state);
  if (!Array.isArray(T.state.layout)) {
    try {
      const loc = JSON.parse(localStorage.getItem("tour-layout") || "null");
      if (loc && loc.fp === layoutFp(T.state) && Array.isArray(loc.items)) T.state = Object.assign({}, T.state, { layout: loc.items });
    } catch (e) {}
  }
  if (T.loadPhotoObjects) {
    try {
      const sweeps = await T.loadCapture(sweepKey(T.state));
      if (sweeps?.length) T.state = { ...T.state, sweeps };
      const photos = await T.loadPhotoObjects(photoKey(T.state));
      if (photos?.length) T.state = { ...T.state, photoObjects: photos };
    } catch { /* private browsing may disable IndexedDB */ }
  }
  let P = T.compose(T.state);
  T.saveSweep = async function (room, sweep) {
    const key = sweepKey(T.state);
    const sweeps = await T.storeSweep(key, room.id, sweep);
    if (key !== sweepKey(T.state)) return;
    T.state = { ...T.state, sweeps };
    room.media = room.media.filter(m => !m.sweep);
    if (sweep) room.media.push(sweep);
    T.resetCaches();
    T.emit("tour:sweep", { room });
  };

  const views = { walk: $(".view-walk"), photos: $(".view-inside"), street: $(".view-street") };
  const buttons = { walk: $(".mode-walk"), photos: $(".mode-inside"), street: $(".mode-street") };
  // Keep the photos tab for uploaded projects, but not the sample demo or its full-screen view.
  buttons.photos.hidden = !T.isEmbed;
  const editBtn = $(".mode-edit");
  const planCard = $(".app-plan"), planShow = $(".plan-show");
  let mode = null, insideMode = P.startView === "photos" ? "photos" : "walk", lastRoom = P.startRoom || P.entryRoom;

  function setMode(m, force) {
    if (m === mode && !force) return;
    mode = m;
    if (m !== "street") insideMode = m;
    for (const k in views) {
      views[k].hidden = k !== m;
      buttons[k].setAttribute("aria-pressed", String(k === m));
    }
    editBtn.hidden = m !== "photos";
    if (m !== "photos" && editBtn.getAttribute("aria-pressed") === "true") editBtn.click();
    document.body.dataset.mode = m;
    T.emit("tour:mode", { mode: m });
    setHash(m === "street" ? "street" : (m === "photos" ? "photos-" : "room-") + lastRoom);
    window.dispatchEvent(new Event("resize"));
  }
  let hashState = null;
  function setHash(h) {
    hashState = h;
    // Keep the room in the address (so a link or reload comes back to it), where the page has an address of
    // its own. Some previews run the page with none (about:srcdoc), where the browser refuses; the tour
    // works the same without it.
    if (location.hash.slice(1) !== h && /^(https?|file):$/.test(location.protocol)) {
      try { history.replaceState(null, "", "#" + h); } catch (e) { /* no address to update here */ }
    }
  }
  const showPlan = (on) => {
    planCard.hidden = !on; planShow.hidden = on;
    try { localStorage.setItem("tour-plan", on ? "shown" : "hidden"); } catch (e) {}
    window.dispatchEvent(new Event("resize"));
  };
  planShow.addEventListener("click", () => { showPlan(true); const h = planCard.querySelector(".plan-hide"); if (h) h.focus(); });

  function showProblems() {
    const problems = T.validate(P), box = $(".app-warnings");
    box.hidden = !problems.length;
    box.querySelector("ul").replaceChildren(...problems.map((p) => Object.assign(document.createElement("li"), { textContent: p })));
  }
  $(".app-warnings button").addEventListener("click", () => ($(".app-warnings").hidden = true));

  const head = $(".app-head"), headTitle = $(".app-title"), headControls = $(".app-controls");
  function syncHead() {
    if (!head) return;
    const headRect = head.getBoundingClientRect(), top = headRect.top;
    let bottom = 0;
    for (const el of head.children) {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) bottom = Math.max(bottom, r.bottom - top);
    }
    const root = document.documentElement.style;
    if (bottom) root.setProperty("--head-bottom", Math.ceil(bottom) + "px");
    if (headControls) {
      const r = headControls.getBoundingClientRect();
      const titleBottom = headTitle ? headTitle.getBoundingClientRect().bottom : 0;
      if (r.width && r.height) {
        root.setProperty("--head-controls-bottom", Math.ceil(r.bottom - top) + "px");
        const sameRow = !titleBottom || r.top < titleBottom - 4;
        root.setProperty("--head-controls-space", sameRow ? Math.ceil(headRect.right - r.left) + "px" : "0px");
      } else {
        root.setProperty("--head-controls-space", "0px");
      }
    }
  }
  if (head && typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(syncHead);
    ro.observe(head);
    for (const el of head.children) ro.observe(el);
  }
  window.addEventListener("resize", syncHead);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(syncHead);

  // build (or rebuild) every view from P
  function mountAll() {
    T.gen += 1;
    T.resetCaches();
    T.P = P;
    document.title = P.address + " tour";
    $(".app-address").textContent = P.address;
    $(".app-sub").textContent = P.subtitle || "";
    $(".app-sub").hidden = !P.subtitle;
    syncHead();
    showProblems();
    for (const el of [planCard, views.walk, views.photos, views.street]) { el.replaceChildren(); el.className = el.className.split(" ")[0]; }
    T.FloorPlan.mount(planCard, P);
    const hideBtn = document.createElement("button");
    hideBtn.type = "button"; hideBtn.className = "plan-hide"; hideBtn.textContent = "Hide";
    planCard.querySelector(".fp-head").appendChild(hideBtn);
    hideBtn.addEventListener("click", () => { showPlan(false); planShow.focus(); });
    T.RoomViewer.mount(views.photos, P);
    T.StreetView.mount(views.street, P);
    T.Walk3D.mount(views.walk, P);
    if (!T.roomById(P, lastRoom)) lastRoom = P.startRoom || P.entryRoom || (P.rooms[0] || {}).id;
    T.emit("tour:built", { P });
  }

  // wall colours and wallpaper: saved with the tour where this viewer may write, else on this device
  T.saveWalls = async function (walls, fp) {
    T.state = Object.assign({}, T.state, { walls });
    if (db) { try { await db.doc("tour/state").set(sharedState(T.state)); return "saved"; } catch { /* keep it locally */ } }
    try { localStorage.setItem("tour-walls", JSON.stringify({ fp, walls })); return "local"; } catch (e) { return "none"; }
  };

  // furniture layout: saved with the tour where this viewer may write, else on this device
  function saveLocalLayout(state) {
    try {
      localStorage.setItem("tour-layout", JSON.stringify({ fp: layoutFp(state), items: state.layout }));
      return "local";
    } catch { return "none"; }
  }
  // Reset room appends its pieces after the other rooms. Order alone isn't a furniture edit.
  const layoutSignature = items => JSON.stringify(items.map(item => JSON.stringify(item)).sort());
  T.saveLayout = async function (items) {
    const photos = clone(items.filter(isPhoto)), layout = items.filter(f => !isPhoto(f));
    const previous = T.state.layout || originalItems(T.state).filter(f => f.type !== "art");
    // Queued writes share the last committed snapshot, even when an add
    // immediately followed by Undo hasn't written its first object yet.
    if (photos.length && !T.state.photoObjects) T.state = { ...T.state, photoObjects: [] };
    const local = T.state.photoObjects
      ? T.storePhotoObjects(photoKey(T.state), photos, T.state.photoObjects).catch(() => "none")
      : null;
    // A local photo edit is not a manual furniture arrangement.
    if (layoutSignature(layout) === layoutSignature(previous)) return local || "local";
    T.state.layout = clone(layout);
    const state = sharedState(T.state);
    if (db) {
      try { await db.doc("tour/state").set(state); return local || "saved"; }
      catch { /* keep it locally */ }
    }
    const result = saveLocalLayout(state);
    return result === "none" ? result : local || result;
  };
  T.originalFurnishing = () => clone(originalItems(T.state).filter(f => f.type !== "art"));

  // used by Add photos: save the new state, then rebuild and return to a room
  T.applyState = async function (state, roomId, { replacePhotos = false } = {}) {
    const prev = T.state;
    // keep a rearranged layout in step: a new floor plan starts afresh, a refurnished room takes its new pieces
    if (state && Array.isArray(state.layout) && prev) {
      state = Object.assign({}, state);
      if (JSON.stringify(state.plan || null) !== JSON.stringify(prev.plan || null)) delete state.layout;
      else {
        const was = prev.rooms || {}, now = state.rooms || {};
        let items = state.layout;
        for (const id in now) {
          const a = now[id] && now[id].furnishing, b = was[id] && was[id].furnishing;
          if (Array.isArray(a) && JSON.stringify(a) !== JSON.stringify(b || null)) items = items.filter((f) => f.room !== id).concat(clone(a).filter((f) => f.type !== "art"));
        }
        state.layout = items;
      }
    }
    // Only a listing reset or its undo should replace the latest local photo edits.
    const samePlan = photoKey(state) === photoKey(prev);
    if (samePlan && !replacePhotos) state = { ...state, photoObjects: prev.photoObjects, sweeps: prev.sweeps };
    const sweepSave = replacePhotos && (!samePlan || prev.sweeps?.length || state.sweeps?.length)
      ? T.storeCapture(sweepKey(state), state.sweeps || null).catch(() => "none")
      : null;
    const photoSave = replacePhotos && (!samePlan || prev.photoObjects?.length || state.photoObjects?.length)
      ? T.storePhotoObjects(photoKey(state), state.photoObjects || []).catch(() => "none")
      : null;
    T.state = state;
    P = T.compose(state);
    if (roomId) lastRoom = roomId;
    mountAll();
    setMode(mode || insideMode, true);
    T.emit("tour:room", { roomId: lastRoom });
    if (db) {
      try { await db.doc("tour/state").set(sharedState(state)); }
      catch (e) { return { saved: false, error: e, prev }; }
      return { saved: (await photoSave) !== "none" && (await sweepSave) !== "none", prev };
    }
    if (state.layout) saveLocalLayout(state);
    return { saved: false, prev };
  };

  // open a different home in place: a project as the website sends it (fromVeduta), or null for the sample flat
  T.openHome = async function (project) {
    if (!project) T.embedConfig = null;
    BASE = project ? await T.fromVeduta(project) : await T.loadProperty();
    T.state = { plan: null, rooms: {} };
    P = T.compose(T.state); lastRoom = P.startRoom || P.entryRoom;
    mountAll(); setMode("walk", true);
    T.emit("tour:room", { roomId: lastRoom });
  };

  let saw = null;
  try { saw = localStorage.getItem("tour-plan"); } catch (e) {}
  showPlan(saw ? saw === "shown" : !window.matchMedia("(max-width: 760px)").matches);
  // the scanned models are small; wait briefly so the first furniture is built with them
  if (T.Models) await Promise.race([T.Models.load(), new Promise((r) => setTimeout(r, 4000))]);
  mountAll();

  T.on("tour:room", ({ roomId }) => {
    lastRoom = roomId;
    if (mode === "street") setMode(insideMode);
    else setHash((mode === "photos" ? "photos-" : "room-") + roomId);
  }, { persistent: true });
  T.on("tour:outside", () => setMode("street"), { persistent: true });
  T.on("tour:photo", ({ roomId }) => { lastRoom = roomId; setMode("photos"); }, { persistent: true });

  buttons.walk.addEventListener("click", () => setMode("walk"));
  buttons.photos.addEventListener("click", () => setMode("photos"));
  buttons.street.addEventListener("click", () => T.emit("tour:outside"));
  editBtn.addEventListener("click", () => {
    const on = editBtn.getAttribute("aria-pressed") !== "true";
    editBtn.setAttribute("aria-pressed", String(on));
    T.emit("tour:edit", { on });
  });

  function route() {
    const h = location.hash.slice(1);
    if (hashState !== null && h === hashState) return;
    if (h === "street") return T.emit("tour:outside");
    const m = /^(room|photos)-(.+)$/.exec(h);
    const id = m && T.roomById(P, m[2]) ? m[2] : P.startRoom || P.entryRoom;
    setMode(m && m[1] === "photos" ? "photos" : P.startView === "street" && !m ? "street" : insideMode);
    T.emit("tour:room", { roomId: id });
  }
  window.addEventListener("hashchange", route);
  route();
  T.emit("tour:ready", {});
})();
