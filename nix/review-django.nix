# Trust only the locked release inputs. Build the fixture independently of
# the unmodified ARM64 Python image. Do not execute guest code on the host.
let
  target = "aarch64-unknown-linux-musl";
  inherit (import ./rust.nix target) pkgs rust;
  py = pkgs.python3Packages;
  example = ../examples/review-django;
in
assert pkgs.python3.version == "3.14.11";
assert py.django.version == "5.2.20";
assert py.asgiref.version == "3.13.0";
assert py.sqlparse.version == "0.6.1";
pkgs.runCommand "potty-review-django"
  {
    nativeBuildInputs = [
      rust
      pkgs.python3
    ];
  }
  ''
    mkdir -p "$out/notices" sqlparse
    tar -xf ${py.sqlparse.src} --strip-components=1 -C sqlparse
    python3 -ISB ${example + "/bundle.py"} "$out" ${py.django.src} ${py.asgiref.src} sqlparse
    rustc --edition=2024 -D warnings --target ${target} -C linker=rust-lld \
      -C panic=abort -C opt-level=s -C strip=symbols \
      --crate-name capacity ${example + "/capacity.rs"} -o "$out/capacity"
    root="$(rustc --print sysroot)"
    echo "de9524828066f315bfa9d27b399e1df5383326f5bdc1e30403bccbe10547bdd0  $root/lib/rustlib/${target}/lib/self-contained/libc.a" | sha256sum --check
    cp ${../packaging/musl-1.2.5-COPYRIGHT} "$out/notices/musl.txt"
    cp "$root/share/doc/rust/COPYRIGHT-library.html" "$out/notices/rust-copyright.txt"
    for license in MIT Apache-2.0 LLVM-exception Unicode-3.0 BSD-2-Clause; do
      cp "$root/share/doc/rust/licenses/$license.txt" "$out/notices/rust-$license.txt"
    done
    {
      echo "Django ${py.django.version}, asgiref ${py.asgiref.version}, sqlparse ${py.sqlparse.version}"
      rustc --version
      echo "Rust aarch64-unknown-linux-musl, musl 1.2.5"
    } > "$out/notices/versions.txt"
  ''
