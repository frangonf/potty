# Portable review property tests

Run from the repository root with the pinned tools. Both suites import the
emitted JavaScript. They use synthetic memory buffers, mock clocks and local
request objects. No review scripts execute and no guest or socket starts.

```sh
pnpm build:runtime
node --test testbench/review-*-properties.test.ts
POTTY_TEST_SCALE=10 POTTY_TEST_SEED=27562758 \
  node --test testbench/review-*-properties.test.ts
```

The suites also run in `pnpm test` and `pnpm test:fuzz`. Each generated
property has its own fixed seed. Use the [replay instructions](testing.md#reproduce-a-failure)
with the exact property name, reported seed and shrink path to isolate a
failure. Keep the same emitted build for the entire replay.

## What the tests check

| Suite                                                             | Generated input per default run                                     | Independent checks                                                                                                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Protocol](../testbench/review-protocol-properties.test.ts)       | 32 application artifacts, 60 single-byte changes, 16 service graphs | Exact bytes from a separate frame encoder, offset-safe decoding, truncation, canonical re-encoding, deterministic startup and dependency rejection |
| [Composition](../testbench/review-composition-properties.test.ts) | 24 authorization traces of 2–12 steps, 24 dependency graphs         | Active grant, expiry, method allowlist, actual forwarded calls, cancellation of both review generations, cyclic plans and permission injection     |

The protocol fixtures also cover invalid UTF-8, rewritten JSON fields,
overlapping paths, service permissions, the file count and header budgets,
editable file selection, metadata visibility and expiry. File contents
can change while framing remains valid. The trusted publisher's digest must
be checked independently before execution.

The authorization model borrows synthetic endpoints and runs the emitted
service grant implementation. Checks include revocation while readiness is
pending, rejection before external probes, and expiry at the exact clock
boundary. For real guests and a packed SDK see the
[two-review demo](review-composition.md#reproduce-the-two-review-demo).

## Mutation coverage

[The mutation registration](../testbench/review-protocol.mutations.json)
adds the full portable review protocol to the environment group alongside the composition implementation.
Use the normal group runner for the per-file kill-rate check.

```sh
POTTY_MUTATION_TARGET=environment pnpm test:mutation
```

To focus on the new protocol file during development use a single worker.

```sh
POTTY_MUTATION_TARGET=environment pnpm exec stryker run --concurrency 1 \
  --mutate packages/protocol/src/review.ts \
  --commandRunner.command 'node --test --test-isolation=none testbench/review-protocol-properties.test.ts'
```

The focused command replaces the local environment group report. Run the full
group again before using that report to evaluate the other files. Stryker
counts timeouts toward its score. Potty separately requires at least 90%
of each file's scored mutants to be killed. See the
[mutation checks](testing.md#mutation-testing) for details.
