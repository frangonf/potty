# Runnable reviews

A reviewer can inspect an immutable revision, choose **Start**, use its
application and shell, compare a second build, then discard both. The
first recipe uses prebuilt React, Node, Hono and a synthetic SQLite
database. The Python recipe has a separate startup budget.

## Delivery order and ownership

1. **Artifact contract.** The protocol validates one versioned directory
   inventory, a service graph and resource limits. A standalone Node packer
   reads explicit CI output. Neither the parser nor the publisher runs build
   commands. Project configuration cannot supply origins or credentials.
2. **Execution SDK.** The browser guest worker owns the image, server files,
   services, loopback connections, reset point and terminals. The optional
   environment API owns the worker and exposes named services, lifecycle,
   selected file changes and independent forks. It requires no GitHub client,
   product page, React component, relay or cloud account.
3. **Preview SDK.** A separate adapter mounts a frame or opens a tab. Only a
   disposable preview origin receives application HTML. A bound request
   channel carries data for one running environment. Other service grants
   belong to the trusted caller. The host can replace the entire UI.
4. **Review app and CI.** These consume the contract independently. The app
   decides what to show, asks permission, and owns views. The trusted
   publisher validates opaque outputs from an unprivileged job, binds the
   revision and manages access. Neither depends on the other's source code.
5. **Development, caching and connections.** Measure the offline review path
   independently. Editing, developer tools, cached templates, local bridges
   and peer sharing each need their own positive and negative tests.
   Graphical Linux is an independent capability experiment.

Keep the private terminal release criteria and the existing branch lab.
Document what passed on the actual revision before widening support.

## Threat model

Treat PR-controlled files, scripts, frontend code, logs, service replies and
CI artifacts as hostile. Trust the installed SDK, trusted host page, policy,
image manifest and publisher. A PR cannot replace any of those. Separate
the build runner from publication credentials and shared writable caches.
A link shows provenance and requests consent. It must not execute a
workload on navigation. Authenticate private reads on the trusted origin.
A content digest identifies bytes. It does not confer access.

Guest loopback is separate from the reviewer's computer. Do not expose a
shell, a gateway credential or a worker to the application. Browser scripts
can act on data entered into their own page. Use synthetic data, isolate
storage and disallow application access to host devices. Never assume that
an offline guest makes its frontend a secure place to type a secret.
Reviewers can inspect and copy anything sent to their browser. Expiry can
stop new downloads but cannot recall copies already obtained.

Stop and reset must revoke old channels before a new process or callback can
receive requests. Don't retry a write with an unknown outcome. Re-authorize
network access when the service or run changes. Keep live memory private.
Only a separate trusted build may prepare a credential-free runtime template
before any PR data or code is loaded. A cold start must remain possible.

## Acceptance

Time from the Start click to visible application data, reset to visible
seed data and API p95 separately. Compare against the private branch lab.
Track the cost of the build, storage and transfer. Require a second reviewer
to identify the first different behavior in a real opted-in PR. Compare
correctness, steps, questions and time with their ordinary setup using the
[recipient study](../reproduction-study.md). Keep this decision separate
from automated evidence and from the approval to distribute an image.

## Delivery status

**Private candidate.** Try [Field notes](../../apps/review/README.md)
with `pnpm demo:review` on Linux x64. Choose **Start review**. Compare
the 200-character failure against the base, change the limit and save a
copy. For a different host, start with [the SDK guide](../review-sdk.md).
Keep [the graphical lab](../../examples/graphics) separate from the
review site and the ordinary terminal.

The table covers the acceptance scenarios in delivery order. **Local**
means a reproducible synthetic guest test exists in the checkout.
**Operator** means a real deployment also needs an explicit policy,
trusted site, authorized infrastructure or all three. **Lab** describes
a separate experiment. No row implies a public release or access to a
real organization.

