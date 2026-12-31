import { expect, test } from 'bun:test'
import { emitModule, scanModule } from '../../src/compiler/rust/index.ts'

/** The Rust of a page with an island that gives `jsx`. */
function rust(jsx: string): string {
  const text = `import { signal } from 'fyrqo'
const Card = (p) => <b>{p.children}</b>
export function Box({ route }: { route: string }) { const name = signal(route); return ${jsx} }
export default function Page() { return <Box route="a" /> }`
  const file = 'src/routes/a/+page.tsx'
  return emitModule(scanModule(`/x/${file}`, file, text), { resolve: () => undefined })
}

test('a function on a tag is read where it stands, as the value itself is', () => {
  const same: [fn: string, value: string][] = [
    ['<p>{() => name.value}</p>', '<p>{name.value}</p>'],
    [
      '<p class={() => name.value} hidden={() => !name.value}>x</p>',
      '<p class={name.value} hidden={!name.value}>x</p>',
    ],
    [
      '<p>{() => (name.value ? <i>{() => name.value}</i> : null)}</p>',
      '<p>{name.value ? <i>{name.value}</i> : null}</p>',
    ],
    ['<><i>1</i>{() => name.value}</>', '<><i>1</i>{name.value}</>'],
  ]
  for (const [fn, value] of same) {
    expect(rust(value)).not.toContain('client:only')
    expect([fn, rust(fn)]).toEqual([fn, rust(value)])
  }
  // The server writes a text that never changes without the marks of a value.
  expect(rust("<p>{() => 'x'}</p>")).toContain('r.hole(')
  const block = rust('<p>{() => { const n = name.value; return n ? <i>{n}</i> : null }}</p>')
  expect(block).not.toContain('client:only')
})

test('an event, a ref and a component get the function itself', () => {
  const plain = rust('<p>1</p>')
  expect(rust('<p ref={() => name.value} onClick={() => name.value}>1</p>')).toBe(plain)
  expect(rust('<p on:click={() => name.value}>1</p>')).toBe(plain)
  // The server can't give a component a function to draw.
  expect(rust('<Card>{() => name.value}</Card>')).toContain('client:only')
})

test('a signal that is handed on stays one, and one that is read by its name is its value', () => {
  const HANDED = 'fyrqo::Value::signal('
  for (const jsx of [
    '<Card of={name} />',
    '<Card of={[name]} />',
    '<Card of={{ name }} />',
    '<p>{(name.value ? name : signal(1)).value}</p>',
    '<p>{[name].map((one) => one.peek())}</p>',
  ])
    expect([jsx, rust(jsx).includes(HANDED)]).toEqual([jsx, true])
  expect(rust('<p title={name}>{name} {name.value} {name.peek()}</p>')).not.toContain(HANDED)
})
