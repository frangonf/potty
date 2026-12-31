# Service logs and selected files

## Output inside Linux

The [guest launcher](../packages/session/src/review-output.ts) combines a
service's standard output and standard error as bytes. The foreground
command keeps its session PID and exit status. A reader in the same process
group blocks on a private pipe while idle. Prepared interpreters and ordinary
starts use the same path. Restarting a service ends the previous group and
starts a fresh log.

Each service has two files on the guest's temporary filesystem.
`/tmp/potty-<service>.log` holds up to 64 KiB of new output. When full, it
becomes the previous segment at `/tmp/potty-<service>.log.previous` and a
fresh file takes its place. A single line, partial writes and binary data
all count toward the same byte limit. A fast writer can encounter pipe
backpressure.

`environment.openLog(service, listener)` displays up to 100 lines drawn from
the latest 64 KiB, then follows the filename across rotations and restarts.
Readiness diagnostics use the latest 1 KiB. A byte boundary can split a
multibyte character. A live viewer can miss intermediate segments if a
service rotates faster than the viewer checks for new data. Keep logs out
of trusted status decisions and automatic telemetry. Close a finished
viewer's attachment. A reset retires the viewer with its guest generation.

These limits cover output collected by Potty. Processes in the guest share
a user and can still write their own files, change guest logs and consume
guest resources. The guest filesystem is disposable. No log reaches a
host file through this mechanism.

## Selected files

The [editor](../packages/session/src/review-runtime.ts) operates on paths
listed in the review manifest. The existing path rules reject names starting
with a dash, traversal, hidden files and unsupported characters. Data can
contain arbitrary bytes, including NULs. The total selected file budget is
1 MiB.

Linux resolves the containing directory physically and checks it against
the requested location under the guest project root. Reads use a pinned
file descriptor. Writes stage a complete replacement in the same directory,
copy the permission bits, check the selected file again and rename the
replacement into place.
Regular files with multiple hard links, symbolic links, redirected parents,
directories and FIFOs are refused. This guards against accidental redirection
and replacement during editing. Concurrent guest code still controls the
guest filesystem. Inspect exports as untrusted data.

## Verify

Use the repository toolchain and the local immutable Node guest image.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
POTTY_REVIEW_VM_TEST=1 node --test testbench/review-service-files.test.ts
```

The [synthetic test](../testbench/review-service-files.test.ts) checks
selected paths, byte fidelity, oversize files, sustained output, retained
history, process identity, reader cleanup, restart and snapshot restoration.
