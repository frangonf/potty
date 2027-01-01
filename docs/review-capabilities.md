# Check a browser before opening a review

Use the small `@potty/session/capabilities` entry before importing the guest
runtime. It has no imports. It reads feature availability in the current
window without creating a worker, registering a service worker, fetching a
URL or opening a cache.

```ts
import { reviewCapabilities } from '@potty/session/capabilities'

const features = reviewCapabilities()
if (features.execution) {
  // Offer a local guest after validating the artifact and obtaining approval.
  const { createEnvironment } = await import('@potty/session/environment')
}
if (features.display) {
  // A local guest or a different approved provider can back the display.
  const { mountPreview } = await import('@potty/session/preview')
}
```

For a detached editor call `reviewCapabilities(editorWindow)` with its
own trusted window. A server-side render or inaccessible frame reports
unavailable features. A host may still inspect an artifact without
launching a guest.

| Field          | Meaning                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| `execution`    | Secure browser context with the shared prerequisites, a dedicated worker and WebAssembly JSPI.                     |
| `display`      | Secure browser context with the shared prerequisites and service worker registration API.                          |
| `uploads`      | `native`, `bounded-fetch` or `unavailable`. See [upload behavior](review-browsers.md#write-through-the-sdk).       |
| `cacheStorage` | The Cache Storage API is visible. The runtime treats individual failures and eviction as cache misses.             |
| `missing`      | List of absent features, including optional ones for the intended use. Check the relevant boolean for each action. |

Both actions check the window, secure context, Web Crypto, message
channels, streams, Fetch, cancellation and promise APIs. The guest also
requires `worker` and `jspi`. A separate preview requires `service-worker`.
A remote display can work without local WebAssembly support. A headless
guest in a browser window can work without a display.

Availability is a hint for choosing controls. It cannot determine whether
the other origin permits service workers, the browser will allow a popup,
an embedded storage partition is usable or the device can allocate the
requested memory. Handle asynchronous startup and [display failures](review-preview-lifecycle.md).
This function never approves a request, tests an untrusted app or contacts
a candidate peer.
