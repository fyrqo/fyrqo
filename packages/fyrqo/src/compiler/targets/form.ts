/**
 * The form between TypeScript and a compile target (RFC 0046): what code means in JavaScript, with nothing of how a
 * target does it. The compiler makes it in one walk over the syntax, which has settled the names, refused what the
 * target can't have and decided what stays JavaScript. A printer for each target writes it.
 */

import type { KEPT_OUT } from '#config/raw-text'
import type { Builtin } from './builtins.ts'
import type { DateMethod, DateSetter } from './dates.ts'
import type { PortableError } from './errors.ts'
import type { DateShape, Format, NumberStyle } from './formats.ts'
import type { Refusal } from './rule.ts'
import type { SortWay } from './sort-way.ts'

/** A kind of value that has methods. */
export type Kind = 'text' | 'list' | 'number' | 'boolean' | 'object'

/** What the walk knows of a value before the code runs: its kind, or `some`: neither `null` nor `undefined`. */
export type Known = Kind | 'some'

/** What holds the value of a name of the app. */
export type Place =
  /** A local variable. `lent`: something else keeps its value for as long as the variable is there: the list a loop is in. */
  | { is: 'variable'; name: string; lent?: boolean }
  /** A text that a loop adds to (`growing.ts`), which a target may keep in a way that grows cheaply. */
  | { is: 'text'; name: string }
  /**
   * A variable that holds nothing but numbers (`counting.ts`), which a target may keep as one. `whole`: whole ones that
   * 64 bits hold, and never `-0`.
   */
  | { is: 'number'; name: string; whole: boolean }
  /** A constant of a module, which the function `path` gives. */
  | { is: 'constant'; path: string; kept: Kept }
  /** A `let` of a module, which all requests share. The function `start` gives its first value. */
  | { is: 'module'; name: string; start: string }

/** `copied`: a value of the reader's own. `shared`: one for the whole app. `localized`: one for each language. */
export type Kept = 'copied' | 'shared' | 'localized'

/** The operators that give a number, or a text for `+`. */
export const BIT_OPERATORS = ['&', '|', '^', '<<', '>>', '>>>'] as const
export type BitOperator = (typeof BIT_OPERATORS)[number]
export const MATH_OPERATORS = ['+', '-', '*', '/', '%', '**', ...BIT_OPERATORS] as const
export type MathOperator = (typeof MATH_OPERATORS)[number]

/** The operators that give `true` or `false`. */
export const COMPARISONS = ['===', '!==', '==', '!=', '<', '>', '<=', '>='] as const
export type Comparison = (typeof COMPARISONS)[number]

/** The operators with one side. */
export const UNARY_OPERATORS = ['!', '-', '+', 'void', 'typeof'] as const
export type UnaryOperator = (typeof UNARY_OPERATORS)[number]

/** The methods of a list that call a function for each item. */
export const WAYS = [
  'every',
  'filter',
  'find',
  'findIndex',
  'flatMap',
  'map',
  'reduce',
  'some',
] as const
export type Way = (typeof WAYS)[number]

/** `operator` as one of `list`, or `undefined` when it is another one. */
export const operatorIn = <T extends string>(
  list: readonly T[],
  operator: unknown,
): T | undefined => list.find((known) => known === operator)

/**
 * An expression. Its parts run in the order they are written in here, as in JavaScript.
 *
 * `at`: where it is in the source, on what a target can refuse or has to ask the type of. Helper variables have their
 * names from the walk, which gives them in its own order, so a printer never makes one up.
 */