| Priority | Scenario                            | Evidence and limits                                                                                                                                                                                                                                                |
| -------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0       | 1. Follow a PR link                 | **Operator.** [Two workflows](../review-ci.md) package untrusted files and publish the verified head. The [delivery test](../../testbench/review-ci-browser.ts) opens all three generated comment links through an authenticated local site. Activation is opt-in. |
| P0       | 2–3. Start Linux and use a terminal | **Local.** [An offline image](../review-artifact.md) runs foreground services with readiness checks, [logs and repair](../review-output.md). [Terminal links](../review-terminal-links.md) only offer declared guest endpoints.                                    |
| P0       | 4–5. Embed and open another tab     | **Local.** Independent [displays](../review-preview-lifecycle.md) share the same service state. Test [browser and upload compatibility](../review-browsers.md) at the deployment origins.                                                                          |
| P0       | 6. Switch services                  | **Local.** [Parcel board](../review-compatibility.md) exercises Go, Vue, Express and Hono streams. Extra [listening ports](../review-ports.md) require a short read-only grant.                                                                                    |
| P1       | 7–8. Edit and hot reload            | **Local.** [Live edits](../review-vite-profile.md) use the pinned Vite and React recipe. Inspect [saved files](../review-edits.md) separately from a draft. Other servers can require a restart.                                                                   |
| P1       | 9–10. Reset, compare and fork       | **Local.** [Two independent runs](../../testbench/review-smoke.ts) use fresh processes and data. A fork carries saved editable files. Reset discards later changes.                                                                                                |
| P1       | 11. Distribute a warm environment   | **Partial.** [Verified startup packs](../review-warm.md) contain disk blocks. [Prepare Linux](../review-prepare.md) loads an interpreter on the reviewer's device. Portable memory restore stays blocked by duplicated boot identity and unproven entropy refresh. |
| P1       | 12. Connect a local frontend        | **Local.** [Paired CLI and Vite plugin](../review-connect.md) grant one service, optional writes, SSE or a specific writable WebSocket path. Reverse pairing exposes only the chosen local service.                                                                |
| P1–P2    | 13. Select a different backend      | **Local** for [a second review](../review-composition.md). **Operator** for [approved private or public services](../review-gateway.md), [restricted guest requests](../review-egress.md) or an isolated [public HTTPS gateway](../review-internet.md).            |
| P2       | 14. Share the running app           | **Local.** [Iroh](../review-peer.md) pairs two identified endpoints over a relay for a bounded service grant. The [native receiver](../review-native-peer.md) is a lab client. The reviewer never shares their shell.                                              |
| P2       | 15. Use graphical Linux             | **Lab.** `pnpm demo:graphics:all` runs the [framebuffer, SDL, Qt and GTK examples](../../examples/graphics). See the [standalone worker API](../graphics-sdk.md).                                                                                                  |
| All      | 16. Dispose everything              | **Local.** [Cleanup tests](../../testbench/preview-cleanup.ts) and [concurrent runs](../review-performance.md) check grants, workers, registrations and displays. Browser memory reclamation and a crash can outlive page cleanup.                                 |

## Workload and deployment choices

- **Create a build.** Use the [CLI](../review-cli.md), the [Node packer](../review-build-sdk.md)
  or the [GitHub job](../review-ci.md). Prepare dependencies in a
  disposable build environment. Enable a separate sandboxed
  [compatibility probe](../review-probe.md) to report actual startup.
  A valid archive alone says nothing about readiness.
- **Choose a client and workload.** `pnpm demo:review:all` adds
  [Django, Rust and Svelte](../review-django.md), [Next.js](../review-next.md),
  Parcel board and local peer sharing. Use the [offline kit](../review-offline.md)
  for a local file without access to the repository.
- **Choose a delivery path.** A public project can use a
  [static provider](../review-static.md) and [Nginx](../review-nginx.md).
  Private links need [authenticated storage](../review-private-storage.md)
  and an [access proxy](../review-nginx-private.md). Separate trusted
  assets from PR data on every route.
- **Review redistribution.** Check [runtime sources](../review-sources.md),
  [derived inputs](../review-derived-sources.md) and
  [notices](../../THIRD_PARTY.md) before distributing any image or kit.
  The review templates remain inactive in this checkout.
- **Add connectivity only when required.** Keep the
  [NetBird lease operator](../review-netbird.md) outside the guest. The
  [encrypted relay test](../review-netbird-relay.md) uses synthetic
  management and a disposable broker. Real tenant rollout, independent
  firewall enforcement and cross-device field testing remain open.
  No general TCP tunnel, implicit private route or VPN identity ships in a review.

## Performance decisions

[Public layer reuse](../review-layer.md) reduces repeated application
transfer. [Segmented runtime packs](../review-segments.md) overlap
startup and download. Keep a verified range fallback. The optional
[Node build](../review-node.md#segmented-installation-check) reached
visible seed data in 7.04 s from a cold click and 3.55 s on a repeat
at 50 Mbps in the recorded local trials. With explicit preparation the
repeat took 0.80 s **after** 2.80 s of preparation. Reset took 213 ms,
a prepared fork took 864 ms and ordinary API p95 was 52.1 ms. The
unprepared repeat, fork, reset and API targets still need work.
Measure [Python](../review-python.md) and live editing independently.
Do not generalize a single recipe's timing to arbitrary repositories.

Repeat the [acceptance suites](../testing.md#runnable-reviews),
[generated tests](../review-properties.md) and
[performance checks](../review-performance.md) for a candidate revision.
The next release decisions require a clean installation, an opted-in
reviewer study, device coverage and source clearance. Native execution
placement, heterogeneous process migration, full Linux desktops and GPU
acceleration remain outside this candidate.
