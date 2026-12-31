/** What portable code can't have of the language itself: statements, operators, functions, classes, globals, packages. */
import {
  inHooks,
  inModule,
  inPage,
  internal,
  mistake,
  type Refusal,
  type Rule,
  refused,
  refusedElsewhere,
} from '../rule.ts'

export const NPM =
  'Server code that runs in Rust can only use Fyrqo built-ins and `rust:` imports. Move this into a Rust crate (`#[fyrqo::export]`) and import it with `import { f } from "rust:crate"`, or set `portable: false` (TS runtime only).'
const CLOSURE =
  'Functions are only portable as callbacks of array methods (map, filter, find, some, every, reduce) and as render props (`<Await>`, `<For>`, `<Show>`). Declare another one by its own name, `const all = () => …`, and call it by that.'
const CLASS =
  'A class is portable at the top of a file when its constructor only sets the fields and its methods only read them. Use plain objects and functions for the others.'

const RANGE = "`[...'.'.repeat(n)].map((_, i) => …)`"
const LIST = `\`n\` items are ${RANGE}, and a copy of a list is \`[...xs]\``

/** What portable code lacks, by its name in JavaScript or its kind of statement, and what to write instead. */
const LACKING: Readonly<Record<string, { instead: string; rule: Rule }>> = Object.fromEntries(
  (
    [
      ['Array', LIST, 'const a = Array(n)'],
      [
        'Intl',
        '`number()` and `date()` of `fyrqo/fmt` give the same text on both runtimes',
        "const f = new Intl.NumberFormat('en')",
      ],
      ['Map', 'use an object, `o[key]`', 'const m = [new Map()]'],
      ['Object.assign', 'write `{ ...a, ...b }`', 'const a = Object.assign(o, { b: 1 })'],
      ['Set', 'use a list, `xs.includes(x)`', 'const s = [new Set(xs)]'],
      [
        'URL',
        'read `ctx.url`, or pass the address on as text',
        "const u = new URL('https://example.com')",
      ],
      ['crypto', 'make it in a `rust:` function', 'const k = crypto.getRandomValues(xs)'],
      [
        'delete',
        'make an object without the field, `const { field, ...rest } = o`',
        'const a = o; delete a.a',
      ],
      [
        'fyrqo/client',
        'call the address itself, `await fetch(url)`, or set `portable: false` (TS runtime only)',
        inModule(
          "import { createClient } from 'fyrqo/client'\nexport const api = () => createClient()",
        ),
      ],
      [
        'instanceof',
        'it asks for `Error`, for the errors that JavaScript has and for classes of errors of the app. Of what a package throws ask for the `name`',
        'const a = o instanceof Date',
      ],
      [
        'ImportExpression',
        'import the module at the top of the file',
        "const m = await import('./m.ts')",
      ],
    ] as const
  ).map(([what, instead, example]) => [
    what,
    { instead, rule: refused(`\`${written(what)}\``, example, () => '').rule },
  ]),
)

/** Statements and expressions as the code has them, where the name of their kind does not say it. */
function written(type: string): string {
  const names: Readonly<Record<string, string>> = {
    ImportExpression: 'import()',
  }
  return Object.hasOwn(names, type) ? (names[type] ?? type) : type
}

