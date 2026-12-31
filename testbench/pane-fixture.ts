import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

export function request(method: string, params: object, cwd = '/tmp') {
  return { id: randomUUID(), method, params, caller: { pid: process.pid, cwd } }
}

export function line(path: string, chunks: (string | Buffer)[]) {
  return new Promise<string>((resolve, reject) => {
    const socket = createConnection(path, () => {
      for (const chunk of chunks) socket.write(chunk)
    })
    const timer = setTimeout(
      () => socket.destroy(Error('Pane reply timed out')),
      7500,
    )
    let reply = ''
    socket.setEncoding('utf8')
    socket.on('data', (data) => {
      reply += data
    })
    socket.once('error', reject)
    socket.once('close', () => {
      clearTimeout(timer)
      resolve(reply)
    })
  })
}

export async function call(path: string, message: ReturnType<typeof request>) {
  const reply = await line(path, [JSON.stringify(message) + '\n'])
  assert.match(reply, /^[^\n]+\n$/)
  const parsed = JSON.parse(reply)
  assert.equal(parsed.id, message.id)
  if (parsed.error) throw Error(parsed.error.message)
  return parsed.result
}
