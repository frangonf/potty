# Cross-compile the framebuffer lab and SDL library with the locked Zig.
# Optionally include a separate guest disk for a native Qt Quick application.
{
  qt ? false,
  widgets ? false,
  gtk ? false,
}:
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  nixpkgs = builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  };
  pkgs = import nixpkgs { };
  arm = import nixpkgs { system = "aarch64-linux"; };
  inherit (arm.qt6) qtbase qtdeclarative;
  fonts = pkgs.writeText "graphics-fonts.conf" ''
    <?xml version="1.0"?>
    <fontconfig>
      <dir>${arm.dejavu_fonts}/share/fonts/truetype</dir>
      <cachedir>/tmp/fonts</cachedir>
    </fontconfig>
  '';
  launcher = pkgs.writeScript "calculator" ''
    #!/bin/sh
    export LANG=C.UTF-8 QT_FORCE_STDERR_LOGGING=1
    export FONTCONFIG_FILE=${fonts}
    export QT_PLUGIN_PATH=${qtbase}/lib/qt-6/plugins
    export QML_IMPORT_PATH=${qtdeclarative}/lib/qt-6/qml
    export QT_QPA_PLATFORM=linuxfb:fb=/dev/fb0
    export QT_QPA_FB_HIDECURSOR=1
    export QT_QPA_EVDEV_KEYBOARD_PARAMETERS=/dev/input/event0
    export QT_QPA_EVDEV_MOUSE_PARAMETERS=/dev/input/event2:abs:nocompress
    export QT_QUICK_BACKEND=software QSG_RENDER_LOOP=basic
    export QML_DISABLE_DISK_CACHE=1 QML_FORCE_INTERPRETER=1
    exec ${qtdeclarative}/bin/qml /tmp/Calculator.qml
  '';
  alpine = pkgs.fetchurl {
    url = "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/alpine.erofs";
    sha256 = "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc";
  };
  inherit (pkgs) zig sdl3;
  target = "aarch64-linux-musl";
  compiler = pkgs.writeShellScript "guest-cc" ''
    exec ${zig}/bin/zig cc -target ${target} -static "$@"
  '';
  archiver = pkgs.writeShellScript "guest-ar" ''
    exec ${zig}/bin/zig ar "$@"
  '';
  cache = ''
    export ZIG_GLOBAL_CACHE_DIR="$TMPDIR/zig"
    export ZIG_LOCAL_CACHE_DIR="$TMPDIR/local"
  '';
  sdl =
    pkgs.runCommand "potty-sdl-${sdl3.version}"
      {
        nativeBuildInputs = [
          pkgs.cmake
          pkgs.ninja
          zig
        ];
      }
      ''
        ${cache}
        cmake -S ${sdl3.src} -B build -G Ninja \
          -DCMAKE_BUILD_TYPE=MinSizeRel -DCMAKE_SYSTEM_NAME=Linux \
          -DCMAKE_SYSTEM_PROCESSOR=aarch64 -DCMAKE_C_COMPILER=${compiler} -DCMAKE_AR=${archiver} \
          -DSDL_STATIC=ON -DSDL_SHARED=OFF -DSDL_TEST_LIBRARY=OFF \
          -DSDL_UNIX_CONSOLE_BUILD=ON -DSDL_X11=OFF -DSDL_WAYLAND=OFF -DSDL_KMSDRM=OFF \
          -DSDL_GPU=OFF -DSDL_OPENGL=OFF -DSDL_OPENGLES=OFF -DSDL_VULKAN=OFF \
          -DSDL_AUDIO=OFF -DSDL_CAMERA=OFF -DSDL_JOYSTICK=OFF -DSDL_HIDAPI=OFF \
          -DSDL_HAPTIC=OFF -DSDL_SENSOR=OFF -DSDL_DIALOG=OFF -DSDL_TRAY=OFF \
          -DSDL_DBUS=OFF -DSDL_IBUS=OFF -DSDL_LIBUDEV=OFF -DSDL_POWER=OFF
        cmake --build build --parallel 4 --target SDL3-static
        mkdir -p $out
        cp build/libSDL3.a $out/
      '';
  compact = pkgs.runCommand "potty-graphics" { nativeBuildInputs = [ zig ]; } ''
    ${cache}
    mkdir -p $out/notices
    ${compiler} -Os -s -Wall -Wextra -Werror -I${sdl3.src}/include \
      ${../examples/graphics/studio.c} ${sdl}/libSDL3.a -o $out/studio
    cp ${sdl3.src}/LICENSE.txt $out/notices/SDL-${sdl3.version}.txt
    cp ${zig}/lib/zig/libc/musl/COPYRIGHT $out/notices/musl.txt
    # The static link includes Zig's compiler runtime.
    cp ${zig.src}/LICENSE $out/notices/zig.txt
  '';
  gui =
    pkgs.runCommand "potty-graphics-qt"
      {
        nativeBuildInputs = [
          pkgs.erofs-utils
          pkgs.fakeroot
        ];
        closure = pkgs.closureInfo { rootPaths = [ launcher ]; };
      }
      ''
        mkdir -p $out
        cp -R ${compact}/* $out/
        # Fakeroot records types by inode. A link made inside can reuse the inode
        # of a deleted file and enter the image as a file without execute access.
        ln -s ${launcher} calculator
        fakeroot sh -euc '
          fsck.erofs --extract=root --preserve ${alpine}
          mkdir -p root/nix/store root/usr/local/bin
          xargs -I{} cp -a --no-preserve=links {} root/nix/store/ < $closure/store-paths
          chown -R 0:0 root/nix
          mv calculator root/usr/local/bin/calculator
          mkfs.erofs --workers=3 -b4096 -zzstd,level=5 -C65536 -L kwroot -T0 \
            -U 00000000-0000-0000-0000-000000000000 $out/qt.erofs root
        '
        cp $closure/store-paths $out/qt-closure.txt
      '';

in
if gtk then
  import ./graphics-gtk.nix {
    inherit
      pkgs
      arm
      source
      alpine
      ;
  }
else if widgets then
  import ./graphics-widgets.nix {
    inherit
      pkgs
      arm
      gui
      fonts
      qtbase
      ;
  }
else if qt then
  gui
else
  compact
