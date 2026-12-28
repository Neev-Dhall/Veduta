"""How tall a building really is, from the Environment Agency's laser survey of England.

The survey comes as two pictures of the ground at 1 m a pixel: the surface (roofs and all) and the bare ground with
buildings taken off. Their difference inside a building's outline is its height. The outline comes from OpenStreetMap;
without one, the few metres round the address are used. Open data: "Contains public sector information licensed under
the Open Government Licence v3.0", © Environment Agency; map data © OpenStreetMap contributors.

GET /building?lat=..&lng=.. -> {"height": 31.4, "ground": 12.0, "roof": 43.4, "samples": 812, "outline": true}
404 when there's nothing standing there or the place isn't surveyed (outside England)."""

from __future__ import annotations

import io
import json
import logging
import math
import threading
import urllib.parse
import urllib.request
from collections import OrderedDict
from typing import Any, Callable

import numpy as np
from PIL import Image, ImageDraw

log = logging.getLogger("photos-to-3d")

WCS = "https://environment.data.gov.uk/geoservices/datasets/{id}/wcs"
SURFACE = ("9ba4d5ac-d596-445a-9056-dae3ddec0178", "Lidar_Composite_Elevation_LZ_DSM_1m")
GROUND = ("13787b9a-26a4-4775-8523-806d13af58fc", "Lidar_Composite_Elevation_DTM_1m")
OVERPASS = ("https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter")
AGENT = {"User-Agent": "Veduta (https://veduta.uk)"}
Fetch = Callable[[str, "bytes | None", float], bytes]


def _fetch(url: str, body: bytes | None, timeout: float) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, data=body, headers=AGENT), timeout=timeout) as r:
        return r.read(20_000_000)


def to_grid(lat: float, lng: float) -> tuple[float, float]:
    """WGS84 latitude and longitude to British National Grid metres (good to about 5 m, which an outline absorbs)."""
    def cartesian(phi, lam, a, b):
        e2 = 1 - (b * b) / (a * a)
        nu = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
        return nu * math.cos(phi) * math.cos(lam), nu * math.cos(phi) * math.sin(lam), (1 - e2) * nu * math.sin(phi)

    x, y, z = cartesian(math.radians(lat), math.radians(lng), 6378137.0, 6356752.314245)
    s = 20.4894e-6 + 1
    rx, ry, rz = (math.radians(v / 3600) for v in (-0.1502, -0.2470, -0.8421))
    x, y, z = -446.448 + x * s - y * rz + z * ry, 125.157 + x * rz + y * s - z * rx, -542.060 - x * ry + y * rx + z * s
    a, b = 6377563.396, 6356256.909   # Airy 1830
    e2 = 1 - (b * b) / (a * a)
    p, lam = math.hypot(x, y), math.atan2(y, x)
    phi = math.atan2(z, p * (1 - e2))
    for _ in range(8):
        nu = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
        phi = math.atan2(z + e2 * nu * math.sin(phi), p)
    f0, phi0, lam0, n0, e0 = 0.9996012717, math.radians(49), math.radians(-2), -100000.0, 400000.0
    n = (a - b) / (a + b)
    nu, rho = a * f0 / math.sqrt(1 - e2 * math.sin(phi) ** 2), a * f0 * (1 - e2) / (1 - e2 * math.sin(phi) ** 2) ** 1.5
    eta2, d, sp = nu / rho - 1, phi - phi0, phi + phi0
    m = b * f0 * ((1 + n + 1.25 * n**2 + 1.25 * n**3) * d - (3 * n + 3 * n**2 + 2.625 * n**3) * math.sin(d) * math.cos(sp)
                  + (1.875 * n**2 + 1.875 * n**3) * math.sin(2 * d) * math.cos(2 * sp) - 35 / 24 * n**3 * math.sin(3 * d) * math.cos(3 * sp))
    c, si, t = math.cos(phi), math.sin(phi), math.tan(phi)
    dl = lam - lam0
    north = m + n0 + nu / 2 * si * c * dl**2 + nu / 24 * si * c**3 * (5 - t**2 + 9 * eta2) * dl**4 + nu / 720 * si * c**5 * (61 - 58 * t**2 + t**4) * dl**6
    east = e0 + nu * c * dl + nu / 6 * c**3 * (nu / rho - t**2) * dl**3 + nu / 120 * c**5 * (5 - 18 * t**2 + t**4 + 14 * eta2 - 58 * t**2 * eta2) * dl**5
    return east, north


def _inside(x: float, y: float, p: list[tuple[float, float]]) -> bool:
    c = False
    for i in range(len(p)):
        (xi, yi), (xj, yj) = p[i], p[i - 1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            c = not c
    return c


def _reach(x: float, y: float, p: list[tuple[float, float]]) -> float:
    if _inside(x, y, p):
        return 0.0
    best = math.inf
    for i in range(len(p)):
        (ax, ay), (bx, by) = p[i - 1], p[i]
        dx, dy = bx - ax, by - ay
        t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / ((dx * dx + dy * dy) or 1)))
        best = min(best, math.hypot(x - ax - dx * t, y - ay - dy * t))
    return best


