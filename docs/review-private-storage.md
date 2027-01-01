# Recover a private review store

Use a dedicated directory and one writer for each [private service](review-ci.md#private-service).
Protect its parent directories, keep it outside all web roots and monitor disk
space and free inodes. The store needs exclusive creation and hard links on
the same filesystem. Mount the intended volume before starting the service.
Keep the [public provider](review-static.md) in a separate directory.

## Understand a deletion result

A private review has two files. The service installs the binary before the
metadata. The metadata binds the repository, PR number, digest, length,
visibility and expiry. A failed metadata installation rolls back a newly
created binary and preserves one already present on retry.

The trusted publisher sends an authenticated DELETE for one review ID and
PR. A completed deletion returns 204. A missing review, another PR or
repository, or a public object returns 404. Bad credentials return 403.
Storage failures and unsafe objects return 503. Check the store before
retrying persistent errors. A 503 can also mean the two transfer slots
are busy. Downloads, uploads and deletions each use a slot for at most 90
seconds, then the service closes the connection. Metadata reads need no slot.

Deletion verifies the private binary, unlinks it and removes the metadata
last. If removing the binary fails, **the original review may still be
available**. Withdraw access at the proxy if needed. If only metadata
remains, resubmitting the same authorized deletion finishes the operation.
Reads of missing or broken pairs return a generic 404. Gateway metadata
checks require a regular, single-link binary of the expected size.
Downloading or deleting the binary also checks its digest. Previously
downloaded files and responses already in flight cannot be recalled.

The server checks expiry on every read. A background sweep runs at startup
and once a minute, without overlapping an active sweep. It reads names in
batches of 32 and yields between binary checks. It handles a damaged pair
independently, logs an aggregate error count and retries expired entries
on later passes. It leaves foreign repositories, public reviews, detached
binaries, temporary files and unrecognized names alone.

## Inspect without changing files

Pause publication and stop the service before investigating an interruption.
From a trusted checkout run the following command as the store operator.
Use the canonical absolute path with no symlinks or trailing slash, and the
exact repository name. No GitHub token, publication key or read key is needed.

```sh
node services/reviews/store.ts inspect /srv/potty/private/reviews example/workshop
```

The command reads up to 8,192 directory entries, bounded metadata and file
attributes. It prints a JSON report with up to 32 sample object names.
Keep those IDs with operator diagnostics. The report never includes
application contents or arbitrary filenames.

| Field                  | What to check                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `scanned`, `truncated` | If truncated, arrange a full offline inventory before drawing conclusions.                                   |
| `orphanBinaries`       | A binary name has no matching metadata. Its ownership is unknown.                                            |
| `missingBinaries`      | Valid private metadata for this repository has no corresponding binary. Check interrupted deletion records.  |
| `temporary`            | A recognizable temporary name remains. Interrupted hard-link installation can leave two names for one inode. |
| `invalid`              | A metadata check failed or a matching binary has an unexpected file type, link count or size.                |

Inspection skips unrelated entries. It does not hash binary contents.
A clean report cannot establish that all bytes are intact. Check ownership,
link counts, digests and trusted publication records before any repair.
Do not delete an object based on its name or an inspection count. Preserve
unknown files for investigation. After restoring permissions, capacity and
the correct volume, restart the service and retry the trusted publisher.
Confirm the expected ID and PR, then recheck the store.

## Verify with synthetic data

```sh
node --test testbench/review-private-storage.test.ts
```

The suite uses disposable directories and a loopback listener. A child
process with restricted filesystem permissions interrupts deletion between
the two unlinks. A separate read-only process checks the inspection report.
