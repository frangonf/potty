# Reproducible execution

Private prototype for the `1.0.0-rc.x` reproducible execution workstream in the [roadmap](../../ROADMAP.md).

The [shell filter workflow](../filter.md) extends the comparison and sort
experiments below. Its version 3 cases include a reviewed guest script and
a separate expected file. Running the script requires explicit approval.

For a trusted group, the optional [case exchange](../../services/cases/README.md)
stores the exact reviewed JSON in a private bucket. Access requires a
separate token. A bundle ID alone grants no access. Local review and
replay work without storage.

## Try the prototype

Start the [default workspace](../react-workspace.md#try-it-locally).
The shell opens in `/work`. Create two small test inputs.

```sh
printf 'green\n' > expected.txt
printf 'red\n' > actual.txt
```

1. Select **Bundles… → Compare two files → Review files**. Confirm the
   exact bytes, file names, SHA-256 digests and command. **Load example**
   uses sample data and leaves the project alone.
2. Select **Run in fresh guest**. Expect exit 1. **Download bundle** saves
   the inputs and result as a single JSON file. Keep this file private.
3. In a new tab with the same build, use **Bundles… → Inspect bundle**.
   Review the inputs before selecting **Run again**. Expect **Matched · Exit 1**.
4. As a control, copy `expected.txt` over `actual.txt` in the first
   guest and review those files again. The new comparison should exit 0.

**Sort lines** takes `input.txt` with a final newline and checks the exit
code and output digest. Both recipes accept printable ASCII and LF only.
Each run boots the pinned built-in image without networking, mounts only
the reviewed files read-only, executes fixed BusyBox arguments in `/work`
with `LC_ALL=C`, then stops the guest. Close the dialog to cancel.

The version 1 comparison and version 2 sort formats use compact JSON with
base64 inputs. Validation reconstructs the exact encoding, including the
manifest and its SHA-256 ID. Editing or reformatting the file can invalidate
it. Anyone can construct a valid case. Review all inputs and treat the
recorded result as a claim to test. Downloads include the complete input
bytes and omit terminal text, environment, task output and credentials
outside those files. Keep secrets out of the selected files.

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

The [recipe runner](../../packages/session/src/work-files.ts) uses the
guest's process result directly. It reports signals, timeouts, startup
failures and lost sessions separately from normal exits.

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

Use the [second-developer handoff kit](../reproduction-study.md) to
prepare the exact comparison and passing control used in the Chromium
check. Its separate observation form records recipient setup time, steps
and questions.

Proceed if three fresh guests reproduce exit code 1 from the same saved case
offline. As a control, create a reviewed case with identical files and verify
exit code 0. Record the build, input sizes and elapsed time for each run.
Have a second developer compare the bundle with written steps for the same
case. Continue only if it saves time or setup steps without extra access.
Stop if any invalid case launches, an unselected file is read, the original
guest is required or results vary across identical runs. Use the
[test isolation rules](../testing-safety.md) throughout.
