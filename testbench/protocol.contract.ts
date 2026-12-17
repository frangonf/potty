// Compiled by pnpm typecheck. Never executed.
import {
  lineReader,
  validateRequest,
  validateSnapshot,
  type Request,
  type Snapshot,
  type TerminalInput,
  type Transcript,
} from '../packages/protocol/src/index.ts'
import type * as SDK from '../packages/session/dist/index.mjs'

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false
type Expect<T extends true> = T

export type ProtocolContracts = [
  Expect<Equal<TerminalInput, SDK.TerminalInput>>,
  Expect<Equal<Snapshot, SDK.Snapshot>>,
  Expect<Equal<Transcript, SDK.Transcript>>,
  Expect<Equal<Parameters<Parameters<typeof lineReader>[1]>[0], unknown>>,
]

lineReader(1024, (frame) => {
  // @ts-expect-error A decoded frame needs validation before field access.
  frame.type
  validateRequest(frame)
  const request: Request = frame
  if (request.type === 'spawn') {
    const options: SDK.LaunchOptions = request
    void options
  }
})

export function decodeSnapshot(value: unknown): SDK.Snapshot {
  validateSnapshot(value)
  return value
}

// @ts-expect-error Session IDs must remain strings.
export const invalidAttach: Request = { type: 'attach', sessionId: 1 }
// @ts-expect-error Key events need modifiers.
export const incompleteKey: TerminalInput = {
  type: 'key',
  action: 'press',
  code: 'Enter',
}
