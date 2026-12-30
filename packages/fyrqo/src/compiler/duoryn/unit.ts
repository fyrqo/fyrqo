/** The functions and constants of one file on their way to Duoryn: walked, checked, and why the others stay JavaScript. */

import { asNode, isNode, isSafeClaim, type Spanned, unwrapTs, walk } from '../ast.ts'
import { builtInto, type EnvOptions, envRead } from '../env.ts'
import { CRYPTO } from '../rust/bytes.ts'
import {
  type Binding,
  COMPONENT_CALLS,
  type EmitContext,
  Emitter,
  type Node,
  Scope,
} from '../rust/emit.ts'
import { writtenFormat } from '../rust/formats.ts'
import { functionOf } from '../rust/functions.ts'
import { browserOnly } from '../rust/later.ts'
import { isMoved, type Written, writtenPattern } from '../rust/matching.ts'
import { ABOVE, CARRIES, HTTP_ERROR } from '../rust/own-errors.ts'
import { BUILTIN_FLOW } from '../rust/pages.ts'
import { NotInRust } from '../rust/print.ts'
import type { EnvBound } from '../rust/typed-bound.ts'
import { changedCopy } from '../rust/typed-functions.ts'
import { givenBy, type Stored } from '../rust/typed-stores.ts'
import type { Types } from '../targets/checker.ts'
import { codeAt, PortableError } from '../targets/errors.ts'
import type { Fn, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import { LANGUAGE } from '../targets/rules/language.ts'
import {
  ACTED,
  ANSWER,
  holdsFunction,
  LEAVING,
  MARKUP,
  PART,
  PASSED,
  TEXT,
  type Type,
} from '../targets/types.ts'
import { isWritten } from './after.ts'
import { makerOf, methodIn } from './class-functions.ts'
import { CALLS, preferenceIn } from './deeds.ts'
import {
  actionOf,
  endpointOf,
  endpointsOf,
  functionIn,
  type Input,
  inputType,
  isFunction,
} from './endpoint.ts'
import { paramTypes } from './function-code.ts'
import { type HookOf, hookName, hookOf, isLast } from './hooks.ts'
import { type Found, IMAGE_FILE, isFound, linkOf, type Source } from './links.ts'
import { partIn } from './natives.ts'
import { failingOf, MADE, madeTypes, ownErrorIn, withErrors } from './own-errors.ts'
import { givesHead, HEAD, HEAD_TEXT, headType, withElements } from './page-head.ts'
import {
  earlierIn,
  PAGE_AFTER_NAME,
  PAGE_PART_NAME,
  type PageFile,
  partOf,
  partsIn,
} from './page-part.ts'
import { drawsHtml, isReactive, STORES_FROM } from './reactive.ts'
import { DUORYN, DUORYN_RULES, shared } from './rules.ts'
import { type Item, topNames } from './scan.ts'
import { SEARCH, SEARCH_OF, SENT } from './search.ts'
import type { Natives } from './server-text.ts'
import { SPEECH_FROM } from './speech-constants.ts'
import { type StoreIn, storeIn } from './stores.ts'
import { inSchemaOrder } from './take.ts'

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
  /** An endpoint whose body was read before it, to be checked. */
  readonly hasBody?: boolean
  /** Of an endpoint: the checked inputs that it takes. */
  readonly inputs?: readonly Input[]
  /** It gets the context of the request. */
  readonly context?: boolean
  /** The type parameters of a function that has some. */
  readonly generic?: readonly Type[] | undefined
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
  /** The build knows what the app says in its languages. */
  readonly speaks?: boolean
  /** What the app's own `bindings` put into `ctx.platform.env`. */
  readonly inEnv?: EnvBound | undefined
  /** What a name that a file imports from a package is, when the program can call it itself. */
  readonly natives?: Natives | undefined
  /** The names of the app's reader preferences. */
  readonly preferences?: readonly string[] | undefined
  /** The server runs the actions of pages (`Asks`). */
  readonly actions?: boolean | undefined
  /** What it is to a page, when the server has the page. */
  readonly page?: PageFile | undefined
  /** The functions of the file that are hooks of the app. */
  readonly hooks: readonly HookOf[]
  /** Some file of the app has a component that a browser brings to life. */
  readonly islands: boolean
  /** What the checker says of another file. */
  typesOf(source: Source): Types | undefined
  /** The file that TypeScript has under this path. */
  sourceAt(file: string): Source | undefined
  /** The server has pages, whose `head` may ask functions of the app. */
  readonly heads: boolean
  /** The path in the form of what a name of a `.duo` file is, and how many parameters it has. */
  duo(source: string, name: string): { path: string; params: number } | undefined
}

