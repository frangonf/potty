# A separate X11/GTK disk. Build tools run natively. Xvfb, JWM, both
# GTK clients and their X11 input/framebuffer relay run only in the guest.
{
  pkgs,
  arm,
  source,
  alpine,
}:
let
  inherit (arm)
    glibc
    gtk3
    libx11
    libxtst
    libxdamage
    xvfb
    jwm
    ;
  glib = arm.glib.out;
  xflags = pkgs.lib.concatMapStringsSep " " (path: "-isystem ${path}/include") (
    with arm;
    [
      xorgproto
      libx11.dev
      libxtst
      libxdamage.dev
      libxfixes.dev
      libxi.dev
    ]
  );
  closure = pkgs.closureInfo {
    rootPaths = [
      xvfb
      jwm
      libxtst
      libxdamage
      libx11
      gtk3
      glib
      arm.dejavu_fonts
    ];
  };
  inventory = pkgs.writeText "gtk-inputs.json" (
    import ./graphics-gtk-sources.nix {
      inherit arm source alpine;
    }
  );
  fonts = pkgs.writeText "fonts.conf" ''
    <fontconfig>
      <dir>${arm.dejavu_fonts}/share/fonts/truetype</dir>
      <cachedir>/tmp/font-cache</cachedir>
      <alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>
    </fontconfig>
  '';
  launcher = pkgs.writeScript "palette" ''
    #!/bin/sh
    set -eu
    umask 077
    export HOME=/tmp/user XDG_RUNTIME_DIR=/tmp/user LANG=C.UTF-8 DISPLAY=:49
    export FONTCONFIG_FILE=/etc/gtk-fonts.conf GDK_BACKEND=x11 GDK_GL=disable
    export GTK_CSD=0 GSETTINGS_BACKEND=memory NO_AT_BRIDGE=1 GTK_IM_MODULE=simple
    export GSETTINGS_SCHEMA_DIR=${gtk3}/share/gsettings-schemas/gtk+3-${gtk3.version}/glib-2.0/schemas
    mkdir /tmp/user /tmp/xvfb
    ${xvfb}/bin/Xvfb :49 -noreset -nocursor -nolisten tcp -screen 0 800x450x24 \
      -extension GLX -fbdir /tmp/xvfb -displayfd 3 3>/tmp/xready &
    server=$!
    while [ ! -s /tmp/xready ]; do kill -0 "$server"; sleep 0.04; done
    ${jwm}/bin/jwm -f /etc/jwm.xml &
    manager=$!
    while [ ! -f /tmp/window-manager-ready ]; do kill -0 "$manager"; sleep 0.04; done
    /usr/local/bin/bridge &
    bridge=$!
    /usr/local/bin/colours &
    clients=$!
    # The worker owns a disposable guest. End it on any component exit.
    trap 'kill "$clients" "$bridge" "$manager" "$server" 2>/dev/null || true' EXIT
    wait -n
  '';
in
pkgs.runCommand "potty-graphics-gtk"
  {
    nativeBuildInputs = [
      pkgs.zig
      pkgs.erofs-utils
      pkgs.fakeroot
    ];
    inherit closure;
  }
  ''
    export ZIG_GLOBAL_CACHE_DIR="$TMPDIR/zig" ZIG_LOCAL_CACHE_DIR="$TMPDIR/local"
    cc=(zig cc -target aarch64-linux-gnu -Os -Wall -Wextra -Werror -fPIC -mno-outline-atomics)
    "''${cc[@]}" ${xflags} -c ${../examples/graphics/gtk/bridge.c} -o bridge.o
    "''${cc[@]}" -isystem ${gtk3.dev}/include/gtk-3.0 \
      -isystem ${arm.glib.dev}/include/glib-2.0 -isystem ${glib}/lib/glib-2.0/include \
      -isystem ${arm.cairo.dev}/include/cairo -isystem ${arm.gdk-pixbuf.dev}/include/gdk-pixbuf-2.0 \
      -isystem ${arm.pango.dev}/include/pango-1.0 -isystem ${arm.harfbuzz.dev}/include/harfbuzz \
      -isystem ${arm.at-spi2-core.dev}/include/atk-1.0 -c ${../examples/graphics/gtk/palette.c} -o colours.o
    link() {
      zig ld.lld -pie --gc-sections -s -o "$1" --dynamic-linker ${glibc}/lib/ld-linux-aarch64.so.1 \
        -rpath ${glibc}/lib:${glib}/lib:${gtk3}/lib:${libx11}/lib:${libxdamage}/lib:${libxtst}/lib \
        ${glibc}/lib/Scrt1.o ${glibc}/lib/crti.o "$1.o" "''${@:2}" \
        ${glibc}/lib/libc.so.6 ${glibc}/lib/libm.so.6 ${glibc}/lib/crtn.o
    }
    link bridge -L${libx11}/lib -lX11 -L${libxtst}/lib -lXtst -L${libxdamage}/lib -lXdamage
    link colours -L${gtk3}/lib -lgtk-3 -lgdk-3 -L${glib}/lib -lglib-2.0 -lgobject-2.0
    mkdir -p "$out/notices"
    cp "$closure/store-paths" "$out/gtk-closure.txt"
    cp ${inventory} "$out/gtk-inputs.json"
    cp ${jwm.src}/LICENSE "$out/notices/jwm-LICENSE"
    cp ${arm.dejavu_fonts.full-ttf.src}/LICENSE "$out/notices/dejavu-LICENSE"
    for archive in ${gtk3.src} ${xvfb.src} ${libx11.src} ${libxtst.src} ${libxdamage.src}; do
      project="$(basename "$archive" .tar.xz | cut -d- -f2-)"
      tar xJOf "$archive" "$project/COPYING" > "$out/notices/$project-COPYING"
      test -s "$out/notices/$project-COPYING"
    done
    fakeroot sh -euc '
      fsck.erofs --extract=root --preserve ${alpine}
      mkdir -p root/nix/store root/usr/local/bin
      xargs -I{} cp -a --no-preserve=links {} root/nix/store/ < "$closure/store-paths"
      cp bridge colours root/usr/local/bin/
      cp ${launcher} root/usr/local/bin/palette
      cp ${../examples/graphics/gtk/jwm.xml} root/etc/jwm.xml
      cp ${fonts} root/etc/gtk-fonts.conf
      chown -R 0:0 root/nix root/usr/local/bin root/etc/jwm.xml root/etc/gtk-fonts.conf
      mkfs.erofs --workers=2 -b4096 -zzstd,level=5 -C65536 -L kwroot -T0 \
        -U 00000000-0000-0000-0000-000000000000 "$out/gtk.erofs" root
    '
  ''
