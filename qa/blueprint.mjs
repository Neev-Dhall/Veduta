// Node 22.18+: node qa/blueprint.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { CASES } from "./cases.js";
import { blueprint, detectRooms, traceId } from "../src/lib/blueprint.ts";
import { tidyPlan } from "../src/lib/tidyPlan.ts";

for (const { id, plan: { rooms, width, depth } } of CASES) {
  const marks = rooms.map(({ name, x, y, width: w, depth: d }) => ({
    name, box: [x / width, y / depth, (x + w) / width, (y + d) / depth],
  }));
  const span = Math.max(...rooms.map(r => r.x + r.width)) - Math.min(...rooms.map(r => r.x));
  const parsed = blueprint(marks, span, width / depth);
  assert.equal(parsed.rooms.length, rooms.length, id);
  const joined = tidyPlan(parsed);
  for (const [i, room] of rooms.entries()) {
    for (const k of ["width", "depth", "x", "y"]) assert(Math.abs(parsed.rooms[i][k] - room[k]) < .001, `${id}: ${room.name} ${k}`);
    assert(joined.rooms[i].width >= .5 && joined.rooms[i].depth >= .5);
  }
}
// facing rooms half a metre apart meet at their wall on one storey, and stay apart on two (as in core/plan_tidy.py)
for (const [floor, gap] of [[0, 0], [1, .5]]) {
  const [a, b] = tidyPlan({ width: 8.5, depth: 4, rooms: [
    { id: "a", name: "Kitchen", x: 0, y: 0, width: 4, depth: 4 }, { id: "b", name: "Bedroom", x: 4.5, y: 0, width: 4, depth: 4, floor },
  ] }).rooms;
  assert(Math.abs(b.x - a.x - a.width - gap) < .001, `storey ${floor}: gap ${b.x - a.x - a.width}`);
}
assert.equal(blueprint([], 10, 1), null);
const drawing = [{ name: "", box: [.1, .2, .9, .8] }];
assert.equal(blueprint(drawing, 0, 1), null);
assert.equal(blueprint(drawing, 10, .01), null);
assert.equal(blueprint(drawing, 8, 1.5).rooms[0].name, "Room 1");
assert(Math.abs(blueprint(drawing, 8, 1.5).depth - 4) < .001);
const file = new File(["fixture"], "plan.pdf");
assert.equal(await traceId(file, 1), await traceId(file, 1));
assert.notEqual(await traceId(file, 1), await traceId(file, 2));

// Feed actual pixel buffers to the shared tracer without a browser.
globalThis.window = {};
await import("../public/tour/js/trace.js");
const image = { naturalWidth: 640, naturalHeight: 400 };
const data = new Uint8ClampedArray(640 * 400 * 4).fill(255);
const context = { fillRect() {}, drawImage() {}, getImageData: () => ({ data }) };
globalThis.document = { createElement: () => ({ getContext: () => context }) };
assert.deepEqual((await detectRooms(image)).rooms, []);
for (let y = 30; y < 370; y++) for (let x = 30; x < 610; x++) {
  if (x < 40 || x >= 600 || y < 40 || y >= 360 || (x >= 315 && x < 325 && Math.abs(y - 200) > 13)) {
    const p = (y * 640 + x) * 4;
    data.fill(0, p, p + 3);
  }
}
const result = await detectRooms(image);
assert.equal(result.rooms.length, 2);
assert(blueprint(result.rooms, result.metres, 640 / 400));

// Rectangle-only (synthetic) plans must keep a toilet in every bathroom, WC and cloakroom.
const tourWin = { Tour: { on() {}, emit() {}, register() {}, uploadsInternals: {}, roomAtPoint: () => null }, TOUR_CONFIG: {}, addEventListener() {} };
const tourCtx = { window: tourWin, document: { createElement: () => ({ getContext: () => null }), querySelector: () => null, querySelectorAll: () => [] }, location: { search: "" }, URLSearchParams, console: { ...console, info() {}, warn() {} }, Math, Set, Map, Array, Object, Number, String, Boolean, RegExp, JSON, Float32Array, Uint8Array, Int32Array, Uint32Array, Uint16Array, isFinite, isNaN, parseFloat, parseInt, Promise, setTimeout, clearTimeout };
for (const filePath of ["trace.js", "look.js", "interior.js", "uploads.js", "veduta.js"]) {
  vm.runInNewContext(fs.readFileSync(new URL(`../public/tour/js/${filePath}`, import.meta.url), "utf8"), tourCtx, { filename: filePath });
}
for (const c of CASES) {
  const prop = await tourWin.Tour.fromVeduta({ projectId: c.id, title: c.title, plan: c.plan, photos: {}, planImage: null, planIsImage: false });
  for (const r of prop.rooms) {
    if (r.type !== "bathroom") continue;
    const types = prop.furnishing.filter((f) => f.room === r.id).map((f) => f.type);
    assert(types.includes("wc"), `${c.id} ${r.id} (${r.name}) missing wc: ${JSON.stringify(types)}`);
    if (c.id === "terrace-house" && r.id === "wc") {
      assert(types.includes("vanity"), `terrace-house wc missing vanity: ${JSON.stringify(types)}`);
      assert(!types.includes("shower"), `terrace-house wc should not have shower: ${JSON.stringify(types)}`);
    }
  }
}
// Storeys drawn side by side on one sheet: rooms on different floors are not joined, rooms on the same floor are.
{
  const room = (id, name, x, floor) => ({ id, name, x, y: 0, width: 4, depth: 4, floor });
  const prop = await tourWin.Tour.fromVeduta({
    projectId: "two-storeys", title: "Two storeys",
    plan: { width: 16, depth: 4, rooms: [room("kitchen", "Kitchen", 0, 0), room("hall", "Hall", 4, 0), room("landing", "Landing", 8, 1), room("bed", "Bedroom 1", 12, 1)] },
    photos: {}, planImage: null, planIsImage: false,
  });
  const links = Object.fromEntries(prop.rooms.map((r) => [r.id, r.links.map((l) => l.to).sort().join()]));
  assert.deepEqual(links, { kitchen: "hall", hall: "kitchen", landing: "bed", bed: "landing" }, `storeys joined: ${JSON.stringify(links)}`);
}

