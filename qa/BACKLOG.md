# Veduta Improvement Backlog

Ordered list of general-purpose improvements for unattended runs. Each run takes the top unchecked item, implements and verifies it, then ticks it with the commit SHA.

## Active queue

- [x] **Furnish compact studies, box rooms, and multi-door utility rooms reliably** (`20858cb`) — `LAY.study` in `public/tour/js/interior.js` only considers `solid` walls > 1.1 m (`wall[0]` bookcase, `wall[1]` desk when `gap <= 2.6`), leaving small studies and bed-fallback box rooms (e.g. `micro` Box room, 2.1 × 2.1 m with a window + doors) completely empty (0 pieces). Similarly, `LAY.utility` places a full-span counter that `settle()` can drop when adjacent-wall doors intrude on the door-clearance zone (e.g. `family-house` Utility room, 2.5 × 2.5 m, 0 pieces). Allow desks on `clear` walls (including under windows) and compact desk/counter placement that stays clear of adjacent doorways.
- [x] **Fix small-room viewpoints so tiny WCs, halls, and narrow rooms open on the room rather than a blank wall or adjacent room** (`4190551`) — `autoViews` in `public/tour/js/veduta.js` skipped rooms with `W < 0.9 || D < 0.9`, leaving `micro` WC (`1.0 × 0.89 m`) and `micro` Hall (`1.1 × 0.89 m`) without viewpoints, and `odd-names` Larder (`3.04 × 1.04 m`) staring at a blank end wall (`std` 16.4). Lowered the threshold to `0.6 m` with adaptive clearance/doorway margins, corridor aspect ratio (`>= 1.4`), steeper downward pitch in tiny furnished rooms, sightline/centering tie-breaking (and doorway opening for unfurnished tiny vestibules), plus `walk3d.js` `standAt`/`goToRoom`/`lookout` fixes so low fixtures aren't dodged into wall jambs and fallback aiming stays inside the room.
- [x] **Avoid facing directly into a tall wardrobe/bookcase on "From the window" viewpoints** (`b7d84e9`) — In `messy-ai` Single bedroom (`bed2-2.jpg`), `loft` Bedroom (`bed-2.jpg`), and `micro` Bedroom (`bed-2.jpg`), `autoViews` placed "From the window" 1.0 m straight in from the window center (often inside a bed) aiming straight at room center into a close tall wardrobe. Updated `autoViews` in `public/tour/js/veduta.js` to evaluate furniture-free standing spots along the window wall and inward aim angles, penalising close tall pieces (`wardrobe`, `bookcase`, `shelving`) and close walls/doorways while rewarding unobstructed in-frame focal furniture.
- [ ] **Reduce ceiling cove highlight clipping on tray ceilings** — Rooms with tray ceilings (`studio`, `two-bed`, `penthouse`, `bungalow`, `odd-names` Snug/Conservatory) show 5–9% clipped pixels (`>= 250`) along the bright ceiling cove/soffit.
- [ ] **Make `qa/sheet.py` ignore non-run folders in `qa/out/`** — `qa/sheet.py` crashes with `FileNotFoundError` when `qa/out/streetview/` (created by `qa/streetview.mjs`) exists without a `result.json`.
- [ ] **Snap wall-hung prints to the interior wall face rather than the outer room box** — In `micro` Hall/WC (`y = 6.90` vs interior face `y = 6.76`) and `odd-names` Larder (`x = 13.04` vs interior face `x = 12.96`), decorative `print` pieces are placed on the room outline edge and get buried inside thick exterior walls.
- [ ] **Improve contrast in pale-palette / portrait-card rooms (`messy-ai` fails `qa/quality.mjs` flat contrast)** — `messy-ai` scores `contrast 46` vs sample bar `54` (just under the `85%` threshold) on its `coast` palette rooms.

## Blocked / requires external services or product decisions (from README)

- [ ] Replace estate-agent sample flat photos in `public/tour/img/` before public/commercial use (`README.md`).
- [ ] Persistent share links backed by server-side project storage (`README.md`, `src/screens/Viewer.tsx`).
- [ ] Rebuild and realign high-resolution depth maps for the sample flat's 2-photo reception room (`README.md`).
- [ ] Test live Google Street View panorama with a real Google Maps API key (`public/tour/exterior/README.md`).
- [ ] Raw MASt3R scans from listing photos remain torn/streaky and non-commercial (`README.md`).
