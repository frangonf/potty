# Embed Mosaic in a page

The browser runs the [SDL3 drawing program](../graphics/studio.c) in
disposable ARM64 Linux. The page transfers its canvas to one module
worker. The worker opens the graphics device and paints there. No React,
review workspace, separate terminal or display server is required.

## Check the packed SDK

From a trusted checkout with the [repository toolchain](../../docs/development.md#toolchain)
and Chromium available, run

```sh
pnpm build:sdk
export POTTY_GRAPHICS="$(nix-build --no-out-link nix/graphics.nix)"
node testbench/graphics-sdk.ts
```

The [check](../../testbench/graphics-sdk.ts) installs a local SDK archive
offline outside the workspace. It typechecks the page and worker separately,
uses the checkout's build tools and serves the result to an isolated
Chromium profile through intercepted requests. Pass `--build-only` for the
installation, type and bundle checks without a browser.

## Try it in an independent project

After the SDK and compact guest build above, start in the checkout root.
Use a fresh project so the build can create its own `dist/`.

```sh
consumer="$(mktemp -d)"
pnpm --filter @potty/session pack --pack-destination "$consumer"
cp LICENSE examples/sdk-graphics/build.mjs examples/sdk-graphics/index.html \
  examples/sdk-graphics/main.ts examples/sdk-graphics/worker.ts "$consumer/"
cd "$consumer"
printf '%s\n' '{"name":"mosaic-consumer","private":true,"type":"module"}' > package.json
pnpm add ./potty-session-*.tgz
pnpm add -D typescript@7.1.2 esbuild@0.28.2
pnpm exec node build.mjs "$POTTY_GRAPHICS"
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

Open `http://127.0.0.1:8080/` in Chromium with WebAssembly JSPI and
OffscreenCanvas. Choose **Start Mosaic**. Tap a swatch and a tile or
focus the canvas and use digits 1–7, arrows and Space. Use 0 to erase.
**Stop** releases the worker and discards the drawing.

The build pins the program digest from a trusted local input, installs
the SDK's matching kernel assets and copies the notices. Keep the example
private. Review source and license obligations before any redistribution.
See the [graphics SDK guide](../../docs/graphics-sdk.md) for the worker
API, limits and application-specific frame protocol.
