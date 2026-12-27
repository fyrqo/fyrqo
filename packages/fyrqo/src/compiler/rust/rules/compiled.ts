/**
 * What the Rust build compiles, by the area of the guide it belongs to. Each entry stands for the same result as in
 * JavaScript: the programs of `scripts/parity-programs.ts` run on both sides.
 */
import {
  compiled,
  inChannel,
  inComponent,
  inHooks,
  inJob,
  inModule,
  inPage,
  inStore,
  type Rule,
  warned,
} from '../../targets/rule.ts'

/** A type that says nothing, where the build has no type to go by. */
export const WRITTEN_ANY = warned(
  'a written `any`',
  inModule('export const first = (xs: any) => xs[0]'),
  () =>
    '`any` turns the type check off. Write the real type, or `unknown` and a check of the value',
)

export const COMPILED = {
  language: [
    compiled(
      '`const`, `let`, `if` and `for…of`',
      'let sum = 0; for (const x of xs) { if (x > 1) sum += x }',
    ),
    compiled(
      '`for (;;)`, `while` and `do … while`',
      'let sum = 0; for (let i = 0; i < xs.length; i++) sum += xs[i] ?? 0; while (sum > 9) sum /= 2',
    ),
    compiled(
      '`break` and `continue`, also of an outer loop with a label',
      'let sum = 0; all: for (const x of xs) { for (const y of xs) { if (y > x) continue all; if (y === x) break; sum += y } }',
    ),
    compiled(
      '`switch`, with fall-through and `break`',
      "let a = ''; switch (n) { case 1: case 3: a = 'odd'; break; default: a = 'even' }",
    ),
    compiled(
      '`try`, `catch`, `finally` and `throw new Error()`',
      "let a = ''; try { throw new Error('no') } catch (e) { a = (e as Error).message } finally { a += '!' }",
    ),
    compiled('`async` functions and `await`', 'const a = await load()'),
    compiled(
      'functions of the file, also ones that call themselves',
      inModule(
        'export function sum(xs: number[]): number { return xs.length === 0 ? 0 : (xs[0] ?? 0) + sum(xs.slice(1)) }',
      ),
    ),
    compiled(
      'default values of parameters',
      inModule('export const greet = (name = "Ada") => `Hello ${name}`'),
    ),
    compiled('template literals', 'const a = `${text}: ${n}`'),
    compiled(
      '`??`, `||`, `&&`, `?.` and `a ? b : c`',
      "const a = o.b?.c ?? (n > 2 ? 'many' : 'few')",
    ),
    compiled(
      'destructuring and spread',
      'const { a, ...rest } = o; const [first, ...others] = xs; const b = { ...rest, a }',
    ),
    compiled(
      'regular expressions: `test`, `match`, `matchAll`, `replace`, `replaceAll`, `search`, `split`',
      "const a = text.replace(/\\s+/g, '-'); const year = text.match(/^(\\d{4})-/)?.[1]",
    ),
    compiled('arithmetic and comparison', 'const a = (n + 1) * 2 % 5 > n ** 2'),
    compiled(
      'type annotations, `as`, `satisfies` and generics',
      inModule(
        'type Price = { net: number }\nexport const net = <T extends Price>(p: T): number => (p satisfies Price).net',
      ),
    ),
    compiled(
      'constants and `let`s of a file',
      inModule(
        "const PLANS = ['free', 'team']\nlet seen = 0\nexport function plan(i: number) { seen += 1; return PLANS[i] }",
      ),
    ),
    compiled(
      'imports from other files of the app, by name',
      inModule("import { price } from './prices.ts'\nexport const twice = () => price * 2"),
    ),
    compiled(
      'a module that passes on what others export: `export … from`, `export * from`',
      inModule("export { price as net } from './prices.ts'\nexport * from './prices.ts'"),
    ),
  ],
  values: [
    compiled(
      '`Map` and `Set` in the function that makes them',
      'const seen = new Set<number>(); const counts = new Map<number, number>(); for (const x of xs) { if (seen.has(x)) continue; seen.add(x); counts.set(x, (counts.get(x) ?? 0) + 1) } const all = [...counts.values()]; const n2 = [...new Set(xs)].length',
    ),
    compiled(
      '`map`, `filter`, `find`, `findIndex`, `some`, `every`, `reduce` and `flatMap`',
      'const a = xs.filter((x) => x > 1).map((x) => x * 2)',
    ),
    compiled(
      '`slice`, `concat`, `includes`, `indexOf` and `join` of lists',
      "const a = xs.concat(4).slice(1).join(', ')",
    ),
    compiled('`.reverse()` of a list made in place', 'const a = [...xs].reverse()'),
    compiled(
      '`keys`, `values` and `entries` of a list, where they are iterated',
      'for (const [i, x] of xs.entries()) { console.log(i, x) }',
    ),
    compiled(
      '`slice`, `split`, `trim`, `replaceAll`, `padStart`, `toUpperCase` and the like of text',
      "const a = text.trim().toUpperCase().padStart(5, '-').replaceAll('A', 'a')",
    ),
    compiled(
      '`Object.keys`, `Object.values` and `Object.entries`',
      'const a = Object.entries(o).map(([key, value]) => key + value)',
    ),
    compiled('`JSON.parse` and `JSON.stringify`', 'const a = JSON.parse(JSON.stringify(o))'),
    compiled(
      '`Math` other than `random()`, `Number`, `parseInt`, `parseFloat` and `toFixed`',
      "const a = Math.round(parseFloat('2.5')).toFixed(2)",
    ),
    compiled(
      '`Date.now()` and `new Date(value).toISOString()`',
      'const a = new Date(Date.now()).toISOString().slice(0, 10)',
    ),
    compiled(
      '`fyrqo/fmt`: numbers, dates and plurals',
      inModule("import { number } from 'fyrqo/fmt'\nexport const price = (n: number) => number(n)"),
    ),
    WRITTEN_ANY.rule,
  ],
  files: [
    compiled(
      'JSON files',
      inModule("import data from './data.json'\nexport const all = () => data"),
    ),
    compiled(
      '`onStart`, `onStop`, `handleError` and `init`',
      inHooks("export async function onStart({ kv }) { await kv.set('started', 1) }"),
    ),
    compiled(
      '`handle` around every request',
      inHooks(
        'export const handle = async ({ ctx, resolve }) => { const response = await resolve(ctx); return response }',
      ),
    ),
    compiled(
      'jobs',
      inJob(
        "import { job } from 'fyrqo/jobs'\nexport default job({ async run(ctx, payload) { await ctx.kv.set('last', payload) } })",
      ),
    ),
  ],
  requests: [
    compiled(
      '`ctx.params`, `ctx.search`, `ctx.path`, `ctx.locals` and `ctx.url`',
      "const a = ctx.url.searchParams.get('q') ?? ctx.params.id",
    ),
    compiled(
      'the body of a request as JSON, text or a form',
      'const form = await ctx.request.formData(); const a = form.get("name")',
    ),
    compiled(
      'headers and cookies',
      "ctx.cookies.set('seen', '1'); const a = ctx.request.headers.get('accept')",
    ),
    compiled('the session', "ctx.session.set('cart', o); const a = ctx.session.get('cart')"),
    compiled(
      '`ctx.kv`, `ctx.db` and `ctx.files`',
      "const a = await ctx.db.query('select 1'); await ctx.kv.set('a', a)",
    ),
    compiled(
      'several at once with `Promise.all`',
      "const [a, b] = await Promise.all([ctx.kv.get('a'), load()])",
    ),
    compiled('work after the answer, `ctx.defer()`', 'ctx.defer(load())'),
    compiled('`error()`, `notFound()` and `redirect()`', "if (n > 5) throw error(403, 'No')"),
    compiled('messages to channels', "ctx.channels.orders.to('a').emit('status', o)"),
    compiled(
      'channels',
      inChannel(
        "export function open(conn) { conn.join('all'); conn.emit('hello', { id: conn.id }) }",
      ),
    ),
    compiled(
      '`verifyWebhook()`',
      "const a = await verifyWebhook(ctx.request, 'key', { store: ctx.kv })",
    ),
  ],
  fetch: [
    compiled(
      '`fetch()` with a method, headers and a text body',
      "const res = await fetch('https://example.com', { method: 'POST', headers: { a: 'b' }, body: JSON.stringify(o) }); const a = await res.json()",
    ),
    compiled(
      'a time limit',
      "const res = await fetch('https://example.com', { signal: AbortSignal.timeout(500) }); const a = res.ok",
    ),
  ],
  components: [
    compiled('JSX and components of the app', inPage('<p class="lead"><Badge /> text</p>')),
    compiled(
      '`<For>`, `<Show>`, `<Await>`, `<Suspense>` and `<ErrorBoundary>`',
      inPage('<For each={[1, 2]}>{(x) => <Show when={x > 1}><p>{x}</p></Show>}</For>'),
    ),
    compiled(
      'pages with a loader',
      inComponent(
        'export const loader = async (ctx) => ({ id: ctx.params.id })\nexport default function Page({ data }) { return <p>{data.id}</p> }',
      ),
    ),
  ],
  stores: [
    compiled(
      'signals, computeds, getters, plain values and synchronous actions',
      inStore(
        "import { computed, signal } from 'fyrqo'\nimport { defineStore } from 'fyrqo/store'\nexport const cart = defineStore('cart', () => {\n  const items = signal([])\n  const count = computed(() => items.value.length)\n  const add = (x) => { items.value = [...items.value, x] }\n  return { items, count, add, get empty() { return count.value === 0 } }\n})",
      ),
    ),
    compiled(
      'a store in a handler',
      'const store = useStore(cart); store.add(1); const a = store.count.value',
    ),
  ],
} as const satisfies Readonly<Record<string, readonly Rule[]>>
