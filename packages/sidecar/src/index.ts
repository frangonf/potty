// Importing this entry starts no PTY and opens no listener.
export { startManager } from '../manager.mjs'
export { loadWasm } from '../vt.mjs'
export { createShellLaunch, resolveShell } from '../shell.mjs'
import host from '../host.cjs'
export const { projectBinding, connectProject } = host
