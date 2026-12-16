// Node 22.18+: node qa/blueprint.mjs
import assert from "node:assert/strict";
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
  if (x < 40 || x >= 600 || y < 40 || y >= 360 || (x >= 315 && x < 325 && Math.abs(y - 200) > 24)) {
    const p = (y * 640 + x) * 4;
    data.fill(0, p, p + 3);
  }
}
const result = await detectRooms(image);
assert.equal(result.rooms.length, 2);
assert(blueprint(result.rooms, result.metres, 640 / 400));
console.log(`Passed ${CASES.length} calibrated plans, scale validation, page identity, blank and divided raster plans.`);
