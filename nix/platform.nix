# CLI and local web client. Supply the verified extracted platform directory.
{ bundle }:
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
  tools = import ./toolchain.nix { inherit pkgs; };
  lib = builtins.toPath (bundle + "/lib");
  payload = builtins.path {
    path = lib;
    name = "potty-platform";
    filter = path: type: path != lib + "/runtime" && path != lib + "/apps/desktop/dist";
  };
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "potty";
  version = "1.0.0-rc.1";
  src = payload;
  nativeBuildInputs = [
    pkgs.makeWrapper
    pkgs.autoPatchelfHook
  ];
  buildInputs = [ pkgs.stdenv.cc.cc.lib ];
  dontBuild = true;
  installPhase = ''
    mkdir -p "$out/lib" "$out/bin"
    cp -R apps packages node_modules "$out/lib"
    makeWrapper ${tools.node}/bin/node "$out/bin/potty" --add-flags "$out/lib/apps/cli/potty.mjs"
  '';
}
