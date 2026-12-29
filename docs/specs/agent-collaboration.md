# Agent collaboration

The [patch review prototype](../filter.md#propose-a-fix) accepts a file
proposal from a human or external agent and checks it against the original
failure. The built-in comparison example also supports a scripted agent
in a disposable editing guest. Interactive delegation remains a separate
`1.0.0-rc.x` workstream in the [roadmap](../../ROADMAP.md).

Use the [offline CLI](../case-cli.md#check-held-out-inputs-offline) to bind
a review to the original failure, proposed script and extra inputs chosen
by the operator. The [hosted experiment](../../services/verifier/README.md#checking-a-repair-against-withheld-inputs)
uses the same case checks with a separately provisioned suite. Both keep
expected files outside the guests. A passing result applies only to the
tested cases.

A developer can let an agent work on a copy of a failing project, take
control mid-task and check the proposed changes in a fresh environment.

## Try the scripted repair

In the default offline workspace, open **Bundles…**, select **Compare two
files**, choose **Load example** and run it. After exit 1, select **Try
scripted repair**. Only this built-in fixture offers the exercise. The
editing guest gets a copy of `actual.txt` only. No model or account is used.

1. Choose **Propose fix**. Inspect the literal command and choose **Take
   over** while approval is pending. The guest stays open.
2. **Try changing expectation** should be blocked. Choose **Print false
   success** and approve it. Wait for the output and select **Review
   actual.txt** and **Approve and verify**. The unchanged file still fails.
3. **Propose fix** again and approve it. Wait for **Edit complete**, review
   the new bytes and verify. The fresh comparison uses the original
   `expected.txt`. If you opened the review early, select **Refresh
   actual.txt** after the edit completes. Refreshing clears the previous
   verification. After a successful check, choose **Download verified change**.
4. **Stop editing guest** discards the fork and returns to the original
   bundle. Choose **Download bundle** and send both files to the reviewer
   for an [independent offline check](../case-cli.md#recheck-a-comparison-change).
   Takeover cannot undo a command that the guest already accepted.

Run `pnpm bench:workspace` for the Chromium check. Use the
[SDK tests](../../testbench/agent-sessions.test.ts) to exercise late
approval after revocation.

## User workflow

1. Review the [reproduction bundle](reproduction.md), including its
   manifest and selected files. Choose a check and the files the agent may
   change. Run the check once on the baseline and show the failure.
2. Start a dedicated browser guest from a
   [browser workspace fork](browser-workspaces.md). The human controls the
   terminal first. Grant the agent permission to propose input.
   Show each exact line and whether it includes Enter before approval.
3. Take over at any time. Review a diff against the baseline. Select the
   changes to verify or discard the fork.
4. Start a second guest from the original baseline. Apply only the reviewed
   changes and run the original check. Show both results and offer the
   verified diff for export. Leave the source project untouched.

## Ownership and safety

The trusted app in `apps/workspace` owns approvals, file review and export. Reuse
[`agentSession`](../agent-sessions.md) in `@potty/session` for revocable
input. Takeover cancels pending proposals. Accepted bytes and running
processes can still have effects. Offer a separate action to stop the guest.

[Sessions share guest files](../../packages/session/README.md#browser-linux).
Use distinct guests for editing and verification. Give neither a host mount,
credentials or network access. Keep the verifier and expected results outside
the editable files. Bind the result to the exact baseline, patch and check.
Any further edit requires another run. Use the verifier's process result.
Ignore [shell markers](../commands.md) and agent claims when judging success.

## Experiment and decision

Use a scripted agent and the offline `cmp` fixture from [reproducible execution](reproduction.md). Allow edits to
`actual.txt` only. Check it against the original `expected.txt` in the
verification guest. Repeat with a bogus success message, an attempted edit
to `expected.txt` and a delayed approval after takeover.

Advance only if the baseline fails, the reviewed fix passes in a fresh guest,
both false fixes fail review or verification, and the revoked handle sends
zero bytes. Confirm the original files remain byte-identical. Defer live
model access, unattended approval and automatic application to host files.
