# Optional, independently identified derivative of the pinned FastAPI disk.
# No user files or runtime state enter this build.
let
  source = (builtins.fromJSON (builtins.readFile ../devenv.lock)).nodes.nixpkgs.locked;
  pkgs = import (builtins.fetchTarball {
    inherit (source) url;
    sha256 = source.narHash;
  }) { };
  base = import ./branch.nix { backend = "fastapi"; };
  compile = pkgs.writeText "review-python-cache.py" ''
    import importlib.util
    import os
    from pathlib import Path
    import py_compile
    import stat

    # These are the fixed, read-only Nix packages. Keep CPython's normal
    # source size + mtime checks on their bytecode. Nix fixes the source
    # mtimes, and Potty checks the SHA-256 of every disk range.
    # No global interpreter policy or mutable project files change.
    output = Path("cache.pyc")
    compiled = 0
    for src in Path("root/nix/store").rglob("*.py"):
        if src.is_symlink():
            continue
        cache = Path(importlib.util.cache_from_source(str(src)))
        if cache.parent.is_symlink() or cache.is_symlink() or not cache.exists():
            continue
        header = cache.read_bytes()[:16]
        if (header[:4] != importlib.util.MAGIC_NUMBER
                or header[4:8] != (3).to_bytes(4, "little")
                or header[8:] != importlib.util.source_hash(src.read_bytes())):
            raise RuntimeError(f"Stale bytecode for {src}")
        if src.stat().st_mtime != 1:
            raise RuntimeError(f"Unexpected image timestamp for {src}")
        py_compile.compile(
            str(src), str(output), "/" + src.relative_to("root").as_posix(),
            doraise=True, optimize=0,
            invalidation_mode=py_compile.PycInvalidationMode.TIMESTAMP,
        )
        mode = stat.S_IMODE(cache.stat().st_mode)
        cache.chmod(mode | stat.S_IWUSR)
        cache.write_bytes(output.read_bytes())
        cache.chmod(mode)
        os.utime(cache, (1, 1))
        compiled += 1
    if compiled < 1000:
        raise RuntimeError("Missing ARM64 Python bytecode")
    print(f"Verified and recompiled {compiled} modules")
  '';
in
pkgs.runCommand "potty-review-python"
  {
    nativeBuildInputs = [
      pkgs.erofs-utils
      pkgs.fakeroot
      pkgs.python3
    ];
  }
  ''
    mkdir -p "$out"
    cp ${base}/python-{closure.txt,licenses.json} "$out/"
    fakeroot sh -euc '
      fsck.erofs --extract=root --preserve ${base}/base.erofs
      python3 -ISB ${compile}
      mkfs.erofs --quiet --workers=2 -b4096 -zzstd,level=9 -C65536 -L kwroot -T0 --preserve-mtime \
        --exclude-regex=".*[.]opt-[12][.]pyc$" \
        -U 00000000-0000-0000-0000-000000000000 "$out/base.erofs" root
    '
  ''
