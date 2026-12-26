export function download(text: string, name = 'potty-bundle.json') {
  const link = document.createElement('a')
  link.download = name
  link.href = URL.createObjectURL(
    new Blob([text], { type: 'application/json' }),
  )
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
