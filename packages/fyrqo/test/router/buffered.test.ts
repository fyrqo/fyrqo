import { expect, test } from 'bun:test'
import * as here from '#router/codecs'

// A build bundles the app, and then the server around it: the built server has this module twice.
test('the body of an answer that one copy of the module made is known to the other one', () => {
  // (By its path: Bun 1.4 takes no notice of a query behind a `file:` address.)
  const loaded: Promise<typeof here> = import(`${import.meta.dir}/../../src/router/codecs.ts?copy`)
  return loaded.then((copy) => {
    // With one copy the test would prove nothing.
    expect(copy).not.toBe(here)
    const answer = copy.buffered('hello', {})
    expect(here.bodies.has(answer)).toBe(true)
    expect(here.bodies.get(answer)).toBe('hello')
    // It is of that answer: another one with its body and headers has none.
    expect(here.bodies.has(new Response(answer.body, answer))).toBe(false)
  })
})

test('an answer that was made elsewhere has none', () => {
  expect(here.bodies.has(new Response('hello'))).toBe(false)
  expect(here.bodies.get(new Response('hello'))).toBeUndefined()
})
