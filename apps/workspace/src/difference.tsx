import React from 'react'
import { firstMismatch } from '../../../packages/protocol/src/comparison.ts'

function literal(row: string | null) {
  if (row === null) return 'End of file'
  return JSON.stringify(row).replace(
    /[\x7f-\xff]/g,
    (c) => '\\x' + c.charCodeAt(0).toString(16),
  )
}

export function Difference({
  expected,
  actual,
}: {
  expected: Uint8Array
  actual: Uint8Array
}) {
  const diff = firstMismatch(expected, actual)
  if (!diff) return <p>Standard output matches exactly.</p>
  return (
    <div className="difference">
      <strong>First difference · line {diff.line}</strong>
      Expected<code>{literal(diff.expected)}</code>
      Actual<code>{literal(diff.actual)}</code>
    </div>
  )
}