export type Value =
  | { op: 'undefined' }
  | { op: 'null' }
  | { op: 'boolean'; value: boolean }
  | { op: 'number'; value: number }
  | { op: 'text'; value: string }
  /**
   * `changes`: it may hold another value later, also while what reads it runs. `counted`: a variable for the number it
   * is, which a loop that does not change it has found out.
   */
  | { op: 'name'; place: Place; changes: boolean; counted?: string | undefined; at: number }
  /** A helper variable, which holds one value. `last`: nothing reads it after this. `lent`: as of a local variable. */
  | { op: 'helper'; name: string; last: boolean; lent?: boolean }
  /** The position of an item, which a loop counts in the helper `name`. */
  | { op: 'position'; name: string }
  /** A template: one text more than there are values, which stand between them. */
  | { op: 'template'; texts: readonly string[]; values: readonly Value[] }
  | { op: 'math'; operator: MathOperator; left: Value; right: Value; at: number }
  | { op: 'compare'; operator: Comparison; left: Value; right: Value; at: number }
  | { op: 'unary'; operator: UnaryOperator; value: Value; at: number }
  /** `right` runs when `left` does not decide. `name`: a variable for `left` meanwhile. */
  | { op: 'logical'; operator: '&&' | '||' | '??'; left: Value; right: Value; name: string }
  | { op: 'choice'; test: Value; then: Value; otherwise: Value }
  | { op: 'list'; items: readonly Item[]; at: number }
  | { op: 'record'; parts: readonly RecordPart[]; at: number }
  /**
   * `of.name`. It throws when `of` may be missing, and is. `at`: of the name. `items`: a variable for what a loop that
   * reads the length again and again has found out about `of`, which stays the same.
   */
  | {
      op: 'field'
      of: Value
      known: Known | undefined
      name: string
      items?: string | undefined
      at: number
    }
  /** `of[index]`. `at`: of the index. `items`: as of a field. */
  | {
      op: 'item'
      of: Value
      known: Known | undefined
      index: Value
      items?: string | undefined
      at: number
    }
  /** `a?.b.c` as a whole: `undefined` as soon as a `maybe` in it with its label finds nothing. */
  | { op: 'chain'; label: string; value: Value }
  /** What stands before a `?.`. `name`: a variable for it. */
  | { op: 'maybe'; value: Value; name: string; label: string }
  /** `on.name(args)`, a method of `methods.ts` without a callback. */
  | {
      op: 'method'
      on: On
      name: string
      args: readonly Value[]
      /** Variables for all of them, when the arguments do something: they run before the method is called. */
      helpers: { on: string; args: readonly string[] } | undefined
      at: number
    }
  /** `on.map((item, index) => gives)` and the like. */
  | {
      op: 'each'
      way: Way
      on: On
      helpers: EachHelpers
      /** Gives the callback's parameters their values, from the helpers. */
      takes: readonly Step[]
      gives: Value
      /** What `reduce` starts with. */
      start: Value | undefined
      at: number
    }
  /**
   * The value of a function's body, run where it stands: each `return` in it leaves `label` with a value. `says`: where
   * the function has its name, whose type tells what `null` or `[]` in it is.
   */
  | { op: 'body'; label: string; steps: readonly Step[]; says?: number }
  /** `Math.floor(x)`, `String(x)`, `Math.PI`: see `builtins.ts`. `known`: of the first argument. */
  | {
      op: 'builtin'
      name: Builtin
      args: readonly Value[]
      known: Known | undefined
      at: number
    }
  | Call
  /** `value`, and `or` in place of `undefined`: a default in a pattern or of a parameter. */
  | { op: 'default'; value: Value; or: Value }
  /** `value`, to take fields of: `null` and `undefined` throw, with `shown`. */
  | { op: 'fields'; value: Value; shown: string; at: number }
  /** The fields of the helper `name` without those of `names`: `...rest` in a pattern. */
  | { op: 'rest'; name: string; names: readonly string[]; at: number }
  /** All that `value` gives when it is iterated, as a list. */
  | { op: 'items'; value: Value; at: number }
  /** An error as a value, made and not thrown. */
  | { op: 'error'; error: Failure; at: number }
  /** What a `catch` gets of the error in the helper `name`. */
  | { op: 'caught'; name: string }
  /** `value instanceof Error` */
  | { op: 'isError'; value: Value; at: number }
  /**
   * A list in the order of its `keys`, the first of them first. `text`: it has no comparison, so the texts of the items
   * decide. `undefined`: its comparison is no order of numbers.
   */
  /** Functions for a text, of a target with types. `indented`: `JSON.stringify(value, null, indent)`. */
  | {
      op: 'texts'
      way: 'atob' | 'btoa' | 'charCodeAt' | 'codePointAt' | 'decodeURIComponent' | 'indented'
      args: readonly Value[]
      at: number
    }
  /** `date.setDate(day)` and the like, as the date that it is after it. */
  | { op: 'dateSet'; of: Value; name: DateSetter; args: readonly Value[]; at: number }
  /** `list.splice(from, skip, ...items)`, as the list that is there after it. */
  | {
      op: 'spliced'
      of: Value
      from: Value
      skip: Value | undefined
      items: readonly Item[]
      at: number
    }
  /** `console.log(…)`, which gives nothing. */
  | { op: 'log'; to: 'out' | 'err'; args: readonly Value[]; at: number }
  | { op: 'sort'; of: Value; keys: readonly SortedBy[] | 'text' | undefined; at: number }
  /**
   * What a request says, for a target with types: `ctx.params.id`, `ctx.url.searchParams.get('q')`. `by`: a name that is
   * worked out.
   */
  | { op: 'request'; part: RequestPart; name: string; by?: Value; at: number }
  /**
   * `/a/.test(text)` and the like, for a target with types. `pattern`: in the syntax of `translate` (`rust/patterns.ts`),
   * and `halves` says that it can tell an emoji from two characters. `first`: with its groups. `by`: the text that takes
   * the place of what is found, or the function that gives it.
   */
  | {
      op: 'matching'
      way: 'test' | 'first' | 'every' | 'all' | 'replace' | 'replaceFirst' | 'split'
      pattern: string
      /** As the code has it. */
      source: string
      halves: boolean
      /** Whether a match can be without each group, when one has some like that. */
      lacks: readonly boolean[] | undefined
      text: Value
      by: Value | undefined
      at: number
    }
  /** What a signal that is no name of its own holds: `status.count.value`. `peeked`: by `peek()`, which no test counts for. */
  | { op: 'holds'; value: Value; peeked: boolean; at: number }
  /** `1n` and `BigInt(value)`, for a target with types. */
  | { op: 'bigint'; of: string | Value; at: number }
  /** `new Date(value)`, `Date.parse(text)` and `Date.UTC(year, …)`, for a target with types. */
  /** `parts`: `new Date(year, month, …)`, in the zone of the server. */
  | { op: 'date'; way: 'new' | 'parse' | 'UTC' | 'parts'; args: readonly Value[]; at: number }
  | { op: 'dateMethod'; of: Value; name: DateMethod; at: number }
  /** As many times `undefined`: `Array.from({ length: count })`, for a target with types. */
  | { op: 'places'; count: Value; at: number }
  /** What stands where no server comes: `typeof window !== 'undefined' ? this : …`. */
  | { op: 'unreached' }
  /** What only a browser has, `localStorage.getItem(key)`: a `try` around it gets the error. */
  | { op: 'browser'; name: string; error: PortableError; at: number }
  /** One side of a test that has no form: JavaScript answers the request that gets there. */
  | { op: 'lost'; error: PortableError; at: number }
  /** `key in value`, for a target with types. */
  | { op: 'in'; key: Value; of: Value; at: number }
  /** `crypto.randomUUID()`, for a target with types. */
  | { op: 'randomId'; at: number }
  /** `new Map(from)` and `new Set(from)`, for a target with types. */
  | { op: 'keyed'; map: boolean; from: Value | undefined; at: number }
  /** `map.get(key)`, `map.has(key)` and `set.has(key)`, and those of `url.searchParams`, with `getAll(key)` */
  | { op: 'entry'; way: 'get' | 'has' | 'getAll'; of: Value; key: Value; at: number }
  /** `Math.max(...list)` */
  | { op: 'mostOf'; way: 'max' | 'min' | 'hypot'; of: Value; at: number }
  /** `value.toLocaleString('en', { … })`: `number` and `date` say how one and the other are written. */
  | {
      op: 'localText'
      of: Value
      number?: NumberStyle | undefined
      date?: DateShape | undefined
      at: number
    }
  /** What `format` writes of a value: `new Intl.NumberFormat('en').format(n)`. */
  | { op: 'formatted'; of: Value; format: Format; at: number }
  /** `value!`, for a target with types: the program looks whether it is there. */
  | { op: 'sure'; value: Value; at: number }
  /** `value as Type`, as the code has it. `at`: of the type. */
  | { op: 'claimed'; value: Value; written: string; at: number }
  /** Code that has no form, for a target with types: the build hears of it when the program may reach it. */
  | { op: 'refused'; why: Refusal; at: number }
  /**
   * A function as a value, for a target with types. It has copies of the variables that it reads. `error`: why it has no
   * form, which matters when code of the server calls it. `named`: it has a name, by which the code around it calls it.
   * `field`: where the name of the field begins that it is written for.
   */
  | {
      op: 'function'
      fn: Fn | undefined
      error?: PortableError | undefined
      named?: true
      field?: number
      at: number
    }
  /** The call of such a value. `why`: what to say when it is no function. `loose`: it may take fewer values. */
  | {
      op: 'apply'
      fn: Value
      args: readonly Value[]
      loose?: true
      why: Refusal
      at: number
    }
  /** The value of a signal of a store, which the function `to` gives, for a target with types. */
  | { op: 'stored'; to: string; at: number }
  /** What a reader has chosen of a `preference()`, for a target with types. */
  | { op: 'preference'; name: string; at: number }
  /** What an endpoint answers, for a target with types. */
  | Answer
  | SetCookie
  /** `ctx.setHeader(name, value)`, for a target with types: a name in small letters. */
  | { op: 'setHeader'; name: string; value: Value; at: number }
  /** `response.headers.set(name, value)` and its like in an `after` hook. Without a value, the header goes. */
  | {
      op: 'sentHeader'
      how: 'set' | 'append' | 'delete'
      name: string
      value: Value | undefined
      at: number
    }
  | Fetch
  | Bound
  | Together
  | Received
  | Spoken
  /** HTML: an element with all that is in it, or a fragment. */
  | { op: 'markup'; pieces: readonly Piece[]; at: number }
  /** A component of the app with its properties, for a target with types. */
  | { op: 'component'; to: string; props: Value; at: number }
  /** `<Image>` for a target with types. `src`: a text or what the build knows of the image. */
  | { op: 'image'; to: string; src: Value; props: readonly Field[]; at: number }
  /** The same for one that the browser brings to life. `name`: as its file exports it. `file`: the path of that file. */
  | {
      op: 'island'
      to: string
      props: readonly Field[]
      name: string
      file: string
      strategy: string
      at: number
    }
  /** `<Show>` whose child takes the value, for a target with types. `name`: a variable for `when`. */
  | {
      op: 'shown'
      when: Value
      name: string
      takes: readonly Step[]
      then: Value
      otherwise: Value
      at: number
    }
  /** `<For>` with a fallback, for a target with types: `rows`, or `none` when there are none. */
  | { op: 'rows'; rows: Value; none: Value; at: number }
  /**
   * What `<Suspense>` or `<ErrorBoundary>` shows when nothing in it waits or throws, for a target with types. A page that
   * throws is drawn by the JavaScript, with what stands there instead.
   */
  | { op: 'region'; kind: string; value: Value; at: number }
  /**
   * What a page or a layout adds to the page, for a target with types: what its loader gives has the name `data` in
   * `head` and in what it shows. `loader.at`: where the file names it.
   */
  | {
      op: 'part'
      data: string
      loader: { value: Taken; at: number } | undefined
      head: Taken | undefined
      shown: Taken
      /** The page itself is what the browser brings to life. `name`: as its file, `file`, exports it. */
      island: { name: string; file: string } | undefined
      at: number
    }
  /**
   * Code that has no operation here yet: the Rust of it. `waits`: where it waits for something. `writes`: of HTML, the
   * statements that write it into the page that it is in (`rust/markup.ts`).
   */
  | { op: 'rust'; code: string; waits?: number; writes?: string }

