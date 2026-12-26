# Reproducible execution

Proposed for 1.1 in the [roadmap](../../ROADMAP.md).

## User workflow

A developer wants to reproduce a failed check after discarding the original
environment. Before the first run, they select its input files and review the
exact arguments. After failure they save those inputs and the observed exit
result. On another supported installation they inspect the saved case, choose
**Run again** and compare the two results.

[Playback](../platform.md#history-and-visible-output) shows recorded frames.
A [job transcript](job-transcripts.md) can retain output. Reproduction starts
a new process from reviewed inputs. Neither existing format describes the
files and arguments needed to run it.

## Smallest experiment

Use the [browser Linux guest](../../packages/session/README.md#browser-linux)
offline with locally provisioned assets. Verify that the pinned guest includes
BusyBox `cmp` and that the worker can write regular files into a fresh `/work`.
Start with two synthetic text files, `expected.txt` and `actual.txt`, whose
contents differ. Run a fixed argument array in the guest.

```json
["/bin/busybox", "cmp", "/work/expected.txt", "/work/actual.txt"]
```

Define a versioned manifest with the guest build and image digests, literal
arguments, working directory, input paths, byte counts, SHA-256 digests and
observed exit code. Keep the exact pre-run bytes alongside it. Proposed limits
for this experiment are 8 KiB of manifest and 64 KiB of input in total.

Use the guest's process result. The current [PTY provider](../../packages/session/src/pty.ts)
reports a generic error for non-exit outcomes. First preserve and test
signals, timeouts, startup failures and lost sessions separately across
the worker boundary. Only a normal exit can match the expected code.

## Trust boundary

Accept only the trusted synthetic fixture and a locally supported build.
Check the manifest against the fixed recipe and verify every file before
launch. Reject unknown versions, extra fields or files, duplicate paths,
links, oversized inputs and mismatches. Hashes check integrity. They cannot
establish trust in a supplied program.

Opening a case only displays its contents. Require explicit approval for each
run. Never execute an imported command on the host or fall back to another
backend. Exclude credentials, environment dumps, shell history, terminal
output and process images. The first experiment allows no arbitrary projects,
network dependencies or live session recovery.

## Decision

Proceed if three fresh guests reproduce exit code 1 from the same saved case
offline. As a control, create a reviewed case with identical files and verify
exit code 0. Record the build, input sizes and elapsed time for each run.
Have a second developer compare the bundle with written steps for the same
case. Continue only if it saves time or setup steps without extra access.
Stop if any invalid case launches, an unselected file is read, the original
guest is required or results vary across identical runs. Use the
[test isolation rules](../testing-safety.md) throughout.
