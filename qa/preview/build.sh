#!/bin/sh
# Copies the walk-through to a folder that stands on its own (for a shared preview page): sh qa/preview/build.sh out
set -e
cd "$(dirname "$0")/../.."
out="$1"; rm -rf "$out"; cp -r public/tour "$out"; cp qa/preview/homes.js "$out/js/homes.js"
rm -rf "$out/exterior/tests" "$out/exterior/index.html" "$out/exterior/README.md" "$out/exterior/.gitignore" "$out/exterior/config.example.js"
python3 - "$out/index.html" <<'PY'
import sys
p = sys.argv[1]; t = open(p).read()
t = t.replace('<!doctype html>', '<!DOCTYPE html>').replace('<link rel="icon" type="image/png" href="/favicon.png">\n', '')
t = t.replace('  <title>House tour</title>', '<title>Veduta walk-through</title>\n<meta name="claude:search" content="Walk through homes in 3D, each built automatically from a floor plan: a Mayfair flat, a two-bed flat, a Victorian terrace, a family house and a studio, or your own plan and photos. Tap the floor plan to walk between rooms, drag to look around. Bright, furnished rooms; a virtual property tour or house viewing.">')
i = t.rindex('<script src="js/shell.js'); j = t.index('</script>', i) + 9
t = t[:j] + '\n<script src="js/homes.js"></script>' + t[j:]
open(p, 'w').write(t)
PY
