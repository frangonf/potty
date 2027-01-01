// Public review SDK types. No host transport, framework or Unkernel types.
import type { WorkFile } from './guest.ts'

export const reviewSteps = [
  'assets',
  'kernel',
  'preload',
  'install',
  'services',
  'snapshot',
  'restore',
  'attach',
] as const
export type ReviewStep = (typeof reviewSteps)[number]

import type { ReviewDisk } from './review-disk-plan.ts'
export type { ReviewDisk }
/** A simple local entry point or the installed two-process Vite recipe. */
export type RuntimeTarget =
  | {
      runtime: 'node' | 'fastapi'
      memoryMiB: number
      service: string
      port: number
      entry: string
    }
  | {
      runtime: 'vite'
      memoryMiB: 512
      service: 'api'
      port: 3000
      entry: 'server.mjs'
    }
export type RuntimePlan = {
  target: RuntimeTarget
  disk: ReviewDisk
  assets: string
  cache: boolean
}
export type PreparedRuntime = {
  /** Monotonic ownership. A runtime can be used once or disposed. */
  readonly available: boolean
  readonly expiresAt: number
  dispose(): void
}
export type RuntimePreparation = {
  target: RuntimeTarget
  disk: ReviewDisk
  assets?: string
  cache?: boolean
  /** Idle time after success in milliseconds. Defaults to two minutes. */
  idleMs?: number
  signal?: AbortSignal
  onProgress?: (step: ReviewStep) => void
}

export type ReviewInput = {
  /** The trusted image and its range digests come from the installer. */
  disk: ReviewDisk
  /** The artifact digest comes from authenticated publication metadata. */
  bytes: Uint8Array
  sha256: string
  mode: 'review' | 'development'
  startup?: 'strict' | 'inspect'
  changes?: WorkFile[]
  cache?: boolean
  /** Install a deny-by-default device. Does not grant network access. */
  egress?: boolean
}
export type ReviewEgressEndpoint = {
  host: string
  path: string
  expiresAt: number
  channel: MessagePort
}
export type PortRequest = {
  port: number
  channel: MessagePort
  expiresAt: number
}
export type ReviewGuest = {
  unavailableServices(): Promise<string[]>
  listPorts(): Promise<number[]>
  servePort(key: number, input: PortRequest): Promise<void>
  releasePort(key: number): Promise<void>
  attachEgress(endpoint: ReviewEgressEndpoint): Promise<void>
  serve(service: string, channel: MessagePort): Promise<void>
  /** Resolves on closure. Only a declared service can own a socket. */
  webSocket(
    service: string,
    path: string,
    protocols: string[],
    channel: MessagePort,
    signal: AbortSignal,
  ): Promise<void>
  reset(): Promise<void>
  restart(service: string): Promise<void | 'unavailable'>
  files(): Promise<WorkFile[]>
  write(path: string, bytes: Uint8Array): Promise<void>
}
