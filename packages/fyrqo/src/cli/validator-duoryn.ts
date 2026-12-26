/** The checks of `route()` schemas in Duoryn, made from the same description as those in JavaScript and Rust. */
import { text } from '#compiler/duoryn/build'
import type { CheckNode, Limit } from './validator-code.ts'

const texts = (all: readonly string[]): string =>
  all.length ? `[${all.map(text).join(', ')}]` : 'emptyList<Text>()'

/** A number of a schema as a Float. */
const float = (value: number): string => {
  const shown = String(value).replace('e+', 'e')
  return /[.e]/.test(shown) ? shown : `${shown}.0`
}

const none = (value: string): string =>
  `return Checked { value: ${value}, issues: emptyList<Issue>() }`

/** The check of one schema, a function `(value, path, issues so far, whether values are texts)`. */
export function duorynCheck(n: CheckNode): string {
  if (n.file || n.pattern !== undefined || n.format)
    throw new Error('Schemas with `pattern`, `format` or files are not part of this trial.')
  const out = [
    `private fn ${n.name}(_x: Json, _p: Text, _n: Int, _t: Bool) -> Checked {`,
    `let _v = ${n.types.length ? `if _t { coerced(${texts(n.types)}, _x) } else { _x }` : '_x'}`,
  ]
  const fail = (test: string, message: string) =>
    out.push(`if ${test} { return Checked { value: _v, issues: issue(_p, ${text(message)}) } }`)
  if (n.types.length) fail(`!accepts(${texts(n.types)}, _v)`, `Expected ${n.types.join(' or ')}`)
  for (const c of n.choices) fail(`!chosen(${texts(c.values)}, _v)`, c.message)
  if (n.union) {
    // One more issue than the last that counts ends a check, so the first one is enough to know.
    for (const [i, sub] of n.union.entries())
      out.push(
        `let _u${i} = ${sub}(_x, _p, MOST_ISSUES - 1, _t)`,
        `if _u${i}.issues.len == 0 { return _u${i} }`,
      )
    fail('true', 'Does not match any allowed schema')
    out.push(none('_v'))
    return `${out.join('\n    ')}\n}`
  }
  const bounds = (limits: readonly Limit[], value: string): string =>
    limits
      .map((l) => `if ${value} ${l.op} ${float(l.value)} { _e += issue(_p, ${text(l.message)}) }`)
      .join(' ')
  out.push('var _e = emptyList<Issue>()', 'match _v {')
  if (n.lengths.length)
    out.push(`    Word(_w) { let _len = toFloat(_w.chars().len) ${bounds(n.lengths, '_len')} }`)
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
  if (!n.types.length || n.types.includes('object')) out.push(`    Fields(_a, _b) { ${object(n)} }`)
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
  return `return checkFields(_v, _p, _n, _t, ${list}, ${n.extra === false}, ${Boolean(n.extra)}, (i, x, p, n, t) => match i { ${cases.join(' ')} else { ${rest} } })`
}
