/** What a server in another language has of `Date`. */

/** What is the same in each zone. */
const METHODS = [
  'getTime',
  'getUTCDate',
  'getUTCDay',
  'getUTCFullYear',
  'getUTCHours',
  'getUTCMilliseconds',
  'getUTCMinutes',
  'getUTCMonth',
  'getUTCSeconds',
  'toISOString',
  'valueOf',
] as const

/** What depends on the zone of the server. */
const LOCAL = [
  'getDate',
  'getDay',
  'getFullYear',
  'getHours',
  'getMilliseconds',
  'getMinutes',
  'getMonth',
  'getSeconds',
  'getTimezoneOffset',
] as const

export type LocalDateMethod = (typeof LOCAL)[number]
export type DateMethod = (typeof METHODS)[number] | LocalDateMethod

const NAMES: ReadonlySet<string> = new Set([...METHODS, ...LOCAL])
const LOCALS: ReadonlySet<string> = new Set(LOCAL)

export const isLocalDate = (name: unknown): name is LocalDateMethod =>
  typeof name === 'string' && LOCALS.has(name)

export const isDateMethod = (name: string): name is DateMethod => NAMES.has(name)

const SETTERS = [
  'setDate',
  'setFullYear',
  'setHours',
  'setMilliseconds',
  'setMinutes',
  'setMonth',
  'setSeconds',
  'setTime',
  'setUTCDate',
  'setUTCFullYear',
  'setUTCHours',
  'setUTCMilliseconds',
  'setUTCMinutes',
  'setUTCMonth',
  'setUTCSeconds',
] as const

export type DateSetter = (typeof SETTERS)[number]

/** What changes a date in place. */
export const DATE_SETS: ReadonlySet<string> = new Set(SETTERS)

export const isDateSetter = (name: string): name is DateSetter => DATE_SETS.has(name)

/** Whether the setter `name` counts in the zone of the server. */
export const setsLocal = (name: string): boolean => name !== 'setTime' && !name.startsWith('setUTC')
