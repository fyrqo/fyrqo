/** Functions of JavaScript for texts that only a target with types has: `atob(text)`, `JSON.stringify(value, null, 2)`. */
import { WITHOUT_MARKS } from '../duoryn/plain-letters.ts'
import type { Value } from '../targets/form.ts'
import type { Node, Scope } from './emit.ts'
import { literal } from './nodes.ts'

type Texts = Extract<Value, { op: 'texts' }>

const FUNCTIONS: ReadonlyMap<string, Texts['way']> = new Map([
  ['atob', 'atob'],
  ['btoa', 'btoa'],
  ['decodeURI', 'decodeURI'],
  ['decodeURIComponent', 'decodeURIComponent'],
  ['encodeURI', 'encodeURI'],
])
const METHODS: ReadonlyMap<string, Texts['way']> = new Map([
  ['charCodeAt', 'charCodeAt'],
  ['codePointAt', 'codePointAt'],
  ['normalize', 'normalize'],
])

interface TextEmitter {
  args(e: Node, scope: Scope): Value[]
  value(node: Node, scope: Scope): Value
}

/** `atob(text)` and the like, whose name is `name`. */
export function textFunction(
  em: TextEmitter,
  name: string,
  e: Node,
  scope: Scope,
): Texts | undefined {
  const way = FUNCTIONS.get(name)
  if (!way || e.arguments.length !== 1) return undefined
  return { op: 'texts', way, args: em.args(e, scope), at: e.start }
}

/** `String.fromCharCode(97, 98)`, whose numbers are a list here. */
export function textOfUnits(em: TextEmitter, e: Node, scope: Scope): Texts {
  const units = em.value({ ...e, type: 'ArrayExpression', elements: e.arguments }, scope)
  return { op: 'texts', way: 'fromCharCode', args: [units], at: e.start }
}

/** `text.charCodeAt(0)`, where `on` is the text. */
export function textMethod(
  em: TextEmitter,
  name: string,
  e: Node,
  on: () => Value,
  scope: Scope,
): Texts | undefined {
  const way = METHODS.get(name)
  if (!way || e.arguments.length > 1) return undefined
  // Another name than one of these is an error of JavaScript.
  const form = way === 'normalize' && e.arguments[0] ? literal(e.arguments[0])?.value : 'NFC'
  if (form === WITHOUT_MARKS) return { op: 'texts', way: 'plain', args: [on()], at: e.start }
  if (!/^NFK?[CD]$/.test(String(form))) return undefined
  return { op: 'texts', way, args: [on(), ...em.args(e, scope)], at: e.start }
}

/** The most that `JSON.stringify` moves a line in for each level. */
const MOST_INDENT = 10

/** `JSON.stringify(value, null, 2)`, with the number of spaces or the text written in its place. */
export function indentedJson(em: TextEmitter, e: Node, scope: Scope): Texts | undefined {
  const [value, picks, by, more]: Node[] = e.arguments
  const isNone = picks && (literal(picks)?.value === null || picks.name === 'undefined')
  const given = by && literal(by)?.value
  if (!value || !isNone || more || !(typeof given === 'number' || typeof given === 'string'))
    return undefined
  const spaces =
    typeof given === 'string' ? given : ' '.repeat(Math.max(0, Math.min(MOST_INDENT, given)))
  const indent: Value = { op: 'text', value: spaces.slice(0, MOST_INDENT) }
  return { op: 'texts', way: 'indented', args: [em.value(value, scope), indent], at: e.start }
}
