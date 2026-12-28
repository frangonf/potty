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
