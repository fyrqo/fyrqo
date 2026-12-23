import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseSync } from 'oxc-parser'
import { stripServerExports } from '../../src/compiler/server-exports.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-effects-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** The app's modules that the page below imports from. */
const FILES = {
  'lib/registry.ts': `export class Registry {
  items: unknown[] = []
  register(name: string, value: unknown) { this.items.push([name, value]); return this }
  use(plugin: (r: Registry) => void) { plugin(this); return this }
  names() { return this.items.map(String) }
}
export const registry = new Registry()
export const register = (r: Registry, name: string) => { r.items.push(name); return r }
export const fill = (r: Registry) => r.register('all', 1)
export function createIcons() {
  const icons = new Map<string, string>()
  return { add(name: string, icon: string) { icons.set(name, icon); return icons.size }, get: (name: string) => icons.get(name) }
}
export const icons = createIcons()
`,
  'lib/config.ts': `export const config = { locale: 'en' }
let zone = 'UTC'
export const setLocale = (locale: string) => { config.locale = locale }
export const setZone = (next: string) => { zone = next }
export const inZone = () => zone
`,
  'lib/format.ts': `import { config, inZone } from './config.ts'
export const format = (n: number) => config.locale + n + inZone()
export const slug = (text: string) => text.toLowerCase()
export * from './setup.ts'
`,
  'lib/setup.ts': `import * as settings from './config.ts'
export const start = () => settings.setLocale('de')
export default start
`,
  'lib/db.ts': `const cache = new Map<string, unknown>()
const table = { rows: [] as unknown[] }
export const db = {
  load(limits: object) { const key = JSON.stringify(limits); cache.set(key, limits); return table.rows },
  save(...rows: unknown[]) { table.rows.push(rows.length) },
}
export const pick = (posts: { title: string }[]) => posts.filter((p) => p.title).sort().slice(0, 3)
export const report = (what: { size: number }) => { table.rows.push(what.size) }
export const wrap = (posts: unknown[]) => { for (const post of posts) Object.assign(post as object, { seen: true }); return posts }
`,
}
for (const [file, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

/** The page file's browser build, with `code` between its constants and its island. */
function browser(code: string): string {
  const page = `import { computed, effect, signal } from 'fyrqo'
import { batch, Client, observe } from 'some-package'
import { config, setLocale, setZone } from './lib/config.ts'
import * as own from './lib/config'
import { db, pick, report, wrap } from './lib/db.ts'
import { format, slug, start } from './lib/format.ts'
import { fill, icons, register, Registry, registry } from './lib/registry.ts'
const LANGS = ['de', 'fr']
const LIMITS = { max: 5, per: { minute: 60 } }
const labels = new Map<string, string>()
const posts = [{ title: 'a', tags: ['x'] }]
const count = signal(0)
const all = () => labels;
${code} // here
export function Like() {
  const n = signal(LIMITS.max)
  return <button onClick={() => n.value++}>{[labels, registry.names(), icons.get('x'), posts, LANGS, count.value]}{format(n.value)}{slug('A')}</button>
}
export default function Page() { return <main>{used}</main> }
`
  const { program } = parseSync('+page.tsx', page, { lang: 'tsx' })
  const file = join(root, '+page.tsx')
  return stripServerExports(page, program, { islands: ['Like'], only: true, file })
}
const kept = (code: string): string => `${code}: ${browser(code).includes(code)}`

describe('a statement of a page file goes to the browser when it changes what an island uses', () => {
  const table = (codes: readonly string[], stays: boolean): void => {
    expect(codes.map(kept)).toEqual(codes.map((code) => `${code}: ${stays}`))
  }

  test('through a chain, a callback, a function of the app, another name', () => {
    table(
      [
        "labels.set('a', 'b').set('c', 'd')",
        "registry.register('a', 1).register('b', 2)",
        "registry.use((r) => r.register('c', 3)).register('d', 4)",
        "LANGS.forEach((name) => labels.set(name, ''))",
        'LANGS.forEach((name) => register(registry, name))',
        'fill(registry)',
        "all().set('a', 'b')",
        "icons.add('cart', 'M0')",
        "posts.filter((p) => p.title).forEach((p) => { p.title += '!' })",
        "for (const { tags } of posts) tags.push('new')",
        "Array.prototype.push.apply(posts, [{ title: 'c', tags: [] }])",
        'posts[0].tags.length = 0',
        "await Promise.all(LANGS.map(async (name) => labels.set(name, '')))",
        'const same = labels\nsame.clear()',
        '[...labels.keys()].forEach((key) => labels.delete(key))',
        'delete LIMITS.max',
        'const own = { list: posts }\nown.list.reverse()',
        "class Extra { constructor(r) { r.register('extra', 1) } }\nnew Extra(registry)",
      ],
      true,
    )
  })

  test('through the state of a module that the island only reaches by others', () => {
    table(
      [
        "setLocale('de')",
        "own.setLocale('de')",
        "setZone('CET')",
        "config.locale = 'de'",
        'start()',
        "const { setLocale: change } = own\nchange('de')",
        "(await import('./lib/config.ts')).setLocale('de')",
      ],
      true,
    )
  })

  test('also when a constant takes the result, whoever uses that', () => {
    table(
      [
        "const used = registry.register('a', 1)",
        'const used = fill(registry)',
        'export const used = wrap(posts)',
        "const used = posts.push({ title: 'b', tags: [] })",
        "const [used] = LANGS.map((name) => labels.set(name, ''))",
        'const used = effect(() => report({ size: count.value }))',
        'const off = observe(labels, () => {})',
        'export const off = effect(() => report({ size: count.value }))',
      ],
      true,
    )
  })

  test('also after more calls than are followed, one inside the other or one after the other', () => {
    const inside = (code: string): string => {
      const outer = Array.from({ length: 60 }, (_, i) => `function deep${i + 1}() { deep${i}() }`)
      return [`function deep0() { ${code} }`, ...outer, 'deep60()'].join('\n')
    }
    const changes = [
      "labels.set('a', 'b')",
      "icons.add('cart', 'M0')",
      "own.setLocale('de')",
      'start()',
      'fill(registry)',
    ]
    table(changes.map(inside), true)
    table(['db.save(1)', "batch('a')", 'new Registry()'].map(inside), false)
    const calls = Array.from({ length: 2500 }, (_, i) => `on(() => '${i}')`).join('\n')
    table([`const on = (icon) => { labels.set('a', icon()) }\n${calls}`], true)
  })

  test('a package function called for what it does may change what it is given or reads', () => {
    table(
      [
        'observe(labels)',
        'await batch([labels])',
        'effect(() => report({ size: count.value }))',
        'observe(() => report(labels))',
        'new Client({ labels }).start()',
        'LANGS.forEach(observe)',
      ],
      true,
    )
  })

  test('everything stays when it changes what all code has', () => {
    table(
      [
        'Array.prototype.last = function () { return this.at(-1) }',
        "Object.defineProperty(String.prototype, 'first', { get() { return this[0] } })",
      ],
      true,
    )
  })

  test('it stays on the server when it only reads that, or changes something else', () => {
    table(
      [
        'const used = db.load(LIMITS)',
        'const used = pick(posts)',
        'const used = posts.slice().sort((a, b) => a.title.localeCompare(b.title))',
        'const used = posts.map((p) => ({ ...p, href: slug(p.title) }))\nused.push({})',
        'const used = posts.reduce((all, p) => { all[p.title] = p; return all }, {})',
        'const used = batch({ kind: LANGS, max: LIMITS.max })',
        'export const search = batch(LANGS)',
        "export const head = { title: format(1) + labels.get('title') }",
        'db.save(LIMITS.max, slug("Home"), format(2))',
        'db.save(labels)',
        'report(labels)',
        "batch(LIMITS.per.minute, posts.map((p) => p.title), String(labels), 'a')",
        'await Promise.all([db.save(1), new Client(LIMITS.max).start()])',
        'for (const name of LANGS) batch(name)',
        'console.log(labels, posts)',
        'process.on("exit", () => db.save(labels.size))',
        'setInterval(() => db.save(count.value), 1000)',
        'const other = new Registry()\nother.register("a", 1)',
      ],
      false,
    )
  })
})
