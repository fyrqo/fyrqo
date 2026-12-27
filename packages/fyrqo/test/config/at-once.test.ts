import { expect, test } from 'bun:test'
import * as here from '#config/at-once'

// A build bundles the app, and then the server around it: the built server has this module twice.
test('what one copy of the module knows of a function, the other one does too', async () => {
  // (By its path: Bun 1.4 takes no notice of a query behind a `file:` address.)
  const copy: typeof here = await import(`${import.meta.dir}/../../src/config/at-once.ts?copy`)
  // With one copy the test would prove nothing.
  expect(copy).not.toBe(here)
  const handler = async () => new Response()
  copy.answersAtOnce.set(handler, () => new Response())
  copy.compressesAtOnce.set(handler, (_, response) => response)
  expect(here.answersAtOnce.has(handler)).toBe(true)
  expect(here.compressesAtOnce.has(handler)).toBe(true)
})
