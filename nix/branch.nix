# One ARM64 guest image for every branch: the pinned Alpine userland plus the
# locked nixpkgs Node. Branch files stay out, so browsers can cache this image.
# The ARM64 closure comes from the binary cache. Nothing is cross-compiled.
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  nixpkgs = builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  };
  pkgs = import nixpkgs { };
  node = (import nixpkgs { system = "aarch64-linux"; }).nodejs-slim_26;
  # Keep the version and digest in step with apps/workspace/src/alpine.ts.
  alpine = pkgs.fetchurl {
    url = "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/alpine.erofs";
    sha256 = "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc";
  };
in
pkgs.runCommand "potty-branch-base"
  {
    nativeBuildInputs = [
      pkgs.erofs-utils
      pkgs.fakeroot
    ];
    closure = pkgs.closureInfo { rootPaths = [ node ]; };
  }
  ''
    mkdir -p $out
    # Fakeroot keeps the guest's root and user file ownership.
    fakeroot sh -euc '
      fsck.erofs --extract=root --preserve ${alpine}
      mkdir -p root/nix/store root/usr/local/bin
      xargs -I{} cp -a {} root/nix/store/ < $closure/store-paths
      chown -R 0:0 root/nix
      ln -s ${node}/bin/node root/usr/local/bin/node
      mkfs.erofs -zzstd,level=17 -C65536 -L kwroot -T0 \
        -U 00000000-0000-0000-0000-000000000000 $out/base.erofs root
    '
    cp $closure/store-paths $out/node-closure.txt
  ''
