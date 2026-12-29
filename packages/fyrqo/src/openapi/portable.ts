/**
 * What a schema may hold to mean the same on both runtimes. The rules: those Fyrqo's validator checks. The `pattern`
 * syntax: what JavaScript (`u` flag) and Rust's `regex-lite` compile with the same meaning. A portable build checks
 * every schema, so one that only one runtime can check fails the build instead of every request on the other.
 */
import { record } from '#config/guards'
import { schemaRules } from './rules.ts'

export { answersByLibrary } from './check-response.ts'
export { fields, holdsList, mayList, onlyList } from './fields.ts'
export { referenced } from './rules.ts'
export { checkedByLibrary } from './source.ts'
export { FORMATS as formats } from './validate.ts'

/** Why `pattern` is outside the portable subset, or `undefined` when both runtimes compile it. */
export function patternIssue(pattern: string): string | undefined {
  try {
    new RegExp(pattern, 'u')
  } catch (e) {
    return `is not valid JavaScript (${e instanceof Error ? e.message : String(e)})`
  }
  const rust = (what: string): string =>
    `uses ${what}, which Rust's regular expressions (regex-lite) can't compile`
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    const next = pattern[i + 1] ?? ''
    if (c === '\\') {
      if (/[1-9k]/.test(next)) return rust(`a backreference (\`\\${next}\`)`)
      if (next === '0') return rust('a NUL escape (`\\0`; write `\\x00`)')
      if (next === 'p' || next === 'P') return rust(`a Unicode property escape (\`\\${next}{…}\`)`)
      if (next === 'c') return rust('a control escape (`\\c`)')
      if (next === 'b' && inClass) return rust('a backspace escape (`[\\b]`; write `\\x08`)')
      i++
    } else if (inClass) {
      if (c === ']') inClass = false
      else if (c === '[') return rust('a nested class (escape `[` in a class as `\\[`)')
      else if ((c === '&' || c === '-' || c === '~') && next === c)
        return rust(`a class set operation (\`${c}${c}\`)`)
    } else if (c === '[') {
      inClass = true
      const empty = next === ']' || (next === '^' && pattern[i + 2] === ']')
      if (empty) return rust('an empty class (`[]` or `[^]`; write `[\\s\\S]` for any character)')
      if (next === '^') i++
    } else if (c === '(' && next === '?') {
      const kind = pattern.slice(i + 2, i + 4)
      if (kind[0] === '=' || kind[0] === '!') return rust(`a lookahead (\`(?${kind[0]}\`)`)
      if (kind === '<=' || kind === '<!') return rust(`a lookbehind (\`(?${kind}\`)`)
    }
  }
  return undefined
}

/** A `pattern` outside the portable subset: where it is, and why. */
export interface PatternProblem {
  /** The operation and the JSON Pointer of the keyword: `POST /api/items /body/properties/sku/pattern`. */
  at: string
  pattern: string
  issue: string
}

/** Keywords whose values are data, not schemas: a `pattern` key in them is not the keyword. */
const DATA = new Set(['const', 'default', 'enum', 'example', 'examples'])

export const isData = (keyword: string): boolean => DATA.has(keyword)

const pointer = (key: string): string => key.replaceAll('~', '~0').replaceAll('/', '~1')

/** The `pattern` keywords outside the portable subset in schemas keyed by operation. */
export function nonPortablePatterns(schemas: Record<string, unknown>): PatternProblem[] {
  const out: PatternProblem[] = []
  const walk = (node: unknown, op: string, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        walk(item, op, `${path}/${i}`)
      })
      return
    }
    if (typeof node !== 'object' || node === null) return
    for (const [key, value] of Object.entries(node)) {
      if (key === 'pattern' && typeof value === 'string') {
        const issue = patternIssue(value)
        if (issue) out.push({ at: `${op} ${path}/pattern`, pattern: value, issue })
      } else if (!DATA.has(key)) walk(value, op, `${path}/${pointer(key)}`)
    }
  }
  for (const [op, schema] of Object.entries(schemas)) walk(schema, op, '')
  return out
}

/** The schemas of an operation, a channel or a job, by where they are in it. */
function schemasIn(entry: unknown): [at: string, schema: Record<string, unknown>][] {
  const found: [string, unknown][] = []
  const all = record(entry) ?? {}
  for (const key of ['params', 'query', 'body', 'payload']) found.push([`/${key}`, all[key]])
  for (const key of ['responses', 'client', 'rpc'])
    for (const [name, schema] of Object.entries(record(all[key]) ?? {}))
      found.push([`/${key}/${pointer(name)}`, schema])
  return found.flatMap(([at, schema]) => {
    const s = record(schema)
    return s ? [[at, s]] : []
  })
}

/** The rules the Rust runtime can't check, in schemas keyed by operation: `POST /api/orders /body/…/multipleOf`. */
function nonPortableRules(schemas: Record<string, unknown>): string[] {
  return Object.entries(schemas).flatMap(([op, entry]) =>
    schemasIn(entry).flatMap(([part, schema]) =>
      schemaRules(schema)
        .problems.filter((p) => !p.unknown)
        .map((p) => `${op} ${part}${p.at}: ${p.message}`),
    ),
  )
}

/** What in these schemas only JavaScript checks, for one line of a build. */
export function onlyInJavaScript(schemas: Record<string, unknown>): string | undefined {
  const [rule] = nonPortableRules(schemas)
  const [pattern] = nonPortablePatterns(schemas)
  if (rule !== undefined) return `only JavaScript checks a rule of its schema: ${rule}`
  return pattern && `only JavaScript checks a pattern of its schema: ${pattern.pattern}`
}

/**
 * The build error for schemas the Rust runtime can't check, keyed by operation, channel or job; `undefined` without
 * one. A TS-only app keeps them: a library checks its own schemas there, and the validator is JavaScript's.
 */
export function portableError(schemas: Record<string, unknown>): string | undefined {
  const rules = nonPortableRules(schemas)
  const texts: string[] = []
  if (rules.length)
    texts.push(
      `Schema rules the Rust runtime can't check (set \`portable: false\` for a TS-only app):\n${rules
        .map((r) => `  ${r}`)
        .join(
          '\n',
        )}\nSee the rules both runtimes check: https://www.fyrqo.com/docs/openapi#portable-validation`,
    )
  const patterns = nonPortablePatterns(schemas)
  if (patterns.length)
    texts.push(
      `Schema patterns the Rust runtime can't compile (set \`portable: false\` for a TS-only app):\n${patterns
        .map((f) => `  ${f.at}: ${JSON.stringify(f.pattern)} ${f.issue}`)
        .join(
          '\n',
        )}\nSee the portable pattern syntax: https://www.fyrqo.com/docs/openapi#portable-patterns`,
    )
  return texts.length ? texts.join('\n') : undefined
}
