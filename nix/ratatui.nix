let
  inherit (import ./rust.nix "aarch64-unknown-linux-musl") pkgs rust;
in
pkgs.buildEnv {
  name = "potty-ratatui";
  paths = [
    rust
    pkgs.stdenv.cc
  ];
}
