/* Windows and glazed doors for the 3D walk: a real opening through the wall, with a deep reveal, a window board, a
   frame with its casements or sashes, and curtains, a blind or nothing. Built from P.windows (interior.js). */
(function () {
  const T = window.Tour;
  T.Openings = {
    build(o) {
      const { THREE, scene, P, M, G, GW, GH, cs, H, surfaces, shell, glassMat, lin } = o, L = P.look, { geometry, boxQuads, moulding } = T.Shell3D;
      const wins = P.windows || [], group = new THREE.Group(); scene.add(group);
      // everything is placed by three numbers: along the wall, up, and in from the wall's inner face (minus: into the wall)
      const placed = wins.map((q) => {
        const [x, y, w, h] = q.rect, sd = q.side, a = (q.horiz ? x : y) * cs, face = (q.horiz ? (sd < 0 ? y : y + h) : sd < 0 ? x : x + w) * cs, room = T.roomById(P, q.room);
        const box = (list, t0, t1, y0, y1, d0, d1) => { const u0 = a + t0, u1 = a + t1, v0 = face + sd * d0, v1 = face + sd * d1, lo = Math.min(v0, v1), hi = Math.max(v0, v1); q.horiz ? boxQuads(list, u0, u1, y0, y1, lo, hi) : boxQuads(list, lo, hi, y0, y1, u0, u1); };
        return { q, a, face, sd, room, box, glassAt: -Math.max(0.03, Math.min(q.deep - 0.035, q.deep * 0.68)) };
      });
      const paint = new Map(), frame = [], board = [], glass = [], skirt = [], bright = [];
      placed.forEach(({ q, a, face, sd, room, box, glassAt }) => {
        const len = q.len, col = room && room.type === "bathroom" && L.tileMean ? L.tileMean : (room && room.wallColor) || "#ece7de", skin = room && room.wallColor ? 0.004 : 0; if (!paint.has(col)) paint.set(col, []);
        // the wall under and over it
        if (q.sill > 0) box(paint.get(col), 0, len, 0, q.sill - 0.03, -q.deep, skin); if (q.head < H) box(paint.get(col), 0, len, q.head, H, -q.deep, skin);
        if (q.sill > 0) { box(board, -0.035, len + 0.035, q.sill - 0.03, q.sill, glassAt - 0.02, 0.045); moulding(skirt, q.horiz, face + sd * skin, a, a + len, sd, [[0.016, 0], [0.016, 0.09], [0.011, 0.104], [0.005, 0.114], [0, 0.12]]); } else box(board, 0, len, 0.0, 0.012, -q.deep, 0.0);
        if (shell.CROWN) moulding(bright, q.horiz, face + sd * skin, a, a + len, sd, shell.CROWN);
        // frame, then the casements, sashes or door leaves in it
        const F = 0.045, d0 = glassAt - 0.03, d1 = glassAt + 0.03, y0 = q.sill, y1 = q.head, put = (t0, t1, b, c, e0 = d0, e1 = d1) => box(frame, t0, t1, b, c, e0, e1);
        put(0, F, y0, y1); put(len - F, len, y0, y1); put(F, len - F, y1 - F, y1); put(F, len - F, y0, y0 + F);
        const n = Math.max(1, Math.round(len / (q.door ? 0.95 : q.sash ? 1.15 : 0.8))), w = (len - F * 2) / n, S = q.door ? 0.062 : 0.04;
        for (let i = 0; i < n; i++) {
          const l = F + i * w, r = l + w, e0 = glassAt - 0.014, e1 = glassAt + 0.036; if (i) put(l - 0.022, l + 0.022, y0 + F, y1 - F);
          put(l, l + S, y0 + F, y1 - F, e0, e1); put(r - S, r, y0 + F, y1 - F, e0, e1); put(l + S, r - S, y1 - F - S, y1 - F, e0, e1); put(l + S, r - S, y0 + F, y0 + F + (q.door ? 0.11 : S), e0, e1);
          if (q.sash) { const m = (y0 + y1) / 2; put(l + S, r - S, m - 0.022, m + 0.022, e0 - 0.012, e1); put((l + r) / 2 - 0.011, (l + r) / 2 + 0.011, y0 + F + S, y1 - F - S, e0, e1 - 0.02); }
        }
        box(glass, F, len - F, y0 + F, y1 - F, glassAt - 0.004, glassAt + 0.004);
      });
      const add = (quads, mat, cast) => { if (!quads.length) return null; const m = new THREE.Mesh(geometry(THREE, quads), mat); m.receiveShadow = true; m.castShadow = cast; m.userData.noGI = true; group.add(m); return m; };
      paint.forEach((qs, hex) => { const m = new THREE.MeshStandardMaterial({ envMapIntensity: 0.5, shadowSide: THREE.DoubleSide }); surfaces.apply(m, "plaster", { color: hex }); add(qs, m, true); });
      const dark = L && T.Look.lum(L.frame) < 0.35;
      add(frame, new THREE.MeshStandardMaterial({ color: lin(L ? L.frame : "#f2efe9"), roughness: dark ? 0.42 : 0.36, metalness: dark ? 0.35 : 0, envMapIntensity: 0.9 }), true);
      add(board, new THREE.MeshStandardMaterial({ color: lin(L && L.trimDark ? "#efeae1" : (L && L.trim) || "#f4f1ec"), roughness: 0.34, envMapIntensity: 0.8 }), true);
      add(skirt, shell.skMat, false); if (bright.length) add(bright, shell.crownMat, false);
      const g = add(glass, glassMat, false); if (g) { g.receiveShadow = false; g.renderOrder = 1; }

      return {
        placed,
        // curtains on a pole, or a blind in the opening
        dress({ finishes, pleats, curtainMat, isIndoor }) {
          const cloths = new Map(), pole = new THREE.MeshStandardMaterial({ color: lin(L ? L.metal : "#b08d57"), metalness: 1, roughness: 0.32, envMapIntensity: 1.1 });
          const clothFor = (hex) => { if (!cloths.has(hex)) { const m = surfaces.apply(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, envMapIntensity: 0.3 }), "linen", { color: hex }); m.onBeforeCompile = curtainMat.onBeforeCompile; cloths.set(hex, m); } return cloths.get(hex); };
          const blind = [], tube = new THREE.CylinderGeometry(0.013, 0.013, 1, 14), knob = new THREE.SphereGeometry(0.024, 18, 12);
          placed.forEach(({ q, a, face, sd, box }) => {
            const at = (t, d) => (q.horiz ? [a + t, face + sd * d] : [face + sd * d, a + t]);
            if (q.dress === "curtains") {
              const top = Math.min(H - (shell.CROWN ? 0.16 : 0.06), q.head + 0.16), wide = Math.min(1.35, Math.max(0.62, q.len * 0.2 + 0.4)), D = 0.1;
              const spots = [-1, 1].map((k) => {   // each curtain hangs beside the glass where there's wall for it, else over its edge
                for (const off of [0.16, 0.02, -0.12, -0.24]) { const t = k < 0 ? -off * 1 : q.len + off, edge = t + k * 0.25 * wide, [cx, cz] = at(edge, 0.12); if (isIndoor(Math.floor(cx / cs), Math.floor(cz / cs))) return t; } return null;
              });
              spots.forEach((t, i) => { if (t == null) return; const [x, z] = at(t, D), m = new THREE.Mesh(pleats[(i + Math.round(a * 7)) % pleats.length], clothFor(q.cloth)); m.scale.set(wide, top / (H - 0.1 + 0.015), 1); m.position.set(x, 0, z); m.rotation.y = q.horiz ? 0 : Math.PI / 2; m.castShadow = m.receiveShadow = true; finishes.add(m); });
              const p0 = (spots[0] == null ? 0 : spots[0]) - 0.3 * wide, p1 = (spots[1] == null ? q.len : spots[1]) + 0.3 * wide, rod = new THREE.Mesh(tube, pole), [mx, mz] = at((p0 + p1) / 2, D);
              rod.scale.y = p1 - p0; rod.rotation.z = q.horiz ? Math.PI / 2 : 0; rod.rotation.x = q.horiz ? 0 : Math.PI / 2; rod.position.set(mx, top + 0.022, mz); rod.castShadow = true; rod.userData.noGI = true; finishes.add(rod);
              [p0, p1].forEach((t) => { const k = new THREE.Mesh(knob, pole), [x, z] = at(t, D); k.position.set(x, top + 0.022, z); k.userData.noGI = true; finishes.add(k); });
            } else if (q.dress === "blinds" || q.dress === "shutters") {   // a Roman blind, drawn part way down in soft folds
              const drop = Math.min(0.46, (q.head - q.sill) * 0.3), n = 4; for (let i = 0; i < n; i++) box(blind, 0.012, q.len - 0.012, q.head - drop * ((i + 1) / n) - 0.02, q.head - (drop * i) / n * 0.92, -0.05 - i * 0.004, -0.022 + i * 0.006);
            }
          });
          if (blind.length) { const m = new THREE.Mesh(geometry(THREE, blind), clothFor(L ? T.Look.mix(L.curtain, "#ffffff", 0.35) : "#e9e2d4")); m.castShadow = m.receiveShadow = true; finishes.add(m); }
        },
      };
    },
  };
})();
