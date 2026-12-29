"""Read the floor plan and match each photo to a room, using a vision model.

One request: the plan plus a thumbnail of every photo. The model answers in structured JSON (a tool
call for Claude, a response schema for Gemini) that we validate rather than free text.

Which model: GEMINI_API_KEY set -> Gemini; else ANTHROPIC_API_KEY -> Claude.
Force one with MATCH_PROVIDER=gemini|claude.
"""

from __future__ import annotations

import base64
import copy
import json
import logging
import os
import re
import time
from typing import Any

log = logging.getLogger(__name__)

# Override with ANTHROPIC_MODEL / GEMINI_MODEL if you want a different model.
DEFAULT_MODEL = "claude-sonnet-5-5"
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"  # fast; gemini-3.8-flash timed out even on "hi" for free keys


class VisionProviderError(RuntimeError):
    """A safe, actionable error from the configured vision provider."""

TOOL = {
    "name": "report_layout",
    "description": "Report the rooms on the floor plan and which room each photo shows.",
    "input_schema": {
        "type": "object",
        "properties": {
            "plan": {
                "type": "object",
                "properties": {
                    "is_floor_plan": {
                        "type": "boolean",
                        "description": "False if the first image is not a floor plan drawing at all (a price list, brochure page, "
                        "site map, certificate or photo). Then leave rooms empty.",
                    },
                    "width_m": {"type": "number", "description": "Overall width of the plan in metres"},
                    "depth_m": {"type": "number", "description": "Overall depth (top to bottom) in metres"},
                    "fixtures": {
                        "type": "array",
                        "description": "Fittings and furniture DRAWN on the plan (not imagined)",
                        "items": {
                            "type": "object",
                            "properties": {
                                "type": {"type": "string", "enum": ["kitchen_run", "island", "bath", "shower", "wc", "basin", "bed", "wardrobe", "sofa", "table"]},
                                "room": {"type": "string", "description": "The room it's in, exactly as in rooms"},
                                "box_2d": {"type": "array", "items": {"type": "integer"}, "description": "Its outline on the plan image: [ymin, xmin, ymax, xmax], each 0-1000"},
                            },
                            "required": ["type", "box_2d"],
                        },
                    },
                    "north_arrow_deg": {
                        "type": "number",
                        "description": "Only if the plan has a north arrow or compass: the direction it points on the page, "
                        "in degrees clockwise from straight up (0 = up, 90 = right). Leave out if there is none.",
                    },
                    "rooms": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": {"type": "string", "description": "As labelled, e.g. 'Bedroom 2'. An unlabelled room: its type and where it is, e.g. 'En suite (Principal Bedroom)'. Unique."},
                                "box_2d": {
                                    "type": "array", "items": {"type": "integer"},
                                    "description": "Where the room is on the plan image, inside its walls: [ymin, xmin, ymax, xmax], each 0-1000",
                                },
                                "floor": {"type": "integer", "description": "Which storey the room is on when the plan shows more than one: 0 ground, 1 first, 2 second, -1 basement or lower ground. An outbuilding drawn apart from the house (garage, shed, annexe) counts as the ground floor."},
                                "x_m": {"type": "number", "description": "Left edge, metres from the plan's left"},
                                "y_m": {"type": "number", "description": "Top edge, metres from the plan's top"},
                                "width_m": {"type": "number", "description": "Left to right, from the dimensions written on the plan if there are any, else estimated"},
                                "depth_m": {"type": "number", "description": "Top to bottom, from the dimensions written on the plan if there are any, else estimated"},
                            },
                            "required": ["name", "box_2d", "width_m", "depth_m"],
                        },
                    },
                },
                "required": ["width_m", "depth_m", "rooms"],
            },
            "photos": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "photo_index": {"type": "integer"},
                        "room_name": {
                            "type": ["string", "null"],
                            "description": "Best guess, exactly as in plan.rooms; null if not a room in this property",
                        },
                        "confident": {"type": "boolean"},
                        "candidate_rooms": {
                            "type": "array",
                            "items": {"type": "string"},
                            "description": "If not confident: the rooms it could be, most likely first",
                        },
                        "reason": {
                            "type": "string",
                            "description": "If not confident: one short, plain sentence for the user",
                        },
                    },
                    "required": ["photo_index", "room_name", "confident"],
                },
            },
        },
        "required": ["plan", "photos"],
    },
}

