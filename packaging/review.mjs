// Standalone action and CLI. Run with Node and no installed dependencies.
import { writeFileSync } from 'node:fs'
import {
  inspectReview,
  packReview,
  regular,
  MAX_REVIEW_BYTES,
} from '../packages/session/src/node/review.mjs'
export { inspectReview, packReview, MAX_REVIEW_BYTES }
export { reviewMetadata } from '../packages/session/src/node/review.mjs'

if (import.meta.main) {
  const [command, input, output, ...extra] = process.argv.slice(2)
  if (command === 'pack' && input && output && !extra.length) {
    const bytes = packReview(input)
    writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 })
    console.log(
      JSON.stringify({ ...inspectReview(bytes), bytes: bytes.length }),
    )
  } else if (command === 'inspect' && input && output === undefined) {
    console.log(JSON.stringify(inspectReview(regular(input, MAX_REVIEW_BYTES))))
  } else
    throw Error(
      'Use pack <CI directory> <new review.potty> or inspect <review.potty>',
    )
}
