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
  expect(code).toMatch(/fn f_sum\([^{]*\{ let v_n: fyrqo::Value = p0; fyrqo::stack::check\(\)\?;/)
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
