# Create a local review from the command line

Use the standalone `potty` CLI to prepare and inspect a review without
starting a terminal, running project commands or uploading files. You can
send a `.potty` file through an approved channel or open it in a trusted
Potty workspace. Review its source and contents before sharing or running it.

## Run from source

With Node 26.15.1 and a trusted checkout of this version of Potty, the
three review commands work directly from source. They need no workspace
install, build or global launcher. From the Potty root, run

```sh
potty_cli="$PWD/apps/cli/src/potty.ts"
demo="$(mktemp -d)"
cd "$demo"
node "$potty_cli" review init example
node "$potty_cli" review pack example counter.potty
node "$potty_cli" review inspect counter.potty --json
```

Keep the absolute path to the CLI when switching to your own project.
Use `node "$potty_cli" review` anywhere this guide uses `potty review`.
The GitHub workflow's action pin selects the packaging code for CI. Use
the checkout containing this guide for the local CLI.

## Try a complete example

If you already ran the source commands above, open `$demo/counter.potty`
as described below. With a [standalone launcher](platform.md), the
equivalent commands in a fresh directory are

```sh
potty review init example
potty review pack example counter.potty
potty review inspect counter.potty
```

Open your [trusted Potty review site](../apps/review/README.md#run-the-sample)
and choose **Open review** if a sample is already open. Choose **Open file**. Select
`counter.potty` and compare the SHA-256 in the review details with the
CLI output. Choose **Start review**. Select **Add one** to change the
guest's SQLite counter, then **Reset** and **Reset environment** to
restore zero. The file on your computer stays unchanged.

The example creates three files.

| File                       | Purpose                                                                          |
| -------------------------- | -------------------------------------------------------------------------------- |
| `example/app.json`         | Selects the offline Node image, 384 MiB of guest memory and the API on port 3000 |
| `example/dist/index.html`  | Displays the counter and sends same-origin requests to `/api/count`              |
| `example/server/index.mjs` | Creates the disposable SQLite database on first startup and serves the API       |

The manifest selects `index.mjs` for editing in the running review. To
change the original example, edit the local files and pack to a new name.
The terminal command `potty ./review` still opens a directory named
`review`.

## Pack an existing application

Prepare a dedicated build directory with [`app.json`](review-artifact.md),
compiled frontend assets including `dist/index.html`, and a self-contained
backend and synthetic seed data in `server/`. See the
[CI build instructions](review-ci.md#start-with-a-standalone-javascript-repository)
for a project with an install step. The CLI uses the same packer as CI.

```sh
potty review pack build-output candidate.potty --json
potty review inspect candidate.potty --json
```

Use regular files with no symlinks or extra hard links. The packed file
can contain up to 4,096 entries and 64 MiB in total. Every eligible file
under `dist/` or `server/` goes into the artifact. There is no ignore-file
filter or secret scan. Keep personal files, production data, credentials
and host dependency caches out of both trees.

Use an existing, writable parent without symlink components. `init` needs a
new directory and `pack` needs a new filename ending in `.potty` outside
the two input trees. Both refuse to overwrite existing files. If a
write fails, inspect the destination for partial output before retrying
with a new name. `inspect` accepts a raw review file with any extension.

## Read the output

`potty review --help` lists the commands. Add `--json` to any command for
one JSON object on stdout. Help returns usage and description arrays.
The three file commands share the [ReviewSummary type](../apps/cli/src/review.ts).
At initialization the size and digest describe what packing the unchanged
example will produce. Only `pack` writes an artifact.

| Field                             | Meaning                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `version`, `protocol`             | CLI summary schema version 1 and artifact protocol version                      |
| `sha256`, `bytes`                 | Lowercase SHA-256 and length of the complete binary                             |
| `files`, `editableFiles`          | Number of packaged files and selected editable server files                     |
| `runtime`, `memoryMiB`, `network` | Requested guest runtime, memory and offline network mode                        |
| `preview`                         | Default service and layout                                                      |
| `services`                        | Compiled services in dependency order, followed by any development-only service |

Each service reports `name`, `port`, `development` and `health`.
The value `http` means an explicit health path is configured.
The value `listener` means the runtime waits for an HTTP response.
The summary omits executable arguments, request paths, filenames and
application data. On failure the CLI exits 1. In JSON mode stderr contains
`version`, a fixed `error` code and a short `message`. The possible codes
are `usage`, `init`, `pack`, `output` and `inspect`.

Inspection verifies the structure and computes an identity for the bytes.
It cannot establish authorship, safety or browser compatibility. Compare
the digest with a separately trusted value. To test startup in a disposable
runner, use the [offline compatibility probe](review-probe.md).

## Reproduce the checks

From the [development shell](development.md), build the runtime and run
the focused tests. They exercise the emitted CLI and a relocated platform
installation with access restricted to test-owned paths. The portable
fixture uses the current Node executable and placeholder terminal packages
so accidentally requiring a terminal dependency will fail.

```sh
pnpm build:runtime
node --test testbench/review-cli.test.ts
```

For the optional browser check, provide a compatible sandboxed Chromium
through `CHROME` or the installed Playwright shell. The test builds a fresh
site on loopback and opens the CLI artifact through its local file picker.
It checks that starting requires a separate click, the guest can update
and reset the counter, no file is posted to the server and the worker stops.

```sh
pnpm build:sdk
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
POTTY_REVIEW_CLI_BROWSER=1 node --test testbench/review-cli.test.ts
```
