# Source and notice inputs only. Never run either ARM64 binary.
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  nixpkgs = builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  };
  pkgs = import nixpkgs { };
  arm = import nixpkgs { system = "aarch64-linux"; };
  temporal = arm.temporal_capi;
  rust = arm.rustc.unwrapped;
  # Resolve the same fixed inputs on the build host, without requiring an
  # ARM64 build machine to fetch a patch or an upstream source tarball.
  host = pkgs.rustc.unwrapped;
  # The source release omits the generated COPYRIGHT-library.html. Use
  # the matching upstream ARM64 release for that document only.
  report = pkgs.fetchurl {
    url = "https://static.rust-lang.org/dist/2026-11-27/rustc-1.100.1-aarch64-unknown-linux-gnu.tar.xz";
    hash = "sha256-HBlcZCcE4p2Qj3hOTfaz/ZC8eS+KyKGyIrHfo2yPnkA=";
  };
  data = {
    inherit source;
    node = import ./branch.nix { };
    output = temporal.out;
    inherit (temporal) src version cargoBuildFlags;
    vendor = temporal.cargoDeps;
    compiler = {
      inherit (rust) version;
      inherit (host) src patches;
      sourceUrl = builtins.head host.src.urls;
      inherit report;
      reportUrl = builtins.head report.urls;
      # Record the exact compiler graph without building the compiler.
      wrapper = builtins.unsafeDiscardStringContext arm.rustc.drvPath;
      unwrapped = builtins.unsafeDiscardStringContext rust.drvPath;
    };
    python = "${pkgs.python3}/bin/python3";
    readelf = "${pkgs.binutils}/bin/readelf";
    dump = "${pkgs.erofs-utils}/bin/dump.erofs";
  };
in
assert builtins.elem arm.rustc.drvPath (map (input: input.drvPath) temporal.nativeBuildInputs);
assert rust.version == "1.100.1";
assert toString host.src == toString rust.src;
assert map toString host.patches == map toString rust.patches;
pkgs.writeText "review-rust-index.json" (builtins.toJSON data)
