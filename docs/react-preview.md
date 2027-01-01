# Embed an application preview in React

`@potty/react/preview` provides `PottyPreview` for an existing browser
environment. The component owns one isolated application display.
Your application owns the environment, its permissions and its lifetime.
The preview entry imports React and the public `@potty/session/preview`
adapter. It can be bundled independently of the terminal panel.

## Set up the display site

[Pack and install both private SDKs](react-workspace.md#build-and-install-the-sdk-packages)
at the same revision. From a trusted installer, copy the bootstrap assets
to a new directory. Serve its contents at the root of a separate
cookie site with wildcard HTTPS and the
[display isolation policies](review-preview-lifecycle.md).
Allow the display site in the host's frame policy. Keep host cookies,
API credentials, tokens and other applications off the display site.

```js
import { copyPreviewAssets } from '@potty/session/assets'

await copyPreviewAssets('display', {
  hostOrigin: 'https://work.example.com',
})
```

## Show a running environment

Mount after the environment is ready. This example uses a service
called `docs` and the path `/`. Omit `service` to use the application's
ordinary routing. The frame title describes its contents for assistive
technology.

```tsx
import { useState } from 'react'
import { PottyPreview, type PreviewStatus } from '@potty/react/preview'
import type { Environment } from '@potty/session/environment'

export function Docs({
  environment,
  signal,
}: {
  environment: Environment
  signal: AbortSignal
}) {
  const [revision, refresh] = useState(0)
  const [status, report] = useState<PreviewStatus>({ state: 'loading' })
  return (
    <>
      <button
        type="button"
        onClick={() => refresh((n) => n + 1)}
        disabled={signal.aborted || environment.signal.aborted}
      >
        {status.state === 'error' ? 'Retry' : 'Refresh'}
      </button>
      <output>
        {status.state === 'error' ? status.error.message : status.state}
      </output>
      <PottyPreview
        className="preview"
        title="Documentation"
        environment={environment}
        signal={signal}
        service="docs"
        path="/"
        createOrigin={() => 'https://' + crypto.randomUUID() + '.example.net'}
        refreshKey={revision}
        onStatus={report}
      />
    </>
  )
}
```

`className`, `id`, `style` and `aria-busy` apply to the wrapper. Set the frame's
dimensions with CSS. The SDK supplies the iframe source, sandbox and
referrer policy.

```css
.preview > iframe {
  display: block;
  width: 100%;
  height: 28rem;
  border: 0;
}
```

## Ownership and cancellation

- Every `createOrigin()` call must return a fresh, unpredictable origin,
  even during development StrictMode effect replay. The component rejects
  consecutive reuse within the same instance. The host is responsible
  for uniqueness across all components, tabs and sessions.
- Keep the environment object stable. Replacing the environment, its
  generation signal, the optional owner signal, the path, the service or
  the title opens a new display. Render again after a guest reset with
  the new generation. Updating inline callbacks leaves the frame intact.
- Change `refreshKey` to reload. A connected display keeps its origin,
  cancels old requests and waits for the replacement frame. A failed
  display or a shell still handshaking gets a fresh origin. If another
  refresh intervenes, only the current load can report readiness.
- `onStatus` reports `loading`, `ready`, `closed` or `error`. Successive
  loads without an intervening result share a single `loading` notification.
  An error includes an `Error` object. Readiness covers the entry document. A
  guest application may still be fetching data. A guest HTTP error page
  can also be displayed successfully.
- Aborting the owner signal or the current environment generation revokes
  the display and reports `closed` once. This includes failed mounts waiting
  for a retry, even when the origin factory failed before creating a frame.
  Supply a live signal and render again to reopen the display. Unmounting
  releases the view without calling back into the old owner. The component
  never disposes Linux.

See the [independent consumer](../examples/sdk-react-preview/Example.tsx).
With the SDK built and Chromium configured, run
`node testbench/react-preview.ts`. It packs both packages in a temporary
project, typechecks their public API and renders a synthetic service in
a real isolated loopback preview under React StrictMode.
