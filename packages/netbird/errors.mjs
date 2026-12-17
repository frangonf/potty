/** @import { NetbirdError as PublicError } from './index.mjs' */
/** @type {Record<PublicError['code'], string>} */
const messages = {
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
  /** @param {string} code Unknown codes become IO. */
  constructor(code) {
    const known = /** @type {PublicError['code']} */ (
      Object.hasOwn(messages, code) ? code : 'IO'
    )
    super(messages[known])
    this.name = 'NetbirdError'
    /** @readonly */
    this.code = known
  }
}