INSTRUCTIONS = """You are helping turn a property's floor plan and room photos into a 3D model.

1. Read the floor plan. List every room, including the small ones: every bathroom, en suite, shower
   room, WC, cloakroom, utility room and labelled cupboard or store, plus hallways and landings.
   An en suite is a separate room even when it opens off a bedroom: give it its own box, and keep it out
   of the bedroom's box.
   Many plans don't label bathrooms, en suites, shower rooms or WCs at all, or give their sizes: find them
   by their fixtures (the symbols for a bath, shower tray, toilet or basin) and list them anyway. Name an
   unlabelled room by its type and where it is, e.g. "En suite (Principal Bedroom)", "Bathroom (by
   Bedroom 2)", "Cloakroom WC". A bathroom with a door into a bedroom is that bedroom's en suite.
   For each room give box_2d, its position on the plan image just inside its walls, as
   [ymin, xmin, ymax, xmax] on a 0-1000 scale across the image. Also give its width (left to right) and
   depth (top to bottom) in metres, read from the dimensions written on the plan; if there are none,
   estimate from typical sizes (a door is about 0.8 m wide). Approximate an L-shaped or irregular room
   with its bounding box. x_m and y_m (its position in metres) are optional.
   If the plan shows several floors, place them side by side, left to right, without overlapping.
   Then also give each room its floor (0 ground, 1 first, 2 second, -1 basement or lower ground), read
   from the headings on the sheet ("Ground Floor", "First Floor") or, without headings, from what the
   rooms are: the entrance hall and kitchen are on the ground floor, a landing is upstairs.
   If the first image is not a floor plan drawing (a price list, brochure page, site map, certificate
   or photo), set is_floor_plan to false and list no rooms; never invent a layout.
   Give rooms with the same type distinct names (as labelled, e.g. "Bedroom 1", "Bedroom 2").
   Unlabelled spaces count too: an entrance lobby or hallway behind the front door, a corridor, a landing.
   Call them "Entrance hall", "Hall" or "Landing" and give each a box like any room.
   Then list the fixtures and furniture the plan actually draws, as fixtures: kitchen runs of worktop and
   units (kitchen_run, one per straight run), islands, baths, shower trays or enclosures, WCs, basins, beds,
   built-in wardrobes, sofas and tables, each with the room it's in and its box_2d on the image. Only what
   is drawn; leave out anything you'd be guessing.
   If the plan has a north arrow or compass rose, give the direction it points as north_arrow_deg
   (degrees clockwise from straight up the page). Leave it out if there isn't one; don't guess.

2. For each photo, decide which room it shows. Set confident to true only when the photo clearly
   identifies one room. If it could be one of several (e.g. two similar bedrooms), set confident to
   false, list the candidates most likely first, and give a short reason a non-expert would understand,
   e.g. "It looks like a bedroom, but it could be either one."
   Bathrooms, en suites, shower rooms and WCs look alike, so match them on what the plan shows: whether
   it has a bath or only a shower or just a WC and basin, where its window is, which way the door opens
   and what's visible through it (a bed through the doorway means an en suite), and its size and shape.
   If two of them could still fit, set confident to false and list both.
   Use room names exactly as you wrote them in plan.rooms.
   Every photo taken inside a home belongs to one of this property's rooms: if you can't tell which, give
   the likeliest room of the right type (a bathroom photo goes to a bathroom, en suite, shower room or WC),
   set confident to false and list the others of that type. Set room_name to null only for a photo that
   isn't of a room in this property (outside, a garden, a street).

Report everything with the report_layout tool. Every photo index must appear exactly once."""

INSTRUCTIONS_JSON = INSTRUCTIONS.replace(
    "Report everything with the report_layout tool.",
    "Reply only with JSON matching the given schema. Use an empty string for room_name when a photo "
    "isn't of a room in this property.",
)


def _slug(name: str, taken: set[str]) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "room"
    slug, n = base, 2
    while slug in taken:
        slug, n = f"{base}-{n}", n + 1
    taken.add(slug)
    return slug


def _box(value: Any) -> list[float] | None:
    """box_2d [ymin, xmin, ymax, xmax] on 0-1000 -> [x0, y0, x1, y1] as fractions of the image, or None."""
    try:
        ymin, xmin, ymax, xmax = (min(max(float(v), 0.0), 1000.0) / 1000 for v in value[:4])
    except (TypeError, ValueError):
        return None
    if xmax - xmin < 0.005 or ymax - ymin < 0.005:
        return None
    return [xmin, ymin, xmax, ymax]


FIXTURE_TYPES = {"kitchen_run", "island", "bath", "shower", "wc", "basin", "bed", "wardrobe", "sofa", "table"}


def _median(values: list[float]) -> float:
    s = sorted(values)
    n = len(s)
    return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2


def _varied(sized: list[dict[str, Any]]) -> bool:
    return any(max(e[k] for e in sized) > 1.25 * min(e[k] for e in sized) for k in ("w", "d"))


def _own_scale(sized: list[dict[str, Any]], mx: float, my: float) -> bool:
    """Rooms of different sizes, all scaled by the same factor both ways: real outlines, on a storey drawn at its own scale."""
    if not sized:
        return False
    across = [(e["box"][2] - e["box"][0]) * mx / e["w"] for e in sized]
    down = [(e["box"][3] - e["box"][1]) * my / e["d"] for e in sized]
    return _varied(sized) and max(across + down) <= 1.25 * min(across + down)


def _fill(group: list[dict[str, Any]]) -> float:
    """How much of the rectangle round a storey its room boxes fill."""
    boxes = [e["box"] for e in group]
    span = (max(b[2] for b in boxes) - min(b[0] for b in boxes)) * (max(b[3] for b in boxes) - min(b[1] for b in boxes))
    return sum((b[2] - b[0]) * (b[3] - b[1]) for b in boxes) / span


def _outlined(group: list[dict[str, Any]]) -> bool:
    """A compact storey whose room boxes all match their written widths and depths at one scale (independent of sheet-wide mx/my)."""
    sized = [e for e in group if e["w"] and e["d"]]
    if len(sized) < 2:
        return False
    if _fill(group) < (0.3 if len(sized) >= 3 and _varied(sized) else 0.5):
        return False
    sx = [e["w"] / (e["box"][2] - e["box"][0]) for e in sized]
    sy = [e["d"] / (e["box"][3] - e["box"][1]) for e in sized]
    ratios = [y / x for x, y in zip(sx, sy)]
    return max(sx) <= 1.25 * min(sx) and max(sy) <= 1.25 * min(sy) and max(ratios) <= 1.25 * min(ratios)


def _same_aspect(group: list[dict[str, Any]], mx: float, my: float) -> bool:
    """All sized rooms in the storey share one scale factor in both axes against (mx, my)."""
    sized = [e for e in group if e["w"] and e["d"]]
    across = [(e["box"][2] - e["box"][0]) * mx / e["w"] for e in sized]
    down = [(e["box"][3] - e["box"][1]) * my / e["d"] for e in sized]
    return max(across + down) <= 1.25 * min(across + down)


