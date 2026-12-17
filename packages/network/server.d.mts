/// <reference types="node" />
import type { IncomingMessage, ServerResponse } from 'node:http'
export declare function codexArgs(model: string): string[]
export declare function openaiResponses(options: {
  apiKey: string
  model: string
}): GatewayOptions['upstream']
export interface GatewayOptions {
  origin: string
  upstream: (
    data: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<Response>
  maxRequests?: number
  timeoutMs?: number
  lifetimeMs?: number
}
export declare function createGateway(options: GatewayOptions): {
  network: { kind: 'gateway'; endpoint: string; token: string }
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>
  close(): void
  stats(): {
    requests: number
    bytesIn: number
    bytesOut: number
    usageReports: number
    inputTokens: number
    outputTokens: number
    failures: number
    active: number
    closed: boolean
  }
}
