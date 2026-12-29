// Floor plans and photo setups the walk-through is checked against (qa/run.mjs). Rooms are rectangles in
// metres from the plan's top-left, the shape the backend's match response gives the tour.
const R = (id, name, x, y, width, depth) => ({ id, name, x, y, width, depth });
const IMG = "/tour/img/";
const mayfair = { living: [IMG + "reception-1.jpg", IMG + "reception-2.jpg", IMG + "reception-3.jpg"], bedroom: [IMG + "principal-bed-1.jpg"], bathroom: [IMG + "principal-bath-1.jpg"], terrace: [IMG + "terrace-1.jpg"], other: [IMG + "tv-1.jpg"] };

export const CASES = [
  {
    id: "studio", title: "Studio flat", note: "one open room, shower room, hall; no photos; no plan image",
    plan: { width: 6.5, depth: 5.2, rooms: [R("studio", "Studio", 0, 0, 6.5, 3.6), R("shower", "Shower room", 0, 3.6, 2.4, 1.6), R("hall", "Entrance hall", 2.4, 3.6, 4.1, 1.6)] },
    photos: "none", planImage: false,
  },
  {
    id: "two-bed", title: "Two-bed flat (the mock backend's plan)", note: "drawn plan image; Mayfair photos in living, bed, bath",
    plan: { width: 10, depth: 7, rooms: [R("living", "Living room", 0, 0, 6, 4), R("kitchen", "Kitchen", 6, 0, 4, 4), R("bed1", "Bedroom 1", 0, 4, 5, 3), R("bath", "Bathroom", 5, 4, 2, 3), R("bed2", "Bedroom 2", 7, 4, 3, 3)] },
    photos: "mayfair", planImage: true, furnish: "mock",
  },
  {
    id: "terrace-house", title: "Victorian terraced house, ground floor", note: "long and narrow, garden patio; photos are plain colour cards",
    plan: { width: 5, depth: 16.8, north: 200, rooms: [R("front", "Front reception", 0, 0, 3.8, 4.2), R("hall", "Hallway", 3.8, 0, 1.2, 9), R("dining", "Dining room", 0, 4.2, 3.8, 4), R("kitchen", "Kitchen", 0, 8.2, 5, 3.8), R("utility", "Utility", 0, 12, 2.2, 1.8), R("wc", "WC", 2.2, 12, 1.4, 1.8), R("patio", "Garden patio", 0, 13.8, 5, 3)] },
    photos: "cards", planImage: true,
  },
  {
    id: "family-house", title: "Detached family house, ground floor", note: "eight rooms, study, cloakroom; furnish request fails",
    plan: { width: 14, depth: 10, rooms: [R("living", "Living room", 0, 0, 5.5, 5), R("hall", "Entrance hall", 5.5, 0, 3, 4), R("study", "Study", 8.5, 0, 5.5, 4), R("kd", "Kitchen / dining", 0, 5, 8, 5), R("utility", "Utility room", 8, 5, 2.5, 2.5), R("wc", "Cloakroom", 8, 7.5, 2.5, 2.5), R("family", "Family room", 10.5, 4, 3.5, 6), R("landing", "Inner hall", 5.5, 4, 5, 1)] },
    photos: "mayfair", planImage: false, furnish: "fail",
  },
  {
    id: "loft", title: "Warehouse loft", note: "one 18 x 8 m open-plan space; many photos in one room",
    plan: { width: 18, depth: 11, rooms: [R("open", "Open-plan living / kitchen", 0, 0, 18, 8), R("bed", "Bedroom", 0, 8, 6, 3), R("bath", "Bathroom", 6, 8, 3, 3), R("store", "Store", 9, 8, 2, 3)] },
    photos: "many", planImage: true,
  },
  {
    id: "penthouse", title: "Penthouse with roof terrace", note: "en suite, dressing room, big terrace; north-east facing",
    plan: { width: 17, depth: 12, north: 45, rooms: [R("reception", "Reception room", 0, 0, 8, 6), R("kitchen", "Kitchen", 8, 0, 5, 4), R("dining", "Dining room", 8, 4, 5, 4), R("principal", "Principal bedroom", 0, 6, 5, 4.5), R("ensuite", "En suite", 5, 6, 2.5, 2.5), R("dressing", "Dressing room", 5, 8.5, 2.5, 2), R("bed2", "Bedroom 2", 7.5, 8, 5.5, 4), R("terrace", "Roof terrace", 13, 0, 4, 8)] },
    photos: "mayfair", planImage: true, furnish: "mock",
  },
  {
    id: "messy-ai", title: "Flat with sloppy AI measurements", note: "rooms with gaps and overlaps between them; plan image doesn't match",
    plan: { width: 9.2, depth: 8, rooms: [R("living", "Lounge", 0, 0, 5, 4), R("kitchen", "Kitchen", 5.3, 0, 3, 4), R("bed", "Double bedroom", 0, 4.2, 4, 3.5), R("bath", "Bathroom", 3.9, 4.2, 2, 2), R("bed2", "Single bedroom", 6, 4.5, 3, 3)] },
    photos: "portrait", planImage: "offset",
  },
  {
    id: "micro", title: "Micro one-bed", note: "tiny rooms: 2 m box room, 1 m WC",
    plan: { width: 4.6, depth: 6.2, rooms: [R("living", "Living / kitchen", 0, 0, 4.6, 3.2), R("bed", "Bedroom", 0, 3.2, 2.5, 3), R("box", "Box room", 2.5, 3.2, 2.1, 2.1), R("wc", "WC", 2.5, 5.3, 1, 0.9), R("hall", "Hall", 3.5, 5.3, 1.1, 0.9)] },
    photos: "none", planImage: true,
  },
  {
    id: "odd-names", title: "Rooms with unusual names", note: "Snug, Conservatory, Boot room, 'Room 4': names the room typer doesn't know",
    plan: { width: 12, depth: 8, rooms: [R("r1", "Snug", 0, 0, 4, 4), R("r2", "Conservatory", 4, 0, 5, 4), R("r3", "Boot room", 9, 0, 3, 3), R("r4", "Room 4", 0, 4, 6, 4), R("r5", "Space", 6, 4, 6, 4), R("r6", "Larder", 9, 3, 3, 1)] },
    photos: "cards", planImage: false,
  },
  {
    id: "bungalow", title: "Twelve-room bungalow", note: "grid of rooms, three bedrooms, two baths; south-west facing",
    plan: { width: 16, depth: 12, north: 225, rooms: [R("hall", "Hallway", 6, 0, 2, 12), R("living", "Sitting room", 0, 0, 6, 5), R("dining", "Dining room", 0, 5, 6, 3.5), R("kitchen", "Kitchen", 0, 8.5, 6, 3.5), R("bed1", "Bedroom 1", 8, 0, 4.5, 4), R("ens", "Ensuite", 12.5, 0, 3.5, 2), R("dress", "Wardrobe", 12.5, 2, 3.5, 2), R("bed2", "Bedroom 2", 8, 4, 4.5, 4), R("bed3", "Bedroom 3", 12.5, 4, 3.5, 4), R("bath", "Family bathroom", 8, 8, 3.5, 4), R("office", "Home office", 11.5, 8, 4.5, 4)] },
    photos: "mayfair", planImage: true, furnish: "mock",
  },
  {
    id: "outbuildings-offset", title: "House with outbuildings that barely face it", note: "garage facing the hall's front door, garage overlapping the kitchen by a metre, garden cabin facing a window",
    plan: { width: 20, depth: 24, rooms: [
      R("hall", "Hall", 6, 9, 2, 7), R("living", "Living room", 2, 9, 4, 4), R("kitchen", "Kitchen", 2, 13, 4, 3), R("bed1", "Bedroom 1", 8, 9, 4, 3.5), R("bath", "Bathroom", 8, 12.5, 4, 3.5),
      R("garage", "Garage", 5.5, 0, 3, 4), R("garage2", "Garage 2", 0, 21, 3, 3), R("cabin", "Garden Cabin", 16, 9, 3.5, 3.5),
    ] },
    photos: "none", planImage: false,
  },
  {
    id: "outbuildings", title: "House with a garage, a shed and an annexe drawn apart from it", note: "garage straight across a drive, shed off one corner, two-room annexe behind; reached by paths outside",
    plan: { width: 17, depth: 16.5, rooms: [R("hall", "Hall", 4, 0, 2, 7), R("living", "Living room", 0, 0, 4, 4), R("kitchen", "Kitchen", 0, 4, 4, 3), R("bed1", "Bedroom 1", 6, 0, 4, 3.5), R("bath", "Bathroom", 6, 3.5, 4, 3.5), R("garage", "Garage", 14, 1, 3, 5.5), R("shed", "Garden shed", 12, 9.5, 2.5, 2.5), R("annexe", "Annexe", 1, 11.5, 4.5, 4), R("annexe-shower", "Annexe shower room", 5.5, 11.5, 2, 2.5)] },
    photos: "none", planImage: false,
  },
];

