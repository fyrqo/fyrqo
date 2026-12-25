/** The line and the column of the offset `start` in `source`, both from 1. */
export function position(source: string, start: number): { line: number; column: number } {
  const before = source.slice(0, start)
  return { line: before.split('\n').length, column: start - before.lastIndexOf('\n') }
}

/** A construct the Rust build can't translate, with a code frame pointing at it. */
export class PortableError extends Error {
  override name = 'PortableError'
  readonly file: string
  readonly line: number
  readonly column: number
  constructor(message: string, file: string, source: string, start: number) {
    const { line, column } = position(source, start)
    const lines = source.split('\n')
    const frame = [line - 1, line, line + 1]
      .filter((n) => n >= 1 && n <= lines.length)
      .map(
        (n) =>
          `${n === line ? '>' : ' '} ${String(n).padStart(4)} | ${lines[n - 1]}${n === line ? `\n       | ${' '.repeat(Math.max(0, column - 1))}^` : ''}`,
      )
      .join('\n')
    super(`${file}:${line}:${column}: ${message}\n${frame}`)
    this.file = file
    this.line = line
    this.column = column
  }
}

/** The drivers of `src/hooks.ts` that no option gives the generated Rust server, and what there is instead. */
export const TS_ONLY_DRIVERS: ReadonlyMap<string, string> = new Map([
  [
    'queue',
    "For jobs in the app's database set `jobs.driver` to 'database'; that database can be a Rust driver.",
  ],
  [
    'pubsub',
    'A Rust server that you write yourself takes a broker with `App::builder().pubsub(…)`.',
  ],
])

/** Why something isn't portable, and what to do instead. */
export const HINT = {
  drivers: `\`drivers\` in src/hooks.ts are TS-runtime drivers. On the Rust runtime a driver is a Rust type implementing \`fyrqo::data::KvStore\`, \`Database\` or \`FileStore\` (see the Storage guide). Set \`data.<slot>.driver.rust\` to its factory path, such as \`my_store::driver\`. For an app that stays on the TS runtime set \`portable: false\`, or use the built-in drivers of the \`data\` options. The generated server has no such option for \`drivers.queue\` and \`drivers.pubsub\`. ${[...TS_ONLY_DRIVERS.values()].join(' ')}`,
  npm: 'Server code that runs in Rust can only use Fyrqo built-ins and `rust:` imports. Move this into a Rust crate (`#[fyrqo::export]`) and import it with `import { f } from "rust:crate"`, or set `portable: false` (TS runtime only).',
  date: 'Date arithmetic is not portable: use `fyrqo/fmt` helpers, or compute it in a `rust:` function. `Date.now()` and `new Date(value).toISOString()` are portable, and so are pieces of that text: `.slice(0, 4)` is the year in UTC.',
  closure:
    'Functions are only portable as callbacks of array methods (map, filter, find, some, every, reduce) and as render props (`<Await>`, `<For>`, `<Show>`). Declare another one by its own name, `const all = () => …`, and call it by that.',
  state:
    'Module-level mutable state is not portable (each Rust worker has its own). Use `ctx.kv` or a `rust:` function.',
  class: 'Classes are not portable: use plain objects and functions.',
  unnamed:
    'This call is not portable: give the function a name, `const f = () => …`, and call `f()`.',
  text: '`.text()` is portable in three places, each awaited: `await ctx.request.text()`, `(await ctx.files.get(key))?.text()`, and a file of a posted form where it was read (`const file = form.get(name)`, then `await file.text()`).',
  // The global `fetch`, and nothing else: there is no `ctx.fetch` (RFC 0025).
  fetch:
    '`fetch` is portable awaited where it is called: `const res = await fetch(url, { headers })`, or several at once in `await Promise.all([fetch(a), fetch(b)])`.',
}

const RANGE = "`[...'.'.repeat(n)].map((_, i) => …)`"
const HAS_KEY =
  'ask for the value, `o[key] !== undefined`, or for the key, `Object.keys(o).includes(key)`'
const LOOP = 'loop over a list with `for (const x of xs)`, or write a function that calls itself'

