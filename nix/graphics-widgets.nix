# The existing Qt disk already contains ARM64 Widgets, glibc, libstdc++
# and the linuxfb plugin. Ship just one separately verified executable.
{
  pkgs,
  arm,
  gui,
  fonts,
  qtbase,
}:
let
  libc = arm.glibc;
  gcc = arm.stdenv.cc.cc.lib;
  zig = pkgs.zig;
in
pkgs.runCommand "potty-graphics-widgets" { nativeBuildInputs = [ zig ]; } ''
  export ZIG_GLOBAL_CACHE_DIR="$TMPDIR/zig"
  export ZIG_LOCAL_CACHE_DIR="$TMPDIR/local"
  mkdir -p $out/notices
  ln -s ${gui}/{studio,qt-closure.txt,qt.erofs} $out/
  cp ${gui}/notices/* $out/notices/
  cp ${zig}/lib/zig/libcxx/LICENSE.TXT $out/notices/libcxx-LICENSE
  for path in ${libc} ${gcc} ${qtbase} ${fonts}; do
    grep -Fxq "$path" ${gui}/qt-closure.txt
  done

  zig c++ -target aarch64-linux-gnu -std=c++20 -Os -fPIC -mno-outline-atomics \
    -Wall -Wextra -Werror -fno-exceptions -fno-rtti -DQT_NO_DEBUG \
    -isystem ${qtbase}/include -isystem ${qtbase}/include/QtWidgets \
    -isystem ${qtbase}/include/QtGui -isystem ${qtbase}/include/QtCore \
    -DFONTS='"${fonts}"' -DPLUGINS='"${qtbase}/lib/qt-6/plugins"' \
    -c ${../examples/graphics/editor.cpp} -o editor.o
  zig ld.lld -pie --gc-sections -s -o "$out/editor" \
    --dynamic-linker ${libc}/lib/ld-linux-aarch64.so.1 \
    -rpath ${qtbase}/lib:${libc}/lib:${gcc}/lib \
    ${libc}/lib/Scrt1.o ${libc}/lib/crti.o editor.o \
    -L${qtbase}/lib -lQt6Widgets -lQt6Gui -lQt6Core \
    -L${gcc}/lib -lstdc++ ${gcc}/lib/libgcc_s.so.1 ${libc}/lib/libc.so.6 ${libc}/lib/crtn.o
''