// photos per room type for each setup
export function photosFor(c, rooms, typeOf) {
  const out = {};
  const cardColors = ["#c9b79c", "#7d8a99", "#e6d9c9", "#a9b4a3", "#d9d4c7"];
  rooms.forEach((r, i) => {
    const t = typeOf(r.name);
    let list = [];
    if (c.photos === "mayfair") list = mayfair[t] || [];
    if (c.photos === "many") list = r.id === "open" ? [...mayfair.living, ...mayfair.other, ...mayfair.terrace, IMG + "exterior.jpg", ...mayfair.bedroom] : (mayfair[t] || []).slice(0, 1);
    if (c.photos === "cards") list = [card(cardColors[i % cardColors.length], r.name, 1600, 1200)];
    if (c.photos === "portrait") list = i % 2 ? [card(cardColors[i % 5], r.name, 900, 1600)] : (mayfair[t] || []).slice(0, 1);
    if (list.length) out[r.id] = list.map((url, k) => ({ id: `${r.id}-${k}`, url, name: `${r.id}-${k}.jpg` }));
  });
  return out;
}

function card(color, label, w, h) {
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const x = cv.getContext("2d"); x.fillStyle = color; x.fillRect(0, 0, w, h);
  x.fillStyle = "rgba(0,0,0,.4)"; x.font = `${Math.round(h / 12)}px sans-serif`; x.fillText(label, w * 0.08, h * 0.5);
  return cv.toDataURL("image/jpeg", 0.85);
}

