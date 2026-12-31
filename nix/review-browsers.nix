# The patched Firefox and WebKit binaries require their matching driver.
# Keep these opt-in. The ordinary Chromium checks do not need them.
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
in
[
  pkgs.playwright-driver.components.firefox
  pkgs.playwright-driver.components.webkit
  pkgs.mesa
  pkgs.playwright-driver
]
