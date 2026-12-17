#!/bin/sh
# Exercise the same signed-release archive pins as docs/portable-runtime.md.
# Do not launch an installed Obsidian or use a personal browser profile.
set -eu
work=$(mktemp -d /tmp/potty-clients.XXXXXX)
trap 'rm -rf "$work"' EXIT
work=$(cd "$work" && pwd -P)
version=$(node --version)
target=$(node -p 'process.platform + "-" + process.arch')
case "$version-$target" in
  v26.15.0-linux-x64) sha=a531f5c08156828506cb0db029ef0ed4c4411482a2961763bcb1408ff2dbc0c0 ;;
  v26.15.0-darwin-arm64) sha=6de622de10ad1bd66a25d6d5d9cef09aafc9b9985a79e83dfa0d52f0c93be406 ;;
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
pnpm bench:package "$work/bundle"
pnpm bench:workspace
node testbench/sdk-smoke.mjs
node testbench/replay-smoke.mjs