// A floor plan drawing like an estate agent's: thick walls, door gaps, thin window lines, labels and sizes.
// "offset" draws it with a wide border and the rooms nudged, the way screenshots and sloppy measurements come.
export async function planImageFor(c) {
  const ppm = 60, pad = c.planImage === "offset" ? 140 : 50, jitter = c.planImage === "offset" ? 0.35 : 0;
  const W = Math.round(c.plan.width * ppm + 2 * pad), H = Math.round(c.plan.depth * ppm + 2 * pad + 60);
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const x = cv.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, W, H);
  const px = (m) => pad + m * ppm;
  c.plan.rooms.forEach((r, i) => {
    const j = jitter * (i % 2 ? 1 : -1);
    const x0 = px(r.x + j), y0 = px(r.y), w = r.width * ppm, h = r.depth * ppm;
    x.fillStyle = /terrace|patio|balcony/i.test(r.name) ? "#e7f2df" : "#f6f1e8"; x.fillRect(x0, y0, w, h);
    x.strokeStyle = "#111"; x.lineWidth = /terrace|patio/i.test(r.name) ? 2 : 9; x.strokeRect(x0, y0, w, h);
    x.fillStyle = "#222"; x.font = "bold 15px sans-serif"; x.textAlign = "center";
    x.fillText(r.name, x0 + w / 2, y0 + h / 2 - 6);
    x.font = "12px sans-serif"; x.fillText(`${r.width.toFixed(2)} x ${r.depth.toFixed(2)} m`, x0 + w / 2, y0 + h / 2 + 12);
  });
  // door gaps between rooms that share a wall (single-door rule for bathrooms, WCs, wardrobes, utilities)
  const rs = c.plan.rooms;
  const kind = (n) => /en.?suite/i.test(n) ? "ensuite" : /bath|shower|wc|toilet|cloak/i.test(n) ? "bath" : /wardrobe|dressing|store|pantry|utility/i.test(n) ? "closet" : /hall|landing|corridor|entry|foyer/i.test(n) ? "hall" : /bed|master|principal/i.test(n) ? "bed" : /terrace|patio|balcony/i.test(n) ? "terrace" : "pub";
  const single = (k) => k === "ensuite" || k === "bath" || k === "closet";
  const edges = [];
  for (let a = 0; a < rs.length; a++) for (let b = a + 1; b < rs.length; b++) {
    const A = rs[a], B = rs[b];
    if (Math.abs(A.x + A.width - B.x) < 0.05 || Math.abs(B.x + B.width - A.x) < 0.05) {
      const lo = Math.max(A.y, B.y), hi = Math.min(A.y + A.depth, B.y + B.depth);
      if (hi - lo > 1.2) { const xm = Math.abs(A.x + A.width - B.x) < 0.05 ? B.x : A.x; edges.push({ a, b, span: hi - lo, draw: () => { x.fillStyle = "#f6f1e8"; x.fillRect(px(xm) - 6, px((lo + hi) / 2 - 0.42), 12, 0.84 * ppm); } }); }
    } else if (Math.abs(A.y + A.depth - B.y) < 0.05 || Math.abs(B.y + B.depth - A.y) < 0.05) {
      const lo = Math.max(A.x, B.x), hi = Math.min(A.x + A.width, B.x + B.width);
      if (hi - lo > 1.2) { const ym = Math.abs(A.y + A.depth - B.y) < 0.05 ? B.y : A.y; edges.push({ a, b, span: hi - lo, draw: () => { x.fillStyle = "#f6f1e8"; x.fillRect(px((lo + hi) / 2 - 0.42), px(ym) - 6, 0.84 * ppm, 12); } }); }
    }
  }
  const chosen = new Set(), ks = rs.map((r) => kind(r.name));
  edges.forEach((e, i) => {
    const ka = ks[e.a], kb = ks[e.b];
    if (single(ka) || single(kb) || (ka === "bed" && kb === "bed")) return;
    if (ka === "hall" || kb === "hall" || ((ka === "pub" || ka === "terrace") && (kb === "pub" || kb === "terrace"))) chosen.add(i);
  });
  rs.forEach((r, idx) => {
    if (ks[idx] !== "bed") return;
    if ([...chosen].some((i) => edges[i].a === idx || edges[i].b === idx)) return;
    const cs = edges.map((e, i) => ({ e, i, ok: e.a === idx ? ks[e.b] : e.b === idx ? ks[e.a] : null })).filter((q) => q.ok === "pub" || q.ok === "hall").sort((u, v) => v.e.span - u.e.span);
    if (cs[0]) chosen.add(cs[0].i);
  });
  rs.forEach((r, idx) => {
    if (!single(ks[idx])) return;
    const k = ks[idx];
    const score = (o) => k === "ensuite" || k === "closet" ? (o === "bed" ? 30 : o === "hall" ? 20 : 5) : (o === "hall" ? 40 : o === "pub" ? 25 : o === "bed" ? 15 : 5);
    const cs = edges.map((e, i) => ({ e, i, ok: e.a === idx ? ks[e.b] : e.b === idx ? ks[e.a] : null })).filter((q) => q.ok && q.ok !== "terrace").sort((u, v) => score(v.ok) - score(u.ok) || v.e.span - u.e.span);
    if (cs[0]) chosen.add(cs[0].i);
  });
  chosen.forEach((i) => edges[i].draw());
  x.fillStyle = "#111"; x.font = "13px sans-serif"; x.textAlign = "left";
  x.fillText(`${c.title}. Approximate gross internal area. Not to scale.`, pad, H - 25);
  return cv.toDataURL("image/png");
}

