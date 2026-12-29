# Compare a saved failure with written steps

Use this local, synthetic study for [#148](https://github.com/frangonf/potty/issues/148).
A second developer needs a supported browser and the same trusted Potty
revision. No recipient results are included. Keep this study separate
from the [CI repair review](case-cli.md#try-the-github-actions-demo).

## Prepare the handoff

In a clean checkout, follow the [browser testing setup](testing.md). Use
the development shell and a fresh output directory.

```sh
POTTY_COMPARISON_HANDOFF=1 pnpm bench:workspace
```

Wait for the whole suite to pass. In `dist/comparison-handoff/` you will
find the actual downloaded `failure.json` and `control.json`, two short
guides and a blank `observations.json`. Generation checks both downloads
against the exact synthetic files before writing. It refuses to overwrite
an existing directory.

Keep `automated.json` separate. It records the initial comparison, three
fresh reproductions and the passing control. Each time runs from clicking
the run button to seeing the exit in Chromium, including automation
overhead. These times exclude human setup, review and questions.

## Run the comparison

1. Start the [default local workspace](react-workspace.md#try-it-locally)
   on the recipient's installation. Confirm a fresh offline browser guest.
   Record the recipient's `git rev-parse HEAD` in `recipientRevision`. Leave
   the sender's revision and input sizes intact.
2. Choose which method goes first before showing the guides. Enter
   `manual` or `bundle` in `first`. Alternate the order across participants
   to reduce practice effects. Share only `manual.md` for the written
   method. For the other method share `bundle.md` and the two JSON cases.
   Do not give access to a sender's shell, project, screenshots or saved
   workspace.
3. For each method, time the failure and control separately. Use a
   fresh tab at the guest prompt each time. Start when the developer
   sees that case's instructions and stop at the result. Include review,
   corrections and clarifying questions. Exclude initial app setup, file
   transfer and writing down results. Use the same boundaries throughout.
4. Fill the four rows in place. Record the actual `outcome` as 0, 1 or
   `"unknown"`. Enter positive whole `elapsedMs`, `steps` and the number
   of follow-up `questions`, including zero. Count each submitted command,
   button press, changed recipe and file selection once. Include retries.
   Leave unobserved values as `null`. Record no names, paths, input text,
   question text, credentials or terminal contents.

Stop immediately if reproduction needs a source machine or other hidden
state (`hiddenState`), an invalid case starts (`malformedLaunch`), an
unselected file is read (`unselectedRead`), or the recipient needs extra
access (`extraAccess`). Mark the relevant flag `true`. Otherwise mark
observed flags `false`. A missing value leaves the comparison incomplete.
Use the [testing safety rules](testing-safety.md) throughout.

## Decide with the recipient

Read the observation form locally using the trusted checkout. The reporter
accepts up to 8 KiB of JSON on standard input. You can change indentation
and line endings. The reporter rejects duplicate or added fields and free
text.

```sh
node testbench/reproduction-study.ts < dist/comparison-handoff/observations.json
```

The report shows the four results and the differences between methods.
Both methods must reproduce exit 1 and the control must exit 0. Stop if
the bundle saves neither time nor steps for the failure, or if the
recipient finds no useful advantage. Discuss tradeoffs, including
questions and order effects. A positive comparison supports considering
one explicitly reviewed, sanitized failure. It does not authorize running
or sharing any project. Record the sanitized results, limitations and the
human decision in the issue. Keep raw materials local.