/**
 * The end of the name of a function as an island draws it: with the marks that the browser finds its places by, and with
 * the first values of its signals. No code can have it.
 */
export const LIVE = '+live'

/** Which names a file has at its top. */
const namesOf = ({ scan }: Pick<Source, 'scan'>) => ({
  get: (name: string): unknown => topNames(scan).includes(name) || undefined,
})

/** The regular expression that the constant `name` of a file is. */
function patternOf({ scan }: Source, name: string): Written | undefined {
  const node = scan.constants.get(name)?.node
  const written = node && writtenPattern(node, namesOf({ scan }))
  if (!written) return undefined
  // What another file does with it is not known here.
  const used = [...scan.exports.values()].includes(name) || isMoved(scan.program, name)
  return { ...written, name, moves: used && written.flags.includes('g') }
}

/** The functions that make an answer, by where an app imports them from. */
const ANSWERS_FROM: ReadonlyMap<string, Binding> = new Map<string, Binding>([
  ['fyrqo/server json', { kind: 'builtin', name: 'json' }],
  ['fyrqo/server HttpError', { kind: 'failing', of: HTTP_ERROR }],
  ['fyrqo/openapi problem', { kind: 'builtin', name: 'problem' }],
  ['fyrqo/openapi paginate', { kind: 'builtin', name: 'openapi.paginate' }],
])

