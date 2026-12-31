/** Regular expressions for a target with types, whose patterns have the syntax of `translate`. */

import { unwrapTs } from '../ast.ts'
import type { Value } from '../targets/form.ts'
import { NOWHERE } from '../targets/made.ts'
import type { Emitter, Node, Scope } from './emit.ts'
import { patternAt } from './matching.ts'
import { type Looks, translate, Unmatched } from './patterns.ts'
import { PATTERNS } from './rules/patterns.ts'

type Matching = Extract<Value, { op: 'matching' }>

/** Each method that takes an expression, with what it does with one that has the flag `g`, and with one that has not. */
const WAYS: Readonly<Record<string, readonly [Matching['way'], Matching['way']]>> = {
  match: ['every', 'first'],
  matchAll: ['all', 'all'],
  replace: ['replace', 'replaceFirst'],
  replaceAll: ['replace', 'replace'],
  split: ['split', 'split'],
}

const LOOKS: Readonly<Record<Matching['way'], Looks>> = {
  test: {},
  every: { pieces: true, all: true },
  first: { groups: true, pieces: true },
  all: { groups: true, pieces: true, all: true },
  replace: { pieces: true, between: true, all: true },
  replaceFirst: { pieces: true, between: true },
  split: { pieces: true, between: true, all: true },
}

/** `(all, name) => …`, the function of a `replace`, as `([all, name]) => …` when it takes groups. */
function ofGroups(node: Node | undefined): { by: Node; takes: number } | undefined {
  const f = node && unwrapTs(node)
  if (!f || !/^(Arrow)?FunctionExpression$/.test(f.type)) return undefined
  const params: Node[] = f.params
  const [first] = params
  if (!first || params.length < 2) return undefined
  if (params.some(({ type }) => type !== 'Identifier')) return undefined
  const { start, end } = first
  // TypeScript has no type for these, and they are texts.
  const elements = params.map((one) => ({ ...one, ...NOWHERE }))
  const all = { type: 'ArrayPattern', elements, start, end }
  return { by: { ...f, params: [all] }, takes: params.length - 1 }
}

/** `/a/.test(text)`, `text.match(/a/)` and the like, or `undefined` when no expression has a part in it. */
export function typedMatch(em: Emitter, e: Node, scope: Scope): Matching | undefined {
  const callee = unwrapTs(e.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const name = String(callee.property.name)
  const [first, second]: Node[] = e.arguments
  const asks = name === 'test' || name === 'exec'
  const own = patternAt(em, callee.object, scope, asks)
  if (own && !asks) return em.fail(callee.property, PATTERNS.member(name))
  const ways = Object.hasOwn(WAYS, name) ? WAYS[name] : undefined
  const written = own ?? (ways && patternAt(em, first, scope))
  if (!written) return undefined
  const isAll = written.flags.includes('g')
  if (!own && first && /All$/.test(name) && !isAll) em.fail(first, PATTERNS.noGlobal(name))
  const way = own ? (name === 'test' ? 'test' : 'first') : ways?.[isAll ? 0 : 1]
  const text = own ? first : callee.object
  if (!way || !text) return em.fail(e, PATTERNS.leaves())
  em.arity(e, way === 'replace' || way === 'replaceFirst' ? 2 : 1, `.${name}()`)
  try {
    const replaces = /^replace/.test(way)
    const grouped = replaces ? ofGroups(second) : undefined
    // How many groups a function with a name takes, its type says.
    const isNamed =
      replaces && !!second && /^(Identifier|MemberExpression)$/.test(unwrapTs(second).type)
    const { rust, empty, halves, parts } = translate(written.source, written.flags, {
      ...LOOKS[way],
      checked: true,
      groups: !!grouped || isNamed || LOOKS[way].groups === true,
    })
    // Where the next match begins after an empty one, the engines have rules of their own.
    if (empty && LOOKS[way].all) em.fail(e, PATTERNS.leaves())
    // Duoryn has an empty text for a group that is not there.
    if (LOOKS[way].groups && parts.some((part) => part.lacks && part.empty))
      em.fail(e, PATTERNS.found(name))
    const lacks = parts.some((part) => part.lacks) ? parts.map((part) => part.lacks) : undefined
    const of = own ? em.value(text, scope) : em.link(text, callee.optional, scope, callee).value
    // Behind the groups come the position and the whole text.
    const sure = lacks ? lacks.indexOf(true) : parts.length
    const by = second && replaces ? em.value(grouped?.by ?? second, scope) : undefined
    const { source } = written
    const looks = { pattern: rust, source, halves, lacks, takes: grouped?.takes, sure }
    return { op: 'matching', way, ...looks, text: of, by, at: e.start }
  } catch (error) {
    if (error instanceof Unmatched) return em.fail(e, error.why)
    throw error
  }
}
