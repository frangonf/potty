# Shell command status

A host or guest shell can mark the start of command output with OSC 133 C
and report completion with OSC 133 D. Potty listens for those markers without
modifying startup files, installing hooks or sending extra input.

## Try it in Bash

If the shell already emits these markers, use it as usual. Otherwise paste
this function into a fresh interactive Bash shell. It applies only to commands
you explicitly wrap in this shell. It works with older Bash versions too.

```bash
potty_run() {
  local status
  printf '\033]133;C\007' >&2
  "$@"
  status=$?
  printf '\033]133;D;%d\007' "$status" >&2
  return "$status"
}
```

Run `potty_run true` and `potty_run false` on separate lines. Expect a success
with code 0 and a failure with code 1. The function forwards arguments and
preserves the command status. It wraps a single command and needs stderr
connected to the terminal. Use `unset -f potty_run` to remove it.

## Read the history

The standalone web client shows the five latest entries for the selected
terminal under **Shell reports**. Expand it on narrower screens. Viewers
can inspect the same list without taking control. The list returns on
reattachment to the same live session. **Recent jobs** separately reports
the results of tasks launched by the manager.

The `@potty/session` SDK exposes `CommandStatus` and the optional
`Snapshot.commands` field. In a session listener, read the newest entry
from each snapshot.

```ts
import type { Event } from '@potty/session'

function latest(event: Event) {
  if (event.type === 'snapshot') return event.snapshot.commands?.at(-1)
}
```

The list holds up to 16 entries, oldest first, including the running command.
It is absent before the first start. The ordinal starts at 1 for each live
terminal and survives scrolling and resizing. A later snapshot can update
the same ordinal. Fast output may evict commands between snapshots.

| Outcome       | Meaning                                                     |
| ------------- | ----------------------------------------------------------- |
| `running`     | A start arrived without a matching end yet.                 |
| `interrupted` | Another start arrived first. No process signal is inferred. |
| `succeeded`   | The shell reported zero.                                    |
| `failed`      | The shell reported a nonzero signed 32-bit status.          |
| `unknown`     | An end arrived without a usable status.                     |

`startedAt` and `endedAt` are observation times in Unix milliseconds.
`endedAt` is null for running and interrupted entries. `exitCode` is null
unless the outcome is succeeded or failed. The list excludes command lines,
directories, error strings and output. Ordinary terminal content can still
display sensitive information.

Any program can print these markers. Treat them as display hints only.
Never use them to grant access, launch actions or decide whether a task
finished. The session's exit event and task history remain independent.
