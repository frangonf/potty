# Optional Cloudflare filter runner

This single-operator Worker is separate from the terminal gateway, static
preview and local SDK. It runs only the [version 3 shell filter](../../docs/filter.md).
Use trusted scripts and synthetic data. The endpoint receives the complete
bundle including the expected file. Only the script and input enter the
guest. No host paths, transcripts or credentials are mounted.

## Local checks

In the development shell, run these from `services/verifier`. The nested
pnpm workspace keeps Worker dependencies out of the shipped clients.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

Tests inject the container and file interfaces. They exercise validation,
approval, staging, output limits, comparisons and cleanup. To dry-run the
image and Worker build with a local Docker daemon, run
`pnpm dlx wrangler@4.177.0 deploy --dry-run` in this directory. Live testing
needs a paid Cloudflare account with Containers enabled, Docker and a
separate test environment.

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
instance and returns only comparison metadata. It sets UID 65534 and
mode 0444 on the inputs for compatibility. With the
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
