import { expect, test } from 'bun:test'
import { islandCauses } from '../../src/compiler/index.ts'

const says = (source: string, file = '/app/src/a.tsx', reactive?: () => boolean) =>
  islandCauses(source, file, reactive).map((c) => `${c.component} ${c.by} ${c.line}`)

test('an island is told with what makes it one, and the line of that', () => {
  expect(
    says(`import { signal } from 'fyrqo'
export function Plain() { return <p>No</p> }
export function Counter() {
  const n = signal(0)
  return <button onClick={() => n(1)}>{n()}</button>
}
export const Menu = () => (
  <ul>
    <li on:pick={() => {}}>One</li>
  </ul>
)
function Field() {
  return <input ref={(el) => el.focus()} />
}
export function Chosen() {
  'use island'
  return <p>Yes</p>
}`),
  ).toEqual(['Counter signal() 4', 'Menu on:pick 9', 'Field ref 13', "Chosen 'use island' 16"])
})

test('a directive for the file, data with handlers, a page of the browser and an unnamed default', () => {
  expect(says(`// A licence.\n'use island'\nexport function A() { return <p>A</p> }`)).toEqual([
    "A 'use island' 2",
  ])
  expect(
    says(`const columns = [{ cell: () => <a onClick={() => {}}>x</a> }]
export const Table = () => <table>{columns.map((c) => c.cell())}</table>`),
  ).toEqual(['Table columns 2'])
  const page = `export const ssr = false\nexport default function Page() { return <p>P</p> }`
  expect(says(page, '/app/src/routes/+page.tsx')).toEqual(['Page ssr = false 2'])
  expect(says('export default () => (\n  <a onClick={() => {}}>x</a>\n)')).toEqual([
    'default onClick 2',
  ])
})

test('an imported hook is the reason only where it uses reactive state', () => {
  const source = `import { useCart } from './cart.ts'
export function Cart() {
  const cart = useCart()
  return <p>{cart.count}</p>
}`
  expect(says(source, undefined, () => true)).toEqual(['Cart useCart() 3'])
  expect(says(source, undefined, () => false)).toEqual([])
})