/** What may let an error out of the form: its own `throw`s, and the functions that it calls. */
function risksOf(form: unknown, out = { throws: false, calls: new Set<string>() }): typeof out {
  if (typeof form !== 'object' || form === null) return out
  const op = 'op' in form ? form.op : undefined
  // A header or an address can hold a character that no answer may have.
  const outside = op === 'fetch' || op === 'received' || op === 'bound'
  const checked = op === 'answer' && ('as' in form ? form.as === 'redirect' : false)
  const headers =
    op === 'answer' && 'headers' in form && Array.isArray(form.headers) ? form.headers : []
  if (
    outside ||
    op === 'throw' ||
    op === 'apply' ||
    (op === 'matching' && !isWritten(Reflect.get(form, 'by'))) ||
    op === 'setCookie' ||
    op === 'setHeader' ||
    op === 'paged' ||
    (op === 'sentHeader' && !isWritten(Reflect.get(form, 'value'))) ||
    checked ||
    headers.length ||
    (op === 'answer' && Reflect.get(form, 'made') !== undefined)
  )
    out.throws = true
  if (CALLS.has(op) && 'to' in form) out.calls.add(String(form.to))
  // An error in a `try` goes no further than its `catch`.
  const parts =
    op === 'try' && 'caught' in form && form.caught ? [form.caught] : Object.values(form)
  for (const part of parts) risksOf(part, out)
  return out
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

/** A function that gives the value of `node`. */
function firstValue(
  ctx: EmitContext,
  scope: Scope,
  node: Node | undefined,
  name: string,
  at: number,
): Fn {
  const em = new Emitter(ctx, { async: false, ret: [{ kind: 'own' }], island: false })
  const gives: Value = node ? em.value(node, scope) : { op: 'undefined' }
  const does = { gives, ending: em.ending() }
  return { name, params: [], body: { takes: [], does, calls: em.calls }, waits: false, at }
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
  /** The same for islands, where a function in one may draw something. */
  readonly drawing = new Map<string, Constant>()
  readonly stays = new Map<string, PortableError>()
  /** What it takes from packages, whose code no compiler sees, and why that is so. */
  readonly packaged = new Map<string, PortableError>()
  /** The functions that are looked at for the store that they give. */
  private readonly asked = new Set<string>()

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
    const action = page && serving?.actions && actionOf(source.scan)
    if (action) {
      endpoints.add(action)
      this.attempt(action.name, () => {
        if (!isFunction(unwrapTs(action.node)))
          this.refuse(DUORYN.builtin('action = route(…)'), action.at)
        this.known.set(action.name, { ...this.endpoint(action), gives: ACTED })
      })
    }
    if (page) this.attempt(PAGE_PART_NAME, () => this.known.set(PAGE_PART_NAME, this.part(page)))
    if (page && action)
      this.attempt(PAGE_AFTER_NAME, () => this.known.set(PAGE_AFTER_NAME, this.part(page, true)))
    for (const hook of serving?.hooks ?? []) {
      const name = hookName(hook)
      this.attempt(name, () => this.known.set(name, this.hook(hook)))
    }
    for (const item of functions.values())
      if (!endpoints.has(item)) {
        if (!source.scan.islands.has(item.name))
          this.attempt(item.name, () => this.known.set(item.name, this.walk(item)))
        if (serving?.heads && givesHead(item.node))
          this.attempt(item.name + HEAD, () => this.known.set(item.name + HEAD, this.head(item)))
        if (serving?.islands && drawsHtml(source))
          this.attempt(item.name + LIVE, () =>
            this.known.set(item.name + LIVE, this.walk(item, true)),
          )
      }
    if (serving)
      for (const item of source.scan.classes.values()) {
        const { make } = ownErrorIn(this.source, item) ?? {}
        if (make)
          this.attempt(item.name + MADE, () =>
            this.known.set(item.name + MADE, this.madeError(item, make)),
          )
      }
    for (const item of constants.values())
      if (!endpoints.has(item))
        this.attempt(item.name, () => {
          const store = this.storeAt({ in: source, name: item.name })
          if (store) this.store(store)
          else {
            const constant = this.constant(item)
            this.values.set(item.name, constant)
            if (serving?.islands && drawsHtml(source) && holdsFunction(constant.type))
              this.drawing.set(item.name, this.constant(item, true))
          }
        })
  }

  private storeAt(found: Found): StoreIn | undefined {
    return this.serving && storeIn(found.in, found.name, (name) => this.pathOf({ ...found, name }))
  }

  /** The functions that give what is in a store at first. */
  private store({ parts, locals }: StoreIn): void {
    for (const { name, at, node, computed } of parts)
      this.attempt(name, () => {
        if (node) this.check(node)
        const gives = this.types.at(at) ?? this.refuse(DUORYN.unfinished(), at)
        const ctx = this.context()
        const scope = this.scope()
        for (const [local, binding] of locals) scope.set(local, binding)
        const fn = this.walkedIn(ctx, () =>
          computed && node
            ? functionOf(ctx, scope, node, name, false, undefined)
            : firstValue(ctx, scope, node, name, at),
        )
        this.known.set(name, { fn, params: [], gives, uses: ctx.uses, ...risksOf(fn) })
      })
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
    const { file, text } = this.source
    const { rule } = DUORYN.unfinished()
    const said = refusal.rule === rule ? DUORYN.unfinished(codeAt(text, at)) : refusal
    return new PortableError(said, file, text, at)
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

  /** Runs `walk`, and then looks at the functions in it that were found to run on the server. */
  private walkedIn<T>(ctx: EmitContext, walk: () => T): T {
    const made = this.walked(walk)
    const { ran = [] } = ctx
    for (const one of ran) {
      const { value, node } = one
      try {
        if (value.error)
          this.walked(() => {
            throw value.error
          })
        this.check(node)
        const changed = changedCopy(one, ran)
        if (changed) this.refuse(LANGUAGE.functionChanges(changed), node.start)
      } catch (error) {
        if (!(error instanceof PortableError)) throw error
        value.fn = undefined
        value.error = error
      }
    }
    return made
  }

  /** Runs `walk`, whose rules are those of all targets, and says what they mean for this one. */
  private walked<T>(walk: () => T): T {
    try {
      return walk()
    } catch (error) {
      if (error instanceof NotInRust && error.at !== undefined)
        return this.refuse(DUORYN.unfinished(), error.at)
      if (!(error instanceof PortableError)) throw error
      const at = error.start
      const refusal = { rule: error.rule, text: error.reason }
      // The text of a rule of this target is about it already.
      if (DUORYN_RULES.includes(error.rule)) return this.refuse(refusal, at)
      const name = /^[$\p{ID_Continue}]+/u.exec(this.source.text.slice(at))?.[0] ?? ''
      const link = linkOf(this.source, name)
      const taken = this.source.scan.imports.get(name)
      const hasForm =
        taken && (taken.source === STORES_FROM || isReactive(taken.source, taken.imported))
      return this.refuse(link && !isFound(link) && !hasForm ? link : shared(refusal), at)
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
      bound: this.serving?.inEnv,
      ran: this.serving && [],
      method: (at) => {
        const method = this.types.method(at)
        const source = method && this.serving?.sourceAt(method.file)
        return source && methodIn(source, method, this.pathOf, this.contexts)
      },
      holds: (at) => this.types.holds(at),
      holdsEach: (at) => this.types.holdsEach(at),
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
      const of = this.serving?.natives?.taken(source, imported)
      if (of) {
        scope.set(name, { kind: 'bound', part: { of, path: '', args: [] } })
        continue
      }
      const own = BUILTIN_FLOW.has(imported) || (this.serving && COMPONENT_CALLS.has(imported))
      if (source === STORES_FROM && this.serving && imported === 'useStore') {
        scope.set(name, { kind: 'builtin', name: imported })
        continue
      }
      if (source === 'fyrqo' && own) {
        scope.set(name, { kind: 'builtin', name: imported })
        continue
      }
      const answers = this.serving && ANSWERS_FROM.get(`${source} ${imported}`)
      if (answers) {
        scope.set(name, answers)
        continue
      }
      if (this.serving?.speaks && SPEECH_FROM.has(source)) {
        scope.set(name, { kind: 'builtin', name: `i18n.${imported}` })
        continue
      }
      if (this.serving && CRYPTO.test(source)) {
        const whole = imported === '' || imported === '*' || imported === 'default'
        scope.set(name, { kind: 'npm', source, name: imported, ...(whole ? { whole } : {}) })
        continue
      }
      const link = linkOf(this.source, name)
      const is = link && isFound(link) ? this.binding(link, live) : this.outside(name, link)
      const draws = is.kind === 'fn' && link && isFound(link) && link.in.file === IMAGE_FILE
      scope.set(name, draws ? { kind: 'image', path: is.path } : is)
    }
    return scope
  }

  /** What a name is that no file of the app has: the JavaScript may know its value (`given.ts`). */
  private outside(name: string, why: Refusal | undefined): Binding {
    const at = this.source.scan.imports.get(name)?.at
    if (!this.serving || !why || at === undefined) return { kind: 'npm', source: name }
    this.packaged.set(name, this.error(why, at))
    return { kind: 'value', at: { is: 'constant', path: this.path(name), kept: 'copied' } }
  }

  /** What a name of this file or another one is to the walk. */
  private binding(found: Found, live: boolean): Binding {
    const { name } = found
    const { functions, constants, lets } = found.in.scan
    const path = this.pathOf(found)
    const fn = functions.get(name)
    // An `<Image>` is one place of an island: nothing in it has marks of its own.
    const drawn = live && fn && found.in.file !== IMAGE_FILE && drawsHtml(found.in)
    const island = found.in.scan.islands.get(name)
    if (island && !drawn)
      return fn
        ? { kind: 'island', path: path + LIVE, name: island, file: found.in.file }
        : { kind: 'stays', name, shared: DUORYN.pagePart(`The island \`<${name}>\``) }
    if (fn) {
      const params: unknown[] = Array.isArray(fn.node.params) ? fn.node.params : []
      const stored = this.storedBy(found, path, fn.node)
      const own = { path: drawn ? path + LIVE : path, async: fn.node.async === true }
      const context = this.contexts(found.in, fn.at)
      return { kind: 'fn', ...own, params: params.length - context.size, context, stored }
    }
    const written = this.serving && patternOf(found.in, name)
    if (written) return { kind: 'pattern', written }
    const node = this.serving && constants.get(name)?.node
    const format = node && writtenFormat(node, namesOf(found.in))
    if (format) return { kind: 'format', format }
    const part = this.serving?.natives && partIn(this.serving.natives, found)
    if (part) return { kind: 'bound', part }
    const chosen = this.serving && this.preference(found)
    if (chosen) return chosen
    const store = constants.has(name) && this.definedAt(found)
    if (store instanceof PortableError)
      return { kind: 'stays', name, shared: { rule: store.rule, text: store.reason } }
    if (store) return { kind: 'stored', of: store.of, defines: true }
    const other = this.serving && this.otherName(found, live)
    if (other) return other
    if (constants.has(name)) return { kind: 'value', at: { is: 'constant', path, kept: 'copied' } }
    const make = makerOf(found, this.pathOf, this.contexts)
    if (make) return { kind: 'class', make }
    const failing = this.serving && failingOf(found, this.pathOf)
    if (failing) return { kind: 'failing', of: failing }
    return lets.has(name) ? { kind: 'state', rust: path, init: path } : { kind: 'stays', name }
  }

  /** `const textSize = preference('textSize', …)` of an app whose build knows it. */
  private preference({ in: { scan }, name }: Found): Binding | undefined {
    const init = asNode(scan.constants.get(name)?.node)
    const call: Node | undefined = init && unwrapTs(init)
    const taken = call?.type === 'CallExpression' && scan.imports.get(call.callee.name)
    if (!taken || taken.source !== STORES_FROM || taken.imported !== 'preference') return undefined
    const [first]: Node[] = call.arguments
    const own = this.serving?.preferences?.find((one) => first && unwrapTs(first).value === one)
    return own === undefined ? undefined : { kind: 'preference', name: own }
  }

  /** Refuses a preference that is read in `form`, which runs before the page is drawn or for all requests. */
  private notChosen(form: unknown): void {
    const at = preferenceIn(form)
    if (at !== undefined) this.refuse(DUORYN.preferenceEarly(), at)
  }

  /** Which parameters of the function at `at` of `source` are the context of a request. */
  private readonly contexts = (source: Source, at: number): ReadonlySet<number> =>
    this.serving?.typesOf(source)?.signature(at)?.contexts ?? new Set()

  /** The function that `const isAddress = validAddress` has another name for. */
  private otherName({ in: source, name }: Found, live: boolean): Binding | undefined {
    const init = asNode(source.scan.constants.get(name)?.node)
    const to = init && unwrapTs(init)
    if (to?.type !== 'Identifier' || to.name === name) return undefined
    const other = String(to.name)
    const link = source.scan.imports.has(other)
      ? linkOf(source, other)
      : { in: source, name: other }
    const is = link && isFound(link) ? this.binding(link, live) : undefined
    return is?.kind === 'fn' ? is : undefined
  }

  /** The store of this file or another one, or why it has no form. */
  private definedAt(found: Found): StoreIn | PortableError | undefined {
    try {
      return this.storeAt(found)
    } catch (error) {
      if (error instanceof PortableError) return error
      throw error
    }
  }

  /** The store that a function gives, as `const wallet = () => useStore(walletStore)` does, or an object with some. */
  private storedBy(found: Found, path: string, fn: Node): Stored | undefined {
    if (!this.serving || this.asked.has(path)) return undefined
    this.asked.add(path)
    try {
      return givenBy(fn, (name) => {
        const { scan } = found.in
        const taken = scan.imports.get(name)
        if (taken?.source === STORES_FROM && taken.imported === 'useStore')
          return { kind: 'builtin', name: 'useStore' }
        if (!taken) return this.binding({ in: found.in, name }, false)
        const link = linkOf(found.in, name)
        return link && isFound(link) ? this.binding(link, false) : undefined
      })
    } finally {
      this.asked.delete(path)
    }
  }

  /** What no function and no constant can have, whatever it does. Code for the browser alone may have it. */
  private check(node: Node): void {
    const apart: Spanned[] = []
    const { text } = this.source
    walk(node, (part, parent) => {
      if (isNode(parent) && browserOnly(part, parent)) {
        apart.push(part)
        return false
      }
      const isClaim =
        part.type === 'TSNonNullExpression' ||
        (part.type === 'TSAsExpression' && !isSafeClaim(part))
      // A server has the JavaScript for what is not as the code says.
      if ((!isClaim || this.serving) && part.type !== 'TSTypeAssertion') return undefined
      const inner = asNode(part.expression)
      const said = text.slice(inner?.end ?? part.start, part.end).trim()
      return this.refuse(DUORYN.assertion(said), part.start)
    })
    const counts = (at: number): boolean =>
      at >= node.start && at < node.end && !apart.some((of) => at >= of.start && at < of.end)
    for (const quiet of text.matchAll(/@ts-(?:ignore|expect-error)\b/g))
      if (counts(quiet.index)) this.refuse(DUORYN.silenced(quiet[0]), quiet.index)
    const whole = text.indexOf('@ts-nocheck')
    if (whole >= 0) this.refuse(DUORYN.silenced('@ts-nocheck'), whole)
    const wrong = this.types.errors.find((e) => counts(e.start))
    if (wrong) this.refuse(DUORYN.typeError(wrong.text), wrong.start)
  }

  /** A function that works out what a `head` gives. */
  private head(item: Item): Known {
    const scope = this.scope()
    const known = this.walk({ ...item, node: this.headed(item.node, scope) }, false, scope)
    const gives = headType(known.gives) ?? this.refuse(DUORYN.headList(), item.at)
    return { ...known, gives }
  }

  private walk({ name, at, node }: Item, live = false, scope = this.scope(live)): Known {
    if (node.generator === true) this.refuse(DUORYN.generator(), node.start)
    const signature = this.types.signature(at)
    this.check(node)
    if (!signature) return this.refuse(DUORYN.type('a function with several forms'), at)
    const ctx = this.context()
    const context = this.contexts(this.source, at)
    const fn = this.walkedIn(ctx, () =>
      functionOf(ctx, scope, node, name, node.async === true, undefined, live, context),
    )
    if (fn.params.length > 16) this.refuse(DUORYN.manyParams(), at)
    const own = signature.params.filter((_, i) => !context.has(i))
    const params = paramTypes(fn, withErrors(fn, own))
    if (signature.gives.is !== 'markup') this.notChosen(fn.body)
    const generic = signature.generic.length ? signature.generic : undefined
    const known = { fn, params, gives: signature.gives, uses: ctx.uses, generic }
    return { ...known, ...risksOf(fn), context: context.size > 0 }
  }

  private endpoint({ name, node }: Item): Known {
    const refuse = (refusal: Refusal, at: number): never => this.refuse(refusal, at)
    const of = functionIn(this.source.scan, node, refuse)
    this.check(of)
    const ctx = this.context()
    const search = this.searched()
    const { fn, inputs } = this.walkedIn(ctx, () =>
      endpointOf(ctx, this.scope(), of, { name, search: search !== undefined }, refuse),
    )
    const schemas = this.serving?.schemas?.(this.source.file, name)
    const params = inputs.map((input) =>
      inSchemaOrder(
        this.typeOfInput(input),
        input.part === SEARCH ? search : schemas?.[input.part],
      ),
    )
    const known = { fn, inputs, params, gives: ANSWER, uses: ctx.uses, ...risksOf(fn) }
    return { ...known, throws: true, hasBody: schemas?.body !== undefined }
  }

  /** The schema of the query (`search`) that the route of this file exports. */
  private searched(): unknown {
    return this.serving?.schemas?.(this.source.file, SEARCH_OF)?.query
  }

  private hook({ item: { name, node }, list, method }: HookOf): Known {
    this.check(node)
    const refuse = (refusal: Refusal, at: number): never => this.refuse(refusal, at)
    const ctx = this.context()
    const { fn, inputs } = this.walkedIn(ctx, () =>
      hookOf(ctx, this.scope(), node, name, list, refuse),
    )
    const schemas = method ? this.serving?.schemas?.(this.source.file, method) : undefined
    const params = inputs.map(({ part, at }) =>
      inSchemaOrder(this.types.at(at) ?? this.refuse(DUORYN.unfinished(), at), schemas?.[part]),
    )
    const known = { fn, inputs, params, uses: ctx.uses, ...risksOf(fn) }
    // One before the route may always give an error in the place of what it passes on; one after it says so when it can fail.
    return isLast(list) ? { ...known, gives: LEAVING } : { ...known, gives: PASSED, throws: true }
  }

  /** `node`, a function that gives what a `head` does, with elements. `scope`: gets the functions of the app that help it. */
  private headed(node: Node, scope: Scope): Node {
    const named = (name: string): string | undefined => {
      const { functions, imports } = this.source.scan
      if (!imports.has(name) && !functions.has(name)) return undefined
      const link = imports.has(name) ? linkOf(this.source, name) : { in: this.source, name }
      if (!link || !isFound(link)) return undefined
      const fn = link.in.scan.functions.get(link.name)
      if (!fn || !givesHead(fn.node)) return undefined
      const params: unknown[] = Array.isArray(fn.node.params) ? fn.node.params : []
      const is = { path: this.pathOf(link) + HEAD, async: fn.node.async === true }
      scope.set(name + HEAD, { kind: 'fn', ...is, params: params.length })
      return name + HEAD
    }
    scope.set(HEAD_TEXT, { kind: 'builtin', name: 'i18n.head' })
    return withElements(node, named, (refusal, at) => this.refuse(refusal, at))
  }

  /** The function that gives the fields and the message of an error of the class `item`. */
  private madeError(item: Item, make: Node): Known {
    this.check(item.node)
    const scope = this.scope()
    scope.set(CARRIES, { kind: 'builtin', name: CARRIES })
    const { above = '' } = ownErrorIn(this.source, item) ?? {}
    const over = scope.get(above)
    if (over?.kind === 'failing' && over.of.make)
      scope.set(ABOVE, { kind: 'fn', async: false, ...over.of.make })
    const ctx = this.context()
    const fn = this.walkedIn(ctx, () =>
      functionOf(ctx, scope, make, item.name + MADE, false, undefined),
    )
    const params = madeTypes(
      make,
      (at) => this.types.at(at) ?? this.refuse(DUORYN.unfinished(), at),
    )
    return { fn, params: paramTypes(fn, params), gives: TEXT, uses: ctx.uses, ...risksOf(fn) }
  }

  /** What this file adds to a page. `after`: to the one behind its action. */
  private part(file: PageFile, after = false): Known {
    const refuse = (refusal: Refusal, at: number): never => this.refuse(refusal, at)
    const parts = partsIn(this.source, file, refuse)
    const own = file.apart ? parts.shown.name : this.source.scan.islands.get(parts.shown.name)
    const live = own !== undefined
    if (live && file.kind !== 'page')
      this.refuse(DUORYN.pagePart(`The island \`<${parts.shown.name}>\``), parts.shown.at)
    if (file.loading && parts.shown.node.async) this.refuse(DUORYN.pageWaits(), parts.shown.at)
    const { shown, loader, head: heads } = parts
    for (const part of [file.apart ? undefined : shown, loader, heads])
      if (part) this.check(part.node)
    const ctx = this.context()
    const scope = this.scope(live)
    const { head } = parts
    const drawn = head && { ...head, node: this.headed(head.node, scope) }
    const island =
      own === undefined ? undefined : { name: own, file: this.source.file, apart: !!file.apart }
    const search = this.searched()
    if (live && file.failure)
      this.refuse(DUORYN.pagePart('An error page that is an island'), parts.shown.at)
    if (live && search !== undefined)
      this.refuse(DUORYN.pagePart('A page that is an island and has a `search`'), parts.shown.at)
    const gives = after ? (at: number) => this.types.at(at)?.is !== 'nothing' : undefined
    const { name = '', at = 0 } = parts.loader ?? {}
    const loads = { path: this.path(name), context: this.contexts(this.source, at) }
    const { fn, inputs } = this.walkedIn(ctx, () =>
      partOf(
        ctx,
        scope,
        { ...parts, head: drawn },
        { ...file, island, search: search !== undefined, after: gives, own: loads },
        refuse,
      ),
    )
    const params = fn.params.map((_, i) => {
      const input = inputs[i]
      if (!input) return MARKUP
      if (input.part === SENT) return TEXT
      const type = this.typeOfInput(input)
      return input.part === SEARCH ? inSchemaOrder(type, search) : type
    })
    this.notChosen(earlierIn(fn))
    const known = { fn, inputs, params, gives: PART, uses: ctx.uses, live }
    return { ...known, ...risksOf(fn), throws: true }
  }

  private typeOfInput(input: Input): Type {
    return inputType(input, (at) => this.types.at(at) ?? this.refuse(DUORYN.unfinished(), at))
  }

  private constant({ at, node }: Item, live = false): Constant {
    this.check(node)
    const type = this.types.at(at) ?? this.refuse(DUORYN.unfinished(), at)
    const ctx = this.context()
    const value = this.walkedIn(ctx, () =>
      new Emitter(ctx, { async: false, ret: [{ kind: 'own' }], island: false }).value(
        node,
        this.scope(live),
      ),
    )
    this.notChosen(value)
    return { value, type, uses: ctx.uses }
  }
}
