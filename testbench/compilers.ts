import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { version } from 'typescript'
import api from 'typescript6'

const cli = execFileSync('tsc', ['--version'], { encoding: 'utf8' }).trim()
console.log('Type checker', cli, '· Packaging API', api.version)
assert.match(version, /^7\./)
assert.equal(cli, 'Version ' + version)
assert.match(api.version, /^6\./)
assert.equal(typeof api.createSourceFile, 'function')
assert.equal(typeof api.transpileDeclaration, 'function')
