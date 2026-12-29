/**
 * The `before` hooks of `src/hooks.ts` on their way to Duoryn: each is a function of the request and of what the hooks
 * before it added to `ctx.locals`, and gives an answer or goes on. All of an app's `locals` are one record, whose fields
 * the compiler learns from what its hooks return.
 */

import { unwrapTs } from '../ast.ts'
import { type EmitContext, Emitter, type Node, type Scope } from '../rust/emit.ts'
import { bodyOf } from '../rust/functions.ts'
import { bindBehind, changesHeaders } from '../rust/request.ts'
import type { Fn, Step, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import { join, maybe, missing, present, type Type, typeText } from '../targets/types.ts'
import { halvesOf, KEPT } from './handle.ts'
import { isFound, linkOf, type Source } from './links.ts'
import { made } from './origin.ts'
import { type Around, type Code, fieldName, type Printer, typeCode } from './print.ts'
import { DUORYN } from './rules.ts'
import type { Item } from './scan.ts'
import { braces } from './steps.ts'
import type { Of } from './values.ts'

/** The lists of hooks that a file may export, each with the end of the name of a function in it, which no code can have. */
export const HOOK = {
  before: '+hook',
  after: '+after',
  /** What stands before `resolve()` in `handle`, and what stands behind it. */
  handle: '+handle',
  handled: '+handled',
} as const

export type HookList = keyof typeof HOOK

/** The parameter of a compiled function with what the hooks before it have added. */
export const LOCALS = '_locals'

/** Whether a hook runs after the route, and gets its answer. */
export const isLast = (list: HookList | undefined): boolean =>
  list === 'after' || list === 'handled'

/** What is known of a field of `ctx.locals`. */
export interface Local {
  readonly type: Type
  /** All of its objects were made by compiled code (`Code.made`). */
  readonly made: boolean
}

/** The fields of `ctx.locals` that the hooks of an app give. */
export class Locals {
  readonly fields = new Map<string, Local>()
  /** Grows with all that is learned: code that was written before does not know of it. */
  learned = 0
  /** Those that an `after` hook reads as given, whatever happened before it. */
  readonly needed = new Set<string>()

  /** Notes that a hook gives `name` this value, or says what does not fit. */
  put(name: string, code: Code): Local | Refusal {
    const known = this.fields.get(name)
    const type = known ? join(known.type, code.type) : code.type
    if (!type) return DUORYN.mixedValue(typeText(known?.type ?? code.type), typeText(code.type))
    const all = { type, made: made(code) && known?.made !== false }
    const grows = !known || known.made !== all.made || typeText(known.type) !== typeText(type)
    if (grows) this.learned++
    this.fields.set(name, all)
    return all
  }
}

/** A hook of the app: the file that has it, and its function. */
export interface HookOf {
  readonly list: HookList
  readonly in: Source
  readonly item: Item
}

const FUNCTION = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/

/** The hooks that `source` lists as `export const before = […]`, or as `after`, in their order. */
export function hooksIn(
  source: Source,
  list: HookList,
  refuse: (refusal: Refusal, at: number) => never,
): readonly HookOf[] {
  const { constants, exports, functions, imports } = source.scan
  if (list === 'handle' || list === 'handled') {
    const whole = functions.get(exports.get('handle') ?? '')
    if (!whole) return refuse(DUORYN.handleForm(), constants.get('handle')?.at ?? 0)
    const { before, after } = halvesOf(whole, refuse)
    return [
      { list: 'handle', in: source, item: before },
      ...(after ? [{ list: 'handled', in: source, item: after } as const] : []),
    ]
  }
  const item = constants.get(exports.get(list) ?? '')
  const all: HookOf[] = []
  const add = (node: Node): void => {
    const of: Node = unwrapTs(node)
    if (FUNCTION.test(of.type)) {
      all.push({ list, in: source, item: { name: `${list}${all.length}`, at: of.start, node: of } })
      return
    }
    const taken = of.type === 'CallExpression' ? imports.get(of.callee.name) : undefined
    if (taken?.source === 'fyrqo/server' && taken.imported === 'sequence') {
      for (const inner of of.arguments) add(inner)
      return
    }
    all.push(named(of))
  }
  /** The function that a hook names, of this file or of another one. */
  const named = (of: Node): HookOf => {
    const link = of.type === 'Identifier' ? linkOf(source, of.name) : undefined
    if (link && !isFound(link)) return refuse(link, of.start)
    const from = link ? link.in : source
    const found = link
      ? from.scan.functions.get(link.name)
      : of.type === 'Identifier'
        ? functions.get(of.name)
        : undefined
    if (!found) return refuse(DUORYN.hookFunction(), of.start)
    return { list, in: from, item: found }
  }
  const listed: Node | undefined = item && unwrapTs(item.node)
  if (listed?.type !== 'ArrayExpression') return refuse(DUORYN.hookFunction(), item?.at ?? 0)
  for (const node of listed.elements) add(node)
  return all
}

/** What a hook does. */
export function hookOf(
  ctx: EmitContext,
  scope: Scope,
  fn: Node,
  name: string,
  list: HookList,
  refuse: (refusal: Refusal, at: number) => never,
): Fn {
  const em = new Emitter(ctx, { async: true, ret: [{ kind: 'own' }], island: false })
  const inner = scope.child()
  // What a name of `({ params }) => …` stands for is read from this one.
  inner.set('\0ctx', { kind: 'ctx', variable: 'ctx' })
  const [context, more] = fn.params
  if (more) refuse(DUORYN.builtin('this form of the context'), more.start)
  const takes = isLast(list)
    ? taken(em, context, inner, refuse)
    : context
      ? (bindBehind(em, context, '', inner) ?? [])
      : []
  // `(ctx) => ctx.setHeader('x-a', '1')`: a statement, whose value is nothing.
  const { body } = fn
  const sets = body.type === 'CallExpression' && changesHeaders(body, inner)
  const at = { start: body.start, end: body.end }
  const statement = { type: 'ExpressionStatement', expression: body, ...at }
  const whole = sets ? { ...fn, body: { type: 'BlockStatement', body: [statement], ...at } } : fn
  return { name, params: [], body: bodyOf(em, whole, inner, takes), waits: false, at: fn.start }
}

/** The names that an `after` hook has for `{ ctx, response }`. */
function taken(
  em: Emitter,
  input: Node | undefined,
  scope: Scope,
  refuse: (refusal: Refusal, at: number) => never,
): Step[] {
  if (!input) return []
  const refused = (at: number): never => refuse(DUORYN.builtin('this form of the context'), at)
  if (input.type !== 'ObjectPattern') return refused(input.start)
  const properties: readonly Node[] = input.properties
  return properties.flatMap((prop) => {
    const path = prop.computed
      ? undefined
      : { ctx: '', response: 'response' }[String(prop.key?.name)]
    if (path === undefined) return refused(prop.start)
    return bindBehind(em, prop.value, path, scope) ?? []
  })
}

/** The field of the record with what the hooks gave under `name`. */
function given(p: Printer, name: string, at: number): Local & { readonly field: string } {
  const known = p.around.locals?.fields.get(name)
  if (!known) return p.refuse(DUORYN.unknownLocal(name), at)
  return { ...known, field: `${LOCALS}.${fieldName(name)}` }
}

/** `ctx.locals.name` */
export function localRead(p: Printer, name: string, at: number): Code {
  const { field, ...known } = given(p, name, at)
  const { type } = known
  const says = p.around.types.at(at)
  const code = { type, made: known.made, own: false }
  if (p.gives?.is === 'leaving') {
    // The program looks for them before the route runs, as the JavaScript could not do the route's work again. What the
    // first half of `handle` keeps is always there where the second one reads it.
    if (!name.startsWith(KEPT)) p.around.locals?.needed.add(name)
    return p.narrowed({ ...code, code: p.js('js_sure', field) }, at, false)
  }
  if (says && missing(says) && !missing(type))
    return p.narrowed({ ...code, code: field, type: maybe(type, 'undefined') }, at, false)
  // Where TypeScript says that a hook gave it and none did, JavaScript goes on with `undefined`.
  return p.narrowed({ ...code, code: p.cut(p.js('js_local', field)) }, at, false)
}

/**
 * A value where the code asks whether it is there: `ctx.locals.name ?? other`. A hook that adds something only now and then
 * leaves it out in the other requests, which TypeScript does not say.
 */
export function perhaps(p: Printer, value: Value, want?: Type): Code {
  if (value.op !== 'request' || value.part !== 'local') return p.value(value, want)
  const { field, type, made } = given(p, value.name, value.at)
  const code = missing(type) ? `${field}.getOr(${p.none(type)})` : field
  return { code, type: maybe(type, 'undefined'), made, own: false }
}

/** `ctx.locals.name = value` in a hook that runs before the route. */
export function localSet(p: Printer, { name, value, at }: Extract<Step, { op: 'give' }>): string[] {
  p.here = at
  if (p.gives?.is !== 'passed') return p.refuse(DUORYN.localSet(), at)
  const code = p.value(value, p.around.locals?.fields.get(name)?.type)
  const known = p.around.locals?.put(name, code)
  if (!known || 'rule' in known) return p.refuse(known ?? DUORYN.unfinished(), at)
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  return [`${LOCALS}.${fieldName(name)} = Some(${p.fit(code, known.type)})`]
}

/** The hook ends with `value`: an answer, `{ locals }`, or nothing. `isThrown`: an answer that it throws, such as a redirect. */
export function goesOn(p: Printer, value: Value | undefined, isThrown = false): string[] {
  const on = (locals: string, answer = 'None<Answer>()', given = p.sent): string =>
    `return Ok(Passed { answer: ${answer}, locals: ${locals}, given: ${given ?? 'nothingGiven()'} })`
  switch (value?.op) {
    case undefined:
    case 'undefined':
      return [on(LOCALS)]
    case 'answer': {
      const { code } = p.value(value)
      const alone = p.around.handle && !isThrown && p.sent
      return [on(LOCALS, `Some(${code})`, alone ? `ownOnly(${p.sent})` : p.sent)]
    }
    case 'choice': {
      const test = p.test(value.test)
      const [then, otherwise] = [value.then, value.otherwise].map((side) =>
        braces(p.scoped(() => goesOn(p, side, isThrown))),
      )
      return [`if ${test} ${then} else ${otherwise}`]
    }
    case 'record':
      return added(p, value, on)
    default:
      return p.refuse(DUORYN.hookResult(), value && 'at' in value ? value.at : undefined)
  }
}

/** `return { locals: { name: value } }` */
function added(p: Printer, record: Of<'record'>, on: (locals: string) => string): string[] {
  const refused = (): never => p.refuse(DUORYN.hookResult(), record.at)
  const fields = (of: Of<'record'>): { name: string; value: Value }[] =>
    of.parts.flatMap((part) =>
      'fields' in part
        ? part.fields.map(({ name, value }) =>
            typeof name === 'string' ? { name, value } : refused(),
          )
        : refused(),
    )
  const [locals, more] = fields(record)
  if (more || locals?.name !== 'locals') return refused()
  const next = p.fresh('next')
  const give = (name: string, code: Code): string => {
    const known = p.around.locals?.put(name, code)
    if (!known || 'rule' in known) return p.refuse(known ?? DUORYN.unfinished())
    return `${next}.${fieldName(name)} = Some(${p.fit(code, known.type)})`
  }
  if (locals.value.op === 'record') {
    const given = fields(locals.value).map(({ name, value }) =>
      give(name, p.value(value, p.around.locals?.fields.get(name)?.type)),
    )
    return [`var ${next} = ${LOCALS}`, ...given, on(next)]
  }
  const code = p.value(locals.value)
  if (code.type.is !== 'record') return refused()
  const all = p.fresh('all')
  const given = [...code.type.fields].map(([name, type]) =>
    give(name, { ...code, code: `${all}.${fieldName(name)}`, type }),
  )
  return [`let ${all} = ${code.code}`, `var ${next} = ${LOCALS}`, ...given, on(next)]
}

/** The records that hooks pass on, and what a request begins with. */
export function localsCode(around: Around): string[] {
  const fields = [...(around.locals?.fields ?? [])]
  // A record has at least one field.
  const none = fields.length ? [] : ['none: Bool']
  const types = fields.map(([name, { type }]) => {
    const what = present(type).is === 'never' ? 'Bool' : typeCode(around, type)
    return `${fieldName(name)}: Option<${what}>`
  })
  const values = fields.map(([name, { type }]) => {
    const what = present(type).is === 'never' ? 'Bool' : typeCode(around, type)
    return `${fieldName(name)}: None<${what}>()`
  })
  return [
    `record Locals { ${[...types, ...none].join(', ')} }`,
    '/// What a hook leaves to those after it, or its answer.\nrecord Passed { answer: Option<Answer>, locals: Locals, given: Given }',
    `private const NO_LOCALS: Locals = Locals { ${[...values, ...none.map(() => 'none: true')].join(', ')} }`,
  ]
}
