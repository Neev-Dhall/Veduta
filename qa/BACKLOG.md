# Veduta Improvement Backlog

Ordered list of general-purpose improvements for unattended runs. Each run takes the top unchecked item, implements and verifies it, then ticks it with the commit SHA.

## Active queue

- [x] **Furnish compact studies, box rooms, and multi-door utility rooms reliably** (`20858cb`) — `LAY.study` in `public/tour/js/interior.js` only considers `solid` walls > 1.1 m (`wall[0]` bookcase, `wall[1]` desk when `gap <= 2.6`), leaving small studies and bed-fallback box rooms (e.g. `micro` Box room, 2.1 × 2.1 m with a window + doors) completely empty (0 pieces). Similarly, `LAY.utility` places a full-span counter that `settle()` can drop when adjacent-wall doors intrude on the door-clearance zone (e.g. `family-house` Utility room, 2.5 × 2.5 m, 0 pieces). Allow desks on `clear` walls (including under windows) and compact desk/counter placement that stays clear of adjacent doorways.
- [ ] **Fix small-room viewpoints so tiny WCs, halls, and narrow rooms open on the room rather than a blank wall or adjacent room** — `viewsFor` in `public/tour/js/veduta.js` skips rooms with `W < 0.9 || D < 0.9`, leaving `micro` WC (`1.0 × 0.9 m`) standing in the adjacent Box room looking into the Kitchen, and `micro` Hall / `odd-names` Larder staring at a blank wall (`std` 9–17).
- [ ] **Avoid facing directly into a tall wardrobe/bookcase on "From the window" viewpoints** — In `messy-ai` Single bedroom (`bed2-2.jpg`), "From the window" stares straight into a tall wardrobe (`std` 12.2). Bias viewpoint aiming/placement away from close tall pieces.
- [ ] **Reduce ceiling cove highlight clipping on tray ceilings** — Rooms with tray ceilings (`studio`, `two-bed`, `penthouse`, `bungalow`, `odd-names` Snug/Conservatory) show 5–9% clipped pixels (`>= 250`) along the bright ceiling cove/soffit.
- [ ] **Make `qa/sheet.py` ignore non-run folders in `qa/out/`** — `qa/sheet.py` crashes with `FileNotFoundError` when `qa/out/streetview/` (created by `qa/streetview.mjs`) exists without a `result.json`.

## Blocked / requires external services or product decisions (from README)

- [ ] Replace estate-agent sample flat photos in `public/tour/img/` before public/commercial use (`README.md`).
- [ ] Persistent share links backed by server-side project storage (`README.md`, `src/screens/Viewer.tsx`).
- [ ] Rebuild and realign high-resolution depth maps for the sample flat's 2-photo reception room (`README.md`).
- [ ] Test live Google Street View panorama with a real Google Maps API key (`public/tour/exterior/README.md`).
- [ ] Raw MASt3R scans from listing photos remain torn/streaky and non-commercial (`README.md`).
