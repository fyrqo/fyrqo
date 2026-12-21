import type { Spec } from '#config'

export const str = (doc: string, def?: unknown): Spec => ({ type: 'string', doc, default: def })
export const num = (doc: string, def?: unknown): Spec => ({ type: 'number', doc, default: def })
export const bool = (doc: string, def?: unknown): Spec => ({ type: 'boolean', doc, default: def })
/** A whole number of at least `min`: a count, or a time in whole units. */
export const whole = (doc: string, def: unknown, min: number): Spec => ({
  type: 'number',
  doc,
  default: def,
  min,
  integer: true,
})
