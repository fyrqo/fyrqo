/**
 * The `pattern` syntax both validators compile with the same meaning: JavaScript's (`u` flag) in
 * the TS runtime, Rust's `regex-lite` in the native one. The build checks every schema's patterns
 * against it, so a schema that only one runtime can compile fails the build instead of every
 * request on the other.
 */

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

/**
 * The build error for schemas with patterns outside the portable subset, or `undefined`. A TS-only
 * app (`portable: false`) keeps them: its validator is JavaScript's.
 */
export function patternsError(schemas: Record<string, unknown>): string | undefined {
  const found = nonPortablePatterns(schemas)
  if (found.length === 0) return undefined
  return `Schema patterns the Rust runtime can't compile (set \`portable: false\` for a TS-only app):\n${found
    .map((f) => `  ${f.at}: ${JSON.stringify(f.pattern)} ${f.issue}`)
    .join(
      '\n',
    )}\nSee the portable pattern syntax: https://www.fyrqo.com/docs/openapi#portable-patterns`
}
