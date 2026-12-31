# Source and notice inputs for the extra files in both review guest images.
# Every shipped output is matched by its complete store path below.
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  nixpkgs = builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  };
  pkgs = import nixpkgs { };
  arm = import nixpkgs { system = "aarch64-linux"; };
  inherit (pkgs) lib;
  python = arm.python3;
  py = python.pkgs;
  modules = py.requiredPythonModules [
    py.fastapi
    py.uvicorn
  ];
  native =
    with arm;
    [
      nodejs-slim_26
      glibc
      stdenv.cc.cc
      stdenv.cc.cc.stdenv.cc.cc # bootstrap xgcc libgcc
      libidn2.out # the original library behind the bootstrap wrapper
      libunistring
      tzdata
      readline
      mpdecimal
      mailcap
      util-linuxMinimal
      expat
      gdbm
      bzip2
      xz
      ncurses
    ]
    ++ arm.nodejs-slim_26.buildInputs;
  node = import ./branch.nix { };
  fastapi = import ./branch.nix { backend = "fastapi"; };
  readPaths = file: lib.splitString "\n" (builtins.readFile file);
  shipped = readPaths "${node}/node-closure.txt" ++ readPaths "${fastapi}/python-closure.txt";
  strip = output: builtins.unsafeDiscardStringContext (toString output);
  licenseName =
    license:
    if license ? operator then
      "(${lib.concatStringsSep " ${license.operator} " (map licenseName license.licenses)})"
    else
      license.spdxId or license.shortName;
  # zipp's Git tree has no license file. The pinned Nix recipe removes
  # coherent.licensed, which would otherwise fetch one during the build.
  # Keep the matching upstream sdist for its generated notice only.
  zippNotice =
    assert py.zipp.version == "4.1.2";
    pkgs.fetchurl {
      url = "https://files.pythonhosted.org/packages/18/05/ba1458dee0ac485b2a01071c1b88f5199fe878a485df482e10e1ef2205cc/zipp-4.1.2.tar.gz";
      sha256 = "cf474b90b07ea932637e17c6b9479de2b2882900b0d311bdaf4f5c000a15a97f";
    };
  describe = package: {
    noticeInputs = lib.optional (package == py.zipp) (toString zippNotice);
    inherit (package) name;
    licenses = map licenseName (lib.toList package.meta.license);
    outputs = builtins.filter (out: builtins.elem out shipped) (
      map (name: strip package.${name}) package.outputs
    );
    sources = map toString (
      (lib.optional (package ? src && package.src != null) package.src)
      ++ (package.srcs or [ ])
      ++ (package.patches or [ ])
      ++ (lib.optional (package ? cargoDeps && package.cargoDeps != null) package.cargoDeps)
    );
  };
  inventory = builtins.filter (item: item.outputs != [ ]) (map describe (native ++ modules));
  # The only two generated packages are a symlink tree and launcher built
  # directly from branch.nix. Keep their recipe with the application license.
  generated = {
    name = "potty-python";
    licenses = [ "MIT" ];
    outputs = builtins.filter (
      out: builtins.match "/nix/store/[a-z0-9]{32}-potty-(python|fastapi-modules)" out != null
    ) shipped;
    sources = [
      "${./branch.nix}"
      "${../LICENSE}"
    ];
  };
  data = {
    inherit source node fastapi;
    recipes = toString nixpkgs;
    archive = lib.getExe' pkgs.libarchive "bsdtar";
    packages = inventory ++ [ generated ];
  };
in
{
  index = pkgs.writeText "review-index.json" (
    builtins.unsafeDiscardStringContext (builtins.toJSON data)
  );
  sources = pkgs.writeText "review-sources.json" (builtins.toJSON data);
}
