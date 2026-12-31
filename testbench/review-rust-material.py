"""Synthetic archive checks for the optional Rust evidence collector."""

import io
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
compare_archive = runpy.run_path(ROOT / "packaging/review-rust-material.py")[
    "compare_archive"
]


class CompareSource(unittest.TestCase):
    def test_require_exact_members_and_hard_link_content(self):
        scratch = ROOT / ".potty-dev"
        scratch.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch, prefix="rust-check-") as work:
            archive = Path(work) / "source.tar.gz"
            source = Path(work) / "source"
            source.mkdir()
            (source / "LICENSE").write_bytes(b"fixture")
            (source / "COPYING").write_bytes(b"fixture")
            with tarfile.open(archive, "w:gz") as tar:
                root = tarfile.TarInfo(".")
                root.type = tarfile.DIRTYPE
                tar.addfile(root)
                item = tarfile.TarInfo("./LICENSE")
                item.size = 7
                tar.addfile(item, io.BytesIO(b"fixture"))
                link = tarfile.TarInfo("./COPYING")
                link.type = tarfile.LNKTYPE
                link.linkname = "./LICENSE"
                tar.addfile(link)

            compare_archive(archive, source)
            for name in ["LICENSE", "COPYING"]:
                (source / name).write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError, "differs"):
                    compare_archive(archive, source)
                (source / name).write_bytes(b"fixture")
            (source / "other").touch()
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                compare_archive(archive, source)
            with tarfile.open(archive, "w:gz") as tar:
                tar.addfile(tarfile.TarInfo("../outside"))
            with self.assertRaisesRegex(ValueError, "Unexpected"):
                compare_archive(archive, source)
            self.assertFalse((Path(work) / "outside").exists())


if __name__ == "__main__":
    unittest.main()
