# Companion to review-sources.nix. Never read or run a PR workload.
{
  releases ? "[]",
}:
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
  vite = import ./review-vite.nix;
  python = import ./review-python.nix;
  hybrid = import ./review-node.nix;
  profile = builtins.fromJSON (builtins.readFile ../packaging/review-vite-profile.json);
  # Inspect the bytes actually installed, including architecture-dependent
  # optional packages. Do not infer this set from host pnpm resolution.
  tree = pkgs.runCommand "potty-review-vite-tree" { nativeBuildInputs = [ pkgs.erofs-utils ]; } ''
    echo '${profile.sha256}  ${vite}/base.erofs' | sha256sum --check
    fsck.erofs --path=/opt/vite --extract="$out" ${vite}/base.erofs
    test -f "$out/serve.mjs"
    test -d "$out/node_modules"
  '';
  npm = builtins.map (
    release:
    assert
      builtins.match "https://registry[.]npmjs[.]org/[@a-z0-9._/-]+/-/[a-z0-9._-]+[.]tgz" release.url
      != null;
    pkgs.fetchurl {
      inherit (release) url;
      hash = release.integrity;
    }
  ) (builtins.fromJSON releases);
  archive = name: version: url: sha256: {
    inherit
      name
      version
      url
      sha256
      ;
    file = pkgs.fetchurl {
      inherit url sha256;
      name =
        if name == "go" then
          "go${version}.src.tar.gz"
        else if name == "golang-x-sys" then
          "golang-x-sys-c0bba94af5f8.zip"
        else
          "${name}-${version}.tar.gz";
    };
  };
  release =
    name: version: upstream:
    archive name version "https://codeload.github.com/${upstream}/tar.gz/refs/tags/v${version}";
  projects = [
    (release "esbuild" "0.28.2" "evanw/esbuild"
      "300162f899361d9f0263065f8728ef9086dcfc1a3d36bcbc4e0abe5de9c58bf8"
    )
    (release "rollup" "4.71.1" "rollup/rollup"
      "e408f9995e52391948742f47555324f85f5faca62641057a6ae91b3c33d90b8e"
    )
    (release "vite" "7.3.8" "vitejs/vite"
      "889a8a2d03fe73aa52f7ab69af3736817fc54fbca0bc27eefdf4f69ec8858bfb"
    )
    (archive "go" "1.26.5" "https://go.dev/dl/go1.26.5.src.tar.gz"
      "495be4bc87176ac567392e5b4116abd98466d33d7b49d41e764ccc6976b2dc42"
    )
    (archive "golang-x-sys" "v0.0.0-20220715151400-c0bba94af5f8"
      "https://proxy.golang.org/golang.org/x/sys/@v/v0.0.0-20220715151400-c0bba94af5f8.zip"
      "3b180937216e93559f16b6076d09baf54a5707378f11b867b6eb914c56b09b91"
    )
  ];
in
{
  index = pkgs.writeText "review-derived-index.json" (
    builtins.toJSON {
      inherit
        vite
        python
        hybrid
        tree
        ;
      base = (import ./review-sources.nix).index;
      archive = pkgs.lib.getExe' pkgs.libarchive "bsdtar";
    }
  );
  sources = pkgs.writeText "review-derived-sources.json" (builtins.toJSON { inherit npm projects; });
}
