# Prepare browser Linux while reviewing the diff

Use **Prepare Linux** on an eligible review or **Prepare next** while
using the current one. Potty boots one new offline guest and loads trusted
interpreter modules. Read the diff, then choose **Start review**, **Compare
base** or **Fork**. A matching launch uses the waiting interpreter. An
incompatible launch releases it and starts normally. Preparation uses real
CPU, memory and bandwidth. The owner can cancel or release it. It expires
after two idle minutes.

Starting from a plain link never launches a worker. The review app
verifies the selected artifact before showing its commands. The separate
SDK preparation call can happen even before the artifact is downloaded.

## Embed without the review app

Use the [standalone consumer](../examples/sdk-environment/main.ts) for
a working host without React, a GitHub integration or a private runtime
import. An installer can use an explicit reviewed target, or ask
`runtimeTarget(manifest)` for a compatible one after validating an artifact.

```ts
import {
  createEnvironment,
  prepareRuntime,
  runtimeTarget,
  inspectArtifact,
} from '@potty/session/environment'

// Invoke after a user asks to prepare this trusted runtime.
const mode = liveEdits ? 'development' : 'review'
const manifest = inspectArtifact(artifact.bytes)
const target = runtimeTarget(manifest, mode)
const disk = liveEdits ? installation.vite : installation[manifest.runtime]
const prepared =
  target &&
  (await prepareRuntime({
    target,
    disk,
    signal: lifetime.signal,
    idleMs: 120000,
  }))

// Invoke after the user approves running this revision.
const env = createEnvironment({
  artifact,
  disk,
  mode,
  signal: lifetime.signal,
  prepared: prepared?.available ? prepared : undefined,
})
try {
  await env.start()
  // Attach application displays or use the API here.
} finally {
  prepared?.dispose()
  await env.dispose()
}
```

Preparation accepts only the target, trusted installation plan, asset
base, cache preference, progress callback, abort signal and idle limit
(1–300,000 ms). The default idle limit starts when preparation completes.
The host owns the handle until a compatible `env.start()` or
`env.fork({ prepared })` consumes it. The caller should always release
unclaimed handles. `dispose()` on a consumed handle has no effect on the
new owner. A borrowed worker is never put back in a pool.

A stale or mismatched handle explicitly supplied to the SDK rejects the
start. Use a fresh handle or omit it on the next attempt. An application
should never retry a service operation with an uncertain result. The demo
checks eligibility before use and lets the user retry a failed launch.

## Isolation and compatibility

The waiting worker receives no application bytes, script arguments, seed
database, secrets, device credentials or network grant. Preparation needs
an installer-controlled disk and kernel. The input describes one inert
entry basename, service name and guest port. The interpreter, import list
and FIFO protocol are fixed in the installed worker. The SDK and worker
match the full normalized disk plan, asset root, cache setting, memory and
service target at transfer. The ordinary artifact digest and inventory
checks still precede staging.

Ordinary preview preparation requires one active foreground server in the
project root and the default restart policy. Node accepts
`/usr/local/bin/node server.mjs` and simple .js and .cjs basenames.
FastAPI accepts `/usr/local/bin/python3 notes.py` and other simple .py
basenames. Calling `runtimeTarget(manifest)` always selects this path and
ignores the optional development service. Use ordinary boot for more
elaborate launches. A
prepared interpreter has already imported selected standard or framework
modules. Application code that depends on import order, launch flags or
Python's exact startup state should use ordinary boot.

The guest blocks on a private FIFO with an empty entry point. After the
reviewer approves the launch, the worker stages verified project files and
applies selected edits, then releases the interpreter. It checks service
readiness in the usual way and keeps one local reset point. Each fork uses
a different kernel, writable filesystem, process and SQLite database.
No live memory moves between guests or into an artifact. The CDN or CI
may independently prepare a [verified read-only disk pack](review-warm.md).

## Prepare live edits

Choose **Live edits** before **Prepare Linux**. The SDK equivalent is
`runtimeTarget(manifest, 'development')`. A supported target has
`runtime: 'vite'`. Use the trusted Vite disk for both preparation and
activation, with `mode: 'development'` on the environment. The artifact
still declares `runtime: 'node'`. A prepared interpreter for the compiled
preview cannot be used for live edits or vice versa.

The [Field notes recipe](../examples/review-vite/app.json) runs two
foreground services in one 512 MiB offline guest. Both use
`/usr/local/bin/node`, the project root and restart policy `never`.
The preview service is `api` and the development service is `vite`.

| Service | Entry                 | Port | Path   | Readiness    | Dependency |
| ------- | --------------------- | ---- | ------ | ------------ | ---------- |
| api     | `server.mjs`          | 3000 | `/api` | `/api/notes` | None       |
| vite    | `/opt/vite/serve.mjs` | 5173 | `/`    | `/`          | api        |

Two Node processes import fixed modules from the installation and wait
on separate FIFOs. Neither service listens during preparation. The
project directory contains only an empty entry point. After approval
and verified staging, Potty activates the API first. Vite runs its
installed launcher only after the API passes readiness. If inspection
retains a failed API, Potty stops the waiting Vite process. Repair and
restart the API before restarting Vite.

This moves interpreter and module loading ahead of launch. Application
startup, Vite file watching, source transforms and the first browser
render still happen after approval. An explicit restart starts a new
process using the original service command.

## Verification

With the three Nix images available in the [development shell](development.md),
use the following checks. Reserve the performance runs for an idle machine.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
export POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)"
export POTTY_VITE_BASE="$(nix-build --no-out-link nix/review-vite.nix)"
pnpm build:sdk
POTTY_REVIEW_VM_TEST=1 node --test testbench/review-prepare.test.ts testbench/environment.test.ts
node testbench/review-sdk.ts --prepared --pack
node packaging/review-site.mjs --demo --vite --fastapi
node testbench/review-smoke.ts --standby
node testbench/review-startup.ts --prepared --concurrent
node testbench/review-startup.ts --prepared --runtime fastapi
```

Record preparation separately from the subsequent launch and from
navigation to visible application data. See [the measurement
protocol](review-performance.md). A short prepared launch does not
describe the cost of a cold review.