/** A value that is worked out once the names that it uses have theirs. */
export interface Taken {
  takes: readonly Step[]
  gives: Value
}

/** An element whose text is no HTML, by what it holds. */
export type HoldsRaw = keyof typeof KEPT_OUT

/** A piece of HTML, in the order of the page. */
export type Piece =
  /** Text that is HTML already. */
  | { is: 'html'; html: string }
  /**
   * A value between the tags. `child`: of an element, which an island marks. `inside`: of a fragment. `text`: of an
   * element that holds nothing but text.
   */
  | { is: 'child' | 'inside' | 'text'; value: Value }
  /** A value of a template that an attribute has. */
  | { is: 'word'; value: Value }
  /** `innerHTML`: a value that is HTML by its author's word. `inside`: what a `<style>` or a `<script>` with JSON holds. */
  | { is: 'raw'; value: Value; inside?: HoldsRaw | undefined }
  /** An attribute with its name, or nothing. `own`: of a custom element. */
  | { is: 'attribute'; name: string; value: Value; own: boolean }
  /**
   * What a `<select>` with a `value` holds, or a `<textarea>` with one in its place. An `<option>` inside is selected
   * when it is that value, or one of a list. Only for a target with types.
   */
  | { is: 'select' | 'textarea'; value: Value; inside: readonly Piece[] }
  /** An option of such a `<select>`. `start`: its tag with its attributes. */
  | {
      is: 'option'
      start: readonly Piece[]
      value: Value | undefined
      inside: readonly Piece[]
    }
  /** An element that has no pieces yet: the Rust of it. */
  | { is: 'rust'; code: string }

