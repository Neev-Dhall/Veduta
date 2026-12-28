// Checks how the walk-through works out a flat's height from its address: node qa/building.mjs (no browser, no network)
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import { AT, fixture } from "./osm-fixture.mjs";
const load = (net) => {
  const store = new Map(), w = { Tour: { emit() {} }, TOUR_CONFIG: {} };
  const ctx = { window: w, location: { search: "" }, console: { info() {} }, URLSearchParams, AbortController, setTimeout, clearTimeout, localStorage: new Proxy({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }), fetch: async (u, o) => { const r = await net(String(u), o); if (!r) throw new Error("offline"); return { ok: true, json: async () => r }; } };
  vm.runInNewContext(fs.readFileSync(new URL("../public/tour/js/building.js", import.meta.url), "utf8"), ctx); return w;
};
const B = load(() => null).Tour.Building, near = (a, b, d, m) => assert.ok(Math.abs(a - b) <= d, `${m}: ${a} should be about ${b}`);

// which floor, from the way listings put it
for (const [text, want] of [["Seventh floor, 433 sq m", 7], ["Flat 12, 3rd Floor", 3], ["Ground Floor Flat, 8 Elm Road", 0], ["Lower ground floor", -1], ["Basement flat", -1], ["Top floor flat", "top"], ["Penthouse, One Hyde Park", "top"], ["Garden flat", 0], ["21st floor", 21], ["Raised ground floor", 0], ["Level 4, Tower B", 4], ["Twelfth-floor apartment", 12], ["12 High Street, SW7 2AZ", null], ["Flat 3, 14 Queen's Gate", null], ["First Avenue", null], ["Floor plan", null]]) assert.equal(B.floorFrom(text), want, text);
// heights from map tags
near(B.heightOf({ building: "yes", height: "24.5 m" })[0], 24.5, 0.01, "metres"); near(B.heightOf({ building: "yes", height: "80 ft" })[0], 24.4, 0.1, "feet");
near(B.heightOf({ building: "terrace", "building:levels": "3" })[0], 11.5, 0.3, "three-storey terrace"); assert.equal(B.heightOf({ building: "yes" })[1], null);

// the sample flat: seventh floor of a building recorded as 34 m and nine storeys
const osm = (u) => (/interpreter/.test(u) ? fixture() : null), flat = { location: AT, floors: [{ name: "Seventh floor" }], rooms: [] };
let i = await load(osm).Tour.Building.lookup(flat);
assert.ok(i.found && i.sure); assert.equal(i.floor, 7); near(i.heightNow, 34, 0.1, "height"); near(i.elevation, 26.1, 0.5, "floor height"); assert.equal(i.basis, "recorded"); assert.ok(i.buildings.length > 150);
// a tower mapped in parts takes its tallest part
assert.ok(i.buildings.some((b) => b.h === 72), "tower part");
// surveyed height wins over the map's
let w = load((u) => (/\/building\?/.test(u) ? { height: 36.2 } : osm(u))); w.TOUR_CONFIG.API_URL = "https://api.test"; i = await w.Tour.Building.lookup(flat); near(i.heightNow, 36.2, 0.01, "survey"); assert.equal(i.basis, "surveyed");
// the listing's floor is higher than the map's roof: believe the listing
i = await load(osm).Tour.Building.lookup({ ...flat, floors: [{ name: "Twentieth floor" }] }); assert.ok(i.heightNow > i.elevation + 3 && i.raised);
// no floor given, the viewer's own choice, and staying put next time
w = load(osm); i = await w.Tour.Building.lookup({ location: AT, floors: [], rooms: [] }); assert.equal(i.sure, false); i = await w.Tour.Building.setFloor({ location: AT }, 4); assert.equal(i.floor, 4); assert.equal((await w.Tour.Building.lookup({ location: AT, floors: [{ name: "Seventh floor" }] })).floor, 4);
// no floor given, but the plan says which storeys it shows: a house stands on the ground, a flat where the plan puts it
for (const [rooms, want] of [[[{ name: "Kitchen", storey: 0 }, { name: "Bedroom", storey: 1 }], 0], [[{ name: "Kitchen", storey: 2 }], 2], [[{ name: "Kitchen", storey: 0 }], 1], [[{ name: "Kitchen" }, { name: "Garage" }], 0]])
  assert.equal((await load(() => null).Tour.Building.lookup({ streetAddress: "1 Nowhere", rooms })).floor, want, JSON.stringify(rooms));
