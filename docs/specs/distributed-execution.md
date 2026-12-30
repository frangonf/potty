# Distributed execution

Private prototype for the `1.0.0-rc.x` distributed execution workstream in the [roadmap](../../ROADMAP.md).
Follow [the target guide](../targets.md) to compare a browser sort with a
local or SSH run. The CLI accepts only the fixed sort recipe. It uses
a one-shot SSH peer with explicit approval. It has no dependency on a live
terminal gateway. This narrower workflow can be tested before cross-device
terminal handoff is available.

The separate [Cloudflare verifier](../../services/verifier/README.md) accepts
approved filter bundles. It compares results across different images.
It has no attempt ledger. Repeated approvals create new attempts, so
investigate a lost reply before running again.

## Proposed scope

A developer can run one reviewed workload on a compatible local project,
browser guest or remote machine and compare the results. Each run starts
a new process on the chosen target.

## Target workflow

1. Open a [reproduction bundle](reproduction.md). Review the selected files,
   executable and arguments, required tools, network needs and expected
   outputs. Opening the bundle runs nothing.
2. Compare available targets. Show which requirements each target satisfies
   and explain any mismatch. Select one target and confirm which files will
   leave the device before transfer.
3. Stage the reviewed inputs in a fresh directory. Verify their digests on
   the target, recheck capabilities and launch once. Watch or cancel the
   task. If the connection drops, look up the run before offering a retry.
4. Compare the workload digest, target details, exit status and approved
   output digests. Ask before importing any result into the project.

## Ownership and safety

The current CLI uses the trusted account's `/usr/bin/sort` with no shell
interpolation and a five-second process limit. It compares results after
the run and permits status lookup by ID. Interactive monitoring, cancellation
of a remote process, output import and general tool selection remain future
work. The host process has ordinary account permissions.

Extend the [reproduction](reproduction.md) manifest in a new version with target requirements and
allowed outputs. Once Potty upgrades to a published Unkernel release with
native dual-ISA (`x86_64`/`arm64`) execution, browser guests can satisfy
compatible `x86_64` as well as `arm64` binary requirements—still subject to
explicit target capability checks and digest verification. Add capability discovery and staging beside the
[session provider](../../packages/session/README.md). Keep execution with
the selected provider. Use [filesystem restore](browser-workspaces.md) for
fresh browser guests and the [private connection](terminal-continuity.md)
for remote hosts. Remote launches require separate task authorization.
The [project gateway](job-transcripts.md) currently couples task and
transcript access. Keep capture off by default.

Give each attempt a unique ID before submission. The target must reject
duplicate IDs and unsupported requirements before spawning. It must enforce
the declared limits. A clean shell still has host account permissions. Restrict
host runs to trusted workloads unless the target provides verified isolation.
Never silently switch targets, forward credentials or retry an uncertain
launch. Defer scheduling, live process migration and automatic synchronization.

## Experiment and decision

Sort a synthetic text file offline with a fixed locale and tool version.
Run the same manifest on a local test host and a browser guest, then add
a remote test host. Count the manual setup steps saved across all three.
Repeat with a missing tool, a modified input and a dropped reply after
launch. Use the [test isolation rules](../testing-safety.md).

The [offline comparison](../targets.md#compare-all-three-results-offline)
is exercised by `pnpm bench:workspace`. The rehearsal uses a real browser
export and a second local process in place of SSH. It tests result
consistency and recovery without establishing live host identity or the
manual setup cost.

Advance only if all three compatible runs produce the expected digest and
exit status, both invalid cases launch zero workloads, the lost reply
causes no duplicate run and the comparison saves setup work. If a target
cannot enforce a requirement, mark it incompatible and keep it out of the
supported set.
