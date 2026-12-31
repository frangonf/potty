# Written setup

Use the trusted local Potty workspace in a clean browser profile. Confirm
**Browser guest**. Stay in the fresh guest's `/work` directory. Do not
run these steps in a host shell. Use a separate timer for each case.

## Failure

1. In the browser guest, enter these commands.

   ```sh
   printf good > expected.txt
   printf bad > actual.txt
   ```

2. Choose **Bundles… → Compare two files → Review files**. Confirm that
   the files contain exactly `good` and `bad` without line feeds, 4 and 3
   bytes respectively. Check the command is
   `/bin/busybox cmp /work/expected.txt /work/actual.txt`.
3. Choose **Run in fresh guest**. Stop timing at the result. Record the
   actual exit or an unknown outcome, time, steps and questions. Expect 1.

## Control

Start in a new tab with a clean browser guest. Use these commands instead.

```sh
printf 'same\n' > expected.txt
cp expected.txt actual.txt
```

Repeat the review and run for this pair. Both files should contain
`same` and one line feed, 5 bytes each. Expect exit 0. Stop on any
unexpected file, command, result or request for access.
