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
