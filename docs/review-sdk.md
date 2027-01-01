# Embed a runnable review

A review host can be an editor, a CI viewer or a page with a single
button. The [review workspace](../apps/review/README.md) is one consumer.
Your application controls when to run code, where to put the UI, which
files to keep and what a reviewer can share. A project can describe its
services, but permission decisions belong to the host.

## Pick the parts you need

[Build and install matching private archives](external-sdk.md#install-one-matching-build).
Use their public subpaths. Each entry ships TypeScript declarations.

| Task                              | Entry point                                                                     | Can run on its own                                      |
| --------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Prepare and inspect CI output     | [`@potty/session/build`](review-build-sdk.md)                                   | Node with built-in modules                              |
| Install workers and display files | [`@potty/session/assets`](review-preview-lifecycle.md#install-the-display-site) | Node during deployment                                  |
| Check the current browser         | [`@potty/session/capabilities`](review-capabilities.md)                         | No worker or network request                            |
| Inspect, start, edit and fork     | [`@potty/session/environment`](../examples/sdk-environment)                     | Browser with installed guest assets and a matching disk |
| Mount an app or open a tab        | [`@potty/session/preview`](review-preview-lifecycle.md)                         | Browser with a display site and a provider              |
| Render the same view in React     | [`@potty/react/preview`](../examples/sdk-react-preview)                         | React host using the same provider contract             |
| Use a shell or draw a terminal    | [`@potty/session`](external-sdk.md)                                             | Any compatible workspace                                |
| Combine two guest services        | [`@potty/session/composition`](review-composition.md)                           | Host that owns both environments                        |
| Share one HTTP application        | [`@potty/session/peer`](review-peer.md)                                         | Explicitly paired peers with the separate Iroh assets   |
| Approve outbound HTTP             | [`@potty/session/egress`](review-egress.md)                                     | Host with an enabled guest device and trusted gateway   |
| Connect a local application       | [`@potty/network/connect`](review-connect.md)                                   | Trusted host and paired CLI                             |
| Draw a Linux framebuffer          | [`@potty/session/experimental/graphics`](graphics-sdk.md)                       | Independent worker and canvas experiment                |

An offline review uses no GitHub client, package manager, React, native
daemon or relay on the reviewer's machine. Installed assets include the
runtime. Consumers never need private Potty modules or their own Unkernel
dependency.

## Add a view to an existing app

Install [guest assets](../packages/session/src/assets.d.mts) on the trusted
host and the [display site](review-preview-lifecycle.md#install-the-display-site)
on a dedicated wildcard domain on another cookie site. Never reuse a
display origin. Reserve that domain for disposable views and serve its
generated policies on every route.

Check [browser support](review-browsers.md). Read a user-selected file with
`readArtifact(file, { signal })`, or retrieve an authorized published
`artifact` with `loadReview(id, signal)`. Inspect the result with
`inspectArtifact(artifact.bytes)`, show its source, services and commands
and ask the user to start it. Use a [trusted disk plan](review-build-sdk.md)
matching the manifest. The following code runs **after** consent. The
caller owns the abort signal and supplies `nextOrigin` from its own
deployment configuration.

```ts
import {
  createEnvironment,
  type Artifact,
  type ReviewDisk,
} from '@potty/session/environment'
import { mountPreview } from '@potty/session/preview'

export async function showReview(
  container: HTMLElement,
  artifact: Artifact,
  disk: ReviewDisk,
  nextOrigin: () => string,
  signal: AbortSignal,
) {
  const environment = createEnvironment({ artifact, disk, signal })
  try {
    await environment.start()
    const display = mountPreview(container, {
      environment,
      origin: nextOrigin(),
    })
    await display.ready
    return {
      environment,
      display,
      async close() {
        display.dispose()
        await environment.dispose()
      },
    }
  } catch (error) {
    await environment.dispose()
    throw error
  }
}
```

The [complete example](../examples/sdk-environment/main.ts) also opens a
separate tab, refreshes the app and offers a file download. To present a
different backend, pass a provider exposing a `signal` and
`fetch(request, service?)`. A headless host can use
`environment.fetch(new Request('http://localhost/health'), 'api')`
without mounting a view. That URL names guest loopback inside the SDK.
Never send it to the browser's own `fetch`.

## Keep ownership explicit

- Keep one environment per running copy. Borrow `environment.workspace` or
  attach with `openShell(listener)` and `openLog(name, listener)`. Detach
  individual attachments when their pane closes. An unmounted React view
  leaves the guest and other views running.
- Listen to `onState` and dispose the returned subscription. Pass
  `onProgress` to measure startup. Strict startup rejects failed readiness.
  For a repair UI, use `startup: 'inspect'` and check
  `unavailableServices()` before offering each service.
- `display.refresh()` keeps the guest. Read the new `display.ready` after
  calling it. `restart(name)` and `reset()` invalidate the old environment
  signal and close its displays and grants. Recheck availability, then
  mount new displays on fresh origins. Never replay a failed write.
- `fork()` starts an independent owner with saved files and fresh processes
  and data. A [prepared interpreter](review-prepare.md) is single use.
  Dispose unused preparations and each fork separately. Stop a guest with
  `await environment.dispose()` even if the host is shutting down.
- [Inspect saved changes](review-edits.md) with `files()` and `patch()`.
  Choose files explicitly for `deriveArtifact`. Treat the result as a new
  untrusted file. Keep live memory and credentials out of exports.

## Verify the boundary

From a [development shell](development.md#toolchain) on Linux x64, run
`sh testbench/reviews.sh sdk`. The suite packs private archives, installs
consumers outside the workspace and runs them in a browser. It exercises
a nested editor, popup, two simultaneous live views, React Strict Mode,
shutdown, a local file and a standalone Node builder. For just the
framebuffer consumer, see [the separate graphics test](../examples/sdk-graphics).
