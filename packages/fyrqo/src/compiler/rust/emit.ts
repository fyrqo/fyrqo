/**
 * Translates portable TypeScript/TSX into Rust over `fyrqo::Value` (JS semantics, no engine).
 * Components become async render functions producing the exact HTML the TS SSR runtime
 * produces; loaders, actions, endpoints, hooks and helpers become async Rust functions.
 * Anything outside the portable subset is a `PortableError` with a code frame.
 */

import { booleanText, escapeHtml } from '#config/text'
import { type AnyNode, asNode, jsxAttrName, jsxName, unwrapTs } from '../ast.ts'
import {
  cleanJsxText,
  decodeEntities,
  escapeAttr,
  escapeText,
  RAW_TEXT_ELEMENTS,
  VOID_ELEMENTS,
} from '../html.ts'
import { ANSWERS, EXIT, leavingNames, outcomes } from './answers.ts'
import { logged } from './console.ts'
import { readIsoDate } from './date.ts'
import {
  ENUM,
  foreign,
  HINT,
  hasInstead,
  instead,
  KIND_NAMES,
  lacks,
  notPortableBinding,
  PortableError,
} from './errors.ts'
import { REQUEST } from './exports.ts'
import {
  fetchCall,
  isFetchCall,
  isPromiseAll,
  promiseAll,
  responseCall,
  responseMember,
  responseNames,
  responseRead,
} from './fetch.ts'
import { formFields, isFormType, type ObjectTypes } from './form-types.ts'
import { growing } from './growing.ts'
import { fits, isFresh, isPlain, type Known, knownOf } from './known.ts'
import {
  BINDING_RESULTS,
  CAUGHT,
  CTX_OPAQUE,
  contextMember,
  contextName,
  FAILED,
  fieldIn,
  isPartial,
  memberName,
  refusal,
  type Shape,
  shapeAt,
  shapeIn,
  unwrapChain,
  withContextFields,
} from './members.ts'
import { inherited, type Method, methodOf, notPortableMethod } from './methods.ts'
import { callsGiven, notWaitedFor, PROMISE_METHODS, shownIn } from './promises.ts'
import type { Origin } from './reads.ts'
import { boxedName } from './recursion.ts'
import { stateTransform } from './state.ts'
import {
  type StoreMember,
  type StoreShape,
  storeAssign,
  storeCall,
  storeConst,
  storeMember,
  storeUse,
  storeValueError,
} from './store.ts'
import { tableOf } from './tables.ts'
import { notOnServers } from './top-level.ts'
import { webhookCall } from './webhooks.ts'

export { unwrapTs }

/** An oxc AST node, walked dynamically: shapes are checked by `type` at each use. */
// biome-ignore lint/suspicious/noExplicitAny: the translator reads many node shapes by `type`
export type Node = { type: string; start: number; end: number } & Record<string, any>

/** What a name refers to. */
export type Binding =
  | {
      kind: 'value'
      rust: string
      mutable?: boolean
      localized?: boolean
      /** Holds `await ctx.request.formData()`: an object of fields in Rust, which nothing iterates. */
      form?: boolean
      /** Its fields that hold such a form, as its type says: `{ form: FormData }`. */
      forms?: ReadonlySet<string>
      /** Holds `form.get(name)` of such a form: a string, null, or an uploaded file (`await file.text()`). */
      field?: boolean
      /** Holds a `fetch` response: `ok`, `status`, `headers.get()`, `await text()` and `await json()` (RFC 0025). */
      response?: boolean
      /** The members it has on the Rust runtime, when Fyrqo gave it (a URL, a hook's argument). */
      shape?: Shape
      /** What it always is, for a name that never gets another value. */
      known?: Known
      /** `rust` borrows it: a constant of a module, one value for the whole app. */
      shared?: true
      /** The `fyrqo::js::Text` it is kept as, which `rust` reads. */
      text?: string
    }
  | { kind: 'signal'; rust: string }
  /** A keyed `<For>` row's item or position (`todo()`, `index()`): its value, read by calling it. */
  | { kind: 'accessor'; rust: string }
  /** `boxed`: it can come to call itself, so its future is boxed (`recursion.ts`). */
  | { kind: 'component'; path: string; boxed?: true }
  | { kind: 'fn'; path: string; async: boolean; params: number; boxed?: true }
  | { kind: 'builtin'; name: string }
  | { kind: 'rust'; path: string /** `#[fyrqo::export]` JSON wrapper. */; wrapper?: string }
  /** `app`: the context of no request that `onStart` and `onStop` get, which holds the stores. */
  | { kind: 'ctx'; rust: string; app?: boolean }
  /** A hook's name for a field of its context: `kv` of `onStart({ kv })`. */
  | { kind: 'field'; name: string }
  /** A realtime connection (`conn` in `src/channels/*.ts` handlers). */
  | { kind: 'conn'; rust: string }
  | { kind: 'resolve' }
  | { kind: 'response'; rust: string }
  | { kind: 'closure'; node: Node }
  /** From a package. `whole`: a module of its own, `import * as name`, from anywhere. */
  | { kind: 'npm'; source: string; whole?: true }
  | { kind: 'enum' }
  | { kind: 'state'; rust: string; init: string }
  /** `preference()` from `fyrqo/store`: its `.value` is the reader's, read while rendering. */
  | { kind: 'preference'; name: string }
  /** `defineStore(…)` (RFC 0016): a store definition, used as `useStore(def)`. */
  | { kind: 'storeDef'; shape: StoreShape }
  /** `const cart = useStore(def)`: an instance (`Arc<fyrqo::store::Instance>`). */
  | { kind: 'store'; rust: string; shape: StoreShape }
  /** Inside a store's computeds, getters and actions: one of its own names, over its slots (`__s`). */
  | { kind: 'storeLocal'; member: StoreMember }
  | { kind: 'type' }

export class Scope {
  readonly vars = new Map<string, Binding>()
  constructor(readonly parent?: Scope) {}
  get(name: string): Binding | undefined {
    return this.vars.get(name) ?? this.parent?.get(name)
  }
  set(name: string, b: Binding): void {
    this.vars.set(name, b)
  }
  child(): Scope {
    return new Scope(this)
  }
}

/** How `return` is compiled where we are. */
type Ret =
  | { kind: 'fn' } // `return Ok(v)`
  | { kind: 'own' } // a function of the app: `return fyrqo::answers::given(v)`
  | { kind: 'endpoint' } // `return Ok(response)`
  | { kind: 'label'; label: string; shown: boolean } // inside a callback: `break 'l v`. `shown`: the page shows it
  // inside `try`: `return Ok(Some(v))`, a response as a `Result`. `last`: in a `catch` with no `finally` after it
  | { kind: 'try'; response: boolean; last: boolean }
  | { kind: 'before' } // a `before` hook: `return Ok(Before::Answer(response))` or `Ok(Before::Next(v))`

export interface FnState {
  async: boolean
  ret: Ret[]
  /** In an island body: event handlers and effects are dropped, signals read their initial value. */
  island: boolean
  /** In a component: the page's render context (`r`) is in scope (`fyrqo/i18n`, preferences). */
  render?: boolean
  /** In a store's computed or getter (`read`) or action (`write`): its slots are `__s`. */
  store?: 'read' | 'write'
}

const BUILTIN_FLOW = new Set(['Suspense', 'Await', 'Show', 'For', 'ErrorBoundary'])
const REACTIVE = new Set(['signal', 'computed'])
const IGNORED_CALLS = new Set(['effect', 'onMount', 'onCleanup', 'batch', 'untrack'])

/** The marks that turn the direction of the text after them. `rustc` refuses them in a literal, as they can hide code. */
const TURNS = /[\u202a-\u202e\u2066-\u2069]/

/** A Rust string literal. */
export function rustStr(s: string): string {
  let out = '"'
  for (const ch of s) {
    const c = ch.codePointAt(0) as number
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else if (c < 0x20 || c === 0x7f || TURNS.test(ch)) out += `\\u{${c.toString(16)}}`
    else out += ch
  }
  return `${out}"`
}

/** A Rust float literal for a JS number. */
function rustNum(n: number): string {
  if (Number.isNaN(n)) return 'f64::NAN'
  if (n === Number.POSITIVE_INFINITY) return 'f64::INFINITY'
  if (n === Number.NEGATIVE_INFINITY) return 'f64::NEG_INFINITY'
  const s = String(n)
  return /[.eE]/.test(s)
    ? s.includes('e') && !s.includes('.')
      ? s.replace('e', '.0e')
      : s
    : `${s}.0`
}

export const ident = (name: string): string => `v_${name.replace(/\$/g, '_d')}`

const isFn = (n: Node): boolean =>
  n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression'

/** A value a member is read from, or a method is called on. */
interface Receiver {
  code: string
  known: Known | undefined
  /** Something else keeps the value: a variable, a constant. Another value is the reader's own. */
  place?: boolean
  /** `code` gives a `&Value`, not a `Value`. */
  borrowed?: boolean
}

const borrow = (on: Receiver): string => (on.borrowed ? on.code : `&${on.code}`)

/** What is known of a value that gets a name. */
export interface About {
  /** A `let`: the name may hold another value later. */
  mutable?: boolean
  /** The members the value has on the Rust runtime, when Fyrqo gave it. */
  shape?: Shape | undefined
  known?: Known | undefined
  /** The value as the code has it, for the error when it is missing. */
  source?: string
  /** It is a posted form, as the type of what it is taken from says. */
  form?: boolean
}

/** The Rust variable of a local, which code that runs apart gets a clone of. A text that a loop adds to is read through it. */
const variableOf = (b: { rust: string; text?: string }): string => b.text ?? b.rust

/** Whether a name is the app's, a package's, or neither. */
const originIn =
  (scope: Scope) =>
  (name: string): Origin => {
    const b = scope.get(name)
    return b && (b.kind === 'npm' ? 'package' : 'app')
  }

const FORM_FIELDS =
  "A form's fields are read by name in portable code: `form.get(name)`. A FormData has no members for them, and going through all of its fields is not portable."

const isComponentTag = (name: Node): boolean =>
  name.type === 'JSXMemberExpression' || (name.type === 'JSXIdentifier' && /^[A-Z]/.test(name.name))

/** The position a callback gets, and the error a `catch` gets. */
const NUMBER: About = { known: 'number' }
const THROWN: About = { shape: CAUGHT, known: 'some' }

interface Child {
  kind: 'text' | 'element' | 'expr' | 'component'
  node: Node
  text?: string
}

function children(list: Node[]): Child[] {
  const out: Child[] = []
  for (const c of list) {
    if (c.type === 'JSXText') {
      const text = cleanJsxText(c.raw ?? c.value)
      if (text) out.push({ kind: 'text', node: c, text })
    } else if (c.type === 'JSXExpressionContainer') {
      if (c.expression.type !== 'JSXEmptyExpression') out.push({ kind: 'expr', node: c })
    } else if (c.type === 'JSXElement') {
      out.push({ kind: isComponentTag(c.openingElement.name) ? 'component' : 'element', node: c })
    } else out.push({ kind: 'expr', node: c })
  }
  return out
}

function literal(node: Node): { value: string | number | boolean | null } | undefined {
  const e = unwrapTs(node)
  if (e.type === 'Literal' && (typeof e.value !== 'object' || e.value === null) && !e.regex)
    return { value: e.value }
  if (
    e.type === 'TemplateLiteral' &&
    e.expressions.length === 0 &&
    e.quasis[0]?.value.cooked != null
  )
    return { value: e.quasis[0].value.cooked }
  return undefined
}

/** Names used anywhere inside `node` (to clone captured locals into closures). */
export function namesIn(node: Node, out = new Set<string>()): Set<string> {
  const visit = (n: unknown): void => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) {
      for (const x of n) visit(x)
      return
    }
    const o = n as Node
    if (typeof o.type !== 'string') return
    if (o.type === 'Identifier' || o.type === 'JSXIdentifier') out.add(o.name)
    for (const k in o) if (k !== 'parent') visit(o[k])
  }
  visit(node)
  return out
}

const U = 'fyrqo::Value::Undefined'

const notCopied = (name: string): string =>
  `\`${name}\` can't be passed on: use it where you need it, and pass on what its members give.`

/** `transaction(fn)` takes a callback the Rust build can't hand a database handle to yet. */
/** The methods of a named store the Rust build compiles, with their argument counts. */
const NAMED_STORE_METHODS = {
  kvs: new Map([
    ['get', 1],
    ['set', 3],
    ['delete', 1],
  ]),
  dbs: new Map([
    ['query', 2],
    ['run', 2],
    ['batch', 1],
  ]),
}

const TRANSACTION_NOT_PORTABLE =
  '`ctx.db.transaction()` runs on the TS runtime only for now: use `ctx.db.batch([{ sql, params }, …])` for atomic writes (portable), or a `rust:` function with `Database::transaction`.'

const MATH: Record<string, string> = {
  round: 'round',
  floor: 'floor',
  ceil: 'ceil',
  trunc: 'trunc',
  abs: 'abs',
  sign: 'sign',
  sqrt: 'sqrt',
}

export interface EmitContext {
  file: string
  source: string
  /** Notes Rust paths this module depends on (other modules, `rust:` crates). */
  uses: Set<string>
  /** Cloudflare bindings by name → kind (`kv`, `d1`, `r2`, `queue`, `var`…), for `platform.env.X`. */
  bindings?: Record<string, string>
  /** The app has `codecs` (RFC 0031 §6): an endpoint that returns data answers with it, written by `Accept`. */
  codecs?: boolean
  /** The object types the module declares, for the fields that hold a posted form. */
  types?: ObjectTypes
  /** What only the TypeScript runtime does as the code has it, for the build's warnings. Filled in. */
  tsOnly?: string[] | undefined
}

/** Compiles expressions and statements of one function. */
export class Emitter {
  private n = 0
  /** The labels a `break` leaves: a switch's, or `null` where a `break` can't reach one. */
  private breaks: (string | null)[] = []
  /** The optional chains being emitted, innermost last: a `?.` that finds nullish leaves its chain with `undefined`. */
  private chains: { label: string; used: boolean }[] = []
  /** The calls of `error()`, `notFound()` and `redirect()` whose answer is not lost: see `keep`. */
  private kept = new Set<AnyNode>()
  /** The calls whose iterator goes no further than the loop, the spread or the pattern that reads it. */
  private iterated = new Set<AnyNode>()
  /** The calls of async functions whose promise something waits for: see `waits`. */
  private waited = new Set<AnyNode>()
  /** The declarators whose text a loop adds to: see `growing.ts`. */
  private grows = new Set<AnyNode>()
  /** The variables the function returns or throws, read at its first block. */
  private leaving: Set<unknown> | undefined
  /** The function calls one of the app, or renders a component: so it may be on its way to itself. */
  calls = false
  constructor(
    readonly ctx: EmitContext,
    readonly fn: FnState,
  ) {}

  fail(node: Node, message: string): never {
    throw new PortableError(message, this.ctx.file, this.ctx.source, node.start)
  }

  /** Fails on arguments past the `max` the Rust build passes on, rather than dropping them. */
  private arity(e: Node, max: number, call: string): void {
    const extra = (e.arguments as Node[])[max]
    if (!extra) return
    const takes = max === 0 ? 'no arguments' : max === 1 ? 'one argument' : `up to ${max} arguments`
    this.fail(
      extra,
      `\`${call}\` takes ${takes} in portable code; the Rust build has no way to pass this one.`,
    )
  }

  /**
   * The body of a function, once it is emitted. One that calls others first asks whether the thread has stack left:
   * JavaScript throws a `RangeError` for a function that calls itself without an end, and Rust ends the process.
   */
  guarded(body: string): string {
    return this.calls ? `fyrqo::stack::check()?; ${body}` : body
  }

  uid(prefix: string): string {
    return `${prefix}${this.n++}`
  }