// An unlabelled landing found by the trace takes the storey of the labelled room next to it.
{
  const GW = 20, GH = 10, CELL = 10, g = new Uint8Array(GW * GH).fill(2);
  for (let y = 0; y < GH; y++) g[y * GW + 8] = g[y * GW + 9] = 0;
  const room = (id, x0, x1, floor) => ({ id, name: id, type: "bedroom", px: [x0, 0, x1, 100], area: (x1 - x0) * 100, src: { id, name: id, x: 0, y: 0, width: 3, depth: 3, floor } });
  const rooms = [room("lounge", 0, 80, 0), room("bed", 140, 200, 1)];
  assert.equal(tourWin.Tour.vedutaInternals.addUnnamedSpaces({ GW, GH, CELL, g }, rooms, 0.03), 1);
  assert.equal(rooms[2].src.floor, 1, "landing beside an upstairs bedroom should be upstairs");
}

// A store sharing less wall with the hall than a full doorway needs gets one slim doorway, not a second one elsewhere; nor does a full one on a coarse grid.
{
  const CELL = 2;
  for (const [cm, share] of [[0.08, 0.77], [0.11, 0.83], [0.12, 0.88], [0.22, 1.35]]) {
    const mpp = cm / CELL, GW = Math.ceil(10 / cm), GH = Math.ceil(8 / cm), g = new Uint8Array(GW * GH).fill(1);
    const rooms = [["hall", 1, 3, 4, 4.5], ["store", 4 - share, 4.5, 6, 6.5], ["living", 4, 1, 9, 4.5]].map(([type, x0, y0, x1, y1]) => ({ id: type, name: type, type, src: {}, px: [x0, y0, x1, y1].map((v) => v / mpp), area: ((x1 - x0) * (y1 - y0)) / mpp / mpp }));
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      const px = (x + 0.5) * CELL, py = (y + 0.5) * CELL, wall = Math.max(0.06, cm / 2) / mpp;
      if (rooms.some(({ px: [x0, y0, x1, y1] }) => px > x0 + wall && px < x1 - wall && py > y0 + wall && py < y1 - wall)) g[y * GW + x] = 0;
    }
    assert.equal(tourWin.Tour.vedutaInternals.ensureConnected({ GW, GH, CELL, g }, rooms, mpp), 2, `${share} m of shared wall at ${cm} m a cell: hall to store and hall to living should be the only doorways cut`);
  }
}

// On rectangle-only plans the outside walls are one cell thick: a doorway at the end of a short shared wall must not open them.
for (const share of [0.74, 0.8, 0.88, 0.96]) for (const off of [0, 0.04]) for (const flip of [false, true]) {
  const I = tourWin.Tour.vedutaInternals, at = (id, name, x, y, width, depth) => (flip ? { id, name, x: y, y: x, width: depth, depth: width, floor: 0 } : { id, name, x, y, width, depth, floor: 0 });
  const plan = { width: flip ? 4 : 9, depth: flip ? 9 : 4, rooms: [at("hall", "Hall", 0, 0, 3 + off, 2), at("store", "Store", 3 + off - share, 2, 3, 2)] };
  const rooms = plan.rooms.map((r) => ({ id: r.id, name: r.name, type: I.typeOf(r.name), src: r })), { tr, mpp } = I.syntheticModel(plan, rooms), before = tr.g.slice();
  I.ensureConnected(tr, rooms, mpp);
  const gap = tr.g.some((v, i) => v === 2 && before[i] === 1 && [i - 1, i + 1, i - tr.GW, i + tr.GW].some((j) => tr.g[j] === 0));
  assert.ok(!gap, `${share} m of shared wall${flip ? ", turned" : ""}: the doorway should not leave a gap to the outside`);
}

