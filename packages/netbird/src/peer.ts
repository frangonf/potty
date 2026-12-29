// Internal contracts between the client, its worker and the Go runtime.
import type { Enrollment, NetbirdStatus } from '../types.mjs'
import type { Socket } from './index.ts'

/** A validated enrollment with its defaults filled in. */
export type EnrollmentConfig = Enrollment & {
  managementURL: string
  listenPorts?: number[]
  publish?: { port: number; guestPort: number }[]
}
/** What the Go client reports. The exit fields need an exit node. */
export type PeerState = {
  ip: string
  name: string
  management: boolean
  signal: boolean
  synced: boolean
  peers: number
  connected: number
  targetState: NonNullable<NetbirdStatus['ping']>['state']
  exits?: string[]
  exitID?: string
  exitIP?: string
  subnets?: string[]
  wasmBytes?: number
}
/** Operations that the network layer requests from the worker. */
export type Peer = {
  listen(port: number): Promise<void>
  accept(port: number): Promise<Socket>
  unlisten(port: number): Promise<void>
  selectExit(id: string): Promise<void>
  status(target: string): Promise<PeerState>
  lookup(name: string): Promise<string>
  resolve(name: string, dns: string): Promise<string>
  ping(ip: string, timeout: number): Promise<boolean>
  dial(network: string, host: string, port: number): Promise<Socket>
  stop(): Promise<void>
}
export type GoListener = { accept(): Promise<Socket>; close(): void }
/** The object that the Go runtime hands to its worker. */
export type GoPeer = Omit<Peer, 'listen' | 'accept' | 'unlisten' | 'stop'> & {
  // main.go reports whether the embedded client actually stopped.
  stop(): Promise<boolean>
  identity(): Promise<string>
  listen(port: number): Promise<GoListener>
}
export type Join = (
  managementURL: string,
  setupKey: string,
  privateKey: string,
  onAuth: ((url: string, code: string, expiresIn: number) => void) | null,
  listen: boolean,
) => Promise<GoPeer>
type Operations = Omit<Peer, 'dial' | 'accept'> & {
  join(config: EnrollmentConfig): Promise<void>
  dial(...args: Parameters<Peer['dial']>): Promise<number>
  accept(port: number): Promise<number>
  read(id: number): Promise<Uint8Array | null>
  write(id: number, bytes: Uint8Array): Promise<void>
  end(id: number): Promise<void>
  close(id: number): Promise<void>
}
export type Operation = keyof Operations
export type Arguments = { [M in Operation]: Parameters<Operations[M]> }
export type WorkerRequest = {
  [M in Operation]: { id: number; method: M; args: Arguments[M] }
}[Operation]
export type Results = { [M in Operation]: Awaited<ReturnType<Operations[M]>> }
