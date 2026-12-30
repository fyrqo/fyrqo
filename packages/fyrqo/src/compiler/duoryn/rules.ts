/**
 * What the Duoryn target can't have, besides what no portable code can (`targets/rules`). Where Duoryn would give
 * something else than JavaScript, the function stays JavaScript: a difference that nobody hears of is worse.
 */

import { GROWING } from '../rust/lists-alone.ts'
import {
  ANSWER_INIT,
  CONTEXT_PART,
  CONTEXT_STORE,
  SET_COOKIE,
  SET_HEADER,
  SET_SESSION,
} from '../rust/request.ts'
import { OPEN_FORMAT } from '../rust/rules/formats.ts'
import { NO_PATTERNS } from '../rust/rules/patterns.ts'
import { BODY_READ, FETCH_ANSWER, FETCH_FORM } from '../rust/typed-fetch.ts'
import { PAGE_PART } from '../rust/typed-pages.ts'
import { OPEN_FORMS, OTHER_CATALOG } from '../rust/typed-speech.ts'
import { STORE_SCOPE } from '../rust/typed-stores.ts'
import {
  inEndpoint,
  inModule,
  internal,
  type Refusal,
  type Rule,
  refused,
  refusedElsewhere,
} from '../targets/rule.ts'

const fn = (params: string, body: string) => inModule(`export function f(${params}) { ${body} }`)

/** Why something stays JavaScript that uses what stays JavaScript for `why`: the first reason of all, and where it is. */
function rootOf(why: string): string {
  const [, used, root = why] =
    /^(`.+?` \(.+?\)) stays JavaScript, so what uses it does too: (.*)$/s.exec(why) ?? []
  return used && !root.startsWith('in `') ? `in ${used}, ${root}` : root
}

