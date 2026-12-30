# The devenv CLI and tool versions from the locked nixpkgs, for nix-update.yml.
let
  lock = builtins.fromJSON (builtins.readFile ../devenv.lock);
  source = lock.nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
  tools = import ./toolchain.nix { inherit pkgs; };
  # nixpkgs-unstable has no devenv 2.5.0 yet, which devenv.yaml requires. Only the CLI
  # comes from here. Use pkgs.devenv again once the locked nixpkgs has 2.5.0.
  cli = import (builtins.fetchTarball {
    url = "https://releases.nixos.org/nixos/unstable-small/nixos-27.05pre1154732.c0eafb79b26b/nixexprs.tar.zst";
    sha256 = "sha256-kElnHRddINBIOIg7/UJb1/sMRddsDLGJvPcj7HQdxR8=";
  }) { };
in
{
  inherit (cli) devenv;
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