export const LANGUAGE = {
  npm: refused(
    'packages from npm',
    inModule(
      "import slugify from 'slugify'\nexport const slug = (title: string) => slugify(title)",
    ),
    (name: string, source: string) => `\`${name}\` comes from "${source}". ${NPM}`,
  ),
  duoryn: refused(
    'functions of `.duo` files',
    inModule(
      "import { total } from 'duo:lib/prices'\nexport const sum = (cents: number[]) => total(cents)",
    ),
    (name: string, source: string) =>
      `\`${name}\` is a Duoryn function, of "${source}". A Rust server has it compiled in, or runs it in a program beside it when it needs files, the network or the environment, which works on Linux with an x86-64 processor. Set \`portable: false\` (TS runtime only).`,
  ),
  wholeModule: refused(
    '`import * as name` of a file',
    inModule("import * as prices from './prices.ts'\nexport const all = () => prices"),
    (name: string, source: string) =>
      `\`${name}\` is a whole module, which portable code can't hold. Import what you use of it by name: \`import { … } from '${source}'\`.`,
  ),
  alias: refused(
    'path aliases',
    inModule("import { price } from '#lib/prices.ts'\nexport const one = () => price"),
    (name: string, source: string) =>
      `\`${name}\` comes from "${source}", which is a path alias. The Rust build does not read these: import the file by its relative path, such as \`'../${source.replace(/^[#~$@]\/?/, '')}'\`.`,
  ),
  enumValue: refused(
    'enums with a value that code works out',
    inModule('enum Level { Low = "low".length, High }\nexport const low = () => Level.Low'),
    () =>
      'An enum is portable when its values stand in the code: write `const Level = { Low: 3, High: 4 } as const`.',
  ),
  classDeclaration: refused(
    'classes that change themselves, extend others or have static or private `#` fields',
    inModule('export class Cart { total = 0; add(n: number) { this.total += n } }'),
    () => CLASS,
  ),
  customElement: refused(
    'custom elements in server code',
    inModule('export class Clock extends HTMLElement {}'),
    () =>
      'A custom element is code for the browser: name its module in `elements` (fyrqo.config.ts), and the build loads it there.',
  ),
  classExpression: refused('class expressions', 'const Cart = [class {}]', () => CLASS),
  newObject: refused(
    'objects of a class, `new Name()`',
    'const w = new WeakMap()',
    (made: string) => `${made}. ${CLASS}`,
  ),
  functionValue: refused(
    'functions as values',
    'const table = [{ double: (x) => x * 2 }, { none: 1 }]',
    () => `A function value here is not portable. ${CLOSURE}`,
  ),
  functionEarly: refusedElsewhere(
    'functions in another one that call each other in a circle, or that are used before what they read is there',
    (name: string) =>
      `\`${name}\` calls itself through another function, or is used before what it reads is there. Put it at the top of the file, and give it what it reads.`,
  ),
  functionChanges: refusedElsewhere(
    'a function as a value that reads a variable which changes later',
    (name: string) =>
      `\`${name}\` changes after this function is made, which has the value from before. Give it a copy: \`const now = ${name}\`.`,
  ),
  functionName: refused(
    'the `retry` of an `<ErrorBoundary>` as a value',
    inPage('<ErrorBoundary fallback={(e, retry) => <p>{retry}</p>}><p>a</p></ErrorBoundary>'),
    (name: string) => `\`${name}\` is a function. ${CLOSURE}`,
  ),
  calledHere: refused(
    'calling a value that is not a function of the app',
    'const f = o.a; f()',
    (name: string) => `\`${name}\` can't be called here. ${CLOSURE}`,
  ),
  unnamedCall: refused(
    'calling a function without a name',
    '(() => 1)()',
    () =>
      'This call is not portable: give the function a name, `const f = () => …`, and call `f()`.',
  ),
  assignmentValue: refused(
    'an assignment as a value, when the expression reads the variable elsewhere too or the function does not own it',
    'let a = 0; const b = [a, (a = 1)]',
    () =>
      'An assignment is only portable as a value when nothing beside it in the expression reads the variable, and the variable is one of the function: make it a statement (`x = y;`, `x++;`).',
  ),
  comma: refused(
    'the comma operator',
    'const a = (n, 2)',
    () => 'Comma expressions are not portable.',
  ),
  importMeta: refused(
    '`import.meta`',
    'const here = [import.meta]',
    () =>
      '`import.meta` is not portable, except `import.meta.env.DEV`, `import.meta.env.FORM` and the public variables (`import.meta.env.<prefix>NAME`), which the build inlines.',
  ),
  bigint: refused('BigInt', 'const big = 1n', () => 'BigInt is not portable.'),
  literal: internal('a literal of another kind', () => 'This literal is not portable.'),
  browserGlobal: mistake(
    'browser globals on the server',
    'const width = window.innerWidth',
    (name: string) => `\`${name}\` doesn't exist on the server.`,
  ),
  process: refused(
    '`process`',
    'const p = [process]',
    () =>
      '`process` is not portable: the Rust runtime has no Node globals. Read a server variable as `process.env.NAME` or `ctx.platform.env.NAME`.',
  ),
  global: refused(
    'other globals of a JavaScript engine',
    'const a = [WebAssembly]',
    (message: string) => `${message}.`,
  ),
  globalCall: refused(
    'functions of a JavaScript engine',
    'const a = reportError(text)',
    (name: string) => `\`${name}()\` is not available in portable code. ${NPM}`,
  ),
  timers: refused(
    'timers',
    'setTimeout(() => load(), 5)',
    (name: string) =>
      `\`${name}\` is not portable: wait with \`await sleep(ms)\` from \`fyrqo/server\`, or do the work in a \`rust:\` function.`,
  ),
  typeOf: refused(
    '`typeof` of a global that only JavaScript servers have',
    'const node = typeof process',
    (name: string) =>
      `\`typeof ${name}\` is not portable: servers that run JavaScript have \`${name}\`, and the Rust server does not. To find a browser, ask for \`typeof window\`.`,
  ),
  operator: internal(
    'an operator that it does not know',
    (operator: string) => `The \`${operator}\` operator is not portable.`,
  ),
  statement: refused(
    'labels and other statements',
    'outer: { n }',
    (message: string) => `${message}.`,
  ),
  optionalCall: refused(
    'optional calls, `f?.()`',
    'const a = twice?.(n)',
    () =>
      '`?.()` is not portable: call the function directly, or check the value it belongs to (`value?.method()`).',
  ),
  optionalChain: internal('an optional chain', () => 'This optional chain is not portable here.'),
  spreadArguments: refused(
    'spread arguments',
    'const a = text.concat(...xs)',
    () => 'Spread arguments are not portable: pass each one, `f(xs[0], xs[1])`.',
  ),
  extraArgument: refused(
    'arguments that Rust has no way to pass on',
    'const a = JSON.stringify(o, [], 2)',
    (call: string, takes: string) =>
      `\`${call}\` takes ${takes} in portable code; the Rust build has no way to pass this one.`,
  ),
  objectMethods: refused(
    'getters, setters and methods in object literals',
    'const a = { get b() { return 1 } }',
    () =>
      'Getters, setters and methods in object literals are not portable. Declare the function by its own name, and call it by that.',
  ),
  prototypeKey: refused(
    '`__proto__` in an object literal',
    'const a = { __proto__: o }',
    () => '`__proto__` sets the prototype of an object, and portable objects have none.',
  ),
  arrayHole: refused(
    'holes in arrays',
    'const a = [1, , 2]',
    () => 'A hole in an array is not portable: write `undefined` there.',
  ),
  computedPattern: refused(
    'computed keys in destructuring',
    'const { [text]: a } = o',
    () => 'Computed keys in destructuring are not portable.',
  ),
  nameKey: refused(
    'a store of a hook taken apart in the parameter',
    inHooks('export function onStart({ kv: { get } }) {}'),
    (key: string) => `Name \`${key}\` here and use it by its name.`,
  ),
  restParameter: refused(
    'rest parameters',
    'const a = xs.map((...all) => all.length)',
    () =>
      'A rest parameter is portable in a function of the file that is called by its name, `const sum = (...xs: number[]) => …` and `sum(1, 2)`. Here name each parameter.',
  ),
  pattern: internal('another pattern', () => 'This pattern is not portable.'),
  awaitOutside: refused(
    '`await` outside an async function',
    inModule("export const page = await fetch('https://example.com')"),
    () =>
      '`await` is only portable inside async functions. What a constant of the module would wait for, load in the function that uses it.',
  ),
  forAwait: refused(
    '`for await`',
    'for await (const x of xs) {}',
    () => '`for await` is not portable.',
  ),
  loopVariable: refused(
    '`for…of` with a variable from outside the loop',
    'let last = 0\nfor (last of xs) {}',
    () =>
      'A `for…of` loop needs a variable of its own: `for (const x of xs)`. To keep an item, assign it in the loop: `last = x`.',
  ),
  throwValue: refused(
    'throwing something else than an error',
    'throw text',
    () =>
      'Throw an error in portable code: `throw new Error(message)`, or `error(status, message)`.',
  ),
  constValue: internal('`const` without a value', () => 'const needs a value.'),
  varAgain: refused(
    'a `var` in a block, of a name that the function has already',
    'var a = 1; { var a = 2 }',
    (name: string) =>
      `This \`var ${name}\` is the one above, not a new variable: leave out its \`var\`.`,
  ),
  updateConst: mistake(
    'updating what is not a `let`',
    'const a = 1; a++',
    () => 'Only `let` variables can be updated.',
  ),
  assignConst: mistake(
    'assigning to what is not a `let`',
    'const a = 1; a = 2',
    (name: string) => `\`${name}\` can't be assigned (declare it with \`let\`).`,
  ),
  uselessStatement: refused(
    'a statement that does nothing',
    'n > 2',
    () => 'Expression statements without effects are not portable.',
  ),
  changeObject: refused(
    'changing an object or a list',
    'const a = o; a.a = 2',
    () =>
      'This changes an object or a list for everybody who has it, and here each one has a copy. It works on one that is made in the same block, as in `const sums = {}`, as a statement of its own, and before it is given to something else. Or make a new one: `{ ...obj, key: value }`.',
  ),
  assignPattern: refused(
    'destructuring into variables that exist',
    'let a = 0; [a] = xs',
    () => 'This assignment is not portable.',
  ),
  moduleUpdate: refused(
    'an assignment to module state that reads it again',
    inModule('let hits = 1\nexport function hit() { hits += hits }'),
    () => 'Use a simple increment or an app store for a read-modify-write operation.',
  ),
  moduleOperator: refused(
    'other assignments to module state',
    inModule('let hits = 1\nexport function hit() { hits |= 2 }'),
    (operator: string) => `\`${operator}\` is not portable on module state.`,
  ),
  moduleTransform: refused(
    'updates of module state that call or wait for something',
    inModule(
      'let seen: string[] = []\nconst add = (x: string) => [x]\nexport function see(x: string) { seen = [...seen, ...add(x)] }',
    ),
    () =>
      'Only pure value transforms are portable in a module read-modify-write. Compute other inputs first or use an app store.',
  ),
  valueHere: refused(
    'the name of a function as a value',
    'const table = [[twice]]',
    (name: string) => `\`${name}\` can't be used as a value here.`,
  ),
  builtinHere: refused(
    'a function of Fyrqo without a Rust form',
    'const a = paginate(3)',
    (name: string) => `\`${name}\` is not portable.`,
  ),
} as const

