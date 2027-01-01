# Reusing public application files across pull requests

A public static publisher can add one small index beside a [review
artifact](review-artifact.md). When the reviewer opens another revision,
the browser can reuse unchanged frontend bundles, dependencies and seed
files from the same public repository. The artifacts still work independently.
No service, extra package installation or server-side deduplication is required.

**Use only for deliberately public files.** Public bytes can persist on the
reviewer's device after a review expires. Anyone with access to that browser
profile may be able to recover them. Every new load requires fresh, unexpired
metadata. The cache grants no right to open an expired or private review.
Local artifacts, user edits, process memory, private publications and access
credentials never enter this cache.

## Static publisher

For the [directory publisher](review-static.md), set
`POTTY_PUBLIC_LAYERS=1` for `publish` or `deploy`. Programmatic callers
can pass `{ publicLayers: true }` to `staticDirectory` as its third
argument. Build the trusted site with `--layers`. The two options are
independent. If either is absent, application downloads still work.

Build the index in the trusted publisher from the same verified bytes used
for the normal publication. The [Node helper](../packaging/review-layer.mjs)
needs no npm packages. It accepts a canonical publication from
`prepareReview` or `publishReview` and the original review binary.

```js
import { buildReviewLayer } from './packaging/review-layer.mjs'

const index = buildReviewLayer(id, metadata, bytes)
```

The function returns a Buffer or `undefined` for private publications and
artifacts without eligible blocks. It rejects expired public metadata,
mismatched IDs, lengths or SHA-256 digests and malformed artifacts. The
review ID is the SHA-256 of the UTF-8 bytes of `JSON.stringify(reviewMetadata(metadata))`.
Changing the revision or expiry produces a new ID even for identical files.

When your static provider supports the optional index, write these objects
in a fresh publication directory, or use immutable conditional writes.

1. Save the verified binary at `/reviews/<id>.bin`.
2. If present, save the Buffer at `/reviews/<id>.layers` as
   `application/octet-stream`.
3. Install canonical `/reviews/<id>.json` last. Remove metadata first on
   expiry, then remove the binary and the optional index.

Keep the staged PR upload and the two-file publishing interface unchanged.
Only the trusted provider generates the index. Never accept one from a PR.
Providers without index support can continue to serve the normal pair.

Serve uncompressed `.bin` bytes with exact, single HTTP range support.
The reader checks `206` and the full `Content-Range` value. If the origin
ignores a range and sends the whole object with `200`, the reader can use
that response after verification.

## SDK reader

Opt in on a host serving public indexes.

```ts
import { loadReview } from '@potty/session/environment'

const { metadata, artifact } = await loadReview(id, signal, {
  publicLayers: true,
})
```

The normal loader downloads and verifies metadata before calling the
[internal reader](../packages/session/src/review-layer.ts).
`tryPublicLayer(id, metadata, signal?)` returns the complete verified
`Uint8Array`, or `undefined` to use the ordinary binary download. It never
opens a cache or requests an index for private metadata. Abort and expiry
stop the load. A missing or malformed index, unsupported storage or invalid
range reply leaves the ordinary download available.

The index supplies no URL or filename. The reader builds only the two
same-origin requests `/reviews/<id>.layers` and `/reviews/<id>.bin` from
the validated ID. Both omit credentials, bypass the HTTP cache and reject
redirects. Metadata and authenticated private downloads retain the normal
loader's policy. All cache hits must match the declared size and SHA-256.

## Bounds and verification

The [file layout](../packages/protocol/src/review-layer.ts) starts each file
at its own first byte. It splits files into at most 1 MiB per block. Files
and trailing fragments below 4 KiB travel normally. The 256 largest blocks
qualify, with earlier offsets breaking ties. Changes to the header or to
another file's size can move an unchanged block without changing its key.

The binary index starts with eight ASCII bytes `POTTYL1\n` and the 32 raw
bytes of the review ID. Each subsequent 40-byte record contains an unsigned
32-bit start offset and length in big-endian order, then the 32 raw bytes
of the block SHA-256. Records are ordered, non-overlapping and contained
in the binary. The complete index is at most 10,280 bytes.

The reader groups adjacent cache hits and keeps the seven largest runs.
This limits missing regions to eight HTTP requests. On an empty cache it
downloads the whole binary once. Before writing to Cache Storage, the
reader verifies the complete artifact digest from the publication metadata,
parses the canonical file inventory, recomputes the allowed spans and
checks every block hash. Changes to the index alone cannot authorize
storing the header or arbitrary slices.

Cache Storage uses a separate `potty-review-public-v1` cache. Keys on the
owner origin have the shape
`/.potty/review-public/<SHA256(repository)>/<size>/<SHA256(block)>`.
Only application keys in this namespace are evicted. Best-effort eviction
keeps the newest 256 keys within a 64 MiB payload budget. Storage operations
run at most four at a time per load. Quota errors, concurrent writers,
cancellation and slow storage can leave fewer or temporarily more entries.
The browser may evict all entries at any time.

## Check with synthetic inputs

```sh
node --test testbench/review-layer.test.ts
pnpm build:review --demo --vite --layers
node testbench/review-series.ts --cycles 2
```

The [tests](../testbench/review-layer.test.ts) use in-memory HTTP responses
and Cache Storage. One pair of PRs changes a small HTML file's length and
updates the backend. The second load skips 24,288 binary bytes from three
unchanged files and downloads a 160-byte index. The tests also cover
malformed ranges, changed cached bytes, forged hints, private and expired
metadata, denied storage, cancellation and eviction. These are payload
counts. An extra request for the index and several small range requests can
cost more time than a single download on high-latency connections.

On Linux x64 and Chromium 161.0.8219.4, the [browser
check](../testbench/review-series.ts) transferred 502,814 review bytes
for Field notes #258, including a 200-byte index. For #257 the browser
received 4,028 bytes in total, including two HTTP 206 responses containing
3,582 bytes of the binary. An invalid index forced one new 502,368-byte
binary download. These totals exclude runtime images and application
startup. The [Nginx check](review-nginx.md) also verifies a second read
using only byte ranges under HTTPS.
