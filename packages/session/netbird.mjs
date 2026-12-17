import { createNetbird } from '@potty/netbird'
import { netbirdBackend } from '@potty/unkernel-netbird'
/** @import { NetbirdOptions } from '@potty/netbird' */
/** @import { EnrollmentConfig } from '../netbird/peer.ts' */

/**
 * @param {string} assets
 * @param {EnrollmentConfig & Pick<NetbirdOptions, 'onAuth'>} config
 */
export async function joinNetbird(assets, config) {
  const peer = createNetbird({
    ...config,
    assets,
    listenPorts: config.publish?.map((rule) => rule.port),
  })
  await peer.connect()
  return { peer, backend: netbirdBackend(peer, { owned: true }) }
}
