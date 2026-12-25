// The /view dollhouse for every case in qa/cases.js (qa/dollhouse.html), one screenshot each.
// Usage: npm run dev, then  node qa/dollhouse.mjs [caseId ...]  → qa/out/dollhouse/
import { chromium } from "playwright";
import fs from "node:fs";
import { CASES } from "./cases.js";

const only = process.argv.slice(2);
const base = process.env.QA_BASE || "http://localhost:5173";
const out = new URL("./out/dollhouse/", import.meta.url).pathname; fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
for (const c of CASES.filter((c) => !only.length || only.includes(c.id))) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") logs.push(`error: ${m.text().slice(0, 200)}`); });
  await page.goto(`${base}/qa/dollhouse.html?case=${c.id}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForSelector("canvas", { timeout: 60000 }).catch(() => logs.push("no canvas"));
  await page.waitForTimeout(12000);
  await page.screenshot({ path: `${out}${c.id}.jpg`, type: "jpeg", quality: 80 });
  console.log(`${c.id}: ${logs.length ? logs.join(" | ") : "ok"}`);
  await page.close();
}
await browser.close();
