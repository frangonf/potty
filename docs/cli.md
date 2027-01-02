# CLI reference

Commands and options for `potty` 1.0.0-rc.1. In a source checkout, run
`pnpm potty` in the development shell instead. Run `potty --help` for the
short version and `potty --version` for the installed version.

To learn the CLI, start with [the handoff walkthrough](platform.md#try-a-handoff).
To parse its output from another program, use the [JSON contract](cli-contract.md).

## Shared options

These apply to every command on this page except `panes`, `review`,
`connect`, `share` and `target`, which parse their own options.

| Option                | Meaning                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `--project DIR`, `-p` | Use this project directory. The default is the current directory.                                                    |
| `--clean`             | Use clean Bash without personal startup files. Refuses a manager that permits user shells.                           |
| `--shell PATH`        | Use this absolute executable instead of the account shell. Cannot be combined with `--clean`, `run` or `ssh`.        |
| `--obsidian`          | Use the running manager of the vault at the project directory. It never starts one and does not support jobs or SSH. |
| `--help`, `-h`        | Print help.                                                                                                          |
| `--version`           | Print the version.                                                                                                   |

A clean shell still has your account's filesystem permissions. See the
[shell policy](shell-policy.md).

`NAME|ID` accepts a session name or its ID. An ambiguous name is an error,
so use the ID.

## Open and control sessions

| Command                     | Effect                                                    | Starts a manager |
| --------------------------- | --------------------------------------------------------- | ---------------- |
| `potty [DIR]`               | Open an interactive shell here or in `DIR`.               | Yes              |
| `potty new [--name NAME]`   | Start a detached session and print its ID.                | Yes              |
| `potty ssh [USER@]HOST`     | Run `/usr/bin/ssh` in a session. Requires a user manager. | Yes              |
| `potty list [--json]`       | List live sessions.                                       | No               |
| `potty attach NAME\|ID`     | Control a session that has no controller.                 | No               |
| `potty watch NAME\|ID`      | Follow a session without sending input.                   | No               |
| `potty kill NAME\|ID --yes` | End a detached session.                                   | No               |

Press Ctrl+] to detach. The shell keeps running. Interactive commands need
a terminal on stdin and stdout.

`attach` and `watch` accept `--manager ID` to require a specific manager.
With that option, pass a session ID rather than a name. See
[session recovery](session-recovery.md).

## Run jobs

| Command                                                               | Effect                                            | Starts a manager |
| --------------------------------------------------------------------- | ------------------------------------------------- | ---------------- |
| `potty run [--capture] [--id UUID\|auto] [--name NAME] -- CMD [ARGS]` | Start a background job and print its session ID.  | Yes              |
| `potty jobs [--json]`                                                 | List running jobs and recent outcomes.            | No               |
| `potty wait NAME\|ID`                                                 | Wait for a job and return its exit code.          | No               |
| `potty result ID --json`                                              | Print the retained transcript of a completed job. | No               |
| `potty status UUID`                                                   | Print a durable job receipt as JSON.              | No               |

- Arguments after `--` go directly to the executable. No shell expands them.
- `--capture` retains [bounded plain text](specs/job-transcripts.md) for `result`.
- `--id` records a [durable receipt](platform.md#recover-a-submitted-job).
  The receipt ID goes to stderr and differs from the session ID on stdout.

## Manage the project

| Command                                       | Effect                                                                    | Starts a manager |
| --------------------------------------------- | ------------------------------------------------------------------------- | ---------------- |
| `potty serve [--session-limit N] [--journal]` | Run a manager in the foreground. Fails if one already serves the project. | Yes              |
| `potty limit [N]`                             | Print the session limit, or set it from 1 to 8.                           | No               |
| `potty info [--json]`                         | Show the manager's identity and sessions.                                 | No               |
| `potty history [--json]`                      | Show session metadata saved by `serve --journal`.                         | No               |
| `potty stop --yes`                            | Stop the manager and **all** its sessions and jobs.                       | No               |

See [session limits](session-limits.md) for the values the manager enforces.

## Browser and desktop

| Command               | Effect                                              | Starts a manager                 |
| --------------------- | --------------------------------------------------- | -------------------------------- |
| `potty web [OPTIONS]` | Serve a private link on IPv4 loopback until Ctrl+C. | Yes, unless limited to attaching |
| `potty desktop`       | Open the Linux desktop window.                      | Yes                              |

Anyone with the `web` link can control your shells. Treat it as a credential.

| `web` option          | Meaning                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| `--port N`            | Use a fixed port. The default is ephemeral.                                                             |
| `--app-origin ORIGIN` | Allow one additional HTTPS or localhost origin.                                                         |
| `--allow-tasks`       | Let clients launch jobs and read captured transcripts. Cannot be combined with the three options below. |
| `--attach-only`       | Connect to an existing manager and refuse launches.                                                     |
| `--manager ID`        | Require this manager. Implies `--attach-only`.                                                          |
| `--session ID`        | Limit the gateway to this live session. Implies `--attach-only`.                                        |

## Record and replay

| Command                               | Effect                                                           |
| ------------------------------------- | ---------------------------------------------------------------- |
| `potty record NAME\|ID --output FILE` | Record visible screens until Ctrl+C or shell exit, up to 32 MiB. |
| `potty replay FILE [--html FILE]`     | Play a recording in the terminal, or export an offline viewer.   |

Output files must not exist. Recordings can contain secrets. See
[history and visible output](platform.md#history-and-visible-output).

## Separate workflows

Put the command name first. Each command has its own `--help`.

| Command                                         | Guide                                                  |
| ----------------------------------------------- | ------------------------------------------------------ |
| `potty panes --terminal-browser PATH [OPTIONS]` | [Local terminal-browser panes](pane-scripting.md)      |
| `potty review init\|pack\|inspect`              | [Create a local review](review-cli.md)                 |
| `potty connect`                                 | [Connect a local frontend](review-connect.md)          |
| `potty share`                                   | [Offer a local service to a review](review-connect.md) |
| `potty target inspect\|run\|status\|compare`    | [Compare execution targets](targets.md)                |

The source checkout also has `pnpm case` for
[offline CI checks](case-cli.md). It is not a `potty` subcommand.

## Exit status

| Situation                                  | Status                                          |
| ------------------------------------------ | ----------------------------------------------- |
| Success, or detaching from a session       | 0                                               |
| Invalid usage or a failed operation        | 1, with a message on stderr                     |
| `wait`, or an interactive shell that exits | The program's exit code, or 128 plus its signal |
| `target` with a failed or unmatched result | 1                                               |