def _place_from_boxes(entries: list[dict[str, Any]]) -> tuple[float, float] | None:
    """Put rooms in metres using where they are on the drawing (the boxes) and the scale their written sizes give.

    Vision models are much better at pointing at a room on the image than at turning it into coordinates in
    metres, and small rooms (bathrooms, en suites, WCs) suffer most from the latter. So positions and extents
    come from the boxes, and metres per image width / height come from the median of each room's written size
    over its box, which shrugs off the odd misread dimension.
    """
    boxed = [e for e in entries if e["box"]]
    if not boxed:
        return None
    sx = [e["w"] / (e["box"][2] - e["box"][0]) for e in boxed if e["w"]]
    sy = [e["d"] / (e["box"][3] - e["box"][1]) for e in boxed if e["d"]]
    if not sx or not sy:
        return None
    storeys: dict[Any, list[dict[str, Any]]] = {}
    for e in boxed:
        storeys.setdefault(e["r"].get("floor") or 0, []).append(e)
    cand = [f for f, group in storeys.items() if len(storeys) > 1 and _outlined(group)]
    if cand:
        # Derive sheet scale from outlined storeys so a larger number of name boxes cannot skew mx/my.
        # (The names of same-sized rooms in a row can look like outlines: rooms of different sizes can't, nor are storeys likely to agree by chance.)
        own_m = {f: (_median([e["w"] / (e["box"][2] - e["box"][0]) for e in storeys[f] if e["w"]]),
                     _median([e["d"] / (e["box"][3] - e["box"][1]) for e in storeys[f] if e["d"]])) for f in cand}
        sized_of = {f: [e for e in storeys[f] if e["w"] and e["d"]] for f in cand}

        def backing(f: Any) -> tuple[bool, int, int, float]:
            agree = [g for g in cand if g == f or _same_aspect(storeys[g], *own_m[f])]
            return any(_varied(sized_of[g]) for g in agree), len(agree), len(sized_of[f]), _fill(storeys[f])

        ref = max(cand, key=backing)
        rmx, rmy = own_m[ref]
        outlined = [f for f in cand if f == ref or _same_aspect(storeys[f], rmx, rmy)]   # (its own estimates can be uneven across and down)
        out_rooms = [e for f in outlined for e in storeys[f]]
        mx = _median([e["w"] / (e["box"][2] - e["box"][0]) for e in out_rooms if e["w"]])
        my = _median([e["d"] / (e["box"][3] - e["box"][1]) for e in out_rooms if e["d"]])
    else:
        outlined = []
        mx, my = _median(sx), _median(sy)   # metres across the whole image, and down it
    rescaled_storeys: set[Any] = set()

    def rescale(floor: Any) -> None:
        """Bring a storey drawn at its own scale to the sheet's, about its middle."""
        group = storeys[floor]
        sized = [e for e in group if e["w"] and e["d"]]
        fx = _median([e["w"] / (e["box"][2] - e["box"][0]) for e in sized]) / mx
        fy = _median([e["d"] / (e["box"][3] - e["box"][1]) for e in sized]) / my
        if abs(fx - 1.0) <= 0.05 and abs(fy - 1.0) <= 0.05:
            return
        rescaled_storeys.add(floor)
        gx = (min(e["box"][0] for e in group) + max(e["box"][2] for e in group)) / 2
        gy = (min(e["box"][1] for e in group) + max(e["box"][3] for e in group)) / 2
        for e in group:
            x0, y0, x1, y1 = e["box"]
            e["box"] = [gx + (x0 - gx) * fx, gy + (y0 - gy) * fy, gx + (x1 - gx) * fx, gy + (y1 - gy) * fy]
            e["move"] = (fx, fy, gx * (1 - fx), gy * (1 - fy))

    # Rescale any storey outlined at its own scale before checking the whole sheet for scattered captions,
    # otherwise a larger-scale storey inflates its spanned area and makes the whole sheet look scattered.
    own = [f for f, group in storeys.items() if len(storeys) > 1 and (f in outlined or _own_scale([e for e in group if e["w"] and e["d"]], mx, my))]
    for floor in outlined:
        rescale(floor)
    kx, ky = _caption_scale(boxed, mx, my)
    captioned = min(kx, ky) < 0.95
    if not captioned:
        for floor in own:
            if floor not in outlined:
                rescale(floor)
    elif not outlined:   # (with a storey outlined, only the others need bringing together, one by one below)
        # The boxes are round the room names, not the rooms: each room goes on its caption at its written size,
        # at the scale that brings the rooms together, and its box becomes where that puts it on the drawing.
        mx, my = mx * kx, my * ky
        for e in boxed:
            w, d = e["w"] or (e["box"][2] - e["box"][0]) * mx, e["d"] or (e["box"][3] - e["box"][1]) * my
            cx, cy = (e["box"][0] + e["box"][2]) / 2, (e["box"][1] + e["box"][3]) / 2
            e["box"] = [cx - w / mx / 2, cy - d / my / 2, cx + w / mx / 2, cy + d / my / 2]
            e["named"] = True
    # A well-boxed storey can hide a scattered one on the same sheet, or stop the whole-sheet shrink early:
    # check each storey on its own and bring together any that is still scattered or still caption-boxed.
    if len(storeys) > 1:
        for floor, group in storeys.items():
            sized = [e for e in group if e["w"] and e["d"]]
            # (across, down or in area: a name can be as wide as its room and still much shallower, or run down it instead)
            across = [(e["box"][2] - e["box"][0]) * mx / e["w"] for e in sized]
            down = [(e["box"][3] - e["box"][1]) * my / e["d"] for e in sized]
            own_scale = floor in rescaled_storeys or floor in outlined or _own_scale(sized, mx, my)
            undersized = bool(sized) and not own_scale and (min(_median(across), _median(down)) < 0.7
                                                            or _median([a * b for a, b in zip(across, down)]) < 0.5)
            skx, sky = _caption_scale(group, mx, my, 2 if undersized else 3)   # (two rooms are enough once their boxes are known to be names)
            scattered = min(skx, sky) < 0.95 and floor not in outlined and (captioned or undersized)   # (rooms boxed at full size really are that far apart)
            caption_only = (
                min(skx, sky) >= 0.95
                and undersized
                and len(sized) >= 2
                and len(sized) >= 0.6 * len(group)
            )
            # (or the whole-sheet repair was called for, and an outlined storey kept it from running: give the others their sizes here)
            caption_only = caption_only or (captioned and bool(outlined) and floor not in outlined and not scattered)
            if scattered or caption_only:
                if caption_only:
                    skx = sky = 1.0
                cxs = [(e["box"][0] + e["box"][2]) / 2 for e in group]
                cys = [(e["box"][1] + e["box"][3]) / 2 for e in group]
                gx, gy = (min(cxs) + max(cxs)) / 2, (min(cys) + max(cys)) / 2
                for e in group:
                    cx, cy = (e["box"][0] + e["box"][2]) / 2, (e["box"][1] + e["box"][3]) / 2
                    ncx, ncy = gx + (cx - gx) * skx, gy + (cy - gy) * sky
                    w = e["w"] or (e["box"][2] - e["box"][0]) * mx * skx
                    d = e["d"] or (e["box"][3] - e["box"][1]) * my * sky
                    e["box"] = [ncx - w / mx / 2, ncy - d / my / 2, ncx + w / mx / 2, ncy + d / my / 2]
                    ax, ay, bx, by = e.get("move") or (1.0, 1.0, 0.0, 0.0)
                    e["move"] = (ax, ay, bx + ncx - cx, by + ncy - cy)   # its fixtures go with it, at the size they're drawn: only the paper between the names closes up
                    e["named"] = True   # (boxed by its name: where its walls are drawn isn't known)
                _separate_rooms(group, mx, my)
            if captioned or scattered or caption_only or floor in rescaled_storeys:
                tx, ty = _clear_of([e["box"] for e in group], [e["box"] for e in boxed if e not in group], 1 / mx, 1 / my)
                for e in group:
                    e["box"] = [e["box"][0] + tx, e["box"][1] + ty, e["box"][2] + tx, e["box"][3] + ty]
                    ax, ay, bx, by = e.get("move") or (1.0, 1.0, 0.0, 0.0)
                    e["move"] = (ax, ay, bx + tx, by + ty)
    for e in boxed:
        x0, y0, x1, y1 = e["box"]
        e["x"], e["y"], e["w"], e["d"] = x0 * mx, y0 * my, (x1 - x0) * mx, (y1 - y0) * my
        e["box"] = [min(1.0, max(0.0, v)) for v in e["box"]]   # (a room can reach past the paper; its box can't)
        e["placed"] = True
    return mx, my


