// Is every home finished as well as the sample flat? Walks into each room of each test plan and scores what you see
// against the sample's own rooms: contrast and fine detail (blank walls score low), whether living spaces with an outside
// wall have daylight, and whether furniture and pictures stand where they should.
// Usage: node qa/quality.mjs [case ...]        QA_BASE, CHROME as in qa/run.mjs
import { chromium } from "playwright";
const base = process.env.QA_BASE || "http://127.0.0.1:5173", ALL = ["studio", "two-bed", "terrace-house", "family-house", "loft", "penthouse", "messy-ai", "micro", "odd-names", "bungalow"];
const cases = ["sample", ...(process.argv.slice(2).length ? process.argv.slice(2) : ALL)];
const b = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"], executablePath: process.env.CHROME });
const med = (l) => { const s = [...l].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
let ok = true, bar = null;
for (const id of cases) {
  const p = await b.newPage({ viewport: { width: 640, height: 400 } }), errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => { if (m.type() === "error" && !/Failed to load|ERR_|CORS|Access-Control/.test(m.text())) errs.push(m.text().slice(0, 160)); });
  await p.goto(id === "sample" ? `${base}/tour/index.html?quality=high` : `${base}/qa/harness.html?quality=high&case=${id}`, { waitUntil: "domcontentloaded" });
  let F = p; if (id !== "sample") { F = null; for (let i = 0; i < 300 && !F; i++) { await p.waitForTimeout(100); F = p.frames().find((f) => f.url().includes("/tour/index.html")); } }
  const lit = () => F.waitForFunction(() => window.Tour && Tour.__w3 && Tour.__w3.gi && Tour.__w3.gi.stats && Tour.__w3.gi.stats.done, null, { timeout: 300000, polling: 500 });
  await lit(); await p.waitForTimeout(3500); await lit();   // photos of a room are read after the first build, and rebuild it
  const rooms = await F.evaluate(() => Tour.P.rooms.map((r) => r.id)), seen = [];
  for (const r of rooms) seen.push(await F.evaluate(async (rid) => {
    const w = Tour.__w3, P = Tour.P, s = P.model.metresPerPx, room = Tour.roomById(P, rid); Tour.emit("tour:room", { roomId: rid });
    const q = w.trip ? w.trip.to : Object.assign({ pitch: -0.05 }, w.at); Tour.walkTo(q.x / s, q.z / s, (q.yaw * 180) / Math.PI, (q.pitch * 180) / Math.PI, false);
    for (let i = 0; i < 3; i++) await new Promise((k) => requestAnimationFrame(k)); await new Promise((k) => setTimeout(k, 400)); for (let i = 0; i < 14; i++) w.fx.render(performance.now() / 1000 + i * 2 + 100, false); w.photo(3);
    const c = document.createElement("canvas"); c.width = 480; c.height = 300; const g = c.getContext("2d"); g.drawImage(w.renderer.domElement, 0, 0, 480, 300); const d = g.getImageData(0, 0, 480, 300).data, L = new Float32Array(144000);
    for (let i = 0; i < L.length; i++) L[i] = 0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2];
    const mean = L.reduce((a, v) => a + v, 0) / L.length, contrast = Math.sqrt(L.reduce((a, v) => a + (v - mean) ** 2, 0) / L.length); let edge = 0; for (let y = 1; y < 299; y++) for (let x = 1; x < 479; x++) { const i = y * 480 + x; if (Math.hypot(L[i + 1] - L[i - 1], L[i + 480] - L[i - 480]) > 12) edge++; }
    return { id: rid, type: room.type, contrast, detail: (edge / 144000) * 100, mean };
  }, r));
  const plan = await F.evaluate(() => {
    const P = Tour.P, wins = P.windows; if (!wins) return null; const s = P.model.metresPerPx, C = P.model.cell, bad = [];
    const indoorItems = (P.furnishing || []).filter((f) => Tour.roomById(P, f.room));
    const dark = P.rooms.filter((r) => ["living", "bedroom", "dining", "kitchen", "study"].includes(r.type) && !wins.some((w) => w.room === r.id)).map((r) => r.id);
    // pictures belong on wall, not across glass
    for (const it of indoorItems.filter((f) => f.type === "print" || f.type === "mirror")) for (const w of wins) { if ((Math.round((it.rot || 0) / 90) % 2 === 0) !== w.horiz) continue; const along = w.horiz ? it.x / C : it.y / C, across = w.horiz ? it.y / C : it.x / C, line = w.horiz ? w.rect[1] : w.rect[0], a = w.horiz ? w.rect[0] : w.rect[1], n = w.horiz ? w.rect[2] : w.rect[3], half = it.w / 2 / (C * s); if (Math.abs(across - line) * C * s < 0.25 && along + half > a && along - half < a + n) bad.push(it.type + " over a window in " + it.room); }
    const areaOf = (r) => { const xs = r.outline.map((q) => q[0]), ys = r.outline.map((q) => q[1]); return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)) * s * s; };   // under 4 sq m with several doors, bare can be right
    const empty = P.rooms.filter((r) => areaOf(r) > 4 && ["living", "bedroom", "dining", "kitchen", "study", "bathroom"].includes(r.type) && !indoorItems.some((f) => f.room === r.id && !["print", "rug", "mirror", "plant"].includes(f.type))).map((r) => r.id);
    return { windows: wins.length, dark, empty, bad, look: P.look && P.look.name };
  });
  const main = seen.filter((r) => !["hall", "wardrobe", "utility", "terrace", "other"].includes(r.type)), use = main.length ? main : seen, got = { contrast: med(use.map((r) => r.contrast)), detail: med(use.map((r) => r.detail)), brightness: med(use.map((r) => r.mean)) };
  if (!bar) bar = got;
  // a room with no outside wall can't have a window; one dark room in a deep plan is a fact of the plan, not a fault
  const why = []; if (id !== "sample") { if (got.contrast < bar.contrast * 0.85) why.push("flat contrast"); if (got.detail < bar.detail * 0.85) why.push("too bare"); if (plan.empty.length) why.push("unfurnished: " + plan.empty); if (plan.bad.length) why.push(plan.bad[0]); if (plan.dark.length > 1) why.push("no daylight: " + plan.dark); }
  if (errs.length) why.push("errors: " + errs[0]); if (why.length) ok = false;
  console.log(`${id.padEnd(14)} contrast ${got.contrast.toFixed(0)}  detail ${got.detail.toFixed(0)}  brightness ${got.brightness.toFixed(0)}  ${plan ? `${plan.windows} windows, ${plan.look}${plan.dark.length ? ", no outside wall: " + plan.dark : ""}` : "(the bar)"}  ${why.length ? "FAIL " + why.join("; ") : "ok"}`);
  await p.close();
}
await b.close(); console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
