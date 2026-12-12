// Test-only entry. No socket client or plugin setting can select this worker.
import { runSession } from '../worker.mjs'
import { loadWasm } from './wasm.mjs'

const { createTerminal } = await loadWasm(process.argv[2])
runSession(createTerminal)
