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
