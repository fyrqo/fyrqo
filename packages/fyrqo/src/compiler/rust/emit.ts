/**
 * Translates portable TypeScript/TSX into Rust over `fyrqo::Value` (JS semantics, no engine).
 * Components become async render functions producing the exact HTML the TS SSR runtime
 * produces; loaders, actions, endpoints, hooks and helpers become async Rust functions.
 * Anything outside the portable subset is a `PortableError` with a code frame.
 */

import { type AnyNode, asNode, claimOf, unwrapTs } from '../ast.ts'
import { patternNames } from '../routes.ts'
import { BUILTINS, CONSTANTS, isBuiltin } from '../targets/builtins.ts'
import type { Contexts } from '../targets/checker.ts'
import type { Comparisons } from '../targets/comparisons.ts'
import { DATE_SETS, isDateMethod, isDateSetter, setsLocal } from '../targets/dates.ts'
import { PortableError } from '../targets/errors.ts'
import {
  type Call,
  type Ending,
  type Failure,
  type Field,
  held,
  type Item,
  itemOf,
  type Known,
  type Leave,
  leaf,
  type On,
  type Place,
  type Reason,
  type RecordPart,
  type Step,
  type Value,
  WAYS,
  type Way,
} from '../targets/form.ts'
import type { Format } from '../targets/formats.ts'
import { fits, isMethod, METHODS, type Method, type MethodName } from '../targets/methods.ts'
import {
  ASSIGNMENTS,
  COMPARISONS,
  MATH_OPERATORS,
  operatorIn,
  UNARY_OPERATORS,
} from '../targets/operators.ts'
import type { Refusal } from '../targets/rule.ts'
import { foreign, hasInstead, LANGUAGE, lacking, lacks } from '../targets/rules/language.ts'
import { inherited, notPortableMethod, notWaitedFor, VALUES } from '../targets/rules/values.ts'
import type { Key, View } from '../targets/view.ts'
import { otherWay } from '../targets/ways.ts'
import { ANSWERS, leavingNames, outcomes } from './answers.ts'
import { assigned, besideIn } from './assigned.ts'
import { envBinding } from './bindings.ts'
import { bytesCall, digestedText } from './bytes.ts'
import {
  collectionCall,
  collectionGroup,
  collectionMember,
  collectionValue,
  declared,
  isCollection,
  madeBy,
} from './collections.ts'
import { connMember } from './connections.ts'
import { logged, WRITERS } from './console.ts'
import { ctxIn, ctxMember, ctxName, givenGet } from './context.ts'
import { counting } from './counting.ts'
import { readIsoDate } from './date.ts'
import { dateCall, timeIn, timeOf } from './date-values.ts'
import { isPromiseAll, responseMember, responseNames } from './fetch.ts'
import { formFields, isFormType, type ObjectTypes } from './form-types.ts'
import { formatConst, localText } from './formats.ts'
import { formField, formGet, formRead, isForm, notAsObject } from './forms.ts'
import { argumentsFor, paramsOf } from './functions.ts'
import {
  givenBuiltin,
  givenCall,
  givenStmt,
  givenWait,
  originIn,
  programCall,
  rustCall,
} from './given.ts'
import { growing } from './growing.ts'
import { pageLocale } from './i18n.ts'
import { Inlines, type Inner } from './inlined.ts'
import { handOn, type Instance, instanceAt, isHandedOn, typeNamed } from './instances.ts'
import { isFresh, isNewDate, isPlain, isSteady, knownOf } from './known.ts'
import { browserOnly, changesLater } from './later.ts'
import {
  type Alone,
  aloneIn,
  ENTERING,
  GROWING,
  GROWS,
  ORDERS,
  orderedIn,
  TAKES,
} from './lists-alone.ts'
import { keeping, keptIn } from './loop-reads.ts'
import {
  asValue,
  bindFound,
  type Found,
  foundMember,
  handedOn,
  look,
  lookInto,
  namesFound,
  patternCall,
  patternConst,
  type Written,
} from './matching.ts'
import {
  BINDING_RESULTS,
  contextMember,
  contextName,
  fieldIn,
  isHeld,
  isPartial,
  memberName,
  refusal,
  type Shape,
  sameAddress,
  sameShape,
  shapeAt,
  shapeIn,
  thrownWith,
  unwrapChain,
  withContextFields,
} from './members.ts'
import {
  fieldCallOf,
  getterOf,
  type MethodOf,
  methodCallOf,
  type OwnFn,
  pathOf,
} from './methods-of.ts'
import { ident, isLent, isLocalized, keptOf, variable } from './names.ts'
import { isNewAt, isWhole } from './new-parts.ts'
import { isFn, LOOPS, literal, namesIn } from './nodes.ts'
import { chainOf, specialIn } from './outline.ts'
import {
  builtInFailure,
  CARRIES,
  carried,
  type Failing,
  isBuiltInError,
  ownFailure,
} from './own-errors.ts'
import { jsx } from './pages.ts'
import { type Source, warnOfPassed } from './passed.ts'
import { calling, taggedCall } from './passed-on.ts'
import { block, failure, NotInRust, rust, rustStr } from './print.ts'
import { callsGiven, PROMISE_METHODS, shownIn } from './promises.ts'
import {
  giveQueries,
  isAddressIn,
  isQuery,
  queryBound,
  queryCall,
  queryDeclared,
  queryLoop,
  queryMember,
  queryValue,
  showsQuery,
} from './queries.ts'
import {
  answerOf,
  behindContext,
  bindBehind,
  CONTEXT_PART,
  cookieCall,
  headerCall,
  localIn,
  noStore,
  pagedOf,
  problemOf,
  requestCall,
  requestPart,
  responseValue,
  standardJson,
} from './request.ts'
import { placed, respelled } from './respelled.ts'
import { answers, responseOf } from './responses.ts'
import { BESIDE } from './rules/beside.ts'
import { COLLECTIONS } from './rules/collections.ts'
import { COMPONENTS, CONTEXT } from './rules/context.ts'
import { FETCH } from './rules/fetch.ts'
import { OPEN_FORMAT } from './rules/formats.ts'
import { MODULES } from './rules/modules.ts'
import { NO_PATTERNS, PATTERNS } from './rules/patterns.ts'
import { STORES } from './rules/stores.ts'
import { sortKeys } from './sorting.ts'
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
import { neverOnServer, notOnServers } from './top-level.ts'
import { boundConst, boundWait, type EnvBound, noBoundValue, type Part } from './typed-bound.ts'
import { fetchCallOn, fetchMember, fetchWait, together } from './typed-fetch.ts'
import {
  Body,
  failureIn,
  functionValue,
  localFunction,
  memberValue,
  namedCallback,
  namedFunction,
  type Ran,
} from './typed-functions.ts'
import { typedMatch } from './typed-matching.ts'
import { waitedFor } from './typed-promises.ts'
import { spoken, spokenCall } from './typed-speech.ts'
import { type Stored, storedOf, storedValue } from './typed-stores.ts'
import { indentedJson, textFunction, textMethod, textOfUnits } from './typed-texts.ts'
import { address, ENTERS, isEntering, isNewPairs, webObject } from './web-objects.ts'

export { namesIn } from './nodes.ts'
export { rustStr } from './print.ts'

export { unwrapTs }

/** The part of an object that an assignment changes. `steady`: its place may be worked out twice. */
interface Changing {
  readonly part: { readonly place: Place; readonly key: Key; readonly through?: readonly Key[] }
  readonly steady: boolean
}

/** An oxc AST node, walked dynamically: shapes are checked by `type` at each use. */
// biome-ignore lint/suspicious/noExplicitAny: the translator reads many node shapes by `type`
export type Node = { type: string; start: number; end: number } & Record<string, any>

/** What a name refers to. */
/** Finds the function that `users.byId.find` is by `['byId', 'find']`. */
export type MembersOf = (names: readonly string[]) => OwnFn | undefined

export type Binding =
  | {
      kind: 'value'
      at: Place
      mutable?: boolean
      /** Holds `await ctx.request.formData()`: an object of fields in Rust, which nothing iterates. */
      form?: boolean
      /** It is a `Map` or a `Set` that is made here, for a target with types. */
      keyed?: boolean
      /** A list that nobody else has as long as it grows (`lists-alone.ts`). */
      grows?: boolean
      /** It is an answer that is made here, whose headers may change: `const res = json(rows)`. */
      answers?: boolean
      /** The function that a member of an object at the top of a file is: `users.find`. */
      member?: MembersOf
      /** Whether the member is a value, for such an object. In Rust it is none as a whole. */
      has?: (names: readonly string[]) => boolean
      /** In Rust, the class that it is an instance of. */
      instance?: Instance
      /** Its fields that hold such a form, as its type says: `{ form: FormData }`. */
      forms?: ReadonlySet<string>
      /** Holds `form.get(name)` of such a form: a string, null, or an uploaded file (`await file.text()`). */
      field?: boolean
      /** Holds a `fetch` response: `ok`, `status`, `headers.get()`, `await text()` and `await json()` (RFC 0025). */
      response?: boolean
      /** The members it has on the Rust runtime, when Fyrqo gave it (a URL, a hook's argument). */
      shape?: Shape
      /** It is a URL, as its type says: `(url: URL) => …`. */
      address?: boolean
      /** What it always is, for a name that never gets another value. */
      known?: Known
      /** What it has of stores, for a target with types: `const order = useOrder()`. */
      stores?: Stored
      /** Holds what `.match()` gave, which code may look at and not hand on. */
      found?: Found
    }
  /** `variable`, here and below: the Rust variable that holds it. */
  | { kind: 'signal'; variable: string }
  /** A keyed `<For>` row's item or position (`todo()`, `index()`): its value, read by calling it. */
  | { kind: 'accessor'; variable: string }
  /** `boxed`: it can come to call itself, so this function, which boxes its future, is called (`recursion.ts`). */
  | { kind: 'component'; path: string; boxed?: string }
  /** `<Image>` for a target with types, and the function that draws it. */
  | { kind: 'image'; path: string }
  /** For a target with types: a component that the browser brings to life, and the path of its file. */
  | { kind: 'island'; path: string; name: string; file: string }
  /** `stays`: it runs in the JavaScript beside the program, so a call of it always waits. */
  | {
      kind: 'fn'
      path: string
      async: boolean
      params: number
      boxed?: string
      source?: Source
      /** For a method in Rust: how many parameters of it, the instance, are not given as arguments. */
      before?: number
      /** For Rust: the class that the name of a type is where the function stands. */
      classNamed?: (name: string) => Instance | undefined
      stays?: true
      /** A method that says `this`, which it loses when it is handed on: `ids.map(users.names)`. */
      hasThis?: boolean
      /** Which parameters are the context of a request, for a target with types. `params` does not count them. */
      context?: Contexts
      /** The parameters that are answers whose headers it changes, for a target with types (`answersTaken`). */
      takes?: ReadonlySet<number>
      /** What it gives is a store or a member of one, for a target with types. */
      stored?: Stored | undefined
      /** The parameters that one that stays changes: it gets a copy of each. */
      changes?: ReadonlySet<number>
    }
  | { kind: 'builtin'; name: string }
  | { kind: 'rust'; path: string /** `#[fyrqo::export]` JSON wrapper. */; wrapper?: string }
  /** A function of the program beside the server: the Rust that names it. */
  | { kind: 'program'; callee: string }
  /** `app`: the context of no request that `onStart` and `onStop` get, which holds the stores. */
  | { kind: 'ctx'; variable: string; app?: boolean }
  /** A hook's name for a field of its context: `kv` of `onStart({ kv })`. */
  | { kind: 'field'; name: string }
  /** A realtime connection (`conn` in `src/channels/*.ts` handlers). */
  | { kind: 'conn'; variable: string }
  /** For a target with types: an object of a package that has it as well, or a part of one. */
  | { kind: 'bound'; part: Part }
  | { kind: 'resolve' }
  | { kind: 'response'; variable: string }
  | {
      kind: 'closure'
      node: Node
      /** For a target with types: its value for code that runs on the server. */
      use?: ((from: Node) => Value) | undefined
      /** Where it stands, when its code is written where it is called: see `inlined.ts`. */
      inner?: Inner | undefined
    }
  /** From a package. `whole`: a module of its own, `import * as name`, from anywhere. */
  | { kind: 'npm'; source: string; name?: string; whole?: true }
  /** A class of errors, for a target with types. */
  | { kind: 'failing'; of: Failing }
  /** Another class, whose instances are made by the function `make`. */
  | { kind: 'class'; make: OwnFn; of?: Instance }
  | { kind: 'enum' }
  /** A date, of which the variable has the time. */
  | { kind: 'date'; variable: string; grows: boolean }
  /** A constant that stays JavaScript beside the program (`beside.ts`). */
  | { kind: 'stays'; name: string; why?: PortableError; shared?: Refusal; member?: MembersOf }
  | { kind: 'state'; rust: string; init: string }
  /** `preference()` from `fyrqo/store`: its `.value` is the reader's, read while rendering. */
  | { kind: 'preference'; name: string }
  /** `defineStore(…)` (RFC 0016): a store definition, used as `useStore(def)`. */
  | { kind: 'storeDef'; shape: StoreShape }
  /** `const cart = useStore(def)`: an instance (`Arc<fyrqo::store::Instance>`). */
  | { kind: 'store'; variable: string; shape: StoreShape }
  /** A store or a member of one, for a target with types. `defines`: it is what `useStore()` takes. */
  | { kind: 'stored'; of: Stored; defines?: true }
  /** Inside a store's computeds, getters and actions: one of its own names, over its slots (`__s`). */
  | { kind: 'storeLocal'; member: StoreMember }
  /** A `Map` or a `Set` of this function (`collections.ts`), or the one of a module with the name `shared`. */
  | { kind: 'collection'; is: 'Map' | 'Set'; variable: string; shared?: string; alone?: boolean }
  /** A `URLSearchParams` (`queries.ts`). `fixed`: that of an address, which code only reads. */
  | { kind: 'query'; variable: string; fixed: boolean }
  /** A `const` with a regular expression (`matching.ts`), which is written out where it is used. */
  | { kind: 'pattern'; written: Written }
  /** `const money = new Intl.NumberFormat('en', { … })` */
  | { kind: 'format'; format: Format }
  /** Not of the app: a variable for what a loop finds out about the value that `of` holds (`loop-reads.ts`). */
  | { kind: 'kept'; variable: string; of: Binding }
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
  /** Whether the module itself binds `name`, and nothing nearer does. */
  topLevel(name: string): boolean {
    return this.parent ? !this.vars.has(name) && this.parent.topLevel(name) : this.vars.has(name)
  }
  child(): Scope {
    return new Scope(this)
  }
}

/** The names that code here has of its own. */
const named = (scope: Scope): { has(name: string): boolean } => ({
  has: (name) => scope.get(name) !== undefined,
})

