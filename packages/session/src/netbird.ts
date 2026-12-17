import { createNetbird } from '@potty/netbird'
import { netbirdBackend } from '@potty/unkernel-netbird'
import type { NetbirdOptions } from '@potty/netbird'

import type { EnrollmentConfig } from '../../netbird/src/peer.ts'

export async function joinNetbird(
  assets: string,
  config: EnrollmentConfig & Pick<NetbirdOptions, 'onAuth'>,
) {
  const peer = createNetbird({
    ...config,
    assets,
    listenPorts: config.publish?.map((rule) => rule.port),
  })
  await peer.connect()
  return { peer, backend: netbirdBackend(peer, { owned: true }) }
}
