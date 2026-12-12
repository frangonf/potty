#!/bin/sh
# Build from a trusted platform-matched deploy. No installation or registration.
set -eu
[ "$#" = 2 ] || { echo 'Usage: package:linux BUNDLE ABSOLUTE_NEW_DIRECTORY' >&2; exit 2; }
[ "$(uname -sm)" = "Linux x86_64" ] || exit 2
case "$2" in /*) ;; *) exit 2;; esac
sh apps/desktop/build.sh
mkdir "$2"
name=potty-platform-1.0.0-rc.1-linux-x64
node packaging/platform.mjs "$1" "$2/$name"
cd "$2"
(cd "$name" && sha256sum --quiet -c SHA256SUMS)
tar -czf "$name.tar.gz" "$name"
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
dpkg-deb --root-owner-group -Zgzip --build deb "$name.deb"
sha256sum "$name.tar.gz" "$name.deb" > SHA256SUMS
