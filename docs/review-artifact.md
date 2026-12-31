# Build an application review

An unprivileged CI job prepares the files. Use the project's own build steps
and a clean, synthetic seed database. Copy only files intended for every
reviewer into a fresh output directory. Reviewers receive **all** of these
bytes, including source maps, scripts and seed data. Keep credentials and
production data out of the build. Do not mount a home directory.

```text
out/
  app.json
  dist/index.html
  dist/client.js
  server/index.mjs
  server/seed.db
```

[app.json schema](../specs/review.schema.json) for a compiled frontend with
an HTTP API and a browser-editable file:

```json
{
  "version": 1,
  "runtime": "node",
  "memoryMiB": 384,
  "services": {
    "api": {
      "argv": ["/usr/local/bin/node", "index.mjs"],
      "port": 3000,
      "paths": ["/api"],
      "health": "/api/notes"
    }
  },
  "preview": { "service": "api", "layout": "split" },
  "network": "offline",
  "editable": ["index.mjs"]
}
```

For a complete working example, use the [local review CLI](review-cli.md).
For a custom packer or installer, use the [Node SDK](review-build-sdk.md).

Run the packer from a trusted Potty revision on the unprivileged runner.
It needs Node 26 and no installed packages. The existing
[branch layout](../examples/branch/README.md#package-another-app) also works.

```sh
node packaging/review.mjs pack out review.potty
node packaging/review.mjs inspect review.potty
```

To try it without a publisher, start the [review site](../apps/review/README.md),
choose **Open review → Open file**, select `review.potty` and inspect the
commands before starting. The site needs a matching installed runtime.
The [embedded example](../examples/sdk-environment/README.md) reads the same
file through the public SDK.

Use one to eight services. Each gets `PORT`, a unique unprivileged guest
loopback port, arguments with an absolute guest executable and an optional
working directory `cwd` relative to the unpacked server root. Use forward
slashes. Each route covers the exact path and subpaths. More specific
routes take precedence. List other service names under `dependsOn`.
Dependencies must start without cycles. Set `health` to a path that
returns a successful response. Omitting it only checks for an HTTP reply
at `/`. Use `restart: "on-failure"` for bounded automatic recovery. The
default is `never`. An optional `development` names a separate service
that runs only after a developer chooses that mode.

Select only regular editable files under `server/` with relative names.
The SDK limits these to 32 files and 1 MiB together. It treats file
selections as a convenience for review and patch export. A guest shell
can access its own whole filesystem. See [service logs and file
handling](review-output.md) for byte limits, restart behavior and how
the editor treats links and replacements. Use Linux ARM64 dependencies for
the pinned image. Node and FastAPI have different runtime images.

## Wire format

A v1 artifact starts with the eight ASCII bytes `POTTY01\n`, the unsigned
big-endian 32-bit length of the UTF-8 header, then the header and the raw
files in inventory order. The canonical header contains the normalized
manifest and a list of path and size pairs. Entries are sorted by path.
A size is a byte count. No padding or trailing data is allowed.
Use the [shared protocol implementation](../packages/protocol/src/review.ts).

The size limit is 64 MiB total, including at most 1 MiB of header and 4,096
regular files. No symlinks, overlapping paths, hidden components or archive
extraction. The packer blocks several common key filenames as a precaution.
It cannot detect secrets in arbitrary bytes. Authenticate the metadata
through the trusted publisher and verify the full digest before use.