/** The parts of a request. Those that there is one of have no name. */
export type RequestPart =
  | 'param'
  | 'query'
  /** All values with a name, of which `query` is the first. */
  | 'queryAll'
  | 'header'
  | 'cookie'
  /** A variable of the environment: `ctx.platform.env.NAME`. */
  | 'env'
  | 'path'
  /** `ctx.path`: the path that the route was found by. */
  | 'place'
  /** The address as a whole, and all that it asks for. */
  | 'url'
  | 'searchParams'
  | 'search'
  | 'href'
  | 'origin'
  | 'protocol'
  | 'host'
  | 'hostname'
  | 'port'
  | 'method'
  /** `ctx.request`, as far as its body is read. */
  | 'body'
  /** What a hook added: `ctx.locals.NAME`. */
  | 'local'
  /** `ctx.requestId` */
  | 'id'
  /** `ctx.route.id` */
  | 'route'
  /** `ctx.session.get(name)` and `has(name)`, `isNew`, `id` and `authAge()`. */
  | 'session'
  | 'sessionHas'
  | 'sessionNew'
  | 'sessionId'
  | 'sessionAge'
  /** What an `after` hook asks of the answer: all of it, `status`, `ok`, or a header. */
  | 'response'
  | 'status'
  | 'ok'
  | 'sent'

