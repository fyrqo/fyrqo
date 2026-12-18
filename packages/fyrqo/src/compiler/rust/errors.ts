/** A construct the Rust build can't translate, with a code frame pointing at it. */
export class PortableError extends Error {
  override name = 'PortableError'
  readonly file: string
  readonly line: number
  readonly column: number
  constructor(message: string, file: string, source: string, start: number) {
    const before = source.slice(0, start)
    const line = before.split('\n').length
    const column = start - before.lastIndexOf('\n')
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

/** Why something isn't portable, and what to do instead. */
export const HINT = {
  drivers:
    '`drivers` in src/hooks.ts are TS-runtime drivers. On the Rust runtime a driver is a Rust type implementing `fyrqo::data::KvStore`, `Database` or `FileStore` (see the Storage guide). Set `data.<slot>.driver.rust` to its factory path, such as `my_store::driver`. For an app that stays on the TS runtime set `portable: false`, or use the built-in drivers of the `data` options.',
  npm: 'Server code that runs in Rust can only use Fyrqo built-ins and `rust:` imports. Move this into a Rust crate (`#[fyrqo::export]`) and import it with `import { f } from "rust:crate"`, or set `portable: false` (TS runtime only).',
  date: 'Date arithmetic is not portable: use `fyrqo/fmt` helpers, or compute it in a `rust:` function.',
  closure:
    'Functions are only portable as callbacks of array methods (map, filter, find, some, every, reduce) and as render props (`<Await>`, `<For>`, `<Show>`).',
  state:
    'Module-level mutable state is not portable (each Rust worker has its own). Use `ctx.kv` or a `rust:` function.',
  class: 'Classes are not portable: use plain objects and functions.',
  text: '`.text()` is portable in three places, each awaited: `await ctx.request.text()`, `(await ctx.files.get(key))?.text()`, and a file of a posted form where it was read (`const file = form.get(name)`, then `await file.text()`).',
  // The global `fetch`, and nothing else: there is no `ctx.fetch` (RFC 0025).
  fetch:
    '`fetch` is portable awaited where it is called: `const res = await fetch(url, { headers })`, or several at once in `await Promise.all([fetch(a), fetch(b)])`.',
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
