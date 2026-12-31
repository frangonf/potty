# Terminal display and input

The controlling canvas measures the font and display, then sends a `resize`
when its grid, cell pitch, colors or visibility changes. A watcher cannot
change the session's display. Replays keep selection and copy local.
Use matching builds of the client and manager. The handshake checks
[`wire.VERSION`](../packages/protocol/src/wire.ts) before granting control.

## Custom renderers

Send the actual grid and **integer device pixels per cell** after attaching.
Round the CSS pitch times `devicePixelRatio` once, then use that pitch for
drawing and hit testing. The built-in canvas remeasures on font load, layout
and display-scale changes. It reports only complete cells, excluding gutters.

```ts
terminal.send({
  type: 'resize',
  cols: 80,
  rows: 24,
  cellWidth: 11,
  cellHeight: 21,
  foreground: '#d8e4ed',
  background: '#111820',
  visible: true,
})

terminal.send({
  type: 'mouse',
  action: 'motion',
  button: 'none',
  x: 2,
  y: 1,
  pixelX: 24,
  pixelY: 28,
  mods: 0,
})
```

- Columns range from 2 to 240 and rows from 2 to 100. Provide both pitches
  in the range 1–256, both colors as opaque `#rrggbb` values, or both pairs.
  All three additions are optional, including the boolean `visible`.
  Omitted fields retain their most recent values.
- The example reports an 880 × 504 pixel text area. Both PTYs and Ghostty
  receive updated dimensions even if only the pitch changed. Identical
  measurements and appearance changes do not resize the PTY.
- Both coordinate pairs start at zero at the text area's top left. Send both
  pixels or neither. With a known pitch, the engine drops inconsistent
  pixel and cell coordinates, for example after a resize. Without pixels
  the existing cell-center encoding applies. Shift-drag selects text locally.
- Before a client reports metrics, the engine has no measured size and may
  report zero pixels. For a program that needs pixels immediately, attach and
  size its shell before starting it. A program can also subscribe to size
  reports for subsequent changes.

## Program behavior

| Program request                                | Result                                                                                                          |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `CSI 16 t`, `CSI 14 t`                         | Cell and text-area dimensions in device pixels, height first.                                                   |
| `CSI ? 2048 h`                                 | Current and subsequent sizes in rows, columns, pixel height and pixel width.                                    |
| `CSI ? 1003 h`, `CSI ? 1006 h`, `CSI ? 1016 h` | All-motion tracking with zero-based SGR pixels. Ordinary SGR cell coordinates stay one-based.                   |
| `OSC 10 ; ?`, `OSC 11 ; ?`                     | Default foreground and background. The canvas follows its selected palette, including opaque host theme colors. |
| `CSI ? 996 n`, `CSI ? 2031 h`                  | Query dark/light mode or subscribe to changes.                                                                  |
| `CSI ? 998 n`, `CSI ? 2033 h`                  | Query visibility or subscribe to reports. A hidden document or a collapsed measured pane reports hidden.        |

Visibility tracks the attached controller's document and layout. It cannot
detect an obscuring window. A disconnected pane leaves the last observation
in place until the next controller reports. Colors and visibility describe
the view and convey no input authority.

The keyboard sends physical presses, repeats and releases with Shift, Ctrl
and Alt. The pinned encoder applies the program's Kitty keyboard flags,
including distinct left and right modifiers when all keys are requested.
Meta shortcuts remain with the host. IME preedit stays local. A commit
sends the final text once, and cancellation discards it. A delayed commit
cannot type into a different SDK command.

For [inline graphics](terminal-graphics.md), synchronized output also
holds image changes. An app can still receive a reply while the display
is held. This implementation uses visibility mode 2033 and query 998.
It does not advertise mode 2049 as a visibility subscription.

## Reproduce the checks

After `pnpm build:sdk`, run `node testbench/sdk-smoke.mjs` for a 2× offline
guest and `node testbench/handoff-smoke.ts --coverage` for a 1× synthetic
host. Both read back actual PTY bytes for size, color, hide and restore,
subcell mouse movement and modified keys. The focused
`node --test testbench/terminal-metrics.test.ts` check covers startup reply
ordering, duplicate and same-grid updates, and mode changes using the pinned
engine with a synthetic byte transport. These checks do not exercise an
installed application or a physical display.
