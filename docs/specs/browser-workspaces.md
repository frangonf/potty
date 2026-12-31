# Persistent browser workspaces

Private prototype for the `1.0.0-rc.x` persistent browser workspaces workstream in the [roadmap](../../ROADMAP.md).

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
3. Run `echo changed > src/note.txt`. Review the same file again. Expand
   **Changed src/note.txt** to compare the old and new contents. Save it.
4. Choose the saved name and choose revision 1 under **Saved revision**.
   **Fork** that revision and restore the copy. Check that the copy contains
   `original` and that the latest revision of the first workspace still
   contains `changed`.

Each name keeps its last five complete saves in one IndexedDB record.
An existing single save becomes the first retained revision on the next
save. Saving a sixth revision removes the oldest. Omitted files stay in
older revisions until those expire. **Delete** on the latest revision
removes the entire history for that name. A fork starts at revision 1
with only the selected files.

If a revision fails its file checks, you can still open other valid
revisions in that history. If the record format and history disagree,
Potty refuses to restore or overwrite the record. Save under a new name
to keep working. Explicit deletion still removes the entire record.

Review compares the selection with the last save. Browse a saved revision
to compare it with its predecessor. Expand added, changed or removed paths
to see short UTF-8 text with escaped line breaks. Binary files, text with
control characters and files over 4 KiB show byte counts instead.

Restore starts a clean offline guest and a new shell. Successful replacement
ends the previous guest and discards its unsaved changes. If you restore
an older revision, save under a new name. Potty refuses to overwrite a
newer save, including one made by another tab.

Select up to 32 regular files totaling 1 MiB per revision. Use paths relative to `/work`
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
a limit of 32 files and 1 MiB per revision. Reject stale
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

## Measure the fixture

Run `pnpm bench:workspace` in a clean checkout. The Chromium check compares
each restored file with its synthetic text or binary fixture. It reads
the committed records independently and prints the revision, browser,
SHA-256 of each ordered list of paths and byte arrays, and payload bytes
for the latest revision and all retained revisions. Counts exclude database
metadata. Save time runs from the save click to confirmation. Restore time
runs from the replacement click to the new shell prompt. Both include
browser automation overhead. No file contents go into the measurements.

## Decision

Proceed if three save and reload cycles preserve every selected byte and
omit an unselected marker. Edit and save the fork, reload both workspaces
and verify independent digests. Delete the original and restore the fork.
Record stored bytes and save and restore times. Stop if a simulated quota
failure or interrupted save loses the previous revision, a corrupt entry
opens, or changes cross workspace boundaries. Follow the
[testing guide](../testing.md) and use only synthetic data.
