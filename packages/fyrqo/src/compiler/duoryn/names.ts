/** Names, numbers and texts as Duoryn writes them. */

/**
 * `name` with the letters that a name in Duoryn has. Each kind of name begins with a mark of its own (`prefix`), so none
 * is a word of the language, an operation or one of the runtime. Of a variable that begins with `_`, Duoryn does not
 * ask that something reads it.
 */
export function named(prefix: string, name: string, taken: Set<string>): string {
  const plain = name.replace(/[^A-Za-z0-9_]/gu, (c) => `u${c.codePointAt(0)?.toString(16)}_`)
  const base = `${prefix}${prefix === '_' && plain.startsWith('_') ? 'v' : ''}${plain}`
  let free = base
  for (let n = 2; taken.has(free); n++) free = `${base}_${n}`
  taken.add(free)
  return free
}

/** A Float. One that is no number, or has no end, is worked out: no literal has it. */
export function number(value: number): string {
  if (Number.isNaN(value)) return '(0.0 / 0.0)'
  if (!Number.isFinite(value)) return value > 0 ? '(1.0 / 0.0)' : '(-1.0 / 0.0)'
  const text = Object.is(value, -0) ? '-0' : String(value).replace('e+', 'e')
  const float = /[.e]/.test(text) ? text : `${text}.0`
  return float.startsWith('-') ? `(${float})` : float
}

/** Characters that Duoryn wants as an escape: some turn the text around that an editor shows. */
const ESCAPED = /[\u007f-\u009f\u2028-\u202e\u2066-\u2069\ufeff]/g

/** A Text. */
export const text = (value: string): string =>
  JSON.stringify(value).replace(
    ESCAPED,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )

/** A list of Texts. */
export const listText = (all: readonly string[]): string =>
  all.length ? `[${all.map(text).join(', ')}]` : 'emptyList<Text>()'

/** What an endpoint may do, in place of what the functions that it calls need. The generated main writes it. */
export const ENDPOINT_NEEDS = '@needs@'
