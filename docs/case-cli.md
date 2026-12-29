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
