#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p dist
# Portable Linux builds target the installed WebKit ABI. Keep the compiler
# and pkg-config together when the development shell has no GTK packages.
if ! pkg-config --exists webkit2gtk-4.1 && /usr/bin/pkg-config --exists webkit2gtk-4.1; then
  PATH=/usr/bin:/bin
fi
flags="$(pkg-config --cflags --libs webkit2gtk-4.1)"
case "${1-}" in
  --smoke) output=dist/potty-window-test; set -- -DPOTTY_SMOKE ;;
  '') output=dist/potty-window; set -- ;;
  *) exit 2 ;;
esac
# pkg-config produces individual compiler arguments.
cc -std=c11 -O2 -Wall -Werror "$@" window.c -o "$output" $flags