/** `await Promise.all(of)`, for a target with types. `of`: a list or a call of `map`, with what each of its promises gives. */
export interface Together {
  op: 'together'
  of: Value
  at: number
}

/** `await fetch(url, { method, headers, body })`, for a target with types. */
export interface Fetch {
  op: 'fetch'
  method: string
  url: Value
  headers: readonly SentHeader[]
  body: Value | undefined
  at: number
}

/**
 * A call on an object that a package has in this target as well: `await env.DB.collection('users').get(id)`. `path`: the
 * names of the methods, and `args` the arguments of each. `says`: where the checker knows what it gives.
 */
export interface Bound {
  op: 'bound'
  /** The package. */
  to: string
  path: string
  args: readonly (readonly Value[])[]
  /** It changes nothing, so it may be done once more. */
  asks: boolean
  says: number
  at: number
}

/** A header of a call, with its name in small letters. `sent`: false for one that only the connection has. */
export interface SentHeader {
  readonly name: string
  readonly value: Value
  readonly sent: boolean
}

/**
 * What `fyrqo/i18n` gives in the language of the request, for a target with types. `slots`: the values in the message by
 * their names, each a text. `of`: its other arguments.
 */
export interface Spoken {
  op: 'spoken'
  way: /** `locale()` */
    | 'code'
    /** A message as a text, and with what is around its parts as HTML. */
    | 'text'
    | 'html'
    | 'plural'
    /** `resolveMessage(value)`, and the text of `message(value)`, which is the same in all languages. */
    | 'resolved'
    | 'escaped'
    | 'link'
    | 'format'
    | 'locales'
    /** `localesFor(href)`, and the two parts of `localeRoute(href)`. */
    | 'published'
    | 'routeId'
    | 'routePath'
    /** A text of a `head`. */
    | 'headed'
  id: number | undefined
  /** The message in the language of the code. */
  source: string
  /** The forms of a plural in that language, by their category. */
  forms: ReadonlyMap<string, string>
  /** The language of the code, when it is not that of the app. */
  lang: string | undefined
  slots: readonly Field[]
  /** What stands around a part of the message, which is in the variable `name`. */
  tags: readonly (Taken & { readonly name: string })[]
  of: readonly Value[]
  at: number
}

/** What is read of the answer to a `fetch`. `name`: of a header. */
export interface Received {
  op: 'received'
  of: Value
  part: 'ok' | 'status' | 'header' | 'text' | 'json' | 'form'
  name: string
  at: number
}

/** `json(value, init)`, `problem(status, details)`, `new Response(text, init)` or `redirect(to, status)`. */
export interface Answer {
  op: 'answer'
  /** How `value` is sent. Of a redirect it is where to, and `text` without a value is an answer without a body. */
  as: 'json' | 'problem' | 'text' | 'redirect'
  value: Value | undefined
  status: Value | undefined
  /** The headers that the code names, each once and in small letters. */
  headers: readonly { readonly name: string; readonly value: Value }[]
  at: number
}

