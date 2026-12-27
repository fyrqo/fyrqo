/**
 * How Fyrqo's servers get an answer without a promise. A handler returns a promise, as its type says; Fyrqo's own can
 * also say at once what they have at once. That is known by the function itself and is no field of anything: an app that
 * wraps a handler and takes its fields along has its own function, which is the one to ask.
 */
import type { Maybe } from './maybe.ts'

/** What answers as the app's handler (the key) does: the answer itself, when nothing on the way had to wait. */
export const answersAtOnce = new WeakMap<
  object,
  (request: Request, platform: unknown) => Maybe<Response>
>()

/** The same for the `compress` of a compressor. */
export const compressesAtOnce = new WeakMap<
  object,
  (request: Request, response: Response, immutablePrefix?: string) => Maybe<Response>
>()
