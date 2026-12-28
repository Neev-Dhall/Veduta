"""Builds the walk-through's surface textures (public/tour/assets/tex) from CC0 Poly Haven scans.

  python3 build_textures.py <folder of scans> <output folder>

The folder holds <name>-col, <name>-nrm and <name>-orm images as unpacked by unpack_assets.mjs. Scans are laid out
as real floors (herringbone and straight boards, each board its own cut of the scan, with fine joints), and fabrics,
timber and plaster are stored neutral so the walk can tint them to the colour seen in a listing's photos.
Every texture repeats without a seam. Sizes in metres are in SIZES (js/surfaces.js uses the same numbers)."""
import glob, os, sys
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates, zoom

SRC, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(11)


def load(name, kind):
    f = sorted(glob.glob(f"{SRC}/{name}-{kind}.*"))
    return np.asarray(Image.open(f[0]).convert("RGB")).astype(np.float32) / 255 if f else None


lin = lambda c: np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
srgb = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.clip(c, 0, None) ** (1 / 2.4) - 0.055)
lum = lambda c: c @ np.array([0.2126, 0.7152, 0.0722], np.float32)
wrapblur = lambda a, s: gaussian_filter(a, (s, s) + (0,) * (a.ndim - 2), mode="wrap")


def save(name, img, q=86):
    Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8)).save(f"{OUT}/{name}.webp", quality=q, method=6, **({"use_sharp_yuv": True}))
    print(f"{name}: {img.shape[1]}x{img.shape[0]}, {os.path.getsize(f'{OUT}/{name}.webp') // 1024} KB")


def normal_from(h, px_m, k=1.0):
    """tangent-space normals from a height map in metres (wrapping)"""
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5 * px_m * k
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5 * px_m * k
    n = np.dstack([-dx, dy, np.ones_like(h)])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return n * 0.5 + 0.5


def noise(n, scale, octaves=4):
    """tiling fractal noise, 0 mean, about +-1"""
    out, amp = np.zeros((n, n), np.float32), 1.0
    sy, sx = scale if isinstance(scale, tuple) else (scale, scale)
    for o in range(octaves):
        cy, cx = max(1, int(sy * 2 ** o)), max(1, int(sx * 2 ** o))
        g = rng.standard_normal((cy, cx)).astype(np.float32)
        g = np.pad(g, ((2, 2), (2, 2)), mode="wrap")
        yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
        out += amp * map_coordinates(g, [yy * cy / n + 2, xx * cx / n + 2], order=3)
        amp *= 0.5
    return out / np.abs(out).max()


