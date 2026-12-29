#!/bin/sh
# Build from a trusted platform-matched deploy. No installation or registration.
set -eu
[ "$#" = 2 ] || { echo 'Usage: package:linux BUNDLE ABSOLUTE_NEW_DIRECTORY' >&2; exit 2; }
[ "$(uname -sm)" = "Linux x86_64" ] || exit 2
case "$2" in /*) ;; *) exit 2;; esac
# Keep the deploy and existing directories untouched. Only the fresh staging
# trees inside this private output get public installation modes.
bundle=$(realpath -e -- "$1")
output=$(realpath -m -- "$2")
case "$output/" in "$bundle/"*) echo 'Bundle and output overlap' >&2; exit 2;; esac
mkdir -m 700 -- "$2"
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-0}"
sh apps/desktop/build.sh
umask 022
name=potty-platform-1.0.0-rc.1-linux-x64
node packaging/platform.mjs "$bundle" "$2/$name"
cd "$2"
# Copies can preserve source modes even with a fixed umask.
find "$name" -type d -exec chmod 00755 {} +
find "$name" -type f -exec chmod 0644 {} +
chmod 0755 "$name/bin/potty" "$name/lib/runtime/node" \
  "$name/lib/apps/cli/potty.mjs" "$name/lib/apps/desktop/dist/potty-window"
(cd "$name" && sha256sum --quiet -c SHA256SUMS)
tar --sort=name --mtime="@$SOURCE_DATE_EPOCH" --owner=0 --group=0 --numeric-owner \
  -czf "$name.tar.gz" "$name"
mkdir -p deb/DEBIAN deb/opt deb/usr/bin deb/usr/share/applications
cp -R "$name" deb/opt/potty
ln -s ../../opt/potty/bin/potty deb/usr/bin/potty
cat > deb/DEBIAN/control <<'CONTROL'
Package: potty-platform
Version: 1.0.0~rc1
Architecture: amd64
Priority: optional
Section: utils
Maintainer: Potty maintainers <maintainers@localhost>
Depends: libc6, libstdc++6, libgtk-3-0 | libgtk-3-0t64, libwebkit2gtk-4.1-0, bash
Suggests: openssh-client
Description: Private Potty terminal workspace candidate
 Standalone local terminal, browser gateway and command line client.
CONTROL
cat > deb/usr/share/applications/potty.desktop <<'ENTRY'
[Desktop Entry]
Type=Application
Name=Potty
Comment=Open a local terminal workspace
Exec=/opt/potty/bin/potty desktop
Icon=utilities-terminal
Categories=System;TerminalEmulator;
Terminal=false
ENTRY
find deb -type d -exec chmod 00755 {} +
chmod 0644 deb/DEBIAN/control deb/usr/share/applications/potty.desktop
find deb -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
dpkg-deb --root-owner-group -Zgzip --build deb "$name.deb"
sha256sum "$name.tar.gz" "$name.deb" > SHA256SUMS
