# Temporary NetBird access for a review gateway

[The operator helper](../services/review-gateway/netbird-lease.ts) stages a
temporary management policy between two **already enrolled** NetBird peers.
The source is a dedicated [review gateway](review-gateway.md). The destination
is a disposable HTTP API with synthetic data. Only the gateway can initiate
connections, on one TCP port. The gateway separately enforces the review,
reviewer, service, path, timeout, quotas and write permissions.

This is an experimental, operator-side integration, tested against an
in-memory management API. The browser and guest stay outside the mesh.
The helper never enrolls, deletes or changes a peer, requests a setup key,
or creates a route. It does not publish an application, start the gateway
or authorize a reviewer. Continue to require separate reviewer approval.

## Deployment prerequisites

- Use an isolated NetBird account containing exactly those two peers. Give
  the operator sole control of its policies and serialize operations. Verify
  the peers' IDs, overlay IPv4 addresses and the API's listening port against
  a trusted inventory. Require a deployment supporting direct peer resources
  in [NetBird policies](https://docs.netbird.io/api/resources/policies).
  [Default access](https://docs.netbird.io/manage/access-control) can allow
  traffic between every peer. The helper rejects any other enabled policy.
- **Install an independent, expiring firewall rule before applying a plan.**
  Allow only the approved destination and TCP port through the dedicated
  mesh device. Block other destinations, inbound initiation, routes, IPv6
  bypasses and fallback interfaces. When the lease ends, cut off established
  connections as well. This must continue working if the operator process
  or management API disappears. The
  [policy request](https://docs.netbird.io/api/resources/policies) has no
  lease deadline field. A process timer alone cannot guarantee expiry.
- Keep the operator process alive independently of CI. Use a protected
  machine with no PR-controlled code or inputs. Keep its credentials
  separate from the gateway and the build runner. Supply a short-lived
  [NetBird service-user token](https://docs.netbird.io/manage/public-api)
  through a trusted secret provider. Scope permissions to full visibility
  of peers and policies plus policy creation, update and deletion within
  this dedicated account. Disable header, body and diagnostic request logs.
- Bind the secret provider to the independently trusted management origin.
  NetBird Cloud uses `https://api.netbird.io`. Self-hosted deployments can
  supply a canonical HTTPS origin including a port. See the
  [management API quickstart](https://docs.netbird.io/api/guides/quickstart).
  Restrict the operator's egress to that management service. A gateway
  policy, PR or cleanup record must never choose where to send a token.

## Operator commands

The [Node 26 command](../services/review-gateway/netbird-operator.ts)
supports an offline plan and a supervised run with recovery. Use a protected
checkout of the trusted release. Keep the executable, supervisor, review
store and all parent directories outside writable build paths. Run as the
dedicated operator user on a POSIX host. Use one persistent local directory
per management account with mode `0700`. Use regular files owned by that
user with mode `0600` or `0400`. Paths must be canonical and absolute.
Links and input files over 64 KiB are rejected.

1. Install the gateway's [single-service policy](../examples/review-gateway/policy.json)
   as `policy.json`. Set the exact trusted review ID, reviewers, service,
   path, peer address and port. Use the same policy for the dedicated gateway.
2. Install `inventory.json` alongside it. The example is deliberately
   expired. Supply an approved absolute Unix deadline in milliseconds.
   The store is the trusted [private publication store](review-ci.md#private-service).
   Only the selected metadata record is needed. No PR files are executed.

```json
{
  "version": 1,
  "managementOrigin": "https://control.invalid",
  "store": "/srv/potty/private",
  "repository": "test/notes",
  "serviceId": "staging-notes",
  "gatewayPeer": "syntheticgateway",
  "gatewayAddress": "100.100.70.10",
  "destinationPeer": "syntheticbackend",
  "expiresAt": 0
}
```

Inspect the scope offline. This command makes no writes and needs no
token. It cannot verify live account state or authorize a later run.

```sh
node services/review-gateway/netbird-operator.ts plan /srv/potty/operator
```

### Trusted supervisor

The stock executable refuses `run` and `cleanup`. For those commands
install an operator entry point such as `supervise.ts` in the protected
checkout. Integrate the host's secret manager, independent timed firewall
and gateway revocation service in the site-owned `controls.ts` module.
Keep the module path fixed. There is no option to execute a script from the
policy or to supply credentials on the command line.

```ts
import { netBirdOperatorMain } from './services/review-gateway/netbird-operator.ts'
import { secrets, cutoff, operator } from './controls.ts'

process.exitCode = await netBirdOperatorMain({
  managementOrigin: secrets.approvedManagementOrigin,
  token: () => secrets.currentManagementToken(),
  signal: operator.sessionEnded,
  arm: (scope, signal) => cutoff.install(scope, signal),
  block(approval) {
    cutoff.blockAndRevoke(approval)
  },
})
```

The supervisor authenticates the operator independently. Its
`sessionEnded` signal aborts on loss of authority. The cutoff installer
must check the exact approval, gateway and destination IDs and addresses,
TCP port and deadline against trusted inventory. Finish within six seconds
and honor cancellation. Return `{ approval, expiresAt, signal }` only after
the independent deadline is enforced. Abort that signal on loss of the
fence. `blockAndRevoke` must **synchronously** block the scoped traffic,
terminate established connections and revoke the gateway grants. Support
repeated calls, partial installation, late completion and restart using the
original approval fingerprint. Do not rely on an in-process timer. Withhold
live access when these guarantees are unavailable.

```sh
node supervise.ts run /srv/potty/operator
```

Compare the `approve` event with the private inventory and policy. After
independently approving that exact plan, type `run ` followed by its full
approval fingerprint and press Enter within one minute. Never pipe output
back into input. Keep the control channel open. The `active` event confirms
the management checks. Independently check the effective network policy
before accepting any reviewer. Type `stop` to revoke. Further input,
closed input, SIGINT, SIGTERM, SIGHUP or a supervisor abort starts shutdown.
The operator rechecks the local records before policy writes and about
once per second. Signal withdrawals immediately through the supervisor.

The operator holds `operator.lock` exclusively. It syncs `receipt.json`
and the directory before enabling the policy. Verified removal clears the
receipt. Exit status 0 means a plan or confirmed removal, 1 means refusal,
and 2 requires manual recovery. Check interrupted reservations after any
failed run. Keep all events private. Never collect terminal input or
approval challenges in CI logs.

### Recover a supervised run

Block traffic and revoke grants first. If a crash left `operator.lock`,
verify the previous operator is dead and no writes are in flight before
an administrator removes **only that stale lock**. Preserve the journal.
Reconcile partial or damaged records manually. A complete receipt can be
recovered even after the review, inventory and policy files are withdrawn.

```sh
node supervise.ts cleanup /srv/potty/operator
```

Verify the protected receipt and management origin. Type `cleanup ` and
the new cleanup fingerprint at the prompt. Recovery never enables a rule.
If cleanup fails, keep the cutoff in effect and retain the original
receipt. Never substitute another review's journal.

## Lower-level operator API

Use Node 26 and the locked dependencies. The snippets show integration
points for the operator's existing inventory, approval, firewall and
durable storage systems. Keep all of these in the trusted process.

```ts
import {
  prepareNetBirdLease,
  cleanupNetBirdLease,
} from './services/review-gateway/netbird-lease.ts'

const draft = prepareNetBirdLease(operatorPolicy, {
  metadata: storedPrivateReviewMetadata,
  serviceId: 'staging-notes',
  managementOrigin: trustedManagementOrigin,
  gatewayPeer: inventory.gateway.id,
  gatewayAddress: inventory.gateway.ip,
  destinationPeer: inventory.notes.id,
  expiresAt: approvedDeadlineMs,
})
```

**Stop here for a dry run.** Preparation is local. It checks the immutable
private review ID, selected policy entry, exact peer parameters and deadline.
The lease cannot exceed the review expiry or the service TTL, capped at
one hour. `draft.plan` contains the review ID, service ID, management
origin, port, deadline and a unique approval fingerprint. It contains no
token, users, peer IDs or peer addresses. Display it alongside the trusted
destination and gateway inventory to the operator. Each draft is single-use.

Only after confirming that exact scope and installing the external cutoff
may the operator pass an approval and the matching firewall attestation.

```ts
const lease = await draft.apply({
  managementOrigin: trustedManagementOrigin,
  approval: operatorDecision.approval,
  token: () => secrets.currentManagementToken(),
  persist: (receipt) => protectedJournal.saveAndSync(receipt),
  fence: {
    approval: installedCutoff.approval,
    expiresAt: installedCutoff.expiresAt,
    signal: installedCutoff.signal,
    revoke() {
      installedCutoff.blockImmediately()
      gateway.revoke(draft.plan.review)
    },
  },
})
```

Approval fingerprints bind decisions to a specific plan. They convey no
authentication by themselves. Check operator identity independently and
never copy approval automatically from a submitted document. The
`fence` is an operator contract. The helper checks its scope and deadline,
but cannot inspect the real firewall. Its signal must abort on loss of
isolation, operator withdrawal or early review removal. Its revoke callback
must cut off traffic and cancel active gateway requests synchronously.

The helper reads [peer status](https://docs.netbird.io/api/resources/peers)
and the [policy list](https://docs.netbird.io/api/resources/policies)
before any write. It creates a disabled policy, saves its ID and scope to
the journal, verifies the disabled policy, then enables that exact ID and
checks the effective inventory again. The policy has a single directional
TCP rule with direct source and destination peer resources. Management
requests omit ambient credentials, reject redirects and have a six-second
deadline and a 512 KiB response limit. The only credential is the
operator token in the management Authorization header.

Start accepting reviewer approvals only after successful activation and
an independent check of effective connectivity. The helper rechecks peer
status and policy about every 30 seconds for longer leases. Failure closes
the lease. Management readback and reachable-peer counts cannot prove that
a firewall has converged or that an existing TCP stream has stopped.

## Shutdown and recovery

Await `lease.close()` on shutdown. Observe `lease.signal` for revocation and
`lease.closed` for cleanup completion even after automatic expiry. The result
is `removed` or `manual-recovery`. Keep the independent cutoff in effect
throughout recovery. Never automatically reopen a failed or expired lease.

The mandatory `persist` callback must commit the exact receipt to durable,
operator-only storage before resolving. The receipt contains a policy ID,
management origin, expiry and scope fingerprints. Keep it out of artifacts,
logs and public links. Store the operator's cleanup authorization alongside
it in trusted state. On restart block traffic, revoke grants and reconcile
every outstanding receipt before allowing another review.

```ts
await cleanupNetBirdLease(savedReceipt, {
  managementOrigin: trustedManagementOrigin,
  approval: trustedCleanupDecision.cleanupApproval,
  token: () => secrets.currentManagementToken(),
})
```

Recovery reads only the recorded policy ID, verifies the ownership marker
and digest of the complete directional peer rule, deletes that policy and
checks for absence. A missing policy is already clean. An altered policy,
unexpected API shape, uncertain response or failed deletion needs operator
review. Never sweep policies by name alone. An interrupted create can leave
a disabled reservation without a receipt. Reconcile it manually. A read
followed by a delete is not atomic, so prohibit concurrent control-plane
changes and repeat reconciliation after interrupted writes.

## Rehearsal

```sh
node --test testbench/review-netbird-lease.test.ts testbench/review-netbird-operator.test.ts
```

The tests substitute the entire management transport with synthetic
requests and responses. They cover authorization, rollback, policy drift,
expiry, aborted persistence, failed deletion, recovery and redaction.
The operator suite also runs the standalone command and a supervised
child with synthetic controls, checks SIGTERM, rejects insecure files,
cancels late grants and exercises recovery after review withdrawal.
No real tenant, peer, setup key, management credential or network is used.
Live compatibility and firewall behavior remain unverified.

The separate [private review relay test](review-netbird-relay.md) opens a
real application stream between NetBird WASM peers on loopback. It checks
data integrity, reviewer cancellation and administrative revocation using
disposable identities and a synthetic management service.
