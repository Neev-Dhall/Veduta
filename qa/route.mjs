// Going from room to room: every pair of rooms in a plan should have a walk through the doorways that never crosses a
// wall, takes a few seconds, turns gently and ends in the right place. Usage: node qa/route.mjs [case ...]
import { chromium } from "playwright";
const base = process.env.QA_BASE || "http://127.0.0.1:5173", cases = process.argv.slice(2);
const b = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"], executablePath: process.env.CHROME });
let ok = true;
for (const id of cases.length ? cases : ["sample"]) {
  const p = await b.newPage({ viewport: { width: 640, height: 400 } }); p.on("pageerror", (e) => { console.log("ERROR", e.message); ok = false; });
  await p.goto(id === "sample" ? `${base}/tour/index.html` : `${base}/qa/harness.html?case=${id}&quality=low`, { waitUntil: "domcontentloaded" });
  let F = p; if (id !== "sample") { F = null; for (let i = 0; i < 200 && !F; i++) { await p.waitForTimeout(100); F = p.frames().find((f) => f.url().includes("/tour/index.html")); } }
  await F.waitForFunction(() => window.Tour && Tour.__w3 && Tour.P, null, { timeout: 180000, polling: 300 });
  const r = await F.evaluate(async () => {
    const w = Tour.__w3, P = Tour.P, s = P.model.metresPerPx, spots = {}, bad = [], none = [], jumps = [], times = []; let was = null; let walls = 0, longest = 0, spin = 0, slowest = 0, n = 0, furn = 0;
    for (const r of P.rooms) { const same = !was || was.floor === r.floor; was = r; Tour.emit("tour:room", { roomId: r.id }); const t = w.trip; spots[r.id] = t ? { ...t.to } : { ...w.at, pitch: -0.05 }; if (t) Tour.walkTo(t.to.x / s, t.to.z / s, 0, -4, false); else if (same && Tour.roomAtPoint(P, w.at.x / s, w.at.z / s) !== r) jumps.push(r.id); }
    for (const a of P.rooms) for (const c of P.rooms) {
      if (a === c || a.floor !== c.floor) continue; n++;
      const t0 = performance.now(), way = w.findWay(spots[a.id], spots[c.id]); slowest = Math.max(slowest, performance.now() - t0);
      if (!way) { none.push(a.id + ">" + c.id); continue; }
      const trip = Tour.Route.trip(way, { yaw: spots[a.id].yaw, pitch: 0 }, spots[c.id]); let g, last = spots[a.id].yaw, prev = spots[a.id], t = 0, hit = 0, at;
      do { g = trip.step(1 / 60); t += 1 / 60; if (w.cellAt(g.x, g.z) < 2) { hit++; at = [g.x.toFixed(2), g.z.toFixed(2)]; } if (!g.done) spin = Math.max(spin, Math.abs(g.yaw - last) * 60); last = g.yaw; if (Math.hypot(g.x - prev.x, g.z - prev.z) > 0.12) bad.push(a.id + ">" + c.id + " jumps"); prev = g; } while (!g.done && t < 20);
      if (hit) { walls++; bad.push(a.id + ">" + c.id + " wall x" + hit + " at " + at); } times.push(t); longest = Math.max(longest, trip.length);
      if (t > 13) bad.push(a.id + ">" + c.id + " slow " + t.toFixed(1));
    }
    times.sort((x, y) => x - y);
    return { rooms: P.rooms.length, trips: n, noWay: none, jumps, throughWalls: walls, seconds: times.length ? [times[0], times[times.length >> 1], times[times.length - 1]].map((v) => +v.toFixed(1)) : null, longest: +longest.toFixed(1), degPerSec: Math.round((spin * 180) / Math.PI), findMs: Math.round(slowest), bad: bad.slice(0, 8) };
  });
  console.log(id, JSON.stringify(r)); if (r.throughWalls || r.bad.length || r.noWay.length || r.jumps.length) ok = false; await p.close();
}
await b.close(); console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