def outline(lat: float, lng: float, fetch: Fetch = _fetch) -> list[tuple[float, float]] | None:
    """The building at this spot, or the nearest within 30 m, as grid metres."""
    around = f"(around:35,{lat:.6f},{lng:.6f})"
    body = urllib.parse.urlencode({"data": f'[out:json][timeout:12];(way["building"]{around};relation["building"]{around};);out geom;'}).encode()
    for url in OVERPASS:
        try:
            found = json.loads(fetch(url, body, 14))
            break
        except Exception as e:   # busy or down: try the next one
            log.info("building outline: %s unavailable (%s)", url.split("/")[2], e)
    else:
        return None
    here, best, best_d = to_grid(lat, lng), None, 30.0
    for el in found.get("elements", []):
        rings = [el["geometry"]] if el.get("geometry") else [m["geometry"] for m in el.get("members", []) if m.get("role") == "outer" and m.get("geometry")]
        for ring in rings:
            p = [to_grid(q["lat"], q["lon"]) for q in ring]
            d = _reach(*here, p) if len(p) >= 3 else math.inf
            if d < best_d:
                best, best_d = p, d
    return best


def _tile(which: tuple[str, str], box: tuple[int, int, int, int], fetch: Fetch) -> np.ndarray:
    e0, n0, e1, n1 = box
    q = urllib.parse.urlencode([("service", "WCS"), ("version", "2.0.1"), ("request", "GetCoverage"), ("coverageId", f"{which[0]}__{which[1]}"),
                                ("format", "image/tiff"), ("subset", f"E({e0},{e1})"), ("subset", f"N({n0},{n1})")])
    a = np.asarray(Image.open(io.BytesIO(fetch(f"{WCS.format(id=which[0])}?{q}", None, 20))), dtype=np.float32)
    if a.ndim != 2 or not a.size:
        raise ValueError("unexpected survey picture")
    return np.where((a > -50) & (a < 1500), a, np.nan)   # gaps are huge negative numbers


def measure(lat: float, lng: float, fetch: Fetch = _fetch) -> dict[str, Any] | None:
    e, n = to_grid(lat, lng)
    if not (80_000 < e < 656_000 and 4_000 < n < 665_000):
        return None
    shape = outline(lat, lng, fetch)
    if shape and max(max(x for x, _ in shape) - min(x for x, _ in shape), max(y for _, y in shape) - min(y for _, y in shape)) > 260:
        shape = None   # a whole complex mapped as one: measure round the address instead
    xs, ys = ([x for x, _ in shape], [y for _, y in shape]) if shape else ([e - 6, e + 6], [n - 6, n + 6])
    box = (math.floor(min(xs)) - 8, math.floor(min(ys)) - 8, math.ceil(max(xs)) + 8, math.ceil(max(ys)) + 8)
    top, ground = _tile(SURFACE, box, fetch), _tile(GROUND, box, fetch)
    h, w = min(top.shape[0], ground.shape[0]), min(top.shape[1], ground.shape[1])
    top, ground = top[:h, :w], ground[:h, :w]
    sx, sy = w / (box[2] - box[0]), h / (box[3] - box[1])
    mask = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(mask)
    if shape:
        draw.polygon([((x - box[0]) * sx, (box[3] - y) * sy) for x, y in shape], fill=1)
    else:
        draw.ellipse([(e - 6 - box[0]) * sx, (box[3] - n - 6) * sy, (e + 6 - box[0]) * sx, (box[3] - n + 6) * sy], fill=1)
    rise = (top - ground)[np.asarray(mask, bool)]
    rise = rise[np.isfinite(rise)]
    built = rise[rise > 2.2]   # courtyards and gardens inside the outline aren't roof
    if built.size < 12 or built.size < rise.size * 0.2:
        return None
    # the main roof, not the lift housing or a mast: high up the range, but not its very top
    height = float(np.percentile(built, 88))
    base = float(np.nanmedian(ground))
    return {"height": round(height, 1), "ground": round(base, 1), "roof": round(base + height, 1), "samples": int(built.size), "outline": bool(shape)}


class Heights:
    """Remembers answers, so opening the same flat again doesn't ask the survey again."""

    def __init__(self, fetch: Fetch = _fetch, keep: int = 500):
        self.fetch, self.keep, self.seen, self.lock = fetch, keep, OrderedDict(), threading.Lock()

    def __call__(self, lat: float, lng: float) -> dict[str, Any] | None:
        key = (round(lat, 5), round(lng, 5))
        with self.lock:
            if key in self.seen:
                self.seen.move_to_end(key)
                return self.seen[key]
        found = measure(lat, lng, self.fetch)   # a failure raises, and isn't remembered
        with self.lock:
            self.seen[key] = found
            while len(self.seen) > self.keep:
                self.seen.popitem(last=False)
        return found
