import {
  openSync,
  closeSync,
  writeFileSync,
  statSync,
  readFileSync,
} from 'node:fs'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import wire from '../../packages/protocol/wire.cjs'
import { paint } from './tty.mjs'
/** @import { Snapshot } from '../../packages/protocol/src/index.ts' */
/** @import { Connection, Listener, Manager } from '../../packages/sidecar/src/types.ts' */
/** @typedef {{ ms: number, snapshot: Snapshot }} Frame */

const limit = 32 * 1024 * 1024
/**
 * @param {Snapshot} snapshot
 * @returns {Snapshot}
 */
function visible(snapshot) {
  const { cols, rows } = snapshot
  /** @type {string[][]} */
  const lines = Array.from({ length: rows }, () => Array(cols).fill(' '))
  const cells = snapshot.cells.filter((cell) => !cell.invisible)
  for (const c of cells) {
    if (!c.width) continue
    const line = /** @type {string[]} */ (lines[c.row])
    line[c.col] = c.text
    if (c.width === 2) line[c.col + 1] = ''
  }
  return {
    ...snapshot,
    cells,
    visibleLines: lines.map((l, row) => ({ row, text: l.join('').trimEnd() })),
  }
}
/**
 * @param {Manager} manager
 * @param {string} id
 * @param {string} file
 */
export async function record(manager, id, file) {
  const fd = openSync(file, 'wx', 0o600)
  const start = performance.now()
  /** @type {Connection | undefined} */
  let session
  // The listener and signal handlers set these while the recording is open.
  let failure = /** @type {Error | undefined} */ (undefined)
  let done = /** @type {boolean} */ (false)
  let bytes = 0
  /** @param {object} data */
  function append(data) {
    const line = JSON.stringify(data) + '\n'
    bytes += Buffer.byteLength(line)
    if (bytes > limit)
      throw new Error('Recording reached 32 MiB. File is incomplete.')
    writeFileSync(fd, line)
  }
  /** @type {Listener} */
  function receive(m) {
    if (done || failure) return
    try {
      if (m.type === 'snapshot')
        append({
          ms: Math.round(performance.now() - start),
          snapshot: visible(m.snapshot),
        })
      if (m.type === 'exit') {
        append({ end: 'exit', exitCode: m.exitCode, signal: m.signal })
        done = true
      }
      if (m.type === 'error') throw new Error(m.message)
    } catch (error) {
      failure = error
      void session?.detach()
    }
  }
  function stop() {
    if (!done && !failure) {
      try {
        append({ end: 'stopped' })
        done = true
      } catch (error) {
        failure = error
      }
    }
    void session?.detach()
  }
  try {
    append({ format: 'potty-visible', version: 1 })
    session = await manager.open(receive, id, undefined, { observe: true })
    if (failure) await session.detach()
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    await session.closed
    if (failure) throw failure
    if (!done) throw new Error('Recording interrupted')
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    closeSync(fd)
  }
}
/**
 * @param {string} file
 * @returns {Frame[]}
 */
export function readRecording(file) {
  const stat = statSync(file)
  if (!stat.isFile() || stat.size > limit)
    throw new Error('Invalid recording size')
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n')
  const header = JSON.parse(lines.shift() ?? '')
  if (
    header?.format !== 'potty-visible' ||
    header.version !== 1 ||
    lines.length < 2
  )
    throw new Error('Invalid recording')
  if (!['exit', 'stopped'].includes(JSON.parse(lines.pop() ?? '')?.end))
    throw new Error('Incomplete recording')
  let previous = 0
  return lines.map((line) => {
    const frame = JSON.parse(line)
    if (!Number.isSafeInteger(frame.ms) || frame.ms < previous)
      throw new Error('Invalid recording time')
    previous = frame.ms
    wire.validateSnapshot(frame.snapshot)
    return { ms: frame.ms, snapshot: visible(frame.snapshot) }
  })
}
/** @param {Frame[]} frames */
export async function replay(frames) {
  const out = process.stdout
  if (!out.isTTY) throw new Error('Use an interactive terminal or --html FILE')
  out.write('\x1b[?1049h')
  const restore = () => out.write('\x1b[0m\x1b[?25h\x1b[?1049l')
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  try {
    const begin = performance.now()
    for (const { ms, snapshot } of frames) {
      await delay(
        Math.min(2147483647, Math.max(0, begin + ms - performance.now())),
        null,
        { signal: controller.signal },
      )
      if (!out.write(paint(snapshot))) await once(out, 'drain')
    }
    await delay(800)
  } catch (error) {
    if (!controller.signal.aborted) throw error
  } finally {
    process.off('SIGINT', cancel)
    restore()
  }
}
// A self-contained, offline viewer. Data is JSON escaped for script text.
// Terminal content is drawn by the same client without a transport.
/**
 * @param {Frame[]} frames
 * @param {string} path
 */
export function htmlReplay(frames, path) {
  const core = readFileSync(
    new URL('../../packages/client-core/terminal.cjs', import.meta.url),
    'utf8',
  )
  const data = JSON.stringify(frames).replaceAll('<', '\\u003c')
  const head =
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \x27none\x27; script-src \x27unsafe-inline\x27; style-src \x27unsafe-inline\x27"><title>Potty replay</title><style>body{background:#0c1219;color:#eff4f7;font:14px system-ui;margin:16px}input{width:60%}#screen{margin-top:12px;overflow:auto;height:85vh}</style><button id="play">Play</button> <input aria-label="Frame" id="seek" type="range" min="0" value="0"> <span id="time"></span><div id="screen"><div id="surface"></div></div><script>const module={exports:{}};\n'
  const script = `
 const surface=document.querySelector('#surface'),play=document.querySelector('#play'),seek=document.querySelector('#seek'),time=document.querySelector('#time')
 const view=mountTerminal(surface,()=>false,{replay:true})
 let timer
 function show(){
  const {ms,snapshot}=frames[Number(seek.value)]
  surface.style.width=(snapshot.cols*11+45)+'px'
  surface.style.height=(snapshot.rows*23+110)+'px'
  time.textContent=(ms/1000).toFixed(2)+' s · '+snapshot.cols+' × '+snapshot.rows
  view.render({...snapshot,mouseTracking:false})
 }
 function pause(){clearTimeout(timer);timer=null;play.textContent='Play'}
 function next(){
   show()
   const i=Number(seek.value)
   if(i+1===frames.length)return pause()
   play.textContent='Pause'
   timer=setTimeout(()=>{seek.value=i+1;next()},frames[i+1].ms-frames[i].ms)
 }
 seek.max=frames.length-1
 seek.oninput=()=>{pause();show()}
 play.onclick=()=>{if(timer)return pause();if(seek.value===seek.max)seek.value=0;next()}
 show()
 `
  writeFileSync(
    path,
    head + core + '\n;const frames=' + data + ';\n' + script + '</script>',
    { flag: 'wx', mode: 0o600 },
  )
}
