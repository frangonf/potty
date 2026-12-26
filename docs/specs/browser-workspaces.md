# Persistent browser workspaces

Proposed for 1.2 in the [roadmap](../../ROADMAP.md).

## User workflow

Today a [browser guest](../react-workspace.md#try-it-locally) ends when its
page reloads. A developer wants to save a small project, reopen it after a
reload and try a change without touching the original files.

1. Stop writers, review the selected files and total size, then choose
   **Save workspace**. Show which revision finished saving.
2. Reload the page and choose **Restore**. Boot a fresh compatible guest,
   verify and restore the saved files, then let the user open a new shell.
3. Choose **Fork** on a saved revision. Give the copy a new workspace ID.
   Edits, saves and deletion in either workspace must leave the other intact.

## Smallest experiment

Reuse the file validation and guest build checks from
[reproducible execution](reproduction.md). First verify that the guest worker
can read and write selected regular files under `/work` without executing
terminal commands. Use a disposable browser profile, a pinned offline guest
and a fixed synthetic text file plus a binary file.

Store a versioned manifest and file bytes together in a browser database
scoped to the application origin. Try one atomic transaction per save, with
a proposed limit of 32 files and 1 MiB total per workspace. Reject stale
writes from a second tab. A failed save must leave the previous revision
readable. Restore into an empty directory only after checking every path,
length, digest and build identifier. Discard a partially restored guest.

## Trust and lifetime

Save only explicitly selected files. Reject links, special files, duplicate
paths and paths outside the project. Treat saved data as sensitive and
untrusted on read. Exclude credentials, shell history, gateway links, network
identities and connection settings. Restore offline with no startup task.
Show stored size, offer deletion and report unavailable or cleared storage.
The first experiment covers a single trusted origin and browser profile.
Backup, synchronization and cross-device transfer remain open.

Each restore starts new processes. Live checkpoints, PTYs, shell variables,
terminal history and network connections are outside this milestone.
[Host session recovery](../session-recovery.md) follows its own lifecycle.

## Decision

Proceed if three save and reload cycles preserve every selected byte and
omit an unselected marker. Edit and save the fork, reload both workspaces
and verify independent digests. Delete the original and restore the fork.
Record stored bytes and save and restore times. Stop if a simulated quota
failure or interrupted save loses the previous revision, a corrupt entry
opens, or changes cross workspace boundaries. Follow the
[testing guide](../testing.md) and use only synthetic data.
