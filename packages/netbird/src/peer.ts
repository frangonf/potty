// Internal contracts between the client, its worker and the Go runtime.
import type { DeviceChallenge, Enrollment, NetbirdStatus } from '../types.mjs'
import type { Socket } from '../index.mjs'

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
export type GoPeer = Omit<Peer, 'listen' | 'accept' | 'unlisten'> & {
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
export type WorkerReply = {
  id: number
  value?: unknown
  error?: string
  auth?: DeviceChallenge
}
