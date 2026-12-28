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

In a successful **Headless acceptance** run, download the **potty-repair-demo**
artifact within seven days. The Linux project check publishes just four
files from a synthetic test. Treat artifacts from other branches as
untrusted. Use your own trusted checkout to read and run a reviewed case.

1. Open `failure.json` in **Bundles… → Inspect bundle** and review the
   script, input and expected output. Run it and expect a matched failure
   at line two despite exit zero.
2. Open **Fork to fix** and import `patch.json`. Check the proposed
   replacement, then choose **Verify both scripts**.
3. Compare the downloaded evidence with `evidence.json` and the CLI
   verification above, substituting `patch.json` for `potty-patch.json`.
   Inspect `reduced.json` separately to see just the row that triggered
   the failure. It has a different ID.

Run `pnpm bench:workspace` to repeat the workflow locally. The smoke test
creates the bundle in Node, compares it with a browser-generated example,
imports the CLI case in Chromium, checks the failure, reduces it, rejects
a false fix and verifies the corrected patch. A separate CLI process then
verifies the patch and compares the entire result with Chromium's evidence.
The reported time covers automated import through reproduction in a warm
browser. It excludes user review, initial browser setup and download time.
