# Reproduce a shell filter failure

If you have the four files from **potty-repair-demo**, open the
[CI repair review](case-cli.md#try-the-github-actions-demo) to check
them together.

The offline browser workspace includes a small test for scripts that
transform a text file. In **Bundles…**, select **Test a shell filter**,
then **Load example**. Review the files and choose **Run reviewed script**.
The example extracts labels from a status log. Two spaces between fields
make the second label disappear. The script exits zero and the check fails.

Version 3 binds three files, the pinned Linux build, the exact BusyBox
command, the observed exit code and the SHA-256 digest of stdout. It
runs `/bin/busybox sh /work/filter.sh /work/input.txt` with `LC_ALL=C`.
A fresh offline guest gets the script and input read-only. The caller
compares stdout with `expected.txt` byte for byte outside that guest.
Only exit zero with exact output passes. A matched reproduction can
still be a failed check. Standard error is excluded.

Use trusted scripts and disposable files only. A shell script can run
other guest commands and exhaust guest resources. Opening the bundle
only displays the contents. Review before each run. No host files,
credentials or network access are supplied to the guest. The standalone
host and SSH targets accept only the existing sort recipe.

The three files must fit together in 64 KiB of printable ASCII and
line feeds. Stdout and stderr are each limited to 64 KiB. A timeout,
signal or truncated output is an execution error. Downloads include all
three input files. Keep them private.

## Propose a fix

After reproducing the failure, choose **Fork to fix**. Edit `filter.sh`
and choose **Review changes**. For the example try this one-line script.

```sh
awk '{print $2}' "$1"
```

**Work in a separate terminal** saves the draft script and original input
under a fresh workspace name. Restore that project via **Workspaces…** to
edit the script in a new guest. To bring back just the edited script,
reopen the original bundle, reproduce its failure, choose **Fork to fix**
and select **Replace draft from /work/filter.sh**.

**Download patch** exports a proposal for that specific bundle.
A developer or an external agent can also create this compact JSON using
the bundle ID and the proposed full script. Use exactly this field order
and no trailing newline.

```js
JSON.stringify({ version: 1, base: bundle.id, path: 'filter.sh', script })
```

**Import proposed patch** displays both scripts for review. Importing
has no execution permission. The proposal cannot change the test input,
the expected bytes or the runtime. Reject a proposal by discarding the
draft. To retain your own edits, download them before replacing a draft.
No model requests or terminal control are involved.

## Check the fix independently

Choose **Verify both scripts** after review. The original must reproduce
its recorded failure in a fresh guest. A second guest then runs the
proposal. Only a zero exit and byte-identical expected output yield
**Verified fix**. Any edit clears the review and evidence. Use **Download
evidence** to compare against a [fresh CLI run](case-cli.md#verify-a-proposal-on-another-machine).
Keep the original bundle and patch for reviewers. The evidence file alone
cannot rerun the test. No files are automatically applied to your project.

## Check a second input

A script can print the exact public answer without reading the input.
The optional [Worker verifier](../services/verifier/README.md#checking-a-repair-against-withheld-inputs)
checks an approved patch against up to four additional inputs. The client
has its own approval step before sending the bundle and patch to the operator.
This sends all public test files, including the expected output. The verifier
uses its own container image. [Offline tests](testing.md#optional-integrations)
exercise the distinction without sending files anywhere.

## Find a smaller failing input

For a zero-exit mismatch choose **Reduce failure → Run reduction**.
The reducer starts up to ten fresh guests with subsets of the reviewed
input. It supports 2–256 printable ASCII lines ending in LF, with one
expected and one actual line per input. It first tries the differing
row alone, then trims surrounding rows in blocks. Input and expected
rows always move together.

A candidate must reproduce the same first wrong row, including its
input, expected and actual bytes. It must also produce identical output
on a second run. **Download reduced case** saves a separate bundle
for diagnosis. A smaller example need not be the smallest possible
or have the same underlying cause. Always verify a proposed fix against
the full original case.