def _apart(box: list[float], room: list[float]) -> float:
    """How far the middle of a box is from a room's box: 0 inside it."""
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    return max(room[0] - cx, cx - room[2], 0.0) + max(room[1] - cy, cy - room[3], 0.0)


DOOR_WALL = 1.0   # shared wall (m) a doorway needs, with its frame
MAX_PASSAGE = 3.0  # longest gap (m) the tour bridges with a passage
MAX_REJOIN = 2.0  # rooms further off than this (m) are left where they are named


def _rejoin_rooms(group: list[dict[str, Any]], mx: float, my: float) -> None:
    """Slide rooms that meet the rest of their storey only at a corner along until they share room for a doorway."""
    scale = (mx, my)

    def span(a: list[float], b: list[float], k: int) -> float:
        return (min(a[k + 2], b[k + 2]) - max(a[k], b[k])) * scale[k]

    def wall(a: list[float], b: list[float], k: int) -> float:
        return min(DOOR_WALL, (a[k + 2] - a[k]) * scale[k], (b[k + 2] - b[k]) * scale[k])

    def joined(a: list[float], b: list[float]) -> bool:
        return any(span(a, b, k) >= wall(a, b, k) - 1e-3 and span(a, b, 1 - k) >= -MAX_PASSAGE for k in (0, 1))

    boxes = [e["box"] for e in group]
    for _ in range(len(boxes)):
        parts: list[list[int]] = []
        left = set(range(len(boxes)))
        while left:
            part = [left.pop()]
            for i in part:
                near = [j for j in left if joined(boxes[i], boxes[j])]
                left.difference_update(near)
                part.extend(near)
            parts.append(part)
        best = None
        for part in parts if len(parts) > 1 else []:
            rest = [j for j in range(len(boxes)) if j not in part]
            if len(part) > len(rest):
                continue
            for i in part:
                for j in rest:
                    a, b = boxes[i], boxes[j]
                    for k in (0, 1):
                        shift = [0.0, 0.0]
                        for axis, target in ((k, wall(a, b, k)), (1 - k, 0.0)):
                            toward = 1.0 if a[axis] + a[axis + 2] < b[axis] + b[axis + 2] else -1.0
                            shift[axis] = toward * max(0.0, target - span(a, b, axis)) / scale[axis]
                        cost = abs(shift[0]) * mx + abs(shift[1]) * my
                        if cost > MAX_REJOIN or (best and cost >= best[0]):
                            continue
                        moved = [[v + shift[n % 2] for n, v in enumerate(boxes[m])] for m in part]
                        if all(min(span(p, boxes[r], 0), span(p, boxes[r], 1)) <= 1e-3 for p in moved for r in rest):
                            best = (cost, part, moved)
        if not best:
            return
        for m, box in zip(best[1], best[2]):
            boxes[m][:] = box


def _separate_rooms(group: list[dict[str, Any]], mx: float, my: float, steps: int = 40) -> None:
    """Push overlapping rooms in a rebuilt name-boxed storey apart along their shallowest overlap (in metres)."""
    n = len(group)
    if n < 2:
        return
    orig = [(e["box"][0], e["box"][1]) for e in group]
    for _ in range(steps):
        moved = False
        for i in range(n):
            a = group[i]["box"]
            for j in range(i + 1, n):
                b = group[j]["box"]
                ox = (min(a[2], b[2]) - max(a[0], b[0])) * mx
                oy = (min(a[3], b[3]) - max(a[1], b[1])) * my
                if ox <= 1e-4 or oy <= 1e-4:
                    continue
                moved = True
                acx, acy = (a[0] + a[2]) / 2, (a[1] + a[3]) / 2
                bcx, bcy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
                if ox <= oy:
                    sign = -1.0 if (acx < bcx or (acx == bcx and i < j)) else 1.0
                    d = sign * (ox / mx) / 2
                    a[0] += d
                    a[2] += d
                    b[0] -= d
                    b[2] -= d
                else:
                    sign = -1.0 if (acy < bcy or (acy == bcy and i < j)) else 1.0
                    d = sign * (oy / my) / 2
                    a[1] += d
                    a[3] += d
                    b[1] -= d
                    b[3] -= d
        if not moved:
            break
    _rejoin_rooms(group, mx, my)
    for e, (x0, y0) in zip(group, orig):
        dx, dy = e["box"][0] - x0, e["box"][1] - y0
        if dx or dy:
            ax, ay, bx, by = e.get("move") or (1.0, 1.0, 0.0, 0.0)
            e["move"] = (ax, ay, bx + dx, by + dy)