// what the backend's furnish call would say it saw in the Mayfair photos, by room type
const HOUSE = { trim: "#2b211b", window_frame: "#4b3a2c", wood: "#3d2c21", metal: "brass" };
export const FURNISH = {
  living: {
    floor: "oak", walls: "#ece7dd", style: { ...HOUSE, floor_pattern: "herringbone", ceiling: "tray", window_type: "full", curtains: "curtains", curtain_color: "#b9ab97" },
    items: [
      { type: "rug", x: 0.5, y: 0.52, faces: "down", w: 3.2, d: 2.4, color: "#e2dcd1" }, { type: "sofa", x: 0.5, y: 0.82, faces: "up", len: 2.5, color: "#e0d8ca", accent: ["#8a7560", "#2c3550", "#d8cdbd"] },
      { type: "coffeeRound", x: 0.5, y: 0.52, faces: "down", r: 0.55 }, { type: "armchair", x: 0.2, y: 0.45, faces: "right", color: "#d6cbbb", accent: ["#2c3550"] }, { type: "armchair", x: 0.8, y: 0.45, faces: "left", color: "#d6cbbb", accent: ["#2c3550"] },
      { type: "sideboard", x: 0.5, y: 0.06, faces: "down", len: 2, color: "#1d4f86" }, { type: "ottoman", x: 0.7, y: 0.2, faces: "down", w: 0.8, d: 0.7, color: "#1f6b78" },
    ],
  },
  bedroom: {
    floor: "carpet", walls: "#e6dfd4", style: { ...HOUSE, ceiling: "tray", curtains: "curtains", curtain_color: "#b9ab97", window_type: "full" },
    items: [{ type: "bed", x: 0.45, y: 0.35, faces: "down", w: 1.8, d: 2.1, color: "#b9ad9b", accent: ["#6b5038"] }, { type: "nightstand", x: 0.15, y: 0.1, faces: "down" }, { type: "nightstand", x: 0.75, y: 0.1, faces: "down" }, { type: "bench", x: 0.45, y: 0.72, faces: "down", len: 1.4, color: "#d8cdb9" }, { type: "wardrobe", x: 0.92, y: 0.5, faces: "left", len: 1.6 }],
  },
  bathroom: { floor: "stone", walls: "#e6d9c4", style: { ...HOUSE, tiles: "travertine", metal: "chrome" }, items: [{ type: "bath", x: 0.5, y: 0.15, faces: "down", len: 1.6 }, { type: "vanity", x: 0.5, y: 0.9, faces: "up", len: 1.0 }] },
  kitchen: { floor: "tile", walls: "#eef0ec", items: [{ type: "counter", x: 0.5, y: 0.08, faces: "down", len: 3 }, { type: "table", x: 0.5, y: 0.62, faces: "down", w: 1.4, d: 0.8 }] },
};
