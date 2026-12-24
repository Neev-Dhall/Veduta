// Prepares the walk-through's scanned models (public/tour/assets/models) from Poly Haven's CC0 models.
//   node build_models.mjs <folder of .glb files> <output folder>
// Each comes out as plain GLB the tour's three.js r128 loader reads: one mesh per material, transforms applied,
// WebP textures at 512 px. Needs @gltf-transform/core, /extensions, /functions and sharp (not a dependency of the site).
import fs from "node:fs";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, flatten, join, prune, simplify, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
const [, , SRC, OUT] = process.argv;
// name: [file, options]. px: texture size; ratio: share of the triangles to keep
const LIST = {
  "dining-chair": ["chair.dining", { px: 1024, ratio: 0.6 }],
  pendant: ["light.pendant-modern", { px: 256, ratio: 0.5 }],
  "plant-broad": ["plant.floor-02", { px: 512 }],
  "plant-tall": ["plant.floor-tall", { px: 512 }],
  "plant-small": ["plant.table", { px: 512, ratio: 0.7 }],
  books: ["decor.books", { px: 512, ratio: 0.3 }],
  "vase-white": ["decor.vase-ceramic", { px: 256, ratio: 0.6 }],
  "vase-brass": ["decor.vase-brass", { px: 512, ratio: 0.6 }],
};
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
fs.mkdirSync(OUT, { recursive: true });
for (const [name, [file, o]] of Object.entries(LIST)) {
  const d = await io.read(`${SRC}/${file}.glb`), r = d.getRoot();
  await d.transform(flatten(), join({ keepNamed: false }), weld(), dedup());
  if (o.ratio) await d.transform(simplify({ simplifier: MeshoptSimplifier, ratio: o.ratio, error: 0.004 }));
  await d.transform(textureCompress({ encoder: sharp, targetFormat: "webp", resize: [o.px || 512, o.px || 512], quality: 82 }), prune());
  // plain floats: the tour merges furniture into shared meshes
  const buf = await io.writeBinary(d);
  fs.writeFileSync(`${OUT}/${name}.glb`, buf);
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; let tris = 0;
  r.listNodes().forEach((n) => n.getMesh()?.listPrimitives().forEach((p) => { const a = p.getAttribute("POSITION").getMinNormalized([]), b = p.getAttribute("POSITION").getMaxNormalized([]), t = n.getWorldTranslation(), s = n.getWorldScale(); for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], a[i] * s[i] + t[i]); hi[i] = Math.max(hi[i], b[i] * s[i] + t[i]); } tris += p.getIndices().getCount() / 3; }));
  console.log(name, `${(buf.length / 1024) | 0} KB`, `${tris | 0} tris`, "size", hi.map((v, i) => +(v - lo[i]).toFixed(3)).join(" x "), "from", lo.map((v) => +v.toFixed(3)).join(), r.listMaterials().map((m) => m.getName()).join(";"));
}