/** `ctx.cookies.set(name, value, options)` and `ctx.cookies.delete(name, options)`, for a target with types. */
export interface SetCookie {
  op: 'setCookie'
  name: string
  /** The value, of which a cookie that is deleted has none. */
  value: Value | undefined
  /** Its `maxAge`, where the code works it out. */
  maxAge: Value | undefined
  /** The rest of the header, from its first `;` on. */
  rest: string
  at: number
}

/** A call of a function of the app. An answer that it gives, such as `notFound()`, ends the caller. */
export interface Call {
  op: 'call'
  to: string
  args: readonly Value[]
  /** It gets the context of the request as well, which is none of `args`. Only for a target with types. */
  context?: boolean
  waits: boolean
  at: number
}

/** What a method is called on. */
export interface On {
  value: Value
  known: Known | undefined
  /** It has the method. A call on any other value throws, with `shown`: the callee as the code has it. */
  sure: boolean
  shown: string
}

/** The variables of a loop over a list. */
export interface EachHelpers {
  list: string
  out: string
  index: string
  item: string
  /** What `reduce` has so far. */
  total: string | undefined
}

/** `SortWay` of each item that a list is sorted by. `takes`: gives the callback's parameter its value, from `item`. */
export interface SortedBy extends SortWay {
  item: string
  takes: readonly Step[]
  value: Value
}

/** An item of a list. `spread`: `...value`, all that `value` gives when it is iterated. */
export interface Item {
  spread: boolean
  value: Value
}

/** A field of a record. Its name is a value when it is computed. */
export interface Field {
  name: string | Value
  value: Value
}

/** Fields that are written out, or `...value`, a copy of all fields of `value`. */
export type RecordPart = { fields: readonly Field[] } | { spread: Value }

/** What is thrown. */
export type Failure =
  /** `new Error(text)` */
  | { is: 'error'; text: Reason }
  /** `error(status, text)` */
  | { is: 'answer'; status: Value | undefined; text: Reason }
  /** `notFound(text)` */
  | { is: 'missing'; text: Reason }
  /** `redirect(to, status)` */
  | { is: 'redirect'; to: Value | undefined; status: Value | undefined }
  /** Any value. */
  | { is: 'value'; value: Value }
  /** What a function of the app gives, or throws itself. */
  | { is: 'call'; call: Call }

/** The text of an error. `or` stands in for one that is left out or `undefined`. `sure`: it is neither. */
export interface Reason {
  value: Value | undefined
  sure: boolean
  or: string
}

/** The operators of an assignment, without its `=`. `++` counts, also when the variable holds text. */
export const ASSIGNMENTS = [...MATH_OPERATORS, '??', '||', '&&'] as const
export type Assignment = (typeof ASSIGNMENTS)[number] | '++'

/** What a `return` leaves, and so what becomes of its value. */
export type Ending =
  /** The body of a callback, a `body` of a value, which has this label. */
  | { from: 'body'; label: string }
  /** The block of a `try`. `response`: the function around it gives a response. */
  | { from: 'try'; response: boolean }
  /** A function of the app: an answer that it returns, such as `notFound()`, ends its caller. */
  | { from: 'function' }
  /** A component, which can't return an answer. */
  | { from: 'component' }
  /** A `before` hook, whose value goes on to the next one. */
  | { from: 'hook' }
  /** Any other function that Fyrqo calls. */
  | { from: 'handler' }

