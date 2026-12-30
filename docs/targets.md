# Compare a browser run with a local or SSH target

Private prototype for the [distributed execution experiment](specs/distributed-execution.md).
Use trusted machines and disposable data. `potty target` accepts one portable recipe.
It sorts `input.txt` in the C locale and compares the exit code and SHA-256
of standard output with the recorded browser result. The host always invokes
`/usr/bin/sort input.txt` directly. It never interprets a command from a bundle.
The host process has the account's filesystem permissions. No sandbox or
network isolation is provided for host processes.

The optional [Worker verifier](../services/verifier/README.md) handles
shell filters separately. Its client has no target receipt lookup or
duplicate prevention. Repeating an approval can start another billable run.

## Create and review a case

In the [browser workspace](../README.md#quickstart), select **Bundles…**,
**Sort lines** and **Load example**. Alternatively, prepare `/work/input.txt`
and choose **Review files**. Use printable ASCII lines terminated with LF,
up to 64 KiB in total. Check the contents, choose **Run in fresh guest** and
then **Download bundle**. Keep the downloaded file private. It contains
the complete input. **Inspect bundle** and **Run again** repeat the
comparison in a fresh browser guest.

Use a matching CLI. From the repository's [development shell](development.md)
substitute `pnpm potty` for `potty` and give the absolute path to the saved
bundle. The commands below assume an installed CLI.

```sh
potty target inspect potty-bundle.json --local
```

Check the destination, exact input, executable, arguments and expected
result in the JSON preview. The preview prints the input to the terminal.
The `approval` value binds the bundle ID, target name and tool fingerprint.
It is a review aid. Anyone with the bundle and target access can compute it.
Replace `HASH` with that value only after review.

```sh
potty target run potty-bundle.json --local --approve HASH
```

## Repeat on an approved SSH host

The target needs a matching `potty` executable on the remote noninteractive
shell's PATH, `/usr/bin/sort` and a private state directory. Use a known host
key and a trusted account configured for noninteractive authentication.
The client runs `/usr/bin/ssh` with strict host key checking, no SSH config
files and no forwarding. The local SSH agent can authenticate the connection.
The only remote command is `potty target peer`. This is a one-request stdin
protocol for a trusted SSH account. Never expose it as a network service.

```sh
potty target inspect potty-bundle.json --ssh tester@example.invalid
potty target run potty-bundle.json --ssh tester@example.invalid --approve HASH
```

Replace the example destination with the approved host. Inspection sends
a capability probe only. A peer with an incompatible guest build or missing
tool is rejected before sending the inputs. Use the **remote** approval after checking where
the data will go. A run sends the bundle over SSH. Both sides verify the
bundle and the target rechecks its tool fingerprint before execution.

## Results and recovery

A matching run prints `matches: true` in JSON and exits successfully. Compare
`bundleId`, `exitCode` and `outputSha256` across targets. Different local and
remote tool binaries can yield the same result. A mismatch, a rejected
request or an unavailable target produces a nonzero CLI exit. Potty never
switches to another target or copies output into the project.

The CLI prints a run UUID to stderr before submission. Supply `--id UUID`
to choose a fresh lowercase UUID in advance. After a lost reply check the
same account, host and state directory with the original ID.

```sh
potty target status UUID --ssh tester@example.invalid
potty target status UUID --local
```

Use the command for the original destination. `unknown` means the target
reserved the ID but has no final result. An absent record cannot establish
that nothing ran. Investigate before starting another run. A new invocation
without an ID creates a new attempt.

Each target reserves IDs in `$XDG_STATE_HOME/potty/targets.sqlite`, falling
back to `~/.local/state/potty/targets.sqlite`. It stores digests and results
only, refuses duplicate IDs and stops accepting runs at 4,096 records.
The first submission publishes an initialized database using a hard link
in the private state directory. Concurrent submissions of the same ID
can start at most one sort. The filesystem must support hard links.

`status` only reads an existing ledger. If the file is empty, the schema
has changed or SQLite reports damage, investigate the original history
before proceeding. Potty refuses to initialize an existing file or
repair it automatically. Deleting the database or restoring an older copy
can lose replay protection.

The target stages the input in a private temporary directory under its
state root, limits sort to five seconds and 64 KiB of output, then removes
the directory. An interrupted process can leave private staging files
behind.

## Compare all three results offline

Keep the original browser export. Save stdout from each approved `target run`
or from `target status` for the same attempt, using one distinct UUID per
target. These files contain the destination name. Keep them private and
use a matching installed CLI. For example, with the original two IDs
substituted and the same approved account and host as before, retrieve the
two records without submitting another job.

```sh
potty target status LOCAL_UUID --local > local.json
potty target status PEER_UUID --ssh tester@example.invalid > peer.json
potty target compare potty-bundle.json local.json peer.json --expect-ssh tester@example.invalid
```

Only `status --ssh` contacts the peer in this example. The last command
reads three local files. It checks the original recipe, input digests, bundle
ID, target labels, distinct run IDs and finished results. It recomputes
agreement with the browser's recorded exit code and output digest for
each receipt. A mismatch prints `matches: false` and exits nonzero. A
missing, incomplete or inconsistent receipt stops the comparison.
Use the original compact CLI JSON records, one per regular file, up to 4 KiB
each. Keep inspection previews separate.

The comparison omits the SSH destination and input contents. It includes
attempt IDs, input size and digests, so review it before sharing. Only use
records from trusted sources. A consistent set of files cannot establish
who ran the workload or authenticate the recorded tool fingerprints.

## Automated checks

Run `pnpm build:runtime && node --test testbench/targets.test.ts`. These
checks use a local sort process and a second CLI process as the SSH peer.
They race first submissions, look up an unfinished reservation from the
original schema and check that damaged history prevents a second launch.
`pnpm bench:workspace` also exports a real browser sort and checks the
same downloaded bundle with the CLI and a separate local peer process.
It counts workload launches, rejects changed inputs and a missing tool,
drops a launch response and recovers by ID before comparing all three
results. Actual transport, authentication and cross-machine performance require
separate testing with an approved host.
