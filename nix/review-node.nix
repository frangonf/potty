# Optional disk for hosts serving precompressed, verified startup packs.
# Change only EROFS layout, never the ARM64 closure or guest software.
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
  base = import ./branch.nix { };
  # Store the most-used executables and libraries without EROFS compression.
  # Their touched pages compress together in the installer's Brotli sidecar.
  hints = pkgs.writeText "review-node-uncompressed" ''
    0 .*/bin/node$
    0 .*/lib(icuuc|icudata|icui18n|stdc[+][+]|LIEF|crypto|ssl)[.]so.*
  '';
in
pkgs.runCommand "potty-review-node"
  {
    nativeBuildInputs = [
      pkgs.erofs-utils
      pkgs.fakeroot
    ];
  }
  ''
    mkdir -p "$out"
    echo "c280d8319fc6493391fe24746dd068c1efba97c24e240d3c22381762e4187ff3  ${base}/base.erofs" | sha256sum --check
    cp ${base}/node-closure.txt "$out/"
    fakeroot sh -euc '
      fsck.erofs --extract=root --preserve ${base}/base.erofs
      mkfs.erofs --quiet --workers=2 -b4096 -zzstd,level=9 -C16384 \
        --compress-hints=${hints} -L kwroot -T0 --preserve-mtime \
        -U 00000000-0000-0000-0000-000000000000 "$out/base.erofs" root
      fsck.erofs --extract=copy --preserve "$out/base.erofs"
      diff -qr --no-dereference root copy
      # Include symlink metadata, numeric owners, permissions and link counts.
      for tree in root copy; do
        (cd "$tree"; find . -printf "%p %y %U:%G %m %n %T@\n" | sort) > "$tree.list"
      done
      diff -u root.list copy.list
    '
    echo "390966a9200f78c14261eb22bf6ca664d0c962487b98c866dbaff8aaa55f8aee  $out/base.erofs" | sha256sum --check
  ''