def _clear_of(boxes: list[list[float]], others: list[list[float]], gap_x: float, gap_y: float) -> tuple[float, float]:
    """The shortest move, straight across or down, that takes boxes off any others they overlap and leaves a gap."""
    def hits(tx: float, ty: float, gx: float, gy: float) -> list[tuple[list[float], list[float]]]:
        return [(b, o) for b in boxes for o in others
                if min(b[2] + tx, o[2] + gx) - max(b[0] + tx, o[0] - gx) > 1e-6 and min(b[3] + ty, o[3] + gy) - max(b[1] + ty, o[1] - gy) > 1e-6]

    if not hits(0.0, 0.0, gap_x, gap_y):
        return 0.0, 0.0
    moves = []
    for axis, gap in ((0, gap_x), (1, gap_y)):
        for sign in (-1, 1):
            t = [0.0, 0.0]
            while touching := hits(t[0], t[1], gap_x, gap_y):
                far = [o[axis + 2] + gap - b[axis] if sign > 0 else b[axis + 2] - o[axis] + gap for b, o in touching]
                t[axis] = sign * max(far)
            moves.append((abs(t[0]) / gap_x + abs(t[1]) / gap_y, t[0], t[1]))   # (compared in metres)
    return min(moves)[1:]


def _caption_rects(sized: list[dict[str, Any]], mx: float, my: float, kx: float, ky: float) -> list[tuple[float, float, float, float]]:
    mid = [((e["box"][0] + e["box"][2]) / 2 * mx * kx, (e["box"][1] + e["box"][3]) / 2 * my * ky, e["w"] / 2, e["d"] / 2) for e in sized]
    return [(x - w, y - d, x + w, y + d) for x, y, w, d in mid]


def _caption_overlap(sized: list[dict[str, Any]], mx: float, my: float, kx: float, ky: float) -> float:
    rs = _caption_rects(sized, mx, my, kx, ky)
    return sum(max(0.0, min(a[2], b[2]) - max(a[0], b[0])) * max(0.0, min(a[3], b[3]) - max(a[1], b[1])) for i, a in enumerate(rs) for b in rs[i + 1:])


def _caption_scale(boxed: list[dict[str, Any]], mx: float, my: float, least: int = 3) -> tuple[float, float]:
    """1, 1 when the boxes are the rooms. Weaker models box the room names instead, which leaves rooms of the right
    size scattered across a sheet several times too big (and no way to walk between them). Then: how much
    smaller the sheet has to be, across and down, for the rooms to meet, each centred on its caption at its written
    size. (Across and down separately: a caption's shape says nothing about the room's.)"""
    sized = [e for e in boxed if e["w"] and e["d"]]
    if len(sized) < least or len(sized) < 0.6 * len(boxed):
        return 1.0, 1.0
    area = sum(e["w"] * e["d"] for e in sized)

    storeys: dict[Any, list[tuple[float, float, float, float]]] = {}   # drawn apart on the sheet: the paper between them is not a gap
    for e, r in zip(sized, _caption_rects(sized, mx, my, 1.0, 1.0)):
        storeys.setdefault(e["r"].get("floor") or 0, []).append(r)   # (no label: ground floor, as in the walk-through)
    spanned = sum((max(r[2] for r in rs) - min(r[0] for r in rs)) * (max(r[3] for r in rs) - min(r[1] for r in rs)) for rs in storeys.values())
    if len(sized) > 2 and area >= 0.5 * spanned:
        return 1.0, 1.0   # the rooms already fill the space they span (two in a row do even with a room's width between them)
    kx = ky = 1.0
    # a row of rooms never overlaps more as the sheet gets shorter: the sheet still has to hold its biggest room
    least_x, least_y = max(e["w"] for e in sized) / mx, max(e["d"] for e in sized) / my
    moved = True
    while moved:
        moved = False
        if kx * 0.98 >= least_x and _caption_overlap(sized, mx, my, kx * 0.98, ky) <= 0.05 * area:
            kx, moved = kx * 0.98, True
        if ky * 0.98 >= least_y and _caption_overlap(sized, mx, my, kx, ky * 0.98) <= 0.05 * area:
            ky, moved = ky * 0.98, True
    return kx, ky


def _fit_inside(boxes: list[list[float]], room: list[float]) -> None:
    """Move a room's fixtures inside a rectangle as one group, all made smaller by the same factor if they are drawn wider or deeper than it.

    A misplaced fixture (drawn outside the room so that including it would shrink the rest) is peeled off and fitted on its own,
    but only where it then overlaps nothing: a room drawn larger, round an off-centre name, puts well-placed fixtures outside it too.
    """
    if not boxes:
        return

    def scale_of(bs: list[list[float]]) -> float:
        lo = [min(b[i] for b in bs) for i in (0, 1)]
        span = [max(b[i + 2] for b in bs) - lo[i] for i in (0, 1)]
        return min(1.0, room[2] / span[0], room[3] / span[1])

    def apply(bs: list[list[float]]) -> None:
        lo = [min(b[i] for b in bs) for i in (0, 1)]
        span = [max(b[i + 2] for b in bs) - lo[i] for i in (0, 1)]
        k = min(1.0, room[2] / span[0], room[3] / span[1])
        for i in (0, 1):
            at = min(max(lo[i], room[i]), room[i] + room[i + 2] - span[i] * k)
            for b in bs:
                b[i], b[i + 2] = at + (b[i] - lo[i]) * k, at + (b[i + 2] - lo[i]) * k

    def overlaps(a: list[float], b: list[float]) -> bool:
        return a[0] < b[2] - 1e-6 and b[0] < a[2] - 1e-6 and a[1] < b[3] - 1e-6 and b[1] < a[3] - 1e-6

    rbox = [room[0], room[1], room[0] + room[2], room[1] + room[3]]
    group = list(boxes)
    outliers: list[list[float]] = []
    while len(group) > 1 and scale_of(group) < 1.0:
        k0 = scale_of(group)
        best: tuple[float, float, list[float], list[list[float]]] | None = None
        for b in group:
            d = _apart(b, rbox)
            if d <= 0:
                continue
            rest = [o for o in group if o is not b]
            k1 = scale_of(rest)
            if k1 <= k0 + 1e-6:
                continue
            trial_group = [o[:] for o in rest]
            apply(trial_group)
            trial_out = [o[:] for o in outliers + [b]]
            for o in trial_out:
                apply([o])
            if any(overlaps(o, a) for i, o in enumerate(trial_out) for a in trial_group + trial_out[:i]):
                continue
            if best is None or (d, k1) > (best[0], best[1]):
                best = (d, k1, b, rest)
        if best is None:
            break
        _, _, far, group = best
        outliers.append(far)
    apply(group)
    for b in outliers:
        apply([b])


