# Embed a Linux framebuffer

The experimental `@potty/session/experimental/graphics` entry opens a
single offline Linux process inside a dedicated module worker. The caller
owns the worker, canvas, application, input bindings and presentation
schedule. The SDK owns the Linux runtime, verified asset loading,
read-only image, virtual keyboard and virtual tablet. It has no dependency
on the review workspace or React. No display starts on import.

For a complete external consumer, try [Mosaic](../examples/sdk-graphics/README.md).
The installer imports `@potty/session/assets`. Only the worker imports
`@potty/session/experimental/graphics`. The page gives the worker an
`OffscreenCanvas`, so pixels stay in the worker and only input and status
cross the page boundary.

## Integration

Use the [private SDK packages](../packages/session/) and install the
matching guest assets through `@potty/session/assets`. Bundle the module
worker separately from the page. Put the kernel and any host-selected
program on the worker's origin and pin the digest of the program in the
trusted build. Set `kernel` if the installation path differs from the
worker's directory. Keep every guest device within a disposable worker.

```ts
// Inside the trusted module worker. The digest is an installer input.
import { openFramebuffer } from '@potty/session/experimental/graphics'

const guest = await openFramebuffer({
  kernel: '/potty/unkernel.wasm',
  size: { width: 800, height: 450 },
  memoryMiB: 128,
  file: {
    url: '/apps/studio',
    name: 'studio',
    sha256: studioDigest,
    executable: true,
  },
  argv: ['/tmp/studio', 'mosaic'],
  signal: owner.signal,
})
```

Read both `guest.stdout` and `guest.stderr`, or cancel the streams you
do not need. `guest.stdin` accepts strings and bytes. A process using
`/dev/fb0` must produce a frame before `guest.frame()` returns pixels.
Frame data is a fresh RGBA array suitable for `ImageData`. Transfer its
buffer to the page and wait for the renderer to acknowledge presentation
before sending another frame. If the worker owns the canvas, draw the
pixels there before granting the next frame. Avoid polling when the display is hidden.
The [lab worker](../examples/graphics/worker.ts) shows two ways to get a
frame notification, through a byte on stdout and a Qt frame-swap log.

The [standalone worker](../examples/sdk-graphics/worker.ts) uses Mosaic's
own protocol. The program sends `f` on stdout when its pixels are stable
and waits for `n` on stdin before the next update. Other guest applications
can use their own synchronization mechanism.

Send selected physical key codes with `guest.key(code, down)` and
absolute coordinates in [0, 1] with `guest.pointer(x, y, down)`. Use a
focused input surface and call `guest.release()` on blur or lost capture.
The [lab](../examples/graphics/graphics.ts) handles pointer scaling,
keyboard selection, fullscreen, and moving a single live canvas to a tab.
`guest.resize({ width, height })` requests a new mode on the next open of
the framebuffer. Applications that hold it open must scale the canvas
or restart. The Qt example uses scaling.

## Ownership and limits

- Call `guest.dispose()` when finished, then terminate the worker. Aborting
  the owner signal cancels a startup in progress or disposes the running
  kernel. Both also stop pending disk reads. A worker termination deadline
  bounds an unresponsive boot or shutdown. Await `guest.ended` for the
  program exit code or null on disconnect.
- Use an explicit memory budget between 128 and 1024 MiB. Display dimensions
  must be integers between 64 and 2048 pixels with at most 2,073,600 total
  pixels. The selected program may have narrower limits.
- A single verified file of at most 16 MiB can be installed in `/tmp`.
  An optional read-only `ReviewDisk` supplies other runtime files via
  verified same-origin ranges. No network backend, host mount, microphone,
  camera, GPU, sound or USB device is attached.
- This is a reduced research interface for trusted hosts. Do not feed
  untrusted PR configuration into it. It makes no promise of desktop
  compatibility. Review distribution and source obligations for each
  image before hosting. See the [lab notes](../examples/graphics/README.md).

## External consumer check

With the SDK built and `POTTY_GRAPHICS` set to the compact
[graphics build](../nix/graphics.nix), run `node testbench/graphics-sdk.ts`.
The check installs the archive in a separate project, verifies bundle
inputs stay inside that project and checks both corrupted program and
kernel responses. It cancels an outstanding boot, verifies actual guest
pixels after keyboard, pointer and touch actions, stops the worker and
checks that a fresh guest starts with the original drawing.
