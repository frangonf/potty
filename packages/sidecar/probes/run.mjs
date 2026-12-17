import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

export function runProbe(executable, timeoutMs = 15_000) {
  const result = spawnSync(
    executable,
    [fileURLToPath(new URL('./runtime.mjs', import.meta.url))],
    {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '',
        NODE_PATH: '',
      },
      encoding: 'utf8',
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
    },
  )
  let report = null
  let error = null
  try {
    report = JSON.parse(result.stdout)
  } catch {
    error = 'Runtime did not return a JSON probe report'
  }
  return {
    ok: result.status === 0 && !result.error && report?.ok === true,
    executable,
    exitCode: result.status,
    signal: result.signal,
    stderr: result.stderr,
    stdout: report ? undefined : result.stdout,
    error: result.error?.message ?? error,
    errorCode: result.error?.code ?? null,
    report,
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = runProbe(process.argv[2] ?? process.execPath)
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = result.ok ? 0 : 1
}
