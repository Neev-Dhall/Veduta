/* For the shared preview page only (qa/preview/build.sh), not the website: a menu of example homes, and "Your own",
   which builds a flat from a floor plan and photos the way veduta.uk does, with Claude standing in for the backend's
   vision model (same questions, same answers, same code from there on). */
(function () {
  const T = window.Tour, el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const css = document.createElement("style"); css.textContent = `
    .hm-panel { position: absolute; z-index: 9; left: 0; right: 0; top: 0; bottom: 0; display: grid; place-items: center; background: rgba(12,9,7,.62); padding: calc(12px + env(safe-area-inset-top, 0px)) 12px calc(12px + env(safe-area-inset-bottom, 0px)); }
    .hm-panel[hidden] { display: none; }
    .hm-card { width: min(520px, 100%); max-height: 100%; overflow: auto; background: #1d1813; color: #f3ede2; border-radius: 16px; padding: 18px; box-shadow: 0 20px 60px rgba(0,0,0,.5); }
    .hm-card h2 { margin: 0 0 4px; font-size: 20px; } .hm-card h3 { margin: 18px 0 6px; font-size: 16px; } .hm-card p { margin: 0 0 10px; font-size: 14px; line-height: 1.45; color: #cfc5b6; }
    .hm-list { display: grid; gap: 8px; } .hm-list button { text-align: left; border: 1px solid #4a3f34; background: #29221b; color: inherit; border-radius: 10px; padding: 11px 13px; min-height: 44px; font: inherit; font-size: 15px; cursor: pointer; } .hm-list button span { display: block; font-size: 13px; color: #b9ad9c; }
    .hm-list button[aria-current=true] { border-color: #c9a46a; }
    .hm-pick { display: block; border: 1px dashed #6d5d4b; border-radius: 10px; padding: 12px; margin: 0 0 8px; font-size: 15px; cursor: pointer; } .hm-pick input { position: absolute; opacity: 0; width: 1px; height: 1px; } .hm-pick:focus-within { outline: 2px solid #c9a46a; }
    .hm-go { border: 0; border-radius: 999px; background: #c9a46a; color: #1d1813; font: inherit; font-weight: 600; font-size: 15px; padding: 11px 20px; min-height: 44px; cursor: pointer; } .hm-go:disabled { opacity: .45; cursor: default; }
    .hm-close { float: right; border: 0; background: none; color: inherit; font: inherit; font-size: 15px; padding: 6px; min-height: 44px; margin: -10px -6px 0 0; cursor: pointer; } .hm-status { min-height: 20px; margin-top: 10px !important; }`;
  document.head.append(css);

  const R = (id, name, x, y, width, depth) => ({ id, name, x, y, width, depth });
  const HOMES = [
    { id: "sample", title: "The sample flat", note: "Clarges, Mayfair, finished by hand" },
    { id: "ownstyle", title: "Two-bed flat, in the Mayfair photos’ style", note: "A different plan with the sample flat’s photos: it takes on their look", photos: true, plan: { width: 10, depth: 7, rooms: [R("living", "Living room", 0, 0, 6, 4), R("kitchen", "Kitchen", 6, 0, 4, 4), R("bed1", "Bedroom 1", 0, 4, 5, 3), R("bath", "Bathroom", 5, 4, 2, 3), R("bed2", "Bedroom 2", 7, 4, 3, 3)] } },
    { id: "terrace", title: "Victorian terrace, ground floor", note: "Plan only, no photos", plan: { width: 5, depth: 16.8, north: 200, rooms: [R("front", "Front reception", 0, 0, 3.8, 4.2), R("hall", "Hallway", 3.8, 0, 1.2, 9), R("dining", "Dining room", 0, 4.2, 3.8, 4), R("kitchen", "Kitchen", 0, 8.2, 5, 3.8), R("utility", "Utility", 0, 12, 2.2, 1.8), R("wc", "WC", 2.2, 12, 1.4, 1.8), R("patio", "Garden patio", 0, 13.8, 5, 3)] } },
    { id: "family", title: "Family house, ground floor", note: "Plan only, no photos", plan: { width: 14, depth: 10, rooms: [R("living", "Living room", 0, 0, 5.5, 5), R("hall", "Entrance hall", 5.5, 0, 3, 5), R("study", "Study", 8.5, 0, 5.5, 5), R("kd", "Kitchen / dining", 0, 5, 8, 5), R("utility", "Utility room", 8, 5, 2.5, 2.5), R("wc", "Cloakroom", 8, 7.5, 2.5, 2.5), R("family", "Family room", 10.5, 5, 3.5, 5)] } },
    { id: "studio", title: "Studio flat", note: "Plan only, no photos", plan: { width: 6.5, depth: 5.2, rooms: [R("studio", "Studio", 0, 0, 6.5, 3.6), R("shower", "Shower room", 0, 3.6, 2.4, 1.6), R("hall", "Entrance hall", 2.4, 3.6, 4.1, 1.6)] } },
  ];
  const MAYFAIR = { living: ["reception-1", "reception-2", "reception-3"], bed1: ["principal-bed-1"], bath: ["principal-bath-1"] };
  const HOUSE = { trim: "#2b211b", window_frame: "#4b3a2c", wood: "#3d2c21", metal: "brass" };
  const SAID = {   // what the vision model says about those photos, so this example needs no one to ask
    living: { floor: "oak", walls: "#ece7dd", style: { ...HOUSE, floor_pattern: "herringbone", ceiling: "tray", window_type: "full", curtains: "curtains", curtain_color: "#b9ab97" }, items: [{ type: "rug", x: .5, y: .52, faces: "down", w: 3.2, d: 2.4, color: "#e2dcd1" }, { type: "sofa", x: .5, y: .82, faces: "up", len: 2.5, color: "#e0d8ca", accent: ["#8a7560", "#2c3550", "#d8cdbd"] }, { type: "coffeeRound", x: .5, y: .52, faces: "down", r: .55 }, { type: "armchair", x: .2, y: .45, faces: "right", color: "#d6cbbb", accent: ["#2c3550"] }, { type: "armchair", x: .8, y: .45, faces: "left", color: "#d6cbbb", accent: ["#2c3550"] }, { type: "sideboard", x: .5, y: .06, faces: "down", len: 2, color: "#1d4f86" }, { type: "ottoman", x: .7, y: .2, faces: "down", w: .8, d: .7, color: "#1f6b78" }] },
    bed1: { floor: "carpet", walls: "#e6dfd4", style: { ...HOUSE, ceiling: "tray", curtains: "curtains", curtain_color: "#b9ab97", window_type: "full" }, items: [{ type: "bed", x: .45, y: .35, faces: "down", w: 1.8, d: 2.1, color: "#b9ad9b", accent: ["#6b5038"] }, { type: "nightstand", x: .15, y: .1, faces: "down" }, { type: "nightstand", x: .75, y: .1, faces: "down" }, { type: "bench", x: .45, y: .72, faces: "down", len: 1.4, color: "#d8cdb9" }] },
    bath: { floor: "stone", walls: "#e6d9c4", style: { ...HOUSE, tiles: "travertine", metal: "chrome" }, items: [{ type: "bath", x: .5, y: .15, faces: "down", len: 1.6 }, { type: "vanity", x: .5, y: .9, faces: "up", len: 1 }] },
  };

  let answer = async () => { throw { message: "no photos" }; }, current = "sample";
  T.embedRequest = (type, data) => (type === "veduta:furnish" ? answer(data.roomId) : Promise.reject({ message: "Not available in this preview" }));
  const project = (h, photos) => ({ projectId: "home-" + h.id, title: h.title.split(",")[0], address: "", plan: h.plan, planImage: h.planImage || null, planIsImage: !!h.planImage, photos: photos || {}, panoramas: {} });

  // ---- the menu ----
  const btn = el("button", "mode-homes pill-btn", "Homes"); btn.type = "button"; document.querySelector(".app-controls").prepend(btn);
  const panel = el("div", "hm-panel"); panel.hidden = true; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "Choose a home");
  const card = el("div", "hm-card"), close = el("button", "hm-close", "Close"), list = el("div", "hm-list"), status = el("p", "hm-status"); close.type = "button"; status.setAttribute("aria-live", "polite");
  card.append(close, el("h2", null, "Homes"), el("p", null, "The sample flat was finished by hand. The others are built automatically from a floor plan. The light can take a minute to settle the first time."), list);
  document.querySelector(".app-main").append(panel); panel.append(card);
  const show = (on) => { panel.hidden = !on; if (on) close.focus(); else btn.focus(); };
  btn.addEventListener("click", () => show(true)); close.addEventListener("click", () => show(false)); panel.addEventListener("click", (e) => { if (e.target === panel) show(false); }); panel.addEventListener("keydown", (e) => { if (e.key === "Escape") show(false); });
  const mark = () => [...list.children].forEach((b) => b.setAttribute("aria-current", String(b.dataset.id === current)));
  async function open(id, make) {
    try { status.textContent = "Building…"; await new Promise((r) => setTimeout(r, 30)); await make(); current = id; mark(); status.textContent = ""; show(false); }
    catch (e) { console.error(e); status.textContent = "That home couldn’t be built. Please try another."; }
  }
  HOMES.forEach((h) => {
    const b = el("button", null, h.title); b.type = "button"; b.dataset.id = h.id; b.append(el("span", null, h.note));
    b.addEventListener("click", () => open(h.id, () => {
      if (!h.plan) return T.openHome(null);
      answer = async (id) => { if (SAID[id]) return SAID[id]; throw {}; };
      const ph = h.photos ? Object.fromEntries(Object.entries(MAYFAIR).map(([r, l]) => [r, l.map((n) => ({ id: n, name: n + ".jpg", url: `img/${n}.jpg` }))])) : {};
      return T.openHome(project(h, ph));
    })); list.append(b);
  });
  mark();

  // ---- your own floor plan and photos ----
  const own = el("section"); own.innerHTML = `<h3>Your own</h3><p>Choose a floor plan image and photos of the rooms. Claude reads the plan, matches each photo to a room and describes the furniture and finishes. Your images are sent to Claude to be read, which counts towards your usage. Nothing is saved: the home is gone when you close the page.</p>
    <label class="hm-pick"><input type="file" class="hm-plan" accept="image/png,image/jpeg,image/webp"><span>Choose a floor plan image</span></label>
    <label class="hm-pick"><input type="file" class="hm-photos" accept="image/png,image/jpeg,image/webp" multiple><span>Choose photos (optional, up to 12)</span></label><button type="button" class="hm-go" disabled>Build it in 3D</button>`;
  const planIn = own.querySelector(".hm-plan"), photosIn = own.querySelector(".hm-photos"), go = own.querySelector(".hm-go"); let sample = null;
  card.append(own, status); own.hidden = true;
  planIn.addEventListener("change", () => { const f = planIn.files[0]; planIn.nextElementSibling.textContent = f ? f.name : "Choose a floor plan image"; go.disabled = !f; });
  photosIn.addEventListener("change", () => { const n = Math.min(12, photosIn.files.length); photosIn.nextElementSibling.textContent = n ? `${n} photo${n > 1 ? "s" : ""} chosen` : "Choose photos (optional, up to 12)"; });

  // phone photos are far bigger than needed: shrink before sending
  async function shrink(file, side) {
    const im = await createImageBitmap(file, { imageOrientation: "from-image" }), k = Math.min(1, side / Math.max(im.width, im.height)), c = document.createElement("canvas"); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height);
    return { blob: await new Promise((r) => c.toBlob(r, "image/jpeg", 0.86)), url: c.toDataURL("image/jpeg", 0.88) };
  }
  const PLAN = (n) => `The first image is a home's floor plan${n ? `; the other ${n} image(s), numbered 1 to ${n} in order, are photos of its rooms` : ""}.
List every room on the plan, including bathrooms, en suites, WCs, halls, landings and outdoor terraces or balconies. Name unlabelled rooms by type and place (for example "En suite (Bedroom 1)"). For each give "box": [ymin, xmin, ymax, xmax], just inside its walls, on a 0-1000 scale across the plan image, and "width" (left to right) and "depth" (top to bottom) in metres, from the sizes printed on the plan, else estimated (a door is about 0.8 m wide). Names must be unique. If several floors are shown, use only the main living floor.
Also give "width" and "depth" of the whole floor in metres, "north" (degrees clockwise from straight up that the north arrow points, or null) and "level" (such as "Second floor", or null).${n ? `
For each photo say which room it shows, using the room's exact name, or null if none.` : ""}
Return only JSON: {"width": m, "depth": m, "north": null, "level": null, "rooms": [{"name": "", "box": [0,0,0,0], "width": m, "depth": m}]${n ? ', "photos": [{"photo": 1, "room": "" }]' : ""}}`;
  const ROOM = (name, w, d, n) => `These ${n} photo(s) show the ${name} of a home. On the floor plan the room is about ${w.toFixed(1)} m wide (x, left to right) and ${d.toFixed(1)} m deep (y, top to bottom).
