# Optional host-only tools for a loopback TLS deployment check.
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
in
pkgs.buildEnv {
  name = "potty-review-web";
  paths = [
    pkgs.nginx
    pkgs.openssl.bin
  ];
  pathsToLink = [ "/bin" ];
}