export const DUORYN = {
  generator: refused(
    'generator functions',
    inModule('export function* f(n: number) { yield n }'),
    () => 'A generator stops between its values, and a function in Duoryn runs to its end.',
  ),
  waits: refused(
    '`await` of something else than a function',
    inModule("export const f = async () => (await fetch('https://a.example/')).status"),
    () =>
      '`await` has a Duoryn form before a call of a function of the app, before `Promise.all()` and, in an endpoint or a page, before `fetch()`. It has none before what the server gives.',
  ),
  together: refusedElsewhere(
    'functions in `Promise.all()` that ask other servers',
    () =>
      'JavaScript asks the other servers at once here. Duoryn does that for calls of `fetch()` that stand in the list themselves: `Promise.all([fetch(a), fetch(b)])`.',
  ),
  asyncCircle: refused(
    'async functions that call themselves',
    inModule(
      'export async function f(n: number): Promise<number> { return n > 0 ? 1 + (await f(n - 1)) : 0 }',
    ),
    () =>
      'Each `await` frees the stack in JavaScript, so such calls can go deeper there than in Duoryn.',
  ),
  generic: refused(
    'functions with type parameters',
    inModule('export function f<T>(xs: T[]): number { return xs.length }'),
    () =>
      'A function with type parameters has a Duoryn form where code in Duoryn calls it, one for each type that it is used with.',
  ),
  functionType: refusedElsewhere(
    'a function as a value whose type is not clear, or that has type parameters',
    () =>
      'A function that is a value needs one clear type here: what it takes and gives has to have a form in Duoryn.',
  ),
  functionActs: refusedElsewhere(
    'a function as a value that calls another server, or that changes the answer',
    () =>
      'A function that is a value may only work something out here: make the call or the change before it.',
  ),
  manyParams: refused(
    'functions with more than 16 parameters',
    inModule(
      `export const f = (${Array.from({ length: 17 }, (_, i) => `a${i}: number`).join(', ')}) => a0`,
    ),
    () => 'A function in Duoryn has at most 16 parameters: pass an object.',
  ),
  assertion: refused(
    'assertions, `as` and `!`',
    fn('xs: string[]', 'const first = xs[0]!; return first'),
    (written: string) =>
      `\`${written}\` tells TypeScript a type that it can't check, and Duoryn relies on the types: test the value instead.`,
  ),
  silenced: refused(
    'comments that keep TypeScript quiet, such as `@ts-ignore`',
    inModule('export function f(n: number) {\n  // @ts-ignore\n  return n.nope\n}'),
    (comment: string) =>
      `\`${comment}\` hides what TypeScript finds, and Duoryn relies on the types: solve what it hides.`,
  ),
  type: refused(
    'values of a type that Duoryn does not have, such as `any`',
    fn('n: any', 'return n > 1'),
    (what: string) => `The type here is ${what}, which Duoryn has no type for.`,
  ),
  typeError: refused(
    'code that TypeScript finds a mistake in',
    fn('n: number', 'return n.nope'),
    (text: string) => `TypeScript finds a mistake here, so its types say nothing: ${text}`,
  ),
  otherType: refused(
    'an object where one with other fields is wanted',
    fn('a: { x: number; y: number }', 'let b: { x: number } = a; b = { x: 1 }; return b.x'),
    (has: string, wants: string) =>
      `This is ${has}, and ${wants} is wanted: an object in Duoryn has exactly the fields of its type, in their order. Make one with these fields.`,
  ),
  longPattern: refused(
    'a regular expression whose repetitions come to more than 2,000 steps',
    {
      in: 'endpoint',
      code: "import { json } from 'fyrqo/server'\nexport const GET = () => json(/^(a{100}-){22}$/.test('a'))",
    },
    () =>
      'The repetitions of this regular expression come to more steps than a pattern in Duoryn has: test the length of the text, and repeat less.',
  ),
  mayBeMissing: refused(
    'using a value that may be missing',
    fn(
      'n: number',
      "const a: string | null = null; if (a) { const b: string = a; return b } return ''",
    ),
    (type: string) =>
      `This may be missing (${type}): test it first, or give another value with \`??\`.`,
  ),
  whichMissing: refused(
    'telling `null` from `undefined` in one value',
    fn('a: number', 'const none = a > 1 ? null : undefined; return none === null'),
    () =>
      'This is `null` or `undefined` and never a value, and the program can not tell which. Ask for both with `== null`.',
  ),
  fieldOrder: refused(
    'the fields of an object in another order than its type has',
    fn('a: number', 'const p: { x: number; y: number } = { y: a, x: a }; return p'),
    (order: string) =>
      `An object in Duoryn has its fields in the order of its type, which JSON shows: write them as ${order}.`,
  ),
  spreadOver: refused(
    'a field that may be left out, spread over another one',
    fn('a: { x?: number | undefined }', 'const b = { x: 1, ...a }; return b.x'),
    (name: string) =>
      `Whether \`${name}\` is left out or \`undefined\` decides what this gives, and Duoryn has one missing value for both. Write the field out.`,
  ),
  numberField: refused(
    'fields whose name is a number',
    fn('n: number', "return { b: n, 1: 'a' }"),
    (name: string) =>
      `JavaScript puts the field \`${name}\` before all others, wherever it is written: give it a name with a letter.`,
  ),
  groupsTaken: refusedElsewhere(
    'a function of `.replace()` that takes a group which a match may lack, or the place of the match',
    () =>
      'The function here takes more than the match and the groups that each match has, which has no Duoryn form yet.',
  ),
  chosenField: refused(
    'a change of the field that a value names, where no type lists the names, or where the fields have different types or may be left out',
    fn(
      "k: 'a' | 'b'",
      'const c: { a: number; b?: number } = { a: 1 }; c[k] = 2; return String(c.a)',
    ),
    () =>
      'Which field changes here is worked out. Give the name a type that lists the fields, all of one type and always there, or use a table: `const sums: Record<string, number> = {}`.',
  ),
  computedField: refusedElsewhere(
    'computed names of props of an island',
    () => 'A prop of an island has a fixed name in Duoryn.',
  ),
  placeInMixed: refused(
    'a worked-out place in a list whose items are of different types',
    fn('n: number', "return String([n, 'a'][n])"),
    () => 'Each item of this list has a type of its own: name the place with a number.',
  ),
  cutAgain: refused(
    'cutting a text after a change on another server or a `.duo` function with an effect',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nimport { sent } from 'duo:mail'\nexport const GET = async (ctx: { params: { id: string } }) => {\n  await sent(ctx.params.id)\n  return json(ctx.params.id.slice(0, 3))\n}",
    ),
    () =>
      'After what is done once, such as a change on another server or in a `.duo` function, the JavaScript can not begin this endpoint again. Something there may need it: a text cut through an emoji, or a line without a form. Put it before the change.',
  ),
  askedAgain: refused(
    'asking another server after something that is done once',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nexport const POST = async () => {\n  const made = await fetch('https://example.com/orders', { method: 'POST' })\n  const list = await fetch('https://example.com/orders')\n  return json([made.status, list.status])\n}",
    ),
    () =>
      'Some servers and answers are for JavaScript alone, which then runs the endpoint once more. After a call that changes something it can not, so such a call has to be the last one here, and its JSON can only be passed on.',
  ),
  session: refusedElsewhere(
    '`ctx.session` in an app without sessions, or outside of an endpoint',
    () => 'The app has no `sessions()` in its plugins.',
  ),
  sessionType: refusedElsewhere(
    'a value of the session that has no type',
    (name: string) =>
      `Nothing says what \`session.get('${name}')\` is. Say it once for the app: \`declare module 'fyrqo/router' { interface SessionData { ${/^[A-Za-z_$][\w$]*$/.test(name) ? name : `'${name}'`}: string } }\`.`,
  ),
  linkBehindProxy: refusedElsewhere(
    'a link to another language that has its own domain, behind a proxy',
    () =>
      'Languages have a domain each here, and `server.trustProxy` leaves it to each request whether a link begins with `https:`.',
  ),
  callsPerHost: refusedElsewhere(
    'calls to other servers with `server.fetch.connectionsPerHost`',
    () =>
      '`server.fetch.connectionsPerHost` counts the calls of the whole server, which the program makes in many processes.',
  ),
  comparedScript: refusedElsewhere(
    'a `<script>` in a page of an app with `security.report`',
    () =>
      '`security.report` compares the scripts of a page that has its own with those of the build, which the JavaScript does.',
  ),
  comparedHeader: refusedElsewhere(
    'a header that `security.report` compares, or HTML from an endpoint, in an app with it',
    (name: string) =>
      `\`security.report\` compares pages with \`${name}\` set here with what the build knows, which the JavaScript does.`,
  ),
  bodyRead: BODY_READ,
  bodyAgain: refused(
    'reading the body of a request twice',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nexport const POST = async (ctx: { request: Request }) => {\n  const first = await ctx.request.text()\n  return json([first, await ctx.request.text()])\n}",
    ),
    () =>
      'The body can be read once, by the endpoint or a function that gets its `ctx`. A hook, or an endpoint whose `route()` has a schema for the body, has no form for it.',
  ),
  fetchForm: FETCH_FORM,
  fetchAnswer: FETCH_ANSWER,
  jsonType: refused(
    'reading a part of the JSON of another server that has no type',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nexport const GET = async () => {\n  const answer = await fetch('https://example.com/user')\n  const user = await answer.json()\n  return json(user.name)\n}",
    ),
    () =>
      'Say what this JSON has: `const user: User = await answer.json()`. Without a type it can only be passed on.',
  ),
  method: refused(
    'other methods of strings and lists',
    fn('n: number', 'return [n, [n]].join()'),
    (name: string) => `\`.${name}()\` has no Duoryn form yet.`,
  ),
  keyedBy: refused(
    'a `Map` or a `Set` by objects, or whose types nobody can tell',
    fn('', 'return new Set([{ a: 1 }]).size'),
    (what: string) =>
      `This \`${what}\` needs texts, numbers or booleans as its keys${what === 'Map' ? ', and a list of pairs: `[key, value]`' : ''}. Write the types when it begins empty: \`new ${what}<${what === 'Map' ? 'string, number' : 'string'}>()\`.`,
  ),
  argument: refused(
    'arguments of a method that Duoryn has no form for',
    fn('a: number[], n: number', 'return a.includes(n, 1)'),
    (what: string) => what,
  ),
  regex: NO_PATTERNS,
  format: OPEN_FORMAT,
  growing: GROWING,
  storeScope: STORE_SCOPE,
  contextPart: CONTEXT_PART,
  contextStore: CONTEXT_STORE,
  answerInit: ANSWER_INIT,
  setCookie: SET_COOKIE,
  setHeader: SET_HEADER,
  setSession: SET_SESSION,
  otherCatalog: OTHER_CATALOG,
  openForms: OPEN_FORMS,
  cookieAgain: refused(
    'reading a cookie after it was set',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nexport const GET = (ctx: { cookies: { get(name: string): string | undefined; set(name: string, value: string): void } }) => {\n  ctx.cookies.set('a', '1')\n  return json(ctx.cookies.get('a') ?? null)\n}",
    ),
    (name: string) =>
      `The cookie \`${name}\` may have been set before it is read here: read it first, or use the value that was set.`,
  ),
  builtin: refused(
    'other functions of JavaScript, `typeof` and `void`',
    fn('t: string', 'return Math.cosh(t.length)'),
    (name: string) => `\`${name}\` has no Duoryn form yet.`,
  ),
  numbersOnly: refused(
    'arithmetic with something else than numbers',
    fn('a: boolean', 'return +a'),
    (type: string) => `JavaScript makes a number of this ${type}, and Duoryn does not.`,
  ),
  identity: refused(
    '`===` between objects or lists',
    fn('a: number[], b: number[]', 'return a === b'),
    () =>
      'JavaScript asks whether both are the same object, and Duoryn whether they hold the same values.',
  ),
  otherKinds: internal(
    'comparing values of different kinds, which TypeScript refuses first',
    (a: string, b: string) => `Duoryn compares values of one type, and these are ${a} and ${b}.`,
  ),
  asText: refused(
    'an object or a list as text',
    fn('xs: number[]', 'return `${xs}`'),
    (type: string) => `Duoryn has no text for ${type}: say what to write of it.`,
  ),
  mixedValue: refused(
    'a value of one of two kinds',
    fn('a: number, b: boolean', 'return [b && { a }, a].length'),
    (a: string, b: string) => `This gives ${a} or ${b}, and a value in Duoryn has one type.`,
  ),
  callbackReturn: refused(
    'a `return` of a callback in a loop',
    fn(
      'xs: number[]',
      'return xs.map((x) => { for (const y of xs) { if (y > x) return y } return x })',
    ),
    () =>
      'Let the callback give its value outside of the loop, or make the loop a function of its own.',
  ),
  outerLoop: refused(
    '`break` and `continue` of an outer loop, with a label',
    fn(
      'xs: number[]',
      'let n = 0; all: for (const x of xs) { for (const y of xs) { if (y > x) continue all; n++ } } return n',
    ),
    () => 'Write the inner loop as a function, and leave it with a `return`.',
  ),
  switchFalls: refused(
    'a `case` that runs on into the next one, or a `break` before its end',
    fn(
      'n: number',
      "let t = 'b'; switch (n) { case 1: if (t) break; t = 'a'; break; default: t = '' } return t",
    ),
    () => 'End each `case` that does something with one `break` or `return`.',
  ),
  finally: refused(
    '`finally`',
    fn('n: number', 'let a = n; try { if (a > 1) return a } finally { a = 0 } return a'),
    () =>
      'It works where no `return`, `break` or `continue` leaves the `try` early. Keep the value in a variable, and return it behind `finally`.',
  ),
  triedRecursion: refused(
    'a recursion inside of `try`',
    inModule(
      'const sum = (n: number): number => (n < 1 ? 0 : n + sum(n - 1))\nexport const f = (n: number) => { try { return sum(n) } catch { return 0 } }',
    ),
    () =>
      'JavaScript gives `catch` an error when a recursion goes too deep, and Duoryn ends the whole call: call it outside of `try`.',
  ),
  sortOrder: refused(
    'a `sort` by something else than numbers or texts',
    fn('xs: number[]', 'return [...xs].sort((a, b) => (a > b ? 1 : 0))'),
    () =>
      'Sort by numbers of the items, `(a, b) => a.price - b.price || b.id - a.id`, or by texts, `(a, b) => (a.name < b.name ? -1 : 1)`. Without a comparison JavaScript orders by the texts of the items, which works here for a list of texts. What it makes of a comparison that is no order depends on the engine. So does the place of an item whose number is `NaN`, which Duoryn may put elsewhere.',
  ),
  outsideFields: refused(
    'the fields of an object from outside, as JSON or as a list',
    fn('a: { x: number }', 'return JSON.stringify(a)'),
    () =>
      'JavaScript may pass an object with more fields than its type has, or in another order, and this shows them. Write the fields out: `{ id: item.id }`.',
  ),
  looseFields: refused(
    'the list of fields of which one may be left out',
    fn(
      'n: number',
      'const a: { x?: number } = n > 1 ? { x: n } : {}; return Object.keys(a).length',
    ),
    (name: string) =>
      `Whether \`${name}\` is left out or \`undefined\` decides what this gives, and Duoryn has one missing value for both.`,
  ),
  errorValue: refused(
    'a part of an error that only JavaScript has',
    fn('n: number', "return (new Error('a').stack ?? '') + n"),
    () =>
      'Of an error, Duoryn has the `name`, the `message`, the class and the fields of your own classes.',
  ),
  instance: refused(
    'an object of a class as a whole',
    inModule(
      'class Cart { constructor(readonly rows: string[]) {} }\nexport const f = (rows: string[]) => JSON.stringify(new Cart(rows))',
    ),
    () =>
      'Of an object of a class, Duoryn has the fields and the methods by their names. Make an object of what is shown or copied: `{ id: cart.id }`.',
  ),
  thrown: refused(
    'throwing a value that is not made there',
    inModule(
      'const twice = (n: number) => n * 2\nexport function f(n: number) { if (n > 1) throw twice(n); return n }',
    ),
    () => 'Throw `new Error(text)` or `error(status, text)` in Duoryn.',
  ),
  thrownConstant: refused(
    'a constant whose value can fail',
    inModule(
      "const pick = (n: number) => { if (n > 1) throw new Error('a'); return n }\nconst first = pick(2)\nexport const f = () => first",
    ),
    () => 'A constant in Duoryn is made at its first use, where nothing could catch its error.',
  ),
  rest: refused(
    '`...rest` of an object',
    fn('a: { x: number; y: number }', 'const { x, ...rest } = a; return rest.y + x'),
    () => 'Name the fields that you use.',
  ),
  fromPackage: refused(
    'names from a package',
    inModule("import { rate } from 'rates'\nexport const f = (n: number) => n * rate"),
    (source: string) =>
      `This comes from \`${source}\`, which is no TypeScript file of the app: the compiler has no code of it.`,
  ),
  fromDuoryn: refused(
    'functions of `.duo` files with other types',
    inModule(
      "import { total } from 'duo:lib/prices'\nexport const sum = (cents: number[]) => total(cents)",
    ),
    (source: string) =>
      `This function of \`${source}\` takes or gives a type that the program can't make of one of TypeScript yet: a \`Map\`, an enum whose variants hold values, a type of another file, or an \`Option\` with a default that is a value.`,
  ),
  fromOther: refused(
    'names from a file that is not TypeScript',
    inModule("import data from './README.md'\nexport const f = (n: number) => data + n"),
    (source: string) =>
      `\`${source}\` is neither TypeScript nor JSON: write what you use of it as a constant.`,
  ),
  wholeFile: refused(
    'a whole file as a value, `import * as`',
    inModule(
      "import * as all from './rates.ts'\nexport const f = (n: number) => Object.keys(all).length + n",
    ),
    (source: string) =>
      `This needs all that \`${source}\` exports at once: import the names that you use of it, or read them as \`all.name\`.`,
  ),
  noExport: internal(
    'a name that the other file does not export, which TypeScript refuses first',
    (name: string, source: string) => `\`${source}\` has no export \`${name}\`.`,
  ),
  fromBroken: internal(
    'names from a file that does not parse',
    (source: string, text: string) => `\`${source}\` has a mistake: ${text}`,
  ),
  changed: refused(
    'a constant with an object or a list that other code changes',
    inModule(
      'const seen: number[] = []\nexport const add = (n: number) => seen.push(n)\nexport const f = () => seen.length',
    ),
    (name: string, where: string) =>
      `\`${name}\` may be changed ${where}, and a constant in Duoryn keeps the value that it began with. Change a copy there: \`[...items]\`, \`{ ...fields }\`.`,
  ),
  givenBack: refused(
    'an object or a list that the function was given, as its result',
    fn('xs: number[]', 'return xs'),
    () =>
      'This may give back an object or a list that something else has as well. JavaScript passes the same one and Duoryn a copy, which `===` and a later change show. Other compiled functions can call it. Give a new one: `[...items]`, `{ ...item }`.',
  ),
  state: refused(
    'a `let` of a module',
    inModule('let hits = 0\nexport function f() { hits += 1; return hits }'),
    () => 'A program in Duoryn has no variables outside of its functions.',
  ),
  staysJavaScript: refused(
    'calling a function that stays JavaScript',
    inModule(
      'const half = (n: number) => Math.cosh(n)\nexport const f = (n: number) => half(n) + 1',
    ),
    (name: string, where: string, why?: string) =>
      `\`${name}\` (${where}) stays JavaScript, so what uses it does too${why ? `: ${rootOf(why)}` : '.'}`,
  ),
  halfCharacter: refused(
    'half an emoji in a text',
    fn('t: string', "return t + '\\ud83c'"),
    () => 'A text in Duoryn holds whole characters.',
  ),
  shownTruth: refused(
    'asking whether an element is there',
    inModule(
      "import type { JSX } from 'fyrqo'\nexport const f = (icon: JSX.Element) => (icon ? 1 : 2)",
    ),
    () =>
      'An element is a text in Duoryn, which does not say whether it was `null`. Ask for the value that it was made from.',
  ),
  pagePart: PAGE_PART,
  pageWaits: refusedElsewhere(
    'a component that waits, in a page with a `+loading` page or in a `<Suspense>`',
    () =>
      'Visitors see the `+loading` page or the `fallback` of a `<Suspense>` while a component of this page waits, and the program sends a page as a whole. Load the data in the `loader`.',
  ),
  pageActs: refusedElsewhere(
    'a page that changes something, on another server or with a `.duo` function',
    () =>
      'This page calls a `.duo` function that does more than calculate, or sends another server something else than a `GET`. When the page then fails, the JavaScript makes the error page and would do that again.',
  ),
  hookFunction: refusedElsewhere(
    'a hook that is no function of the app here',
    () =>
      'List the functions themselves, `export const before = [identify, limit]`: from this file, from another one of the app, or in `sequence()`.',
  ),
  handleForm: refusedElsewhere(
    '`handle` that calls `resolve()` somewhere else than once in its middle',
    () =>
      'Write it as `async ({ ctx, resolve }) => { … const response = await resolve(ctx) … return response }`, with this line in no other block. `return resolve(ctx)` may stand anywhere before it.',
  ),
  localSet: refusedElsewhere(
    '`ctx.locals.name = value` outside of a hook that runs before the route',
    () =>
      'Only a `before` hook, and `handle` before it calls `resolve()`, can add to `ctx.locals` here.',
  ),
  hookResult: refusedElsewhere(
    'a hook that returns something else than an answer, `{ locals: { … } }` or nothing',
    () =>
      'A hook returns an answer, nothing, or, in `before`, `{ locals: { user } }` with the names written out.',
  ),
  afterContext: refusedElsewhere(
    'an `after` hook of `route()` that looks at headers which its method sets on `ctx`',
    () =>
      '`ctx.setHeader()` and `ctx.cookies.set()` come to the answer after the `after` hooks of `route()` have run. Set them on the answer, `json(value, { headers })`, or give the hook in `export const after`.',
  ),
  localLate: refusedElsewhere(
    '`ctx.locals` of `route({ before })` in a hook of its layouts or of the app that runs after the route',
    (name: string) =>
      `An \`after\` hook further out reads \`ctx.locals.${name}\`, which this method gives: give it another name, or give it in \`export const before\`.`,
  ),
  hookActs: refusedElsewhere(
    'a hook that changes something, on another server or with a `.duo` function',
    () =>
      'This hook calls a `.duo` function that does more than calculate, or sends another server something else than a `GET`. A request that goes on to the JavaScript runs the hooks there too, and would do that again.',
  ),
  toldAgain: refusedElsewhere(
    'an endpoint that changes something, in an app with `handleError`',
    () =>
      'After an unexpected error the JavaScript answers the request again to tell `handleError`, and this endpoint would then do its work twice.',
  ),
  afterThrows: refusedElsewhere(
    'an `after` hook that throws',
    () =>
      'An `after` hook here gives another answer or none: it does not throw, and calls nothing that does.',
  ),
  lateHeader: refusedElsewhere(
    '`ctx.setHeader()` in an `after` hook',
    () =>
      "The answer is made when an `after` hook runs. Set the header on it: `response.headers.set('x-shop', name)`.",
  ),
  lateCookie: refusedElsewhere(
    'an `after` hook that sets a cookie',
    () =>
      'The answer is made when an `after` hook runs, so its cookies have to be set before, such as in a `before` hook.',
  ),
  lateSession: refusedElsewhere(
    'an `after` hook that changes the session',
    () =>
      'The answer is made when an `after` hook runs, so the session has to change before, such as in the route.',
  ),
  sessionLater: refusedElsewhere(
    'reading the session after something before it on the way of the request may have changed it',
    () =>
      'A hook, a layout or the route may change the session before this reads it, which has no Duoryn form yet. Hand the value on in `ctx.locals`.',
  ),
  cookieLater: refusedElsewhere(
    'reading a cookie that something before it on the way of the request may have set',
    (name: string) =>
      `The cookie \`${name}\` may be set by a hook or the route and read by what runs after it, which has no Duoryn form yet. Hand the value on in \`ctx.locals\`.`,
  ),
  unknownLocal: refusedElsewhere(
    'a field of `ctx.locals` that no compiled hook gives',
    (name: string) =>
      `No hook of \`src/hooks.ts\` that runs before this returns \`{ locals: { ${name} } }\`.`,
  ),
  pageFunction: refusedElsewhere(
    'a page, a loader or a `head` that another file or a call gives',
    (name: string) =>
      `\`${name}\` is no function that this file has itself, and a server in Duoryn compiles only those of a page.`,
  ),
  imageSource: refusedElsewhere(
    'an `<Image>` whose `src` may be a text or an imported image',
    (type: string) =>
      `The \`src\` of an \`<Image>\` is a text or an imported image here, and not \`${type}\`.`,
  ),
  preferenceEarly: refusedElsewhere(
    'a reader preference outside of a component',
    () =>
      'Only what a page draws knows what the reader has chosen: read a `preference()` in a component, and give the value to your functions.',
  ),
  headList: refusedElsewhere(
    '`meta` and `links` of a `head` function that are not written out',
    () =>
      "Write `meta` and `links` as lists of objects here: `meta: [{ name: 'robots', content }]`.",
  ),
  syntax: internal('a file that does not parse', (text: string) => text),
  /** `about`: what no portable code can have, whose own text says what to do for Rust. */
  portable: internal(
    'what no portable code can have',
    (about: string) => `Duoryn has no form for this: ${about}.`,
  ),
  constantLooks: refused(
    'a constant of a file that looks at the clock',
    inModule('const STARTED = Date.now()\nexport const age = (now: number) => now - STARTED'),
    (name: string) =>
      `\`${name}\` is worked out when the server starts, and in Duoryn when something reads it first, which is another time.`,
  ),
  // What uses the constant is refused, so an example of its own can't show it: `duoryn-speech.test.ts` does.
  constantSpeaks: internal(
    'a constant of a file that takes a translated text apart',
    (name: string) =>
      `\`${name}\` is worked out once in JavaScript, in the language of the code. Work it out in a function.`,
  ),
  unfinished: internal('something without a form', (code?: string) =>
    code ? `\`${code}\` has no Duoryn form yet.` : 'This has no Duoryn form yet.',
  ),
} as const

/** What is said of a rule that every target has. A mistake is one on every target, and its text names none. */
export const shared = ({ rule, text }: Refusal): Refusal => ({
  rule,
  text: rule.mistake ? text : DUORYN.portable(rule.about).text,
})

/** Every rule of the target, for the tests that go through them. */
export const DUORYN_RULES: readonly Rule[] = Object.values(DUORYN).map(({ rule }) => rule)
