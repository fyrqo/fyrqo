/** The checks of `route()` schemas in Duoryn, made from the same description as those in JavaScript and Rust. */
import { text } from '#compiler/duoryn'
import type * as Defaults from '#config/defaults-schema'
import { isRecord } from '#config/guards'
import { formats, isData } from '#openapi/portable'
import { type CheckNode, type Limit, NONE, NOT_ONE, NOTHING } from './validator-nodes.ts'

/** The constant of `server.duo` with this number. It has the name of the default, which `scripts/gen-defaults.ts` checks. */
const MOST: keyof typeof Defaults = 'SCHEMA_MAX_ISSUES'

const texts = (all: readonly string[]): string =>
  all.length ? `[${all.map(text).join(', ')}]` : 'emptyList<Text>()'

/** A number of a schema as a Float. */
const float = (value: number): string => {
  const shown = String(value).replace('e+', 'e')
  return /[.e]/.test(shown) ? shown : `${shown}.0`
}

/** Ends a check with one issue more. */
const wrong = (message: string): string =>
  `return Checked { value: _v, issues: _e + issue(_p, ${text(message)}) }`

/** The schemas for the same value: each gets what the one before it made of it. */
function others(n: CheckNode): string[] {
  const full = `_n + _e.len >= ${MOST}`
  const all = n.all.map(
    (sub, i) =>
      `if !(${full}) { let _a${i} = ${sub}(_v, _p, _n + _e.len, _t) _v = _a${i}.value _e += _a${i}.issues }`,
  )
  if (n.all.length) all.push(`if ${full} { return Checked { value: _v, issues: _e } }`)
  // One more issue than the last that counts ends a check, so the first one is enough to know.
  const tried = (sub: string): string => `${sub}(_v, _p, ${MOST} - 1, _t)`
  const any = n.any
    ? [
        'var _fits = false',
        ...n.any.map(
          (sub, i) =>
            `if !_fits { let _u${i} = ${tried(sub)} if _u${i}.issues.len == 0 { _v = _u${i}.value _fits = true } }`,
        ),
        `if !_fits { ${wrong(NONE)} }`,
      ]
    : []
  const one = n.one
    ? [
        'var _one = None<Json>()',
        ...n.one.map(
          (sub, i) =>
            `let _o${i} = ${tried(sub)} if _o${i}.issues.len == 0 { if _one.isSome() { ${wrong(NOT_ONE)} } _one = Some(_o${i}.value) }`,
        ),
        `match _one { Some(_b) { _v = _b } None { ${wrong(NOT_ONE)} } }`,
      ]
    : []
  const not = n.not ? [`if ${tried(n.not)}.issues.len == 0 { ${wrong(NOTHING)} }`] : []
  return [...all, ...any, ...one, ...not]
}

/** What a text of the schema has to match, with what to say where it does not. A format that nobody knows says nothing. */
export function patternsOf({ pattern, format }: CheckNode): { source: string; message: string }[] {
  const known = format !== undefined && Object.hasOwn(formats, format) ? formats[format] : undefined
  return [
    ...(pattern === undefined ? [] : [{ source: pattern, message: `Does not match ${pattern}` }]),
    ...(known ? [{ source: known.source, message: `Invalid ${format}` }] : []),
  ]
}

/** That the Text `value` matches. The program prepares a pattern that is written out once. */
export const fits = (source: string, value: string): string =>
  `matches(pattern(${text(source)}), ${value})`

/** The most steps that all repetitions of a pattern may come to. Duoryn takes 10,000 of its own kind, some more to a sign. */
const STEPS = 2000

/**
 * Whether Duoryn's patterns mean the same as JavaScript's with `source`. They do for all that Rust's take too
 * (`patternIssue`), but for what has more steps than they can hold, `(?i:…)`, and halves of a character.
 */
