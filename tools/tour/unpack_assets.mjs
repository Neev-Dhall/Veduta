// Unpacks the npm package fitout-assets (Poly Haven's CC0 scans, https://polyhaven.com/license) for build_textures.py
// and build_models.mjs. The package holds each model as base64 text in a .js file, which is read here, not run.
//   npm pack fitout-assets && tar xzf fitout-assets-*.tgz
//   node unpack_assets.mjs package scans           -> scans/mat (surface maps), scans/glb (models)
//   python3 build_textures.py scans/mat ../../public/tour/assets/tex
//   node build_models.mjs scans/glb ../../public/tour/assets/models
// Needs @gltf-transform/core, /extensions, /functions, meshoptimizer and sharp, and for Python numpy, scipy and Pillow.
import fs from "node:fs";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dequantize } from "@gltf-transform/functions";
import { MeshoptDecoder } from "meshoptimizer";
const [, , PKG, OUT] = process.argv;
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
fs.mkdirSync(`${OUT}/mat`, { recursive: true }); fs.mkdirSync(`${OUT}/glb`, { recursive: true });
const { assets } = JSON.parse(fs.readFileSync(`${PKG}/library.json`, "utf8"));
for (const [id, a] of Object.entries(assets)) {
  if (a.license.spdx !== "CC0-1.0") continue;
  const d = await io.readBinary(new Uint8Array(Buffer.from(fs.readFileSync(`${PKG}/${a.files.full.path}`, "utf8").match(/[A-Za-z0-9+/=]{500,}/g).join(""), "base64")));
  d.getRoot().listExtensionsUsed().filter((e) => e.extensionName === "EXT_meshopt_compression").forEach((e) => e.dispose());
  await d.transform(dequantize());
  if (a.kind !== "material") { fs.writeFileSync(`${OUT}/glb/${id}.glb`, await io.writeBinary(d)); continue; }
  for (const m of d.getRoot().listMaterials())
    for (const [k, t] of [["col", m.getBaseColorTexture()], ["nrm", m.getNormalTexture()], ["orm", m.getMetallicRoughnessTexture()]])
      if (t) fs.writeFileSync(`${OUT}/mat/${id}-${k}.${t.getMimeType().split("/")[1]}`, t.getImage());
}
