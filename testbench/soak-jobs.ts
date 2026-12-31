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
