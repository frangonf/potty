# The devenv CLI and tool versions from the locked nixpkgs, for nix-update.yml.
let
  lock = builtins.fromJSON (builtins.readFile ../devenv.lock);
  source = lock.nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
  tools = import ./toolchain.nix { inherit pkgs; };
in
{
  inherit (pkgs) devenv;
  versions = {
    node = tools.node.version;
    pnpm = tools.pnpm.version;
    go = pkgs.go_1_26.version;
    devenv = pkgs.devenv.version;
    zizmor = pkgs.zizmor.version;
    gitleaks = pkgs.gitleaks.version;
    actionlint = pkgs.actionlint.version;
  };
}