/** What portable code lacks, by its name in JavaScript or its kind of statement, and what to write instead. */
const INSTEAD: Readonly<Record<string, string>> = {
  Array: `\`n\` items are ${RANGE}, and a copy of a list is \`[...xs]\``,
  'Array.from': `\`n\` items are ${RANGE}, and a copy of a list is \`[...xs]\``,
  Intl: '`number()` and `date()` of `fyrqo/fmt` give the same text on both runtimes',
  Map: 'use an object, `o[key]`',
  'Object.assign': 'write `{ ...a, ...b }`',
  'Object.freeze':
    'leave it out, as portable code never changes an object (`as const` tells the type checker)',
  'Object.fromEntries': 'write `pairs.reduce((o, [key, value]) => ({ ...o, [key]: value }), {})`',
  'Object.hasOwn': HAS_KEY,
  Set: 'use a list, `xs.includes(x)`',
  URL: 'read `ctx.url`, or pass the address on as text',
  crypto: 'make it in a `rust:` function',
  delete: 'make an object without the field, `const { field, ...rest } = o`',
  'fyrqo/client':
    'call the address itself, `await fetch(url)`, or set `portable: false` (TS runtime only)',
  in: HAS_KEY,
  instanceof:
    'what `catch` gives is always an error in portable code: read `(e as Error).message`, or ask for its `name`',
  structuredClone: 'leave it out, as portable code never changes an object',
  ContinueStatement: 'put the rest of the loop into an `if`, or `filter` the list first',
  DoWhileStatement: LOOP,
  ForInStatement: 'loop over the keys, `for (const key of Object.keys(o))`',
  ForStatement: `loop over a list with \`for (const x of xs)\`; the numbers below \`n\` are ${RANGE}`,
  ImportExpression: 'import the module at the top of the file',
  WhileStatement: LOOP,
}

/** `message`, and what to write instead of `what`, where there is something. */
export const instead = (message: string, what: string): string =>
  Object.hasOwn(INSTEAD, what) ? `${message}: ${INSTEAD[what]}.` : `${message}.`

/** Whether portable code has something to write instead of `what`. */
export const hasInstead = (what: string): boolean => Object.hasOwn(INSTEAD, what)

/** Statements and expressions as the code has them, where the name of their kind does not say it. */
const WRITTEN: Readonly<Record<string, string>> = {
  ContinueStatement: 'continue',
  DoWhileStatement: 'do … while',
  ForInStatement: 'for … in',
  ForStatement: 'for (;;)',
  ImportExpression: 'import()',
  WhileStatement: 'while',
}

/** The message for a kind of statement or expression that portable code lacks. */
export const lacks = (type: string): string =>
  instead(`\`${Object.hasOwn(WRITTEN, type) ? WRITTEN[type] : type}\` is not portable`, type)

export const ENUM = 'Enums are not portable: write `const Level = { Low: 0, High: 1 } as const`.'

/** Why an imported `name` can't be used. `whole`: it is a module of its own, `import * as name`. */
export function foreign(name: string, from: { source: string; whole?: true }): string {
  const { source, whole } = from
  if (whole && /^(\.|\/|rust:|@?fyrqo\/)/.test(source))
    return `\`${name}\` is a whole module, which portable code can't hold. Import what you use of it by name: \`import { … } from '${source}'\`.`
  if (hasInstead(source)) return instead(`\`${name}\` of "${source}" is not portable`, source)
  // No package has such a name.
  if (/^([#~$]|@\/)/.test(source))
    return `\`${name}\` comes from "${source}", which is a path alias. The Rust build does not read these: import the file by its relative path, such as \`'../${source.replace(/^[#~$@]\/?/, '')}'\`.`
  return `\`${name}\` comes from "${source}". ${HINT.npm}`
}

/** What each binding kind is called in messages. */
export const KIND_NAMES: Record<string, string> = {
  kv: 'Workers KV',
  d1: 'D1',
  r2: 'R2',
  queue: 'Queues',
  durable_object: 'a Durable Object namespace',
  service: 'a service binding',
  ai: 'Workers AI',
  hyperdrive: 'Hyperdrive',
  analytics_engine: 'Analytics Engine',
  send_email: 'Email',
  rate_limiter: 'a rate limiter',
  secret_store: 'Secrets Store',
  assets: 'static assets',
  var: 'a var',
  secret: 'a secret',
  other: 'a binding',
}

/** Why `platform.env.NAME` can't be compiled to Rust as used. */
export function notPortableBinding(name: string, kind: string): string {
  const what = KIND_NAMES[kind] ?? 'a binding'
  if (kind === 'kv' || kind === 'd1' || kind === 'r2' || kind === 'queue')
    return `\`platform.env.${name}\` (${what}) is only portable in an awaited call (\`await platform.env.${name}.get(…)\`…).`
  return `\`platform.env.${name}\` (${what}) is not portable: call it from a \`rust:\` function with \`Bindings\`, or keep this route on the TS runtime.`
}
