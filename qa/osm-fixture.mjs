// A stand-in for OpenStreetMap round the sample flat (Piccadilly, facing Green Park), in Overpass's own format, so the
// building lookup and the window view can be checked without the network. Outlines are invented; the tags are the
// kinds the real map has: recorded heights, storey counts, building parts, and buildings with neither.
export const AT = { lat: 51.50665, lng: -0.1442 };
const kx = 111320 * Math.cos((AT.lat * Math.PI) / 180), ky = 110574;
const ll = ([e, n]) => ({ lat: AT.lat + n / ky, lon: AT.lng + e / kx });
const TURN = 44;   // Piccadilly runs roughly north-east here, and the plan's compass agrees
let id = 1;
const way = (pts, tags) => ({ type: "way", id: id++, tags, geometry: [...pts, pts[0]].map(ll) });
const line = (pts, tags) => ({ type: "way", id: id++, tags, geometry: pts.map(ll) });
const turn = (pts, deg, cx = 0, cy = 0) => { const a = (-deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return pts.map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]); };
const box = (x, y, w, d, deg = 0) => turn([[0, 0], [w, 0], [w, d], [0, d]], deg, x, y);
export function fixture() {
  id = 1; const el = [], rnd = (() => { let s = 5; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  el.push(way(turn([[-32, -20], [30, -20], [30, 22], [-32, 22]], TURN), { building: "apartments", "building:levels": "9", height: "34", name: "Clarges Mayfair" }));
  // blocks north of Piccadilly, squared to the street
  for (let r = 0; r < 5; r++) for (let c = -5; c <= 5; c++) {
    if (r === 0 && c === 0) continue;
    let x = c * 78 - 34; const y = -20 + r * 58;
    for (let k = 0; k < 4; k++) { const w = 13 + rnd() * 5, q = rnd(); el.push(way(turn(box(x, y + rnd() * 1.5, w, 38 + rnd() * 6), TURN), Object.assign({ building: q < 0.3 ? "yes" : q < 0.55 ? "office" : q < 0.8 ? "apartments" : "commercial" }, q < 0.2 ? { height: String(Math.round(17 + rnd() * 14)) } : q < 0.75 ? { "building:levels": String(4 + Math.round(rnd() * 4)) } : {}))); x += w; }
  }
  el.push(way(turn(box(150, 40, 26, 26), TURN), { building: "office", "building:levels": "20" }));   // a tower
  el.push(way(turn(box(150, 40, 26, 26), TURN), { "building:part": "yes", height: "72" }), way(turn(box(140, 34, 46, 40), TURN), { "building:part": "yes", height: "14" }));
  el.push(line(turn([[-300, -34], [300, -34]], TURN), { highway: "primary", name: "Piccadilly" }));
  for (let c = -5; c <= 5; c++) el.push(line(turn([[c * 78 - 39, -34], [c * 78 - 39, 280]], TURN), { highway: "residential" }));
  for (let r = 1; r < 5; r++) el.push(line(turn([[-300, -26 + r * 58], [300, -26 + r * 58]], TURN), { highway: "tertiary" }));
  el.push(way(turn([[-300, -44], [300, -44], [280, -290], [-280, -290]], TURN), { leisure: "park", name: "Green Park" }));
  for (let i = 0; i < 40; i++) el.push(Object.assign({ type: "node", id: id++, tags: { natural: "tree" } }, ll(turn([[-240 + i * 12, -42]], TURN)[0])));
  return { version: 0.6, elements: el };
}
