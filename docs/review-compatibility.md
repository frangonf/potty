# Browser Linux service compatibility

[Parcel board](../examples/review-compat/README.md) exercises the preview
and environment APIs with three Linux services in one 512 MiB browser guest.
This is a synthetic integration test. It uses the existing Node guest image
and the ordinary review artifact packer. Run `pnpm demo:review:services`
and select **Parcel board** to use it from the review workspace. The
standalone SDK test below runs independently of that workspace.

## Reproduce

Use the [development shell](development.md), the repository's locked root
dependencies and a test Chromium build supporting WebAssembly JSPI.
From the repository root, `pnpm bench:review-services` installs the
isolated dependency graph and runs both the standalone host and the
multi-service workspace test. To run just the standalone check, use the
following commands.

```sh
pnpm build:sdk
(cd examples/review-compat && pnpm install --frozen-lockfile --ignore-scripts --prod)
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
export POTTY_REVIEW_COMPAT="$(nix-build --no-out-link nix/review-compat.nix)"
pnpm exec tsc --project examples/review-compat
node --test testbench/review-compat.test.ts
node testbench/review-compat.ts
```

The dependency setup may populate package caches. The browser test uses a
fresh temporary directory under `.potty-dev`, an isolated headless profile
and a loopback-only demo server. Frontend and service code come from the
fixture. The host page imports the built SDK's public environment and
preview entry points. The report includes Chromium and Go versions,
artifact size and SHA-256, runtime image SHA-256, and successful checks.
Set `POTTY_TRACE=1` for browser console diagnostics. Deliberate negative
checks produce HTTP 400, 404 and 409 responses.

## Verified paths

The nine checks passed on headless Chromium 161.0.8219.4 on Linux x64,
with Linux ARM64 in the guest. The synthetic review weighed 7,179,376 bytes.
Its SHA-256 was `846519b461a91a1a97af3b855058a4f26a2c386e69f7504afb632ed7c0867539`.
The separate Node disk had SHA-256
`c280d8319fc6493391fe24746dd068c1efba97c24e240d3c22381762e4187ff3`.

| Component                              | What the browser test checks                                                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Go 1.27.5, Linux ARM64                 | The guest serves JS and CSS over HTTP. The test reads the runtime identity and verifies HEAD, missing files and a four-byte range with status 206 and Content-Range.                      |
| Vue 3.5.48                             | The browser loads the compiled runtime through the guest static service, renders the seeded parcel, adds another and displays live scanner updates.                                       |
| Express 5.3.0                          | A Node process handles JSON reads and writes and rejects a missing parcel label. Restarting Express clears its in-memory list.                                                            |
| Hono 5.0.7 with the Node adapter 2.2.0 | A separate Node process streams two named events with IDs to the browser's native EventSource. A Fetch reader consumes two records incrementally.                                         |
| Cancellation and restart               | Cancelling a Fetch reader reaches the guest's Hono abort callback. The scanner rejects a second scan while busy. Restarting Hono clears its abort counter and preserves the Express list. |
| Guest lifecycle                        | Reset restores the initial parcel. Stop removes the display and terminates the dedicated guest worker.                                                                                    |

Both streaming tests require a client POST **after** the first record to
release the second. A response buffered until completion cannot pass.
The scanner permits one active scan and expires it after 30 seconds.

This evidence covers one pinned guest and Chromium build. It does not
establish Vue development-server or hot-reload compatibility, long-running
SSE reconnection or replay, general Go compilation inside the guest, native
Node addons, heavy concurrent loads or other browsers. No startup or
throughput targets are inferred from this test.
