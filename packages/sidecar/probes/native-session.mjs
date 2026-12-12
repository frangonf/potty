import { createTerminal } from '@coder/libghostty-vt-node'
import { runSession } from '../worker.mjs'

runSession(createTerminal)