// Compact bathrooms on rectangle-only plans must keep a toilet and basin (never a bare shower, or bath/shower without a toilet).
{
  const room = (id, name, x, y, width, depth) => ({ id, name, x, y, width, depth });
  for (const [w, d, upright] of [[1.2, 2.2, true], [1.3, 2.4, true], [1.4, 1.9, true], [1.5, 2.2, true], [1.7, 1.9, true], [1.9, 1.4, false], [1.9, 2.4, false], [2.2, 2.5, false],
    [1.2, 1.9, false], [1.2, 2.4, false], [1.3, 2.4, false], [2.4, 1.2, true], [2.0, 1.3, true], [1.1, 1.8, false], [1.1, 2.4, false], [2.4, 1.1, true]]) {   // from 1.2 x 1.9 on these have a door in each short wall
    const rooms = upright ? [room("hall", "Hall", 0, 0, 1.2, 6), room("bath", "Bathroom", 1.2, 1, w, d), room("bed", "Bedroom", 1.2 + w, 0, 4, 6)]
      : [room("hall", "Hall", 0, 0, 6, 1.2), room("bath", "Bathroom", 1, 1.2, w, d), room("bed", "Bedroom", 0, 1.2 + d, 6, 4)];
    const prop = await tourWin.Tour.fromVeduta({ projectId: "compact-bath", title: "Compact bathroom", plan: { width: 8, depth: 8, rooms }, photos: {}, planImage: null, planIsImage: false });
    const types = prop.furnishing.filter((f) => f.room === "bath" && f.type !== "towels").map((f) => f.type);
    assert(types.includes("wc") && types.includes("vanity"), `${w} x ${d} m pass-through bathroom should have a toilet and basin: ${JSON.stringify(types)}`);
  }
  // 1.0 m-wide pass-through bathrooms over 2 m long cannot fit a WC beside the 0.44 m walk path, so they keep a walkable slimline basin instead of ending up empty.
  for (const [w, d, upright] of [[1.0, 2.1, false], [1.0, 2.4, false], [1.9, 1.0, true], [2.4, 1.0, true]]) {
    const rooms = upright ? [room("hall", "Hall", 0, 0, 1.2, 6), room("bath", "Bathroom", 1.2, 1, w, d), room("bed", "Bedroom", 1.2 + w, 0, 4, 6)]
      : [room("hall", "Hall", 0, 0, 6, 1.2), room("bath", "Bathroom", 1, 1.2, w, d), room("bed", "Bedroom", 0, 1.2 + d, 6, 4)];
    const prop = await tourWin.Tour.fromVeduta({ projectId: "narrow-bath", title: "Narrow pass-through bathroom", plan: { width: 8, depth: 8, rooms }, photos: {}, planImage: null, planIsImage: false });
    const items = prop.furnishing.filter((f) => f.room === "bath");
    const basin = items.find((f) => f.type === "vanity");
    assert(basin && basin.d <= 0.4, `${w} x ${d} m pass-through bathroom should have a slimline basin: ${JSON.stringify(items.map((f) => ({ type: f.type, d: f.d })))}`);
  }
  for (const w of [1.2, 1.4, 1.6, 1.8, 2.0, 2.4]) for (const d of [1.2, 1.4, 1.8, 2.2, 2.4]) for (const upright of [true, false]) {
    const rooms = upright ? [room("hall", "Hall", 0, 0, 1.5, 6), room("bath", "Bathroom", 1.5, 0, w, d), room("bed", "Bedroom", 1.5, d, 4, 6 - d)]
      : [room("hall", "Hall", 0, 0, 6, 1.5), room("bath", "Bathroom", 0, 1.5, w, d), room("bed", "Bedroom", w, 1.5, 6 - w, 4)];
    const prop = await tourWin.Tour.fromVeduta({ projectId: "single-door-bath", title: "Single-door bathroom", plan: { width: 8, depth: 8, rooms }, photos: {}, planImage: null, planIsImage: false });
    const types = prop.furnishing.filter((f) => f.room === "bath" && f.type !== "towels").map((f) => f.type);
    assert(types.includes("wc") && types.includes("vanity"), `${w} x ${d} m single-door bathroom should have a toilet and basin: ${JSON.stringify(types)}`);
  }
}

// A vanity with a mirror must not hang over a window (neither from stock bathroom layout nor from photo-settled placement).
{
  const I = tourWin.Tour.vedutaInternals;
  const checkMirrorClear = (prop, label) => {
    const grid = I.gridOf(prop.model), mpp = grid.mpp;
    for (const f of prop.furnishing.filter((x) => x.type === "vanity" && x.mirror !== false)) {
      const r = prop.rooms.find((x) => x.id === f.room);
      const xs = r.outline.map((p) => p[0]), ys = r.outline.map((p) => p[1]);
      const S = tourWin.Tour.Interior.survey(Object.assign({}, r, { px: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }), grid);
      const s = [0, 270, 180, 90].indexOf(((Math.round((f.rot || 0) / 90) * 90) % 360 + 360) % 360);
      if (s < 0) continue;
      const t = s % 2 ? (f.y - Math.min(...ys)) * mpp : (f.x - Math.min(...xs)) * mpp, hw = (f.len || 1.4) / 2 - 0.06;
      const hit = S.walls[s].windows.some(([wa, wb]) => Math.min(wb, t + hw) > Math.max(wa, t - hw));
      assert(!hit, `${label} (${r.id}): vanity mirror overlaps window on wall ${s}`);
    }
  };
  for (const c of CASES) {
    const prop = await tourWin.Tour.fromVeduta({ projectId: c.id, title: c.title, plan: c.plan, photos: {}, planImage: null, planIsImage: false });
    checkMirrorClear(prop, c.id);
    if (c.id === "bungalow") {
      const grid = I.gridOf(prop.model), bath = prop.rooms.find((r) => r.id === "bath");
      const xs = bath.outline.map((p) => p[0]), ys = bath.outline.map((p) => p[1]);
      const px = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      const placed = I.furnishRoom(Object.assign({}, bath, { px }), null, [
        { room: "bath", type: "bath", x: px[0] + (px[2] - px[0]) * 0.5, y: px[1] + (px[3] - px[1]) * 0.15, rot: 0, len: 1.6 },
        { room: "bath", type: "vanity", x: px[0] + (px[2] - px[0]) * 0.5, y: px[1] + (px[3] - px[1]) * 0.9, rot: 180, len: 1.0 },
      ], grid);
      assert(placed.some((x) => x.type === "vanity"), "bungalow photo-settled bathroom should keep its vanity");
      checkMirrorClear(Object.assign({}, prop, { furnishing: placed }), "bungalow-photo");
    }
  }
}

