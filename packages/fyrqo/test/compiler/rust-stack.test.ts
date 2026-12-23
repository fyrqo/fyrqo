import { expect, test } from 'bun:test'
import { emitModule, scanModule } from '../../src/compiler/rust/index.ts'

const emit = (source: string, id = 'src/lib/tree.ts'): string =>
  emitModule(scanModule(`/app/${id}`, id, source), { resolve: () => undefined })

const CHECK = 'fyrqo::stack::check()?;'
/** Whether the Rust function `name` asks for room before it goes on. */
const asks = (code: string, name: string): boolean => {
  const from = code.indexOf(`fn ${name}(`)
  expect(from).toBeGreaterThan(-1)
  const next = code.indexOf('\npub ', from)
  return code.slice(from, next < 0 ? undefined : next).includes(CHECK)
}

test('a function that calls others asks for room on the stack first', () => {
  const code = emit(`interface Tree { value: number; children: Tree[] }
export const sum = (n: number): number => (n === 0 ? 0 : n + sum(n - 1))
export const total = (t: Tree): number => t.children.reduce((all, c) => all + total(c), t.value)
export function even(n: number): boolean { return n === 0 || odd(n - 1) }
export function odd(n: number): boolean { return n !== 0 && even(n - 1) }
export async function later(n: number): Promise<number> { return n + sum(n) }
export const leaf = (n: number) => Math.max(n, 1)
`)
  for (const name of ['f_sum', 'f_total', 'f_even', 'f_odd', 'f_later'])
    expect([name, asks(code, name)]).toEqual([name, true])
  // It ends with what it does itself.
  expect(asks(code, 'f_leaf')).toBe(false)
  // Before anything else runs.
  expect(code).toMatch(/fn f_sum\([^{]*\{ fyrqo::stack::check\(\)\?; let v_n: fyrqo::Value = p0;/)
})

test('also before a parameter whose default calls the function again', () => {
  const defaults = /\{ (?:load\(\)\?; )?fyrqo::stack::check\(\)\?; [^\n]*let __d/
  const trail = emit(
    'export const trail = (n: number, rest = n > 0 ? trail(n - 1) : 0): number => rest + 1',
  )
  expect(trail.slice(trail.indexOf('fn f_trail('))).toMatch(defaults)
  const page = emit(
    `const Crumbs = ({ n = 1, rest = <Crumbs n={n - 1} /> }: { n?: number; rest?: unknown }) => <b>{rest}</b>
export default function Page() { return <Crumbs /> }
`,
    'src/routes/+page.tsx',
  )
  expect(page.slice(page.indexOf('fn c_Crumbs('))).toMatch(defaults)
  const store = emit(
    `import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const steps = defineStore('steps', () => {
  const at = signal(0)
  const back = (n = 3, before = n > 0 ? back(n - 1) : 0) => { at.value = before }
  return { at, back }
})
`,
    'src/stores/steps.ts',
  )
  expect(store.slice(store.search(/fn \w*l_back\(/))).toMatch(defaults)
})

test('an async function or a component that can come to call itself is boxed where it is called', () => {
  const files: Record<string, string> = {
    'src/lib/tree.tsx': `import { rest } from './rest.ts'
export async function count(n: number): Promise<number> { return n === 0 ? 0 : 1 + (await count(n - 1)) }
export async function both(n: number): Promise<number> { return n === 0 ? 0 : await rest(n - 1) }
export async function once(n: number): Promise<number> { return n + (await count(n)) }
export function sum(n: number): number { return n === 0 ? 0 : n + sum(n - 1) }
export const Tree = (props: { kids: unknown[] }) => <ul>{props.kids.map(() => <Tree kids={[]} />)}</ul>
export const Leaf = () => <Tree kids={[]} />
`,
    'src/lib/rest.ts': `import { both } from './tree.tsx'
export async function rest(n: number): Promise<number> { return await both(n) }
`,
  }
  const scans = new Map(
    Object.entries(files).map(([id, source]) => [id, scanModule(`/app/${id}`, id, source)]),
  )
  const resolve = (_: unknown, from: string) => scans.get(`src/lib/${from.slice(2)}`)
  const code = [...scans.values()].map((scan) => emitModule(scan, { resolve })).join('')
  const calls = new Set([...code.matchAll(/super::\w+::(boxed_\w+)\(/g)].map(([, name]) => name))
  expect([...calls].sort()).toEqual([
    'boxed_c_Tree',
    'boxed_f_both',
    'boxed_f_count',
    'boxed_f_rest',
  ])
  for (const name of calls) expect(code).toContain(`pub fn ${name}(`)
  // A sync function needs none, and one that only calls a recursive one is called as it is.
  expect(code).not.toMatch(/boxed_(f_sum|f_once|c_Leaf)/)
})

test('so does a component that renders others, and an action of a store', () => {
  const page = emit(
    `const Leaf = () => <i />
export default function Page() { return <p><Leaf /></p> }
`,
    'src/routes/+page.tsx',
  )
  expect(asks(page, 'c_Page')).toBe(true)
  expect(asks(page, 'c_Leaf')).toBe(false)
  const store = emit(
    `import { computed, signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const countdown = defineStore('countdown', () => {
  const left = signal(3)
  const done = computed(() => left.value === 0)
  const over = computed(() => done.value)
  const run = () => {
    left.value--
    if (left.value > 0) run()
  }
  return { left, done, over, run }
})
`,
    'src/stores/countdown.ts',
  )
  const fns = [...store.matchAll(/pub fn (\w+)\(__s: [^{]*\{([^\n]*)/g)].map(
    ([, name = '', body = '']) => [name.replace(/^.*__/, ''), body.includes(CHECK)],
  )
  expect(Object.fromEntries(fns)).toMatchObject({ l_done: false, l_over: true, l_run: true })
})

test('so is an island, also one that only the browser renders', () => {
  const tree = (text: string): string => `import { signal } from 'fyrqo'
export function Tree(props: { depth: number }) {
  const open = signal(true)
  return <ul onClick={() => (open.value = false)}>${text}{props.depth > 0 && <Tree depth={0} />}</ul>
}
`
  const page = `export const ssr = false\n${tree('')}const Trees = () => <Tree depth={1} />
export default function Page() { return <Trees /> }`
  for (const [id, source] of [
    ['src/components/Tree.tsx', tree('{open.value}')],
    // Not portable, so the server leaves it to the browser.
    ['src/components/Tree.tsx', tree('{new Date().getFullYear()}')],
    ['src/routes/+page.tsx', page],
  ] as const)
    expect(emit(source, id)).toContain('pub fn boxed_c_Tree(')
})
