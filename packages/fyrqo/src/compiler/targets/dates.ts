/** What of `Date` is the same in each zone, so that a server in another language has it too. */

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

export type DateMethod = (typeof METHODS)[number]

const NAMES: ReadonlySet<string> = new Set(METHODS)

export const isDateMethod = (name: string): name is DateMethod => NAMES.has(name)
