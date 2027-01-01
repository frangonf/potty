import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderedPages } from '../packaging/review-next.mjs'

test('The order in which Next.js finishes its pages does not change the artifact', () => {
  const pages = {
    '/_app': 'pages/_app.js',
    '/': 'pages/index.js',
    '/_document': 'pages/_document.js',
  }
  const other = Object.fromEntries(Object.entries(pages).reverse())
  const result = orderedPages(JSON.stringify(pages))
  assert.equal(orderedPages(JSON.stringify(other)), result)
  assert.deepEqual(JSON.parse(result), pages)
})
