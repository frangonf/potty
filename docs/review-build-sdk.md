# Build review artifacts from Node

The private `@potty/session` package exposes a Node-only ESM entry at
`@potty/session/build`. Use the same reviewed package tarball as the browser
client. This entry imports only Node built-ins. An embedder needs no
workspace checkout, Unkernel installation, framework or hosting provider
to use it. It has no CLI, does no publishing and never boots Linux.

Use [the pinned toolchain](development.md#toolchain) to build the SDK.
Keep guest images and SDK assets separate from PR artifacts. The
[asset installer](../packages/session/src/assets.d.mts) installs browser
workers and notices. Supply the guest disk independently and complete
[source and notice review](review-sources.md) before distribution.

## Build job

Build the project in an unprivileged, disposable CI job. Prepare a
[review directory](review-artifact.md) with `app.json`, `dist/index.html`
and a `server/` tree containing runtime files. Include only synthetic seed
data. Then write the artifact to a new file outside the input.

```js
import { writeFileSync } from 'node:fs'
import { packReview, inspectReview } from '@potty/session/build'

const bytes = packReview('review-output')
const { runtime, services } = inspectReview(bytes)
console.log(runtime, services, bytes.length)
writeFileSync('review.bin', bytes, { flag: 'wx', mode: 0o600 })
```

`packReview` reads the existing regular files and returns a canonical
`Uint8Array`. It never runs project commands. `inspectReview` validates
the binary and returns the format version, runtime and service names.
Treat both the build's log and output as untrusted. A trusted publisher
must independently recheck the bytes, repository, revision and expiry.

## Trusted static publisher

Use a separate trusted process. Read only a bounded artifact from the
build. Supply the release identity and policy from the verified review
event. The example creates the optional [public file index](review-layer.md)
only when the operator selected public access.

```js
import { hash } from 'node:crypto'
import {
  buildReviewLayer,
  inspectReview,
  reviewMetadata,
} from '@potty/session/build'

export function publication(bytes, trustedRevision) {
  inspectReview(bytes)
  const { repository, pr, sha, expiresAt, visibility } = trustedRevision
  const metadata = reviewMetadata({
    version: 1,
    repository,
    pr,
    sha,
    digest: hash('sha256', bytes),
    bytes: bytes.length,
    expiresAt,
    visibility,
  })
  const json = JSON.stringify(metadata)
  const id = hash('sha256', json)
  return { id, json, bytes, layers: buildReviewLayer(id, metadata, bytes) }
}
```

`reviewMetadata` checks fields and rejects expired metadata. Authorization,
maximum lifetime, trusted publication storage and removal remain the
publisher's responsibility. The canonical JSON bytes include no trailing
newline. Preserve their exact order and contents. For public hosting,
write the binary and any optional index before the metadata. For private
hosting, keep both objects behind the required access checks.
`buildReviewLayer` returns `undefined` for private or small artifacts.

## Trusted runtime installer

Choose the ARM64 image, digest-bound profile and memory setting independently
of every PR. The path passed to the builder is a root-relative URL on the
trusted host. Use simple ASCII path segments without escapes, dot segments,
credentials, queries or fragments. The following example reads operator-owned
inputs and returns objects for a static installer.

```js
import { readFileSync } from 'node:fs'
import { buildDiskPlan, buildReviewWarm } from '@potty/session/build'

const image = readFileSync('runtime/base.erofs')
const profile = JSON.parse(readFileSync('runtime/profile.json', 'utf8'))
const disk = buildDiskPlan(image, '/runtime/base.erofs', profile)
const pack = buildReviewWarm(image, disk, undefined, 384)
if (pack) {
  disk.template = pack.template
  // Install pack.bytes at pack.template.url on the same origin.
}
// Install image at disk.url. Pass disk to the browser's createEnvironment.
```

The optional profile has `bytes`, `sha256` and `ranges`. Each range is an
`[offset, length]` pair in first-use order. The builder checks the image
length and SHA-256, rejects non-finite, overlapping or out-of-bounds ranges,
and hashes the entire disk as contiguous ranges. Each output range stores
`[length, SHA-256]`. The output `prefetch` array refers to those range
indices. An omitted profile produces a valid demand-loaded disk with no
startup pack. A mismatch fails rather than selecting offsets for another
disk.

| Input         | Bound                               |
| ------------- | ----------------------------------- |
| Image         | 4 KiB to 1 GiB, aligned to 4 KiB    |
| Profile       | At most 512 ranges and 64 MiB total |
| One range     | 4 KiB to 512 KiB, aligned to 4 KiB  |
| Complete plan | At most 4,096 ranges                |
| Guest memory  | 256 to 1,024 MiB, default 384 MiB   |

`buildReviewWarm` takes the original disk plan before a template is attached.
It verifies every range digest against the image. It returns `undefined`
without prefetch entries, otherwise `{ bytes, template }`. By default the
pack URL contains its own content digest. An explicit pack URL must differ
from the disk URL. Match the launch memory setting. Keep serving the
original image with exact byte ranges even if the [startup pack](review-warm.md)
is installed. The pack contains read-only disk slices and no guest memory.
These helpers create digests for the supplied bytes. They do not authenticate
the origin of the image or make an unknown guest safe.

### Let the guest start reading during download

Use `splitReviewWarm(disk, pack)` with the original plan and the output
of `buildReviewWarm`. Install the files at the returned paths. Give the
browser a single copy of the plan with `segments` attached. The builder
rejects a plan that already specifies either `template` or `segments`.

```ts
import { splitReviewWarm } from '@potty/session/build'

if (pack) {
  const { files, segments } = splitReviewWarm(disk, pack)
  for (const file of files) await installAsset(file.url, file.bytes)
  disk.segments = segments
}
```

Here `installAsset` writes to the host's trusted static asset directory.
The returned byte arrays are views of the original pack. Keep them immutable
during installation. The same browser entry accepts a plain plan, a single
pack or [independently verified parts](review-segments.md). Keep the
original image available in all three cases.

## Check the private package

From the repository root with locked dependencies, run

```sh
pnpm build:sdk
node --test testbench/review-build.test.ts
node testbench/review-build-consumer.ts
```

The [packed consumer](../testbench/review-build-consumer.ts) extracts a
fresh SDK tarball, typechecks a project using only the ES library and
runs the Node entry with external imports restricted to built-ins.
It exercises synthetic directory packing, inspection, a public layer,
disk and startup pack generation, link rejection, CLI exclusion and the
browser export condition. No actual Linux disk, browser or external
service is required.