List the furniture you can see as a plan view of the room, placed where it plausibly stands, each real object once, at most 20 items. Allowed types: ${Object.entries(T.uploadsInternals.ITEM_TYPES).map(([k, v]) => `${k} (${v})`).join("; ")}.
Also give the floor ("oak", "dark-oak", "carpet", "stone", "tile" or null), the main wall paint colour, and under "style" only the finishes you can actually see: floor_pattern ("boards" or "herringbone"), ceiling ("flat", "tray", "cornice" or "beams"), window_type ("casement", "sash" or "full" for floor-to-ceiling), curtains ("none", "curtains", "blinds" or "shutters"), metal ("brass", "chrome", "black" or "nickel"), tiles ("none", "travertine", "marble", "porcelain" or "metro"), and colours: floor_color, trim (skirting and door frames), window_frame, wood (furniture), curtain_color, tile_color, cabinet_color, island_color, worktop_color. All colours as #rrggbb in neutral daylight.
Return only JSON: {"floor": "", "walls": "#rrggbb", "style": {}, "items": [{"type": "", "x": 0-1, "y": 0-1, "faces": "up"|"down"|"left"|"right", "len": m, "w": m, "d": m, "r": m, "color": "#rrggbb", "accent": ["#rrggbb"]}]}. x and y are the object's centre as fractions of the room (0 = left or top wall); faces is where its front points on the plan. Leave out sizes you can't judge.`;
  const why = (e) => ({ not_granted: "Claude wasn’t allowed to look at the images. Choose Allow when asked.", rate_limited: "Too many requests at once. Wait a minute and try again.", image_rejected: "One of the images couldn’t be read. Use JPEG, PNG or WebP.", refused: "Claude declined to look at these images." })[e && e.code] || (e && e.plain) || "That didn’t work. Please try again.";

  go.addEventListener("click", async () => {
    const file = planIn.files[0]; if (!file) return; go.disabled = true;
    try {
      status.textContent = "Preparing your images…";
      const plan = await shrink(file, 1800), shots = []; for (const f of [...photosIn.files].slice(0, 12)) { try { shots.push(Object.assign(await shrink(f, 1100), { name: f.name })); } catch (e) { /* not an image the browser can open */ } }
      const max = Math.max(1, (sample.max || 5) - 1), use = shots.slice(0, max);
      status.textContent = "Claude is reading the floor plan. This can take a minute…";
      const read = await sample.ask.json(PLAN(use.length), { images: [plan.blob, ...use.map((s) => s.blob)], modelTier: "default" });
      const rooms = ((read && read.rooms) || []).filter((r) => Array.isArray(r.box) && r.box.length === 4 && +r.width > 0.4 && +r.depth > 0.4).slice(0, 40); if (!rooms.length) throw { plain: "No rooms could be read from that image. Use a floor plan with the rooms labelled." };
      const id = new Set(), W = +read.width || Math.max(...rooms.map((r) => +r.width)) * 2, D = +read.depth || Math.max(...rooms.map((r) => +r.depth)) * 2;
      const list2 = rooms.map((r, i) => { let k = String(r.name || "Room " + (i + 1)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "room"; while (id.has(k)) k += "-2"; id.add(k); const [y0, x0, y1, x1] = r.box.map((v) => Math.min(1000, Math.max(0, +v || 0)) / 1000); return { id: k, name: String(r.name || "Room").slice(0, 40), x: x0 * W, y: y0 * D, width: +r.width, depth: +r.depth, box: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)] }; });
      const photos = {}; (read.photos || []).forEach((p) => { const s = use[(+p.photo || 0) - 1], r = list2.find((q) => q.name === p.room); if (s && r) (photos[r.id] ||= []).push({ id: s.name, name: s.name, url: s.url, blob: s.blob }); });
      answer = async (rid) => { const r = list2.find((q) => q.id === rid), ph = photos[rid]; if (!r || !ph) throw {}; return sample.ask.json(ROOM(r.name, r.width, r.depth, ph.length), { images: ph.slice(0, max).map((p) => p.blob), modelTier: "default" }); };
      status.textContent = "Building the 3D home…";
      const h = { id: "own-" + Date.now(), title: "Your floor plan", planImage: plan.url, plan: { width: W, depth: D, rooms: list2, level: read.level || undefined, north: Number.isFinite(read.north) ? read.north : undefined } };
      await T.openHome(project(h, photos)); current = "own"; mark(); status.textContent = ""; show(false);
    } catch (e) { console.error(e); status.textContent = why(e); }
    finally { go.disabled = !planIn.files.length; }
  });
  (async () => { try { const ask = window.claude && window.claude.use && (await window.claude.use("sample")); const lim = ask && (await ask.limits()); if (!lim || !lim.images) return; sample = { ask, max: lim.images.maxCount }; own.hidden = false; } catch (e) { /* the examples still work */ } })();
})();
