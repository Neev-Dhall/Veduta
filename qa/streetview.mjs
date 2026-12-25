// Checks that Street View lands on the right buildings when seen from the flat's height. No Google key needed: the
// drawn street is photographed from kerb height as Street View's six pictures (tinted, so they can be told apart),
// served back as if from Google, and the two window views are compared.
// Usage: npm run dev, then  node qa/streetview.mjs   -> qa/out/streetview/*.jpg and a pass or fail
import { chromium } from "playwright";
import fs from "node:fs";
import { AT, fixture } from "./osm-fixture.mjs";
const base = process.env.QA_BASE || "http://localhost:5173", out = new URL("./out/streetview/", import.meta.url).pathname; fs.mkdirSync(out, { recursive: true });
const kx = 111320 * Math.cos((AT.lat * Math.PI) / 180), PANO = { e: -23.6, n: -24.5 }, pano = { lat: AT.lat + PANO.n / 110574, lng: AT.lng + PANO.e / kx };
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const VIEWS = [["reception", { x: 26, y: 245, deg: 90, pitch: -22 }], ["reception", { x: 70, y: 250, deg: 90, pitch: -6 }]];   // at the window looking down on the street, and from inside the room
async function open(shots) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  page.on("pageerror", (e) => console.log("page error:", e.message));
  await page.route(/api\/interpreter/, (r) => r.fulfill({ json: fixture(), headers: { "access-control-allow-origin": "*" } }));
  if (shots) {
    await page.addInitScript((at) => {
      const LL = (lat, lng) => ({ lat: () => lat, lng: () => lng });
      window.google = { maps: { StreetViewStatus: { OK: "OK" }, StreetViewPreference: { NEAREST: "n" }, StreetViewSource: { OUTDOOR: "o" }, StreetViewPanorama: class {
        constructor(el, o) { window.__pano = this; this.o = o; this.pov = { ...o.pov }; this.zoom = o.zoom; this.on = {}; el.innerHTML = '<div style="position:absolute;inset:0;background:#8aa"></div>'; }
        addListener(k, f) { (this.on[k] ||= []).push(f); return { remove() {} }; } fire(k) { (this.on[k] || []).forEach((f) => f()); }
        getPov() { return this.pov; } setPov(p) { this.pov = p; this.fire("pov_changed"); } getZoom() { return this.zoom; } setZoom(z) { this.zoom = z; this.fire("zoom_changed"); } getStatus() { return "OK"; } setVisible() {} getPosition() { return LL(at.lat, at.lng); } }, StreetViewService: class { getPanorama(q, cb) { cb({ location: { pano: "test", latLng: LL(at.lat, at.lng) }, imageDate: "2026-05" }, "OK"); } } } };
      const wait = setInterval(() => { if (window.TOUR_CONFIG) { window.TOUR_CONFIG.MAPS_API_KEY = "test-key"; clearInterval(wait); } }, 5);
    }, pano);
    await page.route(/maps\/api\/streetview/, (r) => { const q = new URL(r.request().url()).searchParams; r.fulfill({ body: shots[`${q.get("heading")},${q.get("pitch")}`], contentType: "image/jpeg", headers: { "access-control-allow-origin": "*" } }); });
  }
  await page.goto(`${base}/tour/index.html?quality=high&gi=0`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.Tour?.__w3?.outside?.real, null, { timeout: 120000, polling: 300 });
  await page.waitForTimeout(6000);
  return page;
}
const view = (page, [room, k]) => page.evaluate(async ([room, k]) => {
  const r = Tour.P.rooms.find((q) => q.id === room), v = typeof k === "object" ? k : r.views[k], w = Tour.__w3; Tour.emit("tour:room", { roomId: room, source: "plan" }); Tour.walkTo(v.x, v.y, v.deg, v.pitch ?? -4, false);
  await new Promise((q) => setTimeout(q, 2500)); w.photo(4); return w.renderer.domElement.toDataURL("image/jpeg", 0.9);
}, [room, k]);
const save = (n, u) => fs.writeFileSync(out + n, Buffer.from(u.split(",")[1], "base64"));

