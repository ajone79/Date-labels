#!/usr/bin/env bash
# Copies the Xmas sheet and Brunch pre-order pages from their private repos into the app
# at build time, so their code never sits in this public repo.
# Usage: scripts/add-private-parts.sh <xmas-kitchen checkout> <Collins-brunch-pre-order checkout>
set -euo pipefail
XMAS="$1"; BRUNCH="$2"; OUT="android/app/src/kitchen/assets/public/parts"
inject() {  # load ../bridge.js first (shared site code, PIN, printer, pass phrase)
  python3 - "$1" <<'PY'
import sys
p = sys.argv[1]; s = open(p, encoding="utf-8").read()
i = s.lower().find("<head>")
if i < 0: sys.exit(f"no <head> in {p}")
if "../bridge.js" not in s:
    s = s[:i + 6] + '<script src="../bridge.js"></script>' + s[i + 6:]
open(p, "w", encoding="utf-8").write(s)
PY
}
mkdir -p "$OUT/xmas" "$OUT/brunch"
cp "$XMAS/index.html" "$OUT/xmas/index.html"
cp "$BRUNCH/index.html" "$BRUNCH/edit.html" "$BRUNCH/common.js" "$OUT/brunch/"
inject "$OUT/xmas/index.html"; inject "$OUT/brunch/index.html"; inject "$OUT/brunch/edit.html"
echo "Added Xmas sheet and Brunch pre-orders"
