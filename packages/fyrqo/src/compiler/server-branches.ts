/**
 * A page file may ask where it runs: `if (typeof window === 'undefined') db.open()`. A browser never gets into such a
 * branch, so its file does not have it, nor what only the branch uses.
 */
import type { Program } from 'oxc-parser'
import { type AnyNode, asNode, unwrapTs } from './ast.ts'
import { SourceEdits } from './edits.ts'
import { propertyName } from './env.ts'
import { acts, type ModulePart, moduleParts, walkCode } from './module-parts.ts'
import { FUNCTIONS, nameOf, varNames } from './routes.ts'

/** What every page has in a browser, each with a value of its kind. */
const PAGE: Record<string, unknown> = {
  document: {},
  customElements: {},
  navigator: {},
  location: {},
  history: {},
  addEventListener() {},
  matchMedia() {},
  requestAnimationFrame() {},
}
/** What only a browser has. It may have no storage, so who asks for that does not ask where the code runs. */
export const BROWSER_NAMES: readonly string[] = [
  'window',
  ...Object.keys(PAGE),
  'localStorage',
  'sessionStorage',
  'indexedDB',
]
Object.assign(PAGE, { window: PAGE, self: PAGE, globalThis: PAGE })
const ASKS = new RegExp(`\\b(?:${Object.keys(PAGE).join('|')})\\b`)

type Given = { value: unknown } | undefined
const onPage = (name: string | undefined): Given =>
  name !== undefined && Object.hasOwn(PAGE, name) ? { value: PAGE[name] } : undefined

/** What code gives in a browser. Nothing when it does more than ask whether this is one. `named`: the value of a name. */
function inBrowser(code: unknown, named: (name: string) => Given): Given {
  const node = asNode(code)
  if (!node) return undefined
  const n = unwrapTs(node)
  const operator = String(n.operator)
  if (n.type === 'Literal') return { value: n.value }
  if (n.type === 'Identifier') return named(nameOf(n) ?? '')
  if (n.type === 'MemberExpression')
    return inBrowser(n.object, named)?.value === PAGE ? onPage(propertyName(n)) : undefined
  if (n.type === 'UnaryExpression') {
    const of = inBrowser(n.argument, named)
    if (of && operator === '!') return { value: !of.value }
    return of && operator === 'typeof' ? { value: typeof of.value } : undefined
  }
  if (n.type !== 'LogicalExpression' && n.type !== 'BinaryExpression') return undefined
  const [left, right] = [inBrowser(n.left, named), inBrowser(n.right, named)]
  if (n.type === 'LogicalExpression' && operator !== '??') {
    const sides = [left, right].map((side) => side && Boolean(side.value))
    // `a || b` holds when one of them does, `a && b` fails when one of them does.
    const decides = operator === '||'
    if (sides.includes(decides)) return { value: decides }
    return sides.includes(undefined) ? undefined : { value: !decides }
  }
  if (!left || !right) return undefined
  if (operator === 'in')
    return right.value === PAGE && onPage(String(left.value)) ? { value: true } : undefined
  if (!/^[!=]==?$/.test(operator)) return undefined
  // `== null` holds for `undefined` too.
  const same =
    left.value === right.value || (operator.length === 2 && (left.value ?? right.value) == null)
  return { value: same === operator.startsWith('=') }
}

/** What the names at the top of a file give in a browser: a global, or `const isServer = typeof window === 'undefined'`. */
function topNames(program: Program): (name: string) => Given {
  let parts: Map<string, ModulePart> | undefined
  const known = new Map<string, Given>()
  const named = (name: string): Given => {
    if (known.has(name)) return known.get(name)
    // For a constant that leads back here.
    known.set(name, undefined)
    parts ??= new Map(moduleParts(program).flatMap((p) => p.names.map((n) => [n, p] as const)))
    const part = parts.get(name)
    let given = name === 'undefined' ? { value: undefined } : onPage(name)
    if (part) {
      const { kind } = asNode(part.statement.declaration) ?? part.statement
      const constant = kind === 'const' && nameOf(part.node.id) === name
      given = constant ? inBrowser(part.node.init, named) : undefined
    }
    known.set(name, given)
    return given
  }
  return named
}

/** A page file without the branches at its top level that only a server takes. Every line stays where it was. */
export function dropServerBranches(source: string, program: Program): string {
  const root = asNode(program)
  if (!root || !ASKS.test(source)) return source
  const s = new SourceEdits(source)
  const top = topNames(program)
  const dead = new Set<AnyNode>()
  const replace = (start: number, end: number, text = ''): void => {
    const now = text + source.slice(start, end).replace(/[^\n]/g, '')
    if (now) s.overwrite(start, end, now)
    else s.remove(start, end)
  }
  walkCode(root, (node, bound) => {
    // What a function does goes along with the function.
    if (dead.has(node) || FUNCTIONS.has(node.type)) return false
    const holds = (test: AnyNode): boolean | undefined => {
      const given = inBrowser(test, (name) => (bound.has(name) ? undefined : top(name)))
      return given && Boolean(given.value)
    }
    const [left, right] = [asNode(node.left), asNode(node.right)]
    if (node.type === 'LogicalExpression' && left && right) {
      if (holds(left) !== (node.operator === '||') || node.operator === '??') return undefined
      dead.add(right)
      replace(left.end, right.end)
    }
    const [test, yes, no] = [asNode(node.test), asNode(node.consequent), asNode(node.alternate)]
    const taken = yes && test ? holds(test) : undefined
    const gone = taken ? no : yes
    // A `var` in it is declared for the whole file.
    if (taken === undefined || !test || !yes || !gone || varNames(gone, []).length > 0)
      return undefined
    dead.add(gone)
    if (node.type === 'ConditionalExpression') replace(gone.start, gone.end, 'undefined')
    else if (taken) replace(yes.end, gone.end)
    else if (no || acts(test)) replace(gone.start, gone.end, '{}')
    else {
      replace(node.start, node.end, '{}')
      return false
    }
    return undefined
  })
  return s.toString()
}
