# Edit and export a review

Open **Workbench → Files** or use **Files** in split view. The project
selects up to 32 files under its guest working directory. Their saved
contents must fit in 1 MiB together. The shell can edit other guest files,
but those changes stay outside the patch and the fork.

## Work with drafts

Use **Save file**, **Ctrl+S** or **Cmd+S** to write a draft to the running
guest. Vite watches live frontend modules. For server changes, restart
the service from **Ports**. If the file changed in the shell since you
loaded it, the editor asks you to reload or download the draft before
saving. The comparison and write are separate operations. Avoid writing
the same file from the shell and editor simultaneously.

**Use original file** loads the initial selection into the editor.
**Reload file** reads the latest saved bytes from Linux. **Load file**
opens a replacement text file from your device. If one of these actions
replaces an unsaved draft, **Restore draft** brings it back for editing
and **Download draft** saves the earlier text locally. Returning to the
same file also reveals the recovery controls.

There is one recovery slot in memory for the workbench. Replacing another
draft overwrites it. Saving that file, resetting the environment or
closing the review clears it. Download work you want to keep before
leaving. The browser does not persist drafts across reloads.

The editor accepts UTF-8 text with up to 20,000 rows. It retains an
initial byte order mark and restores uniform CRLF line endings on save.
The textarea normalizes mixed line endings. Use the shell to preserve
mixed endings or edit a larger number of lines. **Download file** saves
the current draft if one exists, otherwise the saved bytes.

## Inspect changes

Open **Changes** after saving. **Refresh changes** reads the selection
again, including shell edits. **Previous page** and **Next page** move
through large patches. Each page contains at most 320 lines and about
32,768 UTF-16 code units. A long line can span pages. **Export patch**
always includes all pages of the displayed text changes.

Changed files containing a NUL or invalid UTF-8 in either version appear
separately. Select a path and use **Download binary** to get its saved
bytes. These files are excluded from the text patch. An unchanged binary
file has no effect on export.

Patch paths are relative to the selected guest directory, normally
`server/` in a review bundle. Check the paths and the source revision
against your checkout. In a separate test copy with matching relative
paths, inspect the patch before applying it.

```sh
git apply --stat review.patch
git apply --check review.patch
git apply review.patch
```

## Save a runnable copy

For public reviews, **Build details and guest commands → Download original
file** saves the verified input before Linux starts. For public reviews
and locally opened files, use **Changes → Save copy** to keep specific
edits in a new `.potty` file.

1. Save your drafts. Refresh **Changes** after any terminal edits and check
   the patch. Inspect binary changes separately. The dialog uses the same
   saved file contents as the displayed patch.
2. Select each edit to include and choose **Create file**. Unselected paths
   keep their original bytes, even if they changed inside the guest.
3. Review the SHA-256, then choose **Download copy**. To verify the file
   later, use **Open review** and inspect the digest under build details.

A copy includes the compiled frontend, original server files and only the
selected replacements. A compatible runtime installation is still required.
Live edits to a Vite module affect development mode. Changing that module
does not rebuild a compiled frontend. No process memory, new files from the
guest, session metadata or connection approvals are carried over. Runtime
data such as SQLite writes remains in the guest unless that data also
appears in a selected file.

Check each replacement for sensitive values before sharing it. A service
or script in the review can change the files, too. Treat a file received
from anyone else as untrusted. A local copy has no publisher identity.
The review app does not offer whole-artifact downloads for a private
link. Any reviewer who can read an application can retain its bytes.

## SDK and verification

`filePatch(path, before, after)` from `@potty/session/environment`
returns a unified diff with three lines of surrounding context.
Comparison includes line terminators, and the patch records any missing
final newline. The bounded Myers search tracks up to 192 inserted or
deleted lines and limits the amount of text compared. On reaching a
limit it replaces the unmatched middle while retaining common edges as
context. Both paths preserve the complete saved text.

`await env.patch()` rejects if a changed file contains binary data.
For a mixed selection the workbench pairs `env.original()` with
`await env.files()` and calls `filePatch` per file so it can present
the excluded files separately.

Use the project toolchain and installed workspace packages to run the
isolated checks.

```sh
node --test testbench/review-edits*.test.ts testbench/review-workbench.test.ts
node --max-old-space-size=48 --test-isolation=none --test testbench/review-edits*.test.ts
node testbench/review-edits.ts
```

The framework-independent SDK also supports
`deriveArtifact(artifact, replacements, signal?)`. It copies the chosen
bytes, verifies the original, checks the new inventory and returns an
inert artifact with a fresh digest. The caller decides which files may
leave the environment. See the [standalone consumer](../examples/sdk-environment/README.md#keep-selected-edits).

Use `node --test testbench/review-copy.test.ts` after building the SDK.
After `pnpm build:review --demo --vite`, `node testbench/review-copy.ts`
downloads a copy containing one of two edits and reopens it in Chromium.
It checks the exact file list and bytes, excludes the old database writes
and verifies the edited API accepts a formerly rejected input.

The unit tests apply and reverse generated patches to temporary synthetic
files and verify the resulting bytes. The second command exercises a full
1 MiB replacement with a constrained V8 heap. That limit excludes typed
array storage. The browser check uses an in-memory guest fixture and a
fresh Chromium profile under `.potty-dev/`.
