const status = document.querySelector('output')
const list = document.querySelector('section')
async function load(id) {
  list.inert = true
  try {
    const response = id
      ? await fetch('/api/tasks/' + id, { method: 'POST' })
      : await fetch('/api/tasks')
    if (!response.ok) throw Error('Request failed')
    const tasks = await response.json()
    list.replaceChildren(
      ...tasks.map((task) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.setAttribute('aria-pressed', String(!!task.done))
        button.textContent = task.label
        button.onclick = () => load(task.id)
        return button
      }),
    )
    status.textContent =
      tasks.filter((task) => task.done).length +
      ' of ' +
      tasks.length +
      ' completed'
  } catch {
    status.textContent =
      'Cannot load tasks. Refresh to check the current state.'
  } finally {
    list.inert = false
  }
}
await load()
