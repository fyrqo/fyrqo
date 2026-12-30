/** Values of the form that a target with types has for what code makes with the web platform: addresses, queries, bytes, ids, lists of places. */

import type { Value } from './form.ts'

/** SHA-1, SHA-256 or SHA-512. */
export type Hash = 1 | 256 | 512

/** `paginate({ items, cursor, limit })`: an answer with a list and the address of the next part of it. */
export interface Paged {
  op: 'paged'
  items: Value
  cursor: Value
  limit: Value
  at: number
}

/** `ctx.audit(event, details)`, which gives nothing. */
export interface Audit {
  op: 'audit'
  event: Value
  details: Value | undefined
  at: number
}

export type WebValue =
  | Audit
  | Paged
  /**
   * `Object.groupBy(list, by)` and `Map.groupBy(list, by)`, for a target with types. `names`: the name of each item's
   * group, of the list that `list` holds.
   */
  | { op: 'grouped'; map: boolean; of: Value; list: string; names: Value; at: number }
  /** `new URLSearchParams(from)`, for a target with types. */
  | { op: 'query'; from: Value | undefined; at: number }
  /** `new Headers(from)`, for a target with types. */
  | { op: 'headers'; from: Value | undefined; at: number }
  /** Bytes and what is made of them, for a target with types. `sealed`: an HMAC of all but the first, which is its key. */
  | {
      op: 'bytes'
      way:
        | 'base64'
        | 'base64url'
        | 'decoded'
        | 'digest'
        | 'encoded'
        | 'hex'
        | 'key'
        | 'made'
        | 'random'
        | 'read64'
        | 'same'
        | 'sealed'
        | 'text'
        | 'verified'
      hash?: Hash
      args: readonly Value[]
      at: number
    }
  /** `new URL(ctx.request.url)`, for a target with types. */
  | { op: 'asked' }
  /** `new URL(from, base)`, for a target with types. `asks`: `URL.canParse(from, base)`. */
  | { op: 'address'; from: Value; base: Value | undefined; asks: boolean; at: number }
  /** `crypto.randomUUID()`, for a target with types. */
  | { op: 'randomId'; at: number }
  /** As many times `undefined`: `Array.from({ length: count })`, for a target with types. */
  | { op: 'places'; count: Value; at: number }