def normalize(raw: dict[str, Any], photo_ids: list[str]) -> dict[str, Any]:
    """Turn the model's tool input into the API's {plan, matches} shape, fixing what we can."""
    plan_in = raw.get("plan") or {}
    if plan_in.get("is_floor_plan") is False:
        raise ValueError("That file doesn't look like a floor plan. Please upload a drawing of the rooms.")
    entries: list[dict[str, Any]] = []
    for r in plan_in.get("rooms") or []:
        if not isinstance(r, dict):
            continue
        box = _box(r.get("box_2d"))
        num = lambda k: float(r[k]) if isinstance(r.get(k), (int, float)) else None  # noqa: E731
        e = {"r": r, "box": box, "w": num("width_m"), "d": num("depth_m"), "x": num("x_m"), "y": num("y_m"), "placed": False}
        if e["w"] is not None and e["w"] <= 0:
            e["w"] = None
        if e["d"] is not None and e["d"] <= 0:
            e["d"] = None
        entries.append(e)
    scale = _place_from_boxes(entries)
    # rooms placed from boxes start at the drawing's corner; shift so the plan starts at 0, 0
    placed = [e for e in entries if e["placed"]]
    ox = oy = 0.0
    if placed:
        ox, oy = min(e["x"] for e in placed), min(e["y"] for e in placed)
        for e in placed:
            e["x"] -= ox
            e["y"] -= oy

    rooms: list[dict[str, Any]] = []
    by_name: dict[str, str] = {}
    by_id: dict[str, dict[str, Any]] = {}
    taken: set[str] = set()
    for e in entries:
        r = e["r"]
        if e["x"] is None or e["y"] is None or not e["w"] or not e["d"]:
            continue
        w, d, x, y = e["w"], e["d"], max(0.0, e["x"]), max(0.0, e["y"])
        if w <= 0.3 or d <= 0.3:
            continue
        name = str(r.get("name") or "Room").strip()
        rid = _slug(name, taken)
        if name.lower() in by_name:  # duplicate label: keep the room, give it a distinct name
            name = f"{name} ({rid.rsplit('-', 1)[-1]})"
        by_name.setdefault(name.lower(), rid)
        by_id[rid] = e
        room: dict[str, Any] = {"id": rid, "name": name, "x": round(x, 3), "y": round(y, 3), "width": round(w, 3), "depth": round(d, 3)}
        if isinstance(r.get("floor"), int) and not isinstance(r.get("floor"), bool) and -3 <= r["floor"] <= 9:
            room["floor"] = r["floor"]   # which storey, so the walk-through doesn't join upstairs to downstairs
        if e["box"]:
            room["box"] = [round(v, 4) for v in e["box"]]   # where it is on the plan image, for the walk-through
        rooms.append(room)
    if not rooms:
        raise ValueError("Couldn't find any rooms on the floor plan. Is it a clear, labelled plan?")

    width = max(float(plan_in.get("width_m") or 0), max(r["x"] + r["width"] for r in rooms))
    depth = max(float(plan_in.get("depth_m") or 0), max(r["y"] + r["depth"] for r in rooms))
    from .plan_tidy import tidy

    # rooms joined at their shared walls (boxes inside the walls would otherwise float a wall apart)
    plan: dict[str, Any] = {"width": round(width, 3), "depth": round(depth, 3), "rooms": rooms}
    # north: the compass bearing the top of the plan faces, from the north arrow if there is one
    try:
        arrow = float(plan_in["north_arrow_deg"])
        if arrow == arrow and abs(arrow) <= 720:  # not NaN, sane
            plan["north"] = round((360 - arrow) % 360, 1)
    except (KeyError, TypeError, ValueError):
        pass

    def key(name: Any) -> str:
        return re.sub(r"[^a-z0-9]+", "", str(name).lower())

    by_key: dict[str, str] = {}
    for n, i in by_name.items():
        by_key.setdefault(key(n), i)

    def rid(name: Any) -> str | None:
        """Plan room id for a name the model wrote; forgiving about case, spaces and punctuation
        ("En-suite" = "En suite"), or a shortened name that fits exactly one room ("Principal en suite"
        isn't, but "Utility" for "Utility room" is). None when it fits no room or more than one."""
        if not name:
            return None
        exact = by_name.get(str(name).strip().lower())
        if exact:
            return exact
        k = key(name)
        if not k:
            return None
        if k in by_key:
            return by_key[k]
        hits = {i for kk, i in by_key.items() if k in kk or kk in k}
        return hits.pop() if len(hits) == 1 else None

    drawn = [(b, e) for e in entries if (b := _box(e["r"].get("box_2d")))]   # each room as read, before any move
    # fixtures drawn on the plan: where they are on the image, and (when rooms were placed from boxes) in metres
    fixtures = []
    placed: list[tuple[dict[str, Any], dict[str, Any], list[float]]] = []

    def moved(box: list[float], e: dict[str, Any]) -> list[float]:
        kx, ky, tx, ty = e.get("move") or (1.0, 1.0, 0.0, 0.0)
        return [box[0] * kx + tx, box[1] * ky + ty, box[2] * kx + tx, box[3] * ky + ty]

    def fits(box: list[float], e: dict[str, Any]) -> bool:
        """The fixture stands within the room as placed (give or take a wall), which may be well beyond the name that was boxed."""
        x0, y0, x1, y1 = moved(box, e)
        x0, x1, y0, y1 = x0 * scale[0] - ox, x1 * scale[0] - ox, y0 * scale[1] - oy, y1 * scale[1] - oy
        return (x0 >= e["x"] - 0.15 and x1 <= e["x"] + e["w"] + 0.15
                and y0 >= e["y"] - 0.15 and y1 <= e["y"] + e["d"] + 0.15)

    for f in plan_in.get("fixtures") or []:
        if not isinstance(f, dict) or f.get("type") not in FIXTURE_TYPES:
            continue
        box = _box(f.get("box_2d"))
        if not box:
            continue
        fx: dict[str, Any] = {"type": f["type"], "box": [round(v, 4) for v in box]}
        room_id = rid(f.get("room"))
        if room_id:
            fx["room"] = room_id
        if scale:
            # (no room given: it moves with the only room it fits in, or else the one it is drawn in or nearest to)
            if room_id:
                home = by_id[room_id]
            else:
                holds = [e for _, e in drawn if fits(box, e)]
                home = holds[0] if len(holds) == 1 else min(drawn, key=lambda d: _apart(box, d[0]))[1]
            placed.append((fx, home, moved(box, home)))
        fixtures.append(fx)
        if len(fixtures) >= 60:
            break
    if scale:
        mx, my = scale
        for home in entries:
            mine = [(fx, box) for fx, h, box in placed if h is home]
            boxes = [box for _, box in mine]
            if home.get("named"):   # keep its fixtures between the walls it was given, moved together so none lands on another
                _fit_inside(boxes, [(home["x"] + ox) / mx, (home["y"] + oy) / my, home["w"] / mx, home["d"] / my])
            on_image = [box[:] for box in boxes]
            _fit_inside(on_image, [0.0, 0.0, 1.0, 1.0])   # (together again, for the same reason)
            for (fx, box), shown in zip(mine, on_image):
                fx["box"] = [round(v, 4) for v in shown]
                fx.update(x=round(box[0] * mx - ox, 3), y=round(box[1] * my - oy, 3),
                          width=round((box[2] - box[0]) * mx, 3), depth=round((box[3] - box[1]) * my, 3))
    if fixtures:
        plan["fixtures"] = fixtures
    plan = tidy(plan)   # (after the fixtures, so they move with the rooms)

    seen: dict[int, dict[str, Any]] = {}
    for p in raw.get("photos") or []:
        try:
            i = int(p["photo_index"])
        except (KeyError, TypeError, ValueError):
            continue
        if 0 <= i < len(photo_ids) and i not in seen:
            seen[i] = p

    matches = []
    for i, photo_id in enumerate(photo_ids):
        p = seen.get(i, {})
        room = rid(p.get("room_name"))
        candidates = [c for c in (rid(n) for n in p.get("candidate_rooms") or []) if c]
        confident = bool(p.get("confident")) and room is not None
        m: dict[str, Any] = {"photoId": photo_id, "roomId": room, "confident": confident}
        if not confident:
            if room and room not in candidates:
                candidates.insert(0, room)
            if candidates:
                m["candidates"] = list(dict.fromkeys(candidates))
            m["reason"] = (p.get("reason") or "").strip() or (
                "This doesn't look like a room in this property." if p and not p.get("room_name")
                else "We couldn't tell which room this is."
            )
        matches.append(m)
    return {"plan": plan, "matches": matches}


