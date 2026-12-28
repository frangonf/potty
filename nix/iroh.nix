let
  inherit (import ./rust.nix "wasm32-unknown-unknown") pkgs rust;
in
pkgs.buildEnv {
  name = "potty-iroh";
  paths = [
    rust
    pkgs.stdenv.cc
    pkgs.wasm-bindgen-cli
    # ring needs freestanding headers for WASM. The native wrapper injects libc.
    (pkgs.writeShellScriptBin "potty-wasm-clang" ''exec ${pkgs.clang.cc}/bin/clang "$@"'')
  ];
}
