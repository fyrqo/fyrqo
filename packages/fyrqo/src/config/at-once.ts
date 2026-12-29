/**
 * How Fyrqo's servers get an answer without a promise. A handler returns a promise, as its type says; Fyrqo's own can
 * also say at once what they have at once. That is known by the function itself and is no field of anything: an app that
 * wraps a handler and takes its fields along has its own function, which is the one to ask.
 */
import { AT_ONCE_KEY, COMPRESS_KEY, FILES_KEY } from './keys-server.ts'
import type { Maybe } from './maybe.ts'

/**
 * What is known of functions, for every copy of this module in the process. A build bundles the app first, and then a
 * server around it: what the app's copy says has to reach the server's.
 */
function known<T>(key: symbol): WeakMap<object, T> {
  const there: WeakMap<object, T> | undefined = Reflect.get(globalThis, key)
  if (there) return there
  const made = new WeakMap<object, T>()
  Reflect.defineProperty(globalThis, key, { value: made })
  return made
}

/** What answers as the app's handler (the key) does: the answer itself, when nothing on the way had to wait. */
export const answersAtOnce =
  /* @__PURE__ */ known<(request: Request, platform: unknown) => Maybe<Response>>(AT_ONCE_KEY)

/** The same for the `compress` of a compressor. */
export const compressesAtOnce =
  /* @__PURE__ */ known<
    (request: Request, response: Response, immutablePrefix?: string) => Maybe<Response>
  >(COMPRESS_KEY)

/** Which file an answer is: its name from the folder of the files, and its version as `fileEtag` writes it. */
export interface FileVersion {
  readonly name: string
  readonly tag: string
}

/** The answers that are a file as it lies there: while one goes out, the server waits for nobody but the client. */
export const fileAnswers = /* @__PURE__ */ known<FileVersion>(FILES_KEY)