# ---------------------------------------------------------------- floors
def boards(name, layout, N, size, plank, target, spread, joint, sheen, contrast=1.0):
    """layout: 'herringbone' (board length a whole number of widths) or 'straight'"""
    broad, fine = lin(load("floor.oak", "col")), lin(load("wall.oak", "col"))
    broad = broad / broad.mean((0, 1)); fl = lum(fine); fl = fl / fl.mean()
    fine_b = fl / wrapblur(fl, 24)
    px = np.arange(N) * size / N
    X, Y = np.meshgrid(px, px)
    w, L = plank
    if layout == "herringbone":
        n = int(round(L / w)); i, j = np.floor(X / w).astype(int), np.floor(Y / w).astype(int)
        k = (i - j) % (2 * n); horiz = k < n; cells = int(round(size / w))
        u = np.where(horiz, k * w + X % w, (2 * n - 1 - k) * w + Y % w); v = np.where(horiz, Y % w, X % w)
        a = np.where(horiz, i - k, i) % cells; b = np.where(horiz, j, j - (2 * n - 1 - k)) % cells
        ident = (a * 7919 + b * 104729 + horiz * 31) % 100003
    else:
        rows = int(round(size / w)); r = np.floor(Y / w).astype(int) % rows
        off = rng.random(rows)[r] * L; per = int(round(size / L))
        q = np.floor((X + off) / L).astype(int); u = (X + off) - q * L; v = Y % w
        ident = (r * 7919 + (q % per) * 104729) % 100003
    ids, inv = np.unique(ident, return_inverse=True); inv = inv.reshape(ident.shape); m = len(ids)
    ru, rv, rt, rh, fl_u = rng.random(m), rng.random(m), rng.standard_normal(m), rng.standard_normal(m), rng.random(m) < 0.5
    uu = np.where(fl_u[inv], L - u, u)
    # broad figure from the plank scan (512 px = 1.2 m), staying inside one of its boards; fine grain from the veneer scan (512 px = 0.5 m)
    band = np.array([0.03, 0.36, 0.70])[(rv * 3).astype(int)][inv] * 1.2
    sx, sy = ((uu + ru[inv] * 1.2) % 1.2) / 1.2 * 512, ((band + v * 2.4 + 0.03) % 1.2) / 1.2 * 512
    col = np.dstack([map_coordinates(broad[..., c], [sy, sx], order=1, mode="wrap") for c in range(3)])
    gx, gy = ((v + rv[inv] * 0.5) % 0.5) / 0.5 * 512, ((uu * 0.8 + ru[inv] * 0.5) % 0.5) / 0.5 * 512   # its grain runs up the picture
    g = map_coordinates(fine_b, [gy, gx], order=1, mode="wrap")
    cl = lum(col); hue = col / cl[..., None]
    tone = (1 + (cl - 1) * 0.55 * contrast) * (1 + (g - 1) * 1.3 * contrast) * (1 + rt[inv] * spread)
    base = lin(np.array(target, np.float32) / 255)
    warm = 1 + rh[inv][..., None] * np.array([0.02, 0.0, -0.035])
    img = base * tone[..., None] * (1 + (hue - 1) * 0.35) * warm
    edge = np.minimum(np.minimum(v, w - v), np.minimum(u, L - u))
    gap = np.clip(1 - edge / joint, 0, 1); bevel = np.clip(1 - edge / 0.0022, 0, 1)
    img *= (1 - 0.62 * gap)[..., None]
    h = -0.0006 * bevel ** 2 + (g - 1) * 0.0006 + (rt[inv] * 0.00005)
    save(name + "-col", srgb(img))
    save(name + "-nrm", normal_from(h, N / size, 0.8), 93)
    rough = np.clip(sheen + (1 - g) * 0.45 + rh[inv] * 0.035 + 0.35 * gap + noise(N, 3) * 0.05, 0.12, 1)
    save(name + "-rgh", np.repeat(zoom(rough, 0.5, order=1)[..., None], 3, 2), 78)


boards("oak-herringbone", "herringbone", 2048, 2.16, (0.09, 0.54), (196, 162, 123), 0.07, 0.0009, 0.36)
boards("oak-boards", "straight", 2048, 2.40, (0.15, 1.2), (193, 158, 119), 0.08, 0.0010, 0.40)
boards("walnut-boards", "straight", 1024, 2.40, (0.12, 1.2), (96, 70, 50), 0.12, 0.0010, 0.34, 1.2)


def slabs(name, N, size, tile, col, bump, rough, joint_w, joint_col, vary, q=84):
    """square tiles with fine joints over a stone picture"""
    px = np.arange(N) * size / N; X, Y = np.meshgrid(px, px)
    i, j = np.floor(X / tile[0]).astype(int), np.floor(Y / tile[1]).astype(int)
    nx, ny = int(round(size / tile[0])), int(round(size / tile[1])); t = (i % nx) * 53 + (j % ny) * 97
    ids, inv = np.unique(t, return_inverse=True); inv = inv.reshape(t.shape)
    dx, dy = rng.integers(0, N, len(ids))[inv], rng.integers(0, N, len(ids))[inv]
    yy, xx = np.mgrid[0:N, 0:N]
    pick = lambda a: a[(yy + dy) % N, (xx + dx) % N]
    c, b, r = pick(col), pick(bump), pick(rough)
    c = c * (1 + rng.standard_normal(len(ids))[inv] * vary)[..., None]
    fx, fy = X % tile[0], Y % tile[1]
    e = np.minimum(np.minimum(fx, tile[0] - fx), np.minimum(fy, tile[1] - fy)); g = np.clip((joint_w / 2 - e) / (joint_w * 0.25) + 0.5, 0, 1)
    c = c * (1 - g[..., None]) + lin(np.array(joint_col, np.float32) / 255) * g[..., None]
    h = b * (1 - g) - 0.0009 * np.clip(1 - e / (joint_w * 0.9), 0, 1)
    save(name + "-col", srgb(c), q); save(name + "-nrm", normal_from(h, N / size), 93)
    save(name + "-rgh", np.repeat(zoom(np.clip(r * (1 - g) + 0.8 * g, 0.06, 1), 0.5, order=1)[..., None], 3, 2), 76)


