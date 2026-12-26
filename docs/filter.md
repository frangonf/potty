# Reproduce a shell filter failure

The offline browser workspace includes a small test for scripts that
transform a text file. In **Bundles…**, select **Test a shell filter**,
then **Load example**. Review the files and choose **Run reviewed script**.
The example extracts labels from a status log. Two spaces between fields
make the second label disappear. The script exits zero and the check fails.

Version 3 binds three files, the pinned Linux build, the exact BusyBox
command, the observed exit code and the SHA-256 digest of stdout. It
runs `/bin/busybox sh /work/filter.sh /work/input.txt` with `LC_ALL=C`.
A fresh offline guest gets the script and input read-only. The caller
compares stdout with `expected.txt` byte for byte outside that guest.
Only exit zero with exact output passes. A matched reproduction can
still be a failed check. Standard error is excluded.

Use trusted scripts and disposable files only. A shell script can run
other guest commands and exhaust guest resources. Opening the bundle
only displays the contents. Review before each run. No host files,
credentials or network access are supplied to the guest. The standalone
host and SSH targets accept only the existing sort recipe.

The three files must fit together in 64 KiB of printable ASCII and
line feeds. Stdout and stderr are each limited to 64 KiB. A timeout,
signal or truncated output is an execution error. Downloads include all
three input files. Keep them private.
