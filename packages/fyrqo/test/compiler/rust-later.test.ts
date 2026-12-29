import { describe, expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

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

test('`signal.peek()` has the first value on the server, as `.value` does', () => {
  const { code, notes } = island('return <b onClick={() => n.value++}>{n.peek()}</b>')
  expect(notes).toEqual([])
  expect(code).toBe(island('return <b onClick={() => n.value++}>{n.value}</b>').code)
})

describe('a function given to `ctx.defer` sees what JavaScript shows it', () => {
  const later = 'ctx.defer(async () => { await load(i) })'
  /** The Rust of a loader, or why there is none. */
  const loader = (body: string): string => {
    const file = 'src/routes/+page.tsx'
    const source = `const load = async (n) => n\nexport async function loader(ctx) { ${body}; return 1 }\nexport default () => <p>a</p>`
    try {
      return emitModule(scanModule(`/app/${file}`, file, source), { resolve: () => undefined })
    } catch (error) {
      if (error instanceof PortableError) return error.reason
      throw error
    }
  }

  test('a variable that has its last value', () => {
    for (const code of [
      `for (const i of [1, 2]) ${later}`,
      `let i = 1; i = 2; ${later}`,
      'let i = 0; ctx.defer(load(i)); i = 1',
    ])
      expect([code, loader(code)]).toEqual([code, expect.stringContaining('fn f_loader')])
  })

  test('and not one that changes after it', () => {
    const changes = '`i` changes after this function is made'
    for (const code of [
      `let i = 1; ${later}; i = 2`,
      `let i = 0; for (const x of [1, 2]) { i += x; ${later} }`,
      'let i = 1; ctx.defer(async () => { i += 1; await load(i) })',
    ])
      expect([code, loader(code)]).toEqual([code, expect.stringContaining(changes)])
  })
})
