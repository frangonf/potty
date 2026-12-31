import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import test from 'node:test'
import { rejectionProbe, rejected } from './netbird-relay/rejection.mjs'

test('the relay probe requires a failed certificate check, failed wget and no response body', (t) => {
  const cwd = mkdtempSync('/tmp/potty-relay-check-')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  // Only model the guest's output. No network client runs in the host test.
  const probe = (status, error, body = '') => {
    const run = spawnSync(
      '/bin/sh',
      [
        '-c',
        [
          'busybox() {',
          '  if [ "$1" = grep ]; then shift; command grep "$@"; return; fi',
          '  [ "$*" = "wget -T 8 -O - https://www.example.com/" ] || exit 99',
          '  printf "%s" "$BODY"; printf "%s\\n" "$ERROR" >&2; return "$STATUS"',
          '}',
          rejectionProbe,
        ].join('\n'),
      ],
      {
        cwd,
        encoding: 'utf8',
        env: {
          PATH: '/usr/bin:/bin',
          HOME: cwd,
          STATUS: String(status),
          ERROR: error,
          BODY: body,
        },
      },
    )
    assert.equal(run.status, 0)
    return rejected.test(run.stdout)
  }
  // At 103 columns this OpenSSL diagnostic wraps between 'fai' and 'led'.
  const diagnostic =
    '28FDFFF5FFFF0000:error:0A000086:SSL routines:tls_post_process_server_certificate:certificate verify failed:ssl/statem/statem_clnt.c:2124:'
  assert.equal(probe(1, diagnostic), true)
  assert.equal(probe(0, diagnostic), false)
  assert.equal(probe(1, 'Connection timed out'), false)
  assert.equal(probe(1, diagnostic, '203.0.113.17'), false)
  assert.equal(rejected.test(rejectionProbe), false)
})
