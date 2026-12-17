export type DirectNetwork = { kind: 'direct'; endpoint: string }
export type GatewayNetwork = {
  kind: 'gateway'
  endpoint?: string
  token: string
}
export type Network = DirectNetwork | GatewayNetwork
export declare function direct(options: { endpoint: string }): DirectNetwork
export declare function gateway(options: {
  endpoint?: string
  token: string
}): Required<GatewayNetwork>
export declare function networkOptions(
  options: Network | undefined,
  origin: string,
): Required<Network> | undefined
