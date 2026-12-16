#!/bin/sh
cd -- "$(dirname -- "$0")" || exit 1
if [ -x "./runtime/node" ]; then
  exec ./runtime/node scripts/launch.js
fi
exec node scripts/launch.js
