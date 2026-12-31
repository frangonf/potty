# Optional Cloudflare filter runner

This single-operator Worker is separate from the terminal gateway, static
preview and local SDK. It runs only the [version 3 shell filter](../../docs/filter.md).
Use trusted scripts and synthetic data. The endpoint receives the complete
bundle including the expected file. Only the script and input enter the
guest. No host paths, transcripts or credentials are mounted.

## Local checks

Install the locked dependencies at the repository root for the offline
Linux guest. Then run the verifier checks in its own pnpm workspace.
This keeps Worker dependencies out of the shipped clients.

```sh
pnpm install --frozen-lockfile
cd services/verifier
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

The provider tests inject container and file interfaces to check approval,
staging, output limits and cleanup. A separate test runs both a hardcoded
answer and an `awk` repair in fresh offline Linux guests. Only the repair
should pass the withheld case.

To dry-run the image and Worker build with a local Docker daemon, run
`pnpm dlx wrangler@4.177.0 deploy --dry-run` in this directory. Live testing
needs a paid Cloudflare account with Containers enabled, Docker and a
separate test environment.

**Verification status.** Local Wrangler 4.177.0 built the pinned image.
The [local integration check](../../docs/testing.md#optional-integrations)
timed out before the Worker could start a container. Direct Docker checks
exercised the file shim and both repair outcomes using a temporary adapter.
End-to-end Worker execution and deployment remain unverified.

## Operator setup

Use the [Cloudflare sandbox setup](https://developers.cloudflare.com/sandbox/get-started/)
and Wrangler 4.177.0 with the supplied configuration. Review the
[image and file helper](https://developers.cloudflare.com/sandbox/files/manage-files/)
before deployment. The shim version must match the SDK. Provision a private
HTTPS endpoint and a Worker secret named `POTTY_TOKEN` with at least 32
random characters. Limit access and spending on the account. Authenticated
requests can run arbitrary shell code in a billable container. The Worker
refuses requests while the secret is unset.

Run the client once without approval. This local preview prints all files
and the exact endpoint. Check them before using the approval hash. Keep the
token in a credential manager and pipe it directly to the second command.
Replace the example endpoint, file name and credential command.

```sh
node client.mjs https://private.example.invalid/run failure.json
read-worker-secret | node client.mjs https://private.example.invalid/run failure.json --approve HASH
```

The client never follows redirects or retries. The approval digest binds
the URL and request bytes and is separate from authentication. Every
approved request starts a new attempt, including repeats after a lost
response. Check the operator logs before retrying.

Every invocation uses a fresh Durable Object and Linux container with
Internet disabled and a 15-second deadline for staging, execution and
output. The Worker bounds each output stream at 64 KiB, destroys the
instance and returns only comparison metadata. A script that exceeds the
output limit gets status 422. Other execution failures get 502. The Worker
sets UID 65534 and mode 0444 on the inputs for compatibility. With the
[durable_object scheduling policy](https://developers.cloudflare.com/containers/api/durable-object-container/#exec),
processes have root capabilities regardless of UID. Assume the script
can change any file inside the container. Use only reviewed scripts.

The Cloudflare image differs from the original browser kernel. `matches` means
the exit code and stdout digest agree. `passed` requires exit zero and
exact expected output. A reproduced failure can therefore match. The
client exits 0 on a match, 1 on drift and 2 on error.

Before relying on a deployment, repeat the synthetic fixture, check
denial with a bad token, and confirm blocked outbound access, timeout,
output limits and instance teardown on that account.

## Checking a repair against withheld inputs

The optional `/verify` route accepts an existing bundle and a patch for
that exact bundle. The operator sets a separate Worker secret named
`POTTY_CASES` with only the reviewed bundle ID and one to four additional
examples. The ID is shown in the preview. For the repair demo the secret
can have this shape with the ID filled in.

```json
{
  "base": "REPLACE_WITH_EXACT_BUNDLE_ID",
  "cases": [{ "input": "404   missing\n", "expected": "missing\n" }]
}
```

Use distinct synthetic inputs within the Worker secret size limit.
Provision them separately from the client. A missing, stale or invalid
suite fails before any guest is created. The operator can rotate the suite
independently of the proposal.

```sh
node client.mjs https://private.example.invalid/verify failure.json patch.json
read-worker-secret | node client.mjs https://private.example.invalid/verify failure.json patch.json --approve HASH
```

Review both scripts and the public case before approving. Verification
costs up to six sequential containers. First reproduce the recorded
failure, then run the candidate against the public example, then run
one fresh guest per withheld input. Each guest sees its own input.
Every expected file stays with the verifier. The response includes
the base ID and patch digest, baseline agreement (`matches`), public
success (`publicPassed`) and overall success (`passed`). The client
exits 0 only for overall success, 1 for a failed check and 2 on error.

Passing a finite suite cannot guarantee general correctness. Treat
cases as test data. Adaptive queries or timing can reveal information
about them even with aggregate results. Keep this service private.
