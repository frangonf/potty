#!/bin/sh
# A native Vite fixture is distinct from the guest's ARM64 installation.
set -eu
cd "$(dirname "$0")/.."
if [ -z "${POTTY_NATIVE_VITE:-}" ]; then
  fixture=$(mktemp -d)
  trap 'rm -rf -- "$fixture"' EXIT
  cp examples/review-vite/runtime/package.json examples/review-vite/runtime/pnpm-lock.yaml "$fixture/"
  sed 's/- arm64/- x64/' examples/review-vite/runtime/pnpm-workspace.yaml > "$fixture/pnpm-workspace.yaml"
  pnpm --dir "$fixture" install --frozen-lockfile --ignore-scripts --prod
  export POTTY_NATIVE_VITE="$fixture/node_modules/vite"
fi
node testbench/connect-vite.ts
node testbench/connect-ws-browser.ts
node testbench/connect-ws-browser.ts --workspace