  /**
   * `ctx.defer(task)`: `task` (an async arrow, or an expression such as a call) runs after the response, in a task
   * of its own (`Ctx::defer`). What it uses of the handler is cloned into it, so the handler goes on using it.
   */
  private deferCall(e: Node, c: string, scope: Scope): string {
    if (!this.fn.async) this.fail(e, '`ctx.defer` is portable in async functions.')
    this.arity(e, 1, 'ctx.defer')
    const arg = e.arguments[0] ? unwrapTs(e.arguments[0]) : undefined
    if (!arg) return this.fail(e, '`ctx.defer` takes the work to run.')
    const fnArg = arg.type === 'ArrowFunctionExpression' || arg.type === 'FunctionExpression'
    const params: Node[] = fnArg ? arg.params : []
    if (params.length > 0) this.fail(arg, 'The function given to `ctx.defer` takes no parameters.')
    const em = new Emitter(this.ctx, { async: true, ret: [{ kind: 'fn' }], island: false })
    const inner = scope.child()
    em.waits(fnArg ? arg.body : arg)
    const body = fnArg
      ? arg.body.type === 'BlockStatement' || arg.body.type === 'FunctionBody'
        ? `${em.block(arg.body.body, inner)}\n#[allow(unreachable_code)] Ok(fyrqo::Value::Undefined)`
        : `Ok(${em.expr(arg.body, inner)})`
      : `Ok(${em.expr(arg, inner)})`
    // The locals the task reads, cloned in: `async move` takes them, and the handler may still need its own.
    const names = new Set<string>()
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) for (const x of n) walk(x)
      else if (typeof n === 'object' && n !== null) {
        if (Reflect.get(n, 'type') === 'Identifier') {
          const name: unknown = Reflect.get(n, 'name')
          if (typeof name === 'string') names.add(name)
        }
        for (const [k, v] of Object.entries(n)) if (k !== 'parent') walk(v)
      }
    }
    walk(arg)
    const clones = [...names]
      .map((name) => scope.get(name))
      .flatMap((b) =>
        b && (b.kind === 'value' || b.kind === 'ctx' || b.kind === 'store') ? [variableOf(b)] : [],
      )
      // Only the handler's own variables: a module constant is a call, read again inside the task.
      .filter((r, i, all) => all.indexOf(r) === i && r !== c && /^[A-Za-z_]\w*$/.test(r))
      .map((r) => `let ${r} = ${r}.clone();`)
      .join(' ')
    return `{ let __task = { let ${c} = ${c}.clone(); ${clones} Box::pin(async move { ${body} }) }; ${c}.defer(__task).await; fyrqo::Value::Undefined }`
  }

  /** The `Result` of an async function's call `e`, which something has to wait for. */
  private settled(e: Node, code: string): string {
    if (!this.fn.async || !this.waited.has(e))
      this.fail(e, notWaitedFor(unwrapTs(e.callee).name, this.fn.async))
    return `${code}.await`
  }

  /** Notes that something waits for the promise that `node` gives, in this function or in the one it is handed to. */
  waits(node: Node | null | undefined): void {
    for (const call of callsGiven(node)) this.waited.add(call)
  }

  /** The same for a value that the page shows: it waits for each promise in it. */
  private shows(node: Node | null | undefined): void {
    for (const given of shownIn(node)) this.waited.add(given)
  }

  /** The same for what the function gives: its caller waits, or the page that shows a component. */
  gives(node: Node | null | undefined): void {
    if (this.fn.render) this.shows(node)
    else this.waits(node)
  }

  /** The same for a `return`. A `try` around it does not wait: its `catch` never hears of what fails later. */
  private returns(node: Node | null | undefined): void {
    const from = [...this.fn.ret].reverse().find((r) => r.kind !== 'try' || !r.last)
    if (from?.kind === 'label') {
      if (from.shown) this.shows(node)
    } else if (from?.kind !== 'try') this.gives(node)
  }

  /** Whether `node` gives the promise of an async function, of the app or a Rust one. */
  private promised(node: Node, scope: Scope): boolean {
    return callsGiven(node).some((call: Node) => {
      const b = scope.get(unwrapTs(call.callee).name)
      return (b?.kind === 'fn' && b.async) || (b?.kind === 'rust' && b.wrapper !== undefined)
    })
  }

  /**
   * `a?.b.c(d)`: a labeled block that each `?.` of the chain leaves with `undefined` when its value is nullish,
   * so the rest of the chain, its arguments included, never runs (ECMAScript short-circuits the whole chain).
   */
  private chain(e: Node, scope: Scope): string {
    const chain = { label: this.uid('__chain'), used: false }
    this.chains.push(chain)
    let inner: string
    try {
      inner = this.expr(e.expression, scope)
    } finally {
      this.chains.pop()
    }
    return chain.used ? `'${chain.label}: { ${inner} }` : inner
  }

  /** The value of `obj` in `obj.x`, `obj[x]` or `obj.m()`: checked first when the link is `?.`. */
  private link(obj: Node, optional: unknown, scope: Scope, at: Node): Receiver {
    const on = this.holder(obj, scope)
    if (optional !== true) return on
    const chain = this.chains[this.chains.length - 1]
    if (!chain) return this.fail(at, 'This optional chain is not portable here.')
    chain.used = true
    const t = this.uid('__oc')
    const code = `({ let ${t} = ${on.place ? borrow(on) : on.code}; if ${t}.is_nullish() { break '${chain.label} fyrqo::Value::Undefined; } ${t} })`
    const known = on.known ?? 'some'
    return on.place ? { code, known, place: true, borrowed: true } : { code, known }
  }

  /** The value of `node`, to read members of it: `app` of `onStart(app)` is a value for nothing else. */
  private holder(node: Node, scope: Scope): Receiver {
    const e = unwrapTs(node)
    const known = knownOf(e, scope)
    const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
    if (b?.kind !== 'value') return { code: this.expr(node, scope), known }
    if (b.localized) this.page(e, e.name)
    if (b.shared) return { code: b.rust, known, place: true, borrowed: true }
    // What a `let` holds may change while a callback runs.
    const place = !b.mutable && /^\w+$/.test(b.rust)
    return place ? { code: b.rust, known, place } : { code: `${b.rust}.clone()`, known }
  }

  /** `value.name`. A value that may be missing is checked: `null` has no members, and reading one throws. */
  private read(on: Receiver, name: string): string {
    // `searchParams` of a URL has no equivalent as a value: it throws, where `undefined` would hide it.
    if (name === 'searchParams') return `fyrqo::url::search_params_of(${borrow(on)})?`
    if (!on.known) return `${on.code}.read(${rustStr(name)})?`
    return name === 'length' ? `${on.code}.length()` : `${on.code}.get(${rustStr(name)})`
  }

  /** What the code says at `node`, for the message of an error: `user.name`. */
  private sourceOf(node: Node, or: string): string {
    const text = this.ctx.source.slice(node.start, node.end)
    return text.length > 60 || text.includes('\n') ? or : text
  }

  /** The value itself, once it is sure to have the method that `callee` names. */
  private checked(on: Receiver, method: Method, callee: Node): string {
    if (fits(method, on.known)) return on.code
    const kinds = method.on.map((kind) => `fyrqo::js::kind::${kind.toUpperCase()}`).join(' | ')
    return `${on.code}.on(${kinds}, ${rustStr(this.calleeOf(callee))})?`
  }

  private calleeOf(callee: Node): string {
    return this.sourceOf(callee, `value.${callee.property.name}`)
  }

  /** `value.method(a, b)`. JavaScript looks the method up, runs the arguments, and then calls it. */
  private methodCall(e: Node, callee: Node, method: Method, scope: Scope): string {
    const name: string = callee.property.name
    if (name === 'toString' && e.arguments.length)
      this.fail(
        e.arguments[0],
        '`toString(radix)` is not portable: format the number in a `rust:` function.',
      )
    this.arity(e, method.max, `.${name}()`)
    if (method.iterator && this.isForm(callee.object, scope))
      this.checkIterable(callee.object, scope)
    if (method.iterator && !this.iterated.has(e))
      this.fail(
        callee.property,
        `\`.${name}()\` gives an iterator, which is portable in \`for…of\`, in \`const [a, b] = …\` and in \`[...xs.${name}()]\`, which makes an array of it.`,
      )
    if (method.changes && !isFresh(callee.object, scope))
      this.fail(
        callee.property,
        `\`.${name}()\` changes the array itself, for everybody who holds it, which the Rust build does not do. Call it on a copy: \`[...xs].${name}()\`.`,
      )
    if (name === 'split') this.emptySeparator(e.arguments[0])
    const { emit } = method
    if (!emit) return this.callbackMethod(e, callee, method, scope)
    const on = this.link(callee.object, callee.optional, scope, callee)
    const args = this.args(e, scope)
    const given: Node[] = e.arguments
    const call = (on: Receiver, args: string[]): string => {
      const value = this.checked(on, method, callee)
      // What the check gives is borrowed.
      return emit(value, args, value === on.code ? borrow(on) : value)
    }
    if (fits(method, on.known) || given.every((a) => isPlain(a, scope))) return call(on, args)
    const [value, names] = [this.uid('__r'), args.map(() => this.uid('__a'))]
    const there = on.known ? '' : `${value}.there(${rustStr(this.calleeOf(callee))})?;`
    const lets = names.map((n, i) => `let ${n} = ${args[i]};`).join(' ')
    return `{ let ${value} = ${on.place ? borrow(on) : on.code}; ${there} ${lets} ${call({ ...on, code: value }, names)} }`
  }

  /** `form.get(name)`: of a posted form, whose fields portable code reads by name. */
  private formGet(e: Node, callee: Node, scope: Scope): string {
    // What is wrong with the value itself is said first.
    const on = this.link(callee.object, callee.optional, scope, callee)
    if (!this.isForm(callee.object, scope))
      this.fail(
        callee.property,
        "`.get()` is portable on a form, on `searchParams` and on headers, called where they are read: `const form = await ctx.request.formData()`, then `form.get('name')`. A function of yours that takes one says so: `(form: FormData)`. Read a field of an object as `o[name]`.",
      )
    this.arity(e, 1, '.get()')
    const name = `&${this.args(e, scope)[0] ?? U}`
    if (on.known) return `fyrqo::js::get_or_null(${borrow(on)}, ${name})`
    const form = this.uid('__f')
    return `{ let ${form} = ${borrow(on)}; ${form}.there(${rustStr(this.calleeOf(callee))})?; fyrqo::js::get_or_null(${form}, ${name}) }`
  }

  /** Stops the build where a form is read as an object: Rust would give its fields, and JavaScript gives nothing. */
  private notAsObject(node: Node | undefined, scope: Scope): void {
    if (node && this.isForm(node, scope)) this.fail(node, FORM_FIELDS)
  }

  private isForm(node: Node, scope: Scope): boolean {
    const e = unwrapTs(node)
    const member = e.type === 'MemberExpression' && !e.computed ? unwrapTs(e.object) : e
    const b = member.type === 'Identifier' ? scope.get(member.name) : undefined
    if (b?.kind === 'value' && (member === e ? b.form : b.forms?.has(e.property.name))) return true
    return this.formRead(e, scope) !== undefined
  }

  /* ------------------------------------------------------------ expressions */

  expr(node: Node, scope: Scope): string {
    const e = unwrapTs(withContextFields(node, scope))
    switch (e.type) {
      case 'Literal':
        return this.literalExpr(e)
      case 'TemplateLiteral': {
        const parts = e.quasis.map((q: Node) => rustStr(q.value.cooked ?? ''))
        const values = e.expressions.map((x: Node) => this.expr(x, scope))
        return `fyrqo::js::template(&[${parts.join(', ')}], &[${values.join(', ')}])`
      }
      case 'Identifier':
        return this.identifier(e, scope)
      case 'MemberExpression':
        return this.member(e, scope)
      case 'ChainExpression':
        return this.chain(e, scope)
      case 'CallExpression':
        return this.call(e, scope)
      case 'BinaryExpression':
        return this.binary(e, scope)
      case 'LogicalExpression': {
        const l = this.expr(e.left, scope)
        const r = this.expr(e.right, scope)
        const t = this.uid('__l')
        if (e.operator === '&&')
          return `{ let ${t} = ${l}; if ${t}.truthy() { ${r} } else { ${t} } }`
        if (e.operator === '||')
          return `{ let ${t} = ${l}; if ${t}.truthy() { ${t} } else { ${r} } }`
        return `{ let ${t} = ${l}; if ${t}.is_nullish() { ${r} } else { ${t} } }`
      }
      case 'ConditionalExpression':
        return `if ${this.expr(e.test, scope)}.truthy() { ${this.expr(e.consequent, scope)} } else { ${this.expr(e.alternate, scope)} }`
      case 'UnaryExpression':
        return this.unary(e, scope)
      case 'ObjectExpression':
        return this.object(e, scope)
      case 'ArrayExpression':
        return this.array(e, scope)
      case 'JSXElement':
      case 'JSXFragment':
        return this.jsx(e, scope)
      case 'AwaitExpression':
        return this.awaitExpr(e, scope)
      case 'NewExpression': {
        const error = this.errorOf(e, scope)
        if (error) return `fyrqo::answers::caught(${error})`
        if (e.callee.type === 'Identifier' && e.callee.name === 'Date')
          this.fail(e, `\`new Date()\` is not portable. ${HINT.date}`)
        const made = `\`new ${this.sourceOf(e.callee, '…')}()\` is not portable`
        const of = e.callee.name ?? unwrapTs(e.callee).object?.name
        return this.fail(e, hasInstead(of) ? instead(made, of) : `${made}. ${HINT.class}`)
      }
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        return this.fail(e, `A function value here is not portable. ${HINT.closure}`)
      case 'AssignmentExpression':
      case 'UpdateExpression':
        return this.fail(e, 'Assignments are only portable as statements (`x = y;`, `x++;`).')
      case 'SequenceExpression':
        return this.fail(e, 'Comma expressions are not portable.')
      case 'ClassExpression':
        return this.fail(e, `Classes are not portable. ${HINT.class}`)
      case 'MetaProperty':
        return this.fail(
          e,
          '`import.meta` is not portable, except `import.meta.env.DEV` and the public variables (`import.meta.env.<prefix>NAME`), which the build inlines.',
        )
      default:
        return this.fail(e, lacks(e.type))
    }
  }

  private literalExpr(e: Node): string {
    if (e.regex)
      this.fail(
        e,
        'Regular expressions are not portable: use string methods (`includes`, `startsWith`, `split`, `replaceAll`).',
      )
    if (e.value === null) return 'fyrqo::Value::Null'
    if (typeof e.value === 'string') return `fyrqo::Value::str(${rustStr(e.value)})`
    if (typeof e.value === 'number') return `fyrqo::Value::Number(${rustNum(e.value)})`
    if (typeof e.value === 'boolean') return `fyrqo::Value::Bool(${e.value})`
    if (typeof e.value === 'bigint') this.fail(e, 'BigInt is not portable.')
    return this.fail(e, 'This literal is not portable.')
  }

  private identifier(e: Node, scope: Scope): string {
    const name = e.name as string
    const b = scope.get(name)
    if (!b) {
      if (name === 'undefined') return 'fyrqo::Value::Undefined'
      if (name === 'NaN') return 'fyrqo::Value::Number(f64::NAN)'
      if (name === 'Infinity') return 'fyrqo::Value::Number(f64::INFINITY)'
      if (name === 'window' || name === 'document' || name === 'globalThis')
        this.fail(e, `\`${name}\` doesn't exist on the server.`)
      if (name === 'process')
        this.fail(
          e,
          '`process` is not portable: the Rust runtime has no Node globals. Read a server variable as `ctx.platform.env.NAME`.',
        )
      return this.fail(e, instead(`\`${name}\` is not defined in portable code`, name))
    }
    if (b.kind === 'value' && b.localized) this.page(e, name)
    switch (b.kind) {
      case 'value':
        if (isPartial(b.shape)) this.fail(e, notCopied(name))
        return `${b.rust}.clone()`
      case 'signal':
        return `${b.rust}.clone()`
      case 'ctx':
        return this.fail(
          e,
          'The request context cannot be copied. Read fields on ctx directly and pass their values to helpers.',
        )
      case 'state':
        return `${b.rust}.get(${b.init})`
      case 'npm':
        return this.fail(e, foreign(name, b))
      case 'closure':
        return this.fail(e, `\`${name}\` is a function. ${HINT.closure}`)
      case 'field':
        return this.fail(e, notCopied(name))
      case 'enum':
        return this.fail(e, ENUM)
      case 'accessor':
        return this.fail(
          e,
          `\`${name}\` is an accessor in a keyed \`<For>\`: call it, \`${name}()\`.`,
        )
      case 'builtin':
        if (b.name === 'i18n.locales') return `fyrqo::i18n::locales(${this.page(e, name)})`
        return this.fail(e, `\`${name}\` can't be used as a value here.`)
      case 'preference':
        return this.fail(e, `Read a preference's value: \`${name}.value\`.`)
      case 'storeDef':
      case 'store':
      case 'storeLocal':
        return storeConst(b) ?? this.fail(e, storeValueError(b, name) ?? '')
      default:
        return this.fail(e, `\`${name}\` can't be used as a value here.`)
    }
  }

  /**
   * `ctx.cookies.get/set/delete(…)` and `ctx.session.get/has/set/delete/regenerate/destroy/authAge(…)`: the same
   * cookies and session (format included) on the Rust runtime.
   */
  private cookieOrSessionCall(e: Node, callee: Node, scope: Scope): string | undefined {
    const holder = unwrapTs(callee.object)
    if (holder.type !== 'MemberExpression' || holder.computed) return undefined
    const which = holder.property.name
    if (which !== 'cookies' && which !== 'session') return undefined
    const root = unwrapTs(holder.object)
    const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
    if (b?.kind !== 'ctx') return undefined
    const c = b.rust
    const m = String(callee.property.name)
    const a = this.args(e, scope)
    const u = 'fyrqo::Value::Undefined'
    const key = `&${a[0] ?? u}.to_js_string()`
    const calls: Record<string, string> = {
      'cookies.get': `${c}.cookie(${key}).map_or(${u}, fyrqo::Value::from)`,
      'cookies.set': `{ ${c}.try_set_cookie(${key}, &${a[1] ?? u}.to_js_string(), &${a[2] ?? u})?; ${u} }`,
      'cookies.delete': `{ ${c}.try_delete_cookie(${key}, &${a[1] ?? u})?; ${u} }`,
      'session.get': `${c}.session_get(${key})?`,
      'session.has': `${c}.session_has(${key})?`,
      'session.set': `${c}.session_set(${key}, &${a[1] ?? u})?`,
      'session.delete': `${c}.session_delete(${key})?`,
      'session.regenerate': `${c}.session_regenerate()?`,
      'session.destroy': `${c}.session_destroy()?`,
      'session.authAge': `${c}.session_auth_age()?`,
    }
    const call = calls[`${which}.${m}`]
    if (!call)
      this.fail(callee.property, `\`ctx.${which}.${m}()\` is not portable to the Rust runtime.`)
    return call
  }

  /** `await ctx.kvs.<name>.get(k)`, `ctx.dbs.<name>.query(sql, params)`…: a call on a named store, or undefined. */
  private namedStoreCall(call: Node, scope: Scope): string | undefined {
    const callee = unwrapTs(call.callee)
    if (callee.computed) return undefined
    const store = unwrapTs(callee.object)
    if (store.type !== 'MemberExpression' || store.computed) return undefined
    const group = unwrapTs(store.object)
    if (group.type !== 'MemberExpression' || group.computed) return undefined
    const kind: unknown = group.property.name
    if (kind !== 'kvs' && kind !== 'dbs') return undefined
    const root = unwrapTs(group.object)
    const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
    if (b?.kind !== 'ctx') return undefined
    const method = String(callee.property.name)
    if (kind === 'dbs' && method === 'transaction')
      this.fail(callee.property, TRANSACTION_NOT_PORTABLE)
    const arity = NAMED_STORE_METHODS[kind].get(method)
    if (arity === undefined)
      this.fail(
        callee.property,
        `\`ctx.${kind}.<name>.${method}()\` is not part of the portable storage API.`,
      )
    const a = this.args(call, scope)
    const defaults =
      kind === 'dbs' && method !== 'batch'
        ? ['fyrqo::Value::Undefined', 'fyrqo::Value::array(Vec::new())']
        : []
    const args = Array.from(
      { length: arity },
      (_, i) => `&${a[i] ?? defaults[i] ?? 'fyrqo::Value::Undefined'}`,
    )
    return `${b.rust}.${kind}(${rustStr(store.property.name)})?.${method}(${args.join(', ')}).await?`
  }

  /** `ctx.…` chains in loaders, actions and endpoints. */
  private ctxMember(e: Node, scope: Scope): string | undefined {
    const path: string[] = []
    let o = e
    while (o.type === 'MemberExpression' && !o.computed) {
      path.unshift(o.property.name)
      o = unwrapTs(o.object)
    }
    if (o.type !== 'Identifier') return undefined
    const b = scope.get(o.name)
    if (b?.kind !== 'ctx') return undefined
    const c = b.rust
    const [a, k] = path
    if (a === 'platform' && k === 'env' && path.length === 3) {
      const name = path[2] as string
      const kind = this.ctx.bindings?.[name]
      // Vars, secrets and names that are no binding: environment values (text, a JSON var's data, or undefined).
      if (!kind || kind === 'var' || kind === 'secret')
        return `${c}.platform.env_var(${rustStr(name)})`
      return this.fail(e, notPortableBinding(name, kind))
    }
    // Two names and no more: `ctx.locals.user.name` reads `name` of what this gives (`member` does), it was
    // the whole user.
    const field = path.length === 2 ? k : undefined
    if (a === 'params' && field)
      return `fyrqo::Value::from(${c}.param(${rustStr(field)}).map(str::to_string))`
    if (a === 'search' && field) return `${c}.search().get(${rustStr(field)})`
    if (a === 'locals' && field) return `${c}.local(${rustStr(field)})`
    if (a === 'nonce' && path.length === 1) return `${c}.nonce()`
    if (a === 'requestId' && path.length === 1) return `fyrqo::Value::str(${c}.request_id())`
    if (a === 'route' && path.length === 1) return `${c}.route_value()`
    if (a === 'route' && field === 'id') return `${c}.route_value().get("id")`
    if (a === 'job' && field) return `${c}.to_value().get("job").read(${rustStr(field)})?`
    if (a === 'session' && field === 'id') return `${c}.session_id()?`
    if (a === 'session' && field === 'isNew') return `${c}.session_is_new()?`
    if (a === 'request' && field === 'method') return `fyrqo::Value::str(${c}.method.as_str())`
    if (a === 'request' && field === 'url') return `fyrqo::Value::str(${c}.url.href())`
    if (a === 'db' && field === 'dialect') return `${c}.db_dialect()?`
    if (a === 'dbs' && k && path[2] === 'dialect' && path.length === 3)
      return `${c}.dbs(${rustStr(k)})?.dialect()`
    if (a === 'url' && path.length < 3)
      return k ? `${c}.url.get(${rustStr(k)})` : `${c}.url.to_value()`
    if (path.length === 1 && a) {
      if (CTX_OPAQUE.has(a))
        this.fail(
          e,
          `Read \`ctx.${a}\` directly on ctx. Await asynchronous operations at the call site.`,
        )
      return `${c}.to_value().get(${rustStr(a)})`
    }
    return undefined
  }

  /** The members of what `node` gives, when Fyrqo gives it and the Rust runtime has fewer of them. */
  private shapeOf(node: Node, scope: Scope): Shape | undefined {
    return shapeAt(node, scope, (e) => this.shapeOfAwaited(e, scope))
  }

  /** A D1 result, or what R2 knows of an object: `await platform.env.DB.prepare(sql).bind(…).run()`. */
  private shapeOfAwaited(e: Node, scope: Scope): Shape | undefined {
    if (e.type !== 'AwaitExpression') return undefined
    let method: string | undefined
    let on = unwrapChain(e.argument)
    while (on.type === 'CallExpression') {
      const callee = unwrapChain(on.callee)
      if (callee.type !== 'MemberExpression') return undefined
      method ??= memberName(callee)
      on = unwrapChain(callee.object)
    }
    const result = method !== undefined && Object.hasOwn(BINDING_RESULTS, method)
    return result && this.envBinding(on, scope) ? BINDING_RESULTS[method ?? ''] : undefined
  }

  /** Stops the build on a member the Rust runtime does not have of a value Fyrqo gives. */
  private checkMember(e: Node, scope: Scope): void {
    const shape = this.shapeOf(e.object, scope)
    if (!shape) return
    const name = memberName(e)
    if (name === undefined && shape.refuse)
      this.fail(
        e.property,
        'Read this value by the name of its member: a computed one is not portable.',
      )
    if (name === undefined) return
    // `app.kv.get(k)` never gets here: it is `ctx.kv.get(k)` by now.
    const why =
      fieldIn(shape, name) === undefined ? refusal(shape, name, this.ctx) : notCopied(name)
    if (why !== undefined) this.fail(e, why)
  }

  /** `conn.id`, `conn.data`, `conn.locals`, `conn.url.pathname`. */
  private connMember(e: Node, scope: Scope): string | undefined {
    const obj = unwrapTs(e.object)
    if (e.computed) return undefined
    const prop = e.property.name as string
    if (obj.type === 'Identifier') {
      const b = scope.get(obj.name)
      if (b?.kind !== 'conn') return undefined
      if (prop === 'id' || prop === 'data' || prop === 'locals') return `${b.rust}.${prop}()`
      if (prop === 'url') return `${b.rust}.url_value()`
      this.fail(e, `\`conn.${prop}\` is not part of the portable connection API.`)
    }
    return undefined
  }

  /** `conn.emit/join/leave/broadcast/set/presence(…)`, `conn.to(room).emit(…)`, `conn.url.searchParams.get(k)`. */
  private connCall(e: Node, callee: Node, scope: Scope): string | undefined {
    const method = callee.property.name as string
    const obj = unwrapTs(callee.object)
    const args = (): string[] => this.args(e, scope)
    const u = 'fyrqo::Value::Undefined'
    if (obj.type === 'Identifier') {
      const b = scope.get(obj.name)
      if (b?.kind !== 'conn') return undefined
      const a = args()
      switch (method) {
        case 'emit':
        case 'broadcast':
          return `{ ${b.rust}.${method}(&${a[0] ?? u}, &${a[1] ?? 'fyrqo::Value::Null'}); fyrqo::Value::Undefined }`
        case 'join':
        case 'leave':
        case 'set':
          return `{ ${b.rust}.${method}(&${a[0] ?? u}); fyrqo::Value::Undefined }`
        case 'presence':
          return `${b.rust}.presence(&${a[0] ?? u})`
      }
      this.fail(callee, `\`conn.${method}()\` is not part of the portable connection API.`)
    }
    // conn.to(room).emit(event, data)
    if (obj.type === 'CallExpression' && method === 'emit') {
      const inner = unwrapTs(obj.callee)
      if (inner.type === 'MemberExpression' && !inner.computed && inner.property.name === 'to') {
        const root = unwrapTs(inner.object)
        const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
        if (b?.kind === 'conn') {
          const room = this.args(obj, scope)[0] ?? u
          const a = args()
          return `{ ${b.rust}.to(&${room}).emit(&${a[0] ?? u}, &${a[1] ?? 'fyrqo::Value::Null'}); fyrqo::Value::Undefined }`
        }
      }
    }
    // conn.url.searchParams.get(name)
    if (
      method === 'get' &&
      obj.type === 'MemberExpression' &&
      !obj.computed &&
      obj.property.name === 'searchParams'
    ) {
      const url = unwrapTs(obj.object)
      if (url.type === 'MemberExpression' && !url.computed && url.property.name === 'url') {
        const root = unwrapTs(url.object)
        const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
        if (b?.kind === 'conn') return `${b.rust}.query(&${args()[0] ?? u})`
      }
    }
    return undefined
  }

  private member(e: Node, scope: Scope): string {
    const stored = storeMember(this, e, scope)
    if (stored !== undefined) return stored
    this.notAsObject(e.object, scope)
    this.checkMember(e, scope)
    responseMember(this, e, scope)
    const ctx = this.ctxMember(e, scope)
    if (ctx) return ctx
    const conn = this.connMember(e, scope)
    if (conn) return conn
    const obj = unwrapTs(e.object)
    if (!e.computed) {
      const prop = e.property.name as string
      // `process.env.NAME`: the host's on the TS runtime; `process.env.NODE_ENV` never gets here (inlined).
      if (
        obj.type === 'MemberExpression' &&
        !obj.computed &&
        obj.property.name === 'env' &&
        unwrapTs(obj.object).type === 'Identifier' &&
        unwrapTs(obj.object).name === 'process' &&
        !scope.get('process')
      )
        this.fail(
          e,
          `\`process.env.${prop}\` is not portable: read a server variable as \`ctx.platform.env.${prop}\`, which is the host's environment on the TS runtime too.`,
        )
      if (obj.type === 'Identifier') {
        const b = scope.get(obj.name)
        if (b?.kind === 'signal' && prop === 'value') return `${b.rust}.clone()`
        if (b?.kind === 'preference' && prop === 'value') {
          this.page(e, obj.name)
          return `r.preference(${rustStr(b.name)})`
        }
        if (b?.kind === 'response')
          this.fail(e, 'Only `response.headers.set(name, value)` is portable on a response.')
        if (!b && obj.name === 'Math') {
          if (prop === 'PI') return 'fyrqo::Value::Number(std::f64::consts::PI)'
          if (prop === 'E') return 'fyrqo::Value::Number(std::f64::consts::E)'
        }
        if (!b && obj.name === 'Number') {
          if (prop === 'MAX_SAFE_INTEGER') return 'fyrqo::Value::Number(9007199254740991.0)'
          if (prop === 'MIN_SAFE_INTEGER') return 'fyrqo::Value::Number(-9007199254740991.0)'
          if (prop === 'EPSILON') return 'fyrqo::Value::Number(f64::EPSILON)'
        }
      }
      const why = inherited(prop)
      if (why) this.fail(e.property, why)
      return this.read(this.link(obj, e.optional, scope, e), prop)
    }
    const why = inherited(memberName(e) ?? '')
    if (why) this.fail(e.property, why)
    const on = this.link(obj, e.optional, scope, e)
    const key = this.expr(e.property, scope)
    return on.known ? `${on.code}.index(&${key})` : `${on.code}.read_at(&${key})?`
  }

  private args(e: Node, scope: Scope): string[] {
    return e.arguments.map((a: Node) => {
      if (a.type === 'SpreadElement')
        this.fail(a, 'Spread arguments are not portable: pass each one, `f(xs[0], xs[1])`.')
      return this.expr(a, scope)
    })
  }

  /** A call of an endpoint of a crate with the request it answers: `item$request(ctx, id)`. */
  private endpointCall(e: Node, wrapper: string | undefined, scope: Scope): string {
    const [first, ...rest] = e.arguments
    const holder = scope.get(first?.name)
    if (holder?.kind !== 'ctx') return this.fail(e, `\`${e.callee.name}\` takes the \`ctx\` first.`)
    const args = this.args({ ...e, arguments: rest }, scope)
    const call = `fyrqo::endpoint::call(${wrapper}, &${holder.rust}, &[${args.join(', ')}])`
    return `${this.settled(e, call)}?`
  }

  /** A call of a function of the app, as the `Result` it gives: a value, or how it ended (`fyrqo::answers::Exit`). */
  private ownCall(e: Node, fn: Extract<Binding, { kind: 'fn' }>, scope: Scope): string {
    this.ctx.uses.add(fn.path)
    this.calls = true
    const args = this.args(e, scope)
    while (args.length < fn.params) args.push(U)
    const call = `${fn.boxed ? boxedName(fn.path) : fn.path}(${args.join(', ')})`
    return fn.async ? this.settled(e, call) : call
  }

  private call(e: Node, scope: Scope): string {
    const callee = unwrapTs(e.callee)
    // `f?.()` asks whether `f` is a function: every one portable code can call exists, and a method of a value
    // that is not a string or an array has no Rust equivalent to look for.
    if (e.optional === true)
      this.fail(
        e,
        '`?.()` is not portable: call the function directly, or check the value it belongs to (`value?.method()`).',
      )
    const stored = storeCall(this, e, scope)
    if (stored !== undefined) return stored
    // Plain function calls.
    if (callee.type === 'Identifier') {
      const name = callee.name as string
      const b = scope.get(name)
      if (b?.kind === 'fn') return `${this.ownCall(e, b, scope)}?`
      if (b?.kind === 'rust') {
        this.ctx.uses.add(b.path)
        if (b.path.endsWith(REQUEST)) return this.endpointCall(e, b.wrapper, scope)
        const args = this.args(e, scope)
        if (b.wrapper)
          return `${this.settled(e, `fyrqo::bridge::call_export(${b.wrapper}, &[${args.join(', ')}])`)}?`
        return `fyrqo::Value::from_serde(&${b.path}(${args.map((a) => `fyrqo::bridge::arg(&${a})?`).join(', ')}))`
      }
      if (b?.kind === 'builtin') return this.builtinCall(b.name, e, scope)
      if (b?.kind === 'accessor' && e.arguments.length === 0) return `${b.rust}.clone()`
      if (b?.kind === 'component')
        this.fail(e, 'Call components with JSX (`<Name />`), not as functions.')
      if (b?.kind === 'resolve')
        this.fail(e, '`resolve(ctx)` must be awaited: `await resolve(ctx)`.')
      if (b?.kind === 'npm') this.fail(e, foreign(name, b))
      if (b) this.fail(e, `\`${name}\` can't be called here. ${HINT.closure}`)
      return this.globalCall(name, e, scope)
    }
    if (callee.type === 'MemberExpression' && !callee.computed) {
      const connCall = this.connCall(e, callee, scope)
      if (connCall) return connCall
      const fetched = responseCall(this, e, scope)
      if (fetched) return fetched
      const stateCall = this.cookieOrSessionCall(e, callee, scope)
      if (stateCall) return stateCall
      const method = callee.property.name as string
      const obj = unwrapTs(callee.object)
      // `ctx.audit(event, details)`: a statement, `undefined` as a value.
      const holder = obj.type === 'Identifier' ? scope.get(obj.name) : undefined
      if (method === 'defer' && holder?.kind === 'ctx') return this.deferCall(e, holder.rust, scope)
      if (method === 'audit' && holder?.kind === 'ctx') {
        const c = holder.rust
        const [event, details] = this.args(e, scope)
        return `{ ${c}.audit(&${event ?? 'fyrqo::Value::Undefined'}.to_js_string(), ${details ?? 'fyrqo::Value::Undefined'}); fyrqo::Value::Undefined }`
      }
      if (obj.type === 'Identifier' && !scope.get(obj.name)) {
        const g = this.staticCall(obj.name, method, e, scope)
        if (g) return g
      }
      // ctx.url.searchParams.get(k), and of a URL in a variable: `null` when missing, which `=== null` and JSON see.
      if (
        method === 'get' &&
        obj.type === 'MemberExpression' &&
        !obj.computed &&
        obj.property.name === 'searchParams'
      ) {
        this.arity(e, 1, 'searchParams.get()')
        const u = unwrapTs(obj.object)
        const root =
          u.type === 'MemberExpression' && !u.computed && u.property.name === 'url'
            ? unwrapTs(u.object)
            : undefined
        const b = root?.type === 'Identifier' ? scope.get(root.name) : undefined
        const name = this.args(e, scope)[0] ?? U
        return b?.kind === 'ctx'
          ? `${b.rust}.query(&${name}.to_js_string()).map_or(fyrqo::Value::Null, fyrqo::Value::from)`
          : `fyrqo::url::search_param_of(&${this.link(u, obj.optional, scope, obj).code}, &${name})?`
      }
      // ctx.request.headers.get(k)
      if (
        method === 'get' &&
        obj.type === 'MemberExpression' &&
        !obj.computed &&
        obj.property.name === 'headers'
      ) {
        const base = unwrapTs(obj.object)
        if (
          base.type === 'MemberExpression' &&
          !base.computed &&
          base.property.name === 'request'
        ) {
          const root = unwrapTs(base.object)
          const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
          if (b?.kind === 'ctx')
            return `${b.rust}.header_value(&${this.args(e, scope)[0]}.to_js_string()).unwrap_or(fyrqo::Value::Null)`
        }
      }
      if (
        method === 'toISOString' &&
        obj.type === 'NewExpression' &&
        unwrapTs(obj.callee).type === 'Identifier' &&
        unwrapTs(obj.callee).name === 'Date'
      )
        return this.isoDate(obj, e, scope)
      const portable = methodOf(method)
      if (portable) return this.methodCall(e, callee, portable, scope)
      if (method === 'get') return this.formGet(e, callee, scope)
      const instead = PROMISE_METHODS.get(method)
      if (instead) this.waits(obj)
      // Report a non-portable receiver (a regex, an npm value...) before the method.
      this.expr(obj, scope)
      if (instead) this.fail(callee.property, `\`.${method}()\` is not portable: ${instead}`)
      if (method === 'text') this.fail(callee.property, HINT.text)
      if (method === 'arrayBuffer' || method === 'bytes' || method === 'stream')
        this.fail(
          callee.property,
          `\`.${method}()\` is not portable: a body or an uploaded file is read as text in portable code (\`await file.text()\`). Read bytes in a \`rust:\` function.`,
        )
      return this.fail(callee.property, notPortableMethod(method))
    }
    return this.fail(e, HINT.unnamed)
  }

  /**
   * `split('')` gives the UTF-16 units of a string: an emoji, or any character outside the Basic Multilingual
   * Plane, in two halves a Rust string can't hold, so joining them back would not give the text.
   */
  private emptySeparator(sep: Node | undefined): void {
    const value = sep && literal(sep)
    if (sep && value?.value === '')
      this.fail(
        sep,
        "`split('')` cuts a character outside the Basic Multilingual Plane (an emoji, for one) into two halves, which a Rust string can't hold. Split into characters with `[...text]`, which both runtimes read by code point.",
      )
  }

  /**
   * `new Date(value).toISOString()`: a number is a time, and a string is read in the ECMAScript date-time format
   * (`fyrqo::js::date_iso`); an Invalid Date throws a RangeError, as in JavaScript. A literal the Rust build would
   * not read as JavaScript does stops the build here.
   */
  private isoDate(date: Node, call: Node, scope: Scope): string {
    this.arity(call, 0, '.toISOString()')
    if (date.arguments.length === 0) return 'fyrqo::js::iso_now()'
    if (date.arguments.length > 1)
      this.fail(
        date.arguments[1],
        '`new Date()` takes one argument in portable code: `new Date(year, month, …)` is local time, which the Rust runtime does not know. Pass a number of milliseconds or an ISO date (`2026-12-12T09:45:30Z`).',
      )
    const arg: Node = date.arguments[0]
    const value = literal(arg)
    if (value && typeof value.value === 'string') {
      const text = value.value
      const read = readIsoDate(text)
      if (read.kind === 'local')
        this.fail(
          arg,
          `\`new Date('${text}')\` has no offset, so JavaScript reads it in the server's local time zone, which the Rust runtime does not know: add \`Z\` for UTC or an offset such as \`+05:30\`.`,
        )
      if (read.kind === 'format')
        this.fail(
          arg,
          `\`new Date('${text}')\`: portable code reads the ECMAScript date-time string format (\`2026-12-12\`, \`2026-12-12T09:45:30.000Z\`, \`2026-12-12T15:15:30+05:30\`); JavaScript engines read other text each their own way.`,
        )
      if (Number.isNaN(read.time))
        this.fail(
          arg,
          `\`new Date('${text}')\` is an Invalid Date: \`toISOString()\` throws a RangeError.`,
        )
    }
    return `fyrqo::js::date_iso(&${this.expr(arg, scope)})?`
  }

  private staticCall(obj: string, method: string, e: Node, scope: Scope): string | undefined {
    const name = `${obj}.${method}()`
    const a = (max: number): string[] => {
      this.arity(e, max, name)
      return this.args(e, scope)
    }
    if (obj === 'Math') {
      const m = Object.hasOwn(MATH, method) ? MATH[method] : undefined
      if (m) return `fyrqo::js::math::${m}(&${a(1)[0] ?? U})`
      if (method === 'min' || method === 'max')
        return `fyrqo::js::math::${method}(&[${a(Number.POSITIVE_INFINITY).join(', ')}])`
      if (method === 'pow') {
        const [x, y] = a(2)
        return `fyrqo::js::math::pow(&${x ?? U}, &${y ?? U})`
      }
      if (method === 'random')
        this.fail(e, '`Math.random()` is not portable (results would differ between runtimes).')
    }
    if (obj === 'Number' && method === 'isInteger')
      return `fyrqo::Value::Bool(fyrqo::js::is_integer(&${a(1)[0] ?? U}))`
    if (obj === 'Number' && method === 'parseFloat')
      return `fyrqo::js::parse_float(&${a(1)[0] ?? U})`
    if (obj === 'Number' && method === 'parseInt') return this.parseInt(a(2))
    if (obj === 'Array' && method === 'isArray')
      return `fyrqo::Value::Bool(fyrqo::js::is_array(&${a(1)[0] ?? U}))`
    if (obj === 'Object' && (method === 'keys' || method === 'values' || method === 'entries')) {
      const [value = U] = a(1)
      const of: Node | undefined = e.arguments[0]
      this.notAsObject(of, scope)
      const known = of && knownOf(of, scope)
      // What the check gives is borrowed.
      const object = known ? value : `fyrqo::js::object(&${value})?`
      if (method !== 'entries') return `${object}.${method}()`
      return `fyrqo::js::object_entries(${known ? '&' : ''}${object})`
    }
    if (obj === 'JSON' && method === 'stringify')
      return `${a(1)[0] ?? U}.to_json().map_or(fyrqo::Value::Undefined, fyrqo::Value::str)`
    if (obj === 'JSON' && method === 'parse')
      return `fyrqo::js::json_parse(&${a(1)[0] ?? U}.to_js_string())?`
    if (obj === 'Date' && method === 'now') {
      a(0)
      return 'fyrqo::js::date_now()'
    }
    if (obj === 'performance' && method === 'now') {
      a(0)
      return 'fyrqo::js::performance_now()'
    }
    if (obj === 'Date' || obj === 'performance')
      this.fail(e, `\`${obj}.${method}()\` is not portable. ${HINT.date}`)
    if (obj === 'console') return `{ ${logged(this, e, scope, originIn(scope))} ${U} }`
    const lacking = `${obj}.${method}`
    if (hasInstead(lacking)) this.fail(e, instead(`\`${name}\` is not portable`, lacking))
    return undefined
  }

  /** `parseInt(s)` / `parseInt(s, radix)`. */
  private parseInt(a: string[]): string {
    return a[1]
      ? `fyrqo::js::parse_int_radix(&${a[0] ?? U}, &${a[1]})`
      : `fyrqo::js::parse_int(&${a[0] ?? U})`
  }

  private globalCall(name: string, e: Node, scope: Scope): string {
    const max: Record<string, number> = {
      Number: 1,
      String: 1,
      Boolean: 1,
      parseInt: 2,
      parseFloat: 1,
      encodeURIComponent: 1,
    }
    const limit = Object.hasOwn(max, name) ? max[name] : undefined
    if (limit !== undefined) this.arity(e, limit, `${name}()`)
    const a = this.args(e, scope)
    switch (name) {
      case 'Number':
        return `fyrqo::js::number(&${a[0] ?? 'fyrqo::Value::Number(0.0)'})`
      case 'String':
        return `fyrqo::js::string(&${a[0] ? this.expr(e.arguments[0], scope) : 'fyrqo::Value::str("")'})`
      case 'Boolean':
        return `fyrqo::js::boolean(&${a[0] ?? U})`
      case 'parseInt':
        return this.parseInt(a)
      case 'parseFloat':
        return `fyrqo::js::parse_float(&${a[0] ?? U})`
      case 'encodeURIComponent':
        return `fyrqo::Value::str(fyrqo::router::encode_uri_component(&${a[0] ?? U}.to_js_string()))`
      case 'setTimeout':
      case 'setInterval':
        return this.fail(
          e,
          `\`${name}\` is not portable: wait with \`await sleep(ms)\` from \`fyrqo/server\`, or do the work in a \`rust:\` function.`,
        )
      case 'fetch':
        return this.fail(e, HINT.fetch)
      default:
        return this.fail(e, `\`${name}()\` is not available in portable code. ${HINT.npm}`)
    }
  }

  /** Lets the answers in `node` be values: its value leaves the function, which counts as throwing it does. */
  keep(node: Node): void {
    for (const e of outcomes(node)) this.kept.add(e)
  }

  /** The value of the variable `id`: an answer in it is kept when the function returns or throws that variable. */
  private held(id: Node, value: Node): void {
    if (id.type === 'Identifier' && this.leaving?.has(id.name) && this.answersByReturn())
      this.keep(value)
  }

  /** Whether an answer returned here ends the callers. A callback and a function of a store give them a value. */
  private answersByReturn(): boolean {
    return !this.fn.store && this.fn.ret.every((r) => r.kind !== 'label')
  }

  /**
   * The `fyrqo::Error` of `error(…)`, `notFound(…)`, `redirect(…)` or `new Error(…)`: what throwing it gives, and
   * what `fyrqo::answers::caught` makes a value of. `undefined` for any other expression.
   */
  private errorOf(e: Node, scope: Scope): string | undefined {
    const callee =
      e.type === 'CallExpression' || e.type === 'NewExpression' ? unwrapTs(e.callee) : undefined
    if (callee?.type !== 'Identifier') return undefined
    // The text of an argument that may be left out: `or`, the default of the function, stands in for `undefined`.
    const text = (args: string[], i: number, or: string): string => {
      if (args[i] === undefined) return `"${or}"`
      return knownOf(e.arguments[i], scope)
        ? `${args[i]}.to_js_string()`
        : `fyrqo::js::text_or(&${args[i]}, "${or}")`
    }
    if (e.type === 'NewExpression')
      return callee.name === 'Error'
        ? `fyrqo::other(${text(this.args(e, scope), 0, '')})`
        : undefined
    const b = scope.get(callee.name)
    if (b?.kind !== 'builtin' || !ANSWERS.has(b.name)) return undefined
    if (b.name === 'redirect') return `fyrqo::redirect(${this.redirectTo(e, scope)})`
    const args = this.args(e, scope)
    if (b.name === 'notFound') return `fyrqo::error(404, ${text(args, 0, 'Not found')})`
    return `fyrqo::error(fyrqo::js::status(&${args[0] ?? U}), ${text(args, 1, 'Error')})`
  }

  /** The arguments of `redirect(location, status)`, whose status is the usual one for `undefined` as well. */
  private redirectTo(e: Node, scope: Scope): string {
    const [to, status] = this.args(e, scope)
    const usual = 'fyrqo::defaults::REDIRECT_STATUS as u16'
    return `&${to ?? U}.to_js_string(), ${status ? `fyrqo::js::status_or(&${status}, ${usual})` : usual}`
  }

  private builtinCall(name: string, e: Node, scope: Scope): string {
    const a = (): string[] => this.args(e, scope)
    if (REACTIVE.has(name)) {
      if (!this.fn.island) this.fail(e, `\`${name}()\` only belongs in islands.`)
      if (name === 'signal') return a()[0] ?? 'fyrqo::Value::Undefined'
      const f = unwrapTs(e.arguments[0])
      if (!isFn(f)) this.fail(e, '`computed()` needs a function.')
      return this.fnBodyValue(f, scope, [])
    }
    if (IGNORED_CALLS.has(name))
      return this.fn.store || name === 'batch' || name === 'untrack'
        ? this.storeInline(e, name, scope)
        : 'fyrqo::Value::Undefined'
    if (name.startsWith('i18n.')) return this.i18nCall(name.slice(5), e, scope)
    if (name.startsWith('fmt.')) {
      const f = name.slice(4)
      if (!['number', 'plural', 'date', 'toTime', 'bytes'].includes(f))
        this.fail(e, `\`${f}\` is not in fyrqo/fmt.`)
      return `fyrqo::fmt::${f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}(&[${a().join(', ')}])?`
    }
    switch (name) {
      case 'error':
      case 'notFound':
      case 'redirect':
        if (!this.kept.has(e))
          this.fail(
            e,
            `\`${name}()\` must be thrown${this.fn.store ? '' : ' or returned'}: \`throw ${name}(…)\`.`,
          )
        return `fyrqo::answers::caught(${this.errorOf(e, scope)})`
      case 'defer':
        return this.defer(e, scope)
      case 'sleep': {
        const args = a()
        return `${this.settled(e, `fyrqo::js::sleep(&${args[0] ?? U}, ${args[1] ?? U})`)}?`
      }
      case 'json':
        return this.fail(e, '`json()` is only portable as the return value of an endpoint.')
      case 'useStore':
        return this.fail(
          e,
          'Keep the store in a `const`: `const cart = useStore(def)`, then `cart.field.value`.',
        )
      case 'defineStore':
        return this.fail(
          e,
          'A store is portable as a module constant: `export const cart = defineStore(…)`.',
        )
      case 'href': {
        const args = a()
        return `fyrqo::Value::str(fyrqo::router::href(&${args[0] ?? 'fyrqo::Value::Undefined'}, &${args[1] ?? 'fyrqo::Value::Undefined'}, &${args[2] ?? 'fyrqo::Value::Undefined'})?)`
      }
      case 'revalidatePath':
      case 'revalidateTag':
      case 'sign':
      case 'verifyWebhook':
      case 'fetchPublic':
        return this.fail(e, `\`${name}()\` must be awaited: \`await ${name}(…)\`.`)
      default:
        return this.fail(e, `\`${name}\` is not portable.`)
    }
  }

  /** The page's locale for `fyrqo/i18n` (`r.i18n()`): only while rendering. */
  private page(e: Node, name: string): string {
    if (!this.fn.render)
      this.fail(
        e,
        `\`${name}\` reads the page's locale and preferences: use it in components (loaders and endpoints have \`ctx.locale\`).`,
      )
    return 'r.i18n()'
  }

  /** Compiled `fyrqo/i18n` calls (`m`, `t` and `l` come from the compiler's message extraction). */
  private i18nCall(f: string, e: Node, scope: Scope): string {
    const args = e.arguments as Node[]
    const lit = (n: Node | undefined, type: 'number' | 'string'): string | undefined => {
      const v = n ? unwrapTs(n) : undefined
      if (!v || (v.type === 'Identifier' && v.name === 'undefined')) return undefined
      if (v.type !== 'Literal' || typeof v.value !== type)
        return this.fail(v, `\`${f}()\` takes a ${type} literal here (added by the compiler).`)
      return type === 'number' ? `${v.value}u32` : rustStr(v.value)
    }
    const value = (n: Node | undefined): string =>
      n ? this.expr(n, scope) : 'fyrqo::Value::Undefined'
    switch (f) {
      case 'm':
        return this.message(e, scope)
      case 't':
        return `fyrqo::i18n::t(${this.page(e, f)}, ${lit(args[0], 'number')}, ${lit(args[1], 'string')}, &${value(args[2])})`
      case 'resolveMessage':
        return `fyrqo::i18n::resolve_message(${args[1] ? 'None' : this.page(e, f)}, &${value(args[0])}, &${value(args[1])})`
      case 'plural': {
        const id = lit(args[2], 'number')
        const lang = lit(args[3], 'string')
        return `fyrqo::i18n::plural(${this.page(e, f)}, &${value(args[0])}, &${value(args[1])}, ${id ? `Some(${id})` : 'None'}, ${lang ? `Some(${lang})` : 'None'}, &${value(args[4])})`
      }
      case 'select':
        return `fyrqo::i18n::select(&${value(args[0])}, &${value(args[1])})`
      case 'l':
        return `fyrqo::i18n::l(${this.page(e, f)}, &${value(args[0])}, &${value(args[1])})`
      case 'formatLocale':
        return `fyrqo::i18n::format_locale(${this.page(e, f)}, &${value(args[0])})`
      case 'localesFor':
        return `fyrqo::i18n::locales_for(${this.page(e, f)}, &${value(args[0])})`
      case 'localeRoute':
        return `fyrqo::i18n::locale_route(${this.page(e, f)}, &${value(args[0])})`
      case 'locale':
        return `fyrqo::i18n::locale(${this.page(e, f)})`
      case 'message':
        // Compiled away where messages are extracted: this file is none of those.
        return this.fail(
          e,
          '`message()` is found in .tsx files and in those `i18n.scripts` names. Add this file there.',
        )
      default:
        return this.fail(e, `\`${f}()\` from fyrqo/i18n runs in the browser only.`)
    }
  }

  /**
   * `m(id, src, slots, tags)`: the message's tokens in the page's locale, walked here so each tag
   * renders inline (a tag may hold components, which are awaited).
   */
  private message(e: Node, scope: Scope): string {
    const [idNode, srcNode, slotsNode, tagsNode] = e.arguments as (Node | undefined)[]
    const id = idNode && unwrapTs(idNode)
    const src = srcNode && unwrapTs(srcNode)
    if (id?.type !== 'Literal' || typeof id.value !== 'number' || src?.type !== 'Literal')
      return this.fail(e, '`m()` takes the id and source the compiler adds.')
    const page = this.page(e, 'm')
    const slots = slotsNode ? this.expr(slotsNode, scope) : 'fyrqo::Value::Undefined'
    const tags = tagsNode ? unwrapTs(tagsNode) : undefined
    if (
      tags &&
      tags.type !== 'ArrayExpression' &&
      !(tags.type === 'Identifier' && tags.name === 'undefined')
    )
      this.fail(tags, '`m()` takes its tags as an array of functions.')
    const [sl, p, i, c] = [this.uid('__sl'), this.uid('__p'), this.uid('__i'), this.uid('__c')]
    let arms = ''
    for (const [k, el] of ((tags?.elements ?? []) as Node[]).entries()) {
      const f = unwrapTs(el)
      if (!isFn(f)) this.fail(el, 'A message tag is a function: `(children) => <b>{children}</b>`.')
      const inner = scope.child()
      const bind = this.bindPattern(f.params[0], `${c}.clone()`, inner)
      arms += `${k} => { ${bind} ${this.fnBodyValue(f, inner, [])} } `
    }
    const T = 'fyrqo::i18n::Token'
    return `{ let ${sl} = ${slots}; let mut ${p} = fyrqo::i18n::Parts::default(); for __tk in fyrqo::i18n::message(${page}, ${id.value}u32, ${rustStr(src.value)}) { match __tk { ${T}::Text(s) => ${p}.text(&s), ${T}::Slot(s) => ${p}.push(${sl}.get(&s)), ${T}::Open => ${p}.open(), ${T}::Tag(${i}, close) => { #[allow(unused_variables)] let ${c} = if close { ${p}.close() } else { fyrqo::Value::Undefined }; #[allow(clippy::match_single_binding)] let v = match ${i} { ${arms}_ => fyrqo::Value::Undefined }; ${p}.push(v); } } } ${p}.finish() }`
  }

  /** `defer(load())`: the page streams without waiting for it. */
  private defer(e: Node, scope: Scope): string {
    const inner = e.arguments[0]
    if (!inner) this.fail(e, '`defer()` needs a value.')
    if (!this.fn.async) this.fail(e, '`defer()` is only portable in async code (loaders).')
    this.waits(inner)
    const body = this.expr(inner, scope)
    return `{ ${this.captures([inner], scope)} fyrqo::js::defer_value(async move { Ok::<fyrqo::Value, fyrqo::Error>(${body}) }) }`
  }

  private binary(e: Node, scope: Scope): string {
    if (e.operator === 'in' || e.operator === 'instanceof')
      this.fail(e, instead(`The \`${e.operator}\` operator is not portable`, e.operator))
    const plus = e.operator === '+'
    const l = plus ? this.expr(e.left, scope) : this.expr(e.left, scope)
    const r = plus ? this.expr(e.right, scope) : this.expr(e.right, scope)
    const ops: Record<string, string> = {
      '+': 'add',
      '-': 'sub',
      '*': 'mul',
      '/': 'div',
      '%': 'rem',
    }
    const op = ops[e.operator as string]
    if (op) return `fyrqo::js::${op}(&${l}, &${r})`
    switch (e.operator) {
      case '===':
        return `fyrqo::Value::Bool(fyrqo::js::strict_eq(&${l}, &${r}))`
      case '!==':
        return `fyrqo::Value::Bool(!fyrqo::js::strict_eq(&${l}, &${r}))`
      case '==':
        return `fyrqo::Value::Bool(fyrqo::js::loose_eq(&${l}, &${r}))`
      case '!=':
        return `fyrqo::Value::Bool(!fyrqo::js::loose_eq(&${l}, &${r}))`
      case '<':
        return `fyrqo::Value::Bool(fyrqo::js::lt(&${l}, &${r}))`
      case '>':
        return `fyrqo::Value::Bool(fyrqo::js::gt(&${l}, &${r}))`
      case '<=':
        return `fyrqo::Value::Bool(fyrqo::js::le(&${l}, &${r}))`
      case '>=':
        return `fyrqo::Value::Bool(fyrqo::js::ge(&${l}, &${r}))`
      case '**':
        return `fyrqo::js::math::pow(&${l}, &${r})`
      default:
        return this.fail(e, `The \`${e.operator}\` operator is not portable.`)
    }
  }

  private unary(e: Node, scope: Scope): string {
    if (e.operator === 'delete') this.fail(e, instead('`delete` is not portable', 'delete'))
    if (e.operator === 'typeof') {
      const arg = unwrapTs(e.argument)
      if (arg.type === 'Identifier' && !scope.get(arg.name) && arg.name !== 'undefined') {
        // `typeof window !== 'undefined'`: browser globals don't exist on the server.
        if (notOnServers(arg.name)) return 'fyrqo::Value::str("undefined")'
        this.fail(
          arg,
          `\`typeof ${arg.name}\` is not portable: servers that run JavaScript have \`${arg.name}\`, and the Rust server does not. To find a browser, ask for \`typeof window\`.`,
        )
      }
      return `fyrqo::Value::str(${this.expr(arg, scope)}.type_of())`
    }
    const v = this.expr(e.argument, scope)
    switch (e.operator) {
      case '!':
        return `fyrqo::js::not(&${v})`
      case '-':
        return `fyrqo::js::neg(&${v})`
      case '+':
        return `fyrqo::js::number(&${v})`
      case 'void':
        return `{ let _ = ${v}; fyrqo::Value::Undefined }`
      default:
        return this.fail(e, `The \`${e.operator}\` operator is not portable.`)
    }
  }

  /** The name of a constant, or of a field of one (`Unit.Kg`): it has the same value wherever it stands. */
  private constant(node: Node, scope: Scope): string | undefined {
    const e = unwrapTs(node)
    if (e.type === 'MemberExpression' && !e.computed) {
      const of = this.constant(e.object, scope)
      return of && `${of}.${e.property.name}`
    }
    if (e.type !== 'Identifier') return undefined
    const b = scope.get(e.name)
    const same = b ? b.kind === 'value' && !b.mutable : e.name === 'undefined'
    return same ? e.name : undefined
  }

  /** A long literal, which goes into the program as data. `undefined` for any other. */
  private table(e: Node, scope: Scope): string | undefined {
    const table = tableOf(e, (part) => this.constant(part, scope))
    if (!table) return undefined
    const json = rustStr(table.json)
    if (table.parts.length === 0) return `fyrqo::js::from_json(${json})`
    // Each on a line of its own: one `vec!` of 500 parts that can fail takes `rustc` minutes.
    const parts = this.uid('__parts')
    const each = table.parts.map((p) => `${parts}.push(${this.expr(p, scope)});`)
    return `{ let mut ${parts} = Vec::new();\n${each.join('\n')}\nfyrqo::js::from_json_with(${json}, ${parts}) }`
  }

  private object(e: Node, scope: Scope): string {
    const table = this.table(e, scope)
    if (table) return table
    const groups: string[] = []
    let entries: string[] = []
    let spread = false
    const flush = (): void => {
      if (entries.length) groups.push(`fyrqo::Value::object(vec![${entries.join(', ')}])`)
      entries = []
    }
    for (const p of e.properties as Node[]) {
      if (p.type === 'SpreadElement') {
        flush()
        this.notAsObject(p.argument, scope)
        groups.push(this.expr(p.argument, scope))
        spread = true
        continue
      }
      if (p.kind !== 'init' || p.method)
        this.fail(
          p,
          'Getters, setters and methods in object literals are not portable. Declare the function by its own name, and call it by that.',
        )
      if (!p.computed && !p.shorthand && (p.key.name ?? p.key.value) === '__proto__')
        this.fail(p, '`__proto__` sets the prototype of an object, and portable objects have none.')
      let key: string
      if (p.computed) key = `${this.expr(p.key, scope)}.to_js_string()`
      else if (p.key.type === 'Identifier') key = `${rustStr(p.key.name)}.to_string()`
      else key = `${rustStr(String(p.key.value))}.to_string()`
      entries.push(`(${key}, ${this.expr(p.value, scope)})`)
    }
    flush()
    if (groups.length === 0) return 'fyrqo::Value::object(Vec::<(String, fyrqo::Value)>::new())'
    // `{ ...a }` is another object than `a`, and one whatever `a` is.
    if (groups.length === 1 && !spread) return groups[0] as string
    return `fyrqo::js::merge(vec![${groups.join(', ')}])`
  }

  private array(e: Node, scope: Scope): string {
    const table = this.table(e, scope)
    if (table) return table
    const parts: string[] = []
    let spread = false
    for (const el of e.elements as (Node | null)[]) {
      if (!el) this.fail(e, 'A hole in an array is not portable: write `undefined` there.')
      if (el.type === 'SpreadElement') {
        spread = true
        parts.push(`fyrqo::js::Item::Many(${this.iterable(el.argument, scope)})`)
      } else parts.push(`fyrqo::js::Item::One(${this.expr(el, scope)})`)
    }
    if (!spread)
      return `fyrqo::Value::array(vec![${parts.map((p) => p.slice('fyrqo::js::Item::One('.length, -1)).join(', ')}])`
    return `fyrqo::js::spread_array(vec![${parts.join(', ')}])`
  }

  /**
   * Stops the build on a value the Rust build knows it cannot iterate. The types are not known here, so
   * the rest is checked when the code runs (`fyrqo::js::iterable` throws, as JavaScript does).
   */
  private checkIterable(node: Node, scope: Scope): void {
    const e = unwrapTs(node)
    // The iterator of `xs.entries()` goes no further than this, also as one side of `xs?.entries() ?? []`.
    this.iterated.add(e)
    if (e.type === 'ChainExpression') this.iterated.add(unwrapTs(e.expression))
    const sides: Node[] =
      e.type === 'LogicalExpression'
        ? [e.left, e.right]
        : e.type === 'ConditionalExpression'
          ? [e.consequent, e.alternate]
          : []
    for (const side of sides) this.checkIterable(side, scope)
    if (e.type === 'ObjectExpression')
      this.fail(
        e,
        'An object is not iterable: loop over `Object.keys(…)`, `Object.values(…)` or `Object.entries(…)`.',
      )
    const value = literal(e)
    if (value && typeof value.value !== 'string')
      this.fail(e, `\`${value.value}\` is not iterable.`)
    if (e.type !== 'Identifier') return
    const b = scope.get(e.name)
    if (!b && e.name === 'undefined') this.fail(e, '`undefined` is not iterable.')
    if (b?.kind === 'value' && b.form) this.fail(e, FORM_FIELDS)
  }

  /**
   * What `for…of` and array spread read from a value: an array's items, or a string's code points. Never
   * `items()`, which is empty for a string: the loop would run zero times.
   */
  private iterable(node: Node, scope: Scope): string {
    this.checkIterable(node, scope)
    return `fyrqo::js::iterable(&${this.expr(node, scope)})?`
  }

  /** A field of a posted form: `form.get(name)`, or a variable that holds one. */
  private formField(node: Node, scope: Scope): boolean {
    const e = unwrapTs(node)
    if (e.type === 'Identifier') {
      const b = scope.get(e.name)
      return b?.kind === 'value' && b.field === true
    }
    if (e.type === 'MemberExpression') return this.formField(e.object, scope)
    if (e.type !== 'CallExpression') return false
    const callee = unwrapTs(e.callee)
    if (callee.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'get')
      return false
    const form = unwrapTs(callee.object)
    const b = form.type === 'Identifier' ? scope.get(form.name) : undefined
    return b?.kind === 'value' && b.form === true
  }

  /** `await ctx.request.formData()`: the Rust name of its `ctx`. */
  private formRead(node: Node, scope: Scope): string | undefined {
    const e = unwrapTs(node)
    if (e.type !== 'AwaitExpression') return undefined
    const call = unwrapTs(e.argument)
    if (call.type !== 'CallExpression') return undefined
    const callee = unwrapTs(call.callee)
    if (callee.type !== 'MemberExpression' || callee.computed) return undefined
    if (callee.property.name !== 'formData') return undefined
    const req = unwrapTs(callee.object)
    if (req.type !== 'MemberExpression' || req.computed || req.property.name !== 'request')
      return undefined
    const root = unwrapTs(req.object)
    const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
    return b?.kind === 'ctx' ? b.rust : undefined
  }

  /** `await node`: an element of `Promise.all([…])`, compiled as if written awaited. */
  awaited(node: Node, scope: Scope): string {
    return this.awaitExpr(
      { type: 'AwaitExpression', argument: node, start: node.start, end: node.end },
      scope,
    )
  }

  private awaitExpr(e: Node, scope: Scope): string {
    if (!this.fn.async)
      this.fail(
        e,
        '`await` is only portable inside async functions. What a constant of the module would wait for, load in the function that uses it.',
      )
    const arg = unwrapTs(withContextFields(e.argument, scope))
    this.waits(arg)
    const binding = this.bindingCall(arg, scope)
    if (binding) return binding
    if (isFetchCall(arg, scope)) return fetchCall(this, arg, scope)
    if (isPromiseAll(arg, scope)) return promiseAll(this, arg, scope)
    const read = arg.type === 'CallExpression' ? responseRead(this, arg, scope) : undefined
    if (read) return read
    if (arg.type === 'CallExpression') {
      const callee = unwrapTs(arg.callee)
      if (callee.type === 'Identifier') {
        const b = scope.get(callee.name)
        if (b?.kind === 'fn') return this.call(arg, scope)
        if (b?.kind === 'builtin' && (b.name === 'revalidatePath' || b.name === 'revalidateTag')) {
          const c = this.ctxName(scope, e)
          const method = b.name === 'revalidatePath' ? 'revalidate_path' : 'revalidate_tag'
          return `{ ${c}.${method}(&${this.args(arg, scope)[0]}.to_js_string()).await; fyrqo::Value::Undefined }`
        }
        if (b?.kind === 'builtin' && b.name === 'sleep')
          return this.builtinCall('sleep', arg, scope)
        if (b?.kind === 'builtin' && (b.name === 'sign' || b.name === 'verifyWebhook'))
          return webhookCall(this, b.name, arg, scope)
        if (b?.kind === 'rust') return this.call(arg, scope)
      }
      // await ctx.kvs.<name>.get(k) …, ctx.dbs.<name>.query(sql, params) …: the named stores.
      const named = callee.type === 'MemberExpression' ? this.namedStoreCall(arg, scope) : undefined
      if (named) return named
      // await ctx.kv.get(k) / set(k, v, opts) / delete(k), ctx.db.query(sql, params) / run(...)
      if (callee.type === 'MemberExpression' && !callee.computed) {
        const store = unwrapTs(callee.object)
        if (
          store.type === 'MemberExpression' &&
          !store.computed &&
          (store.property.name === 'kv' ||
            store.property.name === 'db' ||
            store.property.name === 'files' ||
            store.property.name === 'jobs')
        ) {
          const root = unwrapTs(store.object)
          const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
          if (b?.kind === 'ctx') {
            const m = `${store.property.name}.${callee.property.name}`
            if (m === 'db.transaction') this.fail(callee.property, TRANSACTION_NOT_PORTABLE)
            const a = this.args(arg, scope)
            const u = 'fyrqo::Value::Undefined'
            const calls: Record<string, string> = {
              'kv.get': `${b.rust}.kv_get(&${a[0] ?? u})`,
              'kv.set': `${b.rust}.kv_set(&${a[0] ?? u}, &${a[1] ?? u}, &${a[2] ?? u})`,
              'kv.delete': `${b.rust}.kv_delete(&${a[0] ?? u})`,
              'db.query': `${b.rust}.db_query(&${a[0] ?? u}, &${a[1] ?? 'fyrqo::Value::array(Vec::new())'})`,
              'db.run': `${b.rust}.db_run(&${a[0] ?? u}, &${a[1] ?? 'fyrqo::Value::array(Vec::new())'})`,
              'db.batch': `${b.rust}.db_batch(&${a[0] ?? u})`,
              'files.put': `${b.rust}.files_put(&${a[0] ?? u}, &${a[1] ?? u}, &${a[2] ?? u})`,
              'files.delete': `${b.rust}.files_delete(&${a[0] ?? u})`,
              'files.list': `${b.rust}.files_list(&${a[0] ?? u})`,
              'jobs.send': `${b.rust}.jobs_send(&${a[0] ?? u}, &${a[1] ?? u}, &${a[2] ?? u})`,
              'jobs.failed': `${b.rust}.jobs_failed(&${a[0] ?? u})`,
              'jobs.retry': `${b.rust}.jobs_retry(&${a[0] ?? u})`,
            }
            if (m === 'files.get')
              this.fail(
                callee.property,
                'Read a file with `(await ctx.files.get(key))?.text()` or `.json()`: file bodies are text in Rust.',
              )
            const call = Object.hasOwn(calls, m) ? calls[m] : undefined
            if (!call)
              this.fail(
                callee.property,
                `\`ctx.${m}()\` is not part of the portable ${store.property.name === 'jobs' ? 'jobs' : 'storage'} API.`,
              )
            return `${call}.await?`
          }
        }
      }
      // await ctx.request.json() / text() / formData()
      if (callee.type === 'MemberExpression' && !callee.computed) {
        const m = callee.property.name
        const req = unwrapTs(callee.object)
        if (req.type === 'MemberExpression' && !req.computed && req.property.name === 'request') {
          const root = unwrapTs(req.object)
          const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
          if (b?.kind === 'ctx') {
            if (m === 'json') return `${b.rust}.json_value().await?`
            if (m === 'text') return `fyrqo::Value::str(${b.rust}.text().await?)`
            if (m === 'formData') return `${b.rust}.form_data().await?`
          }
        }
        // await file.text(): a file of the posted form, where it was read. Not any value: a request or a
        // stored file kept in a variable has a `text()` in TS and none here, and that stops the build.
        if (m === 'text' && this.formField(callee.object, scope)) {
          this.arity(arg, 0, '.text()')
          return `fyrqo::js::file_text(&${this.expr(callee.object, scope)})?`
        }
      }
    }
    // A deferred value (or any value): wait for it.
    return `fyrqo::js::settle(${this.expr(arg, scope)}).await?`
  }

  /** `ctx.platform.env.NAME` → the ctx's Rust name and the binding name. */
  private envBinding(node: Node, scope: Scope): { c: string; name: string; at: Node } | undefined {
    const e = unwrapChain(node)
    if (e.type !== 'MemberExpression' || e.computed) return undefined
    const env = unwrapTs(e.object)
    if (env.type !== 'MemberExpression' || env.computed || env.property.name !== 'env')
      return undefined
    const platform = unwrapTs(env.object)
    if (platform.type !== 'MemberExpression' || platform.computed) return undefined
    if (platform.property.name !== 'platform') return undefined
    const root = unwrapTs(platform.object)
    const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
    if (b?.kind !== 'ctx') return undefined
    return { c: b.rust, name: e.property.name as string, at: e }
  }

  /**
   * `await` of a binding call (RFC 0003 §7): KV, D1, R2 and queue calls on
   * `ctx.platform.env.NAME`, and `(await ctx.files.get(k))?.text()`. Other bindings are errors.
   */
  private bindingCall(node: Node, scope: Scope): string | undefined {
    const call = unwrapChain(node)
    if (call.type !== 'CallExpression') return undefined
    const callee = unwrapChain(call.callee)
    if (callee.type !== 'MemberExpression' || callee.computed) return undefined
    const m = callee.property.name as string
    const u = 'fyrqo::Value::Undefined'
    const str = (v: string | undefined): string => `&${v ?? u}.to_js_string()`
    // (await X.get(k))?.text() / .json(): X is ctx.files or an R2 binding.
    if (m === 'text' || m === 'json') {
      const inner = unwrapChain(callee.object)
      if (inner.type === 'AwaitExpression') {
        const get = unwrapChain(inner.argument)
        const g = get.type === 'CallExpression' ? unwrapChain(get.callee) : undefined
        if (g?.type === 'MemberExpression' && !g.computed && g.property.name === 'get') {
          const key = this.args(get, scope)[0]
          let read: string | undefined
          const store = unwrapTs(g.object)
          const root = store.type === 'MemberExpression' ? unwrapTs(store.object) : undefined
          const b = root?.type === 'Identifier' ? scope.get(root.name) : undefined
          if (
            store.type === 'MemberExpression' &&
            store.property.name === 'files' &&
            b?.kind === 'ctx'
          )
            read = `${b.rust}.files_text(&${key ?? u}).await?`
          const env = this.envBinding(g.object, scope)
          if (env) {
            const kind = this.bindingKind(env)
            if (kind !== 'r2') this.fail(env.at, notPortableBinding(env.name, kind))
            read = `${env.c}.binding_r2(${rustStr(env.name)})?.get_text(${str(key)}).await?`
          }
          if (read) {
            const found = m === 'text' ? 'fyrqo::Value::str(t)' : 'fyrqo::js::json_parse(&t)?'
            const missing = callee.optional
              ? u
              : `Err::<fyrqo::Value, fyrqo::Error>(fyrqo::other("Cannot read properties of null (reading '${m}')"))?`
            return `match ${read} { Some(t) => ${found}, None => ${missing} }`
          }
        }
      }
    }
    // D1: X.prepare(sql).bind(...).all() / first() / run().
    if (m === 'all' || m === 'first' || m === 'run') {
      let o = unwrapChain(callee.object)
      let params: string[] = []
      if (o.type === 'CallExpression') {
        const bind = unwrapTs(o.callee)
        if (bind.type === 'MemberExpression' && !bind.computed && bind.property.name === 'bind') {
          params = this.args(o, scope)
          o = unwrapTs(bind.object)
        }
      }
      if (o.type === 'CallExpression') {
        const prepare = unwrapTs(o.callee)
        if (
          prepare.type === 'MemberExpression' &&
          !prepare.computed &&
          prepare.property.name === 'prepare'
        ) {
          const env = this.envBinding(prepare.object, scope)
          if (env) {
            const kind = this.bindingKind(env)
            if (kind !== 'd1') this.fail(env.at, notPortableBinding(env.name, kind))
            if (m === 'first' && call.arguments.length)
              this.fail(
                call,
                '`.first(column)` is not portable: use `.first()` and read the column.',
              )
            const sql = this.args(o, scope)[0]
            return `${env.c}.binding_d1(${rustStr(env.name)})?.${m}(${str(sql)}, &vec![${params.join(', ')}]).await?`
          }
        }
      }
    }
    const env = this.envBinding(callee.object, scope)
    if (!env) return undefined
    const kind = this.bindingKind(env)
    const a = this.args(call, scope)
    const b = (rust: string): string => `${env.c}.${rust}(${rustStr(env.name)})?`
    const unit = (rust: string): string => `{ ${rust}.await?; ${u} }`
    if (kind === 'kv') {
      if (m === 'get') {
        const type = call.arguments[1] ? unwrapTs(call.arguments[1]) : undefined
        const t =
          type?.type === 'Literal'
            ? type.value
            : type?.type === 'ObjectExpression'
              ? type.properties.find((p: Node) => p.key?.name === 'type')?.value?.value
              : undefined
        if (type && t !== 'json' && t !== 'text')
          this.fail(type, "Only the `'text'` and `'json'` types of `KV.get` are portable.")
        const key: Node | undefined = call.arguments[0]
        if (key && knownOf(key, scope) === 'list')
          this.fail(
            key,
            'One key at a time is portable: `await Promise.all([KV.get(a), KV.get(b)])` reads several.',
          )
        const found = t === 'json' ? 'fyrqo::js::json_parse(&t)?' : 'fyrqo::Value::str(t)'
        return `match ${b('binding_kv')}.get(${str(a[0])}).await? { Some(t) => ${found}, None => fyrqo::Value::Null }`
      }
      if (m === 'put') {
        this.passedOn(call.arguments[2], 'expirationTtl')
        const ttl = a[2]
          ? `match fyrqo::js::passed_on(&${a[2]}, "expirationTtl")? { fyrqo::Value::Number(n) => Some(n), _ => None }`
          : 'None'
        return unit(`${b('binding_kv')}.put(${str(a[0])}, ${str(a[1])}, ${ttl})`)
      }
      if (m === 'delete') return unit(`${b('binding_kv')}.delete(${str(a[0])})`)
    }
    if (kind === 'r2') {
      if (m === 'put') {
        this.passedOn(this.passedOn(call.arguments[2], 'httpMetadata'), 'contentType')
        const type = a[2]
          ? `match fyrqo::js::passed_on(&fyrqo::js::passed_on(&${a[2]}, "httpMetadata")?, "contentType")? { fyrqo::Value::Undefined | fyrqo::Value::Null => None, t => Some(t.to_js_string()) }.as_deref()`
          : 'None'
        return `${b('binding_r2')}.put(${str(a[0])}, ${str(a[1])}, ${type}).await?.unwrap_or(fyrqo::Value::Null)`
      }
      if (m === 'delete') return unit(`${b('binding_r2')}.delete(${str(a[0])})`)
      if (m === 'head')
        return `${b('binding_r2')}.head(${str(a[0])}).await?.unwrap_or(fyrqo::Value::Null)`
      if (m === 'get')
        this.fail(
          callee.property,
          `Read an R2 object with \`(await platform.env.${env.name}.get(key))?.text()\` or \`.json()\`: bodies are text in Rust.`,
        )
    }
    if (kind === 'queue') {
      if (m === 'send') return unit(`${b('binding_queue')}.send(&${a[0] ?? u})`)
      if (m === 'sendBatch')
        return unit(
          `${b('binding_queue')}.send_batch(&${a[0] ?? u}.items().iter().map(|m| m.get("body")).collect::<Vec<_>>())`,
        )
    }
    if (kind === 'kv' || kind === 'r2' || kind === 'queue' || kind === 'd1')
      this.fail(
        callee.property,
        `\`platform.env.${env.name}.${m}()\` (${KIND_NAMES[kind]}) is not portable: call it from a \`rust:\` function with \`Bindings\`, or keep this route on the TS runtime.`,
      )
    return this.fail(env.at, notPortableBinding(env.name, kind))
  }

  /**
   * The option of a binding's call that the Rust Worker passes on. Another one stops the build here where the options are
   * written in the call, and throws when the code runs where they come from elsewhere (`js::passed_on`).
   */
  private passedOn(options: Node | undefined, known: string): Node | undefined {
    const e = options && unwrapTs(options)
    if (e?.type !== 'ObjectExpression') return undefined
    const written: Node[] = e.properties
    const name = (p: Node): unknown => p.key?.name ?? p.key?.value
    const other = written.find((p) => name(p) !== known)
    if (other)
      this.fail(
        other,
        `Only \`${known}\` is portable here: call the binding from a \`rust:\` function.`,
      )
    return written[0]?.value
  }

  private bindingKind(env: { name: string; at: Node }): string {
    const kind = this.ctx.bindings?.[env.name]
    if (!kind)
      this.fail(
        env.at,
        `\`platform.env.${env.name}\` is not a binding \`fyrqo sync\` found: add it to wrangler.jsonc and run \`fyrqo sync\`.`,
      )
    return kind
  }

  private ctxName(scope: Scope, at: Node): string {
    return this.ctxIn(scope) ?? this.fail(at, 'This needs the request context (`ctx`).')
  }

  /** `const cart = useStore(def)`: binds `cart` to the instance; undefined when `init` is no `useStore` call. */
  private storeDecl(id: Node, init: Node, scope: Scope): string | undefined {
    const used = storeUse(this, init, scope, this.ctxIn(scope))
    if (!used) return undefined
    if (id.type !== 'Identifier')
      this.fail(id, 'Keep the store whole: `const cart = useStore(def)`, then `cart.field.value`.')
    const rust = ident(id.name)
    scope.set(id.name, { kind: 'store', rust, shape: used.shape })
    return `let ${rust} = ${used.code};`
  }

  /** The request context in scope (`ctx` in a handler), if any. */
  private ctxIn(scope: Scope): string | undefined {
    for (let s: Scope | undefined = scope; s; s = s.parent)
      for (const b of s.vars.values()) if (b.kind === 'ctx' && !b.app) return b.rust
    return undefined
  }

  /** Array methods with callbacks become loops: no closures, `.await` works inside. */
  private callbackMethod(e: Node, callee: Node, list: Method, scope: Scope): string {
    const method: string = callee.property.name
    // `thisArg` means nothing to an arrow function; refuse it rather than drop it.
    const cb = unwrapTs(e.arguments[0])
    if (!cb || !isFn(cb))
      this.fail(e, `\`.${method}()\` needs an inline arrow function: \`xs.${method}((x) => …)\`.`)
    if (cb.async) this.fail(cb, 'Async callbacks are not portable.')
    const arr = this.uid('__arr')
    const out = this.uid('__out')
    const i = this.uid('__i')
    const item = this.uid('__item')
    const params = cb.params as Node[]
    const inner = scope.child()
    let bind = ''
    let accName = ''
    if (method === 'reduce') {
      accName = this.uid('__acc')
      bind += this.bindPattern(params[0], `${accName}.clone()`, inner)
      bind += this.bindPattern(params[1], `${item}.clone()`, inner)
      if (params[2]) bind += this.bindPattern(params[2], `fyrqo::Value::from(${i})`, inner, NUMBER)
    } else {
      bind += this.bindPattern(params[0], `${item}.clone()`, inner)
      if (params[1]) bind += this.bindPattern(params[1], `fyrqo::Value::from(${i})`, inner, NUMBER)
    }
    const body = this.unbreakable(() => this.fnBodyValue(cb, inner, [], true))
    const on = this.link(callee.object, callee.optional, scope, e)
    // Borrowed or its own, the array stays for the loop. The check borrows it, so the value is named first.
    const own = on.place ? on : { ...on, code: arr }
    const named = on.place ? '' : `let ${arr} = ${on.code}; `
    const checked = this.checked(own, list, callee)
    const recv =
      checked === arr
        ? named
        : `${named}let ${arr} = ${checked === on.code ? borrow(on) : checked};`
    const loop = (inside: string): string =>
      `for (${i}, ${item}) in ${arr}.items().iter().enumerate() { #[allow(unused_variables)] let ${i} = ${i}; ${bind} ${inside} }`
    switch (method) {
      case 'map':
        return `{ ${recv} let mut ${out} = Vec::new(); ${loop(`${out}.push(${body});`)} fyrqo::Value::array(${out}) }`
      case 'flatMap':
        return `{ ${recv} let mut ${out} = Vec::new(); ${loop(`match ${body} { fyrqo::Value::Array(a) => ${out}.extend(a.iter().cloned()), v => ${out}.push(v) }`)} fyrqo::Value::array(${out}) }`
      case 'filter':
        return `{ ${recv} let mut ${out} = Vec::new(); ${loop(`if (${body}).truthy() { ${out}.push(${item}.clone()); }`)} fyrqo::Value::array(${out}) }`
      case 'find':
        return `'${out}: { ${recv} ${loop(`if (${body}).truthy() { break '${out} ${item}.clone(); }`)} fyrqo::Value::Undefined }`
      case 'findIndex':
        return `'${out}: { ${recv} ${loop(`if (${body}).truthy() { break '${out} fyrqo::Value::from(${i}); }`)} fyrqo::Value::Number(-1.0) }`
      case 'some':
        return `'${out}: { ${recv} ${loop(`if (${body}).truthy() { break '${out} fyrqo::Value::Bool(true); }`)} fyrqo::Value::Bool(false) }`
      case 'every':
        return `'${out}: { ${recv} ${loop(`if !(${body}).truthy() { break '${out} fyrqo::Value::Bool(false); }`)} fyrqo::Value::Bool(true) }`
      case 'reduce': {
        const init = e.arguments[1] ? this.expr(e.arguments[1], scope) : null
        if (!init) this.fail(e, '`.reduce()` needs an initial value to be portable.')
        return `{ ${recv} let mut ${accName} = ${init}; ${loop(`${accName} = ${body};`)} ${accName} }`
      }
      default:
        return this.fail(e, `\`.${method}()\` is not portable.`)
    }
  }

  /**
   * The value of a function's body: an expression body, or a block (as a labeled Rust block
   * where `return v` becomes `break 'label v`).
   */
  fnBodyValue(fn: Node, scope: Scope, _args: string[], inLoop = false): string {
    void inLoop
    const shown = this.waited.has(fn)
    if (fn.body.type !== 'BlockStatement' && fn.body.type !== 'FunctionBody') {
      if (shown) this.shows(fn.body)
      return this.expr(fn.body, scope)
    }
    const label = this.uid('__cb')
    this.fn.ret.push({ kind: 'label', label, shown })
    try {
      const stmts = this.block(fn.body.body, scope.child())
      return `'${label}: { ${stmts} #[allow(unreachable_code)] fyrqo::Value::Undefined }`
    } finally {
      this.fn.ret.pop()
    }
  }

  /** Binds a parameter or declaration pattern to a value; returns the Rust `let`s. */
  bindPattern(p: Node | undefined, value: string, scope: Scope, about: About = {}): string {
    if (!p) return ''
    const { mutable = false, shape } = about
    const pat = p.type === 'TSParameterProperty' ? p.parameter : p
    if (pat.type === 'Identifier') {
      const rust = ident(pat.name)
      // A `let` may hold another value later.
      if (mutable && isPartial(shape)) this.fail(pat, notCopied(pat.name))
      const held = mutable
        ? {}
        : { ...(shape ? { shape } : {}), ...(about.known ? { known: about.known } : {}) }
      const type = asNode(pat.typeAnnotation?.typeAnnotation)
      const form = about.form || isFormType(type)
      const forms = mutable ? undefined : formFields(type, this.ctx.types ?? new Map())
      scope.set(pat.name, {
        kind: 'value',
        rust,
        mutable,
        ...held,
        ...(form ? { form } : {}),
        ...(forms?.size ? { forms } : {}),
      })
      return `let ${mutable ? 'mut ' : ''}${rust}: fyrqo::Value = ${value};`
    }
    if (pat.type === 'AssignmentPattern') {
      const t = this.uid('__d')
      const def = this.expr(pat.right, scope)
      return `let ${t} = { let v = ${value}; if matches!(v, fyrqo::Value::Undefined) { ${def} } else { v } }; ${this.bindPattern(pat.left, t, scope, about)}`
    }
    if (pat.type === 'ObjectPattern') {
      const t = this.uid('__o')
      const from = about.known
        ? value
        : `fyrqo::js::fields_of(${value}, ${rustStr(about.source ?? 'object')})?`
      let out = `let ${t} = ${from};`
      const forms = formFields(
        asNode(pat.typeAnnotation?.typeAnnotation),
        this.ctx.types ?? new Map(),
      )
      const used: string[] = []
      for (const prop of pat.properties as Node[]) {
        if (prop.type === 'RestElement') {
          const rest = `fyrqo::js::omit(&${t}, &[${used.map(rustStr).join(', ')}])`
          out += this.bindPattern(prop.argument, rest, scope, { mutable, shape, known: 'object' })
          continue
        }
        if (prop.computed) this.fail(prop, 'Computed keys in destructuring are not portable.')
        const key = prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value)
        used.push(key)
        const why = refusal(shape, key, this.ctx) ?? inherited(key)
        if (why !== undefined) this.fail(prop, why)
        const name = fieldIn(shape, key)
        if (name === undefined)
          out += this.bindPattern(prop.value, this.read({ code: t, known: 'some' }, key), scope, {
            mutable,
            shape: shapeIn(shape, key),
            source: key,
            ...(forms.has(key) ? { form: true } : {}),
          })
        else if (name === '' && prop.value.type === 'ObjectPattern')
          out += this.bindContext(prop.value, '\0ctx', scope, mutable)
        else if (prop.value.type !== 'Identifier')
          this.fail(prop.value, `Name \`${key}\` here and use it by its name.`)
        else
          scope.set(prop.value.name, name ? { kind: 'field', name } : { kind: 'ctx', rust: 'ctx' })
      }
      return out
    }
    if (pat.type === 'ArrayPattern') {
      const t = this.uid('__a')
      // Destructuring iterates: a string gives its code points, and what is not iterable throws.
      let out = `let ${t} = fyrqo::js::iterable(&${value})?;`
      ;(pat.elements as (Node | null)[]).forEach((el, i) => {
        if (!el) return
        if (el.type === 'RestElement')
          out += this.bindPattern(
            el.argument,
            `${t}.slice(&fyrqo::Value::Number(${i}.0), &fyrqo::Value::Undefined)`,
            scope,
            { mutable, known: 'list' },
          )
        else out += this.bindPattern(el, `${t}.get("${i}")`, scope, { mutable })
      })
      return out
    }
    if (pat.type === 'RestElement')
      this.fail(pat, 'A rest parameter is not portable: take a list, `(xs: string[])`.')
    return this.fail(pat, 'This pattern is not portable.')
  }

  /** `const { url, requestId } = ctx`: each name is the member of the context it stands for. */
  private bindContext(pat: Node, ctx: string, scope: Scope, mutable: boolean): string {
    const taken: Node[] = pat.properties
    const names = taken.map((prop) => {
      const key: unknown = prop.computed ? undefined : (prop.key?.name ?? prop.key?.value)
      if (typeof key !== 'string')
        return this.fail(prop, 'Name each member you take from the context.')
      const member = contextMember(ctx, key, prop)
      return this.bindPattern(prop.value, this.expr(member, scope), scope, {
        mutable,
        shape: this.shapeOf(member, scope),
        known: knownOf(member, scope),
        source: `${this.sourceOf(prop, key)}`,
      })
    })
    return names.join('')
  }

  /* ------------------------------------------------------------ statements */

  /** Emits code a `break` can't leave (a loop body, a closure): it fails there instead. */
  private unbreakable<T>(emit: () => T): T {
    this.breaks.push(null)
    try {
      return emit()
    } finally {
      this.breaks.pop()
    }
  }

  block(stmts: Node[], scope: Scope): string {
    this.leaving ??= leavingNames(stmts)
    for (const declarator of growing(stmts)) this.grows.add(declarator)
    return stmts.map((s) => this.stmt(s, scope)).join('\n')
  }

  private returnValue(v: string): string {
    const r = this.fn.ret[this.fn.ret.length - 1] as Ret
    if (r.kind === 'label') return `break '${r.label} ${v};`
    if (r.kind === 'try') return `return Ok(Some(${r.response ? `Ok(${v})` : v}));`
    if (r.kind === 'before') return `return Ok(fyrqo::app::Before::Next(${v}));`
    return `return ${this.result(v)};`
  }

  /** The `Result` of a function that returns `v`. An answer ends the caller too, and no component renders one. */
  result(v: string): string {
    if (this.fn.ret[0]?.kind === 'own') return `fyrqo::answers::given(${v})`
    return this.fn.render ? `fyrqo::answers::data_of(${v})` : `Ok(${v})`
  }

  /** Returns the `Result` of an answer, where `returnsResponse()`: an error it holds is caught by no `try` around. */
  private returnAnswer(result: string): string {
    return this.fn.ret.at(-1)?.kind === 'try' ? `return Ok(Some(${result}));` : `return ${result};`
  }

  /** Whether `return` here gives a Response (endpoints, hooks) rather than a value. */
  private returnsResponse(): boolean {
    const r = this.fn.ret[this.fn.ret.length - 1] as Ret
    return r.kind === 'endpoint' || (r.kind === 'try' && r.response)
  }

  /**
   * `try { } catch (e) { } finally { }` in ECMAScript order: the body runs in a block whose
   * errors are caught; on an error the handler runs in its own block; then the finalizer runs
   * with the pending completion, which applies last (a `return` in the finalizer wins).
   */
  private tryStmt(s: Node, scope: Scope): string {
    const response = this.returnsResponse()
    const t = this.uid('__try')
    const err = this.uid('__err')
    const ty = response ? 'fyrqo::Result<fyrqo::Response>' : 'fyrqo::Value'
    /** A block that completes with `Ok(None)`, `Ok(Some(returned))` or `Err(exit)`: only what is thrown is caught. */
    const completion = (emit: () => string, last = false): string => {
      this.fn.ret.push({ kind: 'try', response, last })
      let body: string
      try {
        // The block is a closure: a `break` inside can't leave an enclosing switch.
        body = this.unbreakable(emit)
      } finally {
        this.fn.ret.pop()
      }
      return this.fn.async
        ? `(async { ${body} #[allow(unreachable_code)] Ok::<Option<${ty}>, ${EXIT}>(None) }).await`
        : `(|| -> fyrqo::Result<Option<${ty}>, ${EXIT}> { ${body} #[allow(unreachable_code)] Ok(None) })()`
    }
    const run = completion(() => this.block(s.block.body, scope.child()))
    let handle = ''
    if (s.handler) {
      const inner = scope.child()
      const param = s.handler.param as Node | undefined
      // Before the handler's block, which may be async: it can borrow the value, not the error (it is not `Sync`).
      const bind = this.bindPattern(param, `fyrqo::answers::caught(${err})`, inner, THROWN)
      const caught = completion(() => this.block(s.handler.body.body, inner), !s.finalizer)
      handle = `let ${t} = match ${t} { Err(${EXIT}::Thrown(${err})) => { ${bind} ${caught} } done => done };`
    }
    const fin = s.finalizer ? this.block(s.finalizer.body, scope.child()) : ''
    const done = response ? this.returnAnswer('__v') : this.returnValue('__v')
    return `let ${t} = ${run}; ${handle} ${fin} match ${t} { Ok(Some(__v)) => { ${done} } Ok(None) => {} Err(${err}) => { return Err(${err}.into()); } }`
  }

  /** Binds a declaration's names to what `init` gives. */
  private declare(id: Node, init: Node, scope: Scope, mutable: boolean): string {
    const ctx = id.type === 'ObjectPattern' ? contextName(init, scope) : undefined
    if (ctx !== undefined) return this.bindContext(id, ctx, scope, mutable)
    if (id.type === 'ObjectPattern') this.notAsObject(init, scope)
    const on = id.type === 'ObjectPattern' ? this.holder(init, scope) : undefined
    const value = on?.place ? `${on.code}.clone()` : (on?.code ?? this.expr(init, scope))
    const bound = this.bindPattern(id, value, scope, {
      mutable,
      shape: this.shapeOf(init, scope),
      known: knownOf(init, scope),
      source: this.sourceOf(init, 'object'),
    })
    this.markHeld(id, init, scope)
    return bound
  }

  /** Declares a text that a loop adds to: see `growing.ts`. */
  private growingText(name: string, init: Node, scope: Scope): string {
    const text = ident(name)
    const start = this.expr(init, scope)
    scope.set(name, { kind: 'value', rust: `${text}.value()`, text, shared: true, known: 'text' })
    return `let mut ${text} = fyrqo::js::Text::new(&${start});`
  }

  /** Notes what a declaration's names hold: a posted form, one of its fields, or a `fetch` response. */
  private markHeld(id: Node, init: Node, scope: Scope): void {
    const b = id.type === 'Identifier' ? scope.get(id.name) : undefined
    if (b?.kind === 'value' && this.formRead(init, scope))
      scope.set(id.name, { ...b, form: true, ...(b.mutable ? {} : { known: 'object' }) })
    else if (b?.kind === 'value' && this.formField(init, scope))
      scope.set(id.name, { ...b, field: true })
    for (const name of responseNames(id, init, scope)) {
      const held = scope.get(name)
      if (held?.kind === 'value') scope.set(name, { ...held, response: true })
    }
  }

  stmt(s: Node, scope: Scope): string {
    switch (s.type) {
      case 'VariableDeclaration':
        return (s.declarations as Node[])
          .map((d) => {
            if (!d.init) {
              if (s.kind === 'const') this.fail(d, 'const needs a value.')
              return this.bindPattern(d.id, 'fyrqo::Value::Undefined', scope, { mutable: true })
            }
            const init = unwrapTs(withContextFields(d.init, scope))
            const used = this.storeDecl(d.id, init, scope)
            if (used !== undefined) return used
            if (isFn(init) && d.id.type === 'Identifier') {
              // A local function: fine as long as only dropped positions (event handlers) use it.
              scope.set(d.id.name, { kind: 'closure', node: init })
              return ''
            }
            if (
              d.id.type === 'Identifier' &&
              init.type === 'CallExpression' &&
              unwrapTs(init.callee).type === 'Identifier'
            ) {
              const b = scope.get(unwrapTs(init.callee).name)
              if (b?.kind === 'builtin' && REACTIVE.has(b.name)) {
                const rust = ident(d.id.name)
                const code = this.expr(init, scope)
                scope.set(d.id.name, { kind: 'signal', rust })
                return `let ${rust}: fyrqo::Value = ${code};`
              }
              if (b?.kind === 'resolve') this.fail(init, '`resolve(ctx)` must be awaited.')
            }
            if (d.id.type === 'Identifier' && init.type === 'AwaitExpression') {
              const call = unwrapTs(init.argument)
              if (
                call.type === 'CallExpression' &&
                unwrapTs(call.callee).type === 'Identifier' &&
                scope.get(unwrapTs(call.callee).name)?.kind === 'resolve'
              ) {
                const rust = `res_${d.id.name}`
                const c = this.ctxName(scope, init)
                scope.set(d.id.name, { kind: 'response', rust })
                return `let mut ${rust} = __next.resolve(${c}.clone()).await;`
              }
            }
            if (this.grows.has(d) && knownOf(init, scope) === 'text')
              return this.growingText(d.id.name, init, scope)
            if (d.id.type === 'ArrayPattern') this.checkIterable(init, scope)
            this.held(d.id, init)
            return this.declare(d.id, init, scope, s.kind !== 'const')
          })
          .join('\n')
      case 'ReturnStatement': {
        if (this.answersByReturn()) this.keep(s.argument)
        this.returns(s.argument)
        // A `before` hook answers with a response, or goes on with what it returns (`{ locals }`).
        if (
          this.fn.ret[this.fn.ret.length - 1]?.kind === 'before' &&
          s.argument &&
          this.answers(s.argument, scope)
        )
          return `return Ok(fyrqo::app::Before::Answer(${this.response(s.argument, scope)}));`
        if (this.returnsResponse()) {
          if (!s.argument)
            this.fail(s, 'Endpoints return a Response: `json(data)`, `new Response(body)`...')
          if (this.ctx.codecs && !this.answers(s.argument, scope))
            return this.returnAnswer(`fyrqo::codec::returned(${this.expr(s.argument, scope)})`)
          return this.returnValue(this.response(s.argument, scope))
        }
        return this.returnValue(s.argument ? this.expr(s.argument, scope) : U)
      }
      case 'ExpressionStatement':
        return this.exprStmt(s.expression, scope)
      case 'IfStatement': {
        const c = this.expr(s.test, scope)
        const then = this.stmtBlock(s.consequent, scope)
        const otherwise = s.alternate ? ` else ${this.stmtBlock(s.alternate, scope)}` : ''
        return `if ${c}.truthy() ${then}${otherwise}`
      }
      case 'BlockStatement':
        return `{ ${this.block(s.body, scope.child())} }`
      case 'ForOfStatement': {
        if (s.await) this.fail(s, '`for await` is not portable.')
        const inner = scope.child()
        const item = this.uid('__it')
        const decl = s.left.type === 'VariableDeclaration' ? s.left.declarations[0].id : s.left
        const bind = this.bindPattern(decl, `${item}.clone()`, inner)
        const arr = this.uid('__arr')
        const body = this.unbreakable(() => this.stmtBlock(s.body, inner))
        return `{ let ${arr} = ${this.iterable(s.right, scope)}; for ${item} in ${arr}.items().iter() { ${bind} ${body} } }`
      }
      case 'ThrowStatement':
        return this.throwStmt(unwrapTs(s.argument), scope)
      case 'EmptyStatement':
        return ''
      case 'FunctionDeclaration':
        scope.set(s.id.name, { kind: 'closure', node: s })
        return ''
      case 'TSTypeAliasDeclaration':
      case 'TSInterfaceDeclaration':
        return ''
      case 'SwitchStatement':
        return this.switchStmt(s, scope)
      case 'TryStatement':
        return this.tryStmt(s, scope)
      case 'BreakStatement': {
        const label = this.breaks[this.breaks.length - 1]
        if (s.label || !label)
          return this.fail(
            s,
            '`break` is only portable inside `switch`. Leave a loop with the `return` of a function, or look for the item with `xs.find((x) => …)`.',
          )
        return `break '${label};`
      }
      default:
        return this.fail(s, lacks(s.type))
    }
  }

  private stmtBlock(s: Node, scope: Scope): string {
    if (s.type === 'BlockStatement') return `{ ${this.block(s.body, scope.child())} }`
    return `{ ${this.stmt(s, scope.child())} }`
  }

  /**
   * `switch` in ECMAScript order: the case tests run in order (the default is skipped), the
   * default is taken only when none matches, then the bodies run from the selected case on
   * (fall-through) until a `break`.
   */
  private switchStmt(s: Node, scope: Scope): string {
    const d = this.uid('__sw')
    const label = this.uid('__switch')
    const at = this.uid('__case')
    const cases = s.cases as Node[]
    const fallback = cases.findIndex((c) => !c.test)
    let select = ''
    cases.forEach((c, i) => {
      if (c.test)
        select += `if fyrqo::js::strict_eq(&${d}, &${this.expr(c.test, scope)}) { ${i}usize } else `
    })
    select += `{ ${fallback === -1 ? cases.length : fallback}usize }`
    let out = `'${label}: { let ${d} = ${this.expr(s.discriminant, scope)}; let ${at}: usize = ${select};`
    this.breaks.push(label)
    try {
      cases.forEach((c, i) => {
        const body = this.block(c.consequent as Node[], scope.child())
        out += ` if ${at} ${i === 0 ? '==' : '<='} ${i} { ${body} }`
      })
    } finally {
      this.breaks.pop()
    }
    return `${out} }`
  }

  private throwStmt(arg: Node, scope: Scope): string {
    if (/^(object|text|list|number|boolean)$/.test(knownOf(arg, scope) ?? '') || literal(arg))
      this.fail(
        arg,
        'Throw an error in portable code: `throw new Error(message)`, or `error(status, message)`.',
      )
    this.keep(arg)
    const error = this.errorOf(arg, scope) ?? this.thrown(arg, scope)
    // In a function of the app and in a `try`, an error is one of two ways to end.
    const from = this.fn.ret.filter((r) => r.kind !== 'label').at(-1)?.kind
    return `return Err(${error}${from === 'own' || from === 'try' ? '.into()' : ''});`
  }

  /** The `fyrqo::Error` of any value thrown. What a function of the app gives (`throw denied()`) is thrown as well. */
  private thrown(arg: Node, scope: Scope): string {
    const call = arg.type === 'AwaitExpression' ? unwrapTs(arg.argument) : arg
    if (call !== arg) this.waits(call)
    const callee = call.type === 'CallExpression' ? unwrapTs(call.callee) : undefined
    const b = callee?.type === 'Identifier' ? scope.get(callee.name) : undefined
    return b?.kind === 'fn'
      ? `fyrqo::answers::raised(${this.ownCall(call, b, scope)})`
      : `fyrqo::answers::thrown(&${this.expr(arg, scope)})`
  }

  private exprStmt(e0: Node, scope: Scope): string {
    const e = unwrapTs(withContextFields(e0, scope))
    if (e.type === 'AssignmentExpression') return this.assign(e, scope)
    if (e.type === 'UpdateExpression') {
      const stored = storeAssign(this, e, scope)
      if (stored !== undefined) return stored
      const t = unwrapTs(e.argument)
      const b = t.type === 'Identifier' ? scope.get(t.name) : undefined
      // `x++` counts, also when `x` holds text: `'5'` becomes 6, where `x += 1` makes it `'51'`.
      const step = `fyrqo::js::${e.operator === '++' ? 'increment' : 'sub'}`
      if (b?.kind === 'state')
        return `${b.rust}.update(${b.init}, ${step}, &fyrqo::Value::Number(1.0));`
      if (b?.kind !== 'value' || !b.mutable) this.fail(e, 'Only `let` variables can be updated.')
      return `${b.rust} = ${step}(&${b.rust}, &fyrqo::Value::Number(1.0));`
    }
    if (e.type === 'AwaitExpression') return `let _ = ${this.expr(e, scope)};`
    if (e.type === 'CallExpression') {
      const callee = unwrapTs(e.callee)
      if (callee.type === 'Identifier') {
        const b = scope.get(callee.name)
        if (b?.kind === 'builtin' && IGNORED_CALLS.has(b.name))
          return this.fn.store || b.name === 'batch' || b.name === 'untrack'
            ? `let _ = ${this.storeInline(e, b.name, scope)};`
            : ''
      }
      if (callee.type === 'MemberExpression' && !callee.computed) {
        const obj = unwrapTs(callee.object)
        if (obj.type === 'Identifier' && obj.name === 'console' && !scope.get('console'))
          return logged(this, e, scope, originIn(scope))
        // ctx.setHeader(name, value)
        if (
          obj.type === 'Identifier' &&
          scope.get(obj.name)?.kind === 'ctx' &&
          callee.property.name === 'setHeader'
        ) {
          const [k, v] = this.args(e, scope)
          return `${(scope.get(obj.name) as { rust: string }).rust}.try_set_header(&${k}.to_js_string(), &${v}.to_js_string())?;`
        }
        // response.headers.set(name, value)
        if (
          callee.property.name === 'set' &&
          obj.type === 'MemberExpression' &&
          !obj.computed &&
          obj.property.name === 'headers'
        ) {
          const root = unwrapTs(obj.object)
          const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
          if (b?.kind === 'response') {
            const [k, v] = this.args(e, scope)
            return `fyrqo::bridge::set_header(&mut ${b.rust}, &${k}.to_js_string(), &${v}.to_js_string())?;`
          }
        }
      }
      return `let _ = ${this.call(e, scope)};`
    }
    if (e.type === 'UnaryExpression' && e.operator === 'delete') return this.unary(e, scope)
    if (e.type === 'UnaryExpression' && e.operator === 'void')
      return this.exprStmt(e.argument, scope)
    return this.fail(e, 'Expression statements without effects are not portable.')
  }

  /**
   * `batch(fn)` and `untrack(fn)` in a store's function: `fn` runs where it is, and gives its value (writes are
   * synchronous and nothing is tracked on the server); an effect is not portable there.
   */
  private storeInline(e: Node, name: string, scope: Scope): string {
    const f = e.arguments[0] ? unwrapTs(e.arguments[0]) : undefined
    if ((name !== 'batch' && name !== 'untrack') || !f || !isFn(f) || f.params.length > 0)
      this.fail(
        e,
        `\`${name}()\` in a store is not portable yet: write it in an action, or keep the store on the TS runtime with \`portable: false\`.`,
      )
    return this.fnBodyValue(f, scope, [])
  }

  private assign(e: Node, scope: Scope): string {
    const stored = storeAssign(this, e, scope)
    if (stored !== undefined) return stored
    const target = unwrapTs(e.left)
    // ctx.locals.x = v
    if (target.type === 'MemberExpression' && !target.computed) {
      const o = unwrapTs(target.object)
      if (o.type === 'MemberExpression' && !o.computed && o.property.name === 'locals') {
        const root = unwrapTs(o.object)
        const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
        if (b?.kind === 'ctx')
          return `${b.rust}.set_local(${rustStr(target.property.name)}, ${this.expr(e.right, scope)});`
      }
      return this.fail(
        e,
        'Mutating objects is not portable: build a new object (`{ ...obj, key: value }`).',
      )
    }
    if (target.type !== 'Identifier') this.fail(e, 'This assignment is not portable.')
    this.held(target, e.right)
    const b = scope.get(target.name)
    if (b?.kind === 'state') {
      const ops: Record<string, string> = {
        '+=': 'add',
        '-=': 'sub',
        '*=': 'mul',
        '/=': 'div',
        '%=': 'rem',
      }
      const right = unwrapTs(e.right)
      const left = right.type === 'BinaryExpression' ? unwrapTs(right.left) : undefined
      const increment =
        e.operator === '=' && left?.type === 'Identifier' && left.name === target.name
      const v = this.expr(increment ? right.right : right, scope)
      if (v.includes(`${b.rust}.get(`)) {
        if (e.operator === '=') return stateTransform(this, b, right, scope)
        this.fail(e, 'Use a simple increment or an app store for a read-modify-write operation.')
      }
      if (!increment && e.operator === '=') return `${b.rust}.set(${b.init}, ${v});`
      const op = ops[increment ? `${right.operator}=` : e.operator]
      if (!op) this.fail(e, `\`${e.operator}\` is not portable on module state.`)
      return `${b.rust}.update(${b.init}, fyrqo::js::${op}, &${v});`
    }
    if (b?.kind === 'value' && b.text) return `${b.text}.push(&${this.expr(e.right, scope)});`
    if (b?.kind !== 'value' || !b.mutable)
      this.fail(e, `\`${target.name}\` can't be assigned (declare it with \`let\`).`)
    const v = this.expr(e.right, scope)
    const ops: Record<string, string> = {
      '+=': 'add',
      '-=': 'sub',
      '*=': 'mul',
      '/=': 'div',
      '%=': 'rem',
    }
    if (e.operator === '=') return `${b.rust} = ${v};`
    if (e.operator === '??=') return `if ${b.rust}.is_nullish() { ${b.rust} = ${v}; }`
    if (e.operator === '||=') return `if !${b.rust}.truthy() { ${b.rust} = ${v}; }`
    if (e.operator === '&&=') return `if ${b.rust}.truthy() { ${b.rust} = ${v}; }`
    const op = ops[e.operator as string]
    if (!op) this.fail(e, `\`${e.operator}\` is not portable.`)
    return `${b.rust} = fyrqo::js::${op}(&${b.rust}, &${v});`
  }

  /** Whether `node` is a response `response()` compiles (`json()`, `problem()`, `new Response()`, one bound). */
  isResponse(node: Node, scope: Scope): boolean {
    const e = unwrapTs(node)
    if (e.type === 'AwaitExpression') return this.isResponse(e.argument, scope)
    if (e.type === 'ConditionalExpression')
      return this.isResponse(e.consequent, scope) && this.isResponse(e.alternate, scope)
    const callee =
      e.type === 'CallExpression' || e.type === 'NewExpression' ? unwrapTs(e.callee) : undefined
    if (callee?.type !== 'Identifier')
      return e.type === 'Identifier' && scope.get(e.name)?.kind === 'response'
    if (e.type === 'NewExpression') return callee.name === 'Response'
    const b = scope.get(callee.name)
    return (
      b?.kind === 'builtin' &&
      ['json', 'problem', 'openapi.file', 'openapi.paginate', 'openapi.stream'].includes(b.name)
    )
  }

  /** Whether `response()` compiles `node`: a response, `redirect()`, `error()`, `notFound()`, a hook's `resolve(ctx)`. */
  answers(node: Node, scope: Scope): boolean {
    if (this.isResponse(node, scope)) return true
    const e = unwrapTs(node)
    if (e.type === 'ConditionalExpression')
      return this.answers(e.consequent, scope) && this.answers(e.alternate, scope)
    const call = e.type === 'AwaitExpression' ? unwrapTs(e.argument) : e
    if (call.type !== 'CallExpression' || unwrapTs(call.callee).type !== 'Identifier') return false
    const b = scope.get(unwrapTs(call.callee).name)
    return b?.kind === 'resolve' || (b?.kind === 'builtin' && ANSWERS.has(b.name))
  }

  /** An endpoint's return value: `json(data, init?)`, `new Response(body, init?)`, `redirect(url)`. */
  response(node: Node, scope: Scope): string {
    const e = unwrapTs(node)
    if (e.type === 'AwaitExpression') return this.response(e.argument, scope)
    if (e.type === 'ConditionalExpression')
      return `if ${this.expr(e.test, scope)}.truthy() { ${this.response(e.consequent, scope)} } else { ${this.response(e.alternate, scope)} }`
    if (e.type === 'CallExpression' && unwrapTs(e.callee).type === 'Identifier') {
      const b = scope.get(unwrapTs(e.callee).name)
      if (b?.kind === 'resolve') return `__next.resolve(${this.ctxName(scope, e)}.clone()).await`
      if (b?.kind === 'builtin' && b.name === 'openapi.file') {
        const source = e.arguments[0]
        if (!source || !this.isResponse(source, scope))
          return this.fail(
            e,
            'A portable file download wraps a Response, for example file(new Response(text), { range:true }).',
          )
        const options = e.arguments[1] ? this.expr(e.arguments[1], scope) : U
        return `fyrqo::download::file(&${this.ctxName(scope, e)},${this.response(source, scope)},&${options})`
      }
      if (b?.kind === 'builtin' && b.name === 'openapi.paginate')
        return `fyrqo::response::paginate(&${this.ctxName(scope, e)},&${this.args(e, scope)[0] ?? U})?`
      if (b?.kind === 'builtin' && b.name === 'openapi.stream')
        return `fyrqo::response::stream(&${this.args(e, scope)[0] ?? U})?`
      if (b?.kind === 'builtin' && b.name === 'json') {
        const [data, init] = this.args(e, scope)
        return `fyrqo::bridge::json_response(&${data}, &${init ?? 'fyrqo::Value::Undefined'})?`
      }
      if (b?.kind === 'builtin' && b.name === 'problem') {
        const [status, details] = this.args(e, scope)
        return `fyrqo::schema::problem_value(&${status ?? 'fyrqo::Value::Number(500.0)'}, &${details ?? 'fyrqo::Value::Undefined'})`
      }
      if (b?.kind === 'builtin' && b.name === 'redirect')
        return `fyrqo::response::try_redirect(${this.redirectTo(e, scope)})?`
      // `error()` and `notFound()`: the error page, or problem JSON, as when thrown.
      const error = this.errorOf(e, scope)
      if (error) return `{ ${this.returnAnswer(`Err(${error})`)} }`
    }
    if (
      e.type === 'NewExpression' &&
      unwrapTs(e.callee).type === 'Identifier' &&
      unwrapTs(e.callee).name === 'Response'
    ) {
      const [body, init] = this.args(e, scope)
      return `fyrqo::bridge::response(&${body ?? 'fyrqo::Value::Null'}, &${init ?? 'fyrqo::Value::Undefined'})?`
    }
    if (e.type === 'Identifier' && scope.get(e.name)?.kind === 'response')
      return (scope.get(e.name) as { rust: string }).rust
    return this.fail(
      e,
      'Endpoints return `json(data)`, `new Response(body, init)`, `file`, `paginate`, `stream`, `problem`, `redirect`, `error` or `notFound` in portable code. Throw an answer a variable holds or a function of yours gives.',
    )
  }

  /* ------------------------------------------------------------ JSX */

  jsx(node: Node, scope: Scope): string {
    if (!this.fn.async) this.fail(node, 'JSX is only portable inside components.')
    if (node.type === 'JSXFragment') return this.fragment(node.children, scope)
    const name = node.openingElement.name
    if (isComponentTag(name)) return this.component(node, scope)
    return this.element(node, scope)
  }

  /** A fragment: each child escaped like `esc()`, so text escapes quotes too. */
  private fragment(list: Node[], scope: Scope): string {
    const parts = children(list)
    let code = '{ let mut __h = String::new();'
    for (const p of parts) {
      if (p.kind === 'text')
        code += `__h.push_str(${rustStr(escapeHtml(decodeEntities(p.text ?? '')))});`
      else code += `fyrqo::html::esc_into(&mut __h, &${this.childValue(p, scope)});`
    }
    return `${code} fyrqo::Value::html(__h) }`
  }

  /** A child as a value: text as a string, everything else compiled. */
  childValue(p: Child, scope: Scope): string {
    if (p.kind === 'text') return `fyrqo::Value::str(${rustStr(decodeEntities(p.text ?? ''))})`
    if (p.node.type === 'JSXExpressionContainer' || p.node.type === 'JSXSpreadChild') {
      this.shows(p.node.expression)
      return this.expr(p.node.expression, scope)
    }
    return this.jsx(p.node, scope)
  }

  /** A control or spread collects props once, then evaluates its body in the same rendering scope. */
  private elementTag(el: Node, scope: Scope, tag: string, attrs: Node[]): string {
    const skip = new Set(
      attrs.map(jsxAttrName).filter((name) => /^(?:ref$|client:|on[A-Z:])/.test(name)),
    )
    const props = this.props({ ...el, children: [] }, scope, skip)
    const kids = children(el.children)
    let code = `{ let __attrs = ${props};`
    if (tag === 'select') code += ' let r = r.with_selection(&__attrs);'
    if (kids.length > 0) {
      const literal = tag === 'style' || tag === 'script'
      code += ' let __children={ let mut __h=String::new();'
      for (const kid of kids) {
        if (kid.kind === 'text') {
          const text = literal
            ? decodeEntities(kid.text ?? '')
            : escapeText(kid.text ?? '').replace(/&amp;(?=[#\w]+;)/g, '&')
          code += `__h.push_str(${rustStr(text)});`
        } else {
          const child = this.childValue(kid, scope)
          if (literal) code += `__h.push_str(&fyrqo::html::raw(&${child}));`
          else {
            const helper = RAW_TEXT_ELEMENTS.has(tag)
              ? 'fyrqo::html::text_into'
              : kid.kind === 'element'
                ? 'fyrqo::html::esc_into'
                : 'r.hole'
            code += `${helper}(&mut __h, &${child});`
          }
        }
      }
      code += ' __h };'
    }
    return `${code} __h.push_str(&r.element(${rustStr(tag)}, &__attrs, ${kids.length ? 'Some(__children)' : 'None'}, ${VOID_ELEMENTS.has(tag)})); }`
  }

  /** An intrinsic element tree, written into one string. */
  private element(node: Node, scope: Scope): string {
    const ops: string[] = []
    let pending = ''
    const push = (s: string): void => {
      pending += s
    }
    const flush = (): void => {
      if (pending) ops.push(`__h.push_str(${rustStr(pending)});`)
      pending = ''
    }
    const op = (code: string): void => {
      flush()
      ops.push(code)
    }
    const build = (el: Node): void => {
      const tag = jsxName(el.openingElement.name)
      const attrs: Node[] = el.openingElement.attributes
      if (
        tag === 'option' ||
        tag === 'style' ||
        (tag === 'script' && children(el.children).length > 0) ||
        attrs.some(
          (a) =>
            a.type === 'JSXSpreadAttribute' ||
            ((tag === 'select' || tag === 'textarea') && jsxAttrName(a) === 'value'),
        )
      ) {
        op(this.elementTag(el, scope, tag, attrs))
        return
      }
      push(`<${tag}`)
      let raw: string | undefined
      for (const attr of attrs) {
        let name = jsxAttrName(attr)
        if (name === 'ref' || name.startsWith('client:') || /^on[A-Z:]/.test(name)) continue
        if (name === 'className') name = 'class'
        if (name === 'htmlFor') name = 'for'
        const v = attr.value as Node | null
        if (v === null) {
          push(booleanText(name) ? ` ${name}="true"` : ` ${name}`)
          continue
        }
        if (v.type === 'Literal') {
          push(` ${name}="${escapeAttr(decodeEntities(String(v.value)))}"`)
          continue
        }
        const expr = v.type === 'JSXExpressionContainer' ? v.expression : v
        if (expr.type === 'JSXEmptyExpression') continue
        if (name === 'innerHTML' || name === 'textContent' || name === 'innerText') {
          raw =
            name === 'innerHTML'
              ? `__h.push_str(&fyrqo::html::raw(&${this.expr(expr, scope)}));`
              : `fyrqo::html::text_into(&mut __h, &${this.expr(expr, scope)});`
          continue
        }
        const lit = name === 'style' ? undefined : literal(expr)
        if (lit) {
          if (typeof lit.value === 'boolean' && booleanText(name)) push(` ${name}="${lit.value}"`)
          else if (lit.value === true) push(` ${name}`)
          else if (lit.value !== false && lit.value !== null)
            push(` ${name}="${escapeAttr(String(lit.value))}"`)
          continue
        }
        const write = tag.includes('-') ? 'r.attr' : 'fyrqo::html::attr'
        op(`__h.push_str(&${write}(${rustStr(name)}, &${this.expr(expr, scope)}));`)
      }
      push('>')
      if (VOID_ELEMENTS.has(tag)) return
      // Dynamic children are marked inside islands (`hole`), like the TS runtime does.
      const hole = RAW_TEXT_ELEMENTS.has(tag) ? 'fyrqo::html::text_into(' : 'r.hole('
      if (raw !== undefined) op(raw)
      else
        for (const kid of children(el.children)) {
          if (kid.kind === 'text')
            push(escapeText(kid.text ?? '').replace(/&amp;(?=[#\w]+;)/g, '&'))
          else if (kid.kind === 'element') build(kid.node)
          else op(`${hole}&mut __h, &${this.childValue(kid, scope)});`)
        }
      push(`</${tag}>`)
    }
    build(node)
    flush()
    return `{ let mut __h = String::new(); ${ops.join(' ')} fyrqo::Value::html(__h) }`
  }

  /** Component props as a JS object, in source order (spreads merged like `mergeProps`). */
  private props(node: Node, scope: Scope, skip: Set<string> = new Set()): string {
    const groups: string[] = []
    let entries: string[] = []
    const flush = (): void => {
      if (entries.length) groups.push(`fyrqo::Value::object(vec![${entries.join(', ')}])`)
      entries = []
    }
    for (const attr of node.openingElement.attributes as Node[]) {
      if (attr.type === 'JSXSpreadAttribute') {
        flush()
        groups.push(this.expr(attr.argument, scope))
        continue
      }
      const name = jsxAttrName(attr)
      if (skip.has(name)) continue
      const v = attr.value as Node | null
      let value: string
      if (v === null) value = 'fyrqo::Value::Bool(true)'
      else if (v.type === 'Literal')
        value = `fyrqo::Value::str(${rustStr(decodeEntities(String(v.value)))})`
      else {
        const expr = v.type === 'JSXExpressionContainer' ? v.expression : v
        if (expr.type === 'JSXEmptyExpression') value = 'fyrqo::Value::Undefined'
        else if (name === 'ref') continue
        else if (/^on[A-Z:]/.test(name) && this.callbackProp(expr, scope)) continue
        else value = this.expr(expr, scope)
      }
      entries.push(`(${rustStr(name)}.to_string(), ${value})`)
    }
    const kids = children(node.children)
    if (kids.length > 0) {
      const values = kids.map((k) => this.childValue(k, scope))
      entries.push(
        `("children".to_string(), ${values.length === 1 ? values[0] : `fyrqo::Value::array(vec![${values.join(', ')}])`})`,
      )
    }
    flush()
    if (groups.length === 0) return 'fyrqo::Value::object(Vec::<(String, fyrqo::Value)>::new())'
    const spread = node.openingElement.attributes.some((a: Node) => a.type === 'JSXSpreadAttribute')
    if (groups.length === 1)
      return spread ? `fyrqo::js::props(${groups[0]})` : (groups[0] as string)
    return `fyrqo::js::merge(vec![${groups.join(', ')}])`
  }

  /** Whether the value of an `on…` prop is a function, or may be one. The server has no use for it: it is left out. */
  private callbackProp(expr: Node, scope: Scope): boolean {
    const e = unwrapTs(expr)
    if (isFn(e)) return true
    const oneOf = (nodes: Node[]): boolean => nodes.some((n) => this.callbackProp(n, scope))
    if (e.type === 'ConditionalExpression') return oneOf([e.consequent, e.alternate])
    if (e.type === 'LogicalExpression') return oneOf([e.left, e.right])
    if (e.type === 'CallExpression') {
      // `debounce(save, 200)` and `save.bind(null, 1)` make a function of another; `price(item)` gives data.
      const callee = unwrapTs(e.callee)
      if (callee.type !== 'MemberExpression') return oneOf(e.arguments)
      return callee.property.name === 'bind' && this.callbackProp(callee.object, scope)
    }
    const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
    return b?.kind === 'closure' || b?.kind === 'fn' || b?.kind === 'rust'
  }

  private attr(node: Node, name: string): Node | null | undefined {
    for (const a of node.openingElement.attributes as Node[])
      if (a.type === 'JSXAttribute' && jsxAttrName(a) === name) {
        const v = a.value as Node | null
        if (v === null) return null
        return v.type === 'JSXExpressionContainer' ? v.expression : v
      }
    return undefined
  }

  /** The single render-function child of `<Await>`, `<For>`, `<Show>`. */
  private renderFn(node: Node): Node | undefined {
    const kids = children(node.children)
    if (kids.length !== 1 || kids[0]?.node.type !== 'JSXExpressionContainer') return undefined
    const e = unwrapTs(kids[0].node.expression)
    this.shows(e)
    return isFn(e) ? e : undefined
  }

  /** Clones the locals a closure body uses, so the closure can own them. */
  private captures(nodes: (Node | null | undefined)[], scope: Scope): string {
    const names = new Set<string>()
    for (const n of nodes) if (n) namesIn(n, names)
    let out = ''
    for (const name of names) {
      const b = scope.get(name)
      // Module constants and image imports are calls, not locals: nothing to capture.
      if (
        b &&
        (b.kind === 'value' ||
          b.kind === 'signal' ||
          b.kind === 'accessor' ||
          b.kind === 'store') &&
        /^[A-Za-z_]\w*$/.test(variableOf(b))
      )
        out += `let ${variableOf(b)} = ${variableOf(b)}.clone();`
      if (b?.kind === 'ctx' && !out.includes(`let ${b.rust} =`))
        out += `let ${b.rust} = ${b.rust}.clone();`
    }
    return out
  }

  /** `async move` region rendered by a closure: `move |r| Box::pin(async move { Ok(...) })`. */
  private region(nodes: (Node | null | undefined)[], scope: Scope, body: () => string): string {
    return `{ ${this.captures(nodes, scope)} move |r: fyrqo::Render| -> fyrqo::BoxFuture<'static, fyrqo::Result<fyrqo::Value>> { Box::pin(async move { #[allow(unused_variables)] let r = r; Ok(${body()}) }) } }`
  }

  /** The same for what an `<ErrorBoundary>` shows, once for each part of its children that fails with `e`. */
  private onError(node: Node | undefined, scope: Scope, body: () => string): string {
    const kept = this.captures([node], scope)
    return `{ ${kept} move |r: fyrqo::Render, e: fyrqo::Value| -> fyrqo::BoxFuture<'static, fyrqo::Result<fyrqo::Value>> { ${kept} Box::pin(async move { #[allow(unused_variables)] let (r, e) = (r, e); Ok(${body()}) }) } }`
  }

  private component(node: Node, scope: Scope): string {
    const name = jsxName(node.openingElement.name)
    const b = scope.get(name)
    if (b?.kind === 'builtin' && BUILTIN_FLOW.has(b.name)) return this.flow(b.name, node, scope)
    // `<Image>` from fyrqo/image: the same markup rules in Rust (`fyrqo::image`).
    if (b?.kind === 'builtin' && b.name === 'image.Image')
      return `fyrqo::image::render(&r, &${this.props(node, scope)})`
    if (b?.kind === 'component') {
      this.ctx.uses.add(b.path)
      this.calls = true
      return `${b.boxed ? boxedName(b.path) : b.path}(r.clone(), ${this.props(node, scope)}).await?`
    }
    if (b?.kind === 'npm') this.fail(node, `<${name}> comes from "${b.source}". ${HINT.npm}`)
    if (b?.kind === 'closure')
      this.fail(
        node,
        `<${name}> is defined inside a function: move it to the top level of the module.`,
      )
    return this.fail(node, `<${name}> is not a component portable code can render.`)
  }

  private flow(kind: string, node: Node, scope: Scope): string {
    const kids = children(node.children)
    const childrenValue = (s: Scope): string => {
      const values = kids.map((k) => this.childValue(k, s))
      return values.length === 0
        ? 'fyrqo::Value::Undefined'
        : values.length === 1
          ? (values[0] as string)
          : `fyrqo::Value::array(vec![${values.join(', ')}])`
    }
    const fallbackNode = this.attr(node, 'fallback')
    this.shows(fallbackNode)
    const fallback = (s: Scope): string =>
      fallbackNode ? this.expr(fallbackNode, s) : 'fyrqo::Value::Undefined'
    switch (kind) {
      case 'Suspense': {
        const kidNodes = kids.map((k) => k.node)
        return `r.suspense(${this.region(kidNodes, scope, () => childrenValue(scope))}, ${this.region([fallbackNode], scope, () => fallback(scope))}).await?`
      }
      case 'Await': {
        const value = this.attr(node, 'value')
        if (!value) this.fail(node, '<Await> needs a `value`.')
        this.waits(value)
        const render = this.renderFn(node)
        if (!render) this.fail(node, '<Await> needs a render function child: `{(value) => …}`.')
        const errorFn = this.attr(node, 'error')
        this.shows(errorFn)
        const body = (s: Scope): string => {
          const inner = s.child()
          const v = this.uid('__v')
          const bind = this.bindPattern(render.params[0], `${v}`, inner)
          let onErr = `Err(e) => return Err(fyrqo::other(e)),`
          if (errorFn) {
            const ef = unwrapTs(errorFn)
            if (!isFn(ef)) this.fail(errorFn, '`error` must be a function.')
            const es = s.child()
            const eb = this.bindPattern(
              ef.params[0],
              'fyrqo::answers::caught(fyrqo::other(e))',
              es,
              { shape: FAILED, known: 'some' },
            )
            onErr = `Err(e) => { ${eb} ${this.fnBodyValue(ef, es, [])} }`
          }
          // The error of a call goes to `error`, as that of a promise in a variable does.
          const given = this.promised(value, s)
            ? this.defer({ ...node, arguments: [value] }, s)
            : this.expr(value, s)
          return `match fyrqo::js::settle_result(${given}).await { Ok(${v}) => { ${bind} ${this.fnBodyValue(render, inner, [])} } ${onErr} }`
        }
        if (fallbackNode === undefined) return body(scope)
        return `r.suspense(${this.region([value, render, errorFn], scope, () => body(scope))}, ${this.region([fallbackNode], scope, () => fallback(scope))}).await?`
      }
      case 'Show': {
        const when = this.attr(node, 'when')
        if (!when) this.fail(node, '<Show> needs `when`.')
        const render = this.renderFn(node)
        const w = this.uid('__w')
        let then: string
        if (render && render.params.length > 0) {
          const inner = scope.child()
          const about = { known: knownOf(when, scope) ?? 'some' } as const
          then = `{ ${this.bindPattern(render.params[0], `${w}.clone()`, inner, about)} ${this.fnBodyValue(render, inner, [])} }`
        } else then = childrenValue(scope)
        return `{ let ${w} = ${this.expr(when, scope)}; if ${w}.truthy() { ${then} } else { ${fallback(scope)} } }`
      }
      case 'For': {
        const each = this.attr(node, 'each')
        if (!each) this.fail(node, '<For> needs `each`.')
        const render = this.renderFn(node)
        if (!render) this.fail(node, '<For> needs a render function child: `{(item, i) => …}`.')
        const inner = scope.child()
        const arr = this.uid('__arr')
        const out = this.uid('__out')
        const i = this.uid('__i')
        const item = this.uid('__item')
        // With `key`, the browser matches rows by key and passes the item and the position as accessors
        // (RFC 0016): on the server each row renders once, so an accessor is its value, read by calling it.
        // The key itself only matters to the browser.
        const keyed = this.attr(node, 'key') !== undefined
        const param = (p: Node | undefined, value: string, about: About = {}): string => {
          if (!p || !keyed) return this.bindPattern(p, value, inner, about)
          if (p.type !== 'Identifier')
            this.fail(
              p,
              'With `key`, `<For>` passes accessors: name them, as in `(todo) => todo().title`.',
            )
          const rust = ident(p.name)
          inner.set(p.name, { kind: 'accessor', rust })
          return `let ${rust}: fyrqo::Value = ${value};`
        }
        let bind = param(render.params[0], `${item}.clone()`)
        if (render.params[1]) bind += param(render.params[1], `fyrqo::Value::from(${i})`, NUMBER)
        const body = this.fnBodyValue(render, inner, [])
        return `{ let ${arr} = fyrqo::js::rows(${this.expr(each, scope)}); let mut ${out} = Vec::new(); for (${i}, ${item}) in ${arr}.items().iter().enumerate() { #[allow(unused_variables)] let ${i} = ${i}; ${bind} ${out}.push(${body}); } if ${out}.is_empty() && ${fallbackNode ? 'true' : 'false'} { ${fallback(scope)} } else { fyrqo::Value::array(${out}) } }`
      }
      case 'ErrorBoundary': {
        const f = fallbackNode ? unwrapTs(fallbackNode) : undefined
        const shown = (): string => {
          if (!f || !isFn(f)) return fallback(scope)
          const es = scope.child()
          const eb = this.bindPattern(f.params[0], 'e', es, THROWN)
          if (f.params[1]) es.set(f.params[1].name, { kind: 'closure', node: f })
          return `{ ${eb} ${this.fnBodyValue(f, es, [])} }`
        }
        const kidNodes = kids.map((k) => k.node)
        return `r.error_boundary(${this.region(kidNodes, scope, () => childrenValue(scope))}, ${this.onError(fallbackNode ?? undefined, scope, shown)}).await?`
      }
    }
    return this.fail(node, `<${kind}> is not supported.`)
  }
}