/** A statement. */
export type Step =
  /** A new variable. */
  | {
      op: 'let'
      place: Place & { is: 'variable' | 'text' | 'number' }
      changes: boolean
      value: Value
      at: number
      /** In the browser it is a function that gives the value: a row of `<For key>`. */
      accessor?: true
    }
  /** A new helper variable. `says`: a name whose type tells what `null` or `[]` is. */
  | { op: 'keep'; name: string; value: Value; says?: number }
  /** What one statement or pattern comes to: nothing at all for one that only the compiler needs. */
  | { op: 'group'; steps: readonly Step[] }
  /** Without an `operator`, `place = value`. */
  | {
      op: 'set'
      place: Place
      operator: Assignment | undefined
      /** A field of the object in `place`, or what gives its name: that is what changes. */
      key?: string | Value
      value: Value
      /** `list.push(item)`: `value` is the list of `place` with this behind it. */
      adds?: Value | undefined
      /** The list with that `key` is there. */
      sure?: boolean
      at: number
    }
  /** `map.set(key, value)`, `set.add(key)`, `delete(key)` and `clear()`, for a target with types. */
  | {
      op: 'enter'
      place: Place
      way: 'set' | 'add' | 'delete' | 'clear' | 'grow' | 'grow?'
      key: Value | undefined
      value: Value | undefined
      at: number
    }
  /** `ctx.locals.name = value`, for a target with types. */
  | { op: 'give'; name: string; value: Value; at: number }
  /** An expression whose value nobody takes. */
  | { op: 'do'; value: Value }
  | {
      op: 'if'
      test: Value
      then: readonly Step[]
      otherwise: readonly Step[] | undefined
    }
  | { op: 'block'; steps: readonly Step[] }
  /**
   * `for (const item of over)`. `takes` gives the pattern its values, from the helper `item`. `label`: for a `stop` and a
   * `next`, when there is one. `index`: of `over.forEach((item, index) => …)`, a `return` of which ends the turn.
   */
  | {
      op: 'loop'
      label: string | undefined
      over: Value
      helpers: { list: string; item: string; index: string | undefined }
      takes: readonly Step[]
      steps: readonly Step[]
      at: number
    }
  /** `while`, and `for (;;)` in a block with its variables. `update`: runs after each turn, also one that a `next` ends. */
  | {
      op: 'while'
      label: string | undefined
      test: Value
      steps: readonly Step[]
      update: readonly Step[]
      at: number
    }
  /** `break` and `continue` of the loop with this label. `updates`: the loop has an `update`. */
  | { op: 'stop' | 'next'; label: string; updates?: boolean }
  /** The tests run in order. From the case that fits, or the one without a test, the steps run on until a `leave`. */
  | {
      op: 'switch'
      value: Value
      cases: readonly { test: Value | undefined; steps: readonly Step[] }[]
      helpers: { value: string; label: string; from: string }
      at: number
    }
  /** Ends the `switch` with this label. */
  | { op: 'leave'; label: string }
  /** The statements on one side of an `if`, when they have no form. */
  | { op: 'lost'; error: PortableError; at: number }
  /** Ends the statements of a `try`, to go on with the way out that has this number, from 1, in its `exit`. */
  | { op: 'exit'; name: string; way: number }
  | { op: 'return'; value: Value; ending: Ending }
  /** `ending`: of what it is thrown in, callbacks aside. */
  | { op: 'throw'; error: Failure; ending: Ending; at: number }
  | {
      op: 'try'
      steps: readonly Step[]
      caught: { takes: readonly Step[]; steps: readonly Step[] } | undefined
      finally: readonly Step[] | undefined
      helpers: { result: string; error: string }
      /** Something in it may wait. */
      waits: boolean
      /** Where a `break` or a `continue` in it goes on after that, for a target whose `try` nothing else leaves. */
      exit: Exit | undefined
      /** What a `return` in it leaves after that. `response`: with a response. */
      ending: Ending
      response: boolean
      at: number
    }
  /** Code that has no operation here yet: the Rust of it. */
  | { op: 'rust'; code: string }

/** What leaves a loop, a turn of it or a `switch`. */
export type Leave = Extract<Step, { op: 'stop' | 'next' | 'leave' }>

/** The ways out of a `try` other than a `return`. `name`: a variable for the number of the one that was taken, or 0. */
export interface Exit {
  name: string
  ways: readonly Step[]
}

/** The body of a function. */
export interface Body {
  /** Gives the parameters their values. */
  takes: readonly Step[]
  /** One value, or statements that may end without a `return`. */
  does: { gives: Value; ending: Ending } | { steps: readonly Step[] }
  /** It calls others of the app, so it may be on its way to itself. */
  calls: boolean
}

/** A function of the app. */
export interface Fn {
  name: string
  params: readonly string[]
  body: Body
  waits: boolean
  at: number
}

/** Code that has no operation yet, as its Rust. */
export const leaf = (code: string): Value => ({ op: 'rust', code })

/** The value of a helper variable. */
export const held = (name: string): Value => ({ op: 'helper', name, last: false })

/** An item of the list that a loop goes through, which the list keeps meanwhile. */
export const itemOf = (name: string): Value => ({ op: 'helper', name, last: false, lent: true })
