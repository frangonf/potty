# Read project jobs from a native client

Use the [v1 fixture](contracts/cli-v1.json) to test a reader without a running
project. Its version identifies this contract. The command output has no
version wrapper. Each entry under `examples.results` or `examples.status`
represents one complete response. `examples.jobs` is one complete array.
Use a new fixture version for incompatible shape or limit changes.

Use a matching standalone Potty CLI on the account that owns the project.
Keep the account, canonical project path, state directory and ID together.
Run only the operation the user selects, with separate arguments, no PTY
and no shell interpolation.

| Operation             | Arguments after `potty`              | Successful stdout                                               |
| --------------------- | ------------------------------------ | --------------------------------------------------------------- |
| Refresh jobs          | `jobs --json --project DIR`          | Array of running tasks and retained outcomes                    |
| Read selected output  | `result JOB_ID --json --project DIR` | One object with `id` and `transcript`                           |
| Check a known receipt | `status RECEIPT_ID --project DIR`    | One object with `id`, `sessionId`, `state` and outcome if known |

Supply an absolute directory. Use lowercase UUIDs in 8-4-4-4-12 form.
These commands never start a manager, attach a terminal or run a task.
Discovery can create private state directories. The account itself may
have permission to perform other operations.

## Reading a response

Require a successful process exit and exactly one UTF-8 JSON value on
stdout. Keep stderr separate. For a bounded reader, cap combined stdout
and stderr at 512 KiB (the reader budget in `limits.responseBytes`) and
set a deadline. Reject malformed or duplicate IDs, wrong echoed IDs,
unknown result fields and partial responses.
Treat timeouts, permission failures and a busy manager as unavailable.
Eight connected peers can occupy every manager connection. A failed
read says nothing about whether a task succeeded.

### Jobs

Allow up to eight running tasks and the latest 32 completions, 40 unique
IDs in total. A missing manager returns `[]`. Interactive shells are
excluded. The optional `potty history` journal is separate. Each row
has an `id`, display `name` and `started` time in Unix milliseconds.
Names can repeat. For portable labels use nonblank Unicode
text up to 64 UTF-16 units without control characters. Validate labels
before display. Some producers can admit C1 controls or split a surrogate
when shortening executable names.

- A row without `ended` has no final outcome or captured output. Its
  `pid` can be null during startup. Ignore additional live-session
  metadata such as terminal dimensions and the executable path.
- A completed row has `ended` in Unix milliseconds and `exitCode`. Read
  exit codes and signals as integers from 0 to 255. A nonzero `signal`
  takes precedence even when `exitCode` is zero. A zero or omitted
  signal indicates no reported signal. A worker failure can
  produce a fallback failure code. Only `captured: true` advertises text.

### Result

Request one captured job by its session ID after selection. A running,
unknown or already evicted ID gives a nonzero exit. A known completion
without output returns `transcript: null`. Eviction during a read can also
return null. The 33rd completion evicts the oldest result even when the
new task has no capture. Manager exit clears all these results.

A transcript contains exactly `text` and a boolean `truncated`. Empty text
is a valid capture. The retained tail has at most 65,536 UTF-16 units.
Only line feed and tab are allowed as control characters. Display text
literally. Output can contain sensitive data. Avoid logs, persistence and
automatic retrieval. See [capture rules](specs/job-transcripts.md).

### Status

Use a receipt ID from a launch that explicitly requested one. The
`sessionId` identifies the job. Receipt records outlive result eviction
and manager exit. An unrecorded receipt gives a nonzero exit.

| `state`    | Meaning                                                  |
| ---------- | -------------------------------------------------------- |
| `running`  | The manager confirms the live task.                      |
| `exited`   | `exitCode` holds the recorded exit code.                 |
| `signaled` | `signal` holds the terminating signal.                   |
| `unknown`  | The ID is reserved and no reliable outcome is available. |

Never infer that a missing or unknown receipt makes it safe to retry.
This lookup is independent of [portable target receipts](targets.md).

## Check compatibility

Run `pnpm build:runtime && node --test testbench/sdk-cli.test.ts` in
the [development environment](development.md). The check uses a synthetic
project, a clean temporary manager and separate CLI readers without child
process permission. It exercises local Unix sockets only.
