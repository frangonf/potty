// Next generates preview credentials when it builds. The packer removes
// those values. Initialize this guest's own credentials before starting it.
const { randomBytes } = require('node:crypto')
const { readFileSync, writeFileSync } = require('node:fs')

const manifest = 'build/prerender-manifest.json'
const value = JSON.parse(readFileSync(manifest, 'utf8'))
value.preview = {
  previewModeId: randomBytes(16).toString('hex'),
  previewModeSigningKey: randomBytes(32).toString('hex'),
  previewModeEncryptionKey: randomBytes(32).toString('hex'),
}
writeFileSync(manifest, JSON.stringify(value))
writeFileSync(
  'build/server/preview-props.json',
  JSON.stringify(value.preview),
  { mode: 0o600 },
)
process.env.HOSTNAME = '127.0.0.1'
process.env.NEXT_TELEMETRY_DISABLED = '1'
require('./server.js')
