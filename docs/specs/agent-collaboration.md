# Agent collaboration

The [patch review prototype](../filter.md#propose-a-fix) accepts a file
proposal from a human or external agent and checks it against the original
failure. Interactive delegation in a dedicated editing guest remains a
separate `1.0.0-rc.x` workstream in the [roadmap](../../ROADMAP.md).

The [withheld case experiment](../../services/verifier/README.md#checking-a-repair-against-withheld-inputs)
tests proposed scripts against additional inputs chosen by the operator.
It gives the proposal no control over the original terminal. A passing
result applies only to the tested cases.

A developer can let an agent work on a copy of a failing project, take
control mid-task and check the proposed changes in a fresh environment.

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