let page = await open(null);
const drawn = []; for (const v of VIEWS) { drawn.push(await view(page, v)); save(`${v[0]}-${drawn.length}-drawn.jpg`, drawn.at(-1)); }
const shots = await page.evaluate(({ e, n }) => {
  const w = Tour.__w3, T3 = w.THREE, o = w.outside, N = ((Number.isFinite(Tour.P.north) ? Tour.P.north : w.place.square || 0) * Math.PI) / 180, [x, z] = o.at([e, n]);
  const cam = new T3.PerspectiveCamera(90, 1, 0.1, 3000), sc = new T3.Scene(), home = o.group.parent, sky = w.scene.children.find((m) => m.isMesh && m.renderOrder === -1);
  const lamp = new T3.DirectionalLight(0xfff0dd, 1.4); lamp.position.copy(w.sun.position); sc.add(o.group, sky, new T3.HemisphereLight(0xffffff, 0x99958c, 1.0), lamp);
  const cv = document.createElement("canvas"); cv.width = cv.height = 640; const r = new T3.WebGLRenderer({ canvas: cv, preserveDrawingBuffer: true, antialias: true }); r.setSize(640, 640, false); r.outputEncoding = T3.sRGBEncoding;
  const res = {}, c2 = document.createElement("canvas"); c2.width = c2.height = 640; const g = c2.getContext("2d");
  for (const [h, p] of [[0, 0], [90, 0], [180, 0], [270, 0], [0, 90], [0, -90]]) {
    const a = (h * Math.PI) / 180 - N, f = new T3.Vector3(Math.sin(a), 0, -Math.cos(a)); cam.position.set(x, o.ground + 2.5, z);
    cam.up.copy(p ? f.clone().multiplyScalar(p > 0 ? -1 : 1) : new T3.Vector3(0, 1, 0)); cam.lookAt(cam.position.clone().add(p ? new T3.Vector3(0, Math.sign(p), 0) : f));
    r.render(sc, cam); g.globalCompositeOperation = "source-over"; g.drawImage(cv, 0, 0); g.globalCompositeOperation = "multiply"; g.fillStyle = "#ffb0ff"; g.fillRect(0, 0, 640, 640);
    res[`${h},${p}`] = c2.toDataURL("image/jpeg", 0.93).split(",")[1];
  }
  home.add(o.group, sky); return res;
}, PANO);
for (const k in shots) { shots[k] = Buffer.from(shots[k], "base64"); fs.writeFileSync(`${out}photo-${k.replace(",", "_")}.jpg`, shots[k]); }
await page.close(); page = await open(shots);
const on = await page.evaluate(() => document.querySelector(".w3-outlook span")?.textContent); console.log("chip:", on, "|", await page.evaluate(() => document.querySelector(".w3-height span")?.textContent + " | " + document.querySelector(".w3-height")?.title));
let ok = on === "Window view: Google Street View";
for (let i = 0; i < VIEWS.length; i++) {
  const u = await view(page, VIEWS[i]); save(`${VIEWS[i][0]}-${i + 1}-street.jpg`, u);
  // edges (not colours) of the drawn and photographed views should coincide wherever the tint shows
  const m = await page.evaluate(async ([a, b]) => {
    const px = async (u) => { const im = new Image(); im.src = u; await im.decode(); const c = document.createElement("canvas"); c.width = 480; c.height = 300; const g = c.getContext("2d"); g.drawImage(im, 0, 0, 480, 300); return g.getImageData(0, 0, 480, 300).data; };
    const A = await px(a), B = await px(b), L = (d, i) => 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; let n = 0, sa = 0, sb = 0, sab = 0, saa = 0, sbb = 0;
    for (let y = 1; y < 299; y++) for (let x = 1; x < 479; x++) { const i = (y * 480 + x) * 4; if (!(B[i] > B[i + 1] * 1.15 && B[i + 2] > B[i + 1] * 1.05)) continue; const e = (d) => Math.hypot(L(d, i + 4) - L(d, i - 4), L(d, i + 1920) - L(d, i - 1920)), p = e(A), q = e(B); n++; sa += p; sb += q; sab += p * q; saa += p * p; sbb += q * q; }
    return { share: n / (478 * 298), match: (sab / n - (sa / n) * (sb / n)) / Math.sqrt((saa / n - (sa / n) ** 2) * (sbb / n - (sb / n) ** 2)) };
  }, [drawn[i], u]);
  console.log(VIEWS[i][0], "photo covers", (m.share * 100).toFixed(1) + "% of the picture, edges line up", m.match.toFixed(2)); if (i === 0 && !(m.share > 0.02 && m.match > 0.35)) ok = false;
}
// the Street View page: framed to the building's height, with the marker on the flat's floor
const page2 = await page.evaluate(async (at) => {
  Tour.emit("tour:outside"); for (let i = 0; i < 80 && !(window.__pano && document.querySelector(".tx-flat:not([hidden])")); i++) await new Promise((r) => setTimeout(r, 100));
  const p = window.__pano, el = document.querySelector(".tx-flat"), box = document.querySelector(".tx-pano").getBoundingClientRect(), pos = () => { const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform); return [+m[1] / box.width, +m[2] / box.height]; };
  const start = { pov: { ...p.pov }, zoom: p.zoom, at: pos(), text: el.textContent }, aim = Tour.Building.aim(Tour.__w3.place, at, box.width / box.height);
  p.setPov({ heading: aim.heading, pitch: aim.flat }); const centred = pos(); p.setPov({ heading: aim.heading + 180, pitch: 0 });
  return { start, aim, centred, behind: el.hidden };
}, pano);
console.log("street page:", page2.start.text, "| tilt", page2.start.pov.pitch.toFixed(0) + "°, zoom", page2.start.zoom.toFixed(2), "| marker at", page2.start.at.map((v) => v.toFixed(2)).join(", "), "| centred when looked at:", page2.centred.map((v) => v.toFixed(2)).join(", "));
if (!(page2.start.at[1] > 0.02 && page2.start.at[1] < 0.6 && Math.abs(page2.centred[0] - 0.5) < 0.01 && Math.abs(page2.centred[1] - 0.5) < 0.01 && page2.behind)) ok = false;
await page.screenshot({ path: out + "page.jpg", type: "jpeg", quality: 80 });
console.log(ok ? "PASS" : "FAIL"); await browser.close(); process.exit(ok ? 0 : 1);
