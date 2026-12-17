import { existsSync } from 'node:fs'
import { loadWasm } from './vt.ts'
import { runSession } from './worker.ts'

const file = new URL('./ghostty-vt.wasm', import.meta.url)
const { createTerminal } = await loadWasm(existsSync(file) ? file : undefined)
runSession(createTerminal)
