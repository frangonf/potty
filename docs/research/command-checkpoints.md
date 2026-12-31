# Offline command checkpoints

The [probe](../../testbench/command-checkpoints.ts) can fork a fixed shell
session and reduce a reproducible failure. Keep this as a testbench
experiment. The next decision needs a browser memory budget and a way to
capture consistent state when a shell has background writers.

## Repeat the experiment

Use the [development toolchain](../development.md#toolchain) and the frozen
workspace install. The probe takes no arguments.

```sh
pnpm build:runtime
node --test testbench/command-checkpoints.test.ts
node testbench/command-checkpoints.ts
node --expose-gc testbench/command-checkpoints.ts
```

The last command is a separate memory diagnostic. It asks Node to collect
garbage after each save and adds `afterGc` to each sample. Run each command
in its own process. The JSON reports counters, timings and memory. The guest
image, terminal bytes and mounted files stay in memory. Treat all three as
sensitive. Never include a checkpoint in a shared case.

The probe checks the pinned kernel digest and runs one disconnected guest
at a time with a detachable PTY, a flat memory-backed `/work` and no disks.
Every PTY input selects a fixed shell operation. No user command, guest
image, project path or snapshot is accepted. A 60-second deadline bounds
the run.

## What must hold

1. A fixed sequence of ten shell commands emits [OSC 133 C and D](../commands.md).
   Each completed ordinal observed by Ghostty triggers a checkpoint. The
   script waits for input between commands. The final shell exit and file
   bytes independently confirm the result. Untrusted markers can be forged.
2. While the machine is parked, copy the mounted files, encode the VM
   snapshot and save the complete PTY output prefix. The kernel snapshot
   alone omits mounted file contents. Reject output over 64 KiB. Retain at
   most three checkpoints and 64 MiB of payload, discarding the oldest first.
3. Continue the original guest past command eight, changing the mounted
   trace and a guest temporary file. After the failure, checkpoint seven
   must be unavailable. Start two independent restores from eight with
   separate file copies. Attach without PTY tail replay. Feed the exact
   prefix to a fresh Ghostty instance and compare the file bytes, cells,
   cursor, visible text and command results. Only the marker observation
   timestamps can differ.
4. Verify the resumed shell PID, working directory, variables, guest marker
   and mounted trace. The two branches must produce independent values of
   42 and 43 in the trace and on screen. The repaired branch must exit 0.
   The original filter must still fail with exit 1 in the other branch.
5. Drop blocks of inputs in fresh guests. Keep a removal only when the
   original failed output and exit both match. A missing output file also
   returns 1 and must fail that comparison. Use the existing
   [filter reducer](../../packages/session/src/reduce.ts) to trim paired
   input and expected rows. Keep the expected bytes outside the guest.
   Confirm the smaller failure twice, then correct the input and require
   exit 0 and matching output.

## Linux observations on 2026-12-29

Three separate runs of local revision `f5a971a35519004c6e441bf89bfb27983e3269fd`
passed on Linux x64. The [published probe at `119b868`](https://github.com/frangonf/potty/blob/119b86813f6abd86ceb417c70e42eaaed7c20925/testbench/command-checkpoints.ts)
has identical source. The runs used Node 26.15.1, Unkernel
`0.3.0-261211-8c60aa6` and Ghostty WASM 1.1.0. Each used one virtual
CPU, 192 MiB of guest memory and an 80 × 24 terminal. Other work ran on
this machine. These figures describe this fixture only.

| Run | Boot (ms) | Save range (ms) | Restores (ms) | First resumed result (ms) | Peak process RSS (MiB) |
| --- | --------: | --------------: | ------------: | ------------------------: | ---------------------: |
| 1   |       256 |           15–32 |        55, 52 |                    62, 59 |                  336.3 |
| 2   |       252 |           15–38 |        59, 52 |                    67, 60 |                  379.2 |
| 3   |       234 |           15–25 |        75, 50 |                    84, 59 |                  370.6 |

Boot ends at the ready marker. Save includes parking, encoding and file
copying. The median of 30 saves was 19 ms. Restore includes decoding,
guest startup, PTY attachment and the screen and file comparison.
The first resumed result uses the same start time. It includes the first
branch command and its terminal update.

The first checkpoint retained 15.7–15.8 MiB. Retention reached
47.1–47.3 MiB by the third and 47.4–47.5 MiB by the tenth. Seven records
were evicted per run. Payload counts the retained buffers, file names and
state digest. Object overhead, running machines and temporary allocations
are separate. Node reported up to 1,070 MiB of allocated array buffers
before collection. A fourth run with `--expose-gc` measured 62.8–78.8 MiB
of array buffers after collection from the third checkpoint onward.
Allocated buffer sizes and resident memory describe different costs.

Each run reduced ten commands to two and three mounted inputs to two.
The space-delimited filter turned a doubled separator into an empty field.
The original three rows reduced to one. Eight command-removal trials and
two row-reduction trials preceded the two confirmations and passing control.

## Limits

This fixed fixture has no asynchronous output, terminal queries, grid changes,
subdirectories or open project files at the boundary. It reconstructs the
terminal from complete output. It does not serialize Ghostty internals or
establish general shell recovery. The pinned Unkernel lacks `forkDisks`.
Do not continue a machine with writable disks and assume its old snapshot
remains usable. Revisit writable overlays on a reviewed release.
