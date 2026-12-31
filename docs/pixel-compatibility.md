# Offline PixelGUI compatibility check

This opt-in Linux smoke runs two real PixelGUI examples and the terminal-browser
CLI in disposable PTYs. It uses Potty’s [terminal graphics](terminal-graphics.md)
adapter and its own generated HTML page. It runs outside the default CI suite.

## Supply a local build

Use a trusted, disposable pnpm build of
[zenbu-labs/terminal-browser at 4cf3a4c](https://github.com/zenbu-labs/terminal-browser/tree/4cf3a4cf1c08c21935958e1341e276e6552adb0b).
The tested Linux x64 build includes
[PixelGUI 0.0.20](https://github.com/zenbu-labs/terminal-browser/tree/4cf3a4cf1c08c21935958e1341e276e6552adb0b/pixel)
and its [patched Electron 45.8.2](https://github.com/zenbu-labs/terminal-browser/blob/4cf3a4cf1c08c21935958e1341e276e6552adb0b/pixel/packages/pixel/package.json).
The upstream Linux x64 archive marker was
`05d0503e2bf498c35d7aa44be1d1c3f5bd65102341164403d606ddfb2c37392a`.
Verify your inputs independently.

1. In the disposable build, set the left WebView’s fixed URL in
   [composed](https://github.com/zenbu-labs/terminal-browser/blob/4cf3a4cf1c08c21935958e1341e276e6552adb0b/pixel/examples/composed/src/main.tsx#L119-L124)
   to `file:///lab/input.html` before compiling. The harness checks the
   compiled entry. The right view keeps its bundled page. The hello example
   and CLI accept a local page as an argument.
2. Keep the upstream workspace layout and pnpm links. Provide compiled
   `dist` trees for `pixel/packages/pixel`, `pixel/examples/{hello,composed}`,
   `shared`, `browser` and `cli`. Include the assets, migrations, Linux
   `pixel/packages/native/linux-<arch>/pixel.node` and
   `pixel/packages/pixel/electron/dist/pixel` with its runtime.
3. Use Potty’s development shell on a machine with `/usr/bin/bwrap`,
   unprivileged user namespaces, the runtime libraries and a working Electron
   sandbox. If unavailable, skip this opt-in check. Keep host security
   settings unchanged.

```sh
pnpm build:runtime
node testbench/pixel-compatibility.ts --build /absolute/path/to/terminal-browser
```

For a second run through the local
[SSH socket pair](terminal-graphics.md#synthetic-ssh-transport), add
`--ssh-fixture /absolute/path/to/test-ssh`. This selects only the three
inline cases. The file and shared-memory mounts stay outside the sandbox.

## Read the result

Without the SSH option, expect nine passing summaries, one per app and transport. The ordinary VT
negotiates inline data. A second VT negotiates private shared memory.
A third requests file transport, exercising both reusable and temporary
files. The harness checks the actual image commands separately from probes.

Each run samples a pixel through the visible image placements at the click
point. Five distinct colors must appear in order on initial load, click,
`k` press, `k` release and a resize from 80 × 24 to 92 × 26 at 9 × 18 pixels
per cell. After Ctrl+C in the examples or Ctrl+Q in the browser, it checks
the exit status, primary screen, cursor, cleared images, mouse mode and
ordinary keyboard encoding. This tests VT snapshots. Canvas rendering and
physical input require their own checks.

The harness downloads nothing. Bubblewrap isolates the network, clears
the environment and mounts selected build outputs and system libraries
read-only. Each child has a temporary home and sets its own file creation
mask to `077`. Private runs share only two fresh writable exchange folders
with the adapter. Each case stops after 30 seconds or 4 MiB of PTY output.
The harness discards temporary state and prints counts without retaining
PTY traces or images.
