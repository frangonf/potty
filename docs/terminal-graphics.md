# Terminal graphics

The private canvas clients and the offline Linux guest can display inline
[Kitty graphics](https://sw.kovidgoyal.net/kitty/graphics-protocol/).
For an interactive app, attach a canvas first and wait for its
[display measurements](terminal-input.md). The PTY has no measured window
until a controller supplies one. A program can query support before drawing.
In a disposable shell try this small red square behind a word.

```sh
printf '\033_Ga=T,i=73,f=24,s=1,v=1,c=4,r=2,C=1,z=-1,q=2;/wAA\033\\text\r\n\r\n'
printf '\033_Ga=d,d=I,i=73,q=2\033\\'
```

Run the second line to remove the image. Use an unused ID in a real program.
The normal CLI attachment is a text view. A graphics-capable observer can
share its PTY, so a successful engine probe does not imply that every viewer
can show pixels. The CLI flags hidden graphics on a free row. A grid
comparison, including Dispatch, compares text, styles, modes and cursor.
It can consider two frames with different pictures equal.

## Where each operation happens

```text
PTY byte stream
  ├─ Ghostty VT ──────────── grid, scrollback, cursor, mode-aware input
  └─ APC G observer ─────── bounded decoder, frames and tracked positions
           │                      │
           └─ ordered PTY replies │
                                  ▼
                   snapshot + changed RGBA tiles
                          ├─ host manager / web gateway
                          └─ offline guest worker
                                  ▼
                   controller and read-only views
              background → lower images → glyphs → upper images
```

The pinned freestanding Ghostty build consumes APC strings but has native
graphics disabled. See its [build options](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/build_options.zig).
The sidecar feeds **all** original bytes to the VT. It recognizes the
7-bit Kitty introducer and terminator across arbitrary PTY reads. A narrow
adapter uses Ghostty's tracked grid references for scrolling, eviction and
reflow. Recheck that ABI and the graphics build flag when updating Ghostty.
Two protocol implementations must never answer one probe.

- The engine processes a query before later device attributes in the same
  read. Replies contain fixed status codes and numeric identifiers. A quiet
  level of 1 suppresses success and 2 suppresses both success and failure.
  A reply confirms an engine operation. It grants no permissions and proves
  nothing about shell commands, execution outcomes or a client paint.
- Inline transfers support RGB, RGBA, zlib on raw pixels and PNG, including
  indexed transparency and Adam7. PNG uses its own compression. Metadata,
  embedded profiles and animation extensions never reach a DOM loader.
  Treat channels as sRGB. There is no Display P3 profile conversion.
- Transmit, display, place and delete use `a=t,T,p,d`. Edits and appended
  frames use `a=f`, composition uses `a=c` and playback uses `a=a`. An
  overlapping copy within the same frame fails. A missing edit ordinal
  appends one frame. Image numbers select the newest surviving assignment.
  Internal IDs of unnamed placements cannot be used to address them.
- Chunk completion uses the final cursor position. A feature query can
  interleave with a transfer. Plain output, cancellation, reset and screen
  transitions abandon a partial upload. Primary and alternate placements
  stay separate. Virtual placements follow Unicode placeholder runs using
  the prescribed row and column marks, foreground ID and underline color.
  Relative parent placements are unsupported.
- DEC 2026 holds intermediate paints, including image edits. It does not
  delay replies. After 250 ms the next publication can recover from a
  missing end marker. Exit still flushes the last frame. Animations schedule
  at most one wakeup per display interval, with a 16 ms floor. Hidden,
  detached and static views do not require animation polling.
- A negative z-index puts the image below glyphs. Below −1073741824 it is
  also under explicit cell backgrounds. Nonnegative layers cover text.
  Within a layer higher image IDs draw later. Text remains selectable.

## Budgets and transport

| Resource             | Limit                                                                    |
| -------------------- | ------------------------------------------------------------------------ |
| Per fragment         | 512 header bytes and 4096 base64 characters                              |
| Pending upload       | One, up to 8192 chunks and 16 MiB + 128 KiB of binary input              |
| Decoded storage      | 16 MiB of RGBA across both screens and all frames per PTY                |
| Image dimensions     | 4096 pixels per axis within that byte budget                             |
| Images and animation | 64 images per PTY and 64 frames per image                                |
| Placement records    | 512 per screen, up to 2048 visible rectangles including placeholder runs |
| Snapshot assets      | 128 × 128 tiles with cropped edges, at most 3072 tiles                   |
| Host transfer        | Up to 24 MiB for asset messages, separate from the text frame            |

The decoded limit covers stored pixels. Decoder scratch space, the current
encoded tiles, in-flight frames and per-view canvas surfaces also take
memory. The store evicts unplaced images first, then least recently used
images. A frame that cannot fit alongside its own animation is rejected.
Eviction releases tracked references. The canvas drops absent assets and
disposes its surfaces on close.

The SDK exposes a complete `Snapshot`. Workers send immutable tile keys
and only the pixels missing at that viewer. The host frames large uploads
separately. The web gateway uses its acknowledged frame as the delta base.
A missed base or conflicting key fails validation. Delivery can coalesce
intermediate snapshots under backpressure. Reattach starts with a new base.
Input ownership and acknowledgements follow the [SDK contract](external-sdk.md).
Use matching builds of the manager, worker, protocol and clients.

**Treat a live snapshot as private.** Its assets include whole visible
images, even pixels outside a placement's crop. Read-only viewers can see
them too. Text recordings discard image assets. A literal command or
payload printed as ordinary text is still visible text. Logical command
capture stays opt-in and reports nonlinear output as unavailable. Neither
OSC 52 nor OSC 5522 grants programs access to the system clipboard. Users
can still copy selections and paste through the host UI.

## Local media

A host shell can launch SSH at any time. Ordinary sessions therefore deny
file, temporary file and POSIX shared memory requests even if the manager
is running locally. No environment variable or PTY escape changes that
decision. The default guest has no host media access.

The Linux sidecar's internal `createIsolatedTerminal` adapter is for an
explicitly isolated, single offline local program. The caller must put that
program in a private mount and network namespace, bind only its fresh
`files` directory at `/tmp/potty-images` and `sharedMemory` at
`/dev/shm`, and dispose the terminal on every exit. Never share these
mounts with an SSH client or an ordinary shell. The [compatibility harness](../testbench/graphics-compatibility.ts)
illustrates this boundary. It is not a switch for the public session SDK.

The adapter opens each component from a pinned directory. It requires a
bounded regular file owned by the current account, with one link and no
group or other write bits. Temporary paths must include
`tty-graphics-protocol`. Shared-memory names have one leading slash and
one component. A complete read consumes temporary files and shared objects
even if decoding later fails. Regular files remain until the producer
removes them or the exchange is disposed. Prefer automatic transport
selection so an unsafe file mode can fall back to inline.

## Reproduce the checks

```sh
pnpm build:sdk
node --test 'testbench/graphics-*.test.{mjs,ts}' testbench/terminal-metrics.test.ts
POTTY_TEST_SCALE=10 POTTY_TEST_SEED=27562758 pnpm test:fuzz
pnpm bench:clients
```

The client suite uses disposable profiles and synthetic projects. For the
optional offline Linux application check, supply a locally built
[tg](https://github.com/terminal-graphics/tgk/tree/b168b52e978c8c9f6e742cce1b8dd46ccac16c37)
and a compatible runtime containing `libexec/tgk-ladybird-host`.
It requires `/usr/bin/bwrap` and unprivileged user namespaces. It starts
inline and private-media runs in parallel, with synthetic images and chart
data. It downloads nothing.

```sh
node testbench/graphics-compatibility.ts --tg /path/to/tg \
  --runtime /path/to/runtime --bench
```

| Synthetic Linux check                                   | Observed behavior                                                                                                                                                                                            |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tg doctor`                                             | Inline, PNG, frame edits, PNG edits and copies passed. Local media passed only in the private exchange.                                                                                                      |
| `tg show`, `tg chart`, `tg demo`                        | Normal and placeholder placement, bar chart dimensions, live frames and clean exit passed.                                                                                                                   |
| `tg bench`                                              | Three inline and fifteen local runs reported zero lost updates in the short sample. This is not a throughput guarantee.                                                                                      |
| [PixelGUI and terminal-browser](pixel-compatibility.md) | The local page changed color on click, press, release and resize in hello, composed and the browser.                                                                                                         |
| tmux with passthrough                                   | Images, clicks, key presses and resize worked. The tested path exposed cell coordinates and legacy keys, so a key release was missing. With passthrough disabled the probe did not reach the outer terminal. |
| zmx                                                     | The same apps worked after client attachment. Launching `tg show` during attachment lost startup queries in five of six trials. Wait for the prompt first.                                                   |

## Synthetic SSH transport

With tmux, enable passthrough before launching the program. A small image
can fit in one transfer even when larger apps fail. tmux restores the
character set, cursor, mouse modes and margins between image chunks.
The [regression test](../testbench/graphics-engine.test.ts) splits this
sequence across reads, checks a palette-indexed Unicode placement and
verifies that a prompt, reset or screen switch still cancels the upload.

On the synthetic SSH channel, PixelGUI hello, composed and terminal-browser
rendered through tmux, accepted clicks and key presses, and resized from
720 × 432 to 828 × 468. tmux sent cell coordinates and omitted key releases.
With zmx, waiting for the attached prompt also allowed the release event
to reach each app. Multiplexer tests used separate disposable sessions.

Use the optional [Go fixture](../testbench/ssh-fixture/) to place an
authenticated SSH channel between Potty and the same test app. It creates
an anonymous Unix socket pair, fresh in-memory identities and a second PTY.
There is no listening socket, SSH configuration, shell startup or account
login. A PTY request carries rows, columns and measured pixel dimensions.
A resize crosses the channel as a window change. All media stays inline.
The harness mounts the fixture executable inside the same offline namespace
as the trusted app. Do not mount either private image directory for SSH.

Build with the development shell's Go toolchain. Initial module setup needs
the dependencies pinned in `go.sum`. Once cached, the build also works
with `GOPROXY=off`. Supply the same local builds as above and in the
[PixelGUI guide](pixel-compatibility.md).

```sh
fixture="$PWD/dist/test-ssh"
CGO_ENABLED=0 go -C testbench/ssh-fixture build -buildvcs=false \
  -mod=readonly -o "$fixture" .
node testbench/graphics-compatibility.ts --tg /path/to/tg \
  --runtime /path/to/runtime --bench --ssh-fixture "$fixture"
node testbench/pixel-compatibility.ts --build /path/to/terminal-browser \
  --ssh-fixture "$fixture"
```

With this option the local test matrix is replaced by the SSH cases.
Expect `ssh: true`, three inline benchmark runs and five ordered color
checks for each PixelGUI program. The sample passed all the `tg` commands
and all three interactive apps. This checks SSH channel framing, PTY
semantics, replies and resize propagation. It cannot certify WAN latency,
reconnect behavior, interoperability with every SSH server or physical
devices. No installed Obsidian, desktop profile or live SSH account is used.