/** What a chain begins with: `a` of `a.b(c).d`. */
function rootOf(e: Node): Node {
  const of = unwrapTs(e)
  const next: Node | undefined = of.type === 'MemberExpression' ? of.object : of.callee
  return next && /^(Member|Call|New|Chain)Expression$/.test(of.type) ? rootOf(next) : of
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

const REACTIVE = new Set(['signal', 'computed'])
const IGNORED_CALLS = new Set(['effect', 'onMount', 'onCleanup', 'batch', 'untrack'])
/** What a component calls of `fyrqo` that has a form where the server draws it. */
export const COMPONENT_CALLS: ReadonlySet<string> = new Set([...REACTIVE, ...IGNORED_CALLS])

/** A value a member is read from, or a method is called on. */
export interface Receiver {
  value: Value
  known: Known | undefined
}

/** What is known of a value that gets a name. */
export interface About {
  /** A `let`: the name may hold another value later. */
  mutable?: boolean
  /** The members the value has on the Rust runtime, when Fyrqo gave it. */
  shape?: Shape | undefined
  known?: Known | undefined
  /** The class that it is an instance of. */
  instance?: Instance | undefined
  /** The value as the code has it, for the error when it is missing. */
  source?: string
  /** It is a posted form, as the type of what it is taken from says. */
  form?: boolean
}

/** Where the `let` of a module is. */
const moduleLet = ({ rust, init }: Extract<Binding, { kind: 'state' }>): Place => ({
  is: 'module',
  name: rust,
  start: init,
})

/** `null` or `undefined`, as the code has it. */
const isMissing = (node: Node): boolean => {
  const e = unwrapTs(node)
  return literal(e)?.value === null || (e.type === 'Identifier' && e.name === 'undefined')
}

/** A statement that only the compiler needs. */
const NOTHING: Step = { op: 'group', steps: [] }

/** The value of a signal, a computed or a row's accessor: it may change. */
const signalValue = (name: string, e: Node): Value => ({
  op: 'name',
  place: variable(name),
  changes: true,
  // What the code has tested of `item.value` before counts there.
  at: e.type === 'MemberExpression' ? e.property.start : e.start,
})

/** A signal as code has it that does not read it: its value is behind `value`. */
const signalOf = (value: Value): Value => leaf(`fyrqo::Value::signal(${rust(value)})`)

const U = 'fyrqo::Value::Undefined'

/** The call of an expression that stays JavaScript. `unused`: nobody takes its value. */
type Stay = (
  em: Emitter,
  node: Node,
  scope: Scope,
  why: PortableError,
  unused: boolean,
) => string | undefined

export interface EmitContext {
  file: string
  source: string
  /** The comparisons that stand somewhere in the file, for a target whose files are read as they are. */
  comparisons?: (at: Node) => Comparisons | undefined
  /** Notes Rust paths this module depends on (other modules, `rust:` crates). */
  uses: Set<string>
  /** Each read of a module's `let` in the code that was emitted, by its Rust: see `reads`. */
  readStates: string[]
  /** Cloudflare bindings by name → kind (`kv`, `d1`, `r2`, `queue`, `var`…), for `platform.env.X`. */
  bindings?: Record<string, string>
  /** What the app's own `bindings` put into `ctx.platform.env`, for a target with types. */
  bound?: EnvBound | undefined
  /** The app has `codecs` (RFC 0031 §6): an endpoint that returns data answers with it, written by `Accept`. */
  codecs?: boolean
  /** The object types the module declares, for the fields that hold a posted form. */
  types?: ObjectTypes
  /**
   * For a target that has a type for every value. A long literal is written out, so that it knows what is in it, and
   * what Rust has no form for is walked as well: `while`, `forEach`, `sort`, what `catch` gives.
   */
  typed?: true
  /** The method or getter of a class that the name at an offset is one of, for a target with types. */
  method?: (at: number) => MethodOf | undefined
  /** For Rust: the fields of the app's classes of errors. */
  errorFields?: ReadonlySet<string>
  /** For Rust: the class of the app that the name of a type is. */
  classNamed?: (name: string) => Instance | undefined
  /** For a target with types: whether the name at an offset is a member of an object of the app. */
  field?: (at: number) => boolean
  /** Whether the name at an offset is a signal, for a target with types. */
  holds?: (at: number) => boolean
  /** Whether all that is in what the name at an offset holds are signals. */
  holdsEach?: (at: number) => boolean
  /** What the build puts in the place of `import.meta.env.X`, where the code that is read has it still. */
  built?: ((e: Node) => Value | undefined) | undefined
  /** `ctx.locale` of every request, or `SEVERAL`. */
  lang?: string | undefined
  /** The functions in others that run on the server as well. Filled in. */
  ran?: Ran[] | undefined
  /** What only the TypeScript runtime does as the code has it, for the build's warnings. Filled in. */
  tsOnly?: string[] | undefined
  /** The call of an expression that Rust refuses, where it can stay JavaScript beside the program. */
  beside?: Stay | undefined
  /** Under which name code reads `value` again after `call` gave it to JavaScript beside the program. */
  again?: (call: Node, value: Node, scope: Scope) => string | undefined
}

/** The `Map` or the `Set` that has the method which `e` calls. */
const madeOf = (e: Node, scope: Scope): Binding | undefined => {
  const of = unwrapTs(unwrapTs(e.callee).object)
  const b = of.type === 'Identifier' ? scope.get(of.name) : undefined
  return b?.kind === 'collection' ? b : undefined
}

/** The name of the method that `e` calls, `forEach` of `list.forEach(…)`. */
const calledMethod = (e: Node): string | undefined => {
  const callee = unwrapTs(e.callee)
  return callee.type === 'MemberExpression' && !callee.computed ? callee.property.name : undefined
}

/** `e instanceof Error`, with the `Error` of JavaScript. */
const isErrorTest = (e: Node, scope: Scope): boolean =>
  e.operator === 'instanceof' && e.right.name === 'Error' && !scope.get('Error')

/** Whether `name` is a variable of the function that a block around `scope` has. */
const isOuter = (scope: Scope, name: string): boolean =>
  !scope.vars.has(name) && scope.get(name) !== undefined && !scope.topLevel(name)

/** What a `break` leaves. A `continue` only goes to a loop. */
interface Breakable {
  /** A loop has one as soon as something in it needs it. */
  label: string | undefined
  loop: boolean
  /** Its label in the code of the app. */
  name?: string | undefined
  /** Something runs after each turn of the loop. */
  updates?: boolean
}

/** The block of a `try`, a closure in Rust: what leaves it goes on from behind it. */
interface Tried {
  exit: string | undefined
  ways: { to: Breakable; how: Leave }[]
}

/** Whether `e` makes an object that does nothing before it is used: `new AbortController()`. */
const isTool = (e: Node, scope: Scope): boolean =>
  e.type === 'NewExpression' &&
  e.arguments.length === 0 &&
  /^(AbortController|EventTarget|FormData|Headers|Text(De|En)coder|Weak(Map|Set))$/.test(
    e.callee.name ?? '',
  ) &&
  !scope.get(e.callee.name)

/** Whether `e` is a variable, or a field of one: reading it does nothing else. */
function isRead(e: Node, scope: Scope): boolean {
  if (e.type === 'MemberExpression') return !e.computed && isRead(unwrapTs(e.object), scope)
  return (
    e.type === 'Identifier' &&
    /^(value|stored|signal|accessor)$/.test(scope.get(e.name)?.kind ?? '')
  )
}

/** Compiles expressions and statements of one function. */
export class Emitter {
  private n = 0
  /** What a `break` leaves, innermost last: a `switch` or a loop, and each `try` on the way there. */
  private breaks: (Breakable | Tried)[] = []
  /** The optional chains being emitted, innermost last: a `?.` that finds nullish leaves its chain with `undefined`. */
  private chains: { label: string; used: boolean }[] = []
  /** The calls of `error()`, `notFound()` and `redirect()` whose answer is not lost: see `keep`. */
  private kept = new Set<AnyNode>()
  /** The calls whose iterator goes no further than the loop, the spread or the pattern that reads it. */
  iterated = new Set<AnyNode>()
  /** The `URLSearchParams` whose text is wanted: `${params}`. */
  shown = new Set<AnyNode>()
  /** The names of objects with functions of which only a value is read: `limits` in `limits.max`. */
  private readonly readIn = new Set<Node>()
  /** The calls that a function ends with. */
  private readonly last = new Set<Node>()
  /** What code only looks at, a member of it or whether it is there: see `look`. */
  readonly looked = new Set<AnyNode>()
  /** Whether the `<select>` around what is written has a `value`, or `undefined` outside of one. */
  selecting: 'value' | 'plain' | undefined
  /** The calls that note where they found something, with the variable for it. */
  readonly indexed = new Map<AnyNode, string>()
  /** The calls of async functions whose promise something waits for, and the functions whose caller does: see `waits`. */
  readonly waited = new Set<AnyNode>()
  /** How many `try` of a target with types are around what is walked. */
  private tries = 0
  /** The declarators whose text a loop adds to: see `growing.ts`. */
  private grows = new Set<AnyNode>()
  /** The statements of the block that is written now. */
  private standing: readonly Node[] = []
  /** The calls of functions in this one that are written where they are called. */
  private readonly inlines = new Inlines(this)
  /** What is worked out together with an assignment or a call in an expression: see `assigned.ts`. */
  readonly beside = new Map<AnyNode, readonly AnyNode[]>()
  /** The declarators whose list nobody else has while it grows. */
  readonly alone = new Map<AnyNode, Alone>()
  /** What gives a name to a part of such a list that changes: declarators and loops. */
  private readonly views = new Set<AnyNode>()
  /** The calls that order such a list, of which nothing but what they give is seen after. */
  private ordered = new Set<AnyNode>()
  /** The declarators whose variables hold only numbers: see `counting.ts`. */
  private counted: ReturnType<typeof counting> | undefined
  /** The statements of the function. */
  body: Node[] | undefined
  /** The body whose statements are written now, in a target that has functions in others. */
  private within: Body | undefined
  /** The variables the function returns or throws, read at its first block. */
  private leaving: Set<unknown> | undefined
  /** The parts of chains being emitted: what is refused in one stays with the whole chain, not by itself. */
  private links = new Set<AnyNode>()
  /** The expression of a statement, whose value nobody takes. */
  unused: Node | undefined
  /** The function calls one of the app, or renders a component: so it may be on its way to itself. */
  calls = false
  constructor(
    readonly ctx: EmitContext,
    readonly fn: FnState,
  ) {}

  changesLater(name: string, made: Node): boolean {
    return changesLater(name, made, this.body ?? [])
  }

  /** An emitter for work that runs apart from the function, such as what `ctx.defer` takes. */
  task(): Emitter {
    return new Emitter(this.ctx, { async: true, ret: [{ kind: 'fn' }], island: false })
  }

  fail(node: Node, refusal: Refusal): never {
    throw new PortableError(refusal, this.ctx.file, this.ctx.source, node.start)
  }

  /** Fails on arguments past the `max` the Rust build passes on, rather than dropping them. */
  arity(e: Node, max: number, call: string): void {
    const extra = (e.arguments as Node[])[max]
    if (!extra) return
    const takes = max === 0 ? 'no arguments' : max === 1 ? 'one argument' : `up to ${max} arguments`
    this.fail(extra, LANGUAGE.extraArgument(call, takes))
  }

  /** A function's Rust, which asks first whether the thread has stack left: see `functionBody`. */
  guarded(body: string): string {
    return this.calls ? `fyrqo::stack::check()?; ${body}` : body
  }

  uid(prefix: string): string {
    return `${prefix}${this.n++}`
  }

  /** Stops the build where nothing waits for the async function's call `e`. */
  private settles(e: Node): void {
    if (!this.fn.async || !this.waited.has(e))
      this.fail(e, notWaitedFor(calledMethod(e) ?? unwrapTs(e.callee).name, this.fn.async))
  }

  /** The `Result` of an async function's call `e`, which something has to wait for. */
  settled(e: Node, code: string): string {
    this.settles(e)
    return `${code}.await`
  }

  /** Notes that something waits for the promise that `node` gives, in this function or in the one it is handed to. */
  waits(node: Node | null | undefined): void {
    for (const call of callsGiven(node)) this.waited.add(call)
  }

  /** The same for a value that the page shows: it waits for each promise in it. */
  shows(node: Node | null | undefined): void {
    for (const given of shownIn(node)) this.waited.add(given)
  }

  /** The same for what the function gives: its caller waits, or the page that shows a component. */
  gives(node: Node | null | undefined): void {
    if (this.fn.render) this.shows(node)
    else this.waits(node)
  }

  /** The same for a `return`. A `try` around it does not wait: its `catch` never hears of what fails later. */
  private returns(node: Node | null | undefined): void {
    if (this.tries > 0) return
    const from = [...this.fn.ret].reverse().find((r) => r.kind !== 'try' || !r.last)
    if (from?.kind === 'label') {
      if (from.shown) this.shows(node)
    } else if (from?.kind !== 'try') this.gives(node)
  }

  /** Whether `node` gives the promise of an async function, of the app or a Rust one. */
  promised(node: Node, scope: Scope): boolean {
    return callsGiven(node).some((call: Node) => {
      const b = scope.get(unwrapTs(call.callee).name)
      return (
        (b?.kind === 'fn' && b.async) ||
        (b?.kind === 'rust' && b.wrapper !== undefined) ||
        b?.kind === 'program'
      )
    })
  }

  /**
   * `a?.b.c(d)`: a labeled block that each `?.` of the chain leaves with `undefined` when its value is nullish,
   * so the rest of the chain, its arguments included, never runs (ECMAScript short-circuits the whole chain).
   */
  private chain(e: Node, scope: Scope): Value {
    const chain = { label: this.uid('__chain'), used: false }
    this.chains.push(chain)
    try {
      const value = this.value(e.expression, scope)
      return chain.used ? { op: 'chain', label: chain.label, value } : value
    } finally {
      this.chains.pop()
    }
  }

  /** The value of `obj` in `obj.x`, `obj[x]` or `obj.m()`: checked first when the link is `?.`. */
  link(obj: Node, optional: unknown, scope: Scope, at: Node): Receiver {
    look(this, obj)
    const on = this.holder(obj, scope)
    if (optional !== true) return on
    const chain = this.chains[this.chains.length - 1]
    if (!chain) return this.fail(at, LANGUAGE.optionalChain())
    chain.used = true
    return {
      value: { op: 'maybe', value: on.value, name: this.uid('__oc'), label: chain.label },
      known: on.known ?? 'some',
    }
  }

  /** The value of `node`, to read members of it: `app` of `onStart(app)` is a value for nothing else. */
  private holder(node: Node, scope: Scope): Receiver {
    if (this.ctx.ran && claimOf(node)) return { value: this.value(node, scope), known: 'some' }
    const e = unwrapTs(node)
    const known = knownOf(e, scope)
    const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
    return { value: b?.kind === 'value' ? this.named(e, b, scope) : this.value(node, scope), known }
  }

  /** The value that the name `e` holds. */
  private named(e: Node, b: Extract<Binding, { kind: 'value' }>, scope: Scope): Value {
    if (isLocalized(b.at)) pageLocale(this, e, e.name)
    if (b.has && !this.readIn.has(e)) this.fail(e, MODULES.wholeObject(e.name))
    this.checkInstance(e, scope)
    if (b.found && !this.looked.has(e) && !this.iterated.has(e)) this.fail(e, handedOn(b.found))
    const counted = keptOf('number', e.name, scope)
    return { op: 'name', place: b.at, changes: b.mutable === true, counted, at: e.start }
  }

  /** An instance whose class nobody knows any more would be an object without its methods. */
  private checkInstance(e: Node, scope: Scope): void {
    const of = this.ctx.typed || isHandedOn(e) ? undefined : instanceAt(e, scope)
    if (of) this.fail(e, MODULES.instance(of.name))
  }

  /** A field with an instance is read by those who know its class, and one that no instance has is none of its members. */
  private checkField(e: Node, scope: Scope): void {
    this.checkInstance(e, scope)
    const method = instanceAt(e.object, scope)?.method(String(e.property.name))
    if (method) this.fail(e, LANGUAGE.functionValue())
  }

  /** What the code says at `node`, for the message of an error: `user.name`. */
  private sourceOf(node: Node, or: string): string {
    const text = this.ctx.source.slice(node.start, node.end)
    return text.length > 60 || text.includes('\n') ? or : text
  }

  calleeOf(callee: Node): string {
    return this.sourceOf(callee, `value.${callee.property.name}`)
  }

  /** `value.method(a, b)`. JavaScript looks the method up, runs the arguments, and then calls it. */
  private methodCall(e: Node, callee: Node, name: MethodName, scope: Scope): Value {
    const method: Method = METHODS[name]
    this.arity(e, method.max, `.${name}()`)
    if (method.iterator && isForm(callee.object, scope)) this.checkIterable(callee.object, scope)
    if (method.iterator && !this.iterated.has(e)) this.fail(callee.property, VALUES.iterator(name))
    if (method.changes && !this.isOwn(e, callee.object, scope))
      this.fail(callee.property, VALUES.changesArray(name))
    if (name === 'split' && !this.ctx.typed) this.emptySeparator(e.arguments[0])
    const way = operatorIn(WAYS, name)
    if (way) return this.each(e, callee, way, scope)
    const on = this.methodOn(
      this.link(callee.object, callee.optional, scope, callee),
      method,
      callee,
    )
    const args = this.args(e, scope)
    const given: Node[] = e.arguments
    const helpers =
      on.sure || given.every((a) => isPlain(a, scope))
        ? undefined
        : { on: this.uid('__r'), args: args.map(() => this.uid('__a')) }
    return { op: 'method', on, name, args, helpers, at: e.start }
  }

  /** What `method` is called on. */
  methodOn({ value, known }: Receiver, method: Method, callee: Node): On {
    return { value, known, sure: fits(method, known), shown: this.calleeOf(callee) }
  }

  /* ------------------------------------------------------------ expressions */

  /** The Rust of `node`. */
  expr(node: Node, scope: Scope): string {
    return rust(this.value(node, scope))
  }

  /** What `node` means. The walk goes on from here, in the order that JavaScript runs the parts. */
  value(node: Node, scope: Scope): Value {
    const claim = this.ctx.ran && claimOf(node)
    if (claim) {
      const value = this.value(claim.of, scope)
      if (claim.type === undefined) return { op: 'sure', value, at: claim.of.end }
      const written = this.ctx.source.slice(claim.of.end, node.end).trim()
      return { op: 'claimed', value, written, at: claim.type }
    }
    const e = unwrapTs(withContextFields(node, scope))
    if (this.iterated.has(unwrapTs(node))) this.iterated.add(e)
    const other = this.ctx.typed ? undefined : otherWay(e)
    const value = other && this.anotherWay(e, other, scope)
    if (value) return value
    if (this.ctx.beside) return this.orBeside(e, scope)
    return (this.ctx.typed && storedValue(this, e, scope)) || this.portable(e, scope)
  }

  /** The value of `other`, another way to write an expression. `undefined`: it has no form either. */
  private anotherWay(e: Node, other: Node, scope: Scope): Value | undefined {
    besideIn([other], this.beside, this.beside.get(e))
    const { beside, readStates } = this.ctx
    const before = readStates.length
    // What stays JavaScript is cut out of the source, where this is not.
    this.ctx.beside = undefined
    try {
      return this.portable(other, scope)
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      readStates.length = before
      return undefined
    } finally {
      this.ctx.beside = beside
    }
  }

  /** The value of a test, which only asks whether something is there. */
  private tested(node: Node, scope: Scope): Value {
    look(this, node)
    return this.value(node, scope)
  }

  /** The value of `node`, and whether it reads the `let` that `state` is. */
  private reads(state: string, node: Node, scope: Scope): { value: Value; own: boolean } {
    const before = this.ctx.readStates.length
    const value = this.value(node, scope)
    return { value, own: this.ctx.readStates.includes(state, before) }
  }

  /** The Rust of `node` alone: what Rust refuses in it fails, whatever could stay JavaScript. */
  inRust(node: Node, scope: Scope): string {
    const { beside } = this.ctx
    this.ctx.beside = undefined
    try {
      return this.expr(node, scope)
    } finally {
      this.ctx.beside = beside
    }
  }

  /** The Rust of `e`, or a call of it where it stays JavaScript: `dayjs(d).format('D')` as a whole. */
  private orBeside(e: Node, scope: Scope): Value {
    const inside = this.links.has(e)
    const parts = chainOf(e)
    for (const part of parts) this.links.add(part)
    const { readStates } = this.ctx
    const before = readStates.length
    try {
      return this.portable(e, scope)
    } catch (error) {
      // Nothing is left of what was emitted.
      readStates.length = before
      if (inside || !(error instanceof PortableError)) throw error
      const call = this.ctx.beside?.(this, e, scope, error, e === this.unused)
      if (call !== undefined) return leaf(call)
      // Not as a whole (it makes JSX, for one): then the last call that it goes on from.
      const last = parts.findIndex((part) => /^(Await|Call)Expression$/.test(part.type))
      if (last < 0) throw error
      for (const part of parts.slice(0, last + 1)) this.links.delete(part)
      return this.portable(e, scope)
    }
  }

  /** `e`, which stands where `test` is `value`. */
  private reached(test: Node, value: boolean, e: Node, scope: Scope): Value {
    if (neverOnServer(test, value, named(scope))) return { op: 'unreached' }
    return this.side(() => this.value(e, scope))
  }

  /**
   * What stands on one side of a test. Without a form, only the requests that get there need the JavaScript, as long as
   * a server is around that asks it.
   */
  side<T>(walk: () => T): T | Extract<Value, { op: 'lost' }> {
    if (!this.ctx.ran) return walk()
    try {
      return walk()
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      return { op: 'lost', error, at: error.start }
    }
  }

  /** `localStorage.getItem(key)`: nothing of it runs where there is no such thing. */
  private browser(e: Node, scope: Scope): Value | undefined {
    const root = rootOf(e)
    if (!this.ctx.ran || root.type !== 'Identifier' || scope.get(root.name)) return undefined
    if (!notOnServers(root.name)) return undefined
    const error = failureIn(() => this.identifier(root, scope))
    return error && { op: 'browser', name: root.name, error, at: e.start }
  }

  private portable(e: Node, scope: Scope): Value {
    const browser = /^(Member|Call|New)Expression$/.test(e.type) && this.browser(e, scope)
    if (browser) return browser
    switch (e.type) {
      case 'Literal':
        return this.literalExpr(e)
      case 'TemplateLiteral': {
        const texts = e.quasis.map((q: Node) => q.value.cooked ?? '')
        if (!this.ctx.typed) for (const x of e.expressions) showsQuery(this, x, scope)
        return {
          op: 'template',
          texts,
          values: e.expressions.map((x: Node) => this.value(x, scope)),
        }
      }
      case 'BinaryExpression':
        return this.binary(e, scope)
      case 'LogicalExpression': {
        // `a && b` is `a` only where that is missing.
        if (e.operator === '&&') look(this, e.left)
        const left = this.value(e.left, scope)
        const operator = operatorIn(['&&', '||', '??'], e.operator) ?? '??'
        const right =
          operator === '??'
            ? this.value(e.right, scope)
            : this.reached(e.left, operator === '&&', e.right, scope)
        return { op: 'logical', operator, left, right, name: this.uid('__l') }
      }
      case 'ConditionalExpression': {
        const test = this.tested(e.test, scope)
        const then = this.reached(e.test, true, e.consequent, scope)
        const otherwise = this.reached(e.test, false, e.alternate, scope)
        if (then.op === 'lost' && otherwise.op === 'lost') throw then.error
        return { op: 'choice', test, then, otherwise }
      }
      case 'UnaryExpression':
        return this.unary(e, scope)
      case 'ObjectExpression':
        return this.object(e, scope)
      case 'ArrayExpression':
        return this.array(e, scope)
      case 'BrowserFunction':
        return this.ctx.typed
          ? { op: 'function', fn: undefined, at: e.start }
          : leaf('fyrqo::Value::Function')
      case 'EmptyPlaces':
        return { op: 'places', count: this.value(e.count, scope), at: e.start }
      case 'Identifier':
        return this.identifier(e, scope)
      case 'MemberExpression':
        return this.member(e, scope)
      case 'ChainExpression':
        return this.chain(e, scope)
      case 'CallExpression':
        return this.call(e, scope)
      case 'JSXElement':
      case 'JSXFragment':
        return jsx(this, e, scope)
      case 'AwaitExpression':
        return this.awaitExpr(e, scope)
      case 'NewExpression': {
        const error = this.failureOf(e, scope)
        if (error) return { op: 'error', error, at: e.start }
        const same = this.ctx.typed ? undefined : sameAddress(e, scope)
        if (same) return this.value(same, scope)
        const all = this.ctx.typed
          ? undefined
          : (collectionValue(this, e, scope) ?? queryValue(this, e, scope))
        if (all !== undefined) return leaf(all)
        const response = this.ctx.typed && responseValue(this, e, scope)
        if (response) return response
        const keyed = this.ctx.typed ? madeBy(e, scope) : undefined
        if (keyed) {
          this.arity(e, 1, `new ${keyed}()`)
          if (e.arguments[0]) this.checkIterable(e.arguments[0], scope)
          const [from] = this.args(e, scope)
          return { op: 'keyed', map: keyed === 'Map', from, at: e.start }
        }
        const made = e.callee.type === 'Identifier' && scope.get(e.callee.name)
        if (made && made.kind === 'class') {
          this.checkInstance(e, scope)
          return this.ownCall(e, made.make, scope)
        }
        const web = this.ctx.typed ? webObject(this, e, scope) : undefined
        if (web) return web
        if (e.callee.type === 'Identifier' && e.callee.name === 'Date' && !scope.get('Date'))
          return this.newDate(e, scope)
        if (!this.ctx.typed && e.callee.name === 'RegExp' && !scope.get('RegExp'))
          this.fail(e, asValue(e, scope))
        const text = `\`new ${this.sourceOf(e.callee, '…')}()\` is not portable`
        const of = e.callee.name ?? unwrapTs(e.callee).object?.name
        return this.fail(e, lacking(of, text, LANGUAGE.newObject))
      }
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        return this.ctx.ran ? functionValue(this, e, scope) : this.fail(e, LANGUAGE.functionValue())
      case 'AssignmentExpression':
      case 'UpdateExpression':
        // An answer in a variable is a value of another kind.
        if (this.leaving?.has(unwrapTs(e.left ?? e.argument).name))
          this.fail(e, LANGUAGE.assignmentValue())
        return assigned(this, e, scope) ?? this.fail(e, LANGUAGE.assignmentValue())
      case 'TaggedTemplateExpression': {
        const call = this.ctx.typed ? undefined : taggedCall(e, scope)
        return call ? this.call(call, scope) : this.fail(e, lacks(e.type))
      }
      case 'SequenceExpression':
        return this.fail(e, LANGUAGE.comma())
      case 'ClassExpression':
        return this.fail(e, LANGUAGE.classExpression())
      case 'MetaProperty':
        return this.fail(e, LANGUAGE.importMeta())
      default:
        return this.fail(e, lacks(e.type))
    }
  }

  private literalExpr(e: Node): Value {
    if (e.regex) this.fail(e, this.ctx.typed ? NO_PATTERNS() : PATTERNS.leaves())
    if (e.value === null) return { op: 'null' }
    if (typeof e.value === 'string') return { op: 'text', value: e.value }
    if (typeof e.value === 'number') return { op: 'number', value: e.value }
    if (typeof e.value === 'boolean') return { op: 'boolean', value: e.value }
    if (typeof e.value === 'bigint') {
      if (this.ctx.typed) return { op: 'bigint', of: String(e.value), at: e.start }
      this.fail(e, LANGUAGE.bigint())
    }
    return this.fail(e, LANGUAGE.literal())
  }

  private identifier(e: Node, scope: Scope): Value {
    const name = e.name as string
    const b = scope.get(name)
    if (!b) {
      if (name === 'undefined') return { op: 'undefined' }
      if (name === 'NaN') return { op: 'number', value: Number.NaN }
      if (name === 'Infinity') return { op: 'number', value: Number.POSITIVE_INFINITY }
      if (name === 'window' || name === 'document' || name === 'globalThis')
        this.fail(e, LANGUAGE.browserGlobal(name))
      if (name === 'process') this.fail(e, LANGUAGE.process())
      return this.fail(
        e,
        lacking(name, `\`${name}\` is not defined in portable code`, LANGUAGE.global),
      )
    }
    switch (b.kind) {
      case 'value': {
        const value = this.named(e, b, scope)
        return isPartial(b.shape) ? this.fail(e, VALUES.notCopied(name)) : value
      }
      case 'signal': {
        const value = signalValue(b.variable, e)
        return this.ctx.typed ? value : signalOf(value)
      }
      case 'ctx':
        return this.fail(e, CONTEXT.copied())
      case 'state':
        this.ctx.readStates.push(b.rust)
        return { op: 'name', place: moduleLet(b), changes: true, at: e.start }
      case 'npm':
        return this.fail(e, foreign(name, b))
      case 'stays':
        if (b.why) throw b.why
        return this.fail(e, b.shared ?? BESIDE.constant(name))
      case 'collection':
        return leaf(collectionValue(this, e, scope) ?? '')
      case 'query':
        return leaf(queryValue(this, e, scope) ?? '')
      case 'pattern':
        return this.fail(e, this.ctx.typed ? NO_PATTERNS() : PATTERNS.leaves())
      case 'format':
        return this.fail(e, OPEN_FORMAT())
      case 'closure':
        return b.use?.(e) ?? this.fail(e, LANGUAGE.functionName(name))
      case 'field':
        return (
          (this.ctx.typed && requestPart(e, scope, this.ctx.lang)) ||
          this.fail(e, VALUES.notCopied(name))
        )
      case 'enum':
        return this.fail(e, LANGUAGE.enumValue())
      case 'date':
        return this.fail(e, VALUES.date())
      case 'accessor':
        return this.fail(e, COMPONENTS.accessor(name))
      case 'builtin':
        if (b.name === 'i18n.locales' && this.ctx.ran) return spoken('locales', e.start)
        if (b.name === 'i18n.locales')
          return leaf(`fyrqo::i18n::locales(${pageLocale(this, e, name)})`)
        return this.fail(e, LANGUAGE.valueHere(name))
      case 'preference':
        return this.fail(e, STORES.preferenceValue(name))
      case 'storeDef':
      case 'store':
      case 'storeLocal':
        return leaf(
          storeConst(b) ?? this.fail(e, storeValueError(b, name) ?? LANGUAGE.valueHere(name)),
        )
      case 'fn': {
        if (this.ctx.ran) return namedFunction(this, e, b)
        return this.fail(e, LANGUAGE.valueHere(name))
      }
      default:
        return this.fail(e, LANGUAGE.valueHere(name))
    }
  }

  /**
   * Whether `node` is a value that Fyrqo gives and that is no plain data: a URL, a caught error, a response, a form. A
   * copy of it would have fewer members, or none.
   */
  special(node: Node, scope: Scope): boolean {
    const e = unwrapTs(node)
    const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
    if (b?.kind === 'value' && (b.response || b.form || b.forms)) return true
    if (!this.ctx.typed && instanceAt(e, scope)) return true
    if (b && b.kind !== 'value') return b.kind === 'ctx' || b.kind === 'conn'
    return this.shapeOf(e, scope) !== undefined
  }

  /** The members of what `node` gives, when Fyrqo gives it and the Rust runtime has fewer of them. */
  private shapeOf(node: Node, scope: Scope): Shape | undefined {
    return shapeAt(
      node,
      scope,
      (e) => (this.ctx.typed ? undefined : sameShape(e, scope)) ?? this.shapeOfAwaited(e, scope),
    )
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
    // A target with types has no bindings of a host: such an object is a package's, which says what it gives.
    const isHosts = result && !this.ctx.typed && envBinding(on, scope)
    return isHosts ? BINDING_RESULTS[method ?? ''] : undefined
  }

  /** Stops the build on a member the Rust runtime does not have of a value Fyrqo gives. */
  private checkMember(e: Node, scope: Scope): void {
    const shape = this.shapeOf(e.object, scope)
    if (!shape) return
    const name = memberName(e)
    if (name === undefined && shape.refuse) this.fail(e.property, VALUES.memberName())
    if (name === undefined) return
    // `app.kv.get(k)` never gets here: it is `ctx.kv.get(k)` by now.
    const why =
      fieldIn(shape, name) === undefined ? refusal(shape, name, this.ctx) : VALUES.notCopied(name)
    if (why !== undefined) this.fail(e, why)
  }

  private items(of: Node, scope: Scope): string | undefined {
    return of.type === 'Identifier' ? keptOf('items', of.name, scope) : undefined
  }

  /** Whether `node` is a signal, as the checker of a target with types knows it by its name. */
  private isSignal(node: Node): boolean {
    const e = unwrapTs(node)
    // `input[kind]`: TypeScript is asked for names, and this has none of its own.
    const isPicked = e.type === 'MemberExpression' && e.computed
    const of = isPicked ? unwrapTs(e.object) : e
    const name = of.type === 'MemberExpression' && !of.computed ? of.property : of
    if (name.type !== 'Identifier') return false
    return (isPicked ? this.ctx.holdsEach : this.ctx.holds)?.(name.start) === true
  }

  private member(e: Node, scope: Scope): Value {
    const built = this.ctx.built?.(e)
    if (built) return built
    const { of, names } = pathOf(e)
    const whole = of.type === 'Identifier' ? scope.get(of.name) : undefined
    if (whole?.kind === 'value' && whole.has?.(names)) this.readIn.add(of)
    if (!this.ctx.typed && !e.computed && instanceAt(e.object, scope)) {
      const got = getterOf(this, e, scope)
      if (got) return got
      this.checkField(e, scope)
      handOn(e.object)
    }
    if (this.ctx.typed) noBoundValue(this, e, scope)
    const part =
      this.ctx.typed &&
      (memberValue(this, e, scope) ??
        getterOf(this, e, scope) ??
        requestPart(e, scope, this.ctx.lang) ??
        fetchMember(this, e, scope))
    if (part) return part
    const stored =
      storeMember(this, e, scope) ??
      (this.ctx.typed
        ? undefined
        : (collectionMember(this, e, scope) ??
          queryMember(this, e, scope) ??
          foundMember(this, e, scope)))
    if (stored !== undefined) return leaf(stored)
    notAsObject(this, e.object, scope)
    this.checkMember(e, scope)
    responseMember(this, e, scope)
    const given = ctxMember(this, e, scope) || connMember(this, e, scope)
    if (given)
      return this.ctx.typed ? this.fail(e, CONTEXT_PART(this.sourceOf(e, 'this'))) : leaf(given)
    const obj = unwrapTs(e.object)
    if (!e.computed) {
      const prop = e.property.name as string
      // `process.env.NODE_ENV` never gets here: it is part of the build.
      if (this.isEnvironment(obj, scope))
        return this.ctx.typed
          ? this.fail(e, LANGUAGE.process())
          : leaf(`fyrqo::platform::variable(${rustStr(prop)})`)
      if (obj.type === 'Identifier') {
        const b = scope.get(obj.name)
        if (b?.kind === 'signal' && prop === 'value') return signalValue(b.variable, e)
        if (b?.kind === 'preference' && prop === 'value') {
          if (this.ctx.typed) return { op: 'preference', name: b.name, at: e.start }
          pageLocale(this, e, obj.name)
          return leaf(`r.preference(${rustStr(b.name)})`)
        }
        if (b?.kind === 'response') this.fail(e, CONTEXT.responseChange())
        const constant = b ? undefined : operatorIn(CONSTANTS, `${obj.name}.${prop}`)
        if (constant)
          return { op: 'builtin', name: constant, args: [], known: undefined, at: e.start }
      }
      if (prop === 'value' && this.isSignal(obj)) {
        const { value } = this.link(e.object, e.optional, scope, e)
        return { op: 'holds', value, peeked: false, at: e.property.start }
      }
      const why = inherited(prop)
      if (why) this.fail(e.property, why)
      const { value, known } = this.link(e.object, e.optional, scope, e)
      const items = prop === 'length' ? this.items(obj, scope) : undefined
      return { op: 'field', of: value, known, name: prop, items, at: e.property.start }
    }
    const why = inherited(memberName(e) ?? '')
    if (why) this.fail(e.property, why)
    const { value, known } = this.link(e.object, e.optional, scope, e)
    const index = this.value(e.property, scope)
    const items = this.items(obj, scope)
    return { op: 'item', of: value, known, index, items, at: e.property.start }
  }

  args(e: Node, scope: Scope): Value[] {
    return e.arguments.map((a: Node) => {
      if (a.type === 'SpreadElement') this.fail(a, LANGUAGE.spreadArguments())
      return this.value(a, scope)
    })
  }

  /** The Rust of the arguments, for a call that has no operation yet. */
  texts(e: Node, scope: Scope): string[] {
    return this.args(e, scope).map(rust)
  }

  /** A call of a function of the app. */
  ownCall(e: Node, fn: OwnFn, scope: Scope): Call {
    this.ctx.uses.add(fn.path)
    this.calls = true
    const all = argumentsFor(e, fn.source?.fn, fn.before)
    const { context } = fn
    for (const [i, part] of context ?? []) {
      const it = all[i] && unwrapTs(all[i])
      const b = it?.type === 'Identifier' ? scope.get(it.name) : undefined
      const isApp = b?.kind === 'ctx' && b.app
      if (isApp || !it || behindContext(it, scope) !== part) this.fail(it ?? e, CONTEXT.copied())
    }
    for (const i of fn.takes ?? []) {
      const it = all[i] && unwrapTs(all[i])
      // Each has a copy here, so the one that changes has to be the only one.
      const isOnly = it && (/^(Call|New|Await)Expression$/.test(it.type) || this.last.has(e))
      if (it && !isOnly) this.fail(it, ENTERING(this.sourceOf(it, 'it'), 'headers.set'))
    }
    const given = context?.size ? all.filter((_, i) => !context.has(i)) : all
    this.giveInstances(given, fn, scope)
    const params = fn.source?.fn.params.slice(fn.before ?? 0) ?? []
    if (!this.ctx.typed) giveQueries(this, given, params, scope)
    const args = this.args({ ...e, arguments: given }, scope)
    for (const [i, arg] of given.entries()) {
      const shape = fn.source && this.shapeOf(arg, scope)
      if (fn.source && shape) warnOfPassed(fn.source, i, shape, this.ctx)
      const special = fn.stays && specialIn(this, arg, scope)
      if (special)
        this.fail(arg, BESIDE.passed(this.sourceOf(special, 'it'), this.sourceOf(e.callee, 'it')))
      if (fn.changes?.has(i) && this.ctx.again?.(e, arg, scope))
        this.fail(
          arg,
          BESIDE.shared(this.sourceOf(arg, 'it'), this.sourceOf(e.callee, 'it'), 'is given'),
        )
    }
    while (args.length < fn.params) args.push({ op: 'undefined' })
    const waits = fn.async || fn.stays === true
    if (fn.async) this.settles(e)
    // Its caller goes on without waiting in JavaScript: it has the answer at once there.
    else if (waits && (!this.fn.async || this.fn.island))
      this.fail(e, BESIDE.calls(this.sourceOf(e.callee, 'it')))
    const call: Call = { op: 'call', to: fn.boxed ?? fn.path, args, waits, at: e.start }
    return context?.size ? { ...call, context: true } : call
  }

  /** Lets an instance go to a function that says of which class it is. */
  private giveInstances(
    given: readonly Node[],
    { source, before = 0, classNamed }: OwnFn,
    scope: Scope,
  ): void {
    for (const [i, one] of given.entries()) {
      const of = this.ctx.typed ? undefined : instanceAt(one, scope)
      const [param]: Node[] = source?.fn.params.slice(before + i) ?? []
      const it = param?.type === 'TSParameterProperty' ? param.parameter : param
      const name = typeNamed(
        it?.type === 'AssignmentPattern' ? it.left.typeAnnotation : it?.typeAnnotation,
      )
      if (of && name && classNamed?.(name)?.id === of.id) handOn(one)
    }
  }

  /** Notes the calls that the function ends with, `return secured(withCors(res))`: nothing uses their arguments after it. */
  private isLast(node: Node): void {
    const e = unwrapTs(node.type === 'AwaitExpression' ? node.argument : node)
    if (e.type !== 'CallExpression') return
    this.last.add(e)
    if (e.arguments.length === 1) this.isLast(e.arguments[0])
  }

  /** The call of a function that is a value, by its name, or with `?.` where there may be none. */
  private applied(e: Node, callee: Node, scope: Scope): Value | undefined {
    const b = callee.type === 'Identifier' ? scope.get(callee.name) : undefined
    const isValue = (b?.kind === 'closure' && b.use) || b?.kind === 'value'
    if (!isValue && !(e.optional === true && callee.type === 'MemberExpression')) return undefined
    const fn = this.link(callee, e.optional, scope, e).value
    return this.apply(e, fn, LANGUAGE.calledHere(this.sourceOf(callee, 'value')), scope)
  }

  /** `why`: what to say when `fn` turns out to be no function. */
  private apply(e: Node, fn: Value, why: Refusal, scope: Scope): Value {
    return { op: 'apply', fn, args: this.args(e, scope), why, at: e.start }
  }

  private call(e: Node, scope: Scope): Value {
    const callee = unwrapTs(e.callee)
    // `f?.()` asks whether `f` is a function: every one portable code can call exists, and a method of a value
    // that is not a string or an array has no Rust equivalent to look for.
    const applied = this.inlines.call(e, scope) ?? (this.ctx.ran && this.applied(e, callee, scope))
    if (applied) return applied
    if (e.optional === true) this.fail(e, LANGUAGE.optionalCall())
    if (isFn(callee) && !callee.async && !callee.generator)
      if (callee.params.length === 0 && e.arguments.length === 0)
        return this.fnBodyValue(callee, scope.child())
    if (this.ctx.typed) {
      noBoundValue(this, e, scope)
      noStore(this, e, scope)
    }
    const own = methodCallOf(this, e, scope)
    if (own) return own
    const part =
      this.ctx.typed &&
      (bytesCall(this, e, scope) ??
        requestCall(this, e, scope) ??
        cookieCall(this, e, scope) ??
        fetchCallOn(this, e, scope) ??
        fieldCallOf(this, e, scope))
    if (part) return part
    const digest = this.ctx.typed ? undefined : digestedText(this, e, scope)
    if (digest) return digest
    const match = this.ctx.ran && typedMatch(this, e, scope)
    if (match) return match
    const stored =
      storeCall(this, e, scope) ??
      (this.ctx.typed
        ? undefined
        : (collectionCall(this, e, scope) ??
          queryCall(this, e, scope) ??
          patternCall(this, e, scope)))
    if (stored !== undefined) return leaf(stored)
    if (callee.type === 'Identifier') return this.namedCall(callee.name, e, scope)
    if (callee.type === 'MemberExpression' && !callee.computed) {
      const given = givenCall(this, e, callee, scope)
      if (given) return leaf(given)
      const method = callee.property.name as string
      const obj = unwrapTs(callee.object)
      const held = obj.type === 'Identifier' ? scope.get(obj.name) : undefined
      if (held?.kind === 'signal' && method === 'peek' && e.arguments.length === 0)
        return signalValue(held.variable, e)
      if (method === 'peek' && e.arguments.length === 0 && this.isSignal(obj)) {
        const { value } = this.link(callee.object, callee.optional, scope, e)
        return { op: 'holds', value, peeked: true, at: e.start }
      }
      if (obj.type === 'Identifier' && !scope.get(obj.name)) {
        const g = this.staticCall(obj.name, method, e, scope)
        if (g) return g
      }
      const date = this.ctx.typed ? undefined : dateCall(this, e, scope)
      if (date) return date
      const read = method === 'get' && !this.ctx.typed ? givenGet(this, e, obj, scope) : undefined
      if (read) return leaf(read)
      if (
        !this.ctx.typed &&
        method === 'toISOString' &&
        obj.type === 'NewExpression' &&
        unwrapTs(obj.callee).type === 'Identifier' &&
        unwrapTs(obj.callee).name === 'Date'
      )
        return this.isoDate(obj, e, scope)
      if (this.ctx.typed && isDateMethod(method) && e.arguments.length === 0) {
        const { value } = this.link(callee.object, callee.optional, scope, e)
        return { op: 'dateMethod', of: value, name: method, at: e.start }
      }
      const on = (): Value => this.link(callee.object, callee.optional, scope, e).value
      const read1 = this.ctx.typed ? textMethod(this, method, e, on, scope) : undefined
      if (read1) return read1
      const localized = this.ctx.typed && localText(this, e, callee, scope)
      if (localized) return localized
      if (isMethod(method)) return this.methodCall(e, callee, method, scope)
      if (method === 'sort') return this.sort(e, callee, scope)
      // Copies, which leave the list as it is.
      if (method === 'toSorted') return this.ordering(e, callee, scope)
      if (method === 'toSpliced') return this.without(e, 'splice', callee.object, scope)
      const [key, more]: Node[] = e.arguments
      if (
        this.ctx.typed &&
        (method === 'get' || method === 'has' || method === 'getAll') &&
        key &&
        !more
      ) {
        const { value } = this.link(callee.object, callee.optional, scope, e)
        return { op: 'entry', way: method, of: value, key: this.value(key, scope), at: e.start }
      }
      if (method === 'peek' && !this.ctx.typed && !key)
        return leaf(`fyrqo::js::peek(&${this.expr(obj, scope)})?`)
      if (method === 'get') return leaf(formGet(this, e, callee, scope))
      const instead = PROMISE_METHODS.get(method)
      if (instead) this.waits(obj)
      // Report a non-portable receiver (a regex, an npm value...) before the method.
      if (!this.ctx.ran || instead) this.value(obj, scope)
      if (instead) this.fail(callee.property, VALUES.promiseMethod(method, instead))
      if (method === 'text') this.fail(callee.property, VALUES.text())
      if (method === 'arrayBuffer' || method === 'bytes' || method === 'stream')
        this.fail(callee.property, VALUES.bytes(method))
      if (this.ctx.ran) {
        const why = notPortableMethod(method)
        return this.apply(e, this.member(callee, scope), why, scope)
      }
      return this.fail(callee.property, notPortableMethod(method))
    }
    // `ways[by](order)`
    if (this.ctx.ran && callee.type === 'MemberExpression')
      return this.apply(e, this.value(e.callee, scope), LANGUAGE.unnamedCall(), scope)
    return this.fail(e, LANGUAGE.unnamedCall())
  }

  /** `f(a, b)`: a function of the app, or one that is there everywhere. */
  private namedCall(name: string, e: Node, scope: Scope): Value {
    const b = scope.get(name)
    if (b?.kind === 'fn') return this.ownCall(e, b, scope)
    if (b?.kind === 'rust') {
      return leaf(rustCall(this, e, b, scope))
    }
    if (b?.kind === 'program') return leaf(programCall(this, e, b, scope))
    if (b?.kind === 'builtin') return this.builtinCall(b.name, e, scope)
    if (b?.kind === 'accessor' && e.arguments.length === 0) return signalValue(b.variable, e)
    if (b?.kind === 'component') this.fail(e, COMPONENTS.call())
    if (b?.kind === 'resolve') this.fail(e, CONTEXT.resolveAwait())
    if (b?.kind === 'npm') this.fail(e, foreign(name, b))
    if (b?.kind === 'stays' && b.why) throw b.why
    if (b) this.fail(e, LANGUAGE.calledHere(name))
    if (name === 'Error') return this.answer(e, name, scope)
    return this.globalCall(name, e, scope)
  }

  /**
   * `split('')` gives the UTF-16 units of a string: an emoji, or any character outside the Basic Multilingual
   * Plane, in two halves a Rust string can't hold, so joining them back would not give the text.
   */
  private emptySeparator(sep: Node | undefined): void {
    const value = sep && literal(sep)
    if (sep && value?.value === '') this.fail(sep, VALUES.splitCharacters())
  }

  /**
   * `new Date(value).toISOString()`: a number is a time, and a string is read in the ECMAScript date-time format
   * (`fyrqo::js::date_iso`); an Invalid Date throws a RangeError, as in JavaScript. A literal the Rust build would
   * not read as JavaScript does stops the build here.
   */
  private isoDate(date: Node, call: Node, scope: Scope): Value {
    const iso = (args: Value[]): Value => ({
      op: 'builtin',
      name: 'Date.toISOString',
      args,
      known: undefined,
      at: call.start,
    })
    this.arity(call, 0, '.toISOString()')
    if (date.arguments.length === 0) return iso([])
    if (date.arguments.length > 1) this.fail(date.arguments[1], VALUES.dateParts())
    const arg: Node = date.arguments[0]
    const value = literal(arg)
    if (value && typeof value.value === 'string') {
      const text = value.value
      const read = readIsoDate(text)
      if (read.kind === 'local') this.fail(arg, VALUES.dateOffset(text))
      if (read.kind === 'format') this.fail(arg, VALUES.dateText(text))
      if (Number.isNaN(read.time)) this.fail(arg, VALUES.dateInvalid(text))
    }
    return iso([this.value(arg, scope)])
  }

  /** `new Date()`, `new Date(value)`, for a target with types. */
  private newDate(e: Node, scope: Scope): Value {
    if (!this.ctx.typed) this.fail(e, VALUES.date())
    const at: number = e.start
    if (this.ctx.typed && e.arguments.length > 1) {
      this.arity(e, 7, 'new Date()')
      return { op: 'date', way: 'parts', args: this.args(e, scope), at }
    }
    if (e.arguments.length > 1) this.fail(e.arguments[1], VALUES.dateParts())
    const now: Value = { op: 'builtin', name: 'Date.now', args: [], known: 'number', at }
    return { op: 'date', way: 'new', args: e.arguments[0] ? this.args(e, scope) : [now], at }
  }

  /** `Math.max(a, b)`, `JSON.parse(text)`, `console.log(…)`: a function of a global object. */
  private staticCall(obj: string, method: string, e: Node, scope: Scope): Value | undefined {
    const global = `${obj}.${method}`
    const way = obj === 'Math' && operatorIn(['max', 'min', 'hypot'], method)
    const spreads = e.arguments.some((a: Node) => a.type === 'SpreadElement')
    if (way && ((way === 'hypot' && this.ctx.typed) || spreads)) {
      const all = this.array({ ...e, type: 'ArrayExpression', elements: e.arguments }, scope)
      return { op: 'mostOf', way, of: all, at: e.start }
    }
    if (global === 'crypto.randomUUID') {
      this.arity(e, 0, `${global}()`)
      return { op: 'randomId', at: e.start }
    }
    if (global === 'Array.from') return this.listFrom(e, scope)
    if (global === 'String.fromCharCode') return textOfUnits(this, e, scope)
    if (global === 'URL.canParse' && this.ctx.typed) {
      const asked = address(this, e, true, scope)
      if (asked) return asked
    }
    if (method === 'groupBy' && (obj === 'Object' || (obj === 'Map' && this.ctx.typed)))
      return this.grouped(e, obj === 'Map', scope)
    if (global === 'Response.json' && this.ctx.typed) return standardJson(this, e, scope)
    const shown = global === 'JSON.stringify' ? indentedJson(this, e, scope) : undefined
    if (shown) return shown
    if (isBuiltin(global)) {
      this.arity(e, BUILTINS[global], `${global}()`)
      const [from]: Node[] = e.arguments
      const isOver =
        global === 'Object.fromEntries' &&
        (this.ctx.typed || isCollection(from, scope) || isQuery(from, scope))
      if (from && isOver) this.checkIterable(from, scope)
      const args = this.args(e, scope)
      const first: Node | undefined = obj === 'Object' ? e.arguments[0] : undefined
      notAsObject(this, first, scope)
      const known = first && knownOf(first, scope)
      return { op: 'builtin', name: global, args, known, at: e.start }
    }
    if (global === 'Math.random') this.fail(e, VALUES.random())
    if (global === 'Date.UTC' || (this.ctx.typed && global === 'Date.parse')) {
      const way = global === 'Date.UTC' ? 'UTC' : 'parse'
      this.arity(e, way === 'UTC' ? 7 : 1, `${global}()`)
      return { op: 'date', way, args: this.args(e, scope), at: e.start }
    }
    if (obj === 'Date' || obj === 'performance') this.fail(e, VALUES.dateMethod(global))
    const to = this.ctx.typed && obj === 'console' ? WRITERS.get(method) : undefined
    if (to) return { op: 'log', to, args: this.args(e, scope), at: e.start }
    if (global === 'Promise.resolve' && this.ctx.typed) {
      if (!e.arguments[0]) return { op: 'undefined' }
      this.arity(e, 1, `${global}()`)
      return this.value(e.arguments[0], scope)
    }
    if (obj === 'console') return leaf(`{ ${logged(this, e, scope, originIn(scope))} ${U} }`)
    if (hasInstead(global))
      this.fail(e, lacking(global, `\`${global}()\` is not portable`, LANGUAGE.global))
    return undefined
  }

  /** Whether `node` is `process.env`. */
  private isEnvironment(node: Node, scope: Scope): boolean {
    if (node.type !== 'MemberExpression' || node.computed || node.property.name !== 'env')
      return false
    const of = unwrapTs(node.object)
    return of.type === 'Identifier' && of.name === 'process' && !scope.get('process')
  }

  /** `Array.from(list)`, `Array.from(list, (item, index) => …)` and `Array.from({ length: n }, …)`. */
  private listFrom(e: Node, scope: Scope): Value {
    this.arity(e, 2, 'Array.from()')
    const { start, end } = e
    const [from, by]: Node[] = e.arguments
    if (!from || from.type === 'SpreadElement') return this.fail(e, LANGUAGE.spreadArguments())
    const like = unwrapTs(from)
    const [size, more]: Node[] = like.type === 'ObjectExpression' ? like.properties : []
    const isSize =
      size?.type === 'Property' && !size.computed && size.key.name === 'length' && !more
    const spread = { type: 'SpreadElement', argument: from, start, end }
    const list: Node = isSize
      ? { type: 'EmptyPlaces', count: size.value, start, end }
      : { type: 'ArrayExpression', elements: [spread], start, end }
    if (!by) return this.value(list, scope)
    const property = { type: 'Identifier', name: 'map', start: e.callee.start, end }
    const callee = { type: 'MemberExpression', object: list, property, computed: false, start, end }
    return this.methodCall({ ...e, callee, arguments: [by] }, callee, 'map', scope)
  }

  /** `Object.groupBy(list, by)` and `Map.groupBy(list, by)` */
  private grouped(e: Node, map: boolean, scope: Scope): Value {
    this.arity(e, 2, `${map ? 'Map' : 'Object'}.groupBy()`)
    const [object, by]: Node[] = e.arguments
    if (!object || !by || object.type === 'SpreadElement')
      return this.fail(e, LANGUAGE.spreadArguments())
    const { start, end } = e
    const property = { type: 'Identifier', name: 'map', start: e.callee.start, end }
    const callee = { type: 'MemberExpression', object, property, computed: false, start, end }
    const names = this.methodCall({ ...e, callee, arguments: [by] }, callee, 'map', scope)
    if (names.op !== 'each') return this.fail(e, LANGUAGE.spreadArguments())
    const list = this.uid('__all')
    const on = { ...names.on, value: held(list) }
    return {
      op: 'grouped',
      map,
      of: names.on.value,
      list,
      names: { ...names, on },
      at: start,
    }
  }

  private globalCall(name: string, e: Node, scope: Scope): Value {
    if (name === 'Boolean' && e.arguments[0]) look(this, e.arguments[0])
    // Before their arguments: a function is one of them, and the hint for that would not help.
    if (name === 'setTimeout' || name === 'setInterval') this.fail(e, LANGUAGE.timers(name))
    if (isBuiltin(name)) this.arity(e, BUILTINS[name], `${name}()`)
    if (name === 'structuredClone' && e.arguments.length === 1)
      return { op: 'clone', value: this.value(e.arguments[0], scope) }
    const read = textFunction(this, name, e, scope)
    if (read) return read
    if (name === 'String' && !this.ctx.typed && e.arguments[0])
      showsQuery(this, e.arguments[0], scope)
    let args = this.args(e, scope)
    if (name === 'fetch') this.fail(e, FETCH.waited())
    if (name === 'BigInt' && this.ctx.typed && args[0] && args.length === 1)
      return { op: 'bigint', of: args[0], at: e.start }
    if (!isBuiltin(name))
      return this.fail(
        e,
        lacking(name, `\`${name}()\` is not portable`, () => LANGUAGE.globalCall(name)),
      )
    // Walked once more, which gives its helper variables other names: the Rust of an app stays what it was.
    if (name === 'String') args = this.args(e, scope)
    return { op: 'builtin', name, args, known: undefined, at: e.start }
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

  /** The `fyrqo::Error` of what `failureOf` finds. */
  errorOf(e: Node, scope: Scope): string | undefined {
    const error = this.failureOf(e, scope)
    return error && failure(error)
  }

  /** What throwing `error(…)`, `notFound(…)`, `redirect(…)` or `new Error(…)` throws. `undefined` for anything else. */
  failureOf(e: Node, scope: Scope): Failure | undefined {
    const callee =
      e.type === 'CallExpression' || e.type === 'NewExpression' ? unwrapTs(e.callee) : undefined
    if (callee?.type !== 'Identifier') return undefined
    const text = (args: Value[], i: number, or: string): Reason => {
      const given: Node | undefined = e.arguments[i]
      return { value: args[i], sure: !!given && knownOf(given, scope) !== undefined, or }
    }
    const b = scope.get(callee.name)
    // `Error('…')` makes one too.
    if (callee.name === 'Error' && !b)
      return { is: 'error', text: text(this.args(e, scope), 0, '') }
    if (b?.kind === 'failing') return ownFailure(this, e, b.of, scope)
    if (isBuiltInError(callee.name, scope) && e.arguments.length < 2)
      return builtInFailure(this, e, callee.name, scope)
    if (e.type === 'NewExpression') return undefined
    if (b?.kind !== 'builtin' || !ANSWERS.has(b.name)) return undefined
    const args = this.args(e, scope)
    const [first, status] = args
    if (b.name === 'redirect') return { is: 'redirect', to: first, status }
    return b.name === 'notFound'
      ? { is: 'missing', text: text(args, 0, 'Not found') }
      : { is: 'answer', status: first, text: text(args, 1, 'Error') }
  }

  /** `error(…)`, `notFound(…)` or `redirect(…)` as a value: what leaves the function with it. */
  private answer(e: Node, name: string, scope: Scope): Value {
    const error = this.failureOf(e, scope)
    return error ? { op: 'error', error, at: e.start } : this.fail(e, LANGUAGE.builtinHere(name))
  }

  /** The value of the signal or the computed that `e` makes. */
  private reactive(name: string, e: Node, scope: Scope): Value {
    if (!this.fn.island) this.fail(e, COMPONENTS.islandOnly(name))
    if (name === 'signal') return this.args(e, scope)[0] ?? { op: 'undefined' }
    const f = unwrapTs(e.arguments[0])
    if (!isFn(f)) this.fail(e, COMPONENTS.computedFunction())
    // Its value is taken here, and JavaScript takes it when somebody reads it.
    for (const read of namesIn(f)) {
      const b = scope.get(read)
      const all = (b?.kind === 'collection' && !b.shared) || (b?.kind === 'query' && !b.fixed)
      if (!all && !(b?.kind === 'value' && b.mutable)) continue
      if (changesLater(read, f, this.body ?? [], browserOnly))
        this.fail(e, all ? COLLECTIONS.later(read) : CONTEXT.deferChanges(read, true))
    }
    return this.fnBodyValue(f, scope)
  }

  /** A value that the page shows at once. Of a signal it is what the signal holds. */
  visible(node: Node, scope: Scope): Value {
    const e = unwrapTs(node)
    const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
    return b?.kind === 'signal' ? signalValue(b.variable, e) : this.value(node, scope)
  }

  private builtinCall(name: string, e: Node, scope: Scope): Value {
    if (name === CARRIES) return carried(this, e, scope)
    if (REACTIVE.has(name)) {
      const value = this.reactive(name, e, scope)
      return this.ctx.typed ? value : signalOf(value)
    }
    if (IGNORED_CALLS.has(name))
      return this.fn.store || name === 'batch' || name === 'untrack'
        ? this.storeInline(e, name, scope)
        : { op: 'undefined' }
    if (this.ctx.typed && name === 'openapi.paginate') return pagedOf(this, e, scope)
    if (this.ctx.ran && name.startsWith('i18n.')) return spokenCall(this, name.slice(5), e, scope)
    const given = givenBuiltin(this, name, e, scope)
    if (given !== undefined) return leaf(given)
    switch (name) {
      case 'error':
      case 'notFound':
      case 'redirect':
        return this.kept.has(e)
          ? this.answer(e, name, scope)
          : this.fail(e, CONTEXT.answerValue(name, this.fn.store ? '' : ' or returned'))
      case 'json':
        return this.ctx.typed ? answerOf(this, e, scope) : this.fail(e, CONTEXT.jsonValue())
      case 'problem':
        return this.ctx.typed ? problemOf(this, e, scope) : this.fail(e, LANGUAGE.builtinHere(name))
      case 'useStore':
        return this.fail(e, STORES.keep())
      case 'defineStore':
        return this.fail(e, STORES.constant())
      case 'endSessions':
      case 'revalidatePath':
      case 'revalidateTag':
      case 'sign':
      case 'verifyWebhook':
      case 'fetchPublic':
        return this.fail(e, CONTEXT.mustAwait(name))
      default:
        return this.fail(e, LANGUAGE.builtinHere(name))
    }
  }

  private binary(e: Node, scope: Scope): Value {
    if (isErrorTest(e, scope))
      return { op: 'isError', value: this.value(e.left, scope), at: e.start }
    const own = e.operator === 'instanceof' ? scope.get(e.right.name) : undefined
    const isBuiltIn = e.operator === 'instanceof' && isBuiltInError(e.right.name, scope)
    const mark = own?.kind === 'failing' ? (own.of.marks[0] ?? '') : isBuiltIn && e.right.name
    if (typeof mark === 'string')
      return { op: 'isOwn', value: this.value(e.left, scope), mark, at: e.start }
    if (e.operator === 'in') {
      const key = this.value(e.left, scope)
      return { op: 'in', key, of: this.value(e.right, scope), at: e.start }
    }
    if (e.operator === 'instanceof')
      this.fail(
        e,
        lacking(e.operator, `The \`${e.operator}\` operator is not portable`, LANGUAGE.global),
      )
    // `found === null` asks whether it is there.
    if (isMissing(e.left) || isMissing(e.right))
      for (const side of [e.left, e.right]) look(this, side)
    if (e.operator === '+' && !this.ctx.typed)
      for (const side of [e.left, e.right]) showsQuery(this, side, scope)
    const side = (node: Node): Value =>
      (this.ctx.typed ? undefined : timeIn(this, e.operator, node, scope)) ??
      this.value(node, scope)
    const [left, right] = [side(e.left), side(e.right)]
    const math = operatorIn(MATH_OPERATORS, e.operator)
    if (math) return { op: 'math', operator: math, left, right, at: e.start }
    const comparison = operatorIn(COMPARISONS, e.operator)
    if (comparison) return { op: 'compare', operator: comparison, left, right, at: e.start }
    return this.fail(e, LANGUAGE.operator(e.operator))
  }

  private unary(e: Node, scope: Scope): Value {
    if (e.operator === 'delete')
      this.fail(e, lacking('delete', '`delete` is not portable', LANGUAGE.global))
    const of = e.operator === 'typeof' ? unwrapTs(e.argument) : e.argument
    if (e.operator === 'typeof' && of.type === 'Identifier' && !scope.get(of.name)) {
      // `typeof window !== 'undefined'`: browser globals don't exist on the server.
      if (notOnServers(of.name)) return { op: 'text', value: 'undefined' }
      if (of.name !== 'undefined') this.fail(of, LANGUAGE.typeOf(of.name))
    }
    if (e.operator === '!') look(this, of)
    const time = !this.ctx.typed && /^[-+]$/.test(e.operator) && timeOf(this, of, scope)
    const value = time || this.value(of, scope)
    // `~x` is what has each bit of `x` turned around.
    if (e.operator === '~')
      return {
        op: 'math',
        operator: '^',
        left: value,
        right: { op: 'number', value: -1 },
        at: e.start,
      }
    const operator = operatorIn(UNARY_OPERATORS, e.operator)
    return operator
      ? { op: 'unary', operator, value, at: e.start }
      : this.fail(e, LANGUAGE.operator(e.operator))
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
    if (this.ctx.typed) return undefined
    const table = tableOf(e, (part) => this.constant(part, scope))
    if (!table) return undefined
    const json = rustStr(table.json)
    if (table.parts.length === 0) return `fyrqo::js::from_json(${json})`
    // Each on a line of its own: one `vec!` of 500 parts that can fail takes `rustc` minutes.
    const parts = this.uid('__parts')
    const each = table.parts.map((p) => `${parts}.push(${this.expr(p, scope)});`)
    return `{ let mut ${parts} = Vec::new();\n${each.join('\n')}\nfyrqo::js::from_json_with(${json}, ${parts}) }`
  }

  private object(e: Node, scope: Scope): Value {
    const table = this.table(e, scope)
    if (table) return leaf(table)
    const parts: RecordPart[] = []
    let fields: Field[] = []
    const flush = (): void => {
      if (fields.length) parts.push({ fields })
      fields = []
    }
    for (const p of e.properties as Node[]) {
      if (p.type === 'SpreadElement') {
        flush()
        notAsObject(this, p.argument, scope)
        parts.push({ spread: this.value(p.argument, scope) })
        continue
      }
      if (p.kind !== 'init' || p.method) this.fail(p, LANGUAGE.objectMethods())
      const key = p.key.type === 'Identifier' ? p.key.name : p.key.value
      if (!p.computed && !p.shorthand && key === '__proto__') this.fail(p, LANGUAGE.prototypeKey())
      const name = p.computed ? this.value(p.key, scope) : String(key)
      const value = this.value(p.value, scope)
      const isFunction = value.op === 'function' && !p.computed
      fields.push({ name, value: isFunction ? { ...value, field: p.key.start } : value })
    }
    flush()
    return { op: 'record', parts, at: e.start }
  }

  private array(e: Node, scope: Scope): Value {
    const table = this.table(e, scope)
    if (table) return leaf(table)
    const elements: (Node | null)[] = e.elements
    const items = elements.map((el) =>
      el ? this.item(el, scope) : this.fail(e, LANGUAGE.arrayHole()),
    )
    return { op: 'list', items, at: e.start }
  }

  /** `value` or `...values`, for a list. */
  private item(el: Node, scope: Scope): Item {
    if (el.type !== 'SpreadElement') return { spread: false, value: this.value(el, scope) }
    this.checkIterable(el.argument, scope)
    return { spread: true, value: this.value(el.argument, scope) }
  }

  /**
   * Stops the build on a value the Rust build knows it cannot iterate. The types are not known here, so
   * the rest is checked when the code runs (`fyrqo::js::iterable` throws, as JavaScript does).
   */
  checkIterable(node: Node, scope: Scope): void {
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
    if (e.type === 'ObjectExpression') this.fail(e, VALUES.objectNotIterable())
    const value = literal(e)
    if (value && typeof value.value !== 'string')
      this.fail(e, VALUES.valueNotIterable(String(value.value)))
    if (e.type !== 'Identifier') return
    const b = scope.get(e.name)
    if (!b && e.name === 'undefined') this.fail(e, VALUES.valueNotIterable('undefined'))
    if (b?.kind === 'value' && b.form) this.fail(e, VALUES.formFields())
  }

  /** `await node`: an element of `Promise.all([…])`, compiled as if written awaited. */
  awaited(node: Node, scope: Scope): string {
    const e = { type: 'AwaitExpression', argument: node, start: node.start, end: node.end }
    return rust(this.awaitExpr(e, scope))
  }

  private awaitExpr(e: Node, scope: Scope): Value {
    if (!this.fn.async) this.fail(e, LANGUAGE.awaitOutside())
    const arg = unwrapTs(withContextFields(e.argument, scope))
    this.waits(arg)
    const typed =
      this.ctx.typed && (boundWait(this, arg, scope, e.start) ?? fetchWait(this, arg, scope))
    if (typed) return typed
    if (this.ctx.typed && isPromiseAll(arg, scope)) return together(this, arg, scope)
    if (this.ctx.typed) noStore(this, arg, scope)
    const given = givenWait(this, e, arg, scope)
    if (given) return { op: 'rust', code: given, waits: e.start }
    const callee = arg.type === 'CallExpression' ? unwrapTs(arg.callee) : undefined
    const b = callee?.type === 'Identifier' ? scope.get(callee.name) : undefined
    if (b?.kind === 'fn' || b?.kind === 'rust' || b?.kind === 'program')
      return this.call(arg, scope)
    if (b?.kind === 'builtin' && b.name === 'sleep') return this.builtinCall('sleep', arg, scope)
    // Nothing else of a target with types is a promise.
    if (this.ctx.typed) return this.value(arg, scope)
    // A deferred value (or any value): wait for it.
    return leaf(`fyrqo::js::settle(${this.expr(arg, scope)}).await?`)
  }

  /** `const cart = useStore(def)`: binds `cart` to the instance; undefined when `init` is no `useStore` call. */
  private storeDecl(id: Node, init: Node, scope: Scope): string | undefined {
    const used = storeUse(this, init, scope, ctxIn(scope))
    if (!used) return undefined
    if (id.type !== 'Identifier') this.fail(id, STORES.whole())
    const rust = ident(id.name)
    scope.set(id.name, { kind: 'store', variable: rust, shape: used.shape })
    return `let ${rust} = ${used.code};`
  }

  /** The callback that the method `name` is called with. */
  private inPlace(e: Node, name: string, scope?: Scope, gets = 2): Node {
    const passed = unwrapTs(e.arguments[0])
    const cb = isFn(passed) || !scope ? passed : calling(passed, scope, gets)
    if (cb && cb !== passed) {
      const around = [...(this.beside.get(e) ?? []), e.callee, ...e.arguments.slice(1)]
      besideIn([cb], this.beside, around)
    }
    if (!cb || !isFn(cb)) return this.fail(e, VALUES.callbackForm(name))
    if (cb.async) this.fail(cb, VALUES.asyncCallback())
    return cb
  }

  /** `list.map((item, index) => …)`. A callback is no value: what calls it runs its body in a loop. */
  private each(e: Node, callee: Node, way: Way, scope: Scope): Value {
    const list = this.uid('__arr')
    const out = this.uid('__out')
    const index = this.uid('__i')
    const item = this.uid('__item')
    const given = [itemOf(item), { op: 'position', name: index } as const]
    const [passed] = e.arguments
    const named =
      this.ctx.ran && way !== 'reduce' && passed && !isFn(unwrapTs(passed))
        ? namedCallback(this, passed, { method: way, given, scope })
        : undefined
    if (named) {
      const on = this.methodOn(
        this.link(callee.object, callee.optional, scope, e),
        METHODS[way],
        callee,
      )
      const helpers = { list, out, index, item, total: undefined }
      const at = e.start
      return { op: 'each', way, on, helpers, takes: [], gives: named, start: undefined, at }
    }
    // `thisArg` means nothing to an arrow function; refuse it rather than drop it.
    const cb = this.inPlace(e, way, scope, way === 'reduce' ? 3 : 2)
    const total = way === 'reduce' ? this.uid('__acc') : undefined
    const params: Node[] = cb.params
    const [ofItem, ofIndex] = total ? params.slice(1) : params
    const about = new Map(paramsOf(cb).map((of) => [of.param, of.about]))
    const aboutOf = (param: Node | undefined): About => (param && about.get(param)) ?? {}
    const inner = scope.child()
    const takes = [
      ...(total ? this.bind(params[0], held(total), inner, aboutOf(params[0])) : []),
      ...(bindFound(this, ofItem, callee.object, item, inner, cb, way) ??
        this.bind(ofItem, itemOf(item), inner, aboutOf(ofItem))),
      ...this.bind(ofIndex, { op: 'position', name: index }, inner, {
        known: 'number',
        ...aboutOf(ofIndex),
      }),
    ]
    const gives = this.fnBodyValue(cb, inner)
    const on = this.methodOn(
      this.link(callee.object, callee.optional, scope, e),
      METHODS[way],
      callee,
    )
    const start = total && e.arguments[1] ? this.value(e.arguments[1], scope) : undefined
    if (total && !start) this.fail(e, VALUES.reduceStart())
    const helpers = { list, out, index, item, total }
    return { op: 'each', way, on, helpers, takes, gives, start, at: e.start }
  }

  /** A body or a constant that is one expression, as a target writes it whose files are read as they are. */
  placed(e: Node): Node {
    const isBlock = e.type === 'BlockStatement' || e.type === 'FunctionBody'
    return this.ctx.typed || isBlock ? e : placed(e, this.ctx.comparisons)
  }

  /** The value of a function's body: an expression, or a block whose `return` gives it. */
  fnBodyValue(fn: Node, scope: Scope): Value {
    const shown = this.waited.has(fn)
    const body = this.placed(fn.body)
    if (body.type !== 'BlockStatement' && body.type !== 'FunctionBody') {
      if (shown) this.shows(body)
      return this.value(body, scope)
    }
    const label = this.uid('__cb')
    this.fn.ret.push({ kind: 'label', label, shown })
    try {
      return { op: 'body', label, steps: this.steps(body.body, scope.child()) }
    } finally {
      this.fn.ret.pop()
    }
  }

  /** Gives the names of a parameter or a declaration their values. */
  bind(p: Node | undefined, value: Value, scope: Scope, about: About = {}): Step[] {
    if (!p) return []
    const pat = p.type === 'TSParameterProperty' ? p.parameter : p
    switch (pat.type) {
      case 'Identifier':
        return [this.bindName(pat, value, scope, about)]
      case 'AssignmentPattern': {
        const name = this.uid('__d')
        const or = this.value(pat.right, scope)
        return [
          { op: 'keep', name, value: { op: 'default', value, or } },
          ...this.bind(pat.left, { op: 'helper', name, last: true }, scope, about),
        ]
      }
      case 'ObjectPattern':
        return this.bindFields(pat, this.saidOf(pat, value), scope, about)
      case 'ArrayPattern':
        return this.bindItems(pat, this.saidOf(pat, value), scope, about.mutable ?? false)
      case 'RestElement':
        return this.fail(pat, LANGUAGE.restParameter())
      default:
        return this.fail(pat, LANGUAGE.pattern())
    }
  }

  /** JSON from outside as what `const { name }: Order = await request.json()` says that it is. */
  private saidOf(pat: Node, value: Value): Value {
    const says = value.op === 'received' && asNode(pat.typeAnnotation?.typeAnnotation)
    if (!says) return value
    const written = `: ${this.ctx.source.slice(says.start, says.end)}`
    return { op: 'claimed', value, written, at: says.start }
  }

  private bindName(pat: Node, value: Value, scope: Scope, about: About): Step {
    const { mutable = false, shape } = about
    const place = variable(ident(pat.name), !mutable && isLent(value))
    // A `let` may hold another value later.
    if (mutable && isPartial(shape)) this.fail(pat, VALUES.notCopied(pat.name))
    const held = mutable
      ? {}
      : { ...(shape ? { shape } : {}), ...(about.known ? { known: about.known } : {}) }
    const type = asNode(pat.typeAnnotation?.typeAnnotation)
    const named = this.ctx.typed ? undefined : typeNamed(pat.typeAnnotation)
    const instance = about.instance ?? (named && this.ctx.classNamed?.(named))
    const isOwn = named !== undefined && (scope.get(named) || this.ctx.types?.has(named))
    if (named === 'URLSearchParams' && !isOwn) return queryBound(this, pat.name, value, scope)
    const form = about.form || isFormType(type)
    const forms = mutable ? undefined : formFields(type, this.ctx.types ?? new Map())
    scope.set(pat.name, {
      kind: 'value',
      at: place,
      mutable,
      ...held,
      ...(form ? { form } : {}),
      ...(instance && !mutable ? { instance } : {}),
      ...(forms?.size ? { forms } : {}),
      ...(named === 'URL' && !isOwn && !mutable ? { address: true } : {}),
    })
    return { op: 'let', place, changes: mutable, value, at: pat.start }
  }

  /** `{ a, b: c, ...rest }`. */
  private bindFields(pat: Node, value: Value, scope: Scope, about: About): Step[] {
    const { mutable = false, shape } = about
    const t = this.uid('__o')
    const from: Value = about.known
      ? value
      : { op: 'fields', value, shown: about.source ?? 'object', at: pat.start }
    const out: Step[] = [{ op: 'keep', name: t, value: from }]
    const forms = formFields(
      asNode(pat.typeAnnotation?.typeAnnotation),
      this.ctx.types ?? new Map(),
    )
    const names: string[] = []
    for (const prop of pat.properties as Node[]) {
      if (prop.type === 'RestElement') {
        const rest: Value = { op: 'rest', name: t, names: [...names], at: prop.start }
        out.push(...this.bind(prop.argument, rest, scope, { mutable, shape, known: 'object' }))
        continue
      }
      if (prop.computed) this.fail(prop, LANGUAGE.computedPattern())
      const key = prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value)
      names.push(key)
      const isAsked = key === 'searchParams' && !this.ctx.typed && isAddressIn(pat, shape)
      if (isAsked && prop.value.type === 'Identifier') {
        const name = prop.value.name
        out.push(queryBound(this, name, `fyrqo::js::Pairs::of(&${t})?`, scope))
        continue
      }
      const why = refusal(shape, key, this.ctx) ?? inherited(key)
      if (why !== undefined) this.fail(prop, why)
      const name = fieldIn(shape, key)
      if (name === undefined) {
        const field: Value = { op: 'field', of: held(t), known: 'some', name: key, at: prop.start }
        const about: About = {
          mutable,
          shape: shapeIn(shape, key),
          source: key,
          ...(forms.has(key) ? { form: true } : {}),
        }
        out.push(...this.bind(prop.value, field, scope, about))
      } else if (name === '' && prop.value.type === 'ObjectPattern')
        out.push(...this.bindContext(prop.value, '\0ctx', scope, mutable))
      else if (prop.value.type !== 'Identifier') this.fail(prop.value, LANGUAGE.nameKey(key))
      else
        scope.set(
          prop.value.name,
          name ? { kind: 'field', name } : { kind: 'ctx', variable: 'ctx' },
        )
    }
    return out
  }

  /** `[a, , b, ...rest]`. It iterates: a string gives its code points, and what is not iterable throws. */
  private bindItems(pat: Node, value: Value, scope: Scope, mutable: boolean): Step[] {
    const t = this.uid('__a')
    const elements: (Node | null)[] = pat.elements
    const names = elements.flatMap((el, i): Step[] => {
      if (!el) return []
      const at = el.start
      if (el.type !== 'RestElement') {
        const item: Value = { op: 'field', of: held(t), known: 'some', name: String(i), at }
        return this.bind(el, item, scope, { mutable })
      }
      const on: On = { value: held(t), known: 'list', sure: true, shown: '' }
      const args: Value[] = [{ op: 'number', value: i }]
      const rest: Value = { op: 'method', on, name: 'slice', args, helpers: undefined, at }
      return this.bind(el.argument, rest, scope, { mutable, known: 'list' })
    })
    return [{ op: 'keep', name: t, value: { op: 'items', value, at: pat.start } }, ...names]
  }

  /** `const { url, requestId } = ctx`: each name is the member of the context it stands for. */
  bindContext(pat: Node, ctx: string, scope: Scope, mutable: boolean): Step[] {
    const taken: Node[] = pat.properties
    return taken.flatMap((prop) => {
      const key: unknown = prop.computed ? undefined : (prop.key?.name ?? prop.key?.value)
      if (typeof key !== 'string') return this.fail(prop, CONTEXT.nameMembers())
      if (isHeld(key)) {
        if (prop.value.type !== 'Identifier') return this.fail(prop.value, LANGUAGE.nameKey(key))
        scope.set(prop.value.name, { kind: 'field', name: key })
        return []
      }
      const member = contextMember(ctx, key, prop)
      return this.bind(prop.value, this.value(member, scope), scope, {
        mutable,
        shape: this.shapeOf(member, scope),
        known: knownOf(member, scope),
        source: `${this.sourceOf(prop, key)}`,
      })
    })
  }

  /* ------------------------------------------------------------ statements */

  /** Emits what is inside of a loop, a `switch` or a `try`, for the `break`s in it. */
  private inside<T>(around: Breakable | Tried, emit: () => T): T {
    this.breaks.push(around)
    try {
      return emit()
    } finally {
      this.breaks.pop()
    }
  }

  /** The Rust of the statements of a block. */
  block(stmts: Node[], scope: Scope): string {
    return block(this.steps(stmts, scope))
  }

  /** What the statements of a block do. */
  steps(given: Node[], scope: Scope): Step[] {
    // A target with types has read the whole file that way.
    const stmts: Node[] = this.ctx.typed ? given : respelled(given, this.ctx.comparisons)
    this.body ??= stmts
    this.leaving ??= leavingNames(stmts)
    // A target with types of its own needs no help to tell a number.
    if (!this.ctx.typed) this.counted ??= counting(stmts, scope)
    for (const declarator of growing(stmts)) this.grows.add(declarator)
    const all = aloneIn(stmts)
    // Another name for a part of an object that changes has no form in Rust yet.
    const alone = this.ctx.typed ? all : all.filter(({ views }) => views.length === 0)
    for (const one of alone) this.alone.set(one.declarator, one)
    for (const call of orderedIn(alone)) this.ordered.add(call)
    besideIn(stmts, this.beside)
    const around = this.standing
    this.standing = stmts
    try {
      return this.written(stmts, scope)
    } finally {
      this.standing = around
    }
  }

  private written(stmts: Node[], scope: Scope): Step[] {
    if (!this.ctx.ran) return stmts.flatMap((s) => this.stmt(s, scope))
    const body = new Body(stmts)
    // A `function` is there before the statements around it run.
    for (const [i, s] of stmts.entries())
      if (s.type === 'FunctionDeclaration') this.local(s, s.id, i, body, scope)
    const around = this.within
    this.within = body
    try {
      for (const s of stmts) body.add(() => NotInRust.placed(s.start, () => this.stmt(s, scope)))
    } finally {
      this.within = around
    }
    return body.all()
  }

  /** What a `return` here leaves. */
  ending(ret: Ret | undefined = this.fn.ret.at(-1)): Ending {
    if (ret?.kind === 'label') return { from: 'body', label: ret.label }
    if (ret?.kind === 'try') return { from: 'try', response: ret.response }
    if (ret?.kind === 'before') return { from: 'hook' }
    if (this.fn.ret[0]?.kind === 'own') return { from: 'function' }
    return { from: this.fn.render ? 'component' : 'handler' }
  }

  /** Returns the `Result` of an answer, where `returnsResponse()`: an error it holds is caught by no `try` around. */
  returnAnswer(result: string): string {
    return this.fn.ret.at(-1)?.kind === 'try' ? `return Ok(Some(${result}));` : `return ${result};`
  }

  /** Whether `return` here gives a Response (endpoints, hooks) rather than a value. */
  private returnsResponse(): boolean {
    const r = this.fn.ret.at(-1)
    return r?.kind === 'endpoint' || (r?.kind === 'try' && r.response)
  }

  /** Runs `write` for what a `try` of a target with types is around. */
  private guards<T>(write: () => T): T {
    this.tries++
    try {
      return write()
    } finally {
      this.tries--
    }
  }

  private tryStmt(s: Node, scope: Scope): Step {
    const response = this.returnsResponse()
    const helpers = { result: this.uid('__try'), error: this.uid('__err') }
    const tried: Tried = { exit: undefined, ways: [] }
    const inside = (stmts: Node[], at: Scope, last: boolean): Step[] => {
      // Statements like any others: what leaves them leaves what is around them.
      if (this.ctx.typed)
        return last ? this.steps(stmts, at) : this.guards(() => this.steps(stmts, at))
      this.fn.ret.push({ kind: 'try', response, last })
      try {
        return this.inside(tried, () => this.steps(stmts, at))
      } finally {
        this.fn.ret.pop()
      }
    }
    const steps = inside(s.block.body, scope.child(), false)
    const handler = (at: Scope): Extract<Step, { op: 'try' }>['caught'] => {
      const thrown: Value = { op: 'caught', name: helpers.error }
      // What an own class of errors has more, TypeScript knows.
      const about = this.ctx.typed ? ({ known: 'some' } as const) : thrownWith(this.ctx.errorFields)
      const takes = this.bind(s.handler.param, thrown, at, about)
      return { takes, steps: inside(s.handler.body.body, at, !s.finalizer) }
    }
    const caught = s.handler ? handler(scope.child()) : undefined
    const ways = tried.ways.map(({ to, how }) => this.leaves(to, how))
    return {
      op: 'try',
      steps,
      caught,
      finally: s.finalizer ? this.steps(s.finalizer.body, scope.child()) : undefined,
      helpers,
      waits: this.fn.async,
      exit: tried.exit === undefined ? undefined : { name: tried.exit, ways },
      ending: this.ending(),
      response,
      at: s.start,
    }
  }

  /** Binds a declaration's names to what `init` gives. */
  private declare(id: Node, init: Node, scope: Scope, mutable: boolean): Step[] {
    if (this.ctx.typed && !mutable && boundConst(this, id, init, scope)) return []
    const path = this.ctx.typed && !mutable ? behindContext(init, scope) : undefined
    const part = path === undefined ? undefined : bindBehind(this, id, path, scope)
    if (part) return part
    const ctx = id.type === 'ObjectPattern' ? contextName(init, scope) : undefined
    if (ctx !== undefined) return this.bindContext(id, ctx, scope, mutable)
    if (id.type === 'ObjectPattern') notAsObject(this, init, scope)
    const found = this.ctx.typed ? undefined : namesFound(this, id, init, scope, mutable)
    if (id.type === 'ObjectPattern') lookInto(this, init, scope)
    const instance = this.ctx.typed || mutable ? undefined : instanceAt(init, scope)
    if (instance && id.type === 'Identifier') handOn(init)
    const value =
      id.type === 'ObjectPattern' ? this.holder(init, scope).value : this.value(init, scope)
    const bound = this.bind(id, value, scope, {
      mutable,
      shape: this.shapeOf(init, scope),
      known: knownOf(init, scope),
      instance,
      source: this.sourceOf(init, 'object'),
    })
    this.markHeld(id, init, scope)
    const b = found && scope.get(id.name)
    if (!found || b?.kind !== 'value') return bound
    scope.set(id.name, { ...b, found: found.found })
    return [...found.before, ...bound]
  }

  /** A function in this one, which is made where it stands when code of the server uses it. */
  private local(node: Node, id: Node, own: number, body: Body, scope: Scope): void {
    const use = localFunction(this, { node, id, name: ident(id.name), own }, body, scope)
    // One that changes nothing around it is a function there as well: see `isInPlace`.
    const inner = this.innerOf(node, scope)
    scope.set(id.name, { kind: 'closure', node, use, inner })
  }

  private innerOf(node: Node, scope: Scope): Inner {
    return { node, scope, block: this.standing }
  }

  /** Declares a text that a loop adds to: see `growing.ts`. */
  private growingText(id: Node, init: Node, scope: Scope): Step {
    const place = { is: 'text', name: ident(id.name) } as const
    const value = this.value(init, scope)
    scope.set(id.name, { kind: 'value', at: place, known: 'text' })
    return { op: 'let', place, changes: true, value, at: id.start }
  }

  /** Declares a variable that holds nothing but numbers: see `counting.ts`. */
  private countedNumber(
    id: Node,
    init: Node,
    scope: Scope,
    mutable: boolean,
    whole: boolean,
  ): Step {
    const place = { is: 'number', name: ident(id.name), whole } as const
    const value = this.value(init, scope)
    scope.set(id.name, { kind: 'value', at: place, mutable, known: 'number' })
    return { op: 'let', place, changes: mutable, value, at: id.start }
  }

  /** Notes what a declaration's names hold: a posted form, one of its fields, or a `fetch` response. */
  private markHeld(id: Node, init: Node, scope: Scope): void {
    const b = id.type === 'Identifier' ? scope.get(id.name) : undefined
    if (b?.kind === 'value' && formRead(init, scope))
      scope.set(id.name, { ...b, form: true, ...(b.mutable ? {} : { known: 'object' }) })
    else if (b?.kind === 'value' && formField(init, scope))
      scope.set(id.name, { ...b, field: true })
    for (const name of responseNames(id, init, scope)) {
      const held = scope.get(name)
      if (held?.kind === 'value') scope.set(name, { ...held, response: true })
    }
  }

  /** What a statement does. A declaration has a step for each of its variables. */
  private stmt(s: Node, scope: Scope): Step[] {
    if (s.type !== 'VariableDeclaration') return [this.oneStep(s, scope)]
    const declarations: Node[] = s.declarations
    return declarations.map((d) => {
      // A `var` in a block is the one that the function has already, where a `let` is another.
      const again = s.kind === 'var' && patternNames(d.id, []).find((name) => isOuter(scope, name))
      if (again) this.fail(d, LANGUAGE.varAgain(again))
      const steps = this.declarator(d, s.kind, scope)
      return steps.length === 1 && steps[0] ? steps[0] : { op: 'group', steps }
    })
  }

  private declarator(d: Node, kind: unknown, scope: Scope): Step[] {
    if (!d.init) {
      if (kind === 'const') this.fail(d, LANGUAGE.constValue())
      return this.bind(d.id, { op: 'undefined' }, scope, { mutable: true })
    }
    const from = withContextFields(d.init, scope)
    // What `as` and `!` say, the program has to look at.
    const init = this.ctx.ran && claimOf(from) ? from : unwrapTs(from)
    const stored = this.ctx.typed && storedOf(init, (name) => scope.get(name))
    if (stored && stored.is === 'holder') return this.holding(d.id, init, stored, kind, scope)
    if (stored && stored.is !== 'plain') {
      if (d.id.type !== 'Identifier') this.fail(d.id, STORES.whole())
      scope.set(d.id.name, { kind: 'stored', of: stored })
      return []
    }
    const used =
      this.storeDecl(d.id, init, scope) ??
      (this.ctx.typed || kind === 'var' ? undefined : declared(this, d, init, scope))
    if (used !== undefined) return [{ op: 'rust', code: used }]
    const query = this.ctx.typed || kind === 'var' ? undefined : queryDeclared(this, d, init, scope)
    if (query) {
      const { step, rest } = query
      return [step, ...(rest ? this.declare(rest, init, scope, kind === 'let') : [])]
    }
    const name: string | undefined = d.id.type === 'Identifier' ? d.id.name : undefined
    const hasPatterns = !this.ctx.typed || this.ctx.ran !== undefined
    if (kind === 'const' && hasPatterns && patternConst(d.id, init, scope)) return []
    if (kind === 'const' && this.ctx.typed && formatConst(d.id, init, scope)) return []
    if (name !== undefined && isFn(init)) {
      if (this.within) this.local(init, d.id, this.within.at, this.within, scope)
      if (this.within) return []
      scope.set(name, { kind: 'closure', node: init, inner: this.innerOf(init, scope) })
      return []
    }
    if (name !== undefined && kind === 'const' && this.ctx.ran && isTool(init, scope)) {
      // For what the browser does, as in `onCleanup(() => stop.abort())`. Nobody sees that it was made.
      const why = failureIn(() => this.value(init, scope))
      if (why) scope.set(name, { kind: 'stays', name, why })
      if (why) return []
    }
    /** What `node` calls by name. */
    const callee = (node: Node): Binding | undefined => {
      const f = node.type === 'CallExpression' ? unwrapTs(node.callee) : undefined
      return f?.type === 'Identifier' ? scope.get(f.name) : undefined
    }
    const time = kind === 'const' && !this.ctx.typed && name && timeOf(this, init, scope)
    if (time && name) {
      const place = variable(this.uid(`${ident(name)}_time`))
      const grows = this.alone.has(d)
      scope.set(name, { kind: 'date', variable: place.name, grows })
      return [{ op: 'let', place, changes: grows, value: time, at: d.id.start }]
    }
    const made = name === undefined ? undefined : callee(init)
    if (name !== undefined && made?.kind === 'builtin' && REACTIVE.has(made.name)) {
      const place = variable(ident(name))
      const value = this.reactive(made.name, init, scope)
      scope.set(name, { kind: 'signal', variable: place.name })
      return [{ op: 'let', place, changes: false, value, at: d.id.start }]
    }
    if (made?.kind === 'resolve') this.fail(init, CONTEXT.resolveKept())
    if (
      name !== undefined &&
      init.type === 'AwaitExpression' &&
      callee(unwrapTs(init.argument))?.kind === 'resolve'
    ) {
      const response = `res_${name}`
      const c = ctxName(this, scope, init)
      scope.set(name, { kind: 'response', variable: response })
      return [{ op: 'rust', code: `let mut ${response} = __next.resolve(${c}.clone()).await;` }]
    }
    if (name !== undefined && this.grows.has(d) && knownOf(init, scope) === 'text')
      return [this.growingText(d.id, init, scope)]
    const counts = this.counted?.get(d)
    if (counts) return [this.countedNumber(d.id, init, scope, kind !== 'const', counts.whole)]
    if (d.id.type === 'ArrayPattern') this.checkIterable(init, scope)
    this.held(d.id, init)
    const isKeyed = this.ctx.typed && (madeBy(init, scope) !== undefined || isNewPairs(init))
    const isMade = isNewDate(init) || isWhole(init) || unwrapTs(init).type === 'ObjectExpression'
    const alone = this.alone.get(d)
    const answers = alone !== undefined && this.answersAlone(init, alone, scope)
    const isAlone = answers || isKeyed || isMade || isFresh(init, scope) || isNewAt(init, [])
    const view = this.views.has(d) ? this.viewed(d.id, d.init, scope, scope) : undefined
    if (view) return [{ op: 'view', view, at: d.start }]
    if (name !== undefined && alone && isAlone) {
      for (const node of alone.views) this.views.add(node)
      const steps = this.declare(d.id, init, scope, true)
      const b = scope.get(name)
      if (b?.kind === 'value')
        scope.set(name, { ...b, grows: true, answers, ...(isKeyed ? { keyed: true } : {}) })
      return steps
    }
    if (isKeyed && name !== undefined) {
      const steps = this.declare(d.id, init, scope, kind !== 'const')
      const b = scope.get(name)
      if (b?.kind === 'value') scope.set(name, { ...b, keyed: true })
      return steps
    }
    return this.declare(d.id, init, scope, kind !== 'const')
  }

  /** Whether `init` makes an answer, of which only the headers change while the variable has it alone. */
  private answersAlone(init: Node, { changes }: Alone, scope: Scope): boolean {
    const e = unwrapTs(init)
    const call = e.type === 'AwaitExpression' ? unwrapTs(e.argument) : e
    if (!/^(Call|New)Expression$/.test(call.type)) return false
    const b = call.callee.type === 'Identifier' ? scope.get(call.callee.name) : undefined
    const isOther = b?.kind === 'fn' && b.stays === true
    return !isOther && changes.every(({ on, part }) => on.length === 0 && part === 'headers')
  }

  /** `const { cart, total } = useOrder()`: what is a store in the object has its name here, and the rest is a value. */
  private holding(
    id: Node,
    init: Node,
    { members }: Extract<Stored, { is: 'holder' }>,
    kind: unknown,
    scope: Scope,
  ): Step[] {
    const mutable = kind !== 'const'
    if (id.type !== 'ObjectPattern' || mutable) {
      const steps = this.declare(id, init, scope, mutable)
      const b = id.type === 'Identifier' && !mutable ? scope.get(id.name) : undefined
      if (b?.kind === 'value')
        scope.set(id.name, { ...b, stores: { is: 'holder', id: '', scope: '', members } })
      return steps
    }
    const properties: Node[] = id.properties
    const values = properties.filter((p) => {
      const of = p.computed || p.type !== 'Property' ? undefined : members.get(String(p.key.name))
      if (!of || of.is === 'holder' || p.value.type !== 'Identifier') return true
      scope.set(p.value.name, { kind: 'stored', of })
      return false
    })
    return values.length ? this.declare({ ...id, properties: values }, init, scope, false) : []
  }

  private oneStep(s: Node, scope: Scope): Step {
    switch (s.type) {
      case 'ReturnStatement':
        return this.returnStmt(s, scope)
      case 'ExpressionStatement':
        return this.exprStmt(s.expression, scope)
      case 'IfStatement': {
        const test = this.tested(s.test, scope)
        const side = (of: Node): Step[] => {
          const steps = this.side(() => this.inner(of, scope))
          return 'op' in steps ? [steps] : steps
        }
        const then = neverOnServer(s.test, true, named(scope)) ? [] : side(s.consequent)
        const isLast = !s.alternate || neverOnServer(s.test, false, named(scope))
        const otherwise = isLast ? undefined : side(s.alternate)
        return { op: 'if', test, then, otherwise }
      }
      case 'BlockStatement':
        return { op: 'block', steps: this.steps(s.body, scope.child()) }
      case 'DoWhileStatement':
      case 'ForOfStatement':
      case 'ForStatement':
      case 'WhileStatement':
        return this.loop(s, scope)
      case 'LabeledStatement':
        return LOOPS.has(s.body.type)
          ? this.loop(s.body, scope, s.label.name)
          : this.fail(s, lacks(s.type))
      case 'ThrowStatement':
        return this.throwStmt(s, scope)
      case 'FunctionDeclaration':
        // It is there already in a target that has functions in others.
        if (!this.within)
          scope.set(s.id.name, { kind: 'closure', node: s, inner: this.innerOf(s, scope) })
        return NOTHING
      case 'EmptyStatement':
      case 'TSTypeAliasDeclaration':
      case 'TSInterfaceDeclaration':
        return NOTHING
      case 'SwitchStatement':
        return this.switchStmt(s, scope)
      case 'TryStatement':
        return this.tryStmt(s, scope)
      case 'BreakStatement':
      case 'ContinueStatement':
        return this.leave(s)
      default:
        return this.fail(s, lacks(s.type))
    }
  }

  /** `break` and `continue`. */
  private leave(s: Node): Step {
    const next = s.type === 'ContinueStatement'
    // Without a label, a `continue` in a `switch` goes on with the loop around it.
    const to = [...this.breaks].reverse().find((b): b is Breakable => {
      if ('ways' in b) return false
      return s.label ? b.name === s.label.name : b.loop || !next
    })
    if (!to) return this.fail(s, lacks(s.type))
    to.label ??= this.uid('__loop')
    const { label, updates } = to
    if (next) return this.leaves(to, { op: 'next', label, ...(updates ? { updates } : {}) })
    return this.leaves(to, { op: to.loop ? 'stop' : 'leave', label })
  }

  /** `how` as it is, or a way out of the `try` that is between here and `to`. */
  private leaves(to: Breakable, how: Leave): Step {
    const tried = this.breaks
      .slice(this.breaks.indexOf(to))
      .reverse()
      .find((b) => 'ways' in b)
    if (!tried) return how
    tried.exit ??= this.uid('__exit')
    let way = tried.ways.findIndex((w) => w.to === to && w.how.op === how.op)
    if (way < 0) way = tried.ways.push({ to, how }) - 1
    return { op: 'exit', name: tried.exit, way: way + 1 }
  }

  /** A loop, with its label in the code when it has one. */
  private loop(s: Node, scope: Scope, name?: string): Step {
    const updates = s.type === 'DoWhileStatement' || !!s.update
    const loop: Breakable = { label: undefined, loop: true, name, updates }
    if (s.type === 'ForOfStatement') return this.forOf(s, loop, scope)
    if (this.ctx.typed) return this.counts(s, loop, scope)
    const kept = keptIn(s, scope)
    if (kept.length === 0) return this.counts(s, loop, scope)
    const inner = scope.child()
    const keeps = kept.map(({ name, as, of }): Step => {
      const variable = this.uid(`__${as}`)
      inner.set(`\0${as}:${name}`, { kind: 'kept', variable, of })
      return { op: 'rust', code: keeping(as, variable, of.at) }
    })
    return { op: 'block', steps: [...keeps, this.counts(s, loop, inner)] }
  }

  private counts(s: Node, loop: Breakable, scope: Scope): Step {
    if (s.type === 'ForStatement') return this.forStmt(s, loop, scope)
    if (s.type === 'WhileStatement')
      return this.repeat(s, this.value(s.test, scope), loop, scope, () => [])
    return this.repeat(s, { op: 'boolean', value: true }, loop, scope, () => {
      // The test runs after each turn, also one that a `continue` ends.
      const test = this.value(s.test, scope)
      loop.label ??= this.uid('__loop')
      const ends: Value = { op: 'unary', operator: '!', value: test, at: s.test.start }
      const then: Step[] = [{ op: 'stop', label: loop.label }]
      return [{ op: 'if', test: ends, then, otherwise: undefined }]
    })
  }

  private forOf(s: Node, loop: Breakable, scope: Scope): Step {
    if (s.await) this.fail(s, LANGUAGE.forAwait())
    const inner = scope.child()
    // Without `const` or `let` the loop leaves its last item in a variable that is there already.
    const own = s.left.type === 'VariableDeclaration' ? s.left : undefined
    const outer = own?.kind === 'var' && patternNames(own.declarations[0].id, [])
    if (!own || (outer && outer.some((name) => isOuter(inner, name))))
      this.fail(s.left, LANGUAGE.loopVariable())
    const item = this.uid('__it')
    const { id } = own.declarations[0]
    const view = this.views.has(s) ? this.viewed(id, s.right, scope, inner) : undefined
    if (view) {
      const helpers = { list: '', item: view.name, index: undefined }
      const steps = this.inside(loop, () => this.inner(s.body, inner))
      const over = this.value(s.right, scope)
      return { op: 'loop', label: loop.label, over, helpers, takes: [], steps, view, at: s.start }
    }
    const takes = bindFound(this, id, s.right, item, inner, s) ?? this.bind(id, itemOf(item), inner)
    const helpers = { list: this.uid('__arr'), item, index: undefined }
    const steps = this.inside(loop, () => this.inner(s.body, inner))
    this.checkIterable(s.right, scope)
    const over = this.value(s.right, scope)
    return { op: 'loop', label: loop.label, over, helpers, takes, steps, at: s.start }
  }

  /** A loop that runs while `test` holds. `after`: what runs after each turn. */
  private repeat(s: Node, test: Value, loop: Breakable, scope: Scope, after: () => Step[]): Step {
    const steps = this.inside(loop, () => this.inner(s.body, scope))
    const update = after()
    return { op: 'while', label: loop.label, test, steps, update, at: s.start }
  }

  /**
   * `for (let i = 0; i < n; i++)`: a block with the variables and a loop in it. JavaScript gives each turn variables of
   * its own, which only a function sees that outlives the turn, and such a function gets copies: see `kept.ts`.
   */
  private forStmt(s: Node, loop: Breakable, scope: Scope): Step {
    const inner = scope.child()
    const declares = s.init?.type === 'VariableDeclaration'
    // The first turn has copies of the variables already: a function made here goes on with the first ones.
    const made = declares
      ? s.init.declarations.find((d: Node) => d.init && isFn(unwrapTs(d.init)))
      : undefined
    if (made) this.fail(made, LANGUAGE.functionValue())
    const init = declares ? this.stmt(s.init, inner) : this.effects(s.init, inner)
    const test: Value = s.test ? this.value(s.test, inner) : { op: 'boolean', value: true }
    const turns = this.repeat(s, test, loop, inner, () => this.effects(s.update, inner))
    return { op: 'block', steps: [...init, turns] }
  }

  /** The expressions of `i++, j--`, whose values nobody takes. */
  private effects(e0: Node | null | undefined, scope: Scope): Step[] {
    if (!e0) return []
    const e = unwrapTs(e0)
    if (e.type !== 'SequenceExpression') return [this.exprStmt(e, scope)]
    return e.expressions.flatMap((one: Node) => this.effects(one, scope))
  }

  /** The value that the function gives. What it is the promise of, its caller waits for, but no `try` in it. */
  given(node: Node, scope: Scope): Value {
    const isOwn = this.tries === 0 && this.fn.ret.every(({ kind }) => kind !== 'label')
    const goesOn = this.ctx.typed && this.fn.async && isOwn
    return this.value(goesOn ? waitedFor(this, node, scope) : node, scope)
  }

  private returnStmt(s: Node, scope: Scope): Step {
    if (this.ctx.typed && s.argument) this.isLast(s.argument)
    if (this.answersByReturn()) this.keep(s.argument)
    this.returns(s.argument)
    // A `before` hook answers with a response, or goes on with what it returns (`{ locals }`).
    if (this.fn.ret.at(-1)?.kind === 'before' && s.argument && answers(s.argument, scope)) {
      const answer = responseOf(this, s.argument, scope)
      return { op: 'rust', code: `return Ok(fyrqo::app::Before::Answer(${answer}));` }
    }
    const ending = this.ending()
    if (!this.returnsResponse())
      return {
        op: 'return',
        value: s.argument ? this.given(s.argument, scope) : { op: 'undefined' },
        ending,
      }
    if (!s.argument) this.fail(s, CONTEXT.returnsNothing())
    if (this.ctx.codecs && !answers(s.argument, scope)) {
      const data = this.expr(s.argument, scope)
      return { op: 'rust', code: this.returnAnswer(`fyrqo::codec::returned(${data})`) }
    }
    return { op: 'return', value: leaf(responseOf(this, s.argument, scope)), ending }
  }

  /** A statement that has a scope of its own: a branch, the body of a loop. */
  private inner(s: Node, scope: Scope): Step[] {
    return s.type === 'BlockStatement'
      ? this.steps(s.body, scope.child())
      : this.stmt(s, scope.child())
  }

  /** `switch`. The names it needs come first, then the tests, the value and the bodies. */
  private switchStmt(s: Node, scope: Scope): Step {
    const helpers = {
      value: this.uid('__sw'),
      label: this.uid('__switch'),
      from: this.uid('__case'),
    }
    const cases: Node[] = s.cases
    const tests = cases.map((c) => (c.test ? this.value(c.test, scope) : undefined))
    const value = this.value(s.discriminant, scope)
    this.breaks.push({ label: helpers.label, loop: false })
    try {
      const bodies = cases.map((c, i) => ({
        test: tests[i],
        steps: this.steps(c.consequent, scope.child()),
      }))
      return { op: 'switch', value, cases: bodies, helpers, at: s.start }
    } finally {
      this.breaks.pop()
    }
  }

  private throwStmt(s: Node, scope: Scope): Step {
    const arg = unwrapTs(s.argument)
    if (/^(object|text|list|number|boolean)$/.test(knownOf(arg, scope) ?? '') || literal(arg))
      this.fail(arg, LANGUAGE.throwValue())
    this.keep(arg)
    const error = this.failureOf(arg, scope) ?? this.thrown(arg, scope)
    const ending = this.ending(this.fn.ret.filter((r) => r.kind !== 'label').at(-1))
    return { op: 'throw', error, ending, at: s.start }
  }

  /** Any value that is thrown. What a function of the app gives (`throw denied()`) is thrown as well. */
  private thrown(arg: Node, scope: Scope): Failure {
    const call = arg.type === 'AwaitExpression' ? unwrapTs(arg.argument) : arg
    if (call !== arg) this.waits(call)
    const callee = call.type === 'CallExpression' ? unwrapTs(call.callee) : undefined
    const b = callee?.type === 'Identifier' ? scope.get(callee.name) : undefined
    return b?.kind === 'fn'
      ? { is: 'call', call: this.ownCall(call, b, scope) }
      : { is: 'value', value: this.value(arg, scope) }
  }

  /** `list.forEach((item, index) => …)`, a loop whose turn a `return` ends. */
  private forEach(e: Node, scope: Scope): Step {
    const label = this.uid('__loop')
    const [item, index] = [this.uid('__item'), this.uid('__i')]
    const [passed] = e.arguments
    const given = [itemOf(item), { op: 'position', name: index } as const]
    const named =
      this.ctx.ran && passed && !isFn(unwrapTs(passed))
        ? namedCallback(this, passed, { method: 'forEach', given, scope })
        : undefined
    const cb = named ? undefined : this.inPlace(e, 'forEach', scope)
    this.arity(e, 1, '.forEach()')
    const over = this.value(unwrapTs(e.callee).object, scope)
    if (named || !cb) {
      const steps: Step[] = named ? [{ op: 'do', value: named }] : []
      const helpers = { list: this.uid('__arr'), item, index }
      return { op: 'loop', label, over, helpers, takes: [], steps, at: e.start }
    }
    const inner = scope.child()
    const [ofItem, ofIndex]: Node[] = cb.params
    const list = unwrapTs(e.callee).object
    const view = ofItem && this.views.has(e) ? this.viewed(ofItem, list, scope, inner) : undefined
    const takes = [
      ...(view ? [] : this.bind(ofItem, itemOf(item), inner)),
      ...this.bind(ofIndex, { op: 'position', name: index }, inner, { known: 'number' }),
    ]
    this.fn.ret.push({ kind: 'label', label, shown: false })
    try {
      const block = cb.body.type === 'BlockStatement' || cb.body.type === 'FunctionBody'
      const steps = block
        ? this.steps(cb.body.body, inner.child())
        : [this.exprStmt(cb.body, inner)]
      const helpers = { list: this.uid('__arr'), item, index }
      return {
        op: 'loop',
        label,
        over,
        helpers,
        takes,
        steps,
        ...(view ? { view } : {}),
        at: e.start,
      }
    } finally {
      this.fn.ret.pop()
    }
  }

  /** The variable of the function that an assignment changes. */
  changed(target: Node, scope: Scope): Place | undefined {
    const b = target.type === 'Identifier' ? scope.get(target.name) : undefined
    return b?.kind === 'value' && b.mutable && b.at.is !== 'text' ? b.at : undefined
  }

  /** What leads to a part of an object that nobody else has yet. */
  private wayTo(
    node: Node,
    scope: Scope,
  ): { place: Place; keys: Key[]; steady: boolean } | undefined {
    const part = unwrapTs(node)
    if (part.type === 'Identifier') {
      const b = scope.get(part.name)
      return b?.kind === 'value' && b.grows ? { place: b.at, keys: [], steady: true } : undefined
    }
    if (part.type === 'CallExpression' && calledMethod(part) === 'get') {
      const on = unwrapTs(unwrapTs(part.callee).object)
      const b = on.type === 'Identifier' ? scope.get(on.name) : undefined
      if (b?.kind !== 'value' || !b.keyed || !b.grows || unwrapTs(part.callee).optional)
        return undefined
      this.arity(part, 1, '.get()')
      const [get] = this.args(part, scope)
      return get && { place: b.at, keys: [{ get }], steady: isSteady(part.arguments[0], scope) }
    }
    if (part.type !== 'MemberExpression' || part.optional) return undefined
    const to = this.wayTo(part.object, scope)
    if (!to) return undefined
    const key = part.computed ? this.value(part.property, scope) : part.property.name
    const steady = to.steady && (!part.computed || isSteady(part.property, scope))
    return { ...to, keys: [...to.keys, key], steady }
  }

  /** What of such an object an assignment or a call changes. */
  private partOf(node: Node, scope: Scope): Changing | undefined {
    const to = unwrapTs(node).type === 'MemberExpression' ? this.wayTo(node, scope) : undefined
    const key = to?.keys.at(-1)
    if (!to || key === undefined) return undefined
    const through = to.keys.slice(0, -1)
    const last = unwrapTs(node)
    const keyAt = last.computed === true ? { keyAt: last.property.start } : {}
    return {
      steady: to.steady,
      part: { place: to.place, key, ...keyAt, ...(through.length ? { through } : {}) },
    }
  }

  /** `id` as another name, in `inner`, for the part `node` of such an object. */
  private viewed(id: Node, node: Node, scope: Scope, inner: Scope): View | undefined {
    const to = this.wayTo(node, scope)
    if (!to || id.type !== 'Identifier') return undefined
    const place = variable(ident(id.name))
    inner.set(id.name, { kind: 'value', at: place, grows: true })
    return { name: place.name, place: to.place, through: to.keys }
  }

  /** `sums[kind] = 1`, `sums.all += 1` and `sums.all++`: `right` is what stands behind it. */
  private setPart(
    e: Node,
    target: Node,
    operator: string,
    right: Node,
    scope: Scope,
  ): Step | undefined {
    const changing = this.partOf(target, scope)
    if (!changing) return undefined
    const all = { ...changing.part, op: 'set', at: e.start } as const
    if (operator === '' || operator === '??') {
      const value = this.value(right, scope)
      return { ...all, operator: operator ? '??' : undefined, value }
    }
    // Its name is worked out once.
    if (!changing.steady) this.fail(e, LANGUAGE.changeObject())
    const type = operator === '||' || operator === '&&' ? 'LogicalExpression' : 'BinaryExpression'
    const { start, end } = e
    // With what `!` says of it: `row[x]! += 1`.
    const left = e.left ?? e.argument
    const value = this.value({ type, operator, left, right, start, end }, scope)
    return { ...all, operator: undefined, value }
  }

  /** `(byKind[kind] ??= []).push(row)` and `byKind[kind].push(row)`. */
  private growPart(e: Node, scope: Scope): Step | undefined {
    const callee = unwrapTs(e.callee)
    if (calledMethod(e) !== 'push' || callee.type !== 'MemberExpression' || callee.optional)
      return undefined
    const list = unwrapTs(callee.object)
    const makes = list.type === 'AssignmentExpression' && list.operator === '??='
    const target = makes ? unwrapTs(list.left) : list
    const changing = this.partOf(target, scope)
    const [item, more] = e.arguments
    if (!changing || !item) return undefined
    if (more || item.type === 'SpreadElement' || !changing.steady)
      this.fail(e, LANGUAGE.changeObject())
    const adds = this.value(item, scope)
    const all = { ...changing.part, op: 'set', at: e.start } as const
    const step: Step = { ...all, operator: undefined, value: adds, adds, sure: makes }
    if (!makes) return step
    const made: Step = { ...all, operator: '??', value: this.value(list.right, scope) }
    return { op: 'group', steps: [made, step] }
  }

  /** `byKind.get(kind)!.push(row)` */
  private growGroup(e: Node, scope: Scope): Step | undefined {
    const callee = unwrapTs(e.callee)
    const got = callee.type === 'MemberExpression' ? unwrapTs(callee.object) : undefined
    if (e.type !== 'CallExpression' || calledMethod(e) !== 'push' || got?.type !== 'CallExpression')
      return undefined
    const on = calledMethod(got) === 'get' ? unwrapTs(unwrapTs(got.callee).object) : undefined
    const b = on?.type === 'Identifier' ? scope.get(on.name) : undefined
    if (b?.kind === 'collection') return collectionGroup(this, e, got, b, scope)
    if (b?.kind !== 'value' || !b.keyed || !b.grows) return undefined
    const [item, more]: Node[] = e.arguments
    if (!item || more || item.type === 'SpreadElement') return this.fail(e, LANGUAGE.changeObject())
    this.arity(got, 1, '.get()')
    const [key] = this.args(got, scope)
    const value = this.value(item, scope)
    const way = callee.optional ? 'grow?' : 'grow'
    return { op: 'enter', place: b.at, way, key, value, at: e.start }
  }

  /** `map.set(key, value)`, `set.add(key)`, `delete(key)` and `clear()`. */
  private enter(e: Node, scope: Scope): Step | undefined {
    const way = calledMethod(e)
    if (!isEntering(way)) return undefined
    const callee = unwrapTs(e.callee)
    const of = unwrapTs(callee.object)
    // `next.searchParams.set('page', '2')` changes the address, and `res.headers.set('x-total', '2')` the answer.
    const isQuery = of.type === 'MemberExpression' && of.property.name === 'searchParams'
    const isAnswer = of.type === 'MemberExpression' && of.property.name === 'headers'
    const on = isQuery || isAnswer ? unwrapTs(of.object) : of
    const b = on.type === 'Identifier' ? scope.get(on.name) : undefined
    const isInside = b?.kind === 'value' && ((isQuery && b.grows) || (isAnswer && b.answers))
    if (b?.kind !== 'value' || !(isInside || (b.keyed && !isAnswer))) return undefined
    if (!b.grows) this.fail(callee.property, ENTERING(on.name, way))
    if (way !== 'delete' || e.arguments.length !== 2)
      this.arity(e, ENTERS.get(way) ?? 1, `.${way}()`)
    const [key, value] = this.args(e, scope)
    const step = { op: 'enter', place: b.at, way, key, value, at: e.start } as const
    return isAnswer ? { ...step, answers: true } : step
  }

  /** `list.push(item)` and `list.unshift(item)`. */
  private grow(e: Node, scope: Scope): Step | undefined {
    const method = String(calledMethod(e))
    const callee = unwrapTs(e.callee)
    const isOne = [GROWS, ORDERS, TAKES, DATE_SETS].some((ways) => ways.has(method))
    const list = isOne ? unwrapTs(callee.object) : undefined
    const b = list?.type === 'Identifier' ? scope.get(list.name) : undefined
    if (!list || (b?.kind !== 'value' && b?.kind !== 'date')) return undefined
    if (b.kind === 'date' && !isDateSetter(method)) return undefined
    const place = b.kind === 'date' ? variable(b.variable) : b.at
    if (b.grows && ORDERS.has(method)) {
      this.ordered.add(e)
      return {
        op: 'set',
        place,
        operator: undefined,
        value: this.value(e, scope),
        at: e.start,
      }
    }
    if (ORDERS.has(method)) return undefined
    if (!b.grows) this.fail(callee.property, GROWING(list.name, method))
    if (isDateSetter(method)) {
      if (!this.ctx.typed && setsLocal(method)) this.fail(e, VALUES.dateLocal(method))
      const args = this.args(e, scope)
      const value = {
        op: 'dateSet',
        of: b.kind === 'date' ? held(b.variable) : this.value(list, scope),
        name: method,
        args,
        at: e.start,
      } as const
      return { op: 'set', place, operator: undefined, value, at: e.start }
    }
    if (TAKES.has(method)) {
      const value = this.without(e, method, list, scope)
      return { op: 'set', place, operator: undefined, value, at: e.start }
    }
    const now: Item = { spread: true, value: this.value(list, scope) }
    const more = e.arguments.map((el: Node) => this.item(el, scope))
    const items = method === 'push' ? [now, ...more] : [...more, now]
    const [only, second] = more
    const adds = method === 'push' && only && !only.spread && !second ? only.value : undefined
    const value: Value = { op: 'list', items, at: e.start }
    return { op: 'set', place, operator: undefined, value, adds, at: e.start }
  }

  /** What is in `list` after `pop()`, `shift()` and `splice(…)`. */
  private without(e: Node, method: string, list: Node, scope: Scope): Value {
    const at: number = e.start
    const of = this.value(list, scope)
    if (method !== 'splice') {
      this.arity(e, 0, `.${method}()`)
      const args: Value[] =
        method === 'shift'
          ? [{ op: 'number', value: 1 }]
          : [0, -1].map((value) => ({ op: 'number', value }))
      const on: On = { value: of, known: 'list', sure: true, shown: '' }
      return { op: 'method', on, name: 'slice', args, helpers: undefined, at }
    }
    const [from, skip, ...more]: Node[] = e.arguments
    if (!from || [from, skip].some((arg) => arg?.type === 'SpreadElement'))
      return this.fail(e, LANGUAGE.spreadArguments())
    return {
      op: 'spliced',
      of,
      from: this.value(from, scope),
      skip: skip && this.value(skip, scope),
      items: more.map((item) => this.item(item, scope)),
      at,
    }
  }

  /** Whether nobody sees that the call `e` changes the `list` itself. */
  private isOwn(e: Node, list: Node, scope: Scope): boolean {
    if (isFresh(list, scope)) return true
    const of = unwrapTs(list)
    const b = of.type === 'Identifier' ? scope.get(of.name) : undefined
    return b?.kind === 'value' && b.grows === true && this.ordered.has(e)
  }

  /** `[...list].sort((a, b) => a.price - b.price)`. */
  private sort(e: Node, callee: Node, scope: Scope): Value {
    if (!this.isOwn(e, callee.object, scope))
      this.fail(callee.property, VALUES.changesArray('sort'))
    return this.ordering(e, callee, scope)
  }

  private ordering(e: Node, callee: Node, scope: Scope): Value {
    const of = this.value(callee.object, scope)
    if (e.arguments.length === 0) return { op: 'sort', of, keys: 'text', at: e.start }
    const by = sortKeys(this.inPlace(e, String(calledMethod(e))))
    if (!by && !this.ctx.typed) this.fail(e.arguments[0], VALUES.sortOrder())
    return {
      op: 'sort',
      of,
      keys: by?.map(({ param, of, ...how }) => {
        const [item, inner] = [this.uid('__item'), scope.child()]
        const takes = this.bind(param, held(item), inner)
        return { item, takes, value: this.value(of, inner), ...how }
      }),
      at: e.start,
    }
  }

  private exprStmt(e0: Node, scope: Scope): Step {
    const e = unwrapTs(withContextFields(e0, scope))
    switch (e.type) {
      case 'AssignmentExpression':
        return this.assign(e, scope)
      case 'UpdateExpression':
        return this.update(e, scope)
      case 'AwaitExpression':
        this.unused = e
        return { op: 'do', value: this.value(e, scope) }
      case 'CallExpression':
        return calledMethod(e) === 'forEach' && !(this.ctx.typed ? undefined : madeOf(e, scope))
          ? this.forEach(this.ctx.typed ? e : queryLoop(this, e, scope), scope)
          : (this.enter(e, scope) ??
              this.grow(e, scope) ??
              this.growPart(e, scope) ??
              this.growGroup(e, scope) ??
              this.callStmt(e, scope))
      // `byKind.get(kind)?.push(row)`
      case 'ChainExpression':
        return this.growGroup(e.expression, scope) ?? this.ofChain(e, scope)
      case 'UnaryExpression':
        if (e.operator === 'delete') {
          const drops = this.partOf(e.argument, scope)
          return drops
            ? { op: 'drop', ...drops.part, at: e.start }
            : { op: 'do', value: this.unary(e, scope) }
        }
        // `void name`, which says that nobody needs it.
        if (e.operator === 'void' && this.ctx.typed && isPlain(e.argument, scope)) return NOTHING
        if (e.operator === 'void') return this.exprStmt(e.argument, scope)
        break
      case 'MemberExpression':
        // `void page.value` in a `computed`: it runs again when that changes, which nothing does on a server.
        if (this.ctx.ran && isRead(e, scope)) return NOTHING
    }
    return this.fail(e, LANGUAGE.uselessStatement())
  }

  private ofChain(e: Node, scope: Scope): Step {
    if (!this.ctx.typed) this.fail(e, LANGUAGE.uselessStatement())
    return { op: 'do', value: this.value(e, scope) }
  }

  /** `x++` and `x--`. */
  private update(e: Node, scope: Scope): Step {
    const stored = storeAssign(this, e, scope)
    if (stored !== undefined) return { op: 'rust', code: stored }
    const t = unwrapTs(e.argument)
    const one = { type: 'Literal', value: 1, start: e.start, end: e.end }
    const part = this.setPart(e, t, String(e.operator).slice(1), one, scope)
    if (part) return part
    const b = t.type === 'Identifier' ? scope.get(t.name) : undefined
    if (b?.kind !== 'state' && (b?.kind !== 'value' || !b.mutable))
      return this.fail(e, LANGUAGE.updateConst())
    const place = b.kind === 'state' ? moduleLet(b) : b.at
    // `x++` counts, also when `x` holds text: `'5'` becomes 6, where `x += 1` makes it `'51'`.
    const operator = e.operator === '++' ? '++' : '-'
    return { op: 'set', place, operator, value: { op: 'number', value: 1 }, at: e.start }
  }

  private callStmt(e: Node, scope: Scope): Step {
    const header = this.ctx.typed && headerCall(this, e, scope)
    if (header) return { op: 'do', value: header }
    const callee = unwrapTs(e.callee)
    const named = callee.type === 'Identifier' ? scope.get(callee.name) : undefined
    if (named?.kind === 'builtin' && IGNORED_CALLS.has(named.name))
      return this.fn.store || named.name === 'batch' || named.name === 'untrack'
        ? { op: 'do', value: this.storeInline(e, named.name, scope) }
        : NOTHING
    const given =
      callee.type === 'MemberExpression' && !callee.computed
        ? givenStmt(this, e, callee, scope)
        : undefined
    if (given !== undefined) return { op: 'rust', code: given }
    this.unused = e
    return { op: 'do', value: this.value(e, scope) }
  }

  /**
   * `batch(fn)` and `untrack(fn)` in a store's function: `fn` runs where it is, and gives its value (writes are
   * synchronous and nothing is tracked on the server); an effect is not portable there.
   */
  private storeInline(e: Node, name: string, scope: Scope): Value {
    const f = e.arguments[0] ? unwrapTs(e.arguments[0]) : undefined
    if ((name !== 'batch' && name !== 'untrack') || !f || !isFn(f) || f.params.length > 0)
      this.fail(e, STORES.builtinHere(name))
    return this.fnBodyValue(f, scope)
  }

  private assign(e: Node, scope: Scope): Step {
    const stored = storeAssign(this, e, scope)
    if (stored !== undefined) return { op: 'rust', code: stored }
    const target = unwrapTs(e.left)
    const local = this.ctx.typed && e.operator === '=' ? localIn(target, scope) : undefined
    if (local) return { op: 'give', name: local, value: this.value(e.right, scope), at: e.start }
    // ctx.locals.x = v
    if (target.type === 'MemberExpression' && !target.computed) {
      const o = unwrapTs(target.object)
      if (o.type === 'MemberExpression' && !o.computed && o.property.name === 'locals') {
        const root = unwrapTs(o.object)
        const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
        if (b?.kind === 'ctx') {
          const set = `${b.variable}.set_local(${rustStr(target.property.name)}, ${this.expr(e.right, scope)});`
          return { op: 'rust', code: set }
        }
      }
      const part = this.setPart(e, target, e.operator.slice(0, -1), e.right, scope)
      return part ?? this.fail(e, LANGUAGE.changeObject())
    }
    if (target.type === 'MemberExpression') {
      const part = this.setPart(e, target, e.operator.slice(0, -1), e.right, scope)
      return part ?? this.fail(e, LANGUAGE.changeObject())
    }
    if (target.type !== 'Identifier') this.fail(e, LANGUAGE.assignPattern())
    this.held(target, e.right)
    const b = scope.get(target.name)
    if (b?.kind === 'state') return this.assignModule(e, target.name, b, scope)
    // A text that a loop adds to has no other change than `+=`.
    if (b?.kind !== 'value' || !(b.mutable || b.at.is === 'text'))
      return this.fail(e, LANGUAGE.assignConst(target.name))
    const value = this.value(e.right, scope)
    const operator = operatorIn(ASSIGNMENTS, e.operator.slice(0, -1))
    if (e.operator !== '=' && !operator) this.fail(e, LANGUAGE.operator(e.operator))
    return { op: 'set', place: b.at, operator, value, at: e.start }
  }

  /** `x = …` and `x += …` of a module's `let`, which other requests change as well: one step for each. */
  private assignModule(
    e: Node,
    name: string,
    b: Extract<Binding, { kind: 'state' }>,
    scope: Scope,
  ): Step {
    const right = unwrapTs(e.right)
    const left = right.type === 'BinaryExpression' ? unwrapTs(right.left) : undefined
    /** `x = x + 1` */
    const increment = e.operator === '=' && left?.type === 'Identifier' && left.name === name
    const { value, own } = this.reads(b.rust, increment ? right.right : right, scope)
    if (own) {
      if (e.operator === '=') return { op: 'rust', code: stateTransform(this, b, right, scope) }
      this.fail(e, LANGUAGE.moduleUpdate())
    }
    const operator = operatorIn(
      ['+', '-', '*', '/', '%'],
      increment ? right.operator : e.operator.slice(0, -1),
    )
    if (!operator && (increment || e.operator !== '='))
      this.fail(e, LANGUAGE.moduleOperator(e.operator))
    return { op: 'set', place: moduleLet(b), operator, value, at: e.start }
  }

  /* ------------------------------------------------------------ JSX */
}
