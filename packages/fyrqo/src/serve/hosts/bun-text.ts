/**
 * Bun before 1.5 forgets what a `Response` was made of once its body is read or passed on: `new Response('text')` went
 * out as `application/octet-stream`. Neither its headers nor its body say that it is a text, so there it gets its type
 * where it is made. Loaded before the app's modules.
 */
import { onResponses, typeText } from '../made-responses.ts'

/** As Bun writes it itself. */
const TEXT = 'text/plain;charset=utf-8'

if (typeof Bun !== 'undefined' && Bun.semver.satisfies(Bun.version, '<1.5.0'))
  onResponses((response, body) => {
    // An empty text has no type on Bun. To ask for the type of a `Blob` or a form now keeps it in the headers.
    if (body !== '') typeText(response, body, TEXT)
  })
