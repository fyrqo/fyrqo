/**
 * Notes what each `Response` is made of (`#config/made`), before the app's modules load. Bun before 1.5 forgets it once
 * the body is read or passed on: `new Response('text')` went out as `application/octet-stream`. So there a text gets its
 * type where it is made, as Bun writes it itself: an empty one has none.
 */
import { noteResponses } from '#config/made'

const forgets = typeof Bun !== 'undefined' && Bun.semver.satisfies(Bun.version, '<1.5.0')

noteResponses({
  typeOf: forgets ? (text) => (text ? 'text/plain;charset=utf-8' : undefined) : undefined,
})
