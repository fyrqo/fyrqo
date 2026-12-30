/** The operations of the form that ask something outside of the program: `fetch()`, and the objects of packages. */
import type { Value } from './form.ts'

/** `await Promise.all(of)`, for a target with types. `of`: a list or a call of `map`, with what each of its promises gives. */
export interface Together {
  op: 'together'
  of: Value
  at: number
}

/** `await fetch(url, { method, headers, body })`, for a target with types. */
export interface Fetch {
  op: 'fetch'
  method: string
  url: Value
  headers: readonly SentHeader[]
  body: Value | undefined
  /** `signal: AbortSignal.timeout(ends)`: the milliseconds after which the call ends. */
  ends?: Value | undefined
  at: number
}

/**
 * A call on an object that a package has in this target as well: `await env.DB.collection('users').get(id)`. `path`: the
 * names of the methods, and `args` the arguments of each. `says`: where the checker knows what it gives.
 */
export interface Bound {
  op: 'bound'
  /** The package. */
  to: string
  path: string
  args: readonly (readonly Value[])[]
  /** It changes nothing, so it may be done once more. */
  asks: boolean
  says: number
  at: number
}

/** A header of a call, with its name in small letters. `sent`: false for one that only the connection has. */
export interface SentHeader {
  readonly name: string
  readonly value: Value
  readonly sent: boolean
}

/** What is read of the answer to a `fetch`. `name`: of a header. */
export interface Received {
  op: 'received'
  of: Value
  part: 'ok' | 'status' | 'header' | 'text' | 'json' | 'form'
  name: string
  at: number
}
