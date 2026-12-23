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

/** What a route file exports that a route's report shows. */
export interface RuleFile extends FileRules {
  /** The names of the rules that are not literals. */
  computed: string[]
  /** Whether it exports a `guard`, and `before` hooks. */
  guard: boolean
  before: boolean
  /** The `security` of its GET's `route({ security })`; a value that is not a literal counts as one name. */
  security?: string[]
}

/** The rules `source` exports, the names of those that are not literals, and what else comes before its answers. */
export function readRuleExports(file: string, source: string): RuleFile {
  const out: RuleFile = { exports: {}, methods: {}, computed: [], guard: false, before: false }
  const parsed = parseSync(file, source, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' })
  const body: Node[] = parsed.program.body
  for (const stmt of body) {
    const decl: Node | null | undefined =
      stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : undefined
    readGates(out, stmt, decl)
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

/** Whether a statement exports `guard` or `before`: declared here, or passed on from another file. */
function readGates(out: RuleFile, stmt: Node, decl: Node | null | undefined): void {
  if (stmt.type !== 'ExportNamedDeclaration') return
  const declared: Node[] = decl?.type === 'VariableDeclaration' ? decl.declarations : []
  const passed: Node[] = stmt.specifiers ?? []
  for (const name of ['guard', 'before'] as const) {
    const own = declared.find((v) => v.id?.name === name)
    const init = own?.init ? unwrapTs(own.init) : undefined
    const none = init?.type === 'ArrayExpression' && init.elements.length === 0
    if (
      (own && !none) ||
      (decl?.type === 'FunctionDeclaration' && decl.id?.name === name) ||
      passed.some((x) => x.exported?.name === name)
    )
      out[name] = true
  }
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

/** A method's `route({ rules })`, when it has one; and the `security` of a GET. */
function methodRules(
  out: RuleFile,
  name: string,
  init: Node | undefined,
  file: string,
): Rules | undefined {
  const spec =
    init?.type === 'CallExpression' && init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
  if (spec?.type !== 'ObjectExpression') return undefined
  const props: Node[] = spec.properties
  const named = (key: string) =>
    props.find((x) => x.type === 'Property' && !x.computed && x.key?.name === key)
  const security = name === 'GET' ? named('security') : undefined
  if (security) {
    const names = rulesValue(security.value)
    out.security = Array.isArray(names) ? names.map(String) : ['?']
  }
  const p = named('rules')
  if (!p) return undefined
  const value = rulesValue(p.value)
  if (value === undefined) out.computed.push(`${name}'s rules`)
  return value === undefined ? undefined : parseRules(value, `${name}'s rules in ${file}`)
}