N = 1024
# travertine: wavy layers of cream and tan with small filled pits
yy = np.linspace(0, 1, N, endpoint=False)[:, None] * np.ones((1, N))
warp = noise(N, (3, 2), 4) * 0.035 + noise(N, (9, 5), 3) * 0.008
line = noise(N, (64, 1), 3)[:, :1].repeat(N, 1)
band = map_coordinates(line, [((yy + warp) % 1) * N, np.zeros((N, N))], order=1, mode="wrap")
band2 = map_coordinates(noise(N, (14, 1), 4)[:, :1].repeat(N, 1), [((yy + warp * 1.4) % 1) * N, np.zeros((N, N))], order=1, mode="wrap")
pits = np.clip(noise(N, (120, 40), 2) - 0.42, 0, 1) * 2.4 * np.clip(band * 1.6 + 0.4, 0, 1)
fine = map_coordinates(noise(N, (260, 1), 2)[:, :1].repeat(N, 1), [((yy + warp * 1.1) % 1) * N, np.zeros((N, N))], order=1, mode="wrap")
streak = noise(N, (150, 8), 3)
t = np.clip(0.48 + band * 0.32 + band2 * 0.5 + fine * 0.20 + streak * 0.30 + noise(N, 5) * 0.12, 0, 1)[..., None]
trav = lin(np.array([240, 232, 217], np.float32) / 255) * (1 - t) + lin(np.array([218, 203, 178], np.float32) / 255) * t
trav = trav * (1 - 0.35 * np.clip(pits, 0, 1))[..., None]
slabs("travertine", N, 2.4, (1.2, 0.6), trav, -0.0002 * pits, 0.20 + 0.25 * np.clip(pits, 0, 1) + noise(N, 6) * 0.04, 0.003, (205, 193, 170), 0.03)
# pale porcelain
cn = noise(N, 4, 5); por = lin(np.array([214, 210, 202], np.float32) / 255) * (1 + 0.06 * cn + 0.03 * noise(N, 40, 2))[..., None]
slabs("porcelain", N, 2.4, (0.6, 0.6), por, noise(N, 60, 2) * 0.00003, 0.26 + 0.05 * cn, 0.003, (176, 172, 164), 0.018)
# grey granite paving for terraces
pl = lum(lin(load("wall.plaster-white", "col"))); pl = zoom(pl / pl.mean(), 2, order=1)
spk = rng.standard_normal((N, N)).astype(np.float32); spk = wrapblur(spk, 0.8); spk /= np.abs(spk).max()
pav = lin(np.array([146, 146, 143], np.float32) / 255) * ((1 + (pl - 1) * 0.5) * (1 + 0.42 * spk))[..., None]
slabs("paving", N, 2.4, (0.6, 0.6), pav, spk * 0.00025, 0.80 + 0.06 * cn, 0.006, (92, 92, 90), 0.05)


# ---------------------------------------------------------------- neutral, tintable surfaces (mean 0.7 linear)
def neutral(name, src, contrast, size, flatten=0, k_n=1.0, rough=True):
    c = lum(lin(load(src, "col"))); h, w = c.shape
    if flatten:
        c = c / wrapblur(c, flatten)
    c = 1 + (c / c.mean() - 1) * contrast
    resize = lambda a: np.asarray(Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).resize((size, size), Image.LANCZOS)).astype(np.float32) / 255
    save(name + "-col", np.repeat(resize(srgb(np.clip(c * 0.7, 0, 1)))[..., None], 3, 2), 84)
    n = load(src, "nrm")
    if n is not None:
        v = n * 2 - 1; v[..., :2] *= k_n; v /= np.linalg.norm(v, axis=2, keepdims=True); save(name + "-nrm", resize(v * 0.5 + 0.5), 93)


neutral("linen", "fabric.linen", 1.5, 512)
neutral("velvet", "fabric.velvet", 1.3, 512)
neutral("boucle", "floor.carpet-wool", 1.2, 512)
neutral("carpet", "floor.carpet-wool", 0.8, 512, k_n=1.3)
neutral("leather", "fabric.leather", 0.8, 512, 60)
neutral("timber", "wall.oak", 1.25, 512)
neutral("timber-dark", "wall.walnut", 1.5, 512)
neutral("plaster", "wall.plaster-white", 0.10, 512, 90, 0.55)
