// Reimagine on every case in qa/cases.js: from each room's first viewpoint, press "Reimagine with Fal" and record
// what the tour sends (the harness answers like the mock backend) and whether the result sheet shows it.
// Usage: npm run dev, then  node qa/reimagine.mjs [caseId ...]  → qa/out/reimagine/
// QA_API=http://localhost:8000 (backend/local.py with FAL_KEY) uses real Fal; QA_ROOMS=a,b limits the rooms by id.
import { chromium } from "playwright";
import fs from "node:fs";
import { CASES } from "./cases.js";

const only = process.argv.slice(2);
const base = process.env.QA_BASE || "http://localhost:5173";
const api = process.env.QA_API || "", pick = (process.env.QA_ROOMS || "").split(",").filter(Boolean);
const out = new URL(api ? "./out/reimagine-fal/" : "./out/reimagine/", import.meta.url).pathname; fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const summary = [];
for (const c of CASES.filter((c) => !only.length || only.includes(c.id))) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") logs.push(`error: ${m.text().slice(0, 200)}`); });
  const res = { id: c.id, logs, rooms: [] };
  try {
    await page.goto(`${base}/qa/harness.html?case=${c.id}&quality=medium${api ? "&api=" + encodeURIComponent(api) : ""}`, { waitUntil: "domcontentloaded", timeout: 120000 });
    let tour;
    for (let i = 0; i < 240 && !tour; i++) { await page.waitForTimeout(500); tour = page.frames().find((f) => f.url().includes("/tour/index.html")); }
    await tour.waitForFunction(() => window.Tour && Tour.__w3 && Tour.P && document.querySelector(".w3-reimagine"), null, { timeout: 180000, polling: 500 });
    await tour.waitForFunction(() => !/Furnishing/.test(document.body.innerText), null, { timeout: 120000, polling: 1000 }).catch(() => {});
    const rooms = await tour.evaluate(() => Tour.P.rooms.filter((r) => r.type !== "hall").map((r) => ({ id: r.id, name: r.name, type: r.type, v: (r.views || [])[0] || null, pieces: Tour.P.furnishing.filter((f) => f.room === r.id).length })));
    for (const r of rooms.filter((r) => !pick.length || pick.includes(r.id))) {
      await tour.evaluate(({ id, v }) => { Tour.emit("tour:room", { roomId: id, source: "plan" }); if (v && Tour.walkTo) Tour.walkTo(v.x, v.y, v.deg, v.pitch ?? -4, false); }, r);
      await page.waitForTimeout(2500);
      const before = await page.evaluate(() => (window.__reimagine || []).length);
      await tour.evaluate(() => document.querySelector(".w3-reimagine").click());
      const asked = await page.waitForFunction((n) => (window.__reimagine || []).length > n, before, { timeout: 30000, polling: 250 }).then(() => true).catch(() => false);
      if (!asked) { res.rooms.push({ ...r, v: undefined, ok: false, status: await tour.evaluate(() => document.querySelector(".w3-reimagine").textContent) }); continue; }
      const outcome = await tour.waitForFunction(() => {
        const img = document.querySelector(".rm-result img"), st = document.querySelector(".rm-status");
        if (img && !img.hidden && img.naturalWidth) return { ok: true, title: document.querySelector(".rm-title")?.textContent, note: document.querySelector(".rm-note")?.textContent };
        if (st && document.querySelector(".rm-spin")?.hidden && st.textContent) return { ok: false, status: st.textContent };
        return null;
      }, null, { timeout: api ? 240000 : 60000, polling: 500 }).then((h) => h.jsonValue()).catch((e) => ({ ok: false, status: "timeout " + e.message.slice(0, 80) }));
      const sent = await page.evaluate((n) => (window.__reimagine || [])[n] || null, before);
      const shot = `${c.id}-${r.id}.jpg`;
      if (outcome.ok && api) { const src = await tour.evaluate(() => document.querySelector(".rm-result img").src); if (/^http/.test(src)) fs.writeFileSync(out + `${c.id}-${r.id}-fal.jpg`, Buffer.from(await (await fetch(src)).arrayBuffer())); }
      await page.screenshot({ path: out + shot, type: "jpeg", quality: 70 });
      res.rooms.push({ ...r, v: undefined, ...outcome, sent, shot });
      await tour.evaluate(() => document.querySelector(".rm-close")?.click());
      await page.waitForTimeout(500);
    }
  } catch (e) { res.error = String(e.message || e).slice(0, 400); }
  summary.push(res);
  const bad = res.rooms.filter((r) => !r.ok || !r.sent);
  console.log(`${c.id}: ${res.error ? "ERROR " + res.error : `${res.rooms.length} rooms, ${bad.length} failed`}, ${logs.length} errors`);
  await page.close();
}
fs.writeFileSync(out + "summary.json", JSON.stringify(summary, null, 1));
await browser.close();
