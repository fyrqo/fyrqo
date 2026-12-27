/**
 * The bodies of responses that JavaScript beside a Rust server makes. Bun knows whether a body is a text, and how long
 * it is, but tells only its own server: a `Response` made of a text has no `Content-Type` in its headers there, which
 * the standard gives it. So this process notes what a response is made of.
 */
import { onResponses, typeText } from './made-responses.ts'

/** Responses whose body is all there, and the files among them. */
const made = new WeakMap<object, Blob | true>()

const TEXT = 'text/plain;charset=UTF-8'

/** Notes them from now on. The module that Bun starts with does it before it loads the app. */
export function noteResponses(): void {
  onResponses((response, body) => {
    made.set(response, body instanceof Blob ? body : true)
    typeText(response, body, TEXT)
  })
}

/** What the body of `response` is made of, when all of it is there: a `Blob`, or something in memory. */
export const madeOf = (response: Response): Blob | true | undefined => made.get(response)
