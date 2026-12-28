/* How tall the property's building is, which floor the flat is on, and so how far up you are when you look out.
   Everything is worked out from the address:

     where     property.location {lat, lng}, else the address looked up (Google's geocoder when there is a Maps key,
               then OpenStreetMap's, then the postcode's centre from postcodes.io)
     building  the backend's /building (laser-surveyed height, England) when the tour runs inside Veduta, else
               OpenStreetMap directly: the building's outline with its recorded height or number of storeys, and
               everything standing within 280 m, which becomes the view from the windows (outside.js)
     floor     what the viewer set, else the plan's level, else the listing or address ("Third floor flat"), else a guess

   Heights are only as good as their source, so info.basis says which it was: "surveyed" (laser), "recorded" (a height
   on the map), "storeys" (counted storeys times a typical storey) or "estimated" (from its neighbours or type).
   T.Building.lookup(P) resolves to that info and never rejects: with nothing to go on, info.found is false. */
(function () {
  const T = window.Tour;
  const RADIUS = 280, STOREY = 3.1, EYE = 1.6;
  const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
  const num = (v) => typeof v === "number" && isFinite(v);
  const get = (url, ms, opts) => { const c = new AbortController(), t = setTimeout(() => c.abort(), ms); return fetch(url, Object.assign({ signal: c.signal }, opts)).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).finally(() => clearTimeout(t)); };

  // ---------------------------------------------------------------- which floor
  const WORDS = ["ground", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth"];
  // storeys above the street: -1 basement, 0 ground, 1 first ... "top" for a top-floor flat; null if it doesn't say
  function floorFrom(text) {
    const s = " " + String(text || "").toLowerCase().replace(/[-–]/g, " ") + " ";
    if (/\b(lower ground|basement)\b/.test(s)) return -1;
    if (/\b(penthouse|top floor)\b/.test(s)) return "top";
    const n = /\b(\d{1,2})\s*(?:st|nd|rd|th)\s*(?:floor|storey|level)\b/.exec(s) || /\b(?:floor|level|storey)\s*(\d{1,2})\b/.exec(s);
    if (n) return +n[1];
    const i = WORDS.findIndex((w) => new RegExp(`\\b${w} (?:floor|storey|level)\\b`).test(s));
    if (i >= 0) return i;
    if (/\b(ground floor|garden flat|garden level)\b/.test(s)) return 0;
    return null;
  }
  const ordinal = (n) => (n === -1 ? "Lower ground floor" : n === 0 ? "Ground floor" : `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"} floor`);

  // ---------------------------------------------------------------- where
  const placeKey = (P) => { const l = P.location || {}; return num(l.lat) && num(l.lng) ? `${l.lat.toFixed(5)},${l.lng.toFixed(5)}` : String(P.streetAddress || "").trim().toLowerCase().replace(/\s+/g, " "); };
  async function locate(P) {
    const l = P.location || {};
    if (num(l.lat) && num(l.lng)) return { lat: l.lat, lng: l.lng, exact: true };
    const a = String(P.streetAddress || "").trim();
    if (!a) return null;
    if (T.Outlook && T.Outlook.geocode) { try { const g = await T.Outlook.geocode(a); if (g) return Object.assign(g, { exact: true }); } catch (e) { /* no key, or not found */ } }
    const uk = /\b(uk|united kingdom|england|scotland|wales|london|[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2})\b/i.test(a);
    const osm = async (q) => { const r = await get("https://nominatim.openstreetmap.org/search?" + new URLSearchParams(Object.assign({ format: "jsonv2", limit: "1", q }, uk ? { countrycodes: "gb" } : {})), 9000); return r[0] ? { lat: +r[0].lat, lng: +r[0].lon, exact: /building|house|apartments|residential/.test(r[0].type + r[0].category + (r[0].addresstype || "")) } : null; };
    // map search trips over flat numbers and building names, so try again without them
    const plain = a.replace(/\b(flat|apartment|apt|unit)\s*\w+\s*,?/i, "").replace(/\b([\w ]+ floor)( flat)?\s*,?/i, "").replace(/^[\s,]+/, "");
    for (const q of [...new Set([a, plain])].slice(0, 2)) { try { const r = await osm(q); if (r) return r; } catch (e) { break; } }
    const pc = /\b([a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2})\b/i.exec(a);
    if (pc) { try { const r = await get("https://api.postcodes.io/postcodes/" + encodeURIComponent(pc[1]), 7000); if (r.result) return { lat: r.result.latitude, lng: r.result.longitude, exact: false }; } catch (e) { /* not a current postcode */ } }
    return null;
  }

  // ---------------------------------------------------------------- the buildings
  const metres = (v) => { const m = /([\d.]+)\s*(ft|feet|')?/i.exec(String(v || "")); return m ? +m[1] * (m[2] ? 0.3048 : 1) : NaN; };
  const area = (p) => { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] - p[i][0]) * (p[j][1] + p[i][1]); return a / 2; };
  const inside = (x, y, p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
  const reach = (x, y, p) => { if (inside(x, y, p)) return 0; let m = Infinity; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const [ax, ay] = p[j], dx = p[i][0] - ax, dy = p[i][1] - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))); m = Math.min(m, Math.hypot(x - ax - dx * t, y - ay - dy * t)); } return m; };
  const HOUSE = /^(house|detached|semidetached_house|terrace|bungalow|farm|cabin|villa|hut|cottage)$/;
  const TYPICAL = { bungalow: 1, garage: 1, garages: 1, shed: 1, kiosk: 1, hut: 1, roof: 1, apartments: 4, residential: 4, dormitory: 5, hotel: 6, office: 6, commercial: 5, retail: 3, warehouse: 2, industrial: 2, school: 2, university: 4, hospital: 5 };

  // height of one building from its map tags: [metres, storeys or null, basis]
  function heightOf(t) {
    const h = metres(t.height || t["building:height"]), n = parseFloat(t["building:levels"]), r = parseFloat(t["roof:levels"]) || 0;
    const roof = metres(t["roof:height"]) || (r ? r * 2.6 : HOUSE.test(t.building) && !/flat/.test(t["roof:shape"] || "") ? 2.2 : 0.9);
    if (h > 2 && h < 400) return [h, n > 0 ? n + r : null, "recorded"];
    if (n > 0 && n < 100) return [n * (/office|commercial|hotel/.test(t.building) ? 3.6 : STOREY) + roof, n + r, "storeys"];
    const g = TYPICAL[t.building] || (HOUSE.test(t.building) ? 2 : null);
    return g ? [g * STOREY + roof, g, "type"] : [NaN, null, null];
  }

  // OpenStreetMap elements -> outlines in metres east and north of the property
  function parse(osm, at) {
    const kx = 111320 * Math.cos((at.lat * Math.PI) / 180), ky = 110574;
    const xy = (g) => g.map((q) => [+((q.lon - at.lng) * kx).toFixed(1), +((q.lat - at.lat) * ky).toFixed(1)]);
    const close = (p) => { if (p.length > 1 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) < 0.3) p.pop(); return p; };
    const out = { buildings: [], parts: [], greens: [], water: [], roads: [], trees: [] };
    for (const e of osm.elements || []) {
      const t = e.tags || {};
      if (e.type === "node") { if (t.natural === "tree") out.trees.push(xy([e])[0]); continue; }
      const rings = e.type === "way" ? (e.geometry ? [xy(e.geometry)] : []) : (e.members || []).filter((m) => m.role === "outer" && m.geometry).map((m) => xy(m.geometry));
      for (const ring of rings) {
        if (t.highway) { out.roads.push({ p: ring, w: { primary: 13, trunk: 15, secondary: 10, tertiary: 8.5, residential: 7, unclassified: 7, living_street: 6, service: 4, pedestrian: 6 }[t.highway] || 2.2, foot: /foot|path|steps|cycle|pedestrian/.test(t.highway) }); continue; }
        const p = close(ring); if (p.length < 3) continue;
        if (t.building || t["building:part"]) {
          const [h, n, basis] = heightOf(t["building:part"] ? Object.assign({ building: t["building:part"] }, t) : t), b = { p, h, n, basis, kind: t.building || t["building:part"], low: metres(t.min_height) || (parseFloat(t["building:min_level"]) || 0) * STOREY || 0, name: t.name || t["addr:housename"] || "", mat: t["building:material"] || t["building:facade:material"] || "", colour: t["building:colour"] || "", roof: t["roof:shape"] || "" };
          (t.building ? out.buildings : out.parts).push(b);
        } else if (t.natural === "water" || t.waterway) out.water.push(p);
        else if (t.leisure || t.landuse || t.natural) out.greens.push({ p, trees: /wood|forest|park|garden|cemetery/.test([t.leisure, t.landuse, t.natural].join(" ")) });
      }
    }
    return out;
  }
  async function fromMap(at) {
    const a = `(around:${RADIUS},${at.lat.toFixed(6)},${at.lng.toFixed(6)})`;
    const q = `[out:json][timeout:20];(way["building"]${a};relation["building"]${a};way["building:part"]${a};way["leisure"~"^(park|garden|pitch|playground)$"]${a};relation["leisure"="park"]${a};way["landuse"~"^(grass|forest|cemetery|recreation_ground|village_green)$"]${a};way["natural"~"^(wood|water|scrub)$"]${a};way["highway"]${a};node["natural"="tree"]${a};);out geom qt 9000;`;
    let err = null;
    for (const url of OVERPASS) { try { return parse(await get(url, 22000, { method: "POST", body: new URLSearchParams({ data: q }) }), at); } catch (e) { err = e; } }
    throw err || new Error("map unavailable");
  }
  // laser-surveyed height, through the backend (the survey service doesn't answer web pages directly)
  async function surveyed(at) {
    const api = ((T.embedConfig && T.embedConfig.apiUrl) || (window.TOUR_CONFIG || {}).API_URL || "").replace(/\/+$/, "");
    if (!api) return null;
    try { const r = await get(`${api}/building?` + new URLSearchParams({ lat: at.lat.toFixed(6), lng: at.lng.toFixed(6) }), 15000); return r && r.height > 2 ? r : null; } catch (e) { return null; }
  }

  // which way the building runs, to line the plan up with it when the plan has no north arrow
  function squareTo(p) {
    let best = 0, turn = 0;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const dx = p[i][0] - p[j][0], dy = p[i][1] - p[j][1], l = Math.hypot(dx, dy); if (l > best) { best = l; turn = (Math.atan2(dx, dy) * 180) / Math.PI; } }
    return ((((turn + 45) % 90) + 90) % 90) - 45;   // nearest quarter turn: between -45 and 45
  }

  async function find(P) {
    const at = await locate(P);
    if (!at) return { found: false };
    const [map, laser] = await Promise.all([fromMap(at).catch((e) => { console.info("Building: map data unavailable (" + e.message + ")"); return null; }), surveyed(at)]);
    const info = { found: false, lat: at.lat, lng: at.lng, buildings: [], greens: [], water: [], roads: [], trees: [] };
    if (map) {
      Object.assign(info, { greens: map.greens, water: map.water, roads: map.roads, trees: map.trees });
      // the property: the building the point falls in, else the nearest within 30 m (an address often lands on the street)
      let own = null, d = 30;
      for (const b of map.buildings) { const r = reach(0, 0, b.p); if (r < d || (r === d && own && Math.abs(area(b.p)) < Math.abs(area(own.p)))) { own = b; d = r; } }
      const known = map.buildings.filter((b) => b.h && b.basis !== "type").map((b) => b.h).sort((a, b) => a - b), mid = known.length > 4 ? known[known.length >> 1] : 9.5;
      for (const b of map.buildings) {
        const parts = map.parts.filter((q) => { const c = q.p.reduce((s, v) => [s[0] + v[0] / q.p.length, s[1] + v[1] / q.p.length], [0, 0]); return inside(c[0], c[1], b.p); });
        const top = Math.max(0, ...parts.map((q) => q.h || 0));
        if (b.basis !== "recorded" && top > 2) { b.h = Math.max(b.h || 0, top); b.basis = "recorded"; b.n = b.n || Math.max(0, ...parts.map((q) => q.n || 0)) || null; }
        if (!(b.h > 0)) { b.h = Math.abs(area(b.p)) < 28 ? 2.8 : mid * (0.88 + (Math.abs(b.p[0][0] * 7 + b.p[0][1] * 13) % 24) / 100); b.basis = "estimated"; }
        if (b.basis === "type") b.basis = "estimated";
        if (b !== own) info.buildings.push(...(parts.length > 1 && top > 2 ? parts.filter((q) => q.h > q.low) : [b]));
      }
      if (own) Object.assign(info, { found: true, footprint: own.p, height: own.h, storeys: own.n, basis: own.basis, name: own.name, kind: own.kind, square: squareTo(own.p) });
    }
    if (laser) Object.assign(info, { found: true, height: laser.height, basis: "surveyed", surveyed: laser.surveyed || null });
    return info;
  }

  // ---------------------------------------------------------------- the flat within it
  function place(P, info) {
    const key = "tour-floor:" + placeKey(P);
    let set = null; try { const v = localStorage.getItem(key); if (v !== null && v !== "") set = +v; } catch (e) { /* private window */ }
    const house = HOUSE.test(info.kind || ""), rooms = (P.rooms || []).map((r) => r.name).join(" ");
    const said = [(P.floors || []).map((f) => f.name).join(" "), P.subtitle, P.address, P.streetAddress].map(floorFrom).find((v) => v !== null);
    let floor = num(set) ? set : said !== undefined ? said : /\b(penthouse|roof terrace)\b/i.test(rooms) ? "top" : null, sure = floor !== null;
    let height = info.height || null, storeys = info.storeys || null;
    if (!storeys && height) storeys = Math.max(1, Math.round((height - (house ? 2.2 : 0.9)) / STOREY));
    if (floor === "top") floor = storeys ? storeys - 1 : 5;
    // the plan's own storeys: a home drawn over several of them stands on its lowest (a house on the ground, a
    // maisonette on its entrance floor), and one the plan puts above or below ground is there. A lone "ground" isn't
    // taken as said: the plan reader writes 0 for any single-storey sheet.
    // Outbuildings and gardens don't count: a flat's shed on the ground doesn't bring the flat down to it.
    // (A garage does count in a house on the map: it may be built in, and all there is on the ground.)
    const GARAGE = /\b(garages?|car ?ports?)\b/i, OUTSIDE = /\b(sheds?|outbuildings?|workshop|stables?|summer ?house|greenhouse|stores?|storage|patio)\b|\bgarden$/i;
    const drawn = [...new Set((P.rooms || []).filter((r) => !OUTSIDE.test((r.name || "").trim()) && (house || !GARAGE.test(r.name || ""))).map((r) => r.storey).filter(Number.isInteger))].sort((p, q) => p - q);
    if (floor === null && drawn.length && (drawn.length > 1 || drawn[0] !== 0)) floor = drawn[0];
    if (floor === null) floor = house || /garden|patio|conservatory|orangery|garage|car ?port|porch/i.test(rooms) || (storeys && storeys < 3) ? 0 : 1;
    // a storey's height from the building itself, when both are known and it comes out sensibly
    let storey = STOREY; if (height && info.storeys) { const s = (height - 0.9) / info.storeys; if (s > 2.6 && s < 4.6) storey = s; }
    // the listing knows its own floor better than the map knows the roof
    if (!height || height < (floor + 1) * storey) { if (height && floor > 0) info.raised = true; height = Math.max(height || 0, (floor + 1) * storey + 0.9); storeys = Math.max(storeys || 0, floor + 1); }
    const elevation = num(P.elevation) && !num(set) ? P.elevation : floor < 0 ? -1.4 : floor * storey + 0.35;
    return Object.assign(info, { floor, sure, storey, storeysNow: storeys, heightNow: height, elevation, eye: elevation + EYE, floorName: ordinal(floor) });
  }

  const memo = new Map();
  T.Building = {
    floorFrom, ordinal, parse, heightOf, squareTo, place,   // (used by the checks in qa/building.mjs)
    lookup(P) {
      const key = placeKey(P), off = new URLSearchParams(location.search).get("building") === "0";
      if (!key || off) return Promise.resolve(place(P, { found: false, buildings: [] }));
      if (!memo.has(key)) memo.set(key, (async () => {
        try { const s = JSON.parse(localStorage.getItem("tour-building:" + key) || "null"); if (s && s.v === 1 && Date.now() - s.at < 30 * 864e5) return s.info; } catch (e) { /* look it up again */ }
        const info = await find(P).catch(() => ({ found: false, buildings: [] }));
        if (info.found && info.buildings.length) try {
          Object.keys(localStorage).filter((k) => k.startsWith("tour-building:")).slice(3).forEach((k) => localStorage.removeItem(k));   // a few flats at most
          localStorage.setItem("tour-building:" + key, JSON.stringify({ v: 1, at: Date.now(), info }));
        } catch (e) { /* too big or not allowed: looked up again next visit */ }
        return info;
      })());
      return memo.get(key).then((info) => place(P, Object.assign({ buildings: [] }, info)));
    },
    // the viewer knows better: remember their floor for this address
    setFloor(P, floor) { try { localStorage.setItem("tour-floor:" + placeKey(P), String(floor)); } catch (e) { /* this visit only */ } return this.lookup(P).then((i) => { if (i.floor !== floor) { const f = i.floor; i.elevation += (floor - f) * i.storey; i.floor = floor; i.sure = true; i.floorName = ordinal(floor); i.eye = i.elevation + EYE; } T.emit("tour:height", { info: i }); return i; }); },
    // Street View's camera, aimed at this building: from the road, how far to turn, tilt and zoom so the whole height
    // fits, and where on it the flat is. pano: {lat, lng}; aspect: the view's width / height
    aim(info, pano, aspect = 1.6) {
      if (!info || !info.found || !num(info.lat)) return null;
      const kx = 111320 * Math.cos((info.lat * Math.PI) / 180), e = (pano.lng - info.lng) * kx, n = (pano.lat - info.lat) * 110574, CAM = 2.5;
      // the face of the building nearest the camera (its middle, or as near to the middle as a long face allows)
      let spot = [0, 0], best = Infinity; const p = info.footprint || [];
      for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
        const [ax, ay] = p[j], dx = p[i][0] - ax, dy = p[i][1] - ay, l2 = dx * dx + dy * dy || 1, t0 = Math.max(0, Math.min(1, ((e - ax) * dx + (n - ay) * dy) / l2)), d0 = Math.hypot(ax + dx * t0 - e, ay + dy * t0 - n);
        if (d0 < best) { best = d0; const reach2 = Math.min(0.5, (d0 * 0.9) / Math.sqrt(l2)), t = Math.max(t0 - reach2, Math.min(t0 + reach2, 0.5)); spot = [ax + dx * t, ay + dy * t]; }
      }
      const dx = spot[0] - e, dy = spot[1] - n, d = Math.max(3, Math.hypot(dx, dy)), deg = 180 / Math.PI;
      const top = Math.atan2(info.heightNow - CAM, d) * deg, base = -Math.atan2(CAM, d) * deg, flat = Math.atan2(Math.max(1.2, info.elevation + 1.4) - CAM, d) * deg;
      // room above and below; if it's too tall to fit from here, keep the flat's floor in the picture
      const fit = Math.min(100, (top - base) * 1.15), hfov = 2 * Math.atan(Math.tan((fit / 2) / deg) * aspect) * deg, zoom = Math.max(0.4, Math.min(2.4, Math.log2(180 / Math.max(20, hfov))));
      const seen = 2 * Math.atan(Math.tan((180 / Math.pow(2, zoom) / 2) / deg) / aspect) * deg;
      let pitch = (top + base) / 2; if (flat > pitch + seen * 0.4) pitch = flat - seen * 0.4;
      return { heading: ((Math.atan2(dx, dy) * deg) + 360) % 360, pitch: Math.max(-20, Math.min(75, pitch)), zoom, flat, distance: d };
    },
    // one line for people: where you are and how it's known
    describe(i) {
      const how = { surveyed: "laser survey", recorded: "OpenStreetMap", storeys: `${i.storeys} storeys on OpenStreetMap`, estimated: "estimated from its surroundings" }[i.basis];
      return `${i.floorName}${i.sure ? "" : " (assumed)"}, eye level about ${Math.max(0, Math.round(i.eye))} m up` + (i.found ? `. Building about ${Math.round(i.heightNow)} m tall (${i.raised ? "from its floor number" : how})` : "");
    },
  };
})();
