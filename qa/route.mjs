// Going from room to room: every pair of rooms in a plan should have a walk through the doorways that never crosses a
// wall, takes a few seconds, turns gently and ends in the right place. Usage: node qa/route.mjs [case ...]
// "messy-ai+rects" walks a case built from its room rectangles alone, without its plan image.
import { chromium } from "playwright";
const base = process.env.QA_BASE || "http://127.0.0.1:5173", cases = process.argv.slice(2);
const b = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"], executablePath: process.env.CHROME });
let ok = true;
for (const id of cases.length ? cases : ["sample"]) {
  const p = await b.newPage({ viewport: { width: 640, height: 400 } }); p.on("pageerror", (e) => { console.log("ERROR", e.message); ok = false; });
  await p.goto(id === "sample" ? `${base}/tour/index.html` : `${base}/qa/harness.html?case=${id.replace("+rects", "&rects")}&quality=low`, { waitUntil: "domcontentloaded" });
  let F = p; if (id !== "sample") { F = null; for (let i = 0; i < 200 && !F; i++) { await p.waitForTimeout(100); F = p.frames().find((f) => f.url().includes("/tour/index.html")); } }
  await F.waitForFunction(() => window.Tour && Tour.__w3 && Tour.P, null, { timeout: 180000, polling: 300 });
  if (id !== "sample") {
    const types = await F.evaluate(() => {
      const typeOf = Tour.vedutaInternals.typeOf;
      return [
        typeOf("En-suite (Bedroom 1)"),
        typeOf("Bedroom (2nd Floor)"),
        typeOf("Garage"),
        typeOf("Double Garage / Workshop"),
        typeOf("Garden shed"),
        typeOf("Garden"),
      ];
    });
    const expected = ["bathroom", "bedroom", "garage", "garage", "other", "terrace"];
    if (JSON.stringify(types) !== JSON.stringify(expected)) { console.log(id, "room types", JSON.stringify(types)); ok = false; }
    const qualifierUses = await F.evaluate(() => Tour.vedutaInternals.usesOf("Kitchen (Bedroom 2)", "kitchen"));
    if (qualifierUses.length) { console.log(id, "qualifier uses", JSON.stringify(qualifierUses)); ok = false; }
    const ordinaryWindow = await F.evaluate(() => {
      const room = { id: "living", name: "Living Room", type: "living", outline: [[3, 3], [9, 3], [9, 9], [3, 9]] };
      const cells = new Uint8Array(12 * 12);
      for (let y = 2; y <= 9; y++) for (let x = 2; x <= 9; x++) cells[y * 12 + x] = x === 2 || x === 9 || y === 2 || y === 9 ? 1 : 2;
      for (let x = 4; x < 8; x++) cells[2 * 12 + x] = 0;
      const model = { cell: 1, metresPerPx: 0.25, wallHeight: 2.7, grid: { w: 12, h: 12, rle: Tour.encodeGrid(cells) }, glass: [[4, 2, 4, 1]] };
      return Tour.Interior.windows({ rooms: [room], model }, { rooms: {}, curtain: "#ffffff" }).map((window) => ({ door: window.door, sill: window.sill }));
    });
    if (ordinaryWindow.length !== 1 || ordinaryWindow[0].door || ordinaryWindow[0].sill <= 0) {
      console.log(id, "ordinary window", JSON.stringify(ordinaryWindow)); ok = false;
    }
    const overlappingWindow = await F.evaluate(() => {
      const room = { id: "living", name: "Living Room", type: "living", outline: [[3, 3], [9, 3], [9, 9], [3, 9]] };
      const cells = new Uint8Array(12 * 12);
      for (let y = 2; y <= 9; y++) for (let x = 2; x <= 9; x++) cells[y * 12 + x] = x === 2 || x === 9 || y === 2 || y === 9 ? 1 : 2;
      for (let x = 4; x < 8; x++) cells[2 * 12 + x] = 0;
      const model = {
        cell: 1, metresPerPx: 0.25, wallHeight: 2.7,
        grid: { w: 12, h: 12, rle: Tour.encodeGrid(cells) },
        glass: [[4, 2, 4, 1]],
        exteriorOpenings: [{ roomId: room.id, roomName: room.name, wallSide: 0, rect: [4, 2, 4, 1] }],
      };
      return Tour.Interior.windows({ rooms: [room], model }, { rooms: {}, curtain: "#ffffff" });
    });
    if (overlappingWindow.length !== 1) { console.log(id, "overlapping window", JSON.stringify(overlappingWindow)); ok = false; }
    const opening = await F.evaluate(() => {
      const room = { id: "living", name: "Living Room", type: "living", outline: [[1, 1], [9, 1], [9, 9], [1, 9]] };
      const model = {
        cell: 1,
        metresPerPx: 0.25,
        wallHeight: 2.7,
        grid: { w: 10, h: 10, rle: Tour.encodeGrid(new Uint8Array(100)) },
        glass: [],
        exteriorOpenings: [{ roomId: room.id, roomName: room.name, wallSide: 2, rect: [3, 8, 4, 1] }],
      };
      return Tour.Interior.windows({ rooms: [room], model }, { rooms: {}, curtain: "#ffffff" }).map((window) => ({
        door: window.door, sill: window.sill, head: window.head,
      }));
    });
    if (opening.length !== 1 || !opening[0].door || opening[0].sill !== 0 || opening[0].head !== 2.25) {
      console.log(id, "exterior door", JSON.stringify(opening)); ok = false;
    }
    const exteriorWindows = await F.evaluate(() => {
      const make = (type, cells, mpp, windowType, terrace = false, curtains, curtainColor, markedCells = []) => {
        const room = { id: "room", name: "Room", type }, grid = new Uint8Array(12 * 12), roomLook = {};
        if (windowType) roomLook.window_type = windowType;
        if (curtains) roomLook.curtains = curtains;
        if (curtainColor) roomLook.curtain_color = curtainColor;
        if (terrace) grid[9 * 12 + 6] = 5;
        for (const [x, y, value] of markedCells) grid[y * 12 + x] = value;
        const model = {
          cell: 1, metresPerPx: mpp, wallHeight: 2.7,
          grid: { w: 12, h: 12, rle: Tour.encodeGrid(grid) }, glass: [],
          exteriorOpenings: [{ roomId: room.id, roomName: room.name, wallSide: 2, rect: [3, 8, cells, 1] }],
        };
        const windows = Tour.Interior.windows({ rooms: [room], model }, { rooms: { [room.id]: roomLook }, curtain: "#ffffff" });
        const window = windows[0];
        return window && {
          len: window.len, door: window.door, sill: window.sill, sash: window.sash,
          dress: window.dress, cloth: window.cloth,
        };
      };
      return {
        bedroom: make("bedroom", 6, 0.2),
        living: make("living", 6, 0.25),
        fullBedroom: make("bedroom", 6, 0.2, "full"),
        terraceBedroom: make("bedroom", 6, 0.2, undefined, true),
        floorOverhangTerraceBedroom: make("bedroom", 6, 0.2, undefined, false, undefined, undefined, [
          [3, 8, 3], [4, 8, 3], [5, 8, 3], [6, 8, 3], [7, 8, 3], [8, 8, 3],
          [6, 9, 3], [6, 10, 5],
        ]),
        indoorBeyondBedroom: make("bedroom", 6, 0.2, undefined, false, undefined, undefined, [
          [3, 8, 3], [4, 8, 3], [5, 8, 3], [6, 8, 3], [7, 8, 3], [8, 8, 3],
          [6, 9, 3], [6, 11, 3],
        ]),
        casementLiving: make("living", 6, 0.25, "casement"),
        sashLiving: make("living", 6, 0.25, "sash", false, "blinds", "#123456"),
      };
    });
    const { bedroom, living, fullBedroom, terraceBedroom, floorOverhangTerraceBedroom, indoorBeyondBedroom, casementLiving, sashLiving } = exteriorWindows;
    if (!bedroom || Math.abs(bedroom.len - 1.2) > 0.001 || bedroom.door || bedroom.sill <= 0 || bedroom.dress !== "curtains") {
      console.log(id, "bedroom exterior window", JSON.stringify(bedroom)); ok = false;
    }
    if (!living || Math.abs(living.len - 1.5) > 0.001 || !living.door || living.sill !== 0) {
      console.log(id, "living exterior door", JSON.stringify(living)); ok = false;
    }
    if (!fullBedroom || !fullBedroom.door || fullBedroom.sill !== 0) {
      console.log(id, "full bedroom exterior door", JSON.stringify(fullBedroom)); ok = false;
    }
    if (!terraceBedroom || !terraceBedroom.door || terraceBedroom.sill !== 0) {
      console.log(id, "terrace bedroom exterior door", JSON.stringify(terraceBedroom)); ok = false;
    }
    if (!floorOverhangTerraceBedroom || !floorOverhangTerraceBedroom.door || floorOverhangTerraceBedroom.sill !== 0) {
      console.log(id, "floor-overhang terrace bedroom exterior door", JSON.stringify(floorOverhangTerraceBedroom)); ok = false;
    }
    if (!indoorBeyondBedroom || indoorBeyondBedroom.door || indoorBeyondBedroom.sill <= 0) {
      console.log(id, "indoor room beyond bedroom exterior window", JSON.stringify(indoorBeyondBedroom)); ok = false;
    }
    if (!casementLiving || !casementLiving.door || casementLiving.sill !== 0) {
      console.log(id, "casement living exterior door", JSON.stringify(casementLiving)); ok = false;
    }
    if (!sashLiving || sashLiving.door || sashLiving.sill <= 0 || !sashLiving.sash || sashLiving.dress !== "blinds" || sashLiving.cloth !== "#123456") {
      console.log(id, "sash living exterior window", JSON.stringify(sashLiving)); ok = false;
    }
    const tracedOpening = await F.evaluate(() => {
      const cells = new Uint8Array(12 * 12), room = { id: "living", name: "Living Room", type: "living", px: [3, 3, 9, 8] };
      for (let y = 3; y < 8; y++) for (let x = 3; x < 9; x++) cells[y * 12 + x] = 2;
      for (let y = 3; y < 8; y++) cells[y * 12 + 2] = cells[y * 12 + 9] = 1;
      for (let x = 3; x < 9; x++) { cells[8 * 12 + x] = 1; cells[2 * 12 + x] = 2; }
      for (const x of [4, 6, 7]) cells[1 * 12 + x] = 2;
      const trace = { GW: 12, GH: 12, CELL: 1, g: cells, synthetic: false };
      Tour.Interior.ensureWindows(trace, [room], 0.5);
      return trace.exteriorOpenings.filter((item) => item.wallSide === 0).map((item) => item.rect);
    });
    if (tracedOpening.length !== 1 || JSON.stringify(tracedOpening[0]) !== JSON.stringify([4, 1, 4, 1])) {
      console.log(id, "traced exterior opening", JSON.stringify(tracedOpening)); ok = false;
    }
    const garageFloor = await F.evaluate(() => {
      const room = { id: "garage", name: "Garage", type: "garage", outline: [[0, 0], [3, 0], [3, 3], [0, 3]] };
      const model = { cell: 1, metresPerPx: 1, wallHeight: 2.7, grid: { w: 3, h: 3, rle: Tour.encodeGrid(new Uint8Array(9).fill(2)) }, glass: [] };
      const property = { rooms: [room], model, look: { rooms: {}, walls: { any: "#cccccc" } } };
      Tour.Interior.finish(property);
      const cells = Tour.decodeGrid(property.model.grid);
      return { values: [...new Set(cells)], indoor: cells.every((value) => value >= 2 && value !== 5) };
    });
    if (garageFloor.values.length !== 1 || garageFloor.values[0] !== 6 || !garageFloor.indoor) { console.log(id, "garage floor", JSON.stringify(garageFloor)); ok = false; }
    const bathroomArt = await F.evaluate(() => Tour.Interior.hang({}, [{ id: "bathroom", type: "bathroom" }], null, { seed: 1 }, []));
    if (bathroomArt.length) { console.log(id, "bathroom art", JSON.stringify(bathroomArt)); ok = false; }
  }
  const r = await F.evaluate(async () => {
    const w = Tour.__w3, P = Tour.P, s = P.model.metresPerPx, spots = {}, bad = [], none = [], jumps = [], times = []; let was = null; let walls = 0, longest = 0, spin = 0, slowest = 0, n = 0, furn = 0;
    const db = w.shell && w.shell.doorBlocked, cs = P.model.cell * s, gw = P.model.grid.w;
    let leavesMesh = null;
    w.scene.traverse((o) => { if (o.name === "door-leaves") leavesMesh = o; });
    if (db) for (let idx = 0; idx < db.length; idx++) if (db[idx] && w.free(((idx % gw) + 0.5) * cs, (Math.floor(idx / gw) + 0.5) * cs)) { bad.push("door leaf walk collision missing"); break; }
    if (db && db.some(Boolean)) {   // no door leaf may cut off floor you could walk to without it
      // a body can fit between cell centres, so try every spot in a cell where the points walk3d.js tests land differently
      const gh = db.length / gw, turns = [...new Set([0, 0.22, -0.22, 0.22 * Math.SQRT1_2, -0.22 * Math.SQRT1_2].map((v) => +(((-v / cs) % 1 + 1) % 1).toFixed(6)))].sort((a, b) => a - b), K = turns.length, W = gw * K;
      const at = turns.map((v, i) => (i + 1 < K ? (v + turns[i + 1]) / 2 : ((v + 1 + turns[0]) / 2) % 1)).sort((a, b) => a - b), pos = (i) => [Math.floor((i % W) / K) + at[(i % W) % K], Math.floor(Math.floor(i / W) / K) + at[Math.floor(i / W) % K]];
      const leaves = db.slice(), flood = () => {
        const area = new Int32Array(W * gh * K), sizes = [0]; for (let i = 0; i < area.length; i++) { const [x, z] = pos(i); if (!w.free(x * cs, z * cs)) area[i] = -1; }
        for (let i = 0; i < area.length; i++) if (!area[i]) { const todo = [i], n = sizes.length; area[i] = n; sizes.push(0); while (todo.length) { const k = todo.pop(); sizes[n]++; for (const q of [k - 1, k + 1, k - W, k + W]) if (area[q] === 0) { area[q] = n; todo.push(q); } } }
        return { area, sizes };
      };
      const shut = flood(); db.fill(0); const clear = flood(); db.set(leaves);
      const parts = new Map(); shut.area.forEach((n, i) => { if (n > 0 && (shut.sizes[n] * cs * cs) / (K * K) >= 0.1) parts.set(n, [clear.area[i], i]); });
      const seen = new Set(); for (const [was, i] of parts.values()) { if (seen.has(was)) { const [x, z] = pos(i), r = Tour.roomAtPoint(P, x * P.model.cell, z * P.model.cell); bad.push("a door leaf cuts off part of " + (r ? r.id : "the floor")); } seen.add(was); }
    }
    for (const r of P.rooms) {
      const same = !was || was.floor === r.floor; was = r; Tour.emit("tour:room", { roomId: r.id }); const t = w.trip; spots[r.id] = t ? { ...t.to } : { ...w.at, pitch: -0.05 }; if (t) Tour.walkTo(t.to.x / s, t.to.z / s, 0, -4, false); else if (same && Tour.roomAtPoint(P, w.at.x / s, w.at.z / s) !== r) jumps.push(r.id);
      if (leavesMesh) {
        const q = spots[r.id], ray = new w.THREE.Raycaster();
        for (const dy of [-0.4, -0.2, 0, 0.2, 0.4]) {
          ray.set(new w.THREE.Vector3(q.x, 1.55, q.z), new w.THREE.Vector3(-Math.sin(q.yaw + dy), 0, -Math.cos(q.yaw + dy)).normalize());
          const hits = ray.intersectObject(leavesMesh, false);
          if (hits.length && hits[0].distance < 1.2) { bad.push(r.id + " door leaf blocks view at " + hits[0].distance.toFixed(2) + "m"); break; }
        }
      }
    }
    if (db) {   // with a leaf shut across every doorway, no route may go through one
      const open = db.slice(), rs = P.rooms.filter((r) => spots[r.id]);
      for (const d of w.shell.doors) for (let z = d.z0; z < d.z1; z++) for (let x = d.x0; x < d.x1; x++) db[z * gw + x] = 1;
      through: for (const a of rs) for (const c of rs) {
        if (a === c) continue;
        const way = w.findWay(spots[a.id], spots[c.id]); if (!way) continue;
        for (let trip = Tour.Route.trip(way, { yaw: spots[a.id].yaw, pitch: 0 }, spots[c.id]), g, t = 0; !(g && g.done) && t < 60; t += 1 / 60) { g = trip.step(1 / 60); if (db[Math.floor(g.z / cs) * gw + Math.floor(g.x / cs)]) { bad.push("a route goes through a shut door"); break through; } }
      }
      db.set(open);
    }
    for (const a of P.rooms) for (const c of P.rooms) {
      if (a === c || a.floor !== c.floor) continue; n++;
      const t0 = performance.now(), way = w.findWay(spots[a.id], spots[c.id]); slowest = Math.max(slowest, performance.now() - t0);
      if (!way) { none.push(a.id + ">" + c.id); continue; }
      const trip = Tour.Route.trip(way, { yaw: spots[a.id].yaw, pitch: 0 }, spots[c.id]); let g, last = spots[a.id].yaw, prev = spots[a.id], t = 0, hit = 0, at;
      do { g = trip.step(1 / 60); t += 1 / 60; if (w.cellAt(g.x, g.z) < 2 || (db && db[Math.floor(g.z / cs) * gw + Math.floor(g.x / cs)])) { hit++; at = [g.x.toFixed(2), g.z.toFixed(2)]; } if (!g.done) spin = Math.max(spin, Math.abs(g.yaw - last) * 60); last = g.yaw; if (Math.hypot(g.x - prev.x, g.z - prev.z) > 0.12) bad.push(a.id + ">" + c.id + " jumps"); prev = g; } while (!g.done && t < 20);
      if (hit) { walls++; bad.push(a.id + ">" + c.id + " wall x" + hit + " at " + at); } times.push(t); longest = Math.max(longest, trip.length);
      if (t > 13) bad.push(a.id + ">" + c.id + " slow " + t.toFixed(1));
    }
    times.sort((x, y) => x - y);
    return { rooms: P.rooms.length, trips: n, noWay: none, jumps, throughWalls: walls, seconds: times.length ? [times[0], times[times.length >> 1], times[times.length - 1]].map((v) => +v.toFixed(1)) : null, longest: +longest.toFixed(1), degPerSec: Math.round((spin * 180) / Math.PI), findMs: Math.round(slowest), bad: bad.slice(0, 8) };
  });
  console.log(id, JSON.stringify(r)); if (r.throughWalls || r.bad.length || r.noWay.length || r.jumps.length) ok = false; await p.close();
}
// furnishing from the photos rebuilds the walk and brings the first-visit card back: neither the result nor the card
// may cover the other, and the result may not cover a control or push the card onto the viewpoints
for (const touch of [false, true]) {
  const p = await b.newPage({ viewport: { width: 700, height: 540 }, hasTouch: touch, isMobile: touch });
  await p.goto(`${base}/qa/harness.html?case=two-bed&quality=low`, { waitUntil: "domcontentloaded" });
  let F; for (let i = 0; i < 300 && !F; i++) { await p.waitForTimeout(100); F = p.frames().find((f) => f.url().includes("/tour/index.html")); }
  await F.waitForFunction(() => /^Placed \d+ pieces/.test(document.querySelector(".w3-furnish-note")?.textContent || ""), null, { timeout: 180000 });
  const bad = [];
  for (const [width, height] of [[320, 481], [320, 540], [320, 581], [360, 500], [390, 500], [390, 667], [390, 844], [412, 915], [430, 481], [430, 560], [600, 481], [600, 520], [700, 481], [700, 550], [760, 500], [760, 580], [760, 844], ...(touch ? [[320, 395], [320, 440], [360, 400], [641, 500], [700, 500], [667, 375], [740, 390], [761, 550], [761, 701], [761, 781], [761, 840], [800, 500], [800, 600], [800, 840], [1024, 540], [1024, 768], [844, 390]] : [[761, 540], [761, 550], [761, 600], [761, 700], [761, 781], [761, 840], [800, 500], [800, 600], [800, 840], [900, 720], [1100, 481], [1440, 540], [1100, 400], [1280, 720]])]) for (const plan of [true, false]) {
    await p.setViewportSize({ width, height }); await p.waitForTimeout(150);
    // the header is measured again on the next drawn frame, which can be late without a GPU
    await F.evaluate(async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); });
    const r = await F.evaluate(([plan, touch, width, height]) => {
      const q = (s) => document.querySelector(s), note = q(".w3-furnish-note"), help = q(".w3-help"), out = [];
      q(".app-plan").hidden = !plan; help.classList.remove("is-gone");
      const over = (a, c) => { a = a.getBoundingClientRect(); c = c.getBoundingClientRect(); return Math.max(0, Math.min(a.right, c.right) - Math.max(a.left, c.left)) * Math.max(0, Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top)); };
      note.textContent = ""; const before = over(help, q(".w3-views"));
      if ((touch && width <= 640 && height <= 480 && height >= width) || (touch && height >= 481 && height <= 540) || (width <= 760 && height > 580) || (width >= 761 && height > 540)) {
        for (const s of [".w3-dock", ".w3-room", ".w3-views", ".w3-style", ...(plan ? [".app-plan"] : [])]) if (over(help, q(s)) > 1) out.push("card covers " + s);
      }
      if (touch && width <= 640 && height <= 480 && height >= width) {
        if (over(q(".w3-style"), q(".w3-dock")) > 1) out.push("style covers .w3-dock");
        if (over(q(".w3-dock"), q(".w3-joy")) > 1) out.push("dock covers joystick");
        if (!plan && over(q(".w3-dock"), q(".plan-show")) > 1) out.push("dock covers Floor plan");
      }
      if (touch && width >= 761 && height > 540) {
        if (over(q(".w3-dock"), q(".w3-joy")) > 1) out.push("dock covers joystick");
        if (plan && over(q(".app-plan"), q(".w3-dock")) > 1) out.push("floor plan covers .w3-dock");
      }
      if (touch && plan && width > 640 && height <= 540) for (const s of [".w3-dock", ".w3-style"]) if (over(q(".app-plan"), q(s)) > 1) out.push("floor plan covers " + s);
      note.textContent = "Placed 38 pieces and 12 pictures from your photos, approximately. Move them with Arrange furniture.";
      if (getComputedStyle(help).visibility === "hidden") out.push("card hidden");
      for (const s of [".w3-help", ".w3-style", ".w3-views", ".app-controls"]) if (over(note, q(s)) > 1) out.push("message covers " + s);
      if (over(help, q(".w3-views")) > before + 1) out.push("card pushed onto the viewpoints");
      if (note.scrollHeight > note.clientHeight + 1) out.push("message cut short");
      const walk = note.closest(".view-walk");
      for (const mode of ["is-arranging", "is-decorating", "is-redesigning"]) { const on = walk.classList.contains(mode); walk.classList.add(mode); if (getComputedStyle(note).display !== "none") out.push("message stays up while " + mode.slice(3)); walk.classList.toggle(mode, on); }
      return { out, width: innerWidth };
    }, [plan, touch, width, height]);
    if (r.width !== width) r.out.push("laid out " + r.width + " px wide");
    if (r.out.length) bad.push(`${width}x${height}${plan ? " plan open" : ""}: ${r.out.join(", ")}`);
  }
  console.log("furnishing message,", touch ? "touch:" : "mouse:", bad.length ? bad.join("; ") : "clear"); if (bad.length) ok = false;
  await p.close();
}
await b.close(); console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
