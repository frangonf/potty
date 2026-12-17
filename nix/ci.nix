# Use the same nixpkgs snapshot and tool selection as devenv on hosted runners.
{
  withGo ? false,
}:
let
  lock = builtins.fromJSON (builtins.readFile ../devenv.lock);
  source = lock.nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
  tools = import ./toolchain.nix { inherit pkgs; };
in
pkgs.buildEnv {
  name = "potty-headless-checks";
  paths = [
    tools.node
    tools.pnpm
    pkgs.nixfmt
  ]
  ++ pkgs.lib.optional withGo pkgs.go_1_26;
}
