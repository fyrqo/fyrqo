/** Type guards for values read from JSON, config files and host objects, one copy for every area. */

/** Whether `v` is an object with fields (not `null`, not an array). */
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** `v` if it is an object with fields, else `undefined`. */
export const record = (v: unknown): Record<string, unknown> | undefined =>
  isRecord(v) ? v : undefined

/** The objects of an array (an empty list when `v` is not one). */
export const records = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter(isRecord) : []
