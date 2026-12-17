type ErrorCode =
  | 'IDENTITY'
  | 'DEVICE'
  | 'CONFIG'
  | 'START'
  | 'REJECTED'
  | 'CANCELLED'
  | 'CLOSED'
  | 'BUSY'
  | 'DENIED'
  | 'NO_ROUTE'
  | 'DNS_FAILED'
  | 'ENOTFOUND'
  | 'IO'
  | 'TIMEOUT'

const messages: Record<ErrorCode, string> = {
  IDENTITY:
    'Cannot use saved peer. Check the passphrase, browser storage and other tabs. Forget an existing identity before replacing it.',
  DEVICE:
    'Device login failed or expired. Check device flow support and browser access to the identity provider.',
  CONFIG: 'Invalid NetBird configuration',
  START:
    'NetBird could not start. Check the browser assets, management URL and setup key.',
  REJECTED:
    'Management rejected the NetBird login. Verify the management URL, key usage and expiry in the same account.',
  CANCELLED: 'NetBird operation cancelled',
  CLOSED: 'NetBird closed',
  BUSY: 'NetBird capacity reached',
  DENIED: 'NetBird destination unavailable',
  NO_ROUTE: 'No active NetBird exit route',
  DNS_FAILED: 'NetBird DNS unavailable',
  ENOTFOUND: 'Unknown NetBird destination',
  IO: 'NetBird connection failed',
  TIMEOUT: 'NetBird operation timed out',
}
export class NetbirdError extends Error {
  readonly code: ErrorCode
  // The original SDK declaration inherited Error's optional parameters.
  constructor(code?: string, options?: ErrorOptions)
  constructor(code: string = 'IO') {
    const known = (Object.hasOwn(messages, code) ? code : 'IO') as ErrorCode
    super(messages[known])
    this.name = 'NetbirdError'
    this.code = known
  }
}
