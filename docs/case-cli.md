# Capture an offline CI check

In the [development shell](development.md), prepare a trusted directory
with the three [filter test](filter.md) inputs. Stop writers and review
the files. Use the source checkout's CLI to run the test in the pinned
Linux guest and write a new private JSON file.

```sh
pnpm case capture testbench/fixtures/filter ./failure.json
```

The example intentionally returns 1. Exit 0 means the check passed.
Both outcomes write a bundle. Exit 2 means the command failed. Use
a fresh output path for each run. Never upload an old file after an
error. The script receives the absolute guest input path as its first
argument. The bundled BusyBox provides the tools, without package
installation or network access.

Download the JSON and open **Bundles… → Inspect bundle** in the default
workspace. Check the script and the files before running. A different
result can indicate a nondeterministic script. The ID checks consistency
and does not authenticate the author.

Only publish synthetic inputs or files explicitly cleared for the artifact
audience. The CLI includes the complete script, input and expected output.
It takes no environment snapshot and collects no logs. The command requires
the repository's locked dependencies and Node 26. The portable terminal
package does not include this Linux image.

## Verify a proposal on another machine

Take the original bundle and a [proposed patch](filter.md#propose-a-fix).
Inspect both scripts and the exact input and expected bytes. The preview
prints all contents locally. Verify only trusted cases.

```sh
pnpm case inspect failure.json potty-patch.json
pnpm case verify failure.json potty-patch.json --approve HASH
```

Replace `HASH` with the preview's approval. It binds the exact patch to
the original bundle. Anyone with the patch can compute it. Verification
reruns the original in a clean guest. The process must reproduce the
recorded exit and output digest and fail the check. Otherwise verification
stops before the proposed script can run. A second guest runs the changed
script with the same input. The original expected bytes stay outside
both guests.

The command returns 0 for a passing candidate, 1 for a failing candidate
and 2 for an invalid case, an unexpected baseline or an execution error.
Compare the JSON result with the browser's evidence. It binds the original
bundle, patch bytes, candidate bundle and observed result. A result only
describes this test. It cannot establish authorship or general correctness.

## Recheck a comparison change

Ask for both downloads from the [scripted repair](specs/agent-collaboration.md#try-the-scripted-repair).
Keep the original `potty-bundle.json` and `verified-change.json` unchanged.

```sh
pnpm case inspect potty-bundle.json verified-change.json
pnpm case verify potty-bundle.json verified-change.json --approve HASH
```

Inspection starts no guest. Review the fixed BusyBox `cmp` command, the two
original files and the proposed `actual.txt`. Replace `HASH` with the printed
`approval`. It binds the exact change to the original bundle ID. The CLI
accepts only compact downloads with printable ASCII and LF text. Each pair
of files must fit 64 KiB. File contents never become commands.

Verification must reproduce exit 1 in an offline guest. A second fresh
guest compares the replacement against the original `expected.txt`. Both
mounts are read-only. Check `baselineExitCode`, `exitCode` and `passed` in
the local result. The comparison format discards command output, so its
output digest always covers zero bytes. A false success claim still
returns 1 for a mismatch.
Invalid inputs, an unexpected baseline or an execution error return 2.
This checks byte equality for one case. It cannot authenticate the sender
or establish how the edit was made. Held-out suites apply only to filters.

## Check held-out inputs offline

A script can print the public answer without reading its input. As the
operator, choose extra synthetic examples separately from the proposed
repair. Use a trusted checkout. Keep the suite outside the working tree,
shared artifacts, guest inputs and server directories. Review its contents
locally before selecting it. Never use credentials or personal data.

Use the public inspection above to get the exact bundle ID. Substitute
it for `BUNDLE_ID` in this example for the filter fixture. Save the suite in
a private regular file as compact UTF-8 JSON, exactly as produced by
`JSON.stringify` with no trailing newline.

```text
{"base":"BUNDLE_ID","cases":[{"input":"404   missing\n","expected":"missing\n"},{"input":"201  queued\n","expected":"queued\n"}]}
```

Choose one to four inputs distinct from each other and the public input.
Each script, input and expected output together must fit the
[filter limits](filter.md) of 64 KiB of printable ASCII and LF. The suite
file may be at most 1 MiB. Stop writers and use a trusted directory.
The CLI rejects linked files, duplicate fields and unexpected keys.

Run the source CLI directly in a private terminal. Replace `SUITE` with
the selected file path. Inspect the public files and proposed script
before entering the returned `approval` in place of `HASH`.

```sh
node apps/cli/src/case.ts inspect failure.json potty-patch.json --suite SUITE
node apps/cli/src/case.ts verify failure.json potty-patch.json --suite SUITE --approve HASH
```

Check that the preview says `offline-withheld`. This approval binds the
baseline ID, exact patch and exact suite bytes. The public approval cannot
authorize these checks. Any change requires review again. Keep the approval
and aggregate result local. A digest can let someone test guesses about
small suites. Repeated checks and execution time can reveal information too.

The CLI validates every case before starting any guest. It reproduces
the original failure and runs the public proposal first. Only a public
pass enables the extra checks. Each of up to six sequential disconnected
guests sees a read-only script and a single input. The host compares exact
output bytes and exit status. Expected bytes stay outside every guest.

The result reports the public IDs, approval, `publicPassed` and overall
`passed`. A mismatch returns 1, even if the public example passed. All
checks passing returns 0. A stale approval, changed baseline, invalid
suite or execution error returns 2 with no result. Guest output, private
cases and per-case outcomes stay out of diagnostics. The command writes
no files. The [browser review](#try-the-github-actions-demo) still uses
the original public proof produced without `--suite`.

Run `pnpm build:runtime && node --test testbench/case-suite.test.ts` to
exercise a genuine repair, a hardcoded answer, a changed expectation and
a guest timeout with disposable synthetic data.

## Try the GitHub Actions demo

Download **potty-repair-demo** from a successful **Headless acceptance**
run within seven days. Extract the four JSON files outside the server
directory. Use your own trusted checkout to build the reader. Never run
software from an artifact to inspect it.

```sh
pnpm build:workspace
pnpm demo
```

Open [the repair review](http://127.0.0.1:5173/review.html) directly in a
[compatible browser](react-workspace.md#try-it-locally). This page starts
no shell. You can also reach it from **Bundles…** in an existing offline
workspace. Select `failure.json`, `reduced.json`, `patch.json` and
`evidence.json` together. The files stay in memory in this tab.

1. Review the original and proposed scripts, input and expected output.
   **Show spaces** reveals two spaces before the second label. The smaller
   case keeps that row and its expected result. Expand the IDs and digests
   to compare them with the sender. Anyone can construct consistent claims.
2. Run only trusted, non-sensitive fixtures. **Run original** starts one
   fresh offline guest. Expect exit 0 and a mismatch at line 2. The original
   bundle records only the output digest. The differing bytes come from
   this local run.
3. **Verify both scripts** always reruns the full original. Only a matching
   failure allows a second guest to run the proposal against the same input.
   The browser checks the full original expected bytes outside both guests.
   Expect **Proposal passed. CI evidence matches both runs.** Use
   **Download local evidence** to compare the complete result with
   `evidence.json` or the [CLI check](#verify-a-proposal-on-another-machine)
   using `patch.json`. A script can hardcode the public answer.
4. **Run reduced case** separately after reproducing the original. Expect
   the same mismatch at line 1 in this smaller case. It never replaces
   the full test. **Clear review** cancels a pending check and discards
   this tab's results. No change is applied to your files.

The reader accepts the demo's compact JSON formats and zero-exit
filter mismatches. It checks the [filter limits](filter.md), exact patch,
paired rows and claimed candidate ID before enabling execution. It rejects
unknown files, mismatched guest builds and evidence over 1 KiB. After a
run, different evidence can indicate a stale or fabricated result or
a nondeterministic script. Investigate before accepting the change.
An interrupted run or missing image leaves the outcome unknown.

Run `pnpm bench:workspace` to repeat the workflow in Chromium with the
[testing setup](testing.md). The smoke test compares CLI and browser
evidence and reopens the same four files in a fresh tab. It checks a
false success, a stale baseline, a damaged guest image and cancellation.
To keep just the four synthetic files in a **new** `dist/repair-demo/`
directory, use `POTTY_REPAIR_DEMO=1 pnpm bench:workspace`. The time
printed by the smoke covers automated import through reproduction in a
warm browser. It excludes user review, initial setup and download time.