function isKnown(source: string): boolean {
  if (/\\u[dD][89a-fA-F]|\p{Surrogate}/u.test(source) || /\(\?(?!:|<\w)/.test(source)) return false
  const times = [...source.matchAll(/\{(\d+)(?:,(\d*))?\}/g)].map(([, least, most]) =>
    Math.max(1, Number(most || least)),
  )
  return times.reduce((all, one) => all * one, source.length) <= STEPS
}

/** Whether a schema has no check in Duoryn: one of its parts is a file, or a pattern that Duoryn has not. */
export function hasNoCheck(schema: unknown): boolean {
  if (Array.isArray(schema)) return schema.some(hasNoCheck)
  if (!isRecord(schema)) return false
  return Object.entries(schema).some(
    ([key, value]) =>
      key === 'x-fyrqo-file' ||
      (key === 'pattern' && typeof value === 'string' && !isKnown(value)) ||
      (!isData(key) && hasNoCheck(value)),
  )
}

/** The check of one schema, a function `(value, path, issues so far, whether values are texts)`. */
export function duorynCheck(name: string, n: CheckNode): string {
  const head = `private fn ${name}(_x: Json, _p: Text, _n: Int, _t: Bool) -> Checked {`
  if (n.nothing)
    return `${head} return Checked { value: _x, issues: issue(_p, ${text(NOTHING)}) } }`
  const out = [
    head,
    `${n.all.length || n.any || n.one ? 'var' : 'let'} _v = ${n.types.length ? `if _t { coerced(${texts(n.types)}, _x) } else { _x }` : '_x'}`,
    'var _e = emptyList<Issue>()',
    ...others(n),
  ]
  const fail = (test: string, message: string) => out.push(`if ${test} { ${wrong(message)} }`)
  if (n.types.length) fail(`!accepts(${texts(n.types)}, _v)`, `Expected ${n.types.join(' or ')}`)
  for (const c of n.choices) fail(`!chosen(${texts(c.values)}, _v)`, c.message)
  const bounds = (limits: readonly Limit[], value: string): string =>
    limits
      .map((l) => `if ${value} ${l.op} ${float(l.value)} { _e += issue(_p, ${text(l.message)}) }`)
      .join(' ')
  out.push('match _v {')
  const words = [
    ...(n.lengths.length
      ? [`let _len = toFloat(_w.chars().len) ${bounds(n.lengths, '_len')}`]
      : []),
    ...patternsOf(n).map(
      ({ source, message }) => `if !${fits(source, '_w')} { _e += issue(_p, ${text(message)}) }`,
    ),
  ]
  if (words.length) out.push(`    Word(_w) { ${words.join(' ')} }`)
  if (n.numbers.length) out.push(`    Number(_w) { ${bounds(n.numbers, '_w')} }`)
  if (n.sizes.length || n.item) {
    const long = n.sizes
      .filter((l) => l.op === '>')
      .map(
        (l) =>
          `if toFloat(_w.len) > ${float(l.value)} { return Checked { value: _v, issues: _e } } `,
      )
    const items = n.item
      ? `let _c = checkItems(_w, _p, _n + _e.len, _t, (x, p, n, t) => ${n.item}(x, p, n, t)) return Checked { value: _c.value, issues: _e + _c.issues }`
      : ''
    out.push(`    Items(_w) { ${bounds(n.sizes, 'toFloat(_w.len)')} ${long.join('')}${items} }`)
  }
  if (n.object && (!n.types.length || n.types.includes('object')))
    out.push(`    Fields(_a, _b) { ${object(n)} }`)
  out.push('    else { }', '}', 'return Checked { value: _v, issues: _e }')
  return `${out.join('\n    ')}\n}`
}

function object(n: CheckNode): string {
  const fields = n.fields.map((f) => {
    const fallback = f.fallback === undefined ? 'None<Text>()' : `Some(${text(f.fallback)})`
    return `Field { name: ${text(f.name)}, default: ${fallback}, required: ${f.required} }`
  })
  const cases = n.fields.map(
    (f, i) => `${i} { ${f.check}(${f.list ? 'listed(x, t)' : 'x'}, p, n, t) }`,
  )
  const rest = n.extra
    ? `${n.extra}(x, p, n, t)`
    : 'Checked { value: x, issues: emptyList<Issue>() }'
  const list = fields.length ? `[${fields.join(', ')}]` : 'emptyList<Field>()'
  return `return checkFields(_v, _p, _n, _t, ${list}, ${texts(n.needs)}, ${n.extra === false}, ${Boolean(n.extra)}, (i, x, p, n, t) => match i { ${cases.join(' ')} else { ${rest} } })`
}
