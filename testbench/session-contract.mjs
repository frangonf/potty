export async function contract(workspace) {
  const received = [],
    output = []
  const wait = async (fn) => {
    for (let i = 0; i < 100; i++) {
      if (fn()) return
      await new Promise((r) => setTimeout(r, 40))
    }
    throw Error('Missing SDK event')
  }
  const text = (m) =>
    m.snapshot?.visibleLines.map((l) => l.text).join('\n') || ''
  const first = await workspace.create((m) => received.push(m))
  const id = first.sessionId
  if (!id || !(await workspace.list()).sessions.some((s) => s.id === id))
    throw Error('Missing ID')
  const observer = await workspace.watch(id, (m) => output.push(m))
  if (observer.send({ type: 'input', text: 'not allowed' }))
    throw Error('Observer can send')
  const event = { type: 'input', text: "printf 'SDK_%s\\n' PASSED\r" }
  if (!first.send(event)) throw Error('No control')
  await wait(() => output.some((m) => text(m).includes('SDK_PASSED')))
  await first.detach()
  if (first.send(event)) throw Error('Stale input')
  const second = await workspace.attach(id, (m) => received.push(m))
  if (!second.send({ type: 'input', text: 'exit 11\r' }))
    throw Error('Cannot send after attach')
  await wait(() => received.some((m) => m.type === 'exit' && m.exitCode === 11))
  await wait(() => output.some((m) => m.type === 'exit' && m.exitCode === 11))
  await workspace.dispose()
  return 'create/list/watch/read-only/detach/attach/exit passed'
}
