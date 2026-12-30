const expected = 'Expected POTTY_SOAK_JOBS to be an integer from 1 to 10'

export function validateSoakJobs(
  value: unknown,
): asserts value is number | undefined {
  if (value === undefined) return
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 10
  )
    throw Error(expected)
}

export function soakJobs(value: string | undefined): number | undefined {
  if (value === undefined) return
  const jobs = Number(value)
  validateSoakJobs(jobs)
  if (String(jobs) !== value) throw Error(expected)
  return jobs
}

// A matrix child has its own Unix process group. If the coordinator is
// killed without running its signal handler, the private IPC channel still
// closes. Stop only this job and let Playwright close its browser group.
export function watchCoordinator(jobs: number | undefined) {
  if (jobs === undefined) return
  if (!process.connected || !process.channel || process.pid <= 1)
    throw Error('Missing soak coordinator')
  process.once('disconnect', () => {
    process.kill(-process.pid, 'SIGTERM')
    setTimeout(() => process.kill(-process.pid, 'SIGTERM'), 4000).unref()
    setTimeout(() => process.kill(-process.pid, 'SIGKILL'), 8000).unref()
  })
  // The coordinator waits for us to exit. The link cannot keep us alive.
  process.channel.unref()
}
