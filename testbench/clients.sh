#!/bin/sh
# Exercise the same signed-release archive pins as docs/portable-runtime.md.
# Do not launch an installed Obsidian or use a personal browser profile.
set -eu
case "$#:${1:-}:${2:-}" in
  0::|1:--artifacts:|2:--artifacts:--desktop) ;;
  *) echo 'Usage: pnpm bench:clients or pnpm bench:artifacts [--desktop]' >&2; exit 2 ;;
esac
work=$(mktemp -d /tmp/potty-clients.XXXXXX)
trap 'rm -rf "$work"' EXIT
work=$(cd "$work" && pwd -P)
version=$(node --version)
target=$(node -p 'process.platform + "-" + process.arch')
case "$version-$target" in
  v26.15.1-linux-x64) sha=1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd ;;
  v26.15.1-darwin-arm64) sha=61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515 ;;
  *) echo "Review the official Node archive pin for $version-$target" >&2; exit 1 ;;
esac
name=node-$version-$target
if [ -n "${POTTY_NODE_ARCHIVE:-}" ]; then
  cp "$POTTY_NODE_ARCHIVE" "$work/node.tar.gz"
else
  curl -fsSL --proto '=https' --retry 2 "https://nodejs.org/dist/$version/$name.tar.gz" -o "$work/node.tar.gz"
fi
(cd "$work" && printf '%s  node.tar.gz\n' "$sha" | shasum -a 256 -c -)
tar -xzf "$work/node.tar.gz" -C "$work" "$name/bin/node" "$name/LICENSE"
pnpm --filter @potty/sidecar deploy --prod --offline "$work/bundle"
mkdir "$work/bundle/runtime"
cp "$work/$name/bin/node" "$work/$name/LICENSE" "$work/bundle/runtime/"
if [ "${1:-}" = --artifacts ]; then
  if [ "${2:-}" = --desktop ]; then
    node testbench/linux-package.ts "$work/bundle"
  else
    node testbench/private-archives.ts "$work/bundle"
  fi
  exit 0
fi
if [ "$target" = linux-x64 ]; then
  node testbench/private-archives.ts "$work/bundle" --temporary
fi
node testbench/handoff-smoke.ts --coverage
pnpm bench:package "$work/bundle"
pnpm bench:workspace
pnpm exec tsc --project examples/markdown/tsconfig.json
node testbench/markdown-smoke.ts
if [ "$target" = linux-x64 ]; then
  node testbench/command-checkpoints.ts > "$work/checkpoints.json"
  node testbench/browser-checkpoints.ts > "$work/browser.json"
  node testbench/checkpoint-summary.ts "$work/checkpoints.json" "$work/browser.json"
fi
node testbench/sdk-smoke.mjs
node testbench/sdk-shell.ts
node testbench/replay-smoke.mjs
node testbench/input-load.ts --smoke
node testbench/soak-matrix.ts --seconds 2 --cycles 1
