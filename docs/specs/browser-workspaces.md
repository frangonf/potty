# Persistent browser workspaces

Private prototype for 1.2 in the [roadmap](../../ROADMAP.md).

## Try it locally

Start the [default offline workspace](../react-workspace.md#try-it-locally).
The shell starts in `/work`. Create a small project.

```sh
mkdir -p src
echo original > src/note.txt
echo unselected > scratch
```

1. Stop any writers. Choose **Workspaces…**, enter a name and select
   `src/note.txt`. Use commas between paths. Choose **Review files** and
   **Save workspace**. Wait for the revision number.
2. Reload the tab and open **Workspaces…**. Select the saved name, choose
   **Restore**, then **Replace guest**. Run `cat src/note.txt`. Expect
   `original`. The unselected file `scratch` should be absent.
3. Choose the saved name again, **Fork** it and restore the copy. Edit
   the file in the new shell and save the copy. Restore the original to
   check that its contents stayed unchanged.

The browser stores the latest complete save per name in IndexedDB. A new
save replaces that revision, including any omitted files. A fork has its
own identity. Restore starts a clean offline guest and a new shell. Successful
replacement ends the previous guest and discards its unsaved changes.

Select up to 32 regular files totaling 1 MiB. Use paths relative to `/work`
with up to eight components. Each starts with a letter, digit or underscore
and may include periods and hyphens. The limit is 64 characters per component
and 240 per path. Hidden files, links and overlapping paths are excluded.
Keep secrets out of the selected files. All scripts served by the same
origin can access the saves. Use a trusted origin, including the same port
on each visit. Clearing site data or browser eviction can remove the copies.
The guest image must match the saved build. No file sync or process restore
is provided.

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
