# Linux graphics lab

Run private ARM64 examples in a browser. **Mosaic** edits a 32 × 16
pixel picture using SDL3 software surfaces. **Signal scope** plots two
generated signals directly on the framebuffer. Optional applications include
**Calculator** in Qt Quick, **Drafts**, a multi-document Qt Widgets editor,
and **Palette**, a GTK colour mixer and swatch board in two processes with
their own JWM window manager. All use a virtual display and virtual input.

## Run locally

Use the [development shell](../../docs/development.md#toolchain) with locked
dependencies and Chromium with WebAssembly JSPI. Run the compact lab from the repository root.

```sh
pnpm demo:graphics
```

To include the calculator in the menu, use this build instead.

```sh
pnpm demo:graphics:qt
```

To include the editor and calculator, build the private SDK and graphics lab
in the same shell.

```sh
pnpm demo:graphics:widgets
```

To include Palette with the compact apps, run `pnpm demo:graphics:gtk`.
For all five applications together, run

```sh
pnpm demo:graphics:all
```

These commands resolve the locked Nix build on demand. To use an already
built closure, set `POTTY_GRAPHICS` for the compact build,
`POTTY_GRAPHICS_QT` for the calculator or `POTTY_GRAPHICS_WIDGETS`
for the editor and calculator. The optional GTK disk builds independently
with `nix-build --no-out-link nix/graphics.nix --arg gtk true`. Set
`POTTY_GRAPHICS_GTK` to reuse its output. For an isolated build, add `--out NEW_DIRECTORY`
to the packaging command and pass that directory as the first argument
to the server and smoke tests.

Open the loopback address, select an app and press **Start**. Moving the
display to a new tab retains the same guest and controller. Close the new
tab to bring the display back. **Full screen** uses browser fullscreen.
Choose the guest display size before starting. Mosaic and Signal scope also
support changing the framebuffer dimensions while running. **Stop** discards
everything. Stop the local server with Ctrl+C.

- **Mosaic** — Paint by dragging, tapping, or using the arrows and Space.
  Pick a swatch or press 1–7. The last swatch and 0 erase. C clears the picture.
- **Signal scope** — Move horizontally to set frequency and vertically to
  set gain. Arrow keys also work. Space pauses or resumes the plot.
- **Calculator** — Click or tap the keypad. Keyboard input accepts digits,
  decimal point or comma, arithmetic operators and Enter or =. Backspace
  deletes a digit. C clears the calculation. Operations run left to right
  with ten significant digits. For a percentage increase, enter 50 + 10 %
  followed by = to get 55.
- **Drafts** — Choose 800 × 450 for more room. Click in the document to
  type. Drag across text to select it. Press Ctrl+F to find text, Ctrl+A
  to select all, Ctrl+Z to undo and Ctrl+Y to redo. Use Ctrl+S or **Save**
  to store a file inside this guest. Choose **File → Close** and **Open**
  to read it back. **New** opens another document. Drag title bars and
  borders to move and resize the windows, or use **Window → Cascade**
  and **Tile**. Press Tab to return keyboard focus to the browser.
- **Palette** — Click a preset, move the RGB sliders or type six hex
  digits. Ctrl+A selects the entry. Press Enter or **Save swatch** to
  send the colour to the other window. Click a swatch to edit a copy.
  The four latest colours stay in the guest until it closes. Drag
  title bars or borders, double-click a title to maximise it, or use
  the taskbar to restore a minimised window. Tab leaves the display.
  Closing either GTK window ends the session.

## Linux rendering

The [compact guest program](studio.c) opens Linux `/dev/fb0`, maps its XRGB8888
pixels and reads a virtual keyboard and absolute pointer on
`/dev/input/event0` and `event2`. A resize reopens the framebuffer between
frames. The [worker](worker.ts) verifies the two local assets before
starting an offline, single-CPU, 128 MiB guest. No disk, network backend,
host mount, sound device, camera, USB or host command bridge is configured.
The menu runs only the bundled examples. Its worker uses the optional
[`@potty/session/experimental/graphics` entry](../../docs/graphics-sdk.md).
The renderer, input policy and app selection belong to this example.
The ordinary terminal and review clients do not import the graphics module.

The app writes one byte when the framebuffer is ready. The worker transfers
one RGBA frame. The browser requests the next frame after presenting the
previous one. The guest waits for input when idle or paused. At 800 × 450
one transfer is 1,440,000 bytes. Keep the rendering cost in mind before
increasing the display size.

### Optional Qt guest

The [calculator](Calculator.qml) runs in the ARM64 `qml` executable
from Qt Declarative. The Qt Linux framebuffer plugin owns the display and
reads evdev directly. Qt Quick uses software rendering with the interpreter
and basic render loop. The guest runs as a regular user with access to
the video and input devices. A warning about opening the controlling tty
is expected in this headless kernel. Keyboard and pointer input use evdev
independently. The guest starts at the selected resolution and keeps that
resolution until stopped. The canvas scales with the viewport.

After each Qt frame swap the app reports its displayed number. The worker
copies pixels from Linux and exposes the number to a screen reader. It
retains only the latest result if the page hasn't requested another frame.
The host provides no arithmetic or drawing code for the calculator.

Each Qt guest has 384 MiB of memory and a separate read-only EROFS disk.
The page fetches no Qt disk blocks until a Qt app starts. Each
request is a same-origin loopback range of at most 512 KiB. The worker
uses the [review image reader](../../packages/session/src/review-disk.ts)
to verify every range against the packaged SHA-256 digest. It keeps up to
64 MiB in memory with persistent storage disabled. A matching image hash
enables speculative reads from the [startup trace](qt-profile.json).
Other builds fetch 128 KiB ranges on demand.

### Document windows

[Drafts](editor.cpp) is an ARM64 C++ program linked against the Qt
libraries already on the calculator disk. The worker installs a separate
digest-checked executable in the guest. The app uses `QPlainTextEdit`,
`QMenuBar`, modal `QInputDialog` windows and `QMdiArea`. Qt manages the
subwindows of this process. There is no desktop session or system window
manager. Qt sets the full display size once at startup. Resizing the
browser scales the canvas and its input coordinates.

The editor permits six open documents and 100 files per guest. Its
**Open** dialog lists only names created in the current guest. Saving
uses `QSaveFile` under the guest’s `/tmp`. **Stop** discards every file,
including saved changes. The example has no host file picker, clipboard
bridge, IME integration or on-screen keyboard.

While the canvas has focus, Drafts accepts physical keys in the US layout
and only the five Ctrl shortcuts above. The editor worker spaces input
events by 8 ms to allow the guest to drain evdev during painting. It
coalesces consecutive pointer motion, drops queued events on focus loss
and stops the session if more than 128 events would be waiting. Type
directly and keep focus until changes appear.

The app batches paint notifications for 24 ms and disables cursor blinking.
The worker reads pixels through the same framebuffer SDK as Mosaic. The
page also receives the current document number, number of windows,
character and selection counts, save state and presence of a modal dialog.
Screen readers can announce that summary. The canvas has no accessible
text representation of the document itself.

### A managed X11 session

Palette starts an independent 384 MiB guest at 800 × 450. The
[launcher](../../nix/graphics-gtk.nix) starts Xvfb with TCP and GLX
disabled and waits for [JWM](gtk/jwm.xml) to initialise.
[The GTK program](gtk/palette.c) forks before opening X11. Each
top-level GTK window has its own process and event loop. They exchange
one RGB value at a time through a nonblocking Unix socket pair. No
host display, clipboard, audio service or private profile is attached.

The [guest relay](gtk/bridge.c) listens to XDamage on the root window,
validates Xvfb's memory-mapped XWD format, and copies XRGB pixels into
the Linux framebuffer at most once per 24 ms. It sends a one-byte
notification after each copy. The relay waits for device or display
events when idle. XTEST routes the guest's virtual keyboard and
absolute pointer to the focused X11 client. JWM performs window
management, including stacking, focus, dragging and resizing.

The browser uses the same framebuffer SDK, single-frame credit and
bounded input queue as Drafts. It accepts physical US keys and Ctrl+A.
The status output announces the guest process IDs, hex colour or
validation error, and saved count. Window contents and controls are
pixels, with no accessible widget tree. This fixed, trusted pair
shares one X11 display. Window separation provides no security
boundary for running untrusted applications.

The GTK disk uses verified 128 KiB ranges with no startup trace or
persistent browser cache. Other applications fetch no GTK disk blocks.
Xvfb may warn about creating the conventional X11 socket directory as
an unprivileged user. The in-guest X11 clients can use Linux abstract
sockets. XKB also reports unknown keys for some special function buttons
outside the supported virtual keyboard.

## Verify

```sh
pnpm exec playwright-core install --only-shell chromium
pnpm bench:graphics
pnpm bench:graphics:qt
pnpm bench:graphics:widgets
pnpm bench:graphics:gtk
```

The [smoke test](../../testbench/graphics-smoke.ts) uses a fresh headless
profile and loopback requests. It checks exact Linux pixels after mouse,
keyboard and emulated touch input, live resize, full screen, tab handoff,
return after tab closure, animation, pause, stop during startup and rejection
of a changed guest binary. The page starts no worker until requested.

When Qt is included the smoke test also checks bounded disk reads, numeric
results from keyboard and touch, divide-by-zero recovery, tab handoff,
and rejection of changed QML before any disk fetch. Run the direct Linux
test against the optional Nix output with the following command.

```sh
export POTTY_GRAPHICS="$(nix-build --no-out-link nix/graphics.nix --arg qt true)"
node testbench/graphics-qt.ts
```

The smoke tests save local captures in `.potty-dev/graphics/` by default.
The direct test exercises the smaller resolution, sign and percentage operators.
To refresh the read plan after reviewing a new Qt image, run
`node testbench/graphics-qt.ts --profile > examples/graphics/qt-profile.json`
and format the JSON with Prettier. The trace contains offsets and lengths,
the disk size and its hash. It contains no guest memory.

After a `--widgets` build, run `node testbench/graphics-widgets.ts`.
This test saves screenshots in a new `.potty-dev/widgets-*` directory.
It checks entering and finding text, undo, redo, closing and reopening a saved
file, dragging across text, typing in a second window, moving and resizing
it, switching focus, leaving the display with Tab, and restarting at
480 × 270 with the original content. It also checks the worker rejects
a corrupt executable before reading the Qt disk.

Three headless Chromium 160 runs on Linux took 2,417–2,419 ms from Start
to the first captured 800 × 450 screenshot. Replacing the selection with
one character took 178–179 ms through the matching frame status. Those
timings include Playwright overhead. Each run transferred 40,812,544
disk bytes through the first capture and 41,467,904 disk bytes in 197
requests through the end of the first session, excluding the 50,656-byte
editor and other page and kernel assets. Renderer RSS was
456,260–458,072 KiB. These are local loopback observations.

After a `--gtk` build, run `node testbench/graphics-gtk.ts`. This checks
the inventory and notices, verifies that two distinct guest processes
respond to keyboard, mouse and emulated touch, and inspects framebuffer
pixels after saving, recalling, moving and resizing. It exercises invalid
input, a fresh restart, native window closure and a corrupted disk range.
Screenshots go to a new `.potty-dev/gtk-lab-*` directory.

Five Chromium 160 headless Linux runs with the same GTK image took
5.35–12.57 s from Start until both process IDs and the mixer's colour
appeared (median 5.85 s). After the mixer reflected the typed value, Enter took 77–185 ms
through the matching saved swatch pixel in the second process. Renderer
RSS was 471,316–539,976 KiB. Each run read 41,205,760 bytes of the
128,892,928-byte disk in 315 loopback requests during its first session.
These measurements include Playwright overhead and exclude the page and
kernel from the byte count. The combined Chromium 161 run took 6.18 s
to reach the mixer, 79 ms through the swatch check and the same 315
disk requests. The smoke check verifies zero GTK disk reads from the
other examples.

The regular smoke test times the automated Start click through the first painted
frame, and one mouse action through an observed pixel change. It samples
Chromium RSS by process category and renderer CPU time during the scope run.
RSS includes shared pages and other renderers. Frame p95 covers the last
60 intervals between canvas updates, including browser scheduling. Repeat
measurements on an idle machine before setting budgets. Battery impact,
physical touch, other browsers, other window managers and toolkits,
sound and GPU acceleration remain unverified.

One Chromium 161 headless Linux run at 800 × 450 fetched 38,387,712 bytes
of the 216,760,320-byte Qt disk in 186 requests through the final interaction.
The calculator showed its first pixels in 2.44 s and an all-clear click took
47 ms. Renderer RSS was 504,808 KiB. In the same run Mosaic took 846 ms
to paint, and a click took 25 ms through the pixel check. The signal scope
reported a 69 ms p95 frame interval. These observations include local
contention and Playwright overhead. The byte count excludes the separate
kernel and page assets.

## Sources and notices

The [Nix build](../../nix/graphics.nix) uses the repository's locked
nixpkgs source. It compiles unmodified SDL3 3.4.22 (Zlib) as a static
library with Zig 0.17.1 and links musl (MIT and included component notices)
and Zig's compiler runtime (MIT). CMake and Ninja run only at build time. The bundle includes the existing
pinned Unkernel kernel and base initramfs, the Unkernel browser runtime and
the existing SHA-256 helper from `@noble/hashes`.

`dist/graphics/notices` contains the SDL license, musl COPYRIGHT, Zig license,
Unkernel and hash library notices, the project license and source
instructions. Keep the build private pending review of the linked runtime,
third-party notices and [matching kernel and BusyBox sources](../../THIRD_PARTY.md).
The loopback demo serves runtime files only.

The optional disk combines the repository's pinned Unkernel Alpine image
with Nixpkgs ARM64 Qt Base and Qt Declarative 6.12.1, including the Qt Quick
modules, `qml`, linuxfb and evdev plugins, DejaVu Fonts 2.37, and their
runtime dependencies. `dist/graphics/notices/qt-closure.txt` lists the Nix
store paths for review. The inventory and kernel source instructions
alone do not cover the full disk. Keep the disk private pending review of
individual Qt modules and tools, LGPL/GPL source and relinking obligations,
font license notices and every Alpine and Nix runtime dependency.

The [editor build](../../nix/graphics-widgets.nix) uses the same pinned
Zig and Qt Base versions. It compiles against Zig's libc++ headers and
dynamically links Qt Widgets, Qt GUI, Qt Core, GNU libstdc++, libgcc and
glibc on the existing disk. The build checks that the referenced runtime
paths appear in the Qt closure. It adds `notices/libcxx-LICENSE`. The same
private distribution restrictions apply.

### Private GTK provenance

To check reproducibility on Linux, run

```sh
nix-build --no-out-link --check nix/graphics.nix --arg gtk true
```

The check reproduced the 128,892,928-byte GTK image with SHA-256
`32dff5c0eadce3fc2cce9fbceb604239fa552087f53ce5d58d4e0028c4c033b6`.

The [GTK build](../../nix/graphics-gtk.nix) uses Zig 0.17.1 and the
locked ARM64 Nixpkgs libraries. The GTK and X11 programs link dynamically.
The image includes the pinned Alpine base, those guest programs,
their launcher and configuration, and the complete Nix runtime closure.

- `notices/gtk-closure.txt` lists the 106 exact Nix output paths in
  the tested disk.
- `notices/gtk-inventory.json` records the image digest, base URL and
  digest, Nixpkgs revision and hash, and the recipe, license metadata
  and source references for every closure path. The [recipe list](../../nix/graphics-gtk-sources.nix)
  is explicit. Packaging fails if any output lacks an unambiguous match.
- `notices/gtk-notices.txt` contains the bundled upstream notices from
  GTK 3.24.52, JWM 2.4.6, Xvfb 21.1.25, libX11 1.8.14, libXtst 1.2.6,
  libXdamage 1.1.7 and DejaVu 2.37.

Keep this image private. The source references are pointers to build
inputs. Further distribution requires reviewing the source, modifications,
notices and relinking obligations for all Nix and Alpine dependencies,
as well as the kernel and initramfs. The loopback server excludes
the inventory and notices from its allowlist.
