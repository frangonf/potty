export type Network =
  | { kind: 'direct'; endpoint: string }
  | { kind: 'gateway'; endpoint: string; token: string }
export declare function direct(options: { endpoint: string }): Network
export declare function gateway(options: {
  endpoint?: string
  token: string
}): Network
export declare function networkOptions(
  options: Network | undefined,
  origin: string,
): Network | undefined
