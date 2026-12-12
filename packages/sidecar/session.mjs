import { existsSync } from 'node:fs'
import { loadWasm } from './vt.mjs'
import { runSession } from './worker.mjs'

const file = new URL('./ghostty-vt.wasm', import.meta.url)
const { createTerminal } = await loadWasm(existsSync(file) ? file : undefined)
runSession(createTerminal)
