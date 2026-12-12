// Offline capability probe for Unkernel's packet interface. The far side
// is a synthetic echo responder, not a NetBird client or an OS interface.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createKernel, NetStack } from 'unkernel'

function checksum(bytes) {
  let sum = 0
  for (let i = 0; i < bytes.length; i += 2)
    sum += (bytes[i] << 8) | (bytes[i + 1] ?? 0)
  while (sum > 65535) sum = (sum & 65535) + (sum >>> 16)
  return ~sum & 65535
}

test(
  'Unkernel rewrites an isolated Linux echo over NetTunnel and never retries a claimed route on NetBackend',
  { timeout: 30000 },
  async () => {
    const local = 0x6440000a,
      remote = 0x6440000b
    const sent = [],
      fallback = []
    const tunnel = {
      ipv4: local,
      routesIPv4: (ip) => ip === remote,
      onPacket: null,
      resolve: (name) => (name === 'echo.potty.test' ? ['100.64.0.11'] : []),
      sendPacket(bytes) {
        const packet = bytes.slice()
        const view = new DataView(
          packet.buffer,
          packet.byteOffset,
          packet.length,
        )
        const header = (packet[0] & 15) * 4
        sent.push({
          src: view.getUint32(12),
          dst: view.getUint32(16),
          protocol: packet[9],
          type: packet[header],
        })
        if (sent.length > 1 || packet[9] !== 1 || packet[header] !== 8)
          return false
        // Swapping the two addresses preserves the IPv4 header checksum.
        view.setUint32(12, remote)
        view.setUint32(16, local)
        packet[header] = 0
        view.setUint16(header + 2, 0)
        view.setUint16(header + 2, checksum(packet.subarray(header)))
        queueMicrotask(() => this.onPacket?.(packet))
        return true
      },
    }
    const backend = {
      connect() {
        throw Error('TCP disabled')
      },
      async ping(ip) {
        fallback.push(ip)
        return false
      },
      async lookup(name) {
        fallback.push(name)
        return []
      },
    }
    const net = new NetStack({ backend, tunnel })
    const vm = await createKernel({ worker: false, memoryMiB: 384, net })
    try {
      const ping = () =>
        vm.exec('busybox', ['ping', '-c', '1', '-W', '2', 'echo.potty.test'])
      const first = await ping()
      assert.equal(first.exitCode, 0, first.stderr + first.stdout)
      assert.deepEqual(sent, [
        { src: local, dst: remote, protocol: 1, type: 8 },
      ])
      const second = await ping()
      assert.notEqual(second.exitCode, 0)
      assert.ok(sent.length >= 2)
      assert.equal(net.stats.tunnel.mode, 'rewrite')
      assert.ok(net.stats.tunnel.noRoute >= 1)
      assert.deepEqual(fallback, [])
    } finally {
      await vm.stop()
      net.close()
    }
    assert.equal(tunnel.onPacket, null)
  },
)
