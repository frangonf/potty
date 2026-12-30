import core from './terminal.ts'
import type { Snapshot } from '@potty/protocol'

export type Appearance = {
  fontFamily?: string
  fontSize?: number
  cursor?: 'outline' | 'beam' | 'underline'
  palette?: 'midnight' | 'paper' | 'obsidian'
}
export type MountOptions = Appearance & {
  /** Present a recording. Input stays disabled. */
  replay?: boolean
  /** Check that deferred input still belongs to the foreground command. */
  commandId?(): string | undefined
}
/** The parts of a keyboard event used to build a key request. */
export type KeyInput = Pick<KeyboardEvent, 'key'> &
  Partial<
    Pick<
      KeyboardEvent,
      | 'code'
      | 'keyCode'
      | 'repeat'
      | 'isComposing'
      | 'shiftKey'
      | 'ctrlKey'
      | 'altKey'
      | 'metaKey'
      | 'getModifierState'
    >
  >
export type Screen = {
  render(snapshot: Snapshot): void
  resize(): void
  status(text: string): void
  selection(): string
  copy(): Promise<void>
  find(): void
  focus(): void
  setFont(family: string): void
  setAppearance(config: Appearance): void
  dispose(): void
}
export const { fontStack, keyEvent, mountTerminal } = core
