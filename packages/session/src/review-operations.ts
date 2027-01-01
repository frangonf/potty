// Reset and restart must revoke access immediately, even while the user
// switches from the editor or changes tab. Finish only the current Linux
// file operation. A queued write must never reach the next generation.
export function reviewOperations(revoke: () => void) {
  let total = 0
  let tail = Promise.resolve()
  let busy = false
  let closed = false
  function available() {
    if (busy || closed) throw Error('Review guest unavailable')
  }
  return {
    available,
    get closed() {
      return closed
    },
    close() {
      closed = true
      revoke()
    },
    async file<T>(operation: () => Promise<T>) {
      available()
      if (total >= 8) throw Error('Guest file queue full')
      total++
      const result = tail
        .then(() => {
          available()
          return operation()
        })
        .finally(() => {
          total--
        })
      tail = result.then(
        () => {},
        () => {},
      )
      return result
    },
    async change<T>(operation: () => Promise<T>) {
      available()
      busy = true
      try {
        revoke()
        await tail
        if (closed) throw Error('Review guest unavailable')
        return await operation()
      } finally {
        busy = false
      }
    },
  }
}
