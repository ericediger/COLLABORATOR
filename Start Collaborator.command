#!/bin/sh
cd -- "$(dirname -- "$0")" || exit 1
if [ -x "./runtime/node" ]; then
  exec ./runtime/node scripts/launch.js
fi
if command -v node >/dev/null 2>&1; then
  exec node scripts/launch.js
fi
echo "Node.js 22.16 or newer is needed. Use the portable package with its included runtime."
read -r unused
