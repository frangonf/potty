# Private audit data for the GTK guest. The packager matches these outputs to
# the *actual* closure after build. A new unmatched store path fails packaging.
{
  arm,
  source,
  alpine,
}:
let
  inherit (arm) lib;
  recipes = with arm; [
    (libwebp.override { tiffSupport = false; })
    librsvg
    pango
    libjpeg
    glib
    freetype
    systemdLibs
    gnutls
    libxpm
    brotli
    libglvnd
    libsm
    cups
    stdenv.cc.cc.stdenv.cc.cc
    libxinerama
    libxkbfile
    gsettings-desktop-schemas
    libxmu
    gtk3
    icu
    harfbuzz
    libpsl
    libdatrie
    zlib
    jwm
    libpng
    libxi
    glibc
    cairo
    ncompress
    avahi
    gmp
    libxau
    pcre2
    xkeyboard-config
    isocodes
    stdenv.cc.cc
    publicsuffix-list
    libxext
    font-util
    graphite2
    wayland
    fribidi
    lzo
    dejavu_fonts
    dav1d
    libxfont_2
    lz4
    giflib
    pixman
    gobject-introspection-unwrapped
    json-glib
    zstd
    libxt
    libxfixes
    libtiff
    libselinux
    libxcrypt
    xvfb
    libdaemon
    libxrender
    libxrandr
    nghttp2
    tinysparql
    dejavu_fonts.minimal
    nettle
    libsoup_3
    lerc
    util-linuxMinimal
    libxdmcp
    xkbcomp
    libx11
    at-spi2-core
    bashNonInteractive
    libidn2.out
    libdeflate
    expat
    libffi
    libthai
    gzip
    libtasn1
    p11-kit
    libice
    libxkbcommon
    dbus
    libxft
    libxml2
    bzip2
    xz
    libxcomposite
    libepoxy
    libxdamage
    sqlite
    dconf
    fontconfig
    gdk-pixbuf
    libxcb
    libevent
    libunistring
    libxcursor
    libfontenc
    libxtst
    openssl
  ];
  license =
    value:
    if value ? operator then
      "(${lib.concatStringsSep " ${value.operator} " (map license value.licenses)})"
    else
      value.spdxId or value.shortName;
  describe = package: {
    derivation = package.drvPath;
    inherit (package) name;
    licenses = map license (lib.toList package.meta.license);
    outputs = map (key: toString package.${key}) package.outputs;
    sources = map toString (
      lib.optional (package ? src && package.src != null) package.src
      ++ (package.srcs or [ ])
      ++ (package.patches or [ ])
      ++ lib.optional (
        package == arm.dejavu_fonts || package == arm.dejavu_fonts.minimal
      ) arm.dejavu_fonts.full-ttf.src
    );
  };
in
builtins.unsafeDiscardStringContext (
  builtins.toJSON {
    nixpkgs = source;
    base = {
      inherit (alpine) url;
      sha256 = alpine.outputHash;
    };
    packages = map describe recipes;
  }
)
