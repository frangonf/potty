import core from '../terminal.cjs'
import type { Snapshot, TerminalInput } from '@potty/protocol'

export type Appearance = {
  fontFamily?: string
  fontSize?: number
  cursor?: 'outline' | 'beam' | 'underline'
  palette?: 'midnight' | 'paper' | 'obsidian'
}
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
export function mountTerminal(
  container: HTMLElement,
  send: (input: TerminalInput) => boolean | void,
  options: Appearance = {},
): Screen {
  return core.mountTerminal(container, send, options)
}
export const { fontStack, keyEvent } = core
