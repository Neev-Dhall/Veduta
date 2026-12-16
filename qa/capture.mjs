// Run with Vite and backend/local.py up: node qa/capture.mjs [all|studio|demo|...] [--video]
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import jsQR from "jsqr";
import { CASES } from "./cases.js";

const base = process.env.QA_BASE || "http://localhost:5173";
const requested = process.argv.slice(2).filter(a => !a.startsWith("--"));
const known = [...CASES.map(c => c.id), "demo"];
const ids = requested.includes("all") ? known : requested.length ? requested : ["studio"];
for (const id of ids) assert(known.includes(id), `Unknown plan: ${id}`);
const failures = [];
for (const id of ids) {
  try { await check(id); }
  catch (e) { failures.push(id); console.error(`${id}: ${e.stack}`); }
}
assert.equal(failures.length, 0, `Failed plans: ${failures.join(", ")}`);
console.log(`Passed ${ids.length} plans: ${ids.join(", ")}`);

async function check(id) {
const output = new URL(`./out/capture-${id}/`, import.meta.url).pathname;
fs.mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
try {
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  for (const p of [desktop, phone]) {
    p.on("pageerror", (e) => { console.error(e.message); errors.push(e.message); });
    p.on("console", (m) => { if (/THREE.WebGLProgram: Shader Error/.test(m.text())) errors.push(m.text()); });
    p.setDefaultTimeout(90000);
  }
  const quality = process.env.QA_QUALITY || "high";
  if (id === "demo" && process.env.QA_QUALITY) {
    await desktop.route(`${base}/tour/index.html`, route =>
      route.continue({ url: `${base}/tour/index.html?quality=${quality}` }));
  }
  await desktop.goto(`${base}/${id === "demo" ? "demo" : `qa/harness.html?case=${id}&quality=${quality}`}`, { waitUntil: "domcontentloaded" });
  const walk = desktop.frameLocator("iframe");
  const pair = walk.frameLocator(".object-dialog iframe");
  const room = async () => (await desktop.locator("iframe").elementHandle()).contentFrame();
  const objects = async () => (await room()).evaluate(() => Tour.P.furnishing.filter(f => f.type === "photoObject"));
  const waitForTour = async () => {
    await walk.locator(".w3-capture").waitFor();
    const frame = await room();
    assert.equal(await frame.evaluate(() => Tour.P.id), id === "demo" ? "clarges-mayfair-7th" : `qa-${id}`);
    if (id !== "demo") {
      await frame.waitForFunction(() => Array.isArray(Tour.state.layout)
        || !Tour.P.rooms.some(r => !Tour.state.rooms?.[r.id]?.furnishing && r.media.some(m => m.type === "photo"))
        || /^(Furnished|Couldn’t read)/.test(document.querySelector(".w3-furnish-note")?.textContent ?? ""));
      if (id === "two-bed") assert(await frame.evaluate(() => Tour.state.layout || (Tour.state.rooms.living?.wallColor && Tour.state.rooms.living?.floorClass)));
      await walk.locator(".w3-capture").waitFor();
    }
  };
  const shot = name => desktop.screenshot({ path: `${output}${name}.png` });
  await waitForTour();
  const visited = await (await room()).evaluate(() => {
    const result = [];
    for (const r of Tour.P.rooms) {
      Tour.emit("tour:room", { roomId: r.id });
      result.push([r.name, document.querySelector(".w3-room").textContent,
        document.querySelector(".rv-title h2").textContent, !document.querySelector(".w3-room-video").hidden]);
    }
    Tour.emit("tour:room", { roomId: Tour.P.startRoom || Tour.P.entryRoom });
    return result;
  });
  assert.deepEqual(visited.filter(([name, walkName, photoName, video]) => name !== walkName || name !== photoName || !video), []);
  console.log(`${id}: ${visited.length} room selections`);
  const other = JSON.stringify({ fp: "another-tour", items: [{ type: "bed", rot: 90 }] });
  await desktop.evaluate(value => localStorage.setItem("tour-layout", value), other);
  await shot("initial");
  await walk.locator(".w3-capture").click();
  console.log("Pairing opened");
  const camera = phone.locator('input[capture="environment"]');
  async function scan(mode) {
    const qr = await pair.locator(".cap-qr").evaluate(async image => {
      await image.decode();
      const c = document.createElement("canvas");
      c.width = c.height = 512;
      const g = c.getContext("2d");
      g.drawImage(image, 0, 0);
      return Array.from(g.getImageData(0, 0, 512, 512).data);
    });
    const decoded = jsQR(new Uint8ClampedArray(qr), 512, 512);
    assert(decoded?.data.startsWith(`${base}/capture${mode ? `?mode=${mode}` : ""}#`));
    await phone.goto(decoded.data);
    await camera.waitFor({ state: "attached" });
    assert.equal(await camera.getAttribute("accept"), mode ? "video/*" : "image/*");
    assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await scan();
  const buffer = Buffer.from(await phone.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 500; c.height = 600;
    const g = c.getContext("2d");
    g.fillStyle = "white"; g.fillRect(0, 0, 500, 600);
    const glaze = g.createLinearGradient(68, 0, 432, 0);
    glaze.addColorStop(0, "#093c48"); glaze.addColorStop(.36, "#2cb5ac"); glaze.addColorStop(1, "#003d40");
    g.fillStyle = glaze;
    g.fill(new Path2D("M170 50H330V180C330 270 475 280 390 550H110C25 280 170 270 170 180Z"));
    g.fillStyle = "#e6bf6c"; g.fillRect(169, 52, 162, 12);
    return c.toDataURL().split(",")[1];
  }), "base64");
  const file = { name: "vase.png", mimeType: "image/png", buffer };
  await camera.setInputFiles(file);
  await phone.getByText("Send to tour").waitFor();
  await phone.screenshot({ path: `${output}phone.png` });
  await phone.getByText("Send to tour").click();
  await phone.getByText("Photo sent").waitFor();
  const canvas = pair.locator("canvas");
  await canvas.waitFor();
  assert.equal(await canvas.evaluate(c => c.getContext("2d").getImageData(0, 0, 1, 1).data[3]), 0);
  await canvas.click();
  const alpha = () => canvas.evaluate(c => c.getContext("2d").getImageData(250, 300, 1, 1).data[3]);
  assert.equal(await alpha(), 0);
  await pair.getByText("Restore").click();
  await canvas.click();
  assert.equal(await alpha(), 255);
  await pair.getByLabel("Object name").fill("Teal vase");
  await shot("editor");
  await pair.getByText("Place in room").click();
  await walk.getByText("Teal vase").waitFor();
  const [before] = await objects();
  await desktop.waitForTimeout(2500);
  await shot("arrange");
  const point = await (await room()).evaluate(() => {
    const { camera, furniture, THREE } = Tour.__w3;
    const mesh = furniture.children.find(n => n.userData.item?.type === "photoObject").children[0];
    const p = mesh.getWorldPosition(new THREE.Vector3()).project(camera);
    return [(p.x + 1) / 2, (1 - p.y) / 2];
  });
  const rect = await walk.locator(".w3-canvas").boundingBox();
  const x = rect.x + rect.width * point[0], y = rect.y + rect.height * point[1];
  await desktop.mouse.move(x, y);
  await desktop.mouse.down();
  await desktop.mouse.move(x + 16, y + 18, { steps: 3 });
  await desktop.mouse.up();
  const [moved] = await objects();
  assert(moved.x !== before.x || moved.y !== before.y, "Photo object did not move");
  await walk.locator('[data-turn="15"]').click();
  const sliders = walk.locator(".ar-slider input");
  await sliders.first().press("ArrowRight");
  await sliders.nth(2).press("ArrowRight");
  await walk.locator(".ar-dup").click();
  assert.equal((await objects()).length, 2);
  await walk.locator(".ar-del").click();
  await walk.locator(".ar-panel .dc-done").click();
  const [after] = await objects();
  assert.equal(after.rot, (before.rot + 15) % 360);
  assert(after.h > before.h && after.elev > 0);
  await desktop.waitForTimeout(2500);
  await shot("placed");
  assert.equal(await desktop.evaluate(() => localStorage.getItem("tour-layout")), other);
  await desktop.reload({ waitUntil: "domcontentloaded" });
  await waitForTour();
  assert.equal(await (await room()).evaluate(() => Array.isArray(Tour.state.layout)), false);
  assert.deepEqual(await objects(), [after]);
  await walk.locator(".w3-capture").click();
  await pair.locator("input[type=file]").setInputFiles(file);
  await pair.getByText("Place in room").click();
  await walk.locator(".ar-sel").waitFor();
  assert.equal((await objects()).length, 2);
  assert.deepEqual(errors, []);
  await walk.locator(".ar-del").click();
  await walk.locator(".ar-undo").click();
  assert.equal((await objects()).length, 2);
  await walk.locator(".ar-reset-room").click();
  await walk.locator(".ar-panel .dc-done").click();
  assert.equal((await objects()).length, 0);
  assert.equal(await desktop.evaluate(() => localStorage.getItem("tour-layout")), other);
  assert.equal(await (await room()).evaluate(() => Array.isArray(Tour.state.layout)), false);
  const changed = await (await room()).evaluate(async () => {
    const items = Tour.P.furnishing.filter(f => f.type !== "art");
    const first = items.find(f => f.type !== "photoObject");
    if (!first) return null;
    first.rot = ((first.rot || 0) + 90) % 360;
    await Tour.saveLayout(items);
    return first;
  });
  const saved = await desktop.evaluate(() => JSON.parse(localStorage.getItem("tour-layout")));
  if (changed) assert.deepEqual(saved.items[0], changed);
  else assert.equal(saved.fp, "another-tour");
  assert(!saved.items.some(f => f.type === "photoObject"));
  assert.deepEqual(errors, []);
  console.log(`${id}: QR transfer, cutout, drag, editing, persistence, direct upload and undo passed`);
  if (process.argv.includes("--video")) {
    const clip = (mode, seconds = 4) => {
      const name = `${mode}-${seconds}.mp4`, file = output + name;
      const input = mode === "orbit"
        ? "color=white:s=288x512:r=16,drawbox=x=44:y=56:w=200:h=400:color=teal:t=fill,hue=H=2*PI*t/4"
        : "testsrc2=s=288x512:r=16";
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", input,
        "-t", String(seconds), "-c:v", "libx264", "-pix_fmt", "yuv420p", file]);
      return file;
    };
    const sendClip = async mode => {
      await scan(mode);
      await camera.setInputFiles(clip(mode));
      // Chromium can omit multipart bodies from Playwright's request events.
      await phone.evaluate(() => {
        const send = window.fetch;
        window.fetch = (url, init) => {
          if (String(url).endsWith("/captures/photo") && init?.body instanceof FormData) {
            window.uploadTypes = [...init.body.values()].filter(v => v instanceof File).map(v => v.type);
          }
          return send.call(window, url, init);
        };
      });
      await phone.getByText("Send to tour").click();
      await phone.getByText("Views sent").waitFor();
      assert.deepEqual(await phone.evaluate(() => window.uploadTypes), ["image/jpeg"]);
    };
    await walk.locator(".w3-capture").click();
    await pair.getByText("360° video").click();
    await sendClip("orbit");
    await pair.getByAltText("View 8").click();
    assert.equal(await pair.locator(".cap-frames img").count(), 8);
    await pair.getByLabel("Object name").fill("Eight views");
    await pair.getByText("Place in room").click();
    await walk.getByText("Eight views").waitFor();
    await shot("orbit");
    await walk.locator(".ar-panel .dc-done").click();
    await walk.locator(".w3-room-video").click();
    await sendClip("room");
    await pair.getByAltText("Stitched room panorama").waitFor();
    await pair.getByText("Save room view").click();
    await walk.locator(".rv-pano.is-in canvas").waitFor();
    await shot("panorama");
    await walk.locator(".mode-walk").click();
    await desktop.reload({ waitUntil: "domcontentloaded" });
    await waitForTour();
    assert.equal((await objects())[0].name, "Eight views");
    assert(await (await room()).evaluate(() => Tour.__w3.furniture.children.some(m =>
      m.material.map?.image?.width === 2048 && m.material.map.image.height === 1024)));
    await walk.locator(".w3-room-video").click();
    await pair.getByText("View panorama").click();
    await walk.locator(".rv-pano.is-in canvas").waitFor();
    await walk.locator(".mode-walk").click();
    await walk.locator(".w3-room-video").click();
    await pair.getByText("Remove panorama").click();
    await pair.getByText("Confirm removal").click();
    await walk.getByText("Room video", { exact: true }).waitFor();
    await walk.locator(".w3-capture").click();
    await pair.getByText("360° video").click();
    await pair.locator("input[type=file]").setInputFiles(clip("orbit", 1));
    await pair.getByText(/3–45 second/).waitFor();
    await pair.locator("input[type=file]").setInputFiles(clip("orbit"));
    await pair.getByText("Use this view only").click();
    await walk.locator(".ar-sel").waitFor();
    assert.equal((await objects()).length, 2);
    assert.deepEqual(errors, []);
    console.log(`${id}: QR video, room and object reload, removal and single-view fallback passed`);
  }
} finally {
  await browser.close();
}
}
