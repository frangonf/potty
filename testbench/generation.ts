// PRs use reproducible examples. Longer runs override the seed and scale each
// property's own budget, including the smaller budgets for guest/PTY tests.
export function generation(defaultSeed: number, runs = 100, env = process.env) {
  const seed = Number(env.POTTY_TEST_SEED ?? defaultSeed)
  const scale = Number(env.POTTY_TEST_SCALE ?? 1)
  if (
    env.POTTY_TEST_SEED?.trim() === '' ||
    !Number.isInteger(seed) ||
    seed < -2147483648 ||
    seed > 2147483647
  )
    throw Error('Expected a signed 32-bit POTTY_TEST_SEED')
  if (!Number.isInteger(scale) || scale < 1 || scale > 100)
    throw Error('Expected POTTY_TEST_SCALE from 1 to 100')
  const path = env.POTTY_TEST_PATH
  if (
    path !== undefined &&
    (!env.POTTY_TEST_SEED || !/^\d+(:\d+)*$/.test(path))
  )
    throw Error(
      'Replay requires POTTY_TEST_SEED and a fast-check POTTY_TEST_PATH',
    )
  return {
    seed,
    numRuns: path === undefined ? runs * scale : 1,
    ...(path !== undefined && { path, endOnFailure: true }),
  }
}
