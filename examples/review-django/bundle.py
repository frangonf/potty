"""Bundle only pure Python sources from the fixed Nix inputs, without running them."""
from pathlib import Path
import py_compile
import sys
import zipfile


output = Path(sys.argv[1])
sources = {}
notices = []
for name, release in zip(("django", "asgiref", "sqlparse"), sys.argv[2:], strict=True):
    root = Path(release)
    library = root / name
    if not library.is_dir():
        library = root / "src" / name
    if not (library / "__init__.py").is_file() or not (root / "LICENSE").is_file():
        raise ValueError(f"Check {name} source and license paths")
    for path in sorted(library.rglob("*.py")):
        if path.is_symlink() or not path.is_file():
            raise ValueError("Expected Python modules only")
        module = path.relative_to(library.parent).as_posix()
        sources[module] = path.read_bytes()
        # zipimport looks beside the source. Keep that source and require
        # CPython to check its hash before accepting the cached bytecode.
        py_compile.compile(
            str(path),
            "compiled.pyc",
            "/tmp/potty-app/modules.zip/" + module,
            doraise=True,
            invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH,
        )
        sources[module + "c"] = Path("compiled.pyc").read_bytes()
    for path in [root / "LICENSE", *sorted(root.glob("LICENSE.*"))]:
        notices.append(f"{name} {path.name}\n" + path.read_text())


with zipfile.ZipFile(output / "modules.zip", "w") as archive:
    for name in sorted(sources):
        info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
        info.external_attr = 0o100644 << 16
        archive.writestr(info, sources[name], compress_type=zipfile.ZIP_DEFLATED)
(output / "notices" / "python.txt").write_text("\n\n".join(notices))
