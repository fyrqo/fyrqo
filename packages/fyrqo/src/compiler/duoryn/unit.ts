/** The functions and constants of one file on their way to Duoryn: walked, checked, and why the others stay JavaScript. */

import { asNode, unwrapTs } from '../ast.ts'
import { builtInto, type EnvOptions, envRead } from '../env.ts'
import {
  type Binding,
  COMPONENT_CALLS,
  type EmitContext,
  Emitter,
  type Node,
  Scope,
} from '../rust/emit.ts'
import { functionOf } from '../rust/functions.ts'
import { BUILTIN_FLOW } from '../rust/pages.ts'
import type { Types } from '../targets/checker.ts'
import { PortableError } from '../targets/errors.ts'
import type { Fn, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import { ANSWER, LEAVING, MARKUP, PART, PASSED, type Type } from '../targets/types.ts'
import { isWritten } from './after.ts'
import { CALLS } from './deeds.ts'
import { endpointOf, endpointsOf, functionIn, type Input } from './endpoint.ts'
import { HOOK, type HookOf, hookOf, isLast } from './hooks.ts'
import { type Found, isFound, linkOf, type Source } from './links.ts'
import { PAGE_PART_NAME, type PageFile, partOf, partsIn } from './page-part.ts'
import { paramTypes } from './print.ts'
import { DUORYN, DUORYN_RULES, shared } from './rules.ts'
import { each, type Item, nameOf, type Scan } from './scan.ts'
import { inSchemaOrder } from './take.ts'

/** The names at the top of a file that it does not import. */
const topNames = ({ functions, constants, lets, others }: Scan): string[] => [
  ...functions.keys(),
  ...constants.keys(),
  ...lets,
  ...others,
]

/** A function of the file, as it is before anyone knows whether what it calls has a Duoryn form. */
export interface Known {
  readonly fn: Fn
  readonly params: readonly Type[]
  readonly gives: Type
  /** The functions that it calls where no `try` is around, of any file. */
  readonly calls: ReadonlySet<string>
  /** All functions that it calls. */
  readonly uses: ReadonlySet<string>
  throws: boolean
  /** A page that the browser brings to life as a whole. */
  readonly live?: boolean
  /** Of an endpoint: the checked inputs that it takes. */
  readonly inputs?: readonly Input[]
}

/** The JSON Schemas of what the endpoint `method` of a route's file takes, by its part of the request. */
export type SchemasOf = (
  file: string,
  method: string,
) => Readonly<Record<string, unknown>> | undefined

/** What a file is compiled with when a server in Duoryn has its endpoints. */
export interface Serving {
  readonly endpoints: boolean
  readonly schemas?: SchemasOf | undefined
  /** How `import.meta.env` is read, whose values are part of the build. */
  readonly env?: EnvOptions | undefined
  /** The language of an app with one. */
  readonly lang?: string | undefined
  /** What it is to a page, when the server has the page. */
  readonly page?: PageFile | undefined
  /** The functions of the file that are hooks of the app. */
  readonly hooks: readonly HookOf[]
  /** Some file of the app has a component that a browser brings to life. */
  readonly islands: boolean
  /** The path in the form of what a name of a `.duo` file is, and how many parameters it has. */
  duo(source: string, name: string): { path: string; params: number } | undefined
}

/**
 * The end of the name of a function as an island draws it: with the marks that the browser finds its places by, and with
 * the first values of its signals. No code can have it.
 */
export const LIVE = '+live'

/** Only such a file has what an island draws in another way. */
const drawsHtml = ({ file }: Source): boolean => file.endsWith('x')

/** What may let an error out of the form: its own `throw`s, and the functions that it calls. */
function risksOf(form: unknown, out = { throws: false, calls: new Set<string>() }): typeof out {
  if (typeof form !== 'object' || form === null) return out
  const op = 'op' in form ? form.op : undefined
  // A header or an address can hold a character that no answer may have.
  const outside = op === 'fetch' || op === 'received'
  const checked = op === 'answer' && ('as' in form ? form.as === 'redirect' : false)
  const headers =
    op === 'answer' && 'headers' in form && Array.isArray(form.headers) ? form.headers : []
  if (
    outside ||
    op === 'throw' ||
    op === 'setCookie' ||
    op === 'setHeader' ||
    (op === 'sentHeader' && !isWritten(Reflect.get(form, 'value'))) ||
    checked ||
    headers.length
  )
    out.throws = true
  if (CALLS.has(op) && 'to' in form) out.calls.add(String(form.to))
  // An error in a `try` goes no further than its `catch`.
  const parts =
    op === 'try' && 'caught' in form && form.caught ? [form.caught] : Object.values(form)
  for (const part of parts) risksOf(part, out)
  return out
}

/**
 * Whether `node as …` tells TypeScript nothing that the compiler would have to believe: `as const`, and `e as Error`, as
 * a value has no Duoryn form where TypeScript does not know its type, but for what `catch` gives. Whether JSON of another
 * server is what `(await answer.json()) as User` says, the program looks at.
 */
const isSafe = ({ expression, typeAnnotation }: Node): boolean => {
  const name = nameOf(asNode(typeAnnotation)?.typeName)
  const of = asNode(expression)
  if (name === 'const' || (name === 'Error' && of?.type === 'Identifier')) return true
  const read = of && unwrapTs(of)
  const call = read?.type === 'AwaitExpression' ? asNode(read.argument) : undefined
  const callee = asNode(call?.callee)
  return callee?.type === 'MemberExpression' && nameOf(callee.property) === 'json'
}

/** `import.meta.env.NAME`, whose value is part of the build, and `process.env.NAME`. */
function builtValue(e: Node, env: EnvOptions): Value | undefined {
  const read = envRead(e)
  if (!read) return undefined
  const code = builtInto(read, env)
  if (code === undefined)
    // What the server itself has: the same as in `ctx.platform.env`.
    return read.object === 'process.env'
      ? { op: 'request', part: 'env', name: read.name, at: asNode(e.property)?.start ?? e.start }
      : undefined
  // TypeScript takes it for a text that may be missing, so it has that type here too.
  if (code === 'undefined') {
    const then: Value = { op: 'text', value: '' }
    return {
      op: 'choice',
      test: { op: 'boolean', value: false },
      then,
      otherwise: { op: 'undefined' },
    }
  }
  const value: unknown = JSON.parse(code)
  return typeof value === 'boolean'
    ? { op: 'boolean', value }
    : { op: 'text', value: String(value) }
}

interface Constant {
  readonly value: Value
  readonly type: Type
  /** The paths of the functions that its value calls. */
  readonly uses: ReadonlySet<string>
}

/** The functions and constants of one file, walked. */
export class Unit {
  readonly known = new Map<string, Known>()
  readonly values = new Map<string, Constant>()
  readonly stays = new Map<string, PortableError>()

  constructor(
    readonly source: Source,
    readonly types: Types,
    /** The one name that a function or a constant of any file has in the form. */
    private readonly pathOf: (found: Found) => string,
    private readonly serving?: Serving,
  ) {
    const { functions, constants } = source.scan
    const endpoints = new Set(serving?.endpoints ? endpointsOf(source.scan).values() : [])
    for (const item of endpoints)
      this.attempt(item.name, () => this.known.set(item.name, this.endpoint(item)))
    const page = serving?.page
    if (page) this.attempt(PAGE_PART_NAME, () => this.known.set(PAGE_PART_NAME, this.part(page)))
    for (const hook of serving?.hooks ?? []) {
      const name = hook.item.name + HOOK[hook.list]
      this.attempt(name, () => this.known.set(name, this.hook(hook)))
    }
    for (const item of functions.values())
      if (!endpoints.has(item)) {
        if (!source.scan.islands.has(item.name))
          this.attempt(item.name, () => this.known.set(item.name, this.walk(item)))
        if (serving?.islands && drawsHtml(source))
          this.attempt(item.name + LIVE, () =>
            this.known.set(item.name + LIVE, this.walk(item, true)),
          )
      }
    for (const item of constants.values())
      if (!endpoints.has(item))
        this.attempt(item.name, () => this.values.set(item.name, this.constant(item)))
  }

  /** The one name that `name` of this file has in the form. */
  path(name: string): string {
    return this.pathOf({ in: this.source, name })
  }

  refuse(refusal: Refusal, at: number): never {
    throw this.error(refusal, at)
  }

  /** Why code of this file has no form. */
  error(refusal: Refusal, at: number): PortableError {
    return new PortableError(refusal, this.source.file, this.source.text, at)
  }

  /** Notes why `name` stays JavaScript when `run` finds a reason. */
  attempt(name: string, run: () => void): boolean {
    try {
      run()
      return true
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      this.stays.set(name, error)
      return false
    }
  }

  /** Runs `walk`, whose rules are those of all targets, and says what they mean for this one. */
  private walked<T>(walk: () => T): T {
    try {
      return walk()
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      const at = error.start
      const name = /^[$\p{ID_Continue}]+/u.exec(this.source.text.slice(at))?.[0] ?? ''
      const link = linkOf(this.source, name)
      if (link && !isFound(link)) return this.refuse(link, at)
      const refusal = { rule: error.rule, text: error.reason }
      // The text of a rule of this target is about it already.
      return this.refuse(DUORYN_RULES.includes(error.rule) ? refusal : shared(refusal), at)
    }
  }

  private context(): EmitContext {
    const env = this.serving?.env
    return {
      file: this.source.file,
      source: this.source.text,
      uses: new Set(),
      readStates: [],
      typed: true,
      built: env && ((e) => builtValue(e, env)),
      lang: this.serving?.lang,
    }
  }

  /** What the names of the file are to a function in it. `live`: to one that an island draws. */
  private scope(live = false): Scope {
    const scope = new Scope()
    const { imports, answers } = this.source.scan
    for (const name of answers) scope.set(name, { kind: 'builtin', name })
    for (const name of topNames(this.source.scan))
      scope.set(name, this.binding({ in: this.source, name }, live))
    for (const [name, { source, imported = '' }] of imports) {
      const duo = this.serving?.duo(source, imported)
      if (duo) {
        scope.set(name, { kind: 'fn', async: true, ...duo })
        continue
      }
      const own = BUILTIN_FLOW.has(imported) || (this.serving && COMPONENT_CALLS.has(imported))
      if (source === 'fyrqo' && own) {
        scope.set(name, { kind: 'builtin', name: imported })
        continue
      }
      if (this.serving && source === 'fyrqo/server' && imported === 'json') {
        scope.set(name, { kind: 'builtin', name: imported })
        continue
      }
      const link = linkOf(this.source, name)
      scope.set(
        name,
        link && isFound(link) ? this.binding(link, live) : { kind: 'npm', source: name },
      )
    }
    return scope
  }

  /** What a name of this file or another one is to the walk. */
  private binding(found: Found, live: boolean): Binding {
    const { name } = found
    const { functions, constants, lets } = found.in.scan
    const path = this.pathOf(found)
    const fn = functions.get(name)
    const drawn = live && fn && drawsHtml(found.in)
    const island = found.in.scan.islands.get(name)
    if (island && !drawn)
      return fn
        ? { kind: 'island', path: path + LIVE, name: island, file: found.in.file }
        : { kind: 'stays', name, shared: DUORYN.pagePart(`The island \`<${name}>\``) }
    if (drawn) {
      const params: unknown[] = Array.isArray(fn.node.params) ? fn.node.params : []
      return { kind: 'fn', path: path + LIVE, async: fn.node.async === true, params: params.length }
    }
    if (fn) {
      const params: unknown[] = Array.isArray(fn.node.params) ? fn.node.params : []
      return { kind: 'fn', path, async: fn.node.async === true, params: params.length }
    }
    if (constants.has(name)) return { kind: 'value', at: { is: 'constant', path, kept: 'copied' } }
    return lets.has(name) ? { kind: 'state', rust: path, init: path } : { kind: 'stays', name }
  }

  /** What no function and no constant can have, whatever it does. */
  private check(node: Node): void {
    each(node, (part) => {
      const assertion = part.type === 'TSAsExpression' && !isSafe(part)
      if (!assertion && !/^TS(NonNullExpression|TypeAssertion)$/.test(part.type)) return
      const inner = asNode(part.expression)
      const text = this.source.text.slice(inner?.end ?? part.start, part.end).trim()
      this.refuse(DUORYN.assertion(text), part.start)
    })
    const quiet = /@ts-(ignore|expect-error)\b/.exec(this.source.text.slice(node.start, node.end))
    if (quiet) this.refuse(DUORYN.silenced(quiet[0]), node.start + quiet.index)
    const whole = this.source.text.indexOf('@ts-nocheck')
    if (whole >= 0) this.refuse(DUORYN.silenced('@ts-nocheck'), whole)
    const wrong = this.types.errors.find((e) => e.start >= node.start && e.start < node.end)
    if (wrong) this.refuse(DUORYN.typeError(wrong.text), wrong.start)
  }

  private walk({ name, at, node }: Item, live = false): Known {
    if (node.generator === true) this.refuse(DUORYN.generator(), node.start)
    const signature = this.types.signature(at)
    if (node.typeParameters || signature?.generic) this.refuse(DUORYN.generic(), at)
    this.check(node)
    if (!signature) return this.refuse(DUORYN.type('a function with several forms'), at)
    const ctx = this.context()
    const fn = this.walked(() =>
      functionOf(ctx, this.scope(live), node, name, node.async === true, undefined, live),
    )
    if (fn.params.length > 16) this.refuse(DUORYN.manyParams(), at)
    const params = paramTypes(fn, signature.params)
    return { fn, params, gives: signature.gives, uses: ctx.uses, ...risksOf(fn) }
  }

  private endpoint({ name, node }: Item): Known {
    const refuse = (refusal: Refusal, at: number): never => this.refuse(refusal, at)
    const of = functionIn(this.source.scan, node, refuse)
    this.check(of)
    const ctx = this.context()
    const { fn, inputs } = this.walked(() => endpointOf(ctx, this.scope(), of, name, refuse))
    const schemas = this.serving?.schemas?.(this.source.file, name)
    const params = inputs.map(({ part, at }) => {
      const type = this.types.at(at) ?? this.refuse(DUORYN.unfinished(), at)
      return inSchemaOrder(type, schemas?.[part])
    })
    return { fn, inputs, params, gives: ANSWER, uses: ctx.uses, ...risksOf(fn), throws: true }
  }

  private hook({ item: { name, node }, list }: HookOf): Known {
    this.check(node)
    const refuse = (refusal: Refusal, at: number): never => this.refuse(refusal, at)
    const ctx = this.context()
    const fn = this.walked(() => hookOf(ctx, this.scope(), node, name, list, refuse))
    const known = { fn, inputs: [], params: [], uses: ctx.uses, ...risksOf(fn) }
    // One before the route may always give an error in the place of what it passes on; one after it says so when it can fail.
    return isLast(list) ? { ...known, gives: LEAVING } : { ...known, gives: PASSED, throws: true }
  }

  /** What this file adds to a page. */
  private part(file: PageFile): Known {
    const refuse = (refusal: Refusal, at: number): never => this.refuse(refusal, at)
    const parts = partsIn(this.source.scan, file, refuse)
    const own = this.source.scan.islands.get(parts.shown.name)
    const live = own !== undefined
    if (live && file.kind === 'layout')
      this.refuse(DUORYN.pagePart(`The island \`<${parts.shown.name}>\``), parts.shown.at)
    for (const part of [parts.shown, parts.loader, parts.head]) if (part) this.check(part.node)
    const ctx = this.context()
    const island = own === undefined ? undefined : { name: own, file: this.source.file }
    const fn = this.walked(() =>
      partOf(ctx, this.scope(live), parts, { kind: file.kind, island }, refuse),
    )
    const params = fn.params.map(() => MARKUP)
    const known = { fn, inputs: [], params, gives: PART, uses: ctx.uses, live }
    return { ...known, ...risksOf(fn), throws: true }
  }

  private constant({ at, node }: Item): Constant {
    this.check(node)
    const type = this.types.at(at) ?? this.refuse(DUORYN.unfinished(), at)
    const ctx = this.context()
    const value = this.walked(() =>
      new Emitter(ctx, { async: false, ret: [{ kind: 'own' }], island: false }).value(
        node,
        this.scope(),
      ),
    )
    return { value, type, uses: ctx.uses }
  }
}
