/**
 * The guards and `before` hooks of an app on their way to Duoryn: each is a function of the request and of what the hooks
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
import { type Around, type Code, unread } from './code.ts'
import { endpointsOf, type Input, inputsIn, listIn } from './endpoint.ts'
import { HALF } from './errors.ts'
import { failure } from './failures.ts'
import { halvesOf, KEPT } from './handle.ts'
import { exportedAs, isFound, linkOf, type Source } from './links.ts'
import { text } from './names.ts'
import { made } from './origin.ts'
import type { Printer } from './print.ts'
import { fieldName, typeCode } from './record-types.ts'
import { DUORYN } from './rules.ts'
import type { Item } from './scan.ts'
import { braces } from './steps.ts'
import type { Of } from './values.ts'

/** The lists of hooks that a file may export, each with the end of the name of a function in it, which no code can have. */
export const HOOK = {
  before: '+hook',
  after: '+after',
  /** One function, which lets a request in or not. */
  guard: '+guard',
  /** What stands before `resolve()` in `handle`, and what stands behind it. */
  handle: '+handle',
  handled: '+handled',
} as const

export type HookList = keyof typeof HOOK

/** The end of the name of a hook of one method. What it throws passes nothing that runs after the method. */
export const OF_METHOD = '+own'

/** The name of a hook among the functions of its file. */
export const hookName = ({ item, list, method }: HookOf): string =>
  item.name + HOOK[list] + (method ? OF_METHOD : '')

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
  /** Those that an `after` hook reads as given, whatever happened before it, by the path of the hook. */
  readonly needed = new Map<string, Set<string>>()
  /** Those that a hook reads, and those that it gives, by its path. */
  readonly read = new Map<string, Set<string>>()
  readonly given = new Map<string, Set<string>>()

  /** Notes in `of` what the hook at `path` does with `name`. */
  notes(of: 'needed' | 'read' | 'given', path: string, name: string): void {
    this[of].set(path, (this[of].get(path) ?? new Set()).add(name))
  }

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
  /** Of `route({ before, after })`: the method. */
  readonly method?: string | undefined
}

const FUNCTION = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/

/** The hooks that `file` lists as `export const before = […]`, or as `after`, in their order, and its `guard`. */
export function hooksIn(
  file: Source,
  list: HookList,
  refuse: (refusal: Refusal, at: number, of: Source) => never,
): readonly HookOf[] {
  const isHandle = list === 'handle' || list === 'handled'
  const found = exportedAs(file, isHandle ? 'handle' : list)
  // Where the bundler finds one and this does not, it is of a package.
  if (!isFound(found)) return refuse(found, 0, file)
  const { in: source, name: exported } = found
  const { constants, functions } = source.scan
  const own = functions.get(exported)
  const item = constants.get(exported)
  const refused = (refusal: Refusal, at: number): never => refuse(refusal, at, source)
  if (isHandle) {
    if (!own) return refused(DUORYN.handleForm(), item?.at ?? 0)
    const { before, after } = halvesOf(own, refused)
    return [
      { list: 'handle', in: source, item: before },
      ...(after ? [{ list: 'handled', in: source, item: after } as const] : []),
    ]
  }
  if (list === 'guard' && own) return [{ list, in: source, item: own }]
  if (!item) return refused(DUORYN.hookFunction(), 0)
  return listed(source, item.node, list, list, refused)
}

/** The hooks that one method of `file` lists: `export const GET = route({ before: […] }, …)`. */
export function methodHooks(
  file: Source,
  list: HookList,
  method: string,
  refuse: (refusal: Refusal, at: number, of: Source) => never,
): readonly HookOf[] {
  const item = endpointsOf(file.scan).get(method)
  const node = item && listIn(item.node, list)
  const refused = (refusal: Refusal, at: number): never => refuse(refusal, at, file)
  if (!node) return refused(DUORYN.hookFunction(), item?.at ?? 0)
  const named: Node = unwrapTs(node)
  const elsewhere =
    named.type === 'Identifier' ? file.scan.constants.get(named.name)?.node : undefined
  const all = listed(file, elsewhere ?? named, list, `${method}.${list}`, refused)
  return all.map((hook) => ({ ...hook, method }))
}