// a shed, garage or garden on the ground isn't a storey of the flat upstairs; a ground-floor hall of its own is, and so is a house's
for (const [low, want] of [["Shed", 1], ["Garage", 1], ["Bin Store", 1], ["Rear Garden", 1], ["Entrance Hall", 0], ["Garden Room", 0]])
  assert.equal((await load(() => null).Tour.Building.lookup({ streetAddress: "1 Nowhere", rooms: [{ name: low, storey: 0 }, { name: "Kitchen", storey: 1 }, { name: "Bedroom", storey: 1 }] })).floor, want, low);
assert.equal((await load(() => null).Tour.Building.lookup({ streetAddress: "1 Nowhere", rooms: [{ name: "Garage", storey: 0 }, { name: "Hall", storey: 0 }, { name: "Bedroom", storey: 1 }] })).floor, 0, "house with a garage");
// living rooms over a garage: one floor up in a flat (or when nothing says what the building is), but a house on the map stands on its garage
for (const [kind, want] of [["terrace", 0], ["detached", 0], ["apartments", 1], [undefined, 1]])
  assert.equal(B.place({ streetAddress: "1 Nowhere", rooms: [{ name: "Garage", storey: 0 }, { name: "Living room", storey: 1 }, { name: "Bedroom", storey: 2 }] }, { kind, buildings: [] }).floor, want, `garage under ${kind}`);
// a flat upstairs in a converted house (still a house on the map) keeps its floor whatever stands in the garden
for (const low of ["Shed", "Bike Store", "Garden", "Summer House"])
  assert.equal(B.place({ streetAddress: "1 Nowhere", rooms: [{ name: low, storey: 0 }, { name: "Kitchen", storey: 1 }, { name: "Bedroom", storey: 1 }] }, { kind: "terrace", buildings: [] }).floor, 1, `${low} under a flat in a house`);
// an address the map can't find falls back to its postcode; offline still gives a height from the floor
const asked = []; w = load((u) => { asked.push(u); return /nominatim/.test(u) ? [] : /postcodes/.test(u) ? { result: { latitude: AT.lat, longitude: AT.lng } } : osm(u); }); i = await w.Tour.Building.lookup({ streetAddress: "Flat 5, Second Floor, Made Up House, W1J 7EF", rooms: [] }); assert.ok(i.found); assert.equal(i.floor, 2); assert.ok(asked.some((u) => /postcodes/.test(u)));
i = await load(() => null).Tour.Building.lookup({ streetAddress: "Third floor, 1 Nowhere", rooms: [] }); assert.ok(!i.found); near(i.elevation, 9.65, 0.1, "offline");
// Street View's camera: from across the road, tilted up with the whole building and the flat's floor in frame
i = await load(osm).Tour.Building.lookup(flat); const kx = 111320 * Math.cos((AT.lat * Math.PI) / 180), a = B.aim(i, { lat: AT.lat - 24.5 / 110574, lng: AT.lng - 23.6 / kx }, 1.6);
near(a.heading, 44, 25, "heading"); assert.ok(a.pitch > 10 && a.pitch < 60 && a.flat > 30, JSON.stringify(a));
const far = B.aim(i, { lat: AT.lat - 110 / 110574, lng: AT.lng - 106 / kx }, 1.6); assert.ok(far.zoom > a.zoom && far.pitch < a.pitch, "further away: less tilt, more zoom");
console.log("building heights: all checks pass");
