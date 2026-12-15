/**
 * What a route file says of its route rules (RFC 0019 §7), read from its source without running it: `export const
 * rules` and the shorthands (`cache`, `rateLimit`, `revalidate`, `prerender`), and each method's `route({ rules })`
 * (a page's `action`'s too).
 * `fyrqo routes` shows them; a value that is not a literal is named in `computed` and left out.
 */
import { parseSync } from 'oxc-parser'
import type { Rules } from '#router'
import { ACTION, ENDPOINT_METHODS, type FileRules, parseRules } from '#router/rules'
import { type Node, unwrapTs } from './emit.ts'
import { rulesValue } from './options.ts'

const SHORTHANDS = new Set(['rules', 'cache', 'rateLimit', 'revalidate', 'prerender'])

/** The rules `source` exports, and the names of those that are not literals. */
export function readRuleExports(file: string, source: string): FileRules & { computed: string[] } {
  const out: FileRules & { computed: string[] } = { exports: {}, methods: {}, computed: [] }
  const parsed = parseSync(file, source, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' })
  const body: Node[] = parsed.program.body
  for (const stmt of body) {
    const decl: Node | null | undefined =
      stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : undefined
    // `export function GET`: a method without rules of its own.
    const fn: unknown = decl?.type === 'FunctionDeclaration' ? decl.id?.name : undefined
    if (typeof fn === 'string' && ENDPOINT_METHODS.some((m) => m === fn))
      out.methods[fn] = undefined
    if (decl?.type !== 'VariableDeclaration') continue
    const declarators: Node[] = decl.declarations
    for (const v of declarators) {
      const name: unknown = v.id?.name
      if (typeof name !== 'string') continue
      const init = v.init ? unwrapTs(v.init) : undefined
      if (SHORTHANDS.has(name)) readExport(out, name, init, file)
      // A page's `action` is the method of a POST to it.
      else if (ENDPOINT_METHODS.some((m) => m === name) || name === ACTION)
        out.methods[name] = methodRules(out, name, init, file)
    }
  }
  return out
}

/** One exported rule, checked as the server checks it; not a literal: named in `computed`. */
function readExport(
  out: FileRules & { computed: string[] },
  name: string,
  init: Node | undefined,
  file: string,
): void {
  // `prerender = { entries }`: prerendered, with entries the build finds by running it.
  const value = name === 'prerender' && init?.type === 'ObjectExpression' ? true : rulesValue(init)
  if (value === undefined) {
    out.computed.push(name)
    return
  }
  const rules = parseRules(name === 'rules' ? value : { [name]: value }, `${name} in ${file}`)
  if (name === 'rules') out.exports.rules = rules
  else Object.assign(out.exports, rules)
}

/** A method's `route({ rules })`, when it has one. */
function methodRules(
  out: { computed: string[] },
  name: string,
  init: Node | undefined,
  file: string,
): Rules | undefined {
  const spec =
    init?.type === 'CallExpression' && init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
  if (spec?.type !== 'ObjectExpression') return undefined
  const props: Node[] = spec.properties
  const p = props.find((x) => x.type === 'Property' && !x.computed && x.key?.name === 'rules')
  if (!p) return undefined
  const value = rulesValue(p.value)
  if (value === undefined) out.computed.push(`${name}'s rules`)
  return value === undefined ? undefined : parseRules(value, `${name}'s rules in ${file}`)
}
