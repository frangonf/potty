# Offline command shell example

Try one persistent guest in a custom DOM grid and the React panel.
Run `cd /tmp`, set a variable, then check it from another submission.
Use the command box for multiline scripts. Use **Program input** for
keystrokes while a program runs. Try `top`, switch views and press
`q`. **Stop shell** destroys the temporary guest and its files.

Capture starts disabled. Enabling it requests a plain PTY interval
for each following submission in this shell. Output may include input
echoes or another writer. Use synthetic data. See the
[API and migration guide](../../docs/external-sdk.md) for limits.

## Check the consumer

From a Potty checkout with [development dependencies and Chromium](../../docs/testing.md#run-the-automated-checks)
installed, run `pnpm bench:sdk-shell`. The [test](../../testbench/sdk-shell.ts)
builds a fresh consumer outside the workspace. It uses two private
archives and ordinary React dependencies. Playwright intercepts every
request and supplies the example and its matching guest assets locally.

## Build it outside Potty

1. [Pack both SDK packages](../../docs/react-workspace.md#build-and-install-the-sdk-packages)
   at the same revision. Copy `app.tsx`, `index.html` and `build.mjs`
   into a new project with a private package manifest.
2. Install both tarballs, React and the build tools in that project.
   The test uses these versions.

```sh
pnpm add /path/to/potty-session-1.0.0-rc.1.tgz /path/to/potty-react-1.0.0-rc.1.tgz
pnpm add react@19.3.1 react-dom@19.3.1
pnpm add -D typescript@7.1.2 esbuild@0.28.2 @types/react@19.3.4 @types/react-dom@19.3.0
pnpm exec node build.mjs
```

3. Serve `dist/` as the root of your local static site. Use a JSPI-capable
   browser and serve WASM as `application/wasm`. The build refuses an
   existing `dist/` before writing any files there. Choose a fresh output
   directory to keep the JS, worker, WASM and notices together.

The custom renderer demonstrates sparse styled cells, a cursor, the
alternate screen, focus and primary-button mouse reports. A full input
surface would also need application-specific selection, scrolling,
accessibility and touch controls. The existing React panel is an
optional second view of the same controller.