/** The rule for `what` that portable code lacks, or `other`. `message`: what is not portable, without the full stop. */
export function lacking(what: string, message: string, other: (text: string) => Refusal): Refusal {
  const known = Object.hasOwn(LACKING, what) ? LACKING[what] : undefined
  return known ? { rule: known.rule, text: `${message}: ${known.instead}.` } : other(message)
}

/** Whether portable code has something to write instead of `what`. */
export const hasInstead = (what: string): boolean => Object.hasOwn(LACKING, what)

/** For a kind of statement or expression that portable code lacks. */
export const lacks = (type: string): Refusal =>
  lacking(type, `\`${written(type)}\` is not portable`, LANGUAGE.statement)

/** Why an imported `name` can't be used. `whole`: it is a module of its own, `import * as name`. */
export function foreign(name: string, from: { source: string; whole?: true }): Refusal {
  const { source, whole } = from
  if (whole && /^(\.|\/|rust:|@?fyrqo\/)/.test(source)) return LANGUAGE.wholeModule(name, source)
  if (hasInstead(source))
    return lacking(source, `\`${name}\` of "${source}" is not portable`, LANGUAGE.global)
  if (source.startsWith('duo:')) return LANGUAGE.duoryn(name, source)
  // No package has such a name.
  return /^([#~$]|@\/)/.test(source) ? LANGUAGE.alias(name, source) : LANGUAGE.npm(name, source)
}

/** What the list says is lacking, each with its rule. */
export const lackingRules = (): Rule[] => Object.values(LACKING).map(({ rule }) => rule)
