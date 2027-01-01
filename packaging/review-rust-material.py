"""Read trusted Cargo TOML and compare the two companion archives, offline."""

import hashlib
import json
from pathlib import Path
import re
import sys
import tarfile
import tomllib


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def compare_archive(archive, source):
    # The Nix store may deduplicate license files into hard links. Compare
    # every member by content, including each link under its own name.
    expected = {"./" + p.relative_to(source).as_posix(): p for p in source.rglob("*")}
    expected["."] = source
    hashes = {}
    with tarfile.open(archive, "r|gz", stream=True) as tar:
        for item in tar:
            path = expected.pop(item.name, None)
            if not path or path.is_symlink():
                raise ValueError("Unexpected archive member")
            if path.is_dir() and item.isdir():
                continue
            if not path.is_file():
                raise ValueError("Expected a regular Nix input")
            if item.islnk():
                actual = hashes.get(item.linkname)
            elif item.isfile() and item.size == path.stat().st_size:
                actual = hashlib.file_digest(tar.extractfile(item), "sha256").hexdigest()
            else:
                raise ValueError("Invalid source member")
            if actual != digest(path):
                raise ValueError("Source archive differs at " + item.name)
            hashes[item.name] = actual
    if expected:
        raise ValueError("Incomplete source archive")


def manifests(src, vendor, packages):
    local = {
        "temporal_rs": ".",
        "temporal_capi": "temporal_capi",
        "timezone_provider": "provider",
        "zoneinfo_rs": "zoneinfo",
    }
    workspace = tomllib.loads((src / "Cargo.toml").read_text())["workspace"]["package"]
    for crate in packages:
        record = {"source": crate["source"]}
        if crate["source"] == "local":
            base = src
            directory = src / local[crate["name"]]
        else:
            base = vendor
            directory = vendor / "source-registry-0" / (crate["name"] + "-" + crate["version"])
            check = json.loads((directory / ".cargo-checksum.json").read_bytes())
            record["checksum"] = check["package"]
        manifest = directory / "Cargo.toml"
        record["manifest"] = manifest.relative_to(base).as_posix()
        pkg = tomllib.loads(manifest.read_text())["package"]
        for key in ["name", "version", "license"]:
            value = pkg[key]
            record[key] = workspace[key] if value == {"workspace": True} else value
        # zoneinfo_rs inherits the workspace license and has no separate
        # license files in this release. Point at the actual root texts.
        if crate["name"] == "zoneinfo_rs" and pkg["license"] == {"workspace": True}:
            record["workspaceNotices"] = True
        yield record


def rust_material(compiler, target):
    source = Path(compiler["src"])
    release = Path(compiler["report"])
    output = target / "notices/rust"
    output.mkdir()
    prefix = "rustc-" + compiler["version"]
    wanted = {
        "git-commit-hash", "version", "COPYRIGHT", "LICENSE-APACHE",
        "LICENSE-MIT", "REUSE.toml", "license-metadata.json", "library/Cargo.lock",
    }
    with tarfile.open(source, "r|gz", stream=True) as tar:
        for item in tar:
            if not item.name.startswith(prefix + "-src/"):
                continue
            name = item.name.removeprefix(prefix + "-src/")
            if name in wanted or re.fullmatch(r"LICENSES/[\w.+-]+\.txt", name):
                wanted.discard(name)
                path = output / name
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(tar.extractfile(item).read())
    if wanted or not (output / "LICENSES/MIT.txt").exists():
        raise ValueError("Incomplete Rust release notices")
    root = prefix + "-aarch64-unknown-linux-gnu/"
    report = root + "rustc/share/doc/rust/COPYRIGHT-library.html"
    selected = {
        report: "COPYRIGHT-library.html.txt",
        root + "git-commit-hash": "report-commit",
    }
    with tarfile.open(release, "r|xz", stream=True) as tar:
        for item in tar:
            if item.name in selected:
                (output / selected.pop(item.name)).write_bytes(tar.extractfile(item).read())
    if selected:
        raise ValueError("Missing Rust Standard Library report")
    return {
        "commit": (output / "git-commit-hash").read_text().strip(),
        "reportCommit": (output / "report-commit").read_text().strip(),
        "sourceSha256": digest(source),
        "reportArchiveSha256": digest(release),
        "reportMember": report,
    }


if __name__ == "__main__":
    data = json.load(sys.stdin)
    target = Path(data["target"])
    src, vendor = [Path(row["input"]) for row in data["inputs"]]
    for row in data["inputs"]:
        compare_archive(Path(data["kit"]) / row["file"], Path(row["input"]))
    lock = (src / "Cargo.lock").read_bytes()
    if lock != (vendor / "Cargo.lock").read_bytes():
        raise ValueError("Workspace and vendor lockfiles differ")
    records = list(manifests(src, vendor, data["packages"]))
    print(json.dumps({
        "lock": tomllib.loads(lock.decode())["package"],
        "manifests": records,
        **rust_material(data["compiler"], target),
    }))
