# Use a second review as an API

The private `@potty/session/composition` entry lets a trusted host route one
preview HTTP service to another running review. For example, open a frontend
PR with its own seed data. After checking a backend PR, grant GET access to
that API for five minutes. Revoke the grant to return new requests to the
frontend's original backend. Refresh the display to reload application state.

Each review keeps its own Linux guest, files, processes and network policy.
Routing applies to all preview tabs and SDK `fetch` calls using that service.
The guest's own HTTP clients, shell and DNS stay offline. This experiment
supports HTTP only. It has no database protocol, port forwarding or
WebSocket support on a linked service.

## Describe the requested link

Use the [version 1 JSON schema](../specs/composition.schema.json).
A plan can name up to eight reviews, eight external slots and sixteen links.
Replace the example digests with the SHA-256 values of the actual artifacts.
Metadata IDs and commit SHAs identify different objects.

```json
{
  "version": 1,
  "reviews": {
    "front": {
      "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "dependsOn": ["back"]
    },
    "back": {
      "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
  },
  "links": {
    "notes": {
      "from": { "review": "front", "service": "app" },
      "to": { "review": "back", "service": "app" },
      "health": "/api/notes"
    }
  }
}
```

`parseComposition(json)` validates a parsed JSON value without starting or
fetching anything. A review link implies a startup dependency on its target,
so `dependsOn` above is optional. Additional dependencies affect startup
only. Duplicate source services, ambiguous names, cycles and unknown fields
are errors. Plans cannot provide addresses, scripts, tokens or permissions.

## Bind trusted instances

Create one independent `Environment` per review using a host-selected
artifact, disk and optional trusted runtime assets. Authorize access to
each artifact separately. Display the repository, revision, current edits,
service names, all requested methods, optional health path and expiry in
the trusted host. The digest identifies the starting artifact. Changes in a
live guest can affect subsequent responses.

```ts
import { createComposition } from '@potty/session/composition'

const group = createComposition(plan, {
  reviews: { front, back },
  signal: owner.signal,
})
await group.start()

// Call only from the host's approval handler for this particular link.
const grant = await group.connect('notes', {
  methods: ['GET'],
  expiresAt: Math.min(Date.now() + 300_000, frontExpiry, backExpiry),
  signal: permission.signal,
})
// Refresh the frontend or make a new request to its usual path.
const response = await front.fetch(new Request('http://localhost/api/notes'))
const notes = await response.json()

// Revoke when access ends. Dispose the group when leaving the workspace.
grant.close()
await group.dispose()
```

Binding checks each digest and service name. Startup visits dependencies
first, sorting names for deterministic order. Ready environments are
borrowed. On failure or disposal the group revokes its links and disposes
only guests it started, in reverse order. Call `dispose()` in the host's
cleanup path even after a failed request. The caller retains independent
control of each environment.

- A link grants access to **all paths** of the selected service through the
  listed subset of GET, HEAD, POST, PUT, PATCH and DELETE. Paths, queries
  and bodies cross the boundary. Only Content-Type survives header filtering.
  Redirects fail. Even GET can have side effects or disclose sensitive data.
  Use disposable synthetic services and keep secrets out of payloads.
- Every link needs fresh consent. Expiry is an absolute timestamp in
  milliseconds, at most one hour ahead. Cap grants at the earlier review
  expiry and revoke on permission changes. A competing grant on the
  source service blocks connection before any health request.
- An optional health check requires explicit GET permission and a 2xx
  response within ten seconds. During that check the source route is
  reserved. Failure releases the route. Calls to another review use
  `fetchGuest`, so they never inherit links installed on the target.
- Read `grant.requestCount` to show the number of application requests
  forwarded under this grant. This includes failed transfers and excludes
  readiness checks, policy denials and other routes. The count resets
  when a new grant is created.
- Each route inherits the SDK's 16 concurrent requests, 8 MiB uploads,
  60-second request deadline and backpressured response streaming.
  Reset, restart or disposal of either guest, expiry, cancellation and
  explicit revocation abort any active transfers. This cannot undo a write
  already accepted or erase data previously returned. Restarting a service
  never reinstates access.

## Use an approved external service

Declare `"external": ["inventory"]` at the top level and replace the link's
`to` with `{ "external": "inventory" }`. Bind the slot in the trusted host
using an already authorized [single-service adapter](review-connect.md).
For a private adapter with a `closed` promise, connect that promise to a
cancellation signal.

```ts
const lifetime = new AbortController()
void adapter.closed.then(
  () => lifetime.abort(),
  () => lifetime.abort(),
)
const group = createComposition(plan, {
  reviews: { front },
  external: {
    inventory: {
      fetch: (request) => adapter.fetch(request),
      expiresAt: adapter.expiresAt,
      signal: lifetime.signal,
    },
  },
})
```

Use the same explicit `start` and `connect` steps. A link cannot outlive
its slot. The adapter owner must also close the adapter on teardown.
Bind only a fixed, authorized destination, with cancellation, credential
filtering and redirect rejection at the transport. Never bind global
`fetch`, a caller-selectable proxy or an adapter that injects credentials.

## Reproduce the two-review demo

With the Nix toolchain, set `POTTY_BRANCH_BASE` to the directory containing
the Node review image's `base.erofs` and `CHROME` to the headless Chromium
executable. Run from the repository root.

```sh
node --test testbench/review-composition.test.ts
pnpm build:sdk
node testbench/review-composition-smoke.ts
```

The smoke test type-checks and bundles the [standalone consumer](../examples/review-composition/main.ts)
against a freshly packed session SDK. It publishes two synthetic reviews
under distinct repository names to a temporary loopback site. The embedded
React app switches between independent SQLite databases, rejects a write
under GET consent, writes under GET and POST consent, and returns to its
original data on revocation and backend reset. The test waits for both
guest workers and the preview frame to close.