def provider() -> str | None:
    """'gemini', 'claude', or None when no key is set."""
    forced = os.environ.get("MATCH_PROVIDER", "").strip().lower()
    if forced in ("gemini", "claude"):
        return forced
    if os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"):
        return "gemini"
    if os.environ.get("ANTHROPIC_API_KEY"):
        return "claude"
    return None


def match_photos(plan_bytes: bytes, plan_mime: str, photos: list[tuple[str, bytes]]) -> dict[str, Any]:
    """photos: [(photoId, jpeg thumbnail bytes)] → {"plan": ..., "matches": [...]}"""
    which = provider()
    if which == "gemini":
        return match_photos_gemini(plan_bytes, plan_mime, photos)
    if which == "claude":
        return match_photos_claude(plan_bytes, plan_mime, photos)
    # This used to become an opaque 502 in the API, which made a missing Modal
    # secret look exactly like an upload problem.
    raise VisionProviderError("AI analysis is not configured. Please try again later.")


def _provider_error(error: Exception) -> VisionProviderError | None:
    """Translate common provider failures without exposing credentials or internals."""
    text = f"{type(error).__name__}: {error}".lower()
    if "429" in text or "resource_exhausted" in text:
        return VisionProviderError("The AI is busy right now. Please wait a minute and try again.")
    if any(value in text for value in ("timeout", "timed out", "deadline")):
        return VisionProviderError("The AI took too long to answer. Please try again with fewer photos.")
    if any(value in text for value in ("401", "403", "unauthenticated", "permission_denied", "api key")):
        return VisionProviderError("AI analysis is temporarily unavailable. Please try again later.")
    if "404" in text and "model" in text:
        return VisionProviderError("The configured AI model is unavailable. Please try again later.")
    return None


def _gemini_schema() -> dict[str, Any]:
    """The tool's JSON schema, with room_name as a plain string ('' = not a room here)."""
    schema = copy.deepcopy(TOOL["input_schema"])
    room_name = schema["properties"]["photos"]["items"]["properties"]["room_name"]
    room_name["type"] = "string"
    room_name["description"] = "Best guess, exactly as in plan.rooms; empty string if not a room in this property"
    return schema


