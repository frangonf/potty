# A runnable Markdown example

This standalone experiment previews one text sorting example. It uses
the built [browser guest SDK](../../packages/session/README.md#browser-linux)
and the existing version 2 sort bundle format. It starts no guest when
you open a document. It has no host terminal, gateway or Obsidian adapter.

## Try it locally

Use a trusted checkout, the [development shell](../../docs/development.md)
and a browser with WebAssembly JSPI. From the repository root run

```sh
pnpm build:sdk
node examples/markdown/serve.ts
```

Open the printed loopback address. **Reset** returns to
[queue.md](queue.md). **Open Markdown** previews another file from your
computer. The reader keeps the selected document in this tab, renders
prose as text and ignores link syntax. It never sends your selection
to the server. Use only non-sensitive fixtures.

1. Review the labels, expected output and fixed command. **Run example**
   starts one fresh offline Linux guest. It sorts a read-only
   `/work/input.txt` with BusyBox and `LC_ALL=C`. The expected bytes
   stay outside the guest. Only exit 0 with exact output passes.
2. **Download sort bundle** saves just the input, manifest and recorded
   result after a match. Keep the download private. Reopen it in the
   [offline workspace](../../docs/react-workspace.md#try-it-locally)
   via **Bundles… → Inspect bundle** and choose **Run again**. Expect
   **Matched · Exit 0**. [Other compatible targets](../../docs/targets.md)
   require separate approval.
3. **Cancel** stops a pending run. Opening another file or selecting
   **Reset** discards the previous result. A bad image or interrupted
   run yields an unknown outcome. There is no host fallback.

Press Ctrl+C in the terminal running the reader to stop the server.

## Supported document

Copy [queue.md](queue.md) and keep its structure, including blank lines,
the `Expected output` label and final newline. Use printable ASCII with
LF line endings and at most 8 KiB. A level-one heading can contain up to
80 characters after the marker. Include one paragraph with lines of up
to 120 characters and no backticks.

The only accepted data block is fenced with `potty-sort`. It holds 1–32
labels, one per line. Each starts with a letter or digit and may contain
letters, digits, periods, underscores and hyphens, up to 48 characters.
The second fence, `text`, must contain the same labels sorted in ASCII
order, including any duplicates. The reader checks this before enabling
execution. Changing both blocks consistently creates a new example.
These checks do not authenticate the document's author.

The app supplies the entire argument list. A document cannot select a
program, path, shell script, image or network. The optional copy steps
are generated from validated labels for manual comparison only.

## Compare with copying commands

In a fresh [offline workspace](../../docs/react-workspace.md#try-it-locally),
check that the session is a disposable **Browser guest** in `/work`.
The copy steps replace `input.txt`. Avoid any session with existing work.
Open **Copy steps for a browser guest** in the reader and enter the two
displayed commands in that guest. Compare the three sorted labels with
the expected output. Run `echo $?` immediately after sorting to check
the exit status.

For a human comparison, use the same build and example for both paths.
Time from seeing the instructions to confirming the correct output
and exit. Include review and corrections. Record which method came first,
time, mistakes, browser version and whether a shell was already available.
Record no document contents. Stop on unintended execution, disclosure,
incorrect output or a leaked guest. Keep the scope to this fixture until
a reviewer benefits from the separate run action.

## Automated checks

After the [Chromium setup](../../docs/testing.md), run

```sh
pnpm build:workspace
pnpm exec tsc --project examples/markdown/tsconfig.json
node --test testbench/markdown.test.ts
node testbench/markdown-smoke.ts
```

The smoke checks inspection, invalid and oversized documents, two runs
of the example, a new input, worker termination, cancellation, a changed
guest image and portable replay. It copies only the built-in commands
into a separate disposable browser guest using in-memory text.

`previewMs` measures navigation through the reader heading. `runMs`
measures the Run action through verification, including guest startup.
`shellStartupMs` measures workspace navigation through the first prompt.
`copyMs` measures opening the copy steps, inserting the commands into that
ready guest and checking visible output and exit. All timings include
browser automation overhead. Compare warm and cold cases separately.
These checks cannot establish whether a second developer saves time.
