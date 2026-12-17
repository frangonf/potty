// Test-only entry. No socket client or plugin setting can select this worker.
import { runSession } from '../../../dist/runtime/packages/sidecar/worker.mjs'
import { loadWasm } from '../../../dist/runtime/packages/sidecar/vt.mjs'

const { createTerminal } = await loadWasm(process.argv[2])
runSession(createTerminal)