def match_photos_gemini(plan_bytes: bytes, plan_mime: str, photos: list[tuple[str, bytes]], client: Any = None) -> dict[str, Any]:
    from google import genai
    from google.genai import types

    # Give up after 140 s (Modal web requests are cut at 150 s) and don't retry: the library's default
    # retries quietly with long back-offs, which looked like a 4-minute hang.
    client = client or genai.Client(  # reads GEMINI_API_KEY (or GOOGLE_API_KEY)
        http_options=types.HttpOptions(timeout=140_000, retry_options=types.HttpRetryOptions(attempts=1)),
    )

    def build_parts(per_part_resolution: bool) -> list[Any]:
        # The plan needs detail (small dimension labels); the photos only need "which room is this",
        # so they go at low resolution, which makes the request several times faster.
        res = (lambda level: {"media_resolution": {"level": level}}) if per_part_resolution else (lambda level: {})
        out: list[Any] = [types.Part.from_text(text="Floor plan:"),
                          types.Part.from_bytes(data=plan_bytes, mime_type=plan_mime, **res("MEDIA_RESOLUTION_HIGH"))]
        for i, (_, data) in enumerate(photos):
            out.append(types.Part.from_text(text=f"Photo {i}:"))
            out.append(types.Part.from_bytes(data=data, mime_type="image/jpeg", **res("MEDIA_RESOLUTION_LOW")))
        out.append(types.Part.from_text(text=INSTRUCTIONS_JSON))
        return out

    def config(per_part_resolution: bool, thinking: bool = True) -> Any:
        return types.GenerateContentConfig(
            response_mime_type="application/json",
            response_json_schema=_gemini_schema(),
            temperature=0,
            max_output_tokens=16000,
            # Reading a plan and sorting photos doesn't need deep reasoning.
            thinking_config=types.ThinkingConfig(thinking_level=os.environ.get("GEMINI_THINKING", "LOW").upper()) if thinking else None,
            # Fallback when the API won't take per-image resolution: everything at medium.
            media_resolution=None if per_part_resolution else "MEDIA_RESOLUTION_MEDIUM",
        )

    def call(per_part_resolution: bool) -> Any:
        try:
            return client.models.generate_content(
                model=os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL),
                contents=build_parts(per_part_resolution),
                config=config(per_part_resolution),
            )
        except Exception as e:  # a model that doesn't take this thinking level: use its default instead
            if "400" in str(e) and "thinking" in str(e).lower():
                return client.models.generate_content(
                    model=os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL),
                    contents=build_parts(per_part_resolution),
                    config=config(per_part_resolution, thinking=False),
                )
            raise

    started = time.monotonic()
    try:
        try:
            response = call(per_part_resolution=True)
        except Exception as e:  # older API versions reject per-image resolution with a 400
            if "400" in str(e) and "resolution" in str(e).lower():
                response = call(per_part_resolution=False)
            else:
                raise
    except Exception as e:
        friendly = _provider_error(e)
        if friendly:
            raise friendly from e
        raise
    print(f"Gemini matched {len(photos)} photos in {time.monotonic() - started:.1f}s", flush=True)  # shows in Modal logs
    try:
        raw = json.loads(response.text or "")
    except json.JSONDecodeError as e:
        raise ValueError("The vision model didn't return a layout. Please try again.") from e
    if not isinstance(raw, dict):
        raise ValueError("The vision model didn't return a layout. Please try again.")
    return normalize(raw, [pid for pid, _ in photos])


def match_photos_claude(plan_bytes: bytes, plan_mime: str, photos: list[tuple[str, bytes]], client: Any = None) -> dict[str, Any]:
    import anthropic

    client = client or anthropic.Anthropic()  # reads ANTHROPIC_API_KEY
    b64 = lambda b: base64.standard_b64encode(b).decode()  # noqa: E731

    plan_block = (
        {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": b64(plan_bytes)}}
        if plan_mime == "application/pdf"
        else {"type": "image", "source": {"type": "base64", "media_type": plan_mime, "data": b64(plan_bytes)}}
    )
    content: list[dict[str, Any]] = [{"type": "text", "text": "Floor plan:"}, plan_block]
    for i, (_, data) in enumerate(photos):
        content.append({"type": "text", "text": f"Photo {i}:"})
        content.append({"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b64(data)}})
    content.append({"type": "text", "text": INSTRUCTIONS})

    try:
        response = client.messages.create(
            model=os.environ.get("ANTHROPIC_MODEL", DEFAULT_MODEL),
            max_tokens=8000,
            tools=[TOOL],
            tool_choice={"type": "tool", "name": TOOL["name"]},
            messages=[{"role": "user", "content": content}],
        )
    except Exception as e:
        friendly = _provider_error(e)
        if friendly:
            raise friendly from e
        raise
    tool_input = next((b.input for b in response.content if getattr(b, "type", "") == "tool_use"), None)
    if not isinstance(tool_input, dict):
        raise ValueError("The vision model didn't return a layout. Please try again.")
    return normalize(tool_input, [pid for pid, _ in photos])


# ---------------------------------------------------------------------------
# Offline stand-in, used by local.py when no AI key is set.
DEMO_PLAN = {
    "width": 10, "depth": 7,
    "rooms": [
        {"id": "living", "name": "Living room", "x": 0, "y": 0, "width": 6, "depth": 4},
        {"id": "kitchen", "name": "Kitchen", "x": 6, "y": 0, "width": 4, "depth": 4},
        {"id": "bed1", "name": "Bedroom 1", "x": 0, "y": 4, "width": 5, "depth": 3},
        {"id": "bath", "name": "Bathroom", "x": 5, "y": 4, "width": 2, "depth": 3},
        {"id": "bed2", "name": "Bedroom 2", "x": 7, "y": 4, "width": 3, "depth": 3},
    ],
}


def demo_match(plan_bytes: bytes, plan_mime: str, photos: list[tuple[str, bytes]]) -> dict[str, Any]:
    ids = [r["id"] for r in DEMO_PLAN["rooms"]]
    matches = [{"photoId": pid, "roomId": ids[i % len(ids)], "confident": True} for i, (pid, _) in enumerate(photos)]
    if len(matches) >= 2:
        matches[-1].update(confident=False, roomId="bed2", candidates=["bed2", "bed1"],
                           reason="It looks like a bedroom, but it could be either one.")
    return {"plan": DEMO_PLAN, "matches": matches, "demo": True}
