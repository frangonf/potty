import type { HTMLAttributes, ReactElement } from 'react'
import type { Workspace, Listener, SessionInfo } from '@potty/session'
export interface PanelProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children' | 'dangerouslySetInnerHTML'
> {
  workspace: Workspace
  sessionId: string
  observe?: boolean
  onEvent?: Listener
  appearance?: {
    fontSize?: number
    fontFamily?: string
    cursor?: 'outline' | 'beam' | 'underline'
    palette?: 'midnight' | 'paper' | 'obsidian'
  }
}
export function PottyPanel(props: PanelProps): ReactElement
export function useSessions(
  workspace: Workspace,
  interval?: number,
): {
  sessions: SessionInfo[]
  sessionLimit?: number
  loading: boolean
  error?: unknown
  project?: string
  mode?: string
}
