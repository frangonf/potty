# Opt-in project job transcripts

Potty owns the job, PTY, terminal engine, exit status and retention. A reader
such as ShittyUI owns presentation, filtering and navigation. This integration
does not require Potty to install the reader. It leaves NetBird, the browser
guest and its networking, vaults, agent providers and LAN preview unchanged.

## Producer

Use `potty run --capture --name check -- /bin/sh -c 'echo failed; exit 7'`
against a project manager. Use `potty jobs --json` to find the job by ID.
A regular launch omits capture. Limit the flag to explicit tasks that may
retain text. Output can include credentials, pasted input and echoed data.
Anyone with task access to the project can retrieve captured output.
Do not enable it for sensitive commands.

A spawn may include `capture: true` only with an explicit argument array.
Use matching clients and manager. An older manager rejects the new request.
A worker observes the merged PTY bytes before frame coalescing. It decodes
UTF-8 across chunks and normalizes CRLF. Tabs and line feeds are retained.
Malformed UTF-8, escapes (including colors), bare carriage returns and other
terminal controls invalidate the whole transcript. Ghostty still receives
all bytes. Interactive programs continue to use their normal grid.

## Retention and disclosure

The manager keeps the last 65,536 UTF-16 units per captured job, dropping
a split surrogate at the start. The limit applies across all lines. A new
job evicts the oldest result once the 32-entry history fills. Capture lives
only in manager memory, including while clients are detached. Manager exit
clears it. A job name is a display label. No argument vector is stored in
the result. The project journal and ordinary list contain no captured text.

A completed job with retained text has `captured: true` in its history
summary. An unattached project connection can request a single transcript
by session ID. The response echoes the requested ID and returns either
`{text, truncated}` or `null` for pending, unavailable or evicted output.
Empty text is valid. A signal takes precedence over exit code in readers.
Never reconstruct a missing transcript by concatenating terminal frames.

## Browser reader

Use an authenticated project gateway with the explicit `--allow-tasks`
option. This grants both task execution and transcript access. The ordinary
gateway refuses transcript requests. The existing gateway checks the host,
origin and token before processing either operation. The reader calls
`workspace.transcript(job.id)` on demand. The SDK validates the response
and refuses unsupported providers. See the [SDK example](../../packages/session/README.md#read-a-project-job).

Keep the project identity and job ID together. Session names can collide.
Do not place private links, terminal output or input in the handoff URL.

## SSH and CLI readers

See the [reader contract](../cli-contract.md) and its
[shared JSON fixture](../contracts/cli-v1.json) for response limits,
complete examples and compatibility checks.

Run `potty jobs --json --project /absolute/path` to discover current IDs.
Only request output after the user selects a captured job. Use
`potty result ID --json --project /absolute/path` on a separate SSH exec
channel without allocating a PTY. The project manager must already be
running. The command accepts a job ID only. It never attaches a shell,
launches a task or starts a manager. The caller needs account access to
the project. No gateway token or port forwarding is required.

The response is one JSON object with `id` and `transcript`. Check the
echoed ID, successful process exit and response size before displaying
output as literal text. Missing jobs cause a nonzero exit. An unavailable
transcript returns null, including if eviction races retrieval. Redirecting
this response to a file can persist sensitive output.