/** The hooks in `node`: a list, or the one function of a guard. `prefix`: names those that have no name. */
function listed(
  source: Source,
  node: Node,
  list: HookList,
  prefix: string,
  refused: (refusal: Refusal, at: number) => never,
): HookOf[] {
  const { functions, imports } = source.scan
  const all: HookOf[] = []
  const add = (node: Node): void => {
    const of: Node = unwrapTs(node)
    if (FUNCTION.test(of.type)) {
      const item = { name: `${prefix}${all.length}`, at: of.start, node: of }
      all.push({ list, in: source, item })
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
    if (link && !isFound(link)) return refused(link, of.start)
    const from = link ? link.in : source
    const fn = link
      ? from.scan.functions.get(link.name)
      : of.type === 'Identifier'
        ? functions.get(of.name)
        : undefined
    return fn ? { list, in: from, item: fn } : refused(DUORYN.hookFunction(), of.start)
  }
  const whole: Node = unwrapTs(node)
  if (list === 'guard') add(whole)
  else if (whole.type !== 'ArrayExpression') return refused(DUORYN.hookFunction(), node.start)
  else for (const one of whole.elements) add(one ?? whole)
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
): { fn: Fn; inputs: Input[] } {
  const em = new Emitter(ctx, { async: true, ret: [{ kind: 'own' }], island: false })
  const inner = scope.child()
  // What a name of `({ params }) => …` stands for is read from this one.
  inner.set('\0ctx', { kind: 'ctx', variable: 'ctx' })
  const [context, input, more] = fn.params
  const extra = more ?? (list === 'before' ? undefined : input)
  if (extra) refuse(DUORYN.builtin('this form of the context'), extra.start)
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
  // The hook of a method gets its checked input too.
  const taking = inputsIn(em, input, inner, refuse)
  const params = taking.inputs.map((_, i) => `p${i}`)
  const does = bodyOf(em, whole, inner, [...takes, ...taking.takes])
  return { fn: { name, params, body: does, waits: false, at: fn.start }, inputs: taking.inputs }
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
  p.around.local?.('read', name)
  const { type } = known
  const says = p.around.types.at(at)
  const code = { type, made: known.made, own: false }
  if (p.gives?.is === 'leaving') {
    // The program looks for them before the route runs, as the JavaScript could not do the route's work again. What the
    // first half of `handle` keeps is always there where the second one reads it.
    if (!name.startsWith(KEPT)) p.around.local?.('needed', name)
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
  p.around.local?.('read', value.name)
  return { ...p.found(field, type), made, own: false }
}

/** `ctx.locals.name = value` in a hook that runs before the route. */
export function localSet(p: Printer, { name, value, at }: Extract<Step, { op: 'give' }>): string[] {
  p.here = at
  if (p.gives?.is !== 'passed') return p.refuse(DUORYN.localSet(), at)
  const code = p.value(value, p.around.locals?.fields.get(name)?.type)
  const known = p.around.locals?.put(name, code)
  p.around.local?.('given', name)
  if (!known || 'rule' in known) return p.refuse(known ?? DUORYN.unfinished(), at)
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  return [`${LOCALS}.${fieldName(name)} = Some(${p.fit(code, known.type)})`]
}

/** The hook ends with `value`: an answer, `{ locals }`, or nothing. `isThrown`: an answer that it throws, such as a redirect. */
export function goesOn(p: Printer, value: Value | undefined, isThrown = false): string[] {
  const on = (locals: string, answer = 'None<Answer>()', given = p.sent): string =>
    `return Ok(Passed { answer: ${answer}, locals: ${locals}, given: ${given ?? 'nothingGiven()'} })`
  if (p.around.guard) return letsIn(p, value, on(LOCALS))
  switch (value?.op) {
    case undefined:
    case 'undefined':
      return [on(LOCALS)]
    case 'answer': {
      if (isThrown && p.around.ofMethod) {
        if (value.as !== 'redirect' || !value.value) return p.refuse(DUORYN.thrown(), value.at)
        const away = { is: 'redirect', to: value.value, status: value.status } as const
        return p.thrown(failure(p, away))
      }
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

/**
 * A guard ends with `value`: `false`, an answer and an error keep the visitor out, and all else lets them in with `on`. The
 * JavaScript tells those that are kept out, as it writes them down (`audit`) and has the pages for them. A guard changes
 * nothing, so it may ask once more.
 */
function letsIn(p: Printer, value: Value | undefined, on: string): string[] {
  const out = `return Err(${text(HALF)})`
  switch (value?.op) {
    case 'undefined':
    case 'record':
      return [on]
    case 'answer':
    case 'error':
      return [out]
    case 'choice': {
      const test = p.test(value.test)
      const [then, otherwise] = [value.then, value.otherwise].map((side) =>
        braces(p.scoped(() => letsIn(p, side, on))),
      )
      return [`if ${test} ${then} else ${otherwise}`]
    }
    default: {
      if (!value) return [on]
      const { code, type } = p.maybe(p.value(value))
      const of = present(type)
      if (of.is === 'flag')
        return [`if !${missing(type) ? `${code}.getOr(true)` : `(${code})`} { ${out} }`, on]
      // Not one of the values that a guard may give is `false`.
      return of.is === 'unclear' ? p.refuse(DUORYN.type(of.what)) : [...unread(code), on]
    }
  }
}

/** `return { locals: { name: value } }` */
function added(p: Printer, record: Of<'record'>, on: (locals: string) => string): string[] {
  const refused = (): never => p.refuse(DUORYN.hookResult(), record.at)
  const [part, more] = record.parts
  const [locals, other] = part && 'fields' in part ? part.fields : []
  if (more || other || locals?.name !== 'locals') return refused()
  const next = p.fresh('next')
  const give = (name: string, code: Code): string => {
    const known = p.around.locals?.put(name, code)
    p.around.local?.('given', name)
    if (!known || 'rule' in known) return p.refuse(known ?? DUORYN.unfinished())
    return `${next}.${fieldName(name)} = Some(${p.fit(code, known.type)})`
  }
  /** All fields of a value that is no literal. */
  const whole = (value: Value): string[] => {
    const code = p.value(value)
    if (code.type.is !== 'record') return refused()
    const all = p.fresh('all')
    const given = [...code.type.fields].map(([name, type]) =>
      // Whether it stands there at all decides whether the value of a hook before this one goes.
      missing(type) ? refused() : give(name, { ...code, code: `${all}.${fieldName(name)}`, type }),
    )
    return [`let ${all} = ${code.code}`, ...given]
  }
  /** `{ user, ...(admin ? { role } : {}) }`: what stands in it, in its order. */
  const from = (value: Value): string[] => {
    if (value.op === 'choice') {
      const test = p.test(value.test)
      const [then, otherwise] = [value.then, value.otherwise].map((side) =>
        braces(p.scoped(() => from(side))),
      )
      return [`if ${test} ${then} else ${otherwise}`]
    }
    if (value.op !== 'record') return whole(value)
    return value.parts.flatMap((of) => {
      if (!('fields' in of)) return from(of.spread)
      return of.fields.map(({ name, value: given }) =>
        typeof name === 'string'
          ? give(name, p.value(given, p.around.locals?.fields.get(name)?.type))
          : refused(),
      )
    })
  }
  const given = from(locals.value)
  return [`var ${next} = ${LOCALS}`, ...given, on(next)]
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
