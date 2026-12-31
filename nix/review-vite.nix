# The optional developer image has its own lock and digest. Build it from
# the unmodified Node guest without changing either ordinary review image.
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
  tools = import ./toolchain.nix { inherit pkgs; };
  base = import ./branch.nix { };
  modules =
    pkgs.runCommand "potty-vite-modules"
      {
        nativeBuildInputs = [
          tools.node
          tools.pnpm
          pkgs.cacert
        ];
        outputHashMode = "recursive";
        outputHashAlgo = "sha256";
        outputHash = "sha256-jhOk5u12gLQVLyXafuhLwsuXqa89N87NsH1qXXfaH54=";
      }
      ''
        export HOME="$TMPDIR/home"
        mkdir -p "$HOME" $out
        cp ${../examples/review-vite/runtime/package.json} package.json
        cp ${../examples/review-vite/runtime/pnpm-lock.yaml} pnpm-lock.yaml
        cp ${../examples/review-vite/runtime/pnpm-workspace.yaml} pnpm-workspace.yaml
        pnpm install --frozen-lockfile --ignore-scripts --prod
        # Keep only installed packages. No pnpm cache, host paths or bin shims.
        cp -R node_modules/* $out/
        test -x $out/@esbuild/linux-arm64/bin/esbuild
        test -e $out/@rollup/rollup-linux-arm64-gnu/rollup.linux-arm64-gnu.node
      '';
in
pkgs.runCommand "potty-review-vite"
  {
    nativeBuildInputs = [
      pkgs.erofs-utils
      pkgs.fakeroot
      tools.node
    ];
  }
  ''
    mkdir -p $out
    fakeroot sh -euc '
      fsck.erofs --extract=root --preserve ${base}/base.erofs
      mkdir -p root/opt/vite
      cp -a --no-preserve=links ${modules} root/opt/vite/node_modules
      cp ${../examples/review-vite/runtime/serve.mjs} root/opt/vite/serve.mjs
      chown -R 0:0 root/opt
      mkfs.erofs --workers=4 -b4096 -zzstd,level=17 -C65536 -L kwroot -T0 \
        -U 00000000-0000-0000-0000-000000000000 $out/base.erofs root
    '
    cp ${base}/node-closure.txt $out/
  ''
