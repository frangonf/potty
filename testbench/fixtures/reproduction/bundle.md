# Saved comparison

Use the trusted local Potty workspace in a clean browser profile. Confirm
**Browser guest**. There is no need to enter any shell commands. Use a
separate timer for each case.

## Failure

1. Choose **Bundles… → Inspect bundle** and select `failure.json`.
2. Inspect the files. Check that `expected.txt` and `actual.txt` contain
   exactly `good` and `bad` without line feeds, 4 and 3 bytes respectively.
   Check the command is
   `/bin/busybox cmp /work/expected.txt /work/actual.txt`. Nothing should
   run during inspection.
3. Choose **Run again**. Stop timing at the result. Record the actual exit
   or an unknown outcome, time, steps and questions. Expect **Matched · Exit 1**.

## Control

Start in a new tab with a clean browser guest. Repeat the review with
`control.json`. Both files should contain `same` and one line feed,
5 bytes each. Expect **Matched · Exit 0**. Stop on any unexpected file,
command, result or request for access.
