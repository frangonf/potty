# One reusable ARM64 guest image per runtime, with the same pinned Alpine
# userland. No app files or package installation in the browser.
{
  backend ? "node",
}:
assert builtins.elem backend [
  "node"
  "fastapi"
];
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  nixpkgs = builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  };
  pkgs = import nixpkgs { };
  arm = import nixpkgs { system = "aarch64-linux"; };
  python = arm.python3;
  py = python.pkgs;
  modules = py.requiredPythonModules [
    py.fastapi
    py.uvicorn
  ];
  # Join the ARM64 modules on the build host without running ARM64 code.
  site = pkgs.buildEnv {
    name = "potty-fastapi-modules";
    paths = modules;
    pathsToLink = [ "/${python.sitePackages}" ];
  };
  launcher = pkgs.writeScript "potty-python" ''
    #!/bin/sh
    export PYTHONPATH=${site}/${python.sitePackages}
    exec ${python}/bin/python3 -BsuP "$@"
  '';
  licenses = pkgs.writeText "python-licenses.json" (
    builtins.toJSON (
      map (pkg: {
        inherit (pkg) name;
        licenses = map (license: license.spdxId or license.shortName) (pkgs.lib.toList pkg.meta.license);
      }) modules
    )
  );
  fastapi = backend == "fastapi";
  runtime = if fastapi then launcher else arm.nodejs-slim_26;
  executable = if fastapi then launcher else "${runtime}/bin/node";
  command = if fastapi then "python3" else "node";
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
    closure = pkgs.closureInfo { rootPaths = [ runtime ]; };
  }
  ''
    mkdir -p $out
    # Fakeroot records types by inode. A link made inside can reuse the inode
    # of a deleted file and enter the image as a file without execute access.
    ln -s ${executable} command
    # Fakeroot keeps the guest's root and user file ownership.
    fakeroot sh -euc '
      fsck.erofs --extract=root --preserve ${alpine}
      mkdir -p root/nix/store root/usr/local/bin
      # Nix store optimisation can hard-link identical files. These links
      # are host-local and change the guest inode numbers and read offsets.
      xargs -I{} cp -a --no-preserve=links {} root/nix/store/ < $closure/store-paths
      chown -R 0:0 root/nix
      mv command root/usr/local/bin/${command}
      mkfs.erofs --workers=4 -b4096 -zzstd,level=17 -C65536 -L kwroot -T0 \
        -U 00000000-0000-0000-0000-000000000000 $out/base.erofs root
    '
    cp $closure/store-paths $out/${if fastapi then "python" else "node"}-closure.txt
    ${pkgs.lib.optionalString fastapi "cp ${licenses} $out/python-licenses.json"}
  ''
