# Optional, shared by the ARM64 terminal examples and the browser Iroh lab.
target:
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  rustOverlay = builtins.fetchTarball {
    url = "https://codeload.github.com/oxalica/rust-overlay/tar.gz/cd348bd66904e06aa4b086710f02488146d47b65";
    sha256 = "19nm0cyicgd8qqj6g8k6v6zgzcpsab0b0xnyk3n0nk3qg3klc7yd";
  };
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { overlays = [ (import rustOverlay) ]; };
  rust = pkgs.rust-bin.stable."1.100.1".minimal.override {
    targets = [ target ];
    extensions = [ "rustfmt" ];
  };
in
{
  inherit pkgs rust;
}