// Keeping the basin's mirror off a window must not cost the room its bath: the basin goes by the window, without a mirror.
{
  const I = tourWin.Tour.vedutaInternals, C = 2, mpp = 0.025, W = 2.3, D = 2.05, off = 2;
  const at = (x, y) => {
    const X = (Math.floor(x / C) + 0.5) * C * mpp - off, Y = (Math.floor(y / C) + 0.5) * C * mpp - off;
    if (X <= 0 && Y > 0.1 && Y < 0.9) return X > -0.12 ? 3 : 2;   // the door, on the left, and the hall beyond
    if (X < -0.12 || Y < -0.12 || X > W + 0.12 || Y > D + 0.12) return 0;
    if (X > 0 && X < W && Y > 0 && Y < D) return 2;
    return X >= W && Y > 0.75 && Y < 1.85 ? 0 : 1;   // the window, on the right
  };
  const p = (v) => (v + off) / mpp, piece = (type, x, y, rot, more) => ({ room: "b", type, x: p(x), y: p(y), rot, ...more });
  const placed = I.furnishRoom({ id: "b", name: "Bathroom", type: "bathroom", px: [p(0), p(0), p(W), p(D)] }, null, [
    piece("wc", 0.7, 1.45, 270), piece("vanity", 2.1, 1.15, 180, { len: 0.9 }), piece("bath", 0.85, 0.75, 270, { len: 1.6 }),
  ], { mpp, cell: C, at });
  assert.equal(placed.map((it) => it.type).sort().join(), "bath,vanity,wc", "a basin moved to keep its mirror should not push the bath out");
  assert.equal(placed.find((it) => it.type === "vanity").mirror, false, "the basin by the window should have no mirror");
}
// Fixtures drawn clear of each other but too small to use are built bigger, and must not end up inside one another.
for (const k of [1, 0.8, 0.6]) for (const [w, d] of [[2.6, 2.6], [3, 2.4]]) {
  const drawn = [["bath", 0, 0, 1.7, 0.7], ["basin", 1.85, 0, 0.5, 0.4], ["wc", 0, 0.85, 0.7, 0.4], ["shower", 1.5, 1.4, 0.9, 0.9]];
  const fixtures = drawn.map(([type, x, y, width, depth]) => ({ type, room: "b", x: 4 + x * k, y: y * k, width: width * k, depth: depth * k }));
  const rooms = [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 4 }, { id: "b", name: "Bathroom", x: 4, y: 0, width: w, depth: d }];
  const prop = await tourWin.Tour.fromVeduta({ projectId: "small-fixtures", title: "Small fixtures", plan: { width: 4 + w, depth: 4, rooms, fixtures }, photos: {}, planImage: null, planIsImage: false });
  const m = prop.model.metresPerPx, items = prop.furnishing.filter((f) => f.room === "b" && f.fromPlan);
  assert.equal(items.map((f) => f.type).sort().join(), "bath,shower,vanity,wc", `every fixture on the plan is built (drawn at ${k})`);
  const rects = items.map((f) => { const [a, b] = tourWin.Tour.Interior.sizeOf(f), [W, D] = f.rot % 180 ? [b, a] : [a, b]; return [f.x * m - W / 2, f.y * m - D / 2, f.x * m + W / 2, f.y * m + D / 2]; });
  rects.forEach((a, i) => rects.slice(0, i).forEach((b, j) => assert(Math.min(a[2], b[2]) - Math.max(a[0], b[0]) < 0.06 || Math.min(a[3], b[3]) - Math.max(a[1], b[1]) < 0.06, `drawn at ${k} in ${w} x ${d} m, the ${items[i].type} stands in the ${items[j].type}`)));
}
{
  const built = async (w, d, drawn) => {   // the fixtures as built, by type: [x0, y0, x1, y1] in metres, and the floor in front
    const fixtures = drawn.map(([type, x, y, width, depth]) => ({ type, room: "b", x: 4 + x, y, width, depth }));
    const rooms = [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 4 }, { id: "b", name: "Bathroom", x: 4, y: 0, width: w, depth: d }];
    const prop = await tourWin.Tour.fromVeduta({ projectId: "moved-fixtures", title: "Moved fixtures", plan: { width: 4 + w, depth: 4, rooms, fixtures }, photos: {}, planImage: null, planIsImage: false }), m = prop.model.metresPerPx;
    return Object.fromEntries(prop.furnishing.filter((f) => f.room === "b" && ["bath", "shower", "vanity", "wc"].includes(f.type)).map((f) => {
      const [a, b] = tourWin.Tour.Interior.sizeOf(f), [W, D] = f.rot % 180 ? [b, a] : [a, b], [x0, y0, x1, y1] = [f.x * m - W / 2, f.y * m - D / 2, f.x * m + W / 2, f.y * m + D / 2], c = w * d < 5.5 ? 0.28 : 0.6;
      return [f.type, { box: [x0, y0, x1, y1], front: { 0: [x0, y1, x1, y1 + c], 180: [x0, y0 - c, x1, y0], 90: [x1, y0, x1 + c, y1], 270: [x0 - c, y0, x0, y1] }[f.rot] }];
    }));
  };
  const meet = (a, b) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 0.06 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 0.06;
  // one moved out of the way is not put where another may have to go back to
  for (const [w, d, type, drawn] of [
    [2.6, 1.9, "vanity", [["bath", 0.94, 0.21, 0.56, 1.36], ["basin", 0.23, 0.93, 0.32, 0.4], ["wc", 2.03, 0.97, 0.32, 0.56], ["shower", 1.63, 0.03, 0.72, 0.72]]],
    [2.8, 1.9, "wc", [["bath", 1.59, 0.51, 0.45, 1.11], ["basin", 1.02, 0.36, 0.26, 0.33], ["wc", 2.52, 0.93, 0.26, 0.45], ["shower", 0.96, 0.78, 0.59, 0.59]]],
  ]) { const f = await built(w, d, drawn); assert(!meet(f.shower.box, f[type].box), `the ${type} was moved into the shower's place in ${w} x ${d} m`); }
  // and keeps the floor in front of it, like the ones left where they are drawn
  for (const [w, d, drawn] of [
    [3.2, 2.3, [["bath", 2.01, 0.13, 0.56, 1.36], ["basin", 0.02, 0.64, 0.32, 0.4], ["wc", 0.02, 0.24, 0.56, 0.32], ["shower", 1.14, 1.2, 0.72, 0.72]]],
    [2.6, 2.4, [["bath", 1.13, 1.47, 1.16, 0.48], ["shower", 0.69, 0.81, 0.62, 0.62], ["wc", 1.78, 1.05, 0.48, 0.29], ["basin", 2.13, 0.79, 0.34, 0.27]]],
  ]) { const f = await built(w, d, drawn); for (const [type, { box }] of Object.entries(f)) assert(type === "vanity" || !meet(box, f.vanity.front), `the ${type} stands where you'd use the basin in ${w} x ${d} m`); }
  // but a WC or basin the plan leaves out is still added, when it only fits on that floor
  for (const [w, d, type, drawn] of [
    [3.011, 1.84, "wc", [["bath", 0.65, 0.14, 0.7, 1.7], ["basin", 2.51, 0.84, 0.5, 0.4], ["shower", 1.48, 0.94, 0.9, 0.9]]],
    [2.13, 2.42, "vanity", [["bath", 0.99, 0.75, 0.56, 1.36], ["wc", 0.1, 0.18, 0.56, 0.32], ["shower", 0.1, 1.31, 0.72, 0.72]]],
  ]) {
    const f = await built(w, d, drawn);
    assert(f[type], `no ${type} in ${w} x ${d} m`);
    for (const [other, { box }] of Object.entries(f)) assert(other === type || !meet(box, f[type].box), `the ${type} stands in the ${other} in ${w} x ${d} m`);
  }
  // when the plan has no doors drawn, generated doorways avoid plan fixtures instead of opening behind them
  const doorClear = async (plan, clear = true) => {
    const prop = await tourWin.Tour.fromVeduta({ projectId: "door-clear", title: "Door clear", plan, photos: {}, planImage: null, planIsImage: false });
    const m = prop.model.metresPerPx, grid = tourWin.Tour.vedutaInternals.gridOf(prop.model);
    const br = prop.rooms.find((r) => r.id === "b"), xs = br.outline.map((p) => p[0]), ys = br.outline.map((p) => p[1]);
    const [rx0, ry0, rx1, ry1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], doors = [];
    const probe = (px, py, nx, ny) => {
      for (let dd = -0.3; dd <= 0.3; dd += 0.06) if (grid.at(px + nx * dd / m, py + ny * dd / m) === 1) return;
      if (grid.at(px + nx * 0.5 / m, py + ny * 0.5 / m) >= 2 && grid.at(px - nx * 0.5 / m, py - ny * 0.5 / m) >= 2) doors.push([px * m, py * m, nx, ny]);
    };
    for (let x = rx0 + 0.2 / m; x <= rx1 - 0.2 / m; x += 0.1 / m) { probe(x, ry0, 0, -1); probe(x, ry1, 0, 1); }
    for (let y = ry0 + 0.2 / m; y <= ry1 - 0.2 / m; y += 0.1 / m) { probe(rx0, y, -1, 0); probe(rx1, y, 1, 0); }
    assert(doors.length > 0, "bathroom must have a doorway");
    const tight = (rx1 - rx0) * (ry1 - ry0) * m * m < 5.5 ? 0.24 : 0.5;
    if (clear) for (const f of prop.furnishing.filter((it) => it.room === "b" && it.fromPlan)) {
      const [a, b] = tourWin.Tour.Interior.sizeOf(f), [W, D] = f.rot % 180 ? [b, a] : [a, b];
      const r = [f.x * m - W / 2, f.y * m - D / 2, f.x * m + W / 2, f.y * m + D / 2];
      for (const [dx, dy, nx] of doors) {
        const ex = Math.max(r[0] - dx, 0, dx - r[2]), ey = Math.max(r[1] - dy, 0, dy - r[3]);
        assert(!((nx ? ey : ex) < 0.01 && (nx ? ex : ey) < tight), `${f.type} stands in the doorway at (${dx.toFixed(2)}, ${dy.toFixed(2)})`);
      }
    }
    return doors;
  };
  // vertical shared wall: the 2.6 x 1.9 m room moves its door clear of the basin
  await doorClear({ width: 6.6, depth: 4, rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 4 }, { id: "b", name: "Bathroom", x: 4, y: 0, width: 2.6, depth: 1.9 }],
    fixtures: [["bath", 0.94, 0.21, 0.56, 1.36], ["basin", 0.23, 0.93, 0.32, 0.4], ["wc", 2.03, 0.97, 0.32, 0.56], ["shower", 1.63, 0.03, 0.72, 0.72]].map(([type, x, y, width, depth]) => ({ type, room: "b", x: 4 + x, y, width, depth })) });
  // horizontal shared wall: doorway slides past a midpoint basin
  await doorClear({ width: 4, depth: 6.2, rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 4 }, { id: "b", name: "Bathroom", x: 0, y: 4, width: 2.6, depth: 2.2 }],
    fixtures: [{ type: "basin", room: "b", x: 1.05, y: 4.05, width: 0.5, depth: 0.4 }] });
  // two candidate walls: hall wall lined with bath + basin, living wall clear -> door opens on the clear wall
  const twoWallDoors = await doorClear({ width: 6.6, depth: 6.2,
    rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 4 }, { id: "l", name: "Living Room", x: 4, y: 2.2, width: 2.6, depth: 4 }, { id: "b", name: "Bathroom", x: 4, y: 0, width: 2.6, depth: 2.2 }],
    fixtures: [{ type: "bath", room: "b", x: 4.05, y: 0.1, width: 0.7, depth: 1.5 }, { type: "basin", room: "b", x: 4.05, y: 1.65, width: 0.45, depth: 0.5 }] });
  assert(twoWallDoors.every(([, , nx, ny]) => nx === 0 && ny === 1), "doorway should move to the clear wall when the hall wall is lined with fixtures");
  // repair doorways cut by ensureConnected also avoid a fixture at the wall midpoint
  {
    const mpp = 0.04, CELL = 2, cm = mpp * CELL, GW = Math.ceil(8 / cm), GH = Math.ceil(4 / cm), g = new Uint8Array(GW * GH).fill(1);
    const rooms = [
      { id: "h", name: "Hall", type: "hall", src: {}, px: [0.5 / mpp, 0.5 / mpp, 3.5 / mpp, 3.5 / mpp], area: (3 * 3) / mpp / mpp },
      { id: "b", name: "Bathroom", type: "bathroom", src: {}, px: [3.5 / mpp, 0.5 / mpp, 6.5 / mpp, 3.5 / mpp], area: (3 * 3) / mpp / mpp },
    ];
    for (const r of rooms) for (let y = Math.floor(r.px[1] / CELL) + 1; y < Math.ceil(r.px[3] / CELL) - 1; y++)
      for (let x = Math.floor(r.px[0] / CELL) + 1; x < Math.ceil(r.px[2] / CELL) - 1; x++) g[y * GW + x] = 2;
    const midY = 2 / mpp, fix = new Map([["b", [[3.55 / mpp, midY - 0.3 / mpp, 4.1 / mpp, midY + 0.3 / mpp]]]]);
    assert.equal(tourWin.Tour.vedutaInternals.ensureConnected({ GW, GH, CELL, g }, rooms, mpp, fix), 1, "ensureConnected cuts one repair doorway");
    const wallX = Math.floor(3.5 / cm);
    assert.equal(g[Math.floor(midY / CELL) * GW + wallX], 1, "repair doorway should stay clear of the midpoint fixture");
  }
  // the doorway isn't moved clear of a fixture into a corner the other fixtures close off
  for (const [w, d, from, to, drawn] of [
    [2.954, 2.863, 2.4, 2.9, [["basin", 0.84, 0, 0.5, 0.4], ["wc", 0, 0.33, 0.4, 0.7], ["shower", 2.05, 0.11, 0.9, 0.9]]],
    // (you can walk through a shower, so here the way in is across it and not beside the WC)
    [2.298, 1.802, 1.8, 2.4, [["basin", 0, 0.05, 0.5, 0.4], ["wc", 1.72, 0, 0.4, 0.7], ["shower", 0.63, 0, 0.9, 0.9]]],
    // (a WC's back panel is 0.6 m wide, so the way in isn't squeezed past it)
    [2.83, 2.144, 2, 2.7, [["bath", 1.13, 0, 1.7, 0.7], ["basin", 1.66, 1.74, 0.5, 0.4], ["wc", 0.14, 0, 0.7, 0.4], ["shower", 0, 1.03, 0.9, 0.9]]],
  ]) {
    const doors = await doorClear({ width: 4, depth: 4 + d, rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 4 }, { id: "b", name: "Bathroom", x: 0, y: 4, width: w, depth: d }],
      fixtures: drawn.map(([type, x, y, width, depth]) => ({ type, room: "b", x, y: 4 + y, width, depth })) }, false);
    assert(doors.some(([x]) => x > from && x < to), `the doorway leads into the room in ${w} x ${d} m`);
  }
  // the space kept for a long basin in a corner is the space it's built in, so the doorway doesn't open onto it
  await doorClear({ width: 4, depth: 6.29, rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 4 }, { id: "b", name: "Bathroom", x: 0, y: 4, width: 2.08, depth: 2.29 }], fixtures: [{ type: "basin", room: "b", x: 0, y: 4.1, width: 1.14, depth: 0.45 }] });
  // passages between rooms measured apart: rooms are [id, type, floor, x0, y0, x1, y1] in metres; gives where along the first wall each one opens
  const passage = (list, fixtures) => {
    const mpp = 0.04, CELL = 2, cm = mpp * CELL, GW = Math.ceil(9 / cm), GH = Math.ceil(6 / cm), g = new Uint8Array(GW * GH);
    const rooms = list.map(([id, type, floor, ...b]) => ({ id, name: id, type, src: { floor }, px: b.map((v) => v / mpp), area: ((b[2] - b[0]) * (b[3] - b[1])) / mpp / mpp }));
    for (const r of rooms) { const [x0, y0, x1, y1] = r.px.map((v) => Math.round(v / CELL)); for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) g[y * GW + x] = x === x0 || y === y0 || x === x1 - 1 || y === y1 - 1 ? 1 : 2; }
    const cut = tourWin.Tour.vedutaInternals.ensureConnected({ GW, GH, CELL, g }, rooms, mpp, new Map([["b", fixtures.map((f) => f.map((v) => v / mpp))]]));
    const x = Math.round(list[0][5] / cm) - 1, open = [];
    for (let y = 0; y < GH; y++) if (g[y * GW + x] === 2) open.push((y + 0.5) * cm);
    return { cut, from: open[0], to: open[open.length - 1] };
  };
  {
    // the spot clear of the basin runs through a room upstairs, but there is another one further along
    const { cut, from } = passage([["h", "hall", 0, 0.5, 0.5, 3.5, 5.5], ["b", "bathroom", 0, 4.5, 0.5, 7.5, 5.5], ["up", "bedroom", 1, 3.6, 0.5, 4.4, 2.6]], [[4.6, 2.75, 5.1, 3.45]]);
    assert(cut === 1 && from > 2.6, "a passage finds a way round both a fixture and another storey");
  }
  {
    // a basin just inside the far end of a passage counts as much as one at a shared wall
    const { cut, from, to } = passage([["h", "hall", 0, 0.5, 0.5, 3.5, 4.5], ["b", "bathroom", 0, 4.9, 0.5, 7.5, 4.5]], [[5, 2.2, 5.5, 2.8]]);
    assert(cut === 1 && (to < 2.2 || from > 2.8), "a passage doesn't come out at a fixture");
  }
  // a basin drawn flat against any wall (including a thin hall wall, a corner, or with a doorway behind it) keeps its back to that wall
  for (const [label, plan, expectRot] of [
    ["top hall wall beside doorway", { width: 4, depth: 6.863, rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 4 }, { id: "b", name: "Bathroom", x: 0, y: 4, width: 2.954, depth: 2.863 }], fixtures: [{ type: "basin", room: "b", x: 0.84, y: 4, width: 0.5, depth: 0.4 }, { type: "wc", room: "b", x: 0, y: 4.33, width: 0.4, depth: 0.7 }, { type: "shower", room: "b", x: 2.05, y: 4.11, width: 0.9, depth: 0.9 }] }, 0],
    ["bottom hall wall corner", { width: 4, depth: 6.863, rooms: [{ id: "b", name: "Bathroom", x: 0, y: 0, width: 2.954, depth: 2.863 }, { id: "h", name: "Hall", x: 0, y: 2.863, width: 4, depth: 4 }], fixtures: [{ type: "basin", room: "b", x: 0, y: 2.463, width: 0.5, depth: 0.4 }] }, 180],
    ["left hall wall corner", { width: 6.954, depth: 4, rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 4 }, { id: "b", name: "Bathroom", x: 4, y: 0, width: 2.954, depth: 2.863 }], fixtures: [{ type: "basin", room: "b", x: 4, y: 0, width: 0.4, depth: 0.5 }] }, 90],
    ["right hall wall", { width: 6.954, depth: 4, rooms: [{ id: "b", name: "Bathroom", x: 0, y: 0, width: 2.954, depth: 2.863 }, { id: "h", name: "Hall", x: 2.954, y: 0, width: 4, depth: 4 }], fixtures: [{ type: "basin", room: "b", x: 2.554, y: 0.84, width: 0.4, depth: 0.5 }] }, 270],
    ["doorway behind basin on top wall", { width: 4, depth: 6.863, rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 1.0, depth: 4 }, { id: "b", name: "Bathroom", x: 0, y: 4, width: 2.954, depth: 2.863 }], fixtures: [{ type: "basin", room: "b", x: 0.25, y: 4, width: 0.5, depth: 0.4 }] }, 0],
    ["doorway behind basin on left wall", { width: 6.954, depth: 4, rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 1.0 }, { id: "b", name: "Bathroom", x: 4, y: 0, width: 2.954, depth: 2.863 }], fixtures: [{ type: "basin", room: "b", x: 4, y: 0.25, width: 0.4, depth: 0.5 }] }, 90],
  ]) {
    await tourWin.Tour.fromVeduta({ projectId: "basin-rot", title: label, plan, photos: {}, planImage: null, planIsImage: false });
    const v = tourWin.Tour.vedutaFixtures.b.find((x) => x.type === "vanity");
    assert.equal(v && v.rot, expectRot, `basin ${label}: expected rot ${expectRot}, got ${v && v.rot}`);
  }
  // a bed or basin in a corner has its head or back to the right wall, though a side is near one too
  for (const [label, type, x, y, width, depth, expectRot] of [
    ["head 0.3 m off", "bed", 0, 0.3, 0.9, 1.4, 0],
    ["head 0.5 m off, at the bottom", "bed", 2.4, 1.1, 1.2, 1.9, 180],
    ["head to the left", "bed", 0.2, 0, 2, 1.5, 90],
    ["back to the hall wall", "basin", 0.2, 0, 0.45, 0.55, 0],
    ["back to the left wall", "basin", 0, 0.2, 0.55, 0.45, 90],
    ["long side to the hall wall", "basin", 0, 0.2, 1.1, 0.45, 0],
  ]) {
    const D = 3.5, W = 3.6;
    await tourWin.Tour.fromVeduta({ projectId: "corner-rot", title: label, plan: { width: 4, depth: 3 + D, rooms: [{ id: "h", name: "Hall", x: 0, y: 0, width: 4, depth: 3 }, { id: "b", name: type === "bed" ? "Bedroom" : "Bathroom", x: 0, y: 3, width: W, depth: D }],
      fixtures: [{ type, room: "b", x, y: 3 + y, width, depth }] }, photos: {}, planImage: null, planIsImage: false });
    const v = tourWin.Tour.vedutaFixtures.b[0];
    assert.equal(v.rot, expectRot, `${type} ${label}: expected rot ${expectRot}, got ${v.rot}`);
  }
}
// a building drawn apart from the house is reached by a path outside
{
  const I = tourWin.Tour.vedutaInternals, R = (name, x, y, width, depth) => ({ name, src: { x, y, width, depth }, type: I.typeOf(name) });
  const reached = (list) => {
    const rooms = list.map((r) => R(...r)), n = rooms.length, plan = { width: Math.max(...rooms.map((r) => r.src.x + r.src.width)), depth: Math.max(...rooms.map((r) => r.src.y + r.src.depth)) };
    const { tr, mpp } = I.syntheticModel(plan, rooms); I.closeFrontDoors(tr, rooms, mpp); I.ensureConnected(tr, rooms, mpp);
    const { GW, GH, CELL, g } = tr, rad = 3, ok = (k) => { for (let y = -rad; y <= rad; y++) for (let x = -rad; x <= rad; x++) if (!(g[k + y * GW + x] >= 2)) return false; return true; };
    const mid = (r) => Math.floor((r.px[1] + r.px[3]) / 2 / CELL) * GW + Math.floor((r.px[0] + r.px[2]) / 2 / CELL), seen = new Set([mid(rooms[0])]), todo = [...seen];
    while (todo.length) { const k = todo.pop(); for (const q of [k - 1, k + 1, k - GW, k + GW]) if (!seen.has(q) && ok(q)) { seen.add(q); todo.push(q); } }
    return rooms.slice(0, n).filter((r) => !seen.has(mid(r))).map((r) => r.name);
  };
  const home = [["Living Room", 0, 0, 5, 6]], away = (name, x, y) => [...home, [name, x, y, 3, 5]];
  assert.deepEqual(reached([["Hall", 0, 0, 3, 5], ["Garage", 8, 0, 3, 5]]), [], "garage facing a hall's closed front door");
  assert.deepEqual(reached([["Hall", 0, 0, 3, 5], ["Garage", 6, 9, 3, 5]]), [], "garage off the corner of a hall");
  for (const over of [2, 1.2, 1, 0.8, 0.4, 0, -1]) {
    assert.deepEqual(reached(away("Garage", 10, 6 - over)), [], `garage beside the house, ${over} m of facing wall`);
    assert.deepEqual(reached(away("Garage", 5 - over, 11)), [], `garage below the house, ${over} m of facing wall`);
  }
  for (const y of [0, 0.5, 1]) assert.deepEqual(reached(away("Garage", 10, y)), [], `garage facing a window, ${y} m down`);
  for (const name of ["Garden Cabin", "Garden Lodge", "Garden Annexe", "Garden Summer House", "Garden Stable"]) assert.deepEqual(reached(away(name, 10, 1)), [], name);
  for (const name of ["Garden", "Annexe Garden", "Cabin Terrace", "Garden Cabin Patio", "Garden Lodge Decking", "Garden Shed Terrace", "Garden Annexe Garden", "Garden Cabin Rear Patio", "Garden Cabin, Rear Patio", "Shed - Patio"]) assert.equal(I.typeOf(name), "terrace", name);
  for (const name of ["Garden Shed", "Shed (garden)", "Patio Store", "Store Under Deck", "Shed by the Patio", "Garden Cabin with Terrace", "Store (deck)", "Store, Under Deck"]) assert.equal(I.typeOf(name), "other", name);
  // a path running past windows leaves them alone, even those of a storey drawn beside it
  {
    const rooms = [["Living Room", 0, 0, 5, 6], ["Garage", 14, 1, 3, 5], ["Bedroom", 7, 4.6, 5, 4, 1]].map(([name, x, y, width, depth, fl = 0]) => ({ name, src: { x, y, width, depth, floor: fl }, type: I.typeOf(name) }));
    const { tr, mpp } = I.syntheticModel({ width: 17, depth: 9 }, rooms), k = Math.floor(rooms[2].px[1] / tr.CELL), row = () => { let n = 0; for (let y = k - 2; y <= k + 2; y++) for (let x = Math.ceil(rooms[2].px[0] / tr.CELL) + 3; x < rooms[2].px[2] / tr.CELL - 3; x++) n += tr.g[y * tr.GW + x] === 1; return n; };
    const before = row(); I.ensureConnected(tr, rooms, mpp);
    assert.ok(rooms.some((r) => r.path), "a path should run past the bedroom"); assert.equal(row(), before, "the bedroom's window should stay");
  }
  // in the finished model a path is only entered from its own storey: a window touching it upstairs is glass, not a way in
  for (const y of [3.4, 3.8, 4.2, 4.24, 4.28, 4.32, 4.4, 4.6]) {
    const room = (id, name, x, yy, width, depth, floor = 0) => ({ id, name, x, y: yy, width, depth, floor });
    const prop = await tourWin.Tour.fromVeduta({ projectId: "path-window", title: "Path by a window", plan: { width: 17, depth: 9, rooms: [room("living", "Living Room", 0, 0, 5, 6), room("garage", "Garage", 14, 1, 3, 5), room("bed", "Bedroom", 7, y, 5, 4, 1)] }, photos: {}, planImage: null, planIsImage: false });
    const { w, h } = prop.model.grid, G = tourWin.Tour.decodeGrid(prop.model.grid), cell = prop.model.cell, bed = prop.rooms.find((r) => r.id === "bed").outline, xs = bed.map((p) => p[0] / cell), ys = bed.map((p) => p[1] / cell);
    const inBed = (i) => { const X = i % w + 0.5, Y = Math.floor(i / w) + 0.5; return X > Math.min(...xs) && X < Math.max(...xs) && Y > Math.min(...ys) && Y < Math.max(...ys); };
    const seen = new Set(), todo = []; G.forEach((v, i) => { if (v === 5 && !inBed(i)) { seen.add(i); todo.push(i); } });
    while (todo.length) { const i = todo.pop(); for (const j of [i - 1, i + 1, i - w, i + w]) if (G[j] >= 2 && !seen.has(j)) { seen.add(j); todo.push(j); } }
    assert.ok(![...seen].some(inBed), `the bedroom upstairs at ${y} m should not open onto the path`);
  }
  // a doorway cut through a window on to a path has wall each side, so it's drawn as a doorway and not a hole between panes
  {
    const room = (id, name, x, y, width, depth) => ({ id, name, x, y, width, depth, floor: 0 });
    const prop = await tourWin.Tour.fromVeduta({ projectId: "path-door", title: "Path to a window", plan: { width: 20, depth: 14, rooms: [room("hall", "Hall", 6, 7, 2, 7), room("living", "Living Room", 2, 7, 4, 7), room("bed", "Bedroom", 8, 7, 4, 3.5), room("bath", "Bathroom", 8, 10.5, 4, 3.5), room("cabin", "Garden Cabin", 16, 7, 3.5, 3.5)] }, photos: {}, planImage: null, planIsImage: false });
    const { w } = prop.model.grid, G = tourWin.Tour.decodeGrid(prop.model.grid), cell = prop.model.cell, path = prop.rooms.find((r) => r.name === "Path").outline;
    const xs = path.map((p) => Math.round(p[0] / cell)), ys = path.map((p) => Math.round(p[1] / cell));
    for (const x of [Math.min(...xs) - 1, Math.max(...xs)]) {
      let line = ""; for (let y = Math.min(...ys) - 2; y < Math.max(...ys) + 2; y++) { const v = G[y * w + x]; line += v === 1 ? "#" : v >= 2 && v !== 5 ? "." : "o"; }
      assert.match(line, /#\.+#/, `the path's doorway should stand between walls: ${line}`);
    }
  }
}

console.log(`Passed ${CASES.length} calibrated plans, scale validation, page identity, blank/divided raster plans, and synthetic bathroom/WC checks.`);
