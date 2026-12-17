# Workflow and secret scanners from the same nixpkgs snapshot as devenv.
let
  lock = builtins.fromJSON (builtins.readFile ../devenv.lock);
  source = lock.nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
in
pkgs.buildEnv {
  name = "potty-policy-checks";
  paths = [
    pkgs.actionlint
    pkgs.gitleaks
    pkgs.shellcheck
    pkgs.zizmor
  ];
}
