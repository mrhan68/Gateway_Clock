#!/usr/bin/env bash
# render.sh — render hình D2 trong hinh-ve/ ra .svg + .png (PNG để chèn vào Word).
#   ./render.sh <file.d2> [file2.d2 ...]
#   ./render.sh all            → render mọi *.d2 trong thư mục này
# Cùng tham số với .claude/skills/d2-activity/render.sh (ELK, theme 1, pad 40). PNG xuất trực tiếp
# bằng d2 (không qua Chrome — Chrome headless không chạy được trong sandbox của phiên làm việc).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
D2_BIN="$HOME/.local/bin/d2"; [ -x "$D2_BIN" ] || D2_BIN="$(command -v d2)"

files=("$@")
[ "${1:-}" = "all" ] && files=(*.d2)
fail=0
for src in "${files[@]}"; do
  base="${src%.d2}"
  if "$D2_BIN" --layout elk --theme 1 --pad 40 "$src" "$base.svg" >/dev/null 2>"$base.err" \
     && "$D2_BIN" --layout elk --theme 1 --pad 40 --scale 2 "$src" "$base.png" >/dev/null 2>>"$base.err"; then
    rm -f "$base.err"; echo "✅ $base.svg + .png"
  else
    echo "❌ $src"; cat "$base.err"; fail=1
  fi
done
exit $fail
