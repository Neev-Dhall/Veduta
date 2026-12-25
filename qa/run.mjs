// Opens every case in qa/cases.js in headless Chrome, visits each room's viewpoints and records what the
// walk-through looks like (frames + exposure stats), console errors, build time and frame rate.
// Usage: npm run dev, then  node qa/run.mjs [caseId ...] [--quality=low]   → qa/out/<case>/, then
// python3 qa/sheet.py for a labelled contact sheet per case. CHROME=/path/to/chrome if Playwright has none installed;
// QA_EXTRA="&ae=0" passes extra tour options, QA_TAG names the output folder.
import { chromium } from "playwright";
import fs from "node:fs";
import { CASES } from "./cases.js";

const args = process.argv.slice(2), quality = (args.find((a) => a.startsWith("--quality=")) || "").split("=")[1] || "";
const only = args.filter((a) => !a.startsWith("--"));
const base = process.env.QA_BASE || "http://localhost:5173";
const exe = process.env.CHROME || undefined;
const out = new URL("./out/", import.meta.url).pathname;

const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const summary = [];
for (const c of CASES.filter((c) => !only.length || only.includes(c.id))) {
  const dir = `${out}${c.id}${quality ? "-" + quality : ""}${process.env.QA_TAG || ""}/`; fs.mkdirSync(dir, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") logs.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 400) logs.push(`http ${r.status()}: ${r.url().slice(0, 200)}`); });
  const t0 = Date.now();
  let tour;
  const res = { id: c.id, title: c.title, note: c.note, logs, rooms: [] };
  try {
    await page.goto(`${base}/qa/harness.html?case=${c.id}&quality=${quality || "high"}${process.env.QA_EXTRA || ""}`, { waitUntil: "domcontentloaded", timeout: 120000 });
    for (let i = 0; i < 240 && !tour; i++) { await page.waitForTimeout(500); tour = page.frames().find((f) => f.url().includes("/tour/index.html")); }
    await tour.waitForFunction(() => (window.Tour && Tour.__w3 && Tour.P) || document.querySelector(".fatal"), null, { timeout: 180000, polling: 500 });
    res.buildSeconds = (Date.now() - t0) / 1000;
    res.fatal = await tour.evaluate(() => document.querySelector(".fatal")?.textContent || null);
    if (res.fatal) throw new Error("fatal: " + res.fatal);
    // let "furnish from photos" finish (it rebuilds the walk)
    await tour.waitForFunction(() => !/Furnishing/.test(document.body.innerText), null, { timeout: 120000, polling: 1000 }).catch(() => {});
    // and the baked light: with software rendering it shares the processor, so it takes far longer than on a real computer
    await tour.waitForFunction(() => !Tour.__w3.gi || Tour.__w3.gi.stats?.done, null, { timeout: 180000, polling: 500 });
    res.light = await tour.evaluate(() => Tour.__w3.gi && { points: Tour.__w3.gi.stats.points, seconds: +(Tour.__w3.gi.stats.ms / 1000).toFixed(1), windows: Tour.__w3.gi.portals });
    await page.waitForTimeout(2500);
    Object.assign(res, await tour.evaluate(() => new Promise((ok) => {
      let n = 0; const t0 = performance.now();
      const f = () => { n++; if (performance.now() - t0 < 3000) requestAnimationFrame(f); else ok({ fps: +(n / 3).toFixed(1), tier: Tour.__w3.fx ? Tour.__w3.fx.tier : "none", note: document.querySelector(".w3-note, .veduta-note")?.textContent || "" }); };
      requestAnimationFrame(f);
    })));
    const rooms = await tour.evaluate(() => Tour.P.rooms.map((r) => ({ id: r.id, name: r.name, type: r.type, views: r.views || [], photos: r.media.filter((m) => m.type === "photo").length, pieces: Tour.P.furnishing.filter((f) => f.room === r.id).length })));
    for (const r of rooms) {
      const views = r.views.length ? r.views.slice(0, 3) : [null];
      for (let k = 0; k < views.length; k++) {
        const v = views[k];
        await tour.evaluate(({ id, v }) => { Tour.emit("tour:room", { roomId: id, source: "plan" }); if (v && Tour.walkTo) Tour.walkTo(v.x, v.y, v.deg, v.pitch ?? -4, false); }, { id: r.id, v });
        await page.waitForTimeout(k ? 2000 : 3000);   // new room: reflections are retaken after 300 ms, exposure settles in ~1.5 s
        const shot = await tour.evaluate(() => {
          Tour.__w3.photo ? Tour.__w3.photo(6) : Tour.__w3.render();
          const gl = Tour.__w3.renderer.domElement, cv = document.createElement("canvas"); cv.width = 640; cv.height = 400;
          const x = cv.getContext("2d"); x.drawImage(gl, 0, 0, 640, 400);
          const d = x.getImageData(0, 0, 640, 400).data, L = [];
          let r = 0, g = 0, b = 0;
          for (let i = 0; i < d.length; i += 4) { L.push(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]); r += d[i]; g += d[i + 1]; b += d[i + 2]; }
          const n = L.length, mean = L.reduce((a, v) => a + v, 0) / n, s = [...L].sort((a, b) => a - b);
          const std = Math.sqrt(L.reduce((a, v) => a + (v - mean) ** 2, 0) / n);
          const pos = Tour.__w3.camera.position, ev = Tour.__w3.fx && Tour.__w3.fx.meter ? Tour.__w3.fx.meter() : null;
          return { img: cv.toDataURL("image/jpeg", 0.85), mean: +mean.toFixed(1), p5: +s[Math.floor(n * 0.05)].toFixed(0), p95: +s[Math.floor(n * 0.95)].toFixed(0),
            clipped: +(L.filter((v) => v >= 250).length / n * 100).toFixed(1), crushed: +(L.filter((v) => v <= 8).length / n * 100).toFixed(1), std: +std.toFixed(1),
            warmth: +((r - b) / n).toFixed(1), cam: [+pos.x.toFixed(2), +pos.z.toFixed(2)], ev };
        });
        const file = `${r.id}-${k}.jpg`;
        fs.writeFileSync(dir + file, Buffer.from(shot.img.split(",")[1], "base64"));
        delete shot.img;
        res.rooms.push({ ...r, views: undefined, nViews: r.views.length, view: v ? v.label : "(default)", file, ...shot });
      }
    }
  } catch (e) { res.error = String(e.message || e).slice(0, 500); }
  fs.writeFileSync(dir + "result.json", JSON.stringify(res, null, 1));
  summary.push(res);
  console.log(`${c.id}: ${res.error ? "ERROR " + res.error : `${res.rooms.length} shots, build ${res.buildSeconds}s, ${res.fps} fps, ${res.tier}, ${logs.length} console errors/warnings`}`);
  await page.close();
}
fs.writeFileSync(`${out}summary${quality ? "-" + quality : ""}.json`, JSON.stringify(summary, null, 1));
await browser.close();
