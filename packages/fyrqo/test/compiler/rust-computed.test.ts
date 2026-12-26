import { expect, test } from 'bun:test'
import { emitModule, scanModule } from '../../src/compiler/rust/index.ts'

/** What the server renders of an island, and why it renders nothing. */
function island(body: string): { code: string; notes: string[] } {
  const file = 'src/components/Sum.tsx'
  const source = `import { computed, effect, signal } from 'fyrqo'
export function Sum({ xs }) { const n = signal(1); ${body} }`
  const notes: string[] = []
  const code = emitModule(scanModule(`/app/${file}`, file, source), {
    resolve: () => undefined,
    clientOnlyIslands: notes,
  })
  return { code, notes }
}

const TWICE = 'let a = 1; const twice = computed(() => a * 2)'
const HTML = 'return <b onClick={() => n.value++}>{twice.value}</b>'

// JavaScript takes the value when somebody reads it, and the Rust build where the `computed()` stands.
test('a `computed()` of a variable that changes after it is left to the browser', () => {
  for (const body of [
    `${TWICE}; a = 2; ${HTML}`,
    `${TWICE}; for (const x of xs) a += x; ${HTML}`,
    `${TWICE}; return <b onClick={() => n.value++}>{xs.map((x) => { a = x; return x })}{twice.value}</b>`,
  ]) {
    const { code, notes } = island(body)
    expect([body, notes]).toEqual([body, [expect.stringContaining('`a` changes after')]])
    expect(code).toContain('client:only')
  }
})

test('a change that rendering does not make leaves it on the server', () => {
  for (const body of [
    `let a = 1; a = 2; const twice = computed(() => a * 2); ${HTML}`,
    `${TWICE}; return <b onClick={() => { a = 2 }}>{twice.value}</b>`,
    `${TWICE}; return <b on:click={() => { a = 2 }}>{twice.value}</b>`,
    `${TWICE}; const more = () => { a = 2 }; return <b onClick={more}>{twice.value}</b>`,
    `${TWICE}; function more() { a = 2 } return <b onClick={more}>{twice.value}</b>`,
    `${TWICE}; effect(() => { a = n.value }); ${HTML}`,
    `${TWICE}; { let a = 3; a = 4 } ${HTML}`,
  ])
    expect([body, island(body).notes]).toEqual([body, []])
})
