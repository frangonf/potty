#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
sh apps/desktop/build.sh --smoke
temp="$(mktemp -d /tmp/potty-window-XXXXXX)"
root="$PWD"
node="$(command -v node)"
cd "$temp"
echo "Window evidence in $temp"
exec env -i HOME="$temp" TMPDIR="$temp" XDG_RUNTIME_DIR="$temp" \
 XDG_CONFIG_HOME="$temp/config" XDG_DATA_HOME="$temp/data" XDG_CACHE_HOME="$temp/cache" \
 PATH=/usr/bin:/bin LANG=C.UTF-8 LIBGL_ALWAYS_SOFTWARE=1 \
 xvfb-run -a dbus-run-session -- "$node" "$root/testbench/desktop-smoke.mjs"
