/** What the `search` schema of a page or an endpoint makes of the query, for the functions that name it. */

import { walk } from '../ast.ts'
import type { Emitter, Node, Scope } from '../rust/emit.ts'
import { bindBehind } from '../rust/request.ts'
import type { Step, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Input, InputField } from './endpoint.ts'
import { rewritten } from './page-head.ts'
import { DUORYN } from './rules.ts'

type Refuse = (refusal: Refusal, at: number) => never

/** The schema of the query of a page or an endpoint among those of the app (`operationSchemas`). */
export const SEARCH_OF = 'SEARCH'

/** The value of `ctx.search` and `props.search` in the form of a page or an endpoint. */
export const SEARCH = 'search'

/** Where TypeScript knows the type of `search`: at a name of all of it, or at the names of its fields. */
type Searched = number | InputField[]

/** The fields that `{ page, q: words = '' }` takes. */
function fieldsOf(pat: Node, refuse: Refuse): InputField[] {
  const properties: Node[] = pat.properties
  return properties.map((of) => {
    const filled = of.value?.type === 'AssignmentPattern'
    const to: Node | undefined = filled ? of.value.left : of.value
    if (of.computed || of.key?.type !== 'Identifier' || to?.type !== 'Identifier')
      return refuse(DUORYN.builtin('this form of the `search`'), of.start)
    return { name: of.key.name, at: to.start, filled }
  })
}

/** What the action of a page gave, in the form of the page behind it. */
export const FORM = 'form'
/** The same as its JSON, for a page that the browser brings to life. Empty when the action gave nothing. */
export const SENT = 'sent'

/** Where the function `fn` names the `part` of what it is given first. */
function namedIn(fn: Node, part: string, refuse: Refuse): Searched | undefined {
  const [given]: Node[] = fn.params
  if (given?.type === 'ObjectPattern') {
    const to: Node | undefined = given.properties.find((of: Node) => of.key?.name === part)?.value
    if (to?.type === 'ObjectPattern') return fieldsOf(to, refuse)
    return to?.type === 'Identifier' ? to.start : undefined
  }
  if (given?.type !== 'Identifier') return undefined
  let at: number | undefined
  walk(fn, (of) => {
    const { type, object, property, computed }: Node = of
    if (type === 'MemberExpression' && !computed && property.name === part)
      if (object.name === given.name) at ??= property.start
    return at === undefined
  })
  return at
}

/** The `search` that `functions` take together: the type of all of it says more than that of some fields. */
export function searchOf(functions: readonly Node[], refuse: Refuse): Input | undefined {
  const named = functions.map((fn) => namedIn(fn, SEARCH, refuse))
  const whole = named.find((of) => typeof of === 'number')
  if (typeof whole === 'number') return { part: SEARCH, at: whole }
  const fields = named.flatMap((of) => (typeof of === 'object' ? of : []))
  const [first] = fields
  return first && { part: SEARCH, at: first.at, fields }
}

/** What a component takes of the `form` of its page. Its type has to be known, also where the page names none of it. */
export function formOf(fn: Node, refuse: Refuse): Input | undefined {
  const at = namedIn(fn, FORM, refuse)
  if (typeof at === 'number') return { part: FORM, at }
  const [given]: Node[] = fn.params
  const all: Node[] = given?.type === 'ObjectPattern' ? given.properties : []
  const other = all.find((of) => of.key?.name === FORM)
  return other && refuse(DUORYN.builtin('this form of `form`'), other.start)
}

/** `node` with each `props.data` as a name of its own, which `props` alone does not have in a form. */
const withFields = (node: Node, props: string, fields: readonly string[]): Node =>
  rewritten(node, (of) => {
    if (of.type !== 'MemberExpression' || of.computed) return undefined
    const { object, property } = of
    const isField =
      object.type === 'Identifier' && object.name === props && fields.includes(property.name)
    return isField ? { ...property, name: fieldOf(props, property.name), end: of.end } : undefined
  })

const fieldOf = (props: string, field: string): string => `${props}.${field}`

/**
 * Binds what a component, a `head` function or an endpoint is given. `values`: the fields that are values here. The others are parts of
 * the request.
 */
export function given(
  em: Emitter,
  fn: Node,
  scope: Scope,
  values: Readonly<Record<string, Value>>,
  refuse: Refuse,
): { takes: Step[]; fn: Node } {
  const [pat, more] = fn.params
  if (more) refuse(DUORYN.builtin('this form of the properties'), more.start)
  if (!pat) return { takes: [], fn }
  if (pat.type === 'Identifier') {
    scope.set(pat.name, { kind: 'ctx', variable: 'ctx' })
    const takes = Object.entries(values).map(([field, value]): Step => {
      const name = fieldOf(pat.name, field)
      const place = { is: 'variable', name, kept: 'copied' } as const
      scope.set(name, { kind: 'value', at: place })
      // Nothing has the type of what it might have been, and only where the code names it.
      const at = value.op === 'undefined' ? namedIn(fn, field, refuse) : undefined
      return typeof at === 'number'
        ? { op: 'keep', name, value, says: at }
        : { op: 'keep', name, value }
    })
    return { takes, fn: withFields(fn, pat.name, Object.keys(values)) }
  }
  if (pat.type !== 'ObjectPattern')
    return refuse(DUORYN.builtin('this form of the properties'), pat.start)
  const properties: Node[] = pat.properties
  const isValue = (p: Node): boolean =>
    p.type !== 'RestElement' && !p.computed && Object.hasOwn(values, String(p.key?.name))
  const takes = properties.filter(isValue).flatMap((p) => {
    const value = values[p.key.name]
    return value ? em.bind(p.value, value, scope) : []
  })
  const others = properties.filter((p) => !isValue(p))
  for (const p of others)
    if (p.type === 'RestElement') refuse(DUORYN.builtin('`...rest` of the properties'), p.start)
  return {
    takes: [...takes, ...(bindBehind(em, { ...pat, properties: others }, '', scope) ?? [])],
    fn,
  }
}
