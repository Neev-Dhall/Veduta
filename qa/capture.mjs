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
  const glbFile = new URL("../public/tour/assets/models/vase-white.glb", import.meta.url).pathname;
  const fillSize = async (frame, { w, d, h }) => {
    await frame.getByLabel("Width (cm)").fill(String(w));
    await frame.getByLabel("Depth (cm)").fill(String(d));
    await frame.getByLabel("Height (cm)").fill(String(h));
  };
  const assertWorldSize = async (item, expected) => {
    const size = await (await room()).evaluate(asset => {
      const { furniture, THREE } = Tour.__w3;
      let node = furniture.children.find(n => n.userData.item?.asset === asset);
      if (!node) {
        const { s, cs, GW, GH } = Tour.__w3;
        const built = Tour.buildFurniture(THREE, Tour.P, {
          s, cs, GW, GH, H: Tour.P.model?.wallHeight, aniso: 1, live: true,
        });
        node = built.nodes.find(n => n.userData.item?.asset === asset);
      }
      const piece = node?.children[0];
      if (!piece) throw new Error(`No rendered piece for ${asset}`);
      const rotation = piece.rotation.y;
      piece.rotation.y = 0;
      node.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(piece);
      const v = box.getSize(new THREE.Vector3());
      piece.rotation.y = rotation;
      node.updateMatrixWorld(true);
      return { w: v.x, h: v.y, d: v.z };
    }, item.asset);
    for (const key of ["w", "h", "d"]) assert(Math.abs(size[key] - expected[key]) <= 0.02, `${key}: expected ${expected[key]}, got ${size[key]}`);
  };
  const assertBlockedFootprint = async (item, expected) => {
    const covered = await (await room()).evaluate(({ asset }) => {
      const { blocked, cs, s, GW, GH } = Tour.__w3;
      const it = Tour.P.furnishing.find(f => f.asset === asset);
      const centerX = it.x * s, centerZ = it.y * s;
      const c = Math.cos((it.rot || 0) * Math.PI / 180), sn = Math.sin((it.rot || 0) * Math.PI / 180);
      const halfW = it.w / 2, halfD = it.depth / 2, cells = [];
      const extentX = halfW * Math.abs(c) + halfD * Math.abs(sn);
      const extentZ = halfW * Math.abs(sn) + halfD * Math.abs(c);
      const x0 = Math.max(0, Math.floor((centerX - extentX) / cs));
      const x1 = Math.min(GW - 1, Math.floor((centerX + extentX) / cs));
      const z0 = Math.max(0, Math.floor((centerZ - extentZ) / cs));
      const z1 = Math.min(GH - 1, Math.floor((centerZ + extentZ) / cs));
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        const dx = (x + 0.5) * cs - centerX, dz = (z + 0.5) * cs - centerZ;
        if (Math.abs(dx * c - dz * sn) <= halfW && Math.abs(dx * sn + dz * c) <= halfD)
          cells.push(blocked[z * GW + x]);
      }
      return { cells, minimum: Math.floor(it.w / cs) * Math.floor(it.depth / cs) };
    }, { asset: item.asset });
    assert(covered.cells.length >= covered.minimum,
      `Expected at least ${covered.minimum} cell centres in the footprint, got ${covered.cells.length}`);
    assert(covered.cells.every(value => value === expected), `Expected blocked cells ${expected}, got ${covered.cells}`);
  };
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
    const picker = mode === "model" ? phone.locator('input[type="file"]') : camera;
    await picker.waitFor({ state: "attached" });
    assert.equal(await picker.getAttribute("accept"), mode === "model" ? ".glb,model/gltf-binary" : mode ? "video/*" : "image/*");
    if (mode === "model") assert.equal(await picker.getAttribute("capture"), null);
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
  await fillSize(pair, { w: 50, d: 30, h: 70 });
  await shot("dimensions-photo");
  await pair.locator("form button[type=submit]").click();
  await walk.getByText("Teal vase").waitFor();
  const [before] = await objects();
  assert.equal(before.source, "photo");
  assert.deepEqual([before.w, before.depth, before.h], [0.5, 0.3, 0.7]);
  await assertWorldSize(before, { w: 0.5, d: 0.3, h: 0.7 });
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
  await sliders.nth(1).press("ArrowRight");
  await sliders.nth(3).press("ArrowRight");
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
  await fillSize(pair, { w: 50, d: 30, h: 70 });
  await pair.locator("form button[type=submit]").click();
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
  await walk.locator(".w3-capture").click();
  await pair.locator("input[type=file]").setInputFiles(file);
  await pair.getByText("Place in room").click();
  await fillSize(pair, { w: 50, d: 30, h: 70 });
  await shot("dimensions-photo-same-device");
  await pair.locator("form button[type=submit]").click();
  await walk.getByText("Photo object").waitFor();
  const [photoPiece] = await objects();
  await assertWorldSize(photoPiece, { w: 0.5, d: 0.3, h: 0.7 });
  await walk.locator(".ar-photo").click();
  await pair.getByText("3D scan file (GLB)").click();
  await scan("model");
  await phone.locator('input[type="file"]').setInputFiles({
    name: "vase-white.glb", mimeType: "model/gltf-binary", buffer: fs.readFileSync(glbFile),
  });
  await phone.getByText("Send to tour").waitFor();
  await phone.getByText("Send to tour").click();
  await phone.getByText("Model sent").waitFor();
  await pair.getByText("Enter measured size").waitFor();
  await fillSize(pair, { w: 60, d: 40, h: 90 });
  await shot("dimensions-model");
  await pair.getByText("Place in room").click();
  await walk.getByText("vase-white.glb").waitFor();
  const modelPiece = (await objects()).find(item => item.source === "model");
  assert(modelPiece);
  assert.deepEqual([modelPiece.w, modelPiece.depth, modelPiece.h], [0.6, 0.4, 0.9]);
  await assertWorldSize(modelPiece, { w: 0.6, d: 0.4, h: 0.9 });
  await assertBlockedFootprint(modelPiece, 1);
  const lift = walk.locator(".ar-slider input").nth(3);
  for (let i = 0; i < 11; i++) await lift.press("ArrowRight");
  await assertBlockedFootprint(modelPiece, 2);
  for (let i = 0; i < 11; i++) await lift.press("ArrowLeft");
  await assertBlockedFootprint(modelPiece, 1);
  const turnsTo30 = (((30 - (modelPiece.rot || 0)) % 360) + 360) % 360 / 15;
  for (let i = 0; i < turnsTo30; i++) await walk.locator('[data-turn="15"]').click();
  const rotatedModel = (await objects()).find(item => item.asset === modelPiece.asset);
  assert.equal(rotatedModel.rot, 30);
  await assertBlockedFootprint(rotatedModel, 1);
  for (let i = 0; i < turnsTo30; i++) await walk.locator('[data-turn="-15"]').click();
  const modelPoint = await (await room()).evaluate(asset => {
    const { camera, furniture, THREE } = Tour.__w3;
    const node = furniture.children.find(n => n.userData.item?.asset === asset);
    const point = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()).project(camera);
    return [(point.x + 1) / 2, (1 - point.y) / 2];
  }, modelPiece.asset);
  const canvasRect = await walk.locator(".w3-canvas").boundingBox();
  const modelX = canvasRect.x + canvasRect.width * modelPoint[0];
  const modelY = canvasRect.y + canvasRect.height * modelPoint[1];
  await desktop.mouse.move(modelX, modelY);
  await desktop.mouse.down();
  await desktop.mouse.move(modelX + 80, modelY, { steps: 5 });
  await desktop.mouse.up();
  await (await room()).waitForFunction(({ asset, x, y }) => {
    const item = Tour.P.furnishing.find(f => f.asset === asset);
    return item && (item.x !== x || item.y !== y);
  }, { asset: modelPiece.asset, x: modelPiece.x, y: modelPiece.y });
  const movedModel = (await objects()).find(item => item.asset === modelPiece.asset);
  assert(movedModel.x !== modelPiece.x || movedModel.y !== modelPiece.y, "GLB did not move");
  await assertWorldSize(movedModel, { w: 0.6, d: 0.4, h: 0.9 });
  await assertBlockedFootprint(movedModel, 1);
  await desktop.waitForTimeout(2500);
  await shot("scan-pieces");
  await walk.locator(".ar-photo").click();
  await pair.getByText("3D scan file (GLB)").click();
  await pair.locator('input[type="file"]').setInputFiles(glbFile);
  await pair.getByText("Enter measured size").waitFor();
  await fillSize(pair, { w: 60, d: 40, h: 90 });
  await pair.getByText("Place in room").click();
  await (await room()).waitForFunction(() => Tour.P.furnishing.filter(f => f.type === "photoObject").length === 3);
  const directModel = (await objects()).find(item => item.source === "model" && item.asset !== modelPiece.asset);
  assert(directModel);
  assert.deepEqual([directModel.w, directModel.depth, directModel.h], [0.6, 0.4, 0.9]);
  await assertWorldSize(directModel, { w: 0.6, d: 0.4, h: 0.9 });
  await assertBlockedFootprint(directModel, 1);
  await walk.locator(".ar-del").click();
  await (await room()).waitForFunction(() => Tour.P.furnishing.filter(f => f.type === "photoObject").length === 2);
  await desktop.waitForTimeout(2500);
  await desktop.reload({ waitUntil: "domcontentloaded" });
  await waitForTour();
  const reloaded = await objects();
  assert.equal(reloaded.length, 2);
  const persistedModel = reloaded.find(item => item.source === "model");
  const persistedPhoto = reloaded.find(item => item.source === "photo");
  assert.deepEqual([persistedModel.w, persistedModel.depth, persistedModel.h], [0.6, 0.4, 0.9]);
  assert.deepEqual([persistedPhoto.w, persistedPhoto.depth, persistedPhoto.h], [0.5, 0.3, 0.7]);
  await assertWorldSize(persistedModel, { w: 0.6, d: 0.4, h: 0.9 });
  await assertBlockedFootprint(persistedModel, 1);
  console.log(`${id}: QR and same-device GLB, cutout, drag, editing, and persistence passed`);
  if (process.argv.includes("--video")) {
    const clip = (mode, seconds = 4) => {
      const name = `${mode}-${seconds}.mp4`, file = output + name;
      const input = mode === "orbit"
        ? "color=white:s=288x512:r=16:d=2,drawbox=x=44:y=56:w=200:h=400:color=teal:t=fill[front];color=white:s=288x512:r=16:d=2,drawbox=x=94:y=56:w=100:h=400:color=teal:t=fill[rear];[front][rear]concat=n=2:v=1:a=0,hue=H=2*PI*t/4"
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
    const frameWidths = await pair.locator(".cap-frames img").evaluateAll(async images => {
      await Promise.all(images.map(image => image.decode()));
      return images.map(image => {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const row = ctx.getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1).data;
        let left = canvas.width, right = -1;
        for (let x = 0; x < canvas.width; x++) if (row[x * 4] < 240) {
          left = Math.min(left, x); right = x;
        }
        return right < left ? 0 : right - left + 1;
      });
    });
    assert(frameWidths[4] <= frameWidths[0] * 0.6,
      `Expected a narrower rear orbit view, got ${frameWidths[0]} px front and ${frameWidths[4]} px rear`);
    await pair.getByLabel("Object name").fill("Eight views");
    await pair.getByText("Place in room").click();
    await fillSize(pair, { w: 50, d: 30, h: 70 });
    await shot("dimensions-orbit");
    await pair.getByText("Place in room").click();
    await walk.getByText("Eight views").waitFor();
    const orbitPiece = (await objects()).find(item => item.source === "orbit");
    assert(orbitPiece);
    assert.deepEqual([orbitPiece.w, orbitPiece.depth, orbitPiece.h], [0.5, 0.3, 0.7]);
    await assertWorldSize(orbitPiece, { w: 0.5, d: 0.3, h: 0.7 });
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
    assert.equal((await objects()).find(item => item.source === "orbit").name, "Eight views");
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
    await desktop.waitForTimeout(500);
    await pair.getByText("Enter measured size").waitFor();
    await fillSize(pair, { w: 50, d: 30, h: 70 });
    await pair.getByText("Place in room").click();
    await walk.locator(".ar-sel").waitFor();
    assert.equal((await objects()).length, 4);
    assert.deepEqual(errors, []);
    console.log(`${id}: QR video, room and object reload, removal and single-view fallback passed`);
  }
} finally {
  await browser.close();
}
}
