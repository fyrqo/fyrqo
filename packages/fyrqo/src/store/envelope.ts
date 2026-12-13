/**
 * The saved copy of a persisted store: one format, read by the store and by before-paint scripts (`store(id)` from
 * `fyrqo/before-paint`), so neither keeps a copy of it.
 */
import { isRecord } from '#config/guards'
import { deserialize } from '#config/serial'

type Data = Record<string, unknown>

/** What a persisted store writes under its key. */
export interface Envelope {
  v: number
  /** `1`: `d` is in the serialized form (RFC 0016); absent in copies saved before it, as plain JSON. */
  f?: 1
  /** When it was written (ms since the epoch), for `maxAge`; absent in copies saved before it was kept. */
  w?: number
  d: unknown
}

/** How a saved copy is opened: the store's `version`, and its `maxAge` and `migrate`. */
export interface OpenOptions {
  version: number
  maxAge?: number | undefined
  migrate?: ((data: Data, fromVersion: number) => Data) | undefined
}

/**
 * The data in a saved copy, or `null`: not an envelope, unreadable, expired (or written "in the future": the clock
 * moved back; or saved before write times were kept), or of another version that `migrate` doesn't upgrade.
 */
export function openEnvelope(raw: unknown, { version, maxAge, migrate }: OpenOptions): Data | null {
  if (!isRecord(raw)) return null
  const { v, f, w, d: saved } = raw
  if (typeof v !== 'number' || !saved) return null
  if (maxAge !== undefined) {
    const age = Date.now() - (typeof w === 'number' ? w : Number.NaN)
    if (!(age >= 0 && age <= maxAge)) return null
  }
  let d: unknown
  try {
    d = f === 1 ? deserialize(saved) : saved
  } catch {
    return null
  }
  if (!isRecord(d)) return null
  if (v === version) return d
  return migrate ? migrate(d, v) : null
}
