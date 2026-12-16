"""Contact sheet per QA case: every frame labelled with room, viewpoint and exposure stats. python3 qa/sheet.py [case ...]"""
import json, sys, glob, os
from PIL import Image, ImageDraw, ImageFont
here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
cases = sys.argv[1:] or sorted(d for d in os.listdir(here) if os.path.isdir(os.path.join(here, d)))
for c in cases:
    r = json.load(open(os.path.join(here, c, "result.json")))
    shots = r["rooms"]; cols = 4; tw, th = 480, 300
    if not shots: continue
    rows = (len(shots) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * (tw + 12) + 12, rows * (th + 44) + 52), "white"); d = ImageDraw.Draw(sheet)
    d.text((12, 14), f"{r['title']}: {r['note']}  |  build {r.get('buildSeconds')}s, {r.get('fps')} fps, {len(r['logs'])} console errors", font=font, fill="black")
    for i, s in enumerate(shots):
        x, y = 12 + (i % cols) * (tw + 12), 52 + (i // cols) * (th + 44)
        d.text((x, y), f"{s['name']} ({s['type']}, {s['pieces']} pcs, {s['photos']} ph) - {s['view']}", font=font, fill="black")
        d.text((x, y + 18), f"mean {s['mean']} p95 {s['p95']} clip {s['clipped']}% crush {s['crushed']}% std {s['std']}", font=font, fill="#666")
        sheet.paste(Image.open(os.path.join(here, c, s["file"])).resize((tw, th)), (x, y + 40))
    sheet.save(os.path.join(here, f"sheet-{c}.jpg"), quality=88)
    print(c, len(shots))
