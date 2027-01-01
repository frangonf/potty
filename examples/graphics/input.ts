/** Unkernel's absolute evdev pointer takes fractions of the active display. */
export function tablet(
  box: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  x: number,
  y: number,
): [number, number] | undefined {
  if (
    ![x, y, box.left, box.top, box.width, box.height].every(Number.isFinite) ||
    box.width <= 0 ||
    box.height <= 0
  )
    return
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  return [clamp((x - box.left) / box.width), clamp((y - box.top) / box.height)]
}

export function inputKey(code: string) {
  return /^(Arrow(Up|Down|Left|Right)|Digit[0-9]|Space|KeyC|Period|Enter|Backspace|Numpad(Add|Subtract|Multiply|Divide))$/.test(
    code,
  )
}

// Physical US keyboard layout. Keep Tab, Escape, OS modifiers and host
// clipboard operations in the browser, even when the editor has focus.
export function widgetKey(code: string) {
  return (
    inputKey(code) ||
    /^(Key[A-Z]|Shift(Left|Right)|Home|End|Page(Up|Down)|Delete|Comma|Slash|Semicolon|Quote|Backquote|Minus|Equal|Backslash|Bracket(Left|Right))$/.test(
      code,
    )
  )
}

export function widgetShortcut(code: string) {
  return /^Key[AFSYZ]$/.test(code)
}

// Only numeric document statistics leave the guest alongside pixels.
export function widgetStatus(line: string) {
  const match =
    /^widgets:(\d{1,5}):(\d{1,2}):(\d{1,8}):(\d{1,8}):([01]):([01])$/.exec(line)
  if (!match || Number(match[4]) > Number(match[3])) return
  const [, id, count, length, selection, modified, dialog] = match
  const status =
    id === '0'
      ? 'No documents open'
      : `Document ${id} · ${count} open · ${length} ${length === '1' ? 'character' : 'characters'} · ${selection} selected · ` +
        (modified === '1' ? 'Modified' : 'Saved')
  return status + (dialog === '1' ? ' · Dialog' : '')
}

// Map the typed character, so e.g. Shift+8 and keypad * both produce
// Linux KEY_KPASTERISK without passing modifier keys to the guest.
const arithmetic = new Map([
  ['+', 'NumpadAdd'],
  ['-', 'NumpadSubtract'],
  ['*', 'NumpadMultiply'],
  ['/', 'NumpadDivide'],
  ['=', 'Enter'],
  ['Enter', 'Enter'],
  ['Backspace', 'Backspace'],
  ['.', 'Period'],
  [',', 'Period'],
  ['C', 'KeyC'],
  ['c', 'KeyC'],
])
export function calculatorKey(key: string) {
  return /^\d$/.test(key) ? 'Digit' + key : arithmetic.get(key)
}

export function resolution(mode: string) {
  if (mode !== '480' && mode !== '800') throw Error('Unsupported display size')
  return { width: Number(mode), height: (Number(mode) * 9) / 16 }
}

export type Command =
  | { type: 'start'; app: string; mode: string }
  | { type: 'resize'; mode: string }
  | { type: 'key'; code: string; down: boolean }
  | { type: 'shortcut'; code: string }
  | { type: 'pointer'; position: [number, number]; down?: boolean }
  | { type: 'release' | 'next' | 'stop' }

export type WidgetInput = Extract<
  Command,
  { type: 'key' | 'shortcut' | 'pointer' }
>

// Qt reads evdev between paint events. Unpaced keyboard bursts can fill
// the Linux event queue. Keep clicks in order with typing and drop all
// pending input synchronously when the surface loses focus.
export function widgetInput(deliver: (entry: WidgetInput) => void) {
  const queue: WidgetInput[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  function next() {
    const entry = queue.shift()
    timer = undefined
    if (!entry) return
    timer = setTimeout(next, 8)
    deliver(entry)
  }
  return {
    send(input: WidgetInput) {
      const last = queue.at(-1)
      if (
        input.type === 'pointer' &&
        input.down === undefined &&
        last?.type === 'pointer' &&
        last.down === undefined
      )
        queue.pop()
      if (queue.length >= 128) throw Error('Too much pending editor input')
      queue.push(input)
      if (timer === undefined) next()
    },
    release() {
      queue.length = 0
      clearTimeout(timer)
      timer = undefined
    },
  }
}
