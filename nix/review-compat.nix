# The compatibility guest uses the unchanged Node image. Cross-compile
# only the standalone Go server, using the standard library from our pin.
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
in
pkgs.runCommand "potty-review-compatibility"
  {
    nativeBuildInputs = [ pkgs.go ];
    GOOS = "linux";
    GOARCH = "arm64";
    CGO_ENABLED = "0";
    GOMAXPROCS = "2";
    GOPROXY = "off";
    GOSUMDB = "off";
    GOTOOLCHAIN = "local";
  }
  ''
    export HOME="$TMPDIR"
    mkdir -p "$out/notices"
    go build -trimpath -buildvcs=false -ldflags="-s -w -buildid=" -o "$out/files" ${../examples/review-compat/files.go}
    cp "$(go env GOROOT)/LICENSE" "$out/notices/Go-LICENSE"
    go version > "$out/notices/toolchain.txt"
  ''
